use crate::error::{Error, Result};
use crate::util::{ffmpeg_bin, ffprobe_bin, tool_version};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use wait_timeout::ChildExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EncoderKind {
    Nvenc,
    Qsv,
    Amf,
    Vaapi,
    Software,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EncoderPreference {
    #[default]
    Auto,
    Hardware,
    Software,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderInfo {
    pub name: String,
    pub kind: EncoderKind,
    pub codec: String,
    pub available: bool,
    pub tested: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderCatalog {
    pub ffmpeg_path: String,
    pub ffmpeg_version: String,
    pub has_tonemap: bool,
    #[serde(default)]
    pub has_vidstab: bool,
    #[serde(default)]
    pub has_deshake: bool,
    pub encoders: Vec<EncoderInfo>,
}

impl EncoderCatalog {
    pub fn choose(&self, codec: &str, preference: EncoderPreference) -> Option<&EncoderInfo> {
        let available: Vec<&EncoderInfo> = self
            .encoders
            .iter()
            .filter(|encoder| encoder.codec == codec && encoder.available)
            .collect();

        match preference {
            EncoderPreference::Auto => available
                .iter()
                .find(|encoder| encoder.kind != EncoderKind::Software)
                .copied()
                .or_else(|| {
                    available
                        .iter()
                        .find(|encoder| encoder.kind == EncoderKind::Software)
                        .copied()
                }),
            EncoderPreference::Hardware => available
                .iter()
                .find(|encoder| encoder.kind != EncoderKind::Software)
                .copied(),
            EncoderPreference::Software => available
                .iter()
                .find(|encoder| encoder.kind == EncoderKind::Software)
                .copied(),
        }
    }

    pub fn software_for(&self, codec: &str) -> Option<&EncoderInfo> {
        self.encoders.iter().find(|encoder| {
            encoder.codec == codec && encoder.available && encoder.kind == EncoderKind::Software
        })
    }
}

pub fn detect_encoders() -> Result<EncoderCatalog> {
    let ffmpeg_path = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let ffmpeg_path_string = ffmpeg_path.to_string_lossy().to_string();
    let version = tool_version(&ffmpeg_path_string);
    let listed = list_encoder_names(&ffmpeg_path)?;
    let filters = check_filters(&ffmpeg_path);
    let has_tonemap = filters.tonemap && filters.zscale;
    let has_vidstab = filters.vidstabdetect && filters.vidstabtransform;
    let has_deshake = filters.deshake;

    let candidates = [
        ("h264_nvenc", "h264", EncoderKind::Nvenc),
        ("hevc_nvenc", "hevc", EncoderKind::Nvenc),
        ("h264_qsv", "h264", EncoderKind::Qsv),
        ("hevc_qsv", "hevc", EncoderKind::Qsv),
        ("h264_amf", "h264", EncoderKind::Amf),
        ("hevc_amf", "hevc", EncoderKind::Amf),
        ("h264_vaapi", "h264", EncoderKind::Vaapi),
        ("hevc_vaapi", "hevc", EncoderKind::Vaapi),
        ("av1_nvenc", "av1", EncoderKind::Nvenc),
        ("av1_qsv", "av1", EncoderKind::Qsv),
        ("av1_amf", "av1", EncoderKind::Amf),
        ("av1_vaapi", "av1", EncoderKind::Vaapi),
        ("libx264", "h264", EncoderKind::Software),
        ("libx265", "hevc", EncoderKind::Software),
        ("libsvtav1", "av1", EncoderKind::Software),
    ];

    let mut encoders = Vec::with_capacity(candidates.len());
    for (name, codec, kind) in candidates {
        if !listed.contains(name) {
            encoders.push(EncoderInfo {
                name: name.to_string(),
                kind,
                codec: codec.to_string(),
                available: false,
                tested: false,
                note: "no incluido en este FFmpeg".to_string(),
            });
            continue;
        }

        let works = test_encoder(&ffmpeg_path, name);
        encoders.push(EncoderInfo {
            name: name.to_string(),
            kind,
            codec: codec.to_string(),
            available: works,
            tested: true,
            note: if works {
                "listo".to_string()
            } else {
                "no disponible en este equipo".to_string()
            },
        });
    }

    Ok(EncoderCatalog {
        ffmpeg_path: ffmpeg_path_string,
        ffmpeg_version: version,
        has_tonemap,
        has_vidstab,
        has_deshake,
        encoders,
    })
}

pub fn vaapi_device() -> Option<String> {
    let entries = std::fs::read_dir("/dev/dri").ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("renderD") {
            return Some(entry.path().to_string_lossy().to_string());
        }
    }
    None
}

/// Filtro de bitstream que recorta el relleno que algunas GPU (AMD) dejan dentro
/// de la imagen al codificar HEVC: 1080p sale como 1088 filas visibles.
///
/// El relleno depende del driver, así que se mide codificando un fotograma.
pub fn hevc_vaapi_crop_filter(width: u32, height: u32) -> Option<String> {
    static CACHE: Mutex<Option<HashMap<(u32, u32), Option<String>>>> = Mutex::new(None);
    let mut cache = CACHE.lock().unwrap();
    cache
        .get_or_insert_with(HashMap::new)
        .entry((width, height))
        .or_insert_with(|| {
            let (decoded_width, decoded_height) = hevc_vaapi_decoded_size(width, height)?;
            hevc_crop_filter((width, height), (decoded_width, decoded_height))
        })
        .clone()
}

fn hevc_crop_filter(wanted: (u32, u32), decoded: (u32, u32)) -> Option<String> {
    let right = decoded.0.checked_sub(wanted.0)?;
    let bottom = decoded.1.checked_sub(wanted.1)?;
    (right > 0 || bottom > 0)
        .then(|| format!("hevc_metadata=crop_right={right}:crop_bottom={bottom}"))
}

fn hevc_vaapi_decoded_size(width: u32, height: u32) -> Option<(u32, u32)> {
    let device = vaapi_device()?;
    let mut encoder = Command::new(ffmpeg_bin()?)
        .args(["-v", "error", "-vaapi_device", &device, "-f", "lavfi", "-i"])
        .arg(format!("color=c=black:s={width}x{height}:r=30"))
        .args(["-frames:v", "1", "-vf", "format=nv12,hwupload"])
        .args(["-c:v", "hevc_vaapi", "-f", "hevc", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stream = encoder.stdout.take()?;
    let probe = Command::new(ffprobe_bin()?)
        .args(["-v", "error", "-f", "hevc", "-show_entries"])
        .args(["frame=width,height", "-of", "csv=p=0", "-i", "-"])
        .stdin(stream)
        .stderr(Stdio::null())
        .output();
    let _ = encoder.wait();
    let probe = probe.ok()?;
    let text = String::from_utf8_lossy(&probe.stdout);
    let mut values = text.lines().next()?.split(',');
    Some((
        values.next()?.trim().parse().ok()?,
        values.next()?.trim().parse().ok()?,
    ))
}

fn list_encoder_names(ffmpeg: &Path) -> Result<HashSet<String>> {
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;

    if !output.status.success() {
        return Err(Error::Other(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }

    let mut names = HashSet::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let mut parts = line.split_whitespace();
        let Some(flags) = parts.next() else {
            continue;
        };
        if !flags.starts_with('V') {
            continue;
        }
        if let Some(name) = parts.next() {
            names.insert(name.to_string());
        }
    }
    Ok(names)
}

#[derive(Debug, Clone, Copy, Default)]
struct FilterSupport {
    tonemap: bool,
    zscale: bool,
    vidstabdetect: bool,
    vidstabtransform: bool,
    deshake: bool,
}

fn check_filters(ffmpeg: &Path) -> FilterSupport {
    let Ok(output) = Command::new(ffmpeg)
        .args(["-hide_banner", "-filters"])
        .output()
    else {
        return FilterSupport::default();
    };

    let mut support = FilterSupport::default();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        for token in line.split_whitespace() {
            match token {
                "tonemap" => support.tonemap = true,
                "zscale" => support.zscale = true,
                "vidstabdetect" => support.vidstabdetect = true,
                "vidstabtransform" => support.vidstabtransform = true,
                "deshake" => support.deshake = true,
                _ => {}
            }
        }
    }
    support
}

fn test_encoder(ffmpeg: &Path, name: &str) -> bool {
    let mut command = Command::new(ffmpeg);
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:r=30",
        "-frames:v",
        "1",
    ]);

    if name.ends_with("_vaapi") {
        let Some(device) = vaapi_device() else {
            return false;
        };
        command.args(["-vaapi_device", &device, "-vf", "format=nv12,hwupload"]);
    } else if name.ends_with("_qsv") {
        command.args([
            "-init_hw_device",
            "qsv=hw",
            "-filter_hw_device",
            "hw",
            "-vf",
            "format=nv12,hwupload",
        ]);
    }

    command.args(["-c:v", name]);

    if name.ends_with("_vaapi") {
        command.args([
            "-rc_mode", "VBR", "-b:v", "8M", "-maxrate", "12M", "-bufsize", "24M",
        ]);
    } else if name.ends_with("_qsv") {
        command.args(["-preset", "veryfast", "-global_quality", "20"]);
    } else if name.ends_with("_nvenc") {
        command.args(["-preset", "p4", "-rc", "vbr", "-cq", "20", "-b:v", "0"]);
    } else if name.ends_with("_amf") {
        command.args(["-quality", "speed", "-rc", "vbr_peak", "-b:v", "8M"]);
    } else if name == "libx264" {
        command.args(["-preset", "veryfast", "-crf", "23"]);
    } else if name == "libx265" {
        command.args(["-preset", "veryfast", "-crf", "28"]);
    } else if name == "libsvtav1" {
        command.args(["-preset", "10", "-crf", "40"]);
    }

    command.args(["-f", "null", "-"]);
    command.stdout(Stdio::null()).stderr(Stdio::null());

    let Ok(mut child) = command.spawn() else {
        return false;
    };

    match child.wait_timeout(Duration::from_secs(12)) {
        Ok(Some(status)) => status.success(),
        Ok(None) => {
            let _ = child.kill();
            let _ = child.wait();
            false
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorte_hevc_solo_cuando_sobra_imagen() {
        assert_eq!(hevc_crop_filter((3840, 2160), (3840, 2160)), None);
        assert_eq!(
            hevc_crop_filter((1920, 1080), (1920, 1088)).as_deref(),
            Some("hevc_metadata=crop_right=0:crop_bottom=8")
        );
        assert_eq!(
            hevc_crop_filter((720, 1280), (768, 1280)).as_deref(),
            Some("hevc_metadata=crop_right=48:crop_bottom=0")
        );
        assert_eq!(hevc_crop_filter((1920, 1080), (1280, 720)), None);
    }
}

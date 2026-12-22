use crate::error::{Error, Result};
use crate::util::{ffprobe_bin, parse_rate, which};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub path: String,
    pub format_name: String,
    pub duration_sec: f64,
    pub size_bytes: u64,
    pub bit_rate: u64,
    pub video: VideoInfo,
    pub audio: Option<AudioInfo>,
    pub is_hdr: bool,
    pub hdr: Option<HdrInfo>,
    pub is_vfr: bool,
    pub rotation: i32,
    pub display_width: u32,
    pub display_height: u32,
    /// Aviso cuando el archivo abierto era un proxy de cámara y se cambió por
    /// el original (o no se encontró).
    #[serde(default)]
    pub source_note: Option<String>,
}

impl MediaInfo {
    /// Fuente SDR de rango completo, habitual en móviles y cámaras de acción.
    pub fn is_full_range_sdr(&self) -> bool {
        !self.is_hdr
            && (self.video.color_range.as_deref() == Some("pc")
                || self.video.pix_fmt.starts_with("yuvj"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HdrInfo {
    pub format: String,
    pub transfer: String,
    pub primaries: String,
    pub matrix: String,
    pub mastering_display: Option<String>,
    pub max_cll: Option<u32>,
    pub max_fall: Option<u32>,
    pub dovi_profile: Option<u8>,
    #[serde(default)]
    pub hdr10plus: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    pub codec: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub fps_rational: String,
    pub bit_rate: u64,
    pub pix_fmt: String,
    pub color_space: Option<String>,
    pub color_transfer: Option<String>,
    pub color_primaries: Option<String>,
    pub color_range: Option<String>,
    pub profile: Option<String>,
    pub level: Option<i64>,
    pub nb_frames: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioInfo {
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub bit_rate: u64,
}

pub fn probe_media(path: impl AsRef<Path>) -> Result<MediaInfo> {
    let path = path.as_ref();
    if !path.is_file() {
        return Err(Error::FileNotFound(path.to_path_buf()));
    }

    let ffprobe = ffprobe_bin().ok_or(Error::FfprobeNotFound)?;
    let output = Command::new(&ffprobe)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .map_err(|source| Error::Process {
            tool: "ffprobe".to_string(),
            source,
        })?;

    if !output.status.success() {
        return Err(Error::ProbeFailed(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }

    let root: Value = serde_json::from_slice(&output.stdout)?;
    let info = parse_probe(path, &root)?;
    if info.video.width > 0 && info.video.height > 0 {
        return Ok(info);
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(extension.as_str(), "webp" | "gif" | "apng" | "svg") {
        let mut candidates: Vec<std::path::PathBuf> = Vec::new();
        if let Some(path) = which("ffprobe") {
            candidates.push(path);
        }
        if let Some(home) = std::env::var_os("HOME") {
            for relative in [".local/bin/ffprobe", "bin/ffprobe"] {
                let candidate = std::path::PathBuf::from(&home).join(relative);
                if candidate.is_file() && !candidates.contains(&candidate) {
                    candidates.push(candidate);
                }
            }
        }
        for candidate in [
            std::path::PathBuf::from("/usr/local/bin/ffprobe"),
            std::path::PathBuf::from("/usr/bin/ffprobe"),
        ] {
            if candidate.is_file() && !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        }
        for alternative in candidates {
            if alternative == ffprobe {
                continue;
            }
            let retry = Command::new(alternative)
                .args([
                    "-v",
                    "error",
                    "-print_format",
                    "json",
                    "-show_format",
                    "-show_streams",
                ])
                .arg(path)
                .output();
            if let Ok(retry) = retry
                && retry.status.success()
                && let Ok(retry_root) = serde_json::from_slice::<Value>(&retry.stdout)
                && let Ok(alternative_info) = parse_probe(path, &retry_root)
                && alternative_info.video.width > 0
                && alternative_info.video.height > 0
            {
                return Ok(alternative_info);
            }
        }
    }
    Ok(info)
}

fn parse_probe(path: &Path, root: &Value) -> Result<MediaInfo> {
    let format = root.get("format").ok_or_else(|| {
        Error::ProbeFailed("ffprobe no devolvió información de formato".to_string())
    })?;

    let streams = root
        .get("streams")
        .and_then(Value::as_array)
        .ok_or_else(|| Error::ProbeFailed("ffprobe no devolvió streams".to_string()))?;

    let video_stream = streams
        .iter()
        .find(|stream| {
            stream.get("codec_type").and_then(Value::as_str) == Some("video")
                && stream
                    .get("disposition")
                    .and_then(|d| d.get("attached_pic"))
                    .and_then(Value::as_i64)
                    != Some(1)
        })
        .ok_or(Error::NoVideoStream)?;

    let width = number_u64(video_stream.get("width")).unwrap_or(0) as u32;
    let height = number_u64(video_stream.get("height")).unwrap_or(0) as u32;

    let avg_rate = video_stream
        .get("avg_frame_rate")
        .and_then(Value::as_str)
        .and_then(parse_rate);
    let r_rate = video_stream
        .get("r_frame_rate")
        .and_then(Value::as_str)
        .and_then(parse_rate);

    let fps = avg_rate.or(r_rate).unwrap_or(0.0);
    let fps_rational = if avg_rate.is_some() {
        video_stream
            .get("avg_frame_rate")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    } else {
        video_stream
            .get("r_frame_rate")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };

    let is_vfr = match (avg_rate, r_rate) {
        (Some(a), Some(r)) if r > 0.0 => ((a - r).abs() / r) > 0.02,
        _ => false,
    };

    let raw_rotation = stream_rotation(video_stream);
    let rotation = raw_rotation.rem_euclid(360);
    let swap = rotation == 90 || rotation == 270;
    let display_width = if swap { height } else { width };
    let display_height = if swap { width } else { height };

    let color_space = video_stream
        .get("color_space")
        .and_then(Value::as_str)
        .map(str::to_string);
    let color_transfer = video_stream
        .get("color_transfer")
        .and_then(Value::as_str)
        .map(str::to_string);
    let color_primaries = video_stream
        .get("color_primaries")
        .and_then(Value::as_str)
        .map(str::to_string);

    let hdr_hint = matches!(
        color_transfer.as_deref(),
        Some("smpte2084") | Some("arib-std-b67")
    ) || color_primaries.as_deref() == Some("bt2020");

    let hdr = if hdr_hint {
        probe_hdr_info(
            path,
            color_transfer.as_deref(),
            color_primaries.as_deref(),
            color_space.as_deref(),
        )
    } else {
        None
    };
    let is_hdr = hdr.is_some();

    let audio = streams
        .iter()
        .find(|stream| stream.get("codec_type").and_then(Value::as_str) == Some("audio"))
        .map(|stream| AudioInfo {
            codec: stream
                .get("codec_name")
                .and_then(Value::as_str)
                .unwrap_or("desconocido")
                .to_string(),
            sample_rate: number_u64(stream.get("sample_rate")).unwrap_or(0) as u32,
            channels: number_u64(stream.get("channels")).unwrap_or(0) as u32,
            bit_rate: number_u64(stream.get("bit_rate")).unwrap_or(0),
        });

    let duration_sec = format
        .get("duration")
        .and_then(Value::as_str)
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(0.0);
    let size_bytes = format
        .get("size")
        .and_then(Value::as_str)
        .and_then(|value| value.parse::<u64>().ok())
        .or_else(|| std::fs::metadata(path).ok().map(|m| m.len()))
        .unwrap_or(0);
    let bit_rate = format
        .get("bit_rate")
        .and_then(Value::as_str)
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);

    Ok(MediaInfo {
        path: path.to_string_lossy().to_string(),
        format_name: format
            .get("format_name")
            .and_then(Value::as_str)
            .unwrap_or("desconocido")
            .to_string(),
        duration_sec,
        size_bytes,
        bit_rate,
        video: VideoInfo {
            codec: video_stream
                .get("codec_name")
                .and_then(Value::as_str)
                .unwrap_or("desconocido")
                .to_string(),
            width,
            height,
            fps,
            fps_rational,
            bit_rate: number_u64(video_stream.get("bit_rate")).unwrap_or(0),
            pix_fmt: video_stream
                .get("pix_fmt")
                .and_then(Value::as_str)
                .unwrap_or("yuv420p")
                .to_string(),
            color_space,
            color_transfer,
            color_primaries,
            color_range: video_stream
                .get("color_range")
                .and_then(Value::as_str)
                .map(str::to_string),
            profile: video_stream
                .get("profile")
                .and_then(Value::as_str)
                .map(str::to_string),
            level: video_stream.get("level").and_then(Value::as_i64),
            nb_frames: video_stream
                .get("nb_frames")
                .and_then(Value::as_str)
                .and_then(|value| value.parse::<u64>().ok()),
        },
        audio,
        is_hdr,
        hdr,
        is_vfr,
        rotation,
        display_width,
        display_height,
        source_note: None,
    })
}

#[derive(Default)]
struct FrameHdrData {
    mastering_display: Option<String>,
    max_cll: Option<u32>,
    max_fall: Option<u32>,
    dovi_profile: Option<u8>,
    hdr10plus: bool,
}

fn probe_hdr_info(
    path: &Path,
    transfer: Option<&str>,
    primaries: Option<&str>,
    matrix: Option<&str>,
) -> Option<HdrInfo> {
    let frame_data = probe_frame_hdr_data(path).unwrap_or_default();
    let dovi_profile = frame_data.dovi_profile;

    let format = if dovi_profile.is_some() {
        "dolbyVision"
    } else {
        match transfer {
            Some("smpte2084") => "hdr10",
            Some("arib-std-b67") => "hlg",
            _ => return None,
        }
    };

    Some(HdrInfo {
        format: format.to_string(),
        transfer: transfer.unwrap_or_default().to_string(),
        primaries: primaries.unwrap_or_default().to_string(),
        matrix: matrix.unwrap_or_default().to_string(),
        mastering_display: frame_data.mastering_display,
        max_cll: frame_data.max_cll,
        max_fall: frame_data.max_fall,
        dovi_profile,
        hdr10plus: frame_data.hdr10plus,
    })
}

fn probe_frame_hdr_data(path: &Path) -> Option<FrameHdrData> {
    let ffprobe = ffprobe_bin()?;
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-read_intervals",
            "%+#3",
            "-show_frames",
            "-show_entries",
            "frame=side_data_list",
            "-print_format",
            "json",
        ])
        .arg(path)
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let root: Value = serde_json::from_slice(&output.stdout).ok()?;
    let frames = root.get("frames").and_then(Value::as_array)?;
    let mut data = FrameHdrData::default();

    for frame in frames {
        let Some(side_data) = frame.get("side_data_list").and_then(Value::as_array) else {
            continue;
        };

        for item in side_data {
            let kind = item
                .get("side_data_type")
                .and_then(Value::as_str)
                .unwrap_or_default();

            if kind.contains("Mastering display metadata") {
                if let Some(formatted) = format_x265_master_display(item) {
                    data.mastering_display = Some(formatted);
                }
            } else if kind.contains("Content light level metadata") {
                data.max_cll = number_u64(item.get("max_content")).map(|value| value as u32);
                data.max_fall = number_u64(item.get("max_average")).map(|value| value as u32);
            } else if kind.contains("DOVI configuration record") || kind.contains("Dolby Vision") {
                data.dovi_profile = number_u64(item.get("dv_profile"))
                    .or_else(|| number_u64(item.get("profile")))
                    .map(|value| value as u8);
            } else if kind.contains("2094") || kind.contains("HDR10+") || kind.contains("HDR10Plus") {
                data.hdr10plus = true;
            }
        }
    }

    Some(data)
}

fn format_x265_master_display(data: &Value) -> Option<String> {
    let red_x = parse_rational_value(data.get("red_x")?)?;
    let red_y = parse_rational_value(data.get("red_y")?)?;
    let green_x = parse_rational_value(data.get("green_x")?)?;
    let green_y = parse_rational_value(data.get("green_y")?)?;
    let blue_x = parse_rational_value(data.get("blue_x")?)?;
    let blue_y = parse_rational_value(data.get("blue_y")?)?;
    let white_x = parse_rational_value(data.get("white_point_x")?)?;
    let white_y = parse_rational_value(data.get("white_point_y")?)?;
    let min_luminance = parse_rational_value(data.get("min_luminance")?)?;
    let max_luminance = parse_rational_value(data.get("max_luminance")?)?;

    let xy = |value: f64| (value * 50_000.0).round() as i64;
    let luminance = |value: f64| (value * 10_000.0).round() as i64;

    Some(format!(
        "G({},{})B({},{})R({},{})WP({},{})L({},{})",
        xy(green_x),
        xy(green_y),
        xy(blue_x),
        xy(blue_y),
        xy(red_x),
        xy(red_y),
        xy(white_x),
        xy(white_y),
        luminance(max_luminance),
        luminance(min_luminance)
    ))
}

fn parse_rational_value(value: &Value) -> Option<f64> {
    if let Some(text) = value.as_str() {
        if let Some((numerator, denominator)) = text.split_once('/') {
            let numerator: f64 = numerator.parse().ok()?;
            let denominator: f64 = denominator.parse().ok()?;
            if denominator == 0.0 {
                None
            } else {
                Some(numerator / denominator)
            }
        } else {
            text.parse().ok()
        }
    } else {
        value.as_f64()
    }
}

fn stream_rotation(stream: &Value) -> i32 {
    if let Some(side_data) = stream.get("side_data_list").and_then(Value::as_array) {
        for item in side_data {
            if let Some(rotation) = item.get("rotation").and_then(Value::as_i64) {
                return rotation as i32;
            }
        }
    }

    stream
        .get("tags")
        .and_then(|tags| tags.get("rotate"))
        .and_then(Value::as_str)
        .and_then(|value| value.parse::<i32>().ok())
        .unwrap_or(0)
}

fn number_u64(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.parse().ok(),
        _ => None,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFileInfo {
    pub path: String,
    pub duration_sec: f64,
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u32,
}

pub fn probe_audio(path: impl AsRef<Path>) -> Result<AudioFileInfo> {
    let path = path.as_ref();
    if !path.is_file() {
        return Err(Error::FileNotFound(path.to_path_buf()));
    }

    let ffprobe = ffprobe_bin().ok_or(Error::FfprobeNotFound)?;
    let output = Command::new(&ffprobe)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .map_err(|source| Error::Process {
            tool: "ffprobe".to_string(),
            source,
        })?;

    if !output.status.success() {
        return Err(Error::ProbeFailed(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }

    let root: Value = serde_json::from_slice(&output.stdout)?;
    let streams = root
        .get("streams")
        .and_then(Value::as_array)
        .ok_or_else(|| Error::ProbeFailed("ffprobe no devolvió streams".to_string()))?;
    let stream = streams
        .iter()
        .find(|stream| stream.get("codec_type").and_then(Value::as_str) == Some("audio"))
        .ok_or_else(|| Error::Other("El archivo no tiene pista de audio.".to_string()))?;

    let format = root.get("format");
    let duration_sec = format
        .and_then(|format| format.get("duration"))
        .and_then(Value::as_str)
        .and_then(|value| value.parse::<f64>().ok())
        .or_else(|| {
            stream
                .get("duration")
                .and_then(Value::as_str)
                .and_then(|value| value.parse::<f64>().ok())
        })
        .unwrap_or(0.0);

    Ok(AudioFileInfo {
        path: path.to_string_lossy().to_string(),
        duration_sec,
        codec: stream
            .get("codec_name")
            .and_then(Value::as_str)
            .unwrap_or("desconocido")
            .to_string(),
        sample_rate: number_u64(stream.get("sample_rate")).unwrap_or(48_000) as u32,
        channels: number_u64(stream.get("channels")).unwrap_or(2) as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn formatea_mastering_display_para_x265() {
        let data = json!({
            "red_x": "34000/50000",
            "red_y": "16000/50000",
            "green_x": "13250/50000",
            "green_y": "34500/50000",
            "blue_x": "7500/50000",
            "blue_y": "3000/50000",
            "white_point_x": "15635/50000",
            "white_point_y": "16450/50000",
            "min_luminance": "1/10000",
            "max_luminance": "10000000/10000"
        });

        assert_eq!(
            format_x265_master_display(&data).unwrap(),
            "G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)"
        );
    }

    #[test]
    fn parsea_racionales_de_ffprobe() {
        let value = parse_rational_value(&json!("34000/50000")).unwrap();
        assert!((value - 0.68).abs() < 1e-9);
        assert_eq!(parse_rational_value(&json!(1)), Some(1.0));
    }

    #[test]
    fn probe_audio_lee_wav_sencillo() {
        use std::io::Write;
        let path = std::env::temp_dir().join(format!("vc-audio-{}.wav", std::process::id()));
        let sample_rate = 48_000u32;
        let channels = 2u16;
        let bits = 16u16;
        let frames = sample_rate;
        let data_len = frames * channels as u32 * (bits as u32 / 8);
        let mut file = std::fs::File::create(&path).unwrap();
        file.write_all(b"RIFF").unwrap();
        file.write_all(&(36 + data_len).to_le_bytes()).unwrap();
        file.write_all(b"WAVEfmt ").unwrap();
        file.write_all(&16u32.to_le_bytes()).unwrap();
        file.write_all(&1u16.to_le_bytes()).unwrap();
        file.write_all(&channels.to_le_bytes()).unwrap();
        file.write_all(&sample_rate.to_le_bytes()).unwrap();
        file.write_all(&(sample_rate * channels as u32 * 2).to_le_bytes())
            .unwrap();
        file.write_all(&(channels * 2).to_le_bytes()).unwrap();
        file.write_all(&bits.to_le_bytes()).unwrap();
        file.write_all(b"data").unwrap();
        file.write_all(&data_len.to_le_bytes()).unwrap();
        file.write_all(&vec![0u8; data_len as usize]).unwrap();
        drop(file);

        let info = probe_audio(&path).expect("probe audio");
        assert!(
            (info.duration_sec - 1.0).abs() < 0.1,
            "{}",
            info.duration_sec
        );
        assert_eq!(info.sample_rate, 48_000);
        assert_eq!(info.channels, 2);
        assert_eq!(info.codec, "pcm_s16le");
        let _ = std::fs::remove_file(path);
    }
}

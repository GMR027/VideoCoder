//! Pasada previa con IA: superresolución (Real-ESRGAN) e interpolación de
//! fotogramas (RIFE). Genera un video intermedio casi sin pérdidas que después
//! sigue el camino normal (filtros, búsqueda de calidad y codificación).
//!
//! Se procesa por segmentos para acotar el disco: extraer fotogramas → IA →
//! codificar el segmento → borrar fotogramas. Con interpolación, cada segmento
//! incluye el primer fotograma del siguiente para no perder la transición.

use super::models::{AiTool, GpuVendor, binary_path, model_dir, ncnn_tuning};
use crate::error::{Error, Result};
use crate::probe::MediaInfo;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Fotogramas de la fuente por segmento.
const SEGMENT_FRAMES: usize = 240;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPrepass {
    /// Factor del modelo (Real-ESRGAN x4plus siempre amplía ×4; luego se
    /// reduce a `output_width`×`output_height`).
    pub upscale: bool,
    /// Multiplicador de fotogramas (2 = 30→60, 4 = 30→120).
    pub fps_multiplier: u32,
    pub source_fps: f64,
    pub output_width: u32,
    pub output_height: u32,
}

impl AiPrepass {
    pub fn output_fps(&self) -> f64 {
        self.source_fps * self.fps_multiplier as f64
    }

    pub fn describe(&self) -> String {
        let mut parts = Vec::new();
        if self.upscale {
            parts.push(format!(
                "superresolución a {}×{}",
                self.output_width, self.output_height
            ));
        }
        if self.fps_multiplier > 1 {
            parts.push(format!(
                "interpolación a {:.0} fps",
                self.output_fps()
            ));
        }
        format!("IA local: {}", parts.join(" y "))
    }
}

fn even(value: f64) -> u32 {
    let rounded = value.round().max(2.0) as u32;
    rounded - rounded % 2
}

/// Decide la pasada de IA. `target_short_side` es el lado corto de la salida
/// del preset (p. ej. 1080 o 2160).
pub fn plan_prepass(
    info: &MediaInfo,
    target_short_side: Option<u32>,
    upscale_ai: bool,
    fps_target: Option<u32>,
) -> Option<AiPrepass> {
    plan_prepass_dims(
        info.display_width,
        info.display_height,
        info.video.fps,
        target_short_side,
        upscale_ai,
        fps_target,
    )
}

/// Igual que [`plan_prepass`], pero desde las dimensiones y fps de la fuente
/// (útil antes de renderizar una composición del Editor).
pub fn plan_prepass_dims(
    width: u32,
    height: u32,
    fps: f64,
    target_short_side: Option<u32>,
    upscale_ai: bool,
    fps_target: Option<u32>,
) -> Option<AiPrepass> {
    let width = width.max(1);
    let height = height.max(1);
    let short = width.min(height);
    let upscale = upscale_ai
        && target_short_side
            .map(|target| target as f64 > short as f64 * 1.15)
            .unwrap_or(false);
    let source_fps = if fps > 0.0 { fps } else { 30.0 };
    let fps_multiplier = match fps_target {
        Some(target) if target as f64 > source_fps * 1.4 => {
            let ratio = target as f64 / source_fps;
            if ratio >= 3.0 { 4 } else { 2 }
        }
        _ => 1,
    };
    if !upscale && fps_multiplier == 1 {
        return None;
    }
    let factor = if upscale {
        target_short_side.unwrap_or(short) as f64 / short as f64
    } else {
        1.0
    };
    Some(AiPrepass {
        upscale,
        fps_multiplier,
        source_fps,
        output_width: even(width as f64 * factor),
        output_height: even(height as f64 * factor),
    })
}

/// Segmentos `(primer fotograma, fotogramas propios, incluye solapamiento)`.
pub fn segments(total_frames: usize, overlap: bool) -> Vec<(usize, usize, bool)> {
    let mut result = Vec::new();
    let mut start = 0;
    while start < total_frames {
        let count = SEGMENT_FRAMES.min(total_frames - start);
        let has_next = start + count < total_frames;
        result.push((start, count, overlap && has_next));
        start += count;
    }
    result
}

/// Formato de los fotogramas intermedios: PNG hasta 1080p, JPEG de máxima
/// calidad por encima (un PNG 4K ocupa ~15 MB).
pub fn frame_ext(width: u32, height: u32) -> &'static str {
    if width as u64 * height as u64 > 2_100_000 { "jpg" } else { "png" }
}

/// Extrae `count` fotogramas desde `start_frame` del tramo.
pub fn build_extract_args(
    input: &str,
    start_sec: f64,
    fps: f64,
    start_frame: usize,
    count: usize,
    out_dir: &Path,
    ext: &str,
) -> Vec<String> {
    let seek = start_sec + start_frame as f64 / fps;
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-ss".into(),
        format!("{seek:.4}"),
        "-i".into(),
        input.to_string(),
        "-an".into(),
        "-frames:v".into(),
        count.to_string(),
        "-fps_mode".into(),
        "passthrough".into(),
    ];
    if ext == "jpg" {
        args.extend(["-q:v".into(), "1".into(), "-qmin".into(), "1".into()]);
    }
    args.push(out_dir.join(format!("%08d.{ext}")).to_string_lossy().to_string());
    args
}

pub fn build_upscale_args(in_dir: &Path, out_dir: &Path, ext: &str, vendor: GpuVendor) -> Vec<String> {
    let (tile, threads) = ncnn_tuning(vendor);
    vec![
        "-i".into(),
        in_dir.to_string_lossy().to_string(),
        "-o".into(),
        out_dir.to_string_lossy().to_string(),
        "-n".into(),
        "realesrgan-x4plus".into(),
        "-s".into(),
        "4".into(),
        "-m".into(),
        model_dir(AiTool::Upscale).to_string_lossy().to_string(),
        "-t".into(),
        tile.to_string(),
        "-j".into(),
        threads.into(),
        "-f".into(),
        ext.into(),
    ]
}

pub fn build_interpolate_args(
    in_dir: &Path,
    out_dir: &Path,
    target_frames: usize,
    ext: &str,
    vendor: GpuVendor,
) -> Vec<String> {
    let (_, threads) = ncnn_tuning(vendor);
    vec![
        "-i".into(),
        in_dir.to_string_lossy().to_string(),
        "-o".into(),
        out_dir.to_string_lossy().to_string(),
        "-n".into(),
        target_frames.to_string(),
        "-m".into(),
        model_dir(AiTool::Interpolate).to_string_lossy().to_string(),
        "-j".into(),
        threads.into(),
        "-f".into(),
        format!("%08d.{ext}"),
    ]
}

/// Codifica un segmento de fotogramas casi sin pérdidas, ya a la resolución
/// final.
pub fn build_segment_args(
    frames_dir: &Path,
    ext: &str,
    fps: f64,
    prepass: &AiPrepass,
    output: &Path,
) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-framerate".into(),
        format!("{fps:.5}"),
        "-i".into(),
        frames_dir.join(format!("%08d.{ext}")).to_string_lossy().to_string(),
        "-vf".into(),
        format!(
            "scale={}:{}:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p",
            prepass.output_width, prepass.output_height
        ),
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "veryfast".into(),
        "-crf".into(),
        "6".into(),
        "-color_range".into(),
        "tv".into(),
        "-colorspace".into(),
        "bt709".into(),
        "-color_primaries".into(),
        "bt709".into(),
        "-color_trc".into(),
        "bt709".into(),
        output.to_string_lossy().to_string(),
    ]
}

/// Une los segmentos y añade el audio original del tramo.
pub fn build_concat_args(
    list: &Path,
    source: &str,
    start_sec: f64,
    duration_sec: f64,
    has_audio: bool,
    output: &Path,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-f".into(),
        "concat".into(),
        "-safe".into(),
        "0".into(),
        "-i".into(),
        list.to_string_lossy().to_string(),
    ];
    if has_audio {
        args.extend([
            "-ss".into(),
            format!("{start_sec:.4}"),
            "-t".into(),
            format!("{duration_sec:.4}"),
            "-i".into(),
            source.to_string(),
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "1:a:0".into(),
            "-c:a".into(),
            "flac".into(),
        ]);
    }
    args.extend([
        "-c:v".into(),
        "copy".into(),
        output.to_string_lossy().to_string(),
    ]);
    args
}

fn list_frames(dir: &Path) -> Result<Vec<PathBuf>> {
    let mut frames: Vec<PathBuf> = std::fs::read_dir(dir)?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file())
        .collect();
    frames.sort();
    Ok(frames)
}

/// Qué ejecuta cada paso.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrepassTool {
    Ffmpeg,
    Upscale,
    Interpolate,
}

/// Ejecuta la pasada de IA y devuelve la ruta del video intermedio.
#[allow(clippy::too_many_arguments)]
pub fn run_prepass(
    prepass: &AiPrepass,
    info: &MediaInfo,
    start_sec: f64,
    duration_sec: f64,
    work_dir: &Path,
    vendor: GpuVendor,
    run: &mut dyn FnMut(PrepassTool, &[String]) -> Result<()>,
    progress: &mut dyn FnMut(f64, String),
) -> Result<PathBuf> {
    if prepass.upscale && binary_path(AiTool::Upscale).is_none() {
        return Err(Error::Other("Real-ESRGAN no está instalado.".to_string()));
    }
    if prepass.fps_multiplier > 1 && binary_path(AiTool::Interpolate).is_none() {
        return Err(Error::Other("RIFE no está instalado.".to_string()));
    }
    std::fs::create_dir_all(work_dir)?;
    let total_frames = ((duration_sec * prepass.source_fps).round() as usize).max(1);
    let interpolating = prepass.fps_multiplier > 1;
    let source_ext = frame_ext(info.display_width, info.display_height);
    let out_ext = frame_ext(prepass.output_width, prepass.output_height);
    let list_path = work_dir.join("segmentos.txt");
    let mut list = String::new();
    let plan = segments(total_frames, interpolating);

    for (index, (start, count, overlap)) in plan.iter().copied().enumerate() {
        progress(
            index as f64 / plan.len() as f64,
            format!("{} · segmento {}/{}", prepass.describe(), index + 1, plan.len()),
        );
        let seg_dir = work_dir.join(format!("seg{index:04}"));
        let raw = seg_dir.join("fuente");
        std::fs::create_dir_all(&raw)?;
        let extract = count + usize::from(overlap);
        run(
            PrepassTool::Ffmpeg,
            &build_extract_args(
                &info.path,
                start_sec,
                prepass.source_fps,
                start,
                extract,
                &raw,
                source_ext,
            ),
        )?;
        let mut current = raw.clone();
        let mut ext = source_ext;

        if prepass.upscale {
            let up = seg_dir.join("escalado");
            std::fs::create_dir_all(&up)?;
            run(PrepassTool::Upscale, &build_upscale_args(&current, &up, out_ext, vendor))?;
            current = up;
            ext = out_ext;
        }

        if interpolating {
            let extracted = list_frames(&current)?.len();
            let target = if overlap {
                (extracted - 1) * prepass.fps_multiplier as usize + 1
            } else {
                extracted * prepass.fps_multiplier as usize
            };
            let interp = seg_dir.join("interpolado");
            std::fs::create_dir_all(&interp)?;
            run(
                PrepassTool::Interpolate,
                &build_interpolate_args(&current, &interp, target, ext, vendor),
            )?;
            if overlap
                && let Some(last) = list_frames(&interp)?.last()
            {
                // El último es el primer fotograma del siguiente segmento.
                std::fs::remove_file(last)?;
            }
            current = interp;
        }

        let segment = work_dir.join(format!("seg{index:04}.mkv"));
        run(
            PrepassTool::Ffmpeg,
            &build_segment_args(&current, ext, prepass.output_fps(), prepass, &segment),
        )?;
        let _ = std::fs::remove_dir_all(&seg_dir);
        list.push_str(&format!(
            "file '{}'\n",
            segment.to_string_lossy().replace('\'', "'\\''")
        ));
    }

    std::fs::write(&list_path, list)?;
    let output = work_dir.join("intermedio-ia.mkv");
    progress(1.0, format!("{} · uniendo segmentos", prepass.describe()));
    run(
        PrepassTool::Ffmpeg,
        &build_concat_args(
            &list_path,
            &info.path,
            start_sec,
            duration_sec,
            info.audio.is_some(),
            &output,
        ),
    )?;
    for (index, _) in plan.iter().enumerate() {
        let _ = std::fs::remove_file(work_dir.join(format!("seg{index:04}.mkv")));
    }
    let _ = std::fs::remove_file(&list_path);
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::probe::VideoInfo;

    fn info(width: u32, height: u32, fps: f64) -> MediaInfo {
        MediaInfo {
            path: "/v/clip.mp4".into(),
            format_name: "mp4".into(),
            duration_sec: 10.0,
            size_bytes: 0,
            bit_rate: 0,
            video: VideoInfo {
                codec: "h264".into(),
                width,
                height,
                fps,
                fps_rational: "30/1".into(),
                bit_rate: 0,
                pix_fmt: "yuv420p".into(),
                color_space: None,
                color_transfer: None,
                color_primaries: None,
                color_range: None,
                profile: None,
                level: None,
                nb_frames: None,
            },
            audio: None,
            is_hdr: false,
            hdr: None,
            is_vfr: false,
            rotation: 0,
            display_width: width,
            display_height: height,
            source_note: None,
        }
    }

    #[test]
    fn decide_escalar_e_interpolar() {
        let proxy = info(1280, 720, 29.97);
        let pass = plan_prepass(&proxy, Some(1080), true, None).unwrap();
        assert!(pass.upscale);
        assert_eq!((pass.output_width, pass.output_height), (1920, 1080));
        assert_eq!(pass.fps_multiplier, 1);

        let fluid = plan_prepass(&info(3840, 2160, 30.0), Some(2160), true, Some(120)).unwrap();
        assert!(!fluid.upscale);
        assert_eq!(fluid.fps_multiplier, 4);
        assert!((fluid.output_fps() - 120.0).abs() < 1e-9);

        assert!(plan_prepass(&info(1920, 1080, 60.0), Some(1080), true, Some(60)).is_none());
    }

    #[test]
    fn segmentos_con_solapamiento() {
        let parts = segments(500, true);
        assert_eq!(parts, vec![(0, 240, true), (240, 240, true), (480, 20, false)]);
        assert_eq!(segments(100, false), vec![(0, 100, false)]);
    }

    #[test]
    fn argumentos_de_las_herramientas() {
        let up = build_upscale_args(Path::new("/a"), Path::new("/b"), "png", GpuVendor::Amd);
        assert!(up.windows(2).any(|pair| pair == ["-n", "realesrgan-x4plus"]));
        assert!(up.windows(2).any(|pair| pair == ["-t", "256"]));
        let rife = build_interpolate_args(Path::new("/a"), Path::new("/b"), 481, "jpg", GpuVendor::Nvidia);
        assert!(rife.windows(2).any(|pair| pair == ["-n", "481"]));
        assert!(rife.windows(2).any(|pair| pair == ["-f", "%08d.jpg"]));
        let extract = build_extract_args("/v/c.mp4", 2.0, 30.0, 240, 241, Path::new("/t"), "jpg");
        assert!(extract.windows(2).any(|pair| pair == ["-ss", "10.0000"]));
        assert!(extract.windows(2).any(|pair| pair == ["-frames:v", "241"]));
    }
}

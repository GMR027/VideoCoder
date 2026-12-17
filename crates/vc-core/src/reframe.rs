use crate::error::{Error, Result};
use crate::util::ffmpeg_bin;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

pub const REFRAME_FPS: f64 = 2.0;
pub const REFRAME_FRAME_WIDTH: usize = 160;
pub const REFRAME_FRAME_HEIGHT: usize = 90;
const FRAME_SIZE: usize = REFRAME_FRAME_WIDTH * REFRAME_FRAME_HEIGHT * 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReframeSample {
    /// Segundos relativos al inicio del rango analizado.
    pub time_sec: f64,
    /// Centro horizontal estimado del sujeto (0 = izquierda, 1 = derecha).
    pub center_x: f64,
    /// Centro vertical estimado del sujeto (0 = arriba, 1 = abajo).
    pub center_y: f64,
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReframeAnalysis {
    pub duration_sec: f64,
    pub samples: Vec<ReframeSample>,
}

/// Extrae fotogramas pequeños a 2 fps para analizar el sujeto sin decodificar
/// el video a resolución completa.
pub fn build_reframe_args(path: &str, start_sec: f64, duration_sec: f64) -> Vec<String> {
    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into()];
    if start_sec.is_finite() && start_sec > 0.0 {
        args.extend(["-ss".into(), format!("{start_sec:.3}")]);
    }
    if duration_sec.is_finite() && duration_sec > 0.0 {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    args.extend([
        "-i".into(),
        path.to_string(),
        "-an".into(),
        "-vf".into(),
        format!(
            "fps={REFRAME_FPS},scale={REFRAME_FRAME_WIDTH}:{REFRAME_FRAME_HEIGHT}:flags=fast_bilinear"
        ),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgb24".into(),
        "pipe:1".into(),
    ]);
    args
}

pub fn analyze_reframe(path: &str, start_sec: f64, duration_sec: f64) -> Result<ReframeAnalysis> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let args = build_reframe_args(path, start_sec, duration_sec);
    let output = Command::new(ffmpeg)
        .args(&args)
        .output()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;
    if !output.status.success() {
        return Err(Error::EncodeFailed(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    let bytes = output.stdout;
    if bytes.len() < FRAME_SIZE {
        return Err(Error::Other(
            "No se pudieron extraer fotogramas para el auto-reframe.".to_string(),
        ));
    }
    let frames = bytes.len() / FRAME_SIZE;
    let actual_duration = if duration_sec.is_finite() && duration_sec > 0.0 {
        duration_sec
    } else {
        frames as f64 / REFRAME_FPS
    };
    let samples = analyze_rgb_frames(&bytes, actual_duration);
    Ok(ReframeAnalysis {
        duration_sec: actual_duration,
        samples,
    })
}

/// Heurística local y sin modelos externos: prioriza tonos de piel y, si no
/// aparecen, usa energía de bordes y movimiento entre fotogramas.
pub fn analyze_rgb_frames(bytes: &[u8], duration_sec: f64) -> Vec<ReframeSample> {
    let width = REFRAME_FRAME_WIDTH;
    let height = REFRAME_FRAME_HEIGHT;
    let frame_pixels = width * height;
    let frame_count = bytes.len() / FRAME_SIZE;
    if frame_count == 0 {
        return Vec::new();
    }

    let mut previous_luma: Option<Vec<f32>> = None;
    let mut smoothed = (0.5, 0.5, 0.0);
    let mut samples = Vec::with_capacity(frame_count);

    for frame_index in 0..frame_count {
        let frame = &bytes[frame_index * FRAME_SIZE..(frame_index + 1) * FRAME_SIZE];
        let mut luma = vec![0f32; frame_pixels];
        let mut skin_columns = vec![0f32; width];
        let mut skin_rows = vec![0f32; height];
        let mut skin_total = 0.0f32;

        for y in 0..height {
            for x in 0..width {
                let offset = (y * width + x) * 3;
                let r = frame[offset] as f32;
                let g = frame[offset + 1] as f32;
                let b = frame[offset + 2] as f32;
                luma[y * width + x] = 0.299 * r + 0.587 * g + 0.114 * b;

                let max_channel = r.max(g).max(b);
                let min_channel = r.min(g).min(b);
                let sum = (r + g + b).max(1.0);
                let rgb_rule = r > 95.0
                    && g > 40.0
                    && b > 20.0
                    && (max_channel - min_channel) > 15.0
                    && (r - g).abs() > 15.0
                    && r > g
                    && r > b;
                let norm_rule = {
                    let rn = r / sum;
                    let gn = g / sum;
                    rn > 0.34 && rn < 0.58 && gn > 0.24 && gn < 0.42 && (rn - gn) > 0.04
                };
                if rgb_rule || norm_rule {
                    skin_columns[x] += 1.0;
                    skin_rows[y] += 1.0;
                    skin_total += 1.0;
                }
            }
        }

        let (raw_x, raw_y, confidence) = if skin_total >= 8.0 {
            let weighted_x: f32 = skin_columns
                .iter()
                .enumerate()
                .map(|(x, weight)| (x as f32 + 0.5) * weight)
                .sum();
            let weighted_y: f32 = skin_rows
                .iter()
                .enumerate()
                .map(|(y, weight)| (y as f32 + 0.5) * weight)
                .sum();
            (
                weighted_x / (skin_total * width as f32),
                weighted_y / (skin_total * height as f32),
                (skin_total / (frame_pixels as f32 * 0.03)).clamp(0.25, 1.0),
            )
        } else {
            let mut column_weights = vec![0f32; width];
            let mut row_weights = vec![0f32; height];
            for y in 0..height {
                for x in 0..width {
                    let index = y * width + x;
                    let value = luma[index];
                    let mut weight = 0f32;
                    if x + 1 < width {
                        weight += (value - luma[index + 1]).abs() / 255.0;
                    }
                    if y + 1 < height {
                        weight += (value - luma[index + width]).abs() / 255.0;
                    }
                    if let Some(previous) = &previous_luma {
                        weight += (value - previous[index]).abs() / 255.0 * 2.0;
                    }
                    column_weights[x] += weight;
                    row_weights[y] += weight;
                }
            }
            let total: f32 = column_weights.iter().sum();
            if total > 2.0 {
                let weighted_x: f32 = column_weights
                    .iter()
                    .enumerate()
                    .map(|(x, weight)| (x as f32 + 0.5) * weight)
                    .sum();
                let weighted_y: f32 = row_weights
                    .iter()
                    .enumerate()
                    .map(|(y, weight)| (y as f32 + 0.5) * weight)
                    .sum();
                let row_total: f32 = row_weights.iter().sum::<f32>().max(0.001);
                (
                    weighted_x / (total * width as f32),
                    weighted_y / (row_total * height as f32),
                    (total / (frame_pixels as f32 * 0.02)).clamp(0.05, 0.7),
                )
            } else {
                (0.5, 0.5, 0.0)
            }
        };

        let alpha = if confidence > 0.05 { 0.45 } else { 0.18 };
        smoothed.0 += (raw_x.clamp(0.0, 1.0) - smoothed.0) * alpha;
        smoothed.1 += (raw_y.clamp(0.0, 1.0) - smoothed.1) * alpha;
        smoothed.2 += (confidence - smoothed.2) * 0.4;
        samples.push(ReframeSample {
            time_sec: frame_index as f64 / REFRAME_FPS,
            center_x: smoothed.0.clamp(0.0, 1.0) as f64,
            center_y: smoothed.1.clamp(0.0, 1.0) as f64,
            confidence: smoothed.2.clamp(0.0, 1.0) as f64,
        });
        previous_luma = Some(luma);
    }

    let _ = duration_sec;
    samples
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame_with_block(block_center_x: usize, width: usize, height: usize) -> Vec<u8> {
        let mut frame = vec![30u8; width * height * 3];
        let block_w = 18;
        let block_h = 36;
        let start_x = block_center_x.saturating_sub(block_w / 2);
        let start_y = (height - block_h) / 2;
        for y in start_y..(start_y + block_h).min(height) {
            for x in start_x..(start_x + block_w).min(width) {
                let offset = (y * width + x) * 3;
                frame[offset] = 200;
                frame[offset + 1] = 140;
                frame[offset + 2] = 110;
            }
        }
        frame
    }

    #[test]
    fn args_extraen_fotogramas_pequenos() {
        let args = build_reframe_args("/tmp/video.mp4", 1.5, 4.0);
        assert!(args.windows(2).any(|pair| pair == ["-ss", "1.500"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "4.000"]));
        assert!(args.iter().any(|arg| arg.contains("fps=2")));
        assert!(args.iter().any(|arg| arg.contains("scale=160:90")));
        assert!(args.iter().any(|arg| arg == "rawvideo"));
        assert!(args.iter().any(|arg| arg == "rgb24"));
    }

    #[test]
    fn sigue_un_bloque_de_piel_en_movimiento() {
        let mut bytes = Vec::new();
        for center in [30usize, 50, 80, 110, 130] {
            bytes.extend_from_slice(&frame_with_block(
                center,
                REFRAME_FRAME_WIDTH,
                REFRAME_FRAME_HEIGHT,
            ));
        }
        let samples = analyze_rgb_frames(&bytes, 2.5);
        assert_eq!(samples.len(), 5);
        assert!(samples.iter().all(|sample| sample.confidence > 0.2));
        let first = samples.first().unwrap().center_x;
        let last = samples.last().unwrap().center_x;
        assert!(last > first + 0.25, "first={first} last={last}");
        for sample in &samples {
            assert!((0.0..=1.0).contains(&sample.center_x));
        }
    }

    #[test]
    fn sin_sujeto_claro_cae_al_centro() {
        let dark_frame = vec![20u8; FRAME_SIZE];
        let bytes: Vec<u8> = (0..3).flat_map(|_| dark_frame.clone()).collect();
        let samples = analyze_rgb_frames(&bytes, 1.5);
        assert_eq!(samples.len(), 3);
        let last = samples.last().unwrap();
        assert!((last.center_x - 0.5).abs() < 0.05);
        assert!((last.center_y - 0.5).abs() < 0.05);
    }
}

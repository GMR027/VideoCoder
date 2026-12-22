//! Detección de cortes de escena con el filtro `scdet` de FFmpeg.
//!
//! No usa modelos ni descargas: analiza el video con una sola pasada y
//! devuelve los instantes de corte (tiempo absoluto dentro del archivo fuente)
//! con su puntuación. El Editor los convierte a tiempo de timeline para dividir
//! clips en escenas.

use crate::error::{Error, Result};
use crate::util::ffmpeg_bin;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

pub const DEFAULT_SCENE_THRESHOLD: f64 = 10.0;
pub const DEFAULT_MIN_SHOT_SEC: f64 = 1.0;

/// Corte detectado en el archivo fuente (segundos desde el inicio del archivo).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SceneCut {
    pub time_sec: f64,
    pub score: f64,
}

/// Resultado de analizar un tramo del archivo.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SceneAnalysis {
    /// Duración del tramo analizado (segundos).
    pub duration_sec: f64,
    /// Tiempo de inicio del tramo dentro del archivo fuente.
    pub start_sec: f64,
    /// Umbral `scdet` usado (mayor = menos cortes).
    pub threshold: f64,
    /// Duración mínima de cada toma (los cortes más cercanos se descartan).
    pub min_shot_sec: f64,
    /// Cortes en segundos absolutos del archivo fuente.
    pub cuts: Vec<SceneCut>,
}

pub fn normalize_threshold(threshold: f64) -> f64 {
    if threshold.is_finite() {
        threshold.clamp(1.0, 50.0)
    } else {
        DEFAULT_SCENE_THRESHOLD
    }
}

pub fn normalize_min_shot(seconds: f64) -> f64 {
    if seconds.is_finite() {
        seconds.clamp(0.1, 30.0)
    } else {
        DEFAULT_MIN_SHOT_SEC
    }
}

fn normalize_start(start_sec: f64) -> f64 {
    if start_sec.is_finite() && start_sec > 0.0 {
        start_sec
    } else {
        0.0
    }
}

/// Argumentos de FFmpeg para detectar cambios de escena en un tramo.
pub fn build_scdet_args(
    input: &str,
    start_sec: f64,
    duration_sec: f64,
    threshold: f64,
) -> Vec<String> {
    let start = normalize_start(start_sec);
    let threshold = normalize_threshold(threshold);
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-nostats".into(),
        "-loglevel".into(),
        "info".into(),
    ];
    if start > 0.0 {
        args.extend(["-ss".into(), format!("{start:.3}")]);
    }
    args.extend(["-i".into(), input.to_string()]);
    if duration_sec.is_finite() && duration_sec > 0.0 {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    args.extend([
        "-an".into(),
        "-vf".into(),
        format!("scdet=threshold={threshold:.2}"),
        "-progress".into(),
        "pipe:1".into(),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]);
    args
}

fn parse_number_after(line: &str, marker: &str) -> Option<f64> {
    let index = line.find(marker)?;
    let rest = &line[index + marker.len()..];
    let token = rest
        .trim_start()
        .split(|ch: char| ch == ',' || ch.is_whitespace())
        .next()?;
    token
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
}

/// Extrae los cortes de las líneas de log de `scdet`.
///
/// `offset_sec` se suma al tiempo relativo que informa FFmpeg cuando se
/// analiza un tramo con `-ss`.
pub fn parse_scdet_output(raw: &str, offset_sec: f64) -> Vec<SceneCut> {
    let offset = normalize_start(offset_sec);
    let mut cuts: Vec<SceneCut> = Vec::new();
    for line in raw.lines() {
        if !line.contains("lavfi.scd.") {
            continue;
        }
        let Some(time) = parse_number_after(line, "lavfi.scd.time:") else {
            continue;
        };
        let score = parse_number_after(line, "lavfi.scd.score:").unwrap_or(0.0);
        let time_sec = (offset + time).max(0.0);
        if let Some(existing) = cuts
            .iter_mut()
            .find(|cut| (cut.time_sec - time_sec).abs() < 1e-3)
        {
            if score > existing.score {
                existing.score = score;
            }
            continue;
        }
        cuts.push(SceneCut { time_sec, score });
    }
    cuts.sort_by(|left, right| left.time_sec.total_cmp(&right.time_sec));
    cuts
}

/// Filtra cortes demasiado juntos o pegados a los bordes para respetar la
/// duración mínima de toma. `start_sec` y `duration_sec` definen el tramo.
pub fn filter_scene_cuts(
    cuts: &[SceneCut],
    start_sec: f64,
    duration_sec: f64,
    min_shot_sec: f64,
) -> Vec<SceneCut> {
    let start = normalize_start(start_sec);
    let duration = if duration_sec.is_finite() && duration_sec > 0.0 {
        duration_sec
    } else {
        return Vec::new();
    };
    let min_shot = normalize_min_shot(min_shot_sec);
    let end = start + duration;
    let mut boundary = start;
    let mut kept = Vec::new();
    let mut sorted: Vec<SceneCut> = cuts
        .iter()
        .filter(|cut| cut.time_sec > start && cut.time_sec < end)
        .cloned()
        .collect();
    sorted.sort_by(|left, right| left.time_sec.total_cmp(&right.time_sec));
    for cut in sorted {
        if cut.time_sec - boundary >= min_shot && end - cut.time_sec >= min_shot {
            boundary = cut.time_sec;
            kept.push(cut);
        }
    }
    kept
}

/// Construye el análisis final a partir de la salida de FFmpeg.
pub fn finalize_scene_analysis(
    raw: &str,
    start_sec: f64,
    duration_sec: f64,
    threshold: f64,
    min_shot_sec: f64,
) -> SceneAnalysis {
    let start = normalize_start(start_sec);
    let cuts = filter_scene_cuts(
        &parse_scdet_output(raw, start),
        start,
        duration_sec,
        min_shot_sec,
    );
    SceneAnalysis {
        duration_sec: duration_sec.max(0.0),
        start_sec: start,
        threshold: normalize_threshold(threshold),
        min_shot_sec: normalize_min_shot(min_shot_sec),
        cuts,
    }
}

/// Analiza un archivo de forma síncrona (sin progreso incremental).
pub fn detect_scenes(
    input: &Path,
    start_sec: f64,
    duration_sec: f64,
    threshold: f64,
    min_shot_sec: f64,
) -> Result<SceneAnalysis> {
    if !input.is_file() {
        return Err(Error::FileNotFound(input.to_path_buf()));
    }
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let start = normalize_start(start_sec);
    let duration = if duration_sec.is_finite() && duration_sec > 0.0 {
        duration_sec
    } else {
        return Err(Error::InvalidDuration(duration_sec));
    };
    let args = build_scdet_args(&input.to_string_lossy(), start, duration, threshold);
    let output = Command::new(ffmpeg)
        .args(&args)
        .output()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(Error::EncodeFailed(stderr.trim().to_string()));
    }
    Ok(finalize_scene_analysis(
        &stderr,
        start,
        duration,
        threshold,
        min_shot_sec,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = "\
[Parsed_scdet_0 @ 0x1] lavfi.scd.score: 15.625, lavfi.scd.time: 1
[Parsed_scdet_0 @ 0x1] lavfi.scd.score: 22.5, lavfi.scd.time: 4.2
[Parsed_scdet_0 @ 0x1] lavfi.scd.score: 12.0, lavfi.scd.time: 4.5
";

    #[test]
    fn parsea_puntuacion_y_tiempo() {
        let cuts = parse_scdet_output(LOG, 0.0);
        assert_eq!(
            cuts,
            vec![
                SceneCut {
                    time_sec: 1.0,
                    score: 15.625
                },
                SceneCut {
                    time_sec: 4.2,
                    score: 22.5
                },
                SceneCut {
                    time_sec: 4.5,
                    score: 12.0
                },
            ]
        );
    }

    #[test]
    fn suma_desplazamiento_y_deduplica() {
        let raw = "\
[scdet] lavfi.scd.score: 10.0, lavfi.scd.time: 2.5
[scdet] lavfi.scd.score: 14.0, lavfi.scd.time: 2.5
";
        let cuts = parse_scdet_output(raw, 10.0);
        assert_eq!(
            cuts,
            vec![SceneCut {
                time_sec: 12.5,
                score: 14.0
            }]
        );
    }

    #[test]
    fn respeta_duracion_minima_y_bordes() {
        let cuts = vec![
            SceneCut {
                time_sec: 0.4,
                score: 20.0,
            },
            SceneCut {
                time_sec: 1.2,
                score: 20.0,
            },
            SceneCut {
                time_sec: 1.5,
                score: 20.0,
            },
            SceneCut {
                time_sec: 3.0,
                score: 20.0,
            },
            SceneCut {
                time_sec: 5.8,
                score: 20.0,
            },
        ];
        let kept = filter_scene_cuts(&cuts, 0.0, 6.0, 1.0);
        let times: Vec<f64> = kept.iter().map(|cut| cut.time_sec).collect();
        assert_eq!(times, vec![1.2, 3.0]);
    }

    #[test]
    fn argumentos_incluyen_tramo_umbral_y_progreso() {
        let args = build_scdet_args("/tmp/v.mp4", 2.0, 5.5, 8.0);
        assert!(args.windows(2).any(|pair| pair == ["-ss", "2.000"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "5.500"]));
        assert!(args.windows(2).any(|pair| pair == ["-vf", "scdet=threshold=8.00"]));
        assert!(args.windows(2).any(|pair| pair == ["-progress", "pipe:1"]));
        assert!(build_scdet_args("/tmp/v.mp4", 0.0, 1.0, 10.0)
            .iter()
            .all(|arg| arg != "-ss"));
    }

    #[test]
    fn analisis_final_mapea_tiempos_absolutos() {
        let analysis = finalize_scene_analysis(LOG, 10.0, 6.0, 10.0, 1.0);
        let times: Vec<f64> = analysis.cuts.iter().map(|cut| cut.time_sec).collect();
        assert_eq!(times, vec![11.0, 14.2]);
        assert_eq!(analysis.start_sec, 10.0);
        assert_eq!(analysis.threshold, 10.0);
    }
}

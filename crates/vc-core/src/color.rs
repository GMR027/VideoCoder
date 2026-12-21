use crate::error::{Error, Result};
use crate::util::ffmpeg_bin;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutoColorSuggestion {
    /// -100..100 (0 = sin cambio)
    pub brightness: f64,
    /// -100..100 (0 = sin cambio)
    pub contrast: f64,
    /// 0..200 (100 = sin cambio)
    pub saturation: f64,
    /// -100..100 (positivo = cálido)
    pub temperature: f64,
    /// -100..100 (positivo = magenta)
    pub tint: f64,
    /// 0..100
    pub sharpness: f64,
}

impl Default for AutoColorSuggestion {
    fn default() -> Self {
        Self {
            brightness: 0.0,
            contrast: 0.0,
            saturation: 100.0,
            temperature: 0.0,
            tint: 0.0,
            sharpness: 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignalStats {
    pub frames: u64,
    pub yavg: f64,
    pub ymin: f64,
    pub ymax: f64,
    pub uavg: f64,
    pub vavg: f64,
    pub satavg: f64,
}

/// Analiza fotogramas muestreados a 1 fps con `signalstats`.
pub fn build_signalstats_args(path: &str, start_sec: f64, duration_sec: f64) -> Vec<String> {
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
        "fps=1,scale=160:-2,signalstats,metadata=print:file=-".into(),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]);
    args
}

pub fn parse_signalstats(raw: &str) -> SignalStats {
    #[derive(Default)]
    struct Acc {
        sum: f64,
        count: u64,
    }
    let mut yavg = Acc::default();
    let mut ymin = Acc::default();
    let mut ymax = Acc::default();
    let mut uavg = Acc::default();
    let mut vavg = Acc::default();
    let mut satavg = Acc::default();
    let mut frames = 0u64;
    let mut frame_marker_seen = false;

    for line in raw.lines() {
        let line = line.trim();
        if line.starts_with("frame:") {
            if frame_marker_seen {
                frames += 1;
            } else {
                frame_marker_seen = true;
                frames = 1;
            }
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let Ok(parsed) = value.trim().parse::<f64>() else {
            continue;
        };
        if !parsed.is_finite() {
            continue;
        }
        let target = match key.trim() {
            "lavfi.signalstats.YAVG" => &mut yavg,
            "lavfi.signalstats.YMIN" => &mut ymin,
            "lavfi.signalstats.YMAX" => &mut ymax,
            "lavfi.signalstats.UAVG" => &mut uavg,
            "lavfi.signalstats.VAVG" => &mut vavg,
            "lavfi.signalstats.SATAVG" => &mut satavg,
            _ => continue,
        };
        target.sum += parsed;
        target.count += 1;
    }

    let mean = |acc: &Acc, fallback: f64| {
        if acc.count > 0 {
            acc.sum / acc.count as f64
        } else {
            fallback
        }
    };
    if frames == 0 {
        frames = yavg.count.max(ymin.count).max(satavg.count);
    }
    SignalStats {
        frames,
        yavg: mean(&yavg, 120.0),
        ymin: mean(&ymin, 16.0),
        ymax: mean(&ymax, 235.0),
        uavg: mean(&uavg, 128.0),
        vavg: mean(&vavg, 128.0),
        satavg: mean(&satavg, 80.0),
    }
}

pub fn suggest_from_stats(stats: &SignalStats) -> AutoColorSuggestion {
    if stats.frames == 0 {
        return AutoColorSuggestion::default();
    }
    let round1 = |value: f64| (value * 10.0).round() / 10.0;
    let brightness = ((120.0 - stats.yavg) / 255.0 * 100.0).clamp(-20.0, 20.0);
    let range = (stats.ymax - stats.ymin).max(10.0);
    let contrast = if range < 190.0 {
        ((190.0 / range).min(1.6) - 1.0) * 100.0
    } else if range > 225.0 {
        ((215.0 / range).max(0.85) - 1.0) * 100.0
    } else {
        0.0
    }
    .clamp(-20.0, 25.0);
    let mut saturation = ((76.0 / stats.satavg.max(15.0)) * 100.0).clamp(88.0, 118.0);
    if (saturation - 100.0).abs() < 2.0 {
        saturation = 100.0;
    }
    let temperature = (((stats.uavg - 128.0) - (stats.vavg - 128.0)) * 0.9).clamp(-30.0, 30.0);
    let tint = (-((stats.uavg - 128.0) + (stats.vavg - 128.0)) * 0.8).clamp(-25.0, 25.0);
    AutoColorSuggestion {
        brightness: round1(brightness),
        contrast: round1(contrast),
        saturation: round1(saturation),
        temperature: round1(temperature),
        tint: round1(tint),
        sharpness: 0.0,
    }
}

pub fn analyze_auto_color(
    path: &str,
    start_sec: f64,
    duration_sec: f64,
) -> Result<AutoColorSuggestion> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let args = build_signalstats_args(path, start_sec, duration_sec);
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
    let raw = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let stats = parse_signalstats(&raw);
    if stats.frames == 0 {
        return Err(Error::Other(
            "No se pudieron leer estadísticas de color del archivo.".to_string(),
        ));
    }
    Ok(suggest_from_stats(&stats))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"
frame:0    pts:0       pts_time:0
lavfi.signalstats.YMIN=22
lavfi.signalstats.YAVG=105.995
lavfi.signalstats.YMAX=210
lavfi.signalstats.UAVG=132.345
lavfi.signalstats.VAVG=130.649
lavfi.signalstats.SATAVG=92.28
frame:1    pts:1       pts_time:1
lavfi.signalstats.YMIN=30
lavfi.signalstats.YAVG=110.005
lavfi.signalstats.YMAX=230
lavfi.signalstats.UAVG=131.655
lavfi.signalstats.VAVG=129.351
lavfi.signalstats.SATAVG=87.72
"#;

    #[test]
    fn parsea_estadisticas_por_fotograma() {
        let stats = parse_signalstats(SAMPLE);
        assert_eq!(stats.frames, 2);
        assert!((stats.yavg - 108.0).abs() < 0.01);
        assert!((stats.ymin - 26.0).abs() < 0.01);
        assert!((stats.ymax - 220.0).abs() < 0.01);
        assert!((stats.uavg - 132.0).abs() < 0.01);
        assert!((stats.satavg - 90.0).abs() < 0.01);
    }

    #[test]
    fn sugiere_correccion_para_imagen_oscura_y_azulada() {
        let stats = SignalStats {
            frames: 3,
            yavg: 80.0,
            ymin: 20.0,
            ymax: 120.0,
            uavg: 140.0,
            vavg: 122.0,
            satavg: 60.0,
        };
        let suggestion = suggest_from_stats(&stats);
        assert!(suggestion.brightness > 5.0);
        assert!(suggestion.contrast > 10.0);
        assert!(suggestion.temperature > 0.0);
        assert!(suggestion.saturation >= 100.0);
    }

    #[test]
    fn sin_datos_devuelve_valores_neutros() {
        let suggestion = suggest_from_stats(&SignalStats::default());
        assert_eq!(suggestion, AutoColorSuggestion::default());
    }

    #[test]
    fn argumentos_incluyen_signalstats_y_rango() {
        let args = build_signalstats_args("/tmp/video.mp4", 2.0, 10.0);
        assert!(args.windows(2).any(|pair| pair == ["-ss", "2.000"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "10.000"]));
        assert!(
            args.iter()
                .any(|arg| arg.contains("signalstats") && arg.contains("metadata=print"))
        );
    }
}

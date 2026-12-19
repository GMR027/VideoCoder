use crate::error::{Error, Result};
use crate::util::filter_path;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const STABILIZATION_CACHE_VERSION: &str = "stabilize-v1";
pub const VIDSTAB_DETECT_SHAKINESS: u8 = 6;
pub const VIDSTAB_DETECT_ACCURACY: u8 = 12;
pub const VIDSTAB_DETECT_STEPSIZE: u8 = 6;
pub const VIDSTAB_DETECT_MINCONTRAST: f64 = 0.25;

/// Motor disponible para estabilizar la imagen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StabilizationEngine {
    Vidstab,
    Deshake,
}

impl StabilizationEngine {
    pub fn label(self) -> &'static str {
        match self {
            Self::Vidstab => "vidstab (2 pasadas)",
            Self::Deshake => "deshake (1 pasada)",
        }
    }
}

/// Presets de estabilización. Todos son CPU: `vidstab` necesita dos pasadas y
/// `deshake` una sola.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum StabilizationPreset {
    #[default]
    Off,
    Soft,
    Balanced,
    Strong,
    Action,
    Tripod,
}

impl StabilizationPreset {
    pub fn is_active(self) -> bool {
        !matches!(self, Self::Off)
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Off => "Desactivado",
            Self::Soft => "Suave",
            Self::Balanced => "Equilibrado",
            Self::Strong => "Fuerte",
            Self::Action => "Acción",
            Self::Tripod => "Trípode",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum StabilizationCrop {
    #[default]
    Keep,
    Black,
}

impl StabilizationCrop {
    pub fn filter_value(self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Black => "black",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum StabilizationInterpolation {
    None,
    Linear,
    Bilinear,
    #[default]
    Bicubic,
}

impl StabilizationInterpolation {
    pub fn filter_value(self) -> &'static str {
        match self {
            Self::None => "no",
            Self::Linear => "linear",
            Self::Bilinear => "bilinear",
            Self::Bicubic => "bicubic",
        }
    }
}

/// Configuración de estabilización guardada en Ajustes, en la cola y en cada
/// clip del Editor. Los campos `None` heredan el valor del preset.
#[allow(clippy::approx_constant)]
const MAX_STABILIZATION_ANGLE: f64 = 3.14;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StabilizationSettings {
    #[serde(default)]
    pub preset: StabilizationPreset,
    #[serde(default)]
    pub smoothing: Option<u32>,
    #[serde(default)]
    pub zoom: Option<f64>,
    #[serde(default)]
    pub crop: Option<StabilizationCrop>,
    #[serde(default)]
    pub max_shift: Option<i32>,
    #[serde(default)]
    pub max_angle: Option<f64>,
    #[serde(default)]
    pub interpolation: Option<StabilizationInterpolation>,
    #[serde(default)]
    pub tripod: Option<bool>,
}

impl StabilizationSettings {
    pub fn is_active(&self) -> bool {
        self.preset.is_active()
    }

    /// Mezcla el preset con los ajustes avanzados y normaliza rangos.
    pub fn resolved(&self) -> ResolvedStabilization {
        let (
            base_smoothing,
            base_tripod,
            base_max_shift,
            base_max_angle,
        ) = match self.preset {
            StabilizationPreset::Off | StabilizationPreset::Balanced => {
                (15, false, 80, 0.035)
            }
            StabilizationPreset::Soft => (10, false, 40, 0.02),
            StabilizationPreset::Strong => (30, false, 120, 0.05),
            StabilizationPreset::Action => (8, false, 160, 0.07),
            StabilizationPreset::Tripod => (15, true, 80, 0.035),
        };
        let smoothing = self
            .smoothing
            .unwrap_or(base_smoothing)
            .min(1000);
        let zoom = self.zoom.unwrap_or(0.0).clamp(-100.0, 100.0);
        let crop = self.crop.unwrap_or_default();
        let max_shift = self
            .max_shift
            .unwrap_or(base_max_shift)
            .clamp(-1, 500);
        let max_angle = self
            .max_angle
            .filter(|value| value.is_finite())
            .unwrap_or(base_max_angle)
            .clamp(-1.0, MAX_STABILIZATION_ANGLE);
        let interpolation = self.interpolation.unwrap_or_default();
        let tripod = self.tripod.unwrap_or(base_tripod);
        ResolvedStabilization {
            preset: self.preset,
            smoothing,
            zoom,
            crop,
            max_shift,
            max_angle,
            interpolation,
            tripod,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ResolvedStabilization {
    pub preset: StabilizationPreset,
    pub smoothing: u32,
    pub zoom: f64,
    pub crop: StabilizationCrop,
    pub max_shift: i32,
    pub max_angle: f64,
    pub interpolation: StabilizationInterpolation,
    pub tripod: bool,
}

impl ResolvedStabilization {
    pub fn effective_smoothing(self) -> u32 {
        if self.tripod { 0 } else { self.smoothing }
    }

    pub fn relative(self) -> u8 {
        if self.tripod { 0 } else { 1 }
    }
}

/// Elige el motor según el soporte real del FFmpeg detectado.
pub fn resolve_stabilization_engine(
    settings: &StabilizationSettings,
    has_vidstab: bool,
    has_deshake: bool,
) -> Result<Option<StabilizationEngine>> {
    if !settings.is_active() {
        return Ok(None);
    }
    if has_vidstab {
        return Ok(Some(StabilizationEngine::Vidstab));
    }
    if has_deshake {
        return Ok(Some(StabilizationEngine::Deshake));
    }
    Err(Error::Other(
        "Este FFmpeg no incluye los filtros vidstabdetect/vidstabtransform ni deshake. \
         Instala una versión con libvidstab para estabilizar."
            .to_string(),
    ))
}

/// Filtro de la pasada 1 (`vidstabdetect`). Se usan siempre los mismos
/// parámetros de detección para poder reutilizar el `.trf` entre presets.
/// No se indica `fileformat=ascii` porque FFmpeg 6.x (Ubuntu) no soporta esa
/// opción; se usa el formato binario TRF1, común a todas las versiones.
pub fn vidstab_detect_filter(result: &Path) -> String {
    format!(
        "vidstabdetect=shakiness={VIDSTAB_DETECT_SHAKINESS}:accuracy={VIDSTAB_DETECT_ACCURACY}:stepsize={VIDSTAB_DETECT_STEPSIZE}:mincontrast={VIDSTAB_DETECT_MINCONTRAST:.3}:result={}",
        filter_path(result)
    )
}

/// Argumentos FFmpeg de la pasada de análisis (`vidstabdetect` → `.trf`).
pub fn build_vidstab_detect_args(
    input: &str,
    start_sec: f64,
    duration_sec: f64,
    result: &Path,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostats".into(),
        "-y".into(),
    ];
    if start_sec.is_finite() && start_sec > 0.0 {
        args.extend(["-ss".into(), format!("{start_sec:.3}")]);
    }
    args.extend(["-i".into(), input.to_string()]);
    if duration_sec.is_finite() && duration_sec > 0.0 {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    args.extend([
        "-an".into(),
        "-vf".into(),
        vidstab_detect_filter(result),
        "-progress".into(),
        "pipe:1".into(),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]);
    args
}

/// Filtro de la pasada 2 (`vidstabtransform`), listo para ir al inicio de la
/// cadena de filtros del video.
pub fn build_vidstab_transform_filter(trf_path: &Path, settings: &StabilizationSettings) -> String {
    let params = settings.resolved();
    format!(
        "vidstabtransform=input={}:smoothing={}:optalgo=opt:maxshift={}:maxangle={:.3}:crop={}:relative={}:zoom={:.2}:optzoom=1:zoomspeed=0.25:interpol={}:tripod={}",
        filter_path(trf_path),
        params.effective_smoothing(),
        params.max_shift,
        params.max_angle,
        params.crop.filter_value(),
        params.relative(),
        params.zoom,
        params.interpolation.filter_value(),
        u8::from(params.tripod)
    )
}

/// Filtro `deshake` de una pasada usado como respaldo cuando no hay `vidstab`.
pub fn build_deshake_filter(settings: &StabilizationSettings) -> String {
    let params = settings.resolved();
    let base_range = match params.preset {
        StabilizationPreset::Off => 16,
        StabilizationPreset::Soft => 8,
        StabilizationPreset::Balanced => 16,
        StabilizationPreset::Strong => 24,
        StabilizationPreset::Action => 32,
        StabilizationPreset::Tripod => 16,
    };
    let range = if let Some(max_shift) = settings.max_shift
        && max_shift > 0
    {
        max_shift.clamp(1, 64)
    } else {
        base_range
    };
    format!(
        "deshake=rx={range}:ry={range}:edge=mirror:blocksize=8:contrast=125:search=exhaustive"
    )
}

/// Resultado del análisis de vibración (`Analizar vibración`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilizationAnalysis {
    pub engine: StabilizationEngine,
    pub duration_sec: f64,
    pub frames_analyzed: u64,
    pub mean_motion_px: f64,
    pub peak_motion_px: f64,
    pub jitter_px: f64,
    pub shake_score: f64,
    pub suggested_preset: StabilizationPreset,
}

struct RawTrfMotion {
    frames: u64,
    mean_motion: f64,
    peak_motion: f64,
    jitter: f64,
}

fn compute_motion_stats(frames: &[Option<(f64, f64)>]) -> RawTrfMotion {
    let mut previous_mean: Option<(f64, f64)> = None;
    let mut frame_motions: Vec<f64> = Vec::new();
    let mut peak = 0.0f64;
    let mut jitter_sum = 0.0f64;
    let mut jitter_count = 0u64;

    for frame in frames {
        let Some((mean_dx, mean_dy)) = *frame else {
            continue;
        };
        let magnitude = (mean_dx * mean_dx + mean_dy * mean_dy).sqrt();
        frame_motions.push(magnitude);
        peak = peak.max(magnitude);
        if let Some((prev_dx, prev_dy)) = previous_mean {
            let delta = ((mean_dx - prev_dx).powi(2) + (mean_dy - prev_dy).powi(2)).sqrt();
            jitter_sum += delta;
            jitter_count += 1;
        }
        previous_mean = Some((mean_dx, mean_dy));
    }

    let mean_motion = if frame_motions.is_empty() {
        0.0
    } else {
        frame_motions.iter().sum::<f64>() / frame_motions.len() as f64
    };
    let jitter = if jitter_count == 0 {
        0.0
    } else {
        jitter_sum / jitter_count as f64
    };
    RawTrfMotion {
        frames: frames.len() as u64,
        mean_motion,
        peak_motion: peak,
        jitter,
    }
}

fn parse_ascii_trf_frames(raw: &str) -> Vec<Option<(f64, f64)>> {
    let mut frames = Vec::new();
    for line in raw.lines() {
        if !line.starts_with("Frame ") {
            continue;
        }
        let mut dx_sum = 0.0f64;
        let mut dy_sum = 0.0f64;
        let mut count = 0u64;
        let mut search_from = 0usize;
        while let Some(relative) = line[search_from..].find("(LM ") {
            let start = search_from + relative + 4;
            let Some(end_relative) = line[start..].find(')') else {
                break;
            };
            let body = &line[start..start + end_relative];
            let mut values = body.split_whitespace();
            let dx = values.next().and_then(|value| value.parse::<f64>().ok());
            let dy = values.next().and_then(|value| value.parse::<f64>().ok());
            if let (Some(dx), Some(dy)) = (dx, dy)
                && dx.is_finite()
                && dy.is_finite()
            {
                dx_sum += dx;
                dy_sum += dy;
                count += 1;
            }
            search_from = start + end_relative + 1;
        }
        frames.push(if count > 0 {
            Some((dx_sum / count as f64, dy_sum / count as f64))
        } else {
            None
        });
    }
    frames
}

fn parse_binary_trf_frames(raw: &[u8]) -> Vec<Option<(f64, f64)>> {
    let mut frames = Vec::new();
    if raw.len() < 24 || &raw[0..4] != b"TRF1" {
        return frames;
    }
    // Cabecera: magic (4) + accuracy/shakiness/stepsize (3×i32) + mincontrast (f64).
    let mut offset = 24usize;
    while offset + 8 <= raw.len() {
        let count = i32::from_le_bytes(raw[offset + 4..offset + 8].try_into().unwrap());
        offset += 8;
        if count < 0 {
            break;
        }
        let count = count as usize;
        let needed = match count.checked_mul(26) {
            Some(needed) => needed,
            None => break,
        };
        if offset + needed > raw.len() {
            break;
        }
        let mut dx_sum = 0.0f64;
        let mut dy_sum = 0.0f64;
        for _ in 0..count {
            let dx = i16::from_le_bytes(raw[offset..offset + 2].try_into().unwrap()) as f64;
            let dy = i16::from_le_bytes(raw[offset + 2..offset + 4].try_into().unwrap()) as f64;
            dx_sum += dx;
            dy_sum += dy;
            // LocalMotion binario: dx, dy, x, y, size (5×i16) + 2×f64 = 26 bytes.
            offset += 26;
        }
        frames.push(if count > 0 {
            Some((dx_sum / count as f64, dy_sum / count as f64))
        } else {
            None
        });
    }
    frames
}

fn analyze_frames(
    frames: &[Option<(f64, f64)>],
    duration_sec: f64,
    source_height: Option<f64>,
) -> StabilizationAnalysis {
    let raw_motion = compute_motion_stats(frames);
    let scale = source_height
        .filter(|height| height.is_finite() && *height > 0.0)
        .map(|height| 1080.0 / height)
        .unwrap_or(1.0);
    let mean_motion_px = raw_motion.mean_motion * scale;
    let peak_motion_px = raw_motion.peak_motion * scale;
    let jitter_px = raw_motion.jitter * scale;
    let shake_score = (jitter_px / 8.0 * 100.0).clamp(0.0, 100.0);
    StabilizationAnalysis {
        engine: StabilizationEngine::Vidstab,
        duration_sec,
        frames_analyzed: raw_motion.frames,
        mean_motion_px,
        peak_motion_px,
        jitter_px,
        shake_score,
        suggested_preset: suggest_stabilization_preset(jitter_px, mean_motion_px),
    }
}

/// Interpreta el `.trf` ASCII de `vidstabdetect` y mide el movimiento.
/// `source_height` permite normalizar la métrica a 1080p.
pub fn analyze_trf_ascii(
    raw: &str,
    duration_sec: f64,
    source_height: Option<f64>,
) -> StabilizationAnalysis {
    let frames = parse_ascii_trf_frames(raw);
    analyze_frames(&frames, duration_sec, source_height)
}

/// Interpreta el `.trf` generado por `vidstabdetect` (binario TRF1 o ASCII).
pub fn analyze_trf_bytes(
    raw: &[u8],
    duration_sec: f64,
    source_height: Option<f64>,
) -> StabilizationAnalysis {
    let frames = if raw.starts_with(b"TRF1") {
        parse_binary_trf_frames(raw)
    } else if let Ok(text) = std::str::from_utf8(raw) {
        parse_ascii_trf_frames(text)
    } else {
        Vec::new()
    };
    analyze_frames(&frames, duration_sec, source_height)
}

pub fn suggest_stabilization_preset(
    jitter_1080p: f64,
    mean_motion_1080p: f64,
) -> StabilizationPreset {
    if !jitter_1080p.is_finite() || !mean_motion_1080p.is_finite() {
        return StabilizationPreset::Off;
    }
    if jitter_1080p < 0.15 && mean_motion_1080p < 0.4 {
        StabilizationPreset::Off
    } else if jitter_1080p < 1.2 {
        StabilizationPreset::Soft
    } else if jitter_1080p < 3.5 {
        StabilizationPreset::Balanced
    } else if jitter_1080p < 8.0 {
        StabilizationPreset::Strong
    } else {
        StabilizationPreset::Action
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn off_is_inactive_and_engine_none() {
        let settings = StabilizationSettings::default();
        assert!(!settings.is_active());
        assert_eq!(
            resolve_stabilization_engine(&settings, true, true).unwrap(),
            None
        );
    }

    #[test]
    fn engine_prefers_vidstab_then_deshake_then_errors() {
        let settings = StabilizationSettings {
            preset: StabilizationPreset::Balanced,
            ..Default::default()
        };
        assert_eq!(
            resolve_stabilization_engine(&settings, true, true).unwrap(),
            Some(StabilizationEngine::Vidstab)
        );
        assert_eq!(
            resolve_stabilization_engine(&settings, false, true).unwrap(),
            Some(StabilizationEngine::Deshake)
        );
        assert!(resolve_stabilization_engine(&settings, false, false).is_err());
    }

    #[test]
    fn presets_and_advanced_overrides_resolve() {
        let settings = StabilizationSettings {
            preset: StabilizationPreset::Strong,
            smoothing: Some(42),
            zoom: Some(5.5),
            crop: Some(StabilizationCrop::Black),
            max_shift: Some(80),
            max_angle: Some(0.25),
            interpolation: Some(StabilizationInterpolation::Bilinear),
            tripod: Some(false),
        };
        let resolved = settings.resolved();
        assert_eq!(resolved.smoothing, 42);
        assert_eq!(resolved.zoom, 5.5);
        assert_eq!(resolved.crop, StabilizationCrop::Black);
        assert_eq!(resolved.max_shift, 80);
        assert!((resolved.max_angle - 0.25).abs() < 1e-9);
        let strong_default = StabilizationSettings {
            preset: StabilizationPreset::Strong,
            ..Default::default()
        }
        .resolved();
        assert_eq!(strong_default.max_shift, 120);
        assert!((strong_default.max_angle - 0.05).abs() < 1e-9);
        let unlimited = StabilizationSettings {
            preset: StabilizationPreset::Strong,
            max_shift: Some(-1),
            max_angle: Some(-1.0),
            ..Default::default()
        }
        .resolved();
        assert_eq!(unlimited.max_shift, -1);
        assert!((unlimited.max_angle + 1.0).abs() < 1e-9);
        assert_eq!(
            resolved.interpolation,
            StabilizationInterpolation::Bilinear
        );
        assert!(!resolved.tripod);

        let tripod = StabilizationSettings {
            preset: StabilizationPreset::Tripod,
            ..Default::default()
        }
        .resolved();
        assert!(tripod.tripod);
        assert_eq!(tripod.effective_smoothing(), 0);
        assert_eq!(tripod.relative(), 0);
    }

    #[test]
    fn builds_detect_args_for_trimmed_range() {
        let result = PathBuf::from("/tmp/vc cache/test.trf");
        let args = build_vidstab_detect_args("in.mp4", 1.5, 4.0, &result);
        assert!(args.windows(2).any(|pair| pair == ["-ss", "1.500"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "4.000"]));
        let filter = args.iter().find(|arg| arg.starts_with("vidstabdetect=")).unwrap();
        assert!(filter.contains("shakiness=6"));
        assert!(filter.contains("accuracy=12"));
        assert!(!filter.contains("fileformat="));
        assert!(filter.contains("result='/tmp/vc cache/test.trf'"));
        assert!(args.ends_with(&["null".into(), "-".into()]));
    }

    #[test]
    fn builds_transform_and_deshake_filters() {
        let trf = PathBuf::from("/tmp/transforms.trf");
        let settings = StabilizationSettings {
            preset: StabilizationPreset::Action,
            zoom: Some(2.0),
            ..Default::default()
        };
        let filter = build_vidstab_transform_filter(&trf, &settings);
        assert!(filter.starts_with("vidstabtransform=input='/tmp/transforms.trf':"));
        assert!(filter.contains("smoothing=8"));
        assert!(filter.contains("zoom=2.00"));
        assert!(filter.contains("optzoom=1"));
        assert!(filter.contains("crop=keep"));
        assert!(filter.contains("maxshift=160"));
        assert!(filter.contains("maxangle=0.070"));
        assert!(filter.contains("tripod=0"));

        let tripod = StabilizationSettings {
            preset: StabilizationPreset::Tripod,
            ..Default::default()
        };
        let tripod_filter = build_vidstab_transform_filter(&trf, &tripod);
        assert!(tripod_filter.contains("smoothing=0"));
        assert!(tripod_filter.contains("relative=0"));
        assert!(tripod_filter.contains("tripod=1"));

        let deshake = build_deshake_filter(&settings);
        assert_eq!(
            deshake,
            "deshake=rx=32:ry=32:edge=mirror:blocksize=8:contrast=125:search=exhaustive"
        );
        let deshake_limited = build_deshake_filter(&StabilizationSettings {
            preset: StabilizationPreset::Balanced,
            max_shift: Some(12),
            ..Default::default()
        });
        assert!(deshake_limited.contains("rx=12:ry=12"));
    }

    #[test]
    fn parses_trf_motion_and_suggests_preset() {
        let raw = "VID.STAB 1\nFrame 1 (List 0 [])\n\
Frame 2 (List 2 [(LM -6 0 70 38 32 0.8 1.0),(LM -6 0 38 38 32 0.7 0.5)])\n\
Frame 3 (List 2 [(LM 6 0 70 38 32 0.8 1.0),(LM 6 0 38 38 32 0.7 0.5)])\n\
Frame 4 (List 2 [(LM -6 0 70 38 32 0.8 1.0),(LM -6 0 38 38 32 0.7 0.5)])";
        let analysis = analyze_trf_ascii(raw, 1.0, Some(1080.0));
        assert_eq!(analysis.engine, StabilizationEngine::Vidstab);
        assert_eq!(analysis.frames_analyzed, 4);
        assert!((analysis.mean_motion_px - 6.0).abs() < 1e-9);
        assert!((analysis.jitter_px - 12.0).abs() < 1e-9);
        assert_eq!(analysis.suggested_preset, StabilizationPreset::Action);
        assert!(analysis.shake_score > 90.0);

        // A la mitad de altura la misma vibración equivale al doble en 1080p.
        let small = analyze_trf_ascii(raw, 1.0, Some(540.0));
        assert!((small.jitter_px - 24.0).abs() < 1e-9);

        let stable = analyze_trf_ascii("Frame 1 (List 0 [])\nFrame 2 (List 0 [])", 1.0, Some(1080.0));
        assert_eq!(stable.suggested_preset, StabilizationPreset::Off);
        assert_eq!(stable.shake_score, 0.0);

        let mut binary = Vec::new();
        binary.extend_from_slice(b"TRF1");
        binary.extend_from_slice(&12i32.to_le_bytes());
        binary.extend_from_slice(&6i32.to_le_bytes());
        binary.extend_from_slice(&6i32.to_le_bytes());
        binary.extend_from_slice(&0.25f64.to_le_bytes());
        // Frame 1 sin movimientos.
        binary.extend_from_slice(&1i32.to_le_bytes());
        binary.extend_from_slice(&0i32.to_le_bytes());
        for (frame, dx) in [(2i32, -6i16), (3, 6), (4, -6)] {
            binary.extend_from_slice(&frame.to_le_bytes());
            binary.extend_from_slice(&1i32.to_le_bytes());
            binary.extend_from_slice(&dx.to_le_bytes());
            binary.extend_from_slice(&0i16.to_le_bytes());
            binary.extend_from_slice(&[0u8; 22]);
        }
        let parsed = analyze_trf_bytes(&binary, 1.0, Some(1080.0));
        assert_eq!(parsed.frames_analyzed, 4);
        assert!((parsed.mean_motion_px - 6.0).abs() < 1e-9);
        assert!((parsed.jitter_px - 12.0).abs() < 1e-9);
        assert_eq!(parsed.suggested_preset, StabilizationPreset::Action);
    }

    #[test]
    fn vidstab_detect_and_transform_funcionan_con_ffmpeg_real() {
        use std::process::Command;
        let Some(ffmpeg) = crate::util::ffmpeg_bin() else {
            return;
        };
        let filters = Command::new(&ffmpeg)
            .args(["-hide_banner", "-filters"])
            .output()
            .map(|output| String::from_utf8_lossy(&output.stdout).contains("vidstabdetect"))
            .unwrap_or(false);
        if !filters {
            return;
        }
        let dir = std::env::temp_dir().join(format!("vc-stab-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let input = dir.join("shaky.mp4");
        let status = Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x90:rate=15:duration=0.8",
                "-vf",
                "crop=140:76:x='4+2*sin(37*t)':y='4+1.5*cos(43*t)'",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&input)
            .status()
            .unwrap();
        assert!(status.success());

        let trf = dir.join("test.trf");
        let detect_args = build_vidstab_detect_args(
            input.to_string_lossy().as_ref(),
            0.0,
            0.7,
            &trf,
        );
        let detect = Command::new(&ffmpeg).args(&detect_args).output().unwrap();
        assert!(
            detect.status.success(),
            "{}",
            String::from_utf8_lossy(&detect.stderr)
        );
        let bytes = std::fs::read(&trf).unwrap();
        let analysis = analyze_trf_bytes(&bytes, 0.7, Some(90.0));
        assert!(analysis.frames_analyzed > 0);
        assert!(analysis.mean_motion_px > 0.0);

        let settings = StabilizationSettings {
            preset: StabilizationPreset::Balanced,
            ..Default::default()
        };
        let filter = build_vidstab_transform_filter(&trf, &settings);
        let transform = Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
            ])
            .arg(&input)
            .args([
                "-t",
                "0.7",
                "-an",
                "-vf",
                &format!("{filter},scale=160:90,format=yuv420p"),
                "-f",
                "null",
                "-",
            ])
            .output()
            .unwrap();
        assert!(
            transform.status.success(),
            "{}",
            String::from_utf8_lossy(&transform.stderr)
        );
        let deshake = Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
            .arg(&input)
            .args([
                "-t",
                "0.5",
                "-an",
                "-vf",
                &format!("{},format=yuv420p", build_deshake_filter(&settings)),
                "-f",
                "null",
                "-",
            ])
            .output()
            .unwrap();
        assert!(
            deshake.status.success(),
            "{}",
            String::from_utf8_lossy(&deshake.stderr)
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

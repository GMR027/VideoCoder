use crate::error::{Error, Result};
use crate::util::filter_path;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const STABILIZATION_CACHE_VERSION: &str = "stabilize-v2";
pub const VIDSTAB_DETECT_SHAKINESS: u8 = 6;
pub const VIDSTAB_DETECT_ACCURACY: u8 = 12;
pub const VIDSTAB_DETECT_STEPSIZE: u8 = 6;
pub const VIDSTAB_DETECT_MINCONTRAST: f64 = 0.25;

/// Lado corto máximo del análisis. A 540p la vibración residual empeora; por
/// encima de 1080p solo aumenta el tiempo.
pub const STABILIZATION_ANALYSIS_SHORT_SIDE: u32 = 1080;

/// Tamaños y frame rate con los que se analiza y se transforma un video.
///
/// El análisis depende solo de la fuente y del frame rate, así que se reutiliza
/// entre destinos; la transformación se hace al tamaño que necesita la salida.
#[derive(Debug, Clone, PartialEq)]
pub struct StabilizationGeometry {
    pub source: (u32, u32),
    pub analysis: (u32, u32),
    pub transform: (u32, u32),
    /// Frame rate al que se reduce la fuente; `None` conserva el original.
    pub fps_arg: Option<String>,
    /// La fuente es SDR de rango completo y hay que pasarla a rango limitado.
    pub full_range: bool,
}

impl StabilizationGeometry {
    /// `required_scale` es la proporción salida/fuente que necesita el destino
    /// (1.0 conserva la resolución). `fps_limit` es el frame rate útil máximo.
    pub fn new(
        source_width: u32,
        source_height: u32,
        source_fps: f64,
        required_scale: f64,
        fps_limit: Option<(f64, &str)>,
    ) -> Self {
        let source = (source_width.max(2), source_height.max(2));
        let short_side = source.0.min(source.1) as f64;
        let analysis_scale = (STABILIZATION_ANALYSIS_SHORT_SIDE as f64 / short_side).min(1.0);
        let required = if required_scale.is_finite() && required_scale > 0.0 {
            required_scale.min(1.0)
        } else {
            1.0
        };
        // Casi a tamaño completo no compensa un reescalado adicional.
        let transform_scale = if required > 0.9 {
            1.0
        } else {
            required.max(analysis_scale)
        };
        let fps_arg = fps_limit
            .filter(|(limit, _)| {
                limit.is_finite() && *limit > 0.0 && source_fps > limit * 1.01
            })
            .map(|(_, arg)| arg.to_string());
        Self {
            source,
            analysis: scaled_size(source, analysis_scale),
            transform: scaled_size(source, transform_scale),
            fps_arg,
            full_range: false,
        }
    }

    pub fn with_full_range(mut self, full_range: bool) -> Self {
        self.full_range = full_range;
        self
    }

    /// Identifica el análisis dentro de la caché.
    pub fn analysis_key(&self) -> String {
        format!(
            "{}x{}@{}",
            self.analysis.0,
            self.analysis.1,
            self.fps_arg.as_deref().unwrap_or("src")
        )
    }

    /// Proporción que lleva el movimiento medido al tamaño de transformación.
    pub fn trf_scale(&self) -> f64 {
        self.transform.0 as f64 / self.analysis.0 as f64
    }

    /// Filtro que debe ir el primero de la cadena, antes de estabilizar.
    pub fn source_filter(&self) -> Option<String> {
        let mut parts = Vec::new();
        if let Some(fps) = &self.fps_arg {
            parts.push(format!("fps={fps}"));
        }
        let resized = self.transform != self.source;
        if resized || self.full_range {
            let mut options = Vec::new();
            if resized {
                options.push(format!(
                    "{}:{}:flags=lanczos",
                    self.transform.0, self.transform.1
                ));
            }
            if self.full_range {
                options.push("out_range=tv".to_string());
            }
            parts.push(format!("scale={}", options.join(":")));
            if self.full_range {
                parts.push("format=yuv420p".to_string());
            }
            if resized {
                parts.push("setsar=1".to_string());
            }
        }
        (!parts.is_empty()).then(|| parts.join(","))
    }

    /// Ajustes con `max_shift` convertido de píxeles de la fuente a píxeles del
    /// tamaño de transformación.
    fn transform_max_shift(&self, max_shift: i32) -> i32 {
        if max_shift <= 0 {
            return max_shift;
        }
        let ratio = self.transform.0 as f64 / self.source.0 as f64;
        ((max_shift as f64 * ratio).round() as i32).max(1)
    }
}

fn scaled_size(source: (u32, u32), scale: f64) -> (u32, u32) {
    if scale >= 1.0 {
        return source;
    }
    let side = |value: u32| ((value as f64 * scale / 2.0).round() as u32 * 2).max(2);
    (side(source.0), side(source.1))
}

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
/// No se indica `fileformat` porque FFmpeg 6.x (Ubuntu) no soporta esa opción.
/// Según la versión de libvidstab el resultado es ASCII (`VID.STAB 1`) o binario
/// (`TRF1`); se leen y reescalan ambos.
pub fn vidstab_detect_filter(result: &Path) -> String {
    format!(
        "vidstabdetect=shakiness={VIDSTAB_DETECT_SHAKINESS}:accuracy={VIDSTAB_DETECT_ACCURACY}:stepsize={VIDSTAB_DETECT_STEPSIZE}:mincontrast={VIDSTAB_DETECT_MINCONTRAST:.3}:result={}",
        filter_path(result)
    )
}

/// Argumentos FFmpeg de la pasada de análisis (`vidstabdetect` → `.trf`).
/// Con `vaapi_device` la GPU decodifica y reduce; puede fallar según el códec,
/// así que quien llama debe reintentar sin dispositivo.
pub fn build_vidstab_detect_args(
    input: &str,
    geometry: &StabilizationGeometry,
    vaapi_device: Option<&str>,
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
    if let Some(device) = vaapi_device {
        args.extend([
            "-hwaccel".into(),
            "vaapi".into(),
            "-hwaccel_device".into(),
            device.to_string(),
            "-hwaccel_output_format".into(),
            "vaapi".into(),
        ]);
    }
    if start_sec.is_finite() && start_sec > 0.0 {
        args.extend(["-ss".into(), format!("{start_sec:.3}")]);
    }
    args.extend(["-i".into(), input.to_string()]);
    if duration_sec.is_finite() && duration_sec > 0.0 {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    let mut filters = Vec::new();
    if let Some(fps) = &geometry.fps_arg {
        filters.push(format!("fps={fps}"));
    }
    let (width, height) = geometry.analysis;
    if vaapi_device.is_some() {
        filters.push(format!(
            "scale_vaapi=w={width}:h={height}:format=nv12,hwdownload,format=nv12,format=yuv420p"
        ));
    } else if geometry.analysis != geometry.source {
        filters.push(format!("scale={width}:{height}:flags=area"));
    }
    filters.push(vidstab_detect_filter(result));
    args.extend([
        "-an".into(),
        "-vf".into(),
        filters.join(","),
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
pub fn build_vidstab_transform_filter(
    trf_path: &Path,
    settings: &StabilizationSettings,
    geometry: &StabilizationGeometry,
) -> String {
    let params = settings.resolved();
    format!(
        "vidstabtransform=input={}:smoothing={}:optalgo=opt:maxshift={}:maxangle={:.3}:crop={}:relative={}:zoom={:.2}:optzoom=1:zoomspeed=0.25:interpol={}:tripod={}",
        filter_path(trf_path),
        params.effective_smoothing(),
        geometry.transform_max_shift(params.max_shift),
        params.max_angle,
        params.crop.filter_value(),
        params.relative(),
        params.zoom,
        params.interpolation.filter_value(),
        u8::from(params.tripod)
    )
}

/// Reescala los movimientos de un `.trf` (ASCII o TRF1) para usar en otra
/// resolución un análisis ya hecho. Devuelve `None` si no reconoce el formato.
pub fn scale_trf(raw: &[u8], scale: f64) -> Option<Vec<u8>> {
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    if raw.starts_with(b"TRF1") {
        return scale_binary_trf(raw, scale);
    }
    let text = std::str::from_utf8(raw).ok()?;
    if !text.starts_with("VID.STAB") {
        return None;
    }
    let mut output = String::with_capacity(text.len() + text.len() / 8);
    let mut rest = text;
    while let Some(position) = rest.find("(LM ") {
        let start = position + 4;
        output.push_str(&rest[..start]);
        rest = &rest[start..];
        let end = rest.find(')')?;
        // dx dy x y size contrast match: solo los cinco primeros son píxeles.
        for (index, value) in rest[..end].split(' ').enumerate() {
            if index > 0 {
                output.push(' ');
            }
            if index < 5 {
                let value: f64 = value.parse().ok()?;
                output.push_str(&format!("{}", (value * scale).round() as i64));
            } else {
                output.push_str(value);
            }
        }
        rest = &rest[end..];
    }
    output.push_str(rest);
    Some(output.into_bytes())
}

fn scale_binary_trf(raw: &[u8], scale: f64) -> Option<Vec<u8>> {
    let mut output = raw.to_vec();
    let mut offset = 24usize;
    while offset + 8 <= raw.len() {
        let count = i32::from_le_bytes(raw[offset + 4..offset + 8].try_into().ok()?);
        let count = usize::try_from(count).ok()?;
        offset += 8;
        if offset.checked_add(count.checked_mul(26)?)? > raw.len() {
            return None;
        }
        for _ in 0..count {
            for field in 0..5 {
                let at = offset + field * 2;
                let value = i16::from_le_bytes([raw[at], raw[at + 1]]) as f64 * scale;
                // La conversión de f64 a i16 satura, no desborda.
                output[at..at + 2].copy_from_slice(&(value.round() as i16).to_le_bytes());
            }
            offset += 26;
        }
    }
    Some(output)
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

    fn full_hd() -> StabilizationGeometry {
        StabilizationGeometry::new(1920, 1080, 30.0, 1.0, None)
    }

    #[test]
    fn geometria_reduce_analisis_y_transformacion() {
        // 4K a 1080p: todo a 1080p.
        let hd = StabilizationGeometry::new(3840, 2160, 29.97, 0.5, Some((60.0, "60")));
        assert_eq!(hd.analysis, (1920, 1080));
        assert_eq!(hd.transform, (1920, 1080));
        assert_eq!(hd.fps_arg, None);
        assert_eq!(hd.trf_scale(), 1.0);
        assert_eq!(
            hd.source_filter().unwrap(),
            "scale=1920:1080:flags=lanczos,setsar=1"
        );

        // 4K a 4K: se reutiliza el mismo análisis escalado.
        let uhd = StabilizationGeometry::new(3840, 2160, 29.97, 1.0, Some((60.0, "60")));
        assert_eq!(uhd.analysis_key(), hd.analysis_key());
        assert_eq!(uhd.transform, (3840, 2160));
        assert_eq!(uhd.trf_scale(), 2.0);
        assert_eq!(uhd.source_filter(), None);

        // Horizontal 4K recortado a 1080x1920 necesita más altura.
        let vertical = StabilizationGeometry::new(3840, 2160, 119.88, 0.88, Some((30.0, "30")));
        assert_eq!(vertical.transform, (3380, 1900));
        assert_eq!(vertical.fps_arg.as_deref(), Some("30"));
        assert!(vertical.source_filter().unwrap().starts_with("fps=30,scale="));

        // Nunca se amplía, ni se baja de 1080p aunque la salida sea pequeña.
        let small = StabilizationGeometry::new(1280, 720, 30.0, 3.0, None);
        assert_eq!((small.analysis, small.transform), ((1280, 720), (1280, 720)));
        let pip = StabilizationGeometry::new(2160, 3840, 30.0, 0.1, None);
        assert_eq!(pip.transform, (1080, 1920));

        // La diferencia 30 / 29.97 no es una reducción de fps.
        let ntsc = StabilizationGeometry::new(1920, 1080, 30.0, 1.0, Some((29.97, "30000/1001")));
        assert_eq!(ntsc.fps_arg, None);
    }

    #[test]
    fn max_shift_sigue_la_resolucion_de_transformacion() {
        let settings = StabilizationSettings {
            preset: StabilizationPreset::Balanced,
            ..Default::default()
        };
        let half = StabilizationGeometry::new(3840, 2160, 30.0, 0.5, None);
        let trf = PathBuf::from("/tmp/a.trf");
        assert!(build_vidstab_transform_filter(&trf, &settings, &half).contains("maxshift=40:"));
        let unlimited = StabilizationSettings {
            max_shift: Some(-1),
            ..settings
        };
        assert!(build_vidstab_transform_filter(&trf, &unlimited, &half).contains("maxshift=-1:"));
    }

    #[test]
    fn analisis_por_gpu_reduce_antes_de_descargar() {
        let geometry = StabilizationGeometry::new(3840, 2160, 120.0, 0.5, Some((30.0, "30")));
        let trf = PathBuf::from("/tmp/a.trf");
        let args =
            build_vidstab_detect_args("in.mp4", &geometry, Some("/dev/dri/renderD128"), 0.0, 2.0, &trf);
        let hwaccel = args.iter().position(|arg| arg == "-hwaccel").unwrap();
        assert!(hwaccel < args.iter().position(|arg| arg == "-i").unwrap());
        assert!(args.iter().any(|arg| arg.starts_with(
            "fps=30,scale_vaapi=w=1920:h=1080:format=nv12,hwdownload,format=nv12,format=yuv420p,vidstabdetect="
        )));
    }

    #[test]
    fn scale_trf_reescala_ascii_y_binario() {
        let ascii = b"VID.STAB 1\n# accuracy = 12\nFrame 1 (List 0 [])\nFrame 2 (List 2 [(LM 13 -1 1084 378 112 0.447396 10.161751),(LM 1 2 3 4 5 0.5 1.0)])\n";
        let scaled = String::from_utf8(scale_trf(ascii, 2.0).unwrap()).unwrap();
        assert_eq!(
            scaled,
            "VID.STAB 1\n# accuracy = 12\nFrame 1 (List 0 [])\nFrame 2 (List 2 [(LM 26 -2 2168 756 224 0.447396 10.161751),(LM 2 4 6 8 10 0.5 1.0)])\n"
        );

        let mut binary = b"TRF1".to_vec();
        binary.extend_from_slice(&[0u8; 20]);
        binary.extend_from_slice(&1i32.to_le_bytes());
        binary.extend_from_slice(&1i32.to_le_bytes());
        for value in [13i16, -1, 20000, 378, 112] {
            binary.extend_from_slice(&value.to_le_bytes());
        }
        binary.extend_from_slice(&0.5f64.to_le_bytes());
        binary.extend_from_slice(&1.5f64.to_le_bytes());
        let scaled = scale_trf(&binary, 2.0).unwrap();
        assert_eq!(scaled.len(), binary.len());
        let values: Vec<i16> = scaled[32..42]
            .chunks(2)
            .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        assert_eq!(values, [26, -2, i16::MAX, 756, 224]);
        assert_eq!(scaled[42..], binary[42..]);
        assert!(scale_trf(b"otra cosa", 2.0).is_none());
    }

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
        let args = build_vidstab_detect_args("in.mp4", &full_hd(), None, 1.5, 4.0, &result);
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
        let filter = build_vidstab_transform_filter(&trf, &settings, &full_hd());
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
        let tripod_filter = build_vidstab_transform_filter(&trf, &tripod, &full_hd());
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

        let small = StabilizationGeometry::new(140, 76, 15.0, 1.0, None);
        let trf = dir.join("test.trf");
        let detect_args = build_vidstab_detect_args(
            input.to_string_lossy().as_ref(),
            &small,
            None,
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
        let filter = build_vidstab_transform_filter(&trf, &settings, &small);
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

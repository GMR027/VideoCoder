//! Preprocesado de imagen antes de codificar: limpieza de ruido, nitidez
//! adaptativa, eliminación de bandas y color suave.
//!
//! El ruido de sensor es lo más caro de codificar: el encoder gasta bits en
//! reproducir grano aleatorio en vez de detalle real. Limpiarlo un poco deja más
//! bits para la imagen. La nitidez adaptativa (CAS) recupera la sensación de
//! detalle tras escalar, sin halos.

use crate::color::{SignalStats, suggest_from_stats};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EnhanceLevel {
    Off,
    /// Lo decide el análisis de la fuente.
    #[default]
    Auto,
    Light,
    Strong,
}

/// Mejoras de imagen que se aplican al exportar.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnhanceOptions {
    #[serde(default)]
    pub denoise: EnhanceLevel,
    #[serde(default)]
    pub sharpen: EnhanceLevel,
    /// Elimina bandas en cielos y degradados (solo salidas de 8 bits).
    #[serde(default = "default_true")]
    pub deband: bool,
    /// Corrección suave de exposición, contraste y saturación.
    #[serde(default)]
    pub auto_color: bool,
    /// Superresolución con IA (Real-ESRGAN) si la fuente es menor que el destino.
    #[serde(default)]
    pub upscale_ai: bool,
    /// Fotogramas por segundo de salida con interpolación por IA (60 o 120).
    #[serde(default)]
    pub fps_target: Option<u32>,
}

fn default_true() -> bool {
    true
}

impl Default for EnhanceOptions {
    fn default() -> Self {
        Self {
            denoise: EnhanceLevel::Auto,
            sharpen: EnhanceLevel::Auto,
            deband: true,
            auto_color: false,
            upscale_ai: false,
            fps_target: None,
        }
    }
}

impl EnhanceOptions {
    /// Sin ninguna mejora: el resultado es el de antes del motor de calidad.
    pub fn off() -> Self {
        Self {
            denoise: EnhanceLevel::Off,
            sharpen: EnhanceLevel::Off,
            deband: false,
            auto_color: false,
            upscale_ai: false,
            fps_target: None,
        }
    }
}

/// Lo que el análisis sabe de la fuente.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceProfile {
    /// Desviación típica del ruido (escala de 8 bits) con el estimador de
    /// Immerkær. Limpio < 1.2, grano visible > 2.5.
    pub noise_sigma: Option<f64>,
    #[serde(default)]
    pub stats: Option<SignalStats>,
}

/// Lado del recorte central que se analiza (resolución nativa: escalar
/// promediaría el grano y lo ocultaría).
const NOISE_CROP: u32 = 960;
const NOISE_FRAMES: usize = 4;

/// Extrae unos fotogramas del centro de la imagen en gris, sin escalar.
pub fn build_noise_probe_args(input: &str, start_sec: f64, side: u32) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-ss".into(),
        format!("{start_sec:.3}"),
        "-i".into(),
        input.to_string(),
        "-an".into(),
        "-vf".into(),
        format!("crop={side}:{side},format=gray"),
        "-frames:v".into(),
        NOISE_FRAMES.to_string(),
        "-f".into(),
        "rawvideo".into(),
        "-".into(),
    ]
}

/// Estimador de ruido de Immerkær (1996) sobre fotogramas en gris: mediana de
/// los fotogramas para ignorar uno con un cambio brusco.
pub fn estimate_noise_sigma(raw: &[u8], side: usize) -> Option<f64> {
    let frame_len = side * side;
    if side < 3 || raw.len() < frame_len {
        return None;
    }
    let mut sigmas: Vec<f64> = raw
        .chunks_exact(frame_len)
        .map(|frame| {
            let at = |x: usize, y: usize| frame[y * side + x] as f64;
            let mut sum = 0.0;
            for y in 1..side - 1 {
                for x in 1..side - 1 {
                    let value = at(x - 1, y - 1) - 2.0 * at(x, y - 1) + at(x + 1, y - 1)
                        - 2.0 * at(x - 1, y)
                        + 4.0 * at(x, y)
                        - 2.0 * at(x + 1, y)
                        + at(x - 1, y + 1)
                        - 2.0 * at(x, y + 1)
                        + at(x + 1, y + 1);
                    sum += value.abs();
                }
            }
            let inner = (side - 2) as f64;
            (std::f64::consts::PI / 2.0).sqrt() * sum / (6.0 * inner * inner)
        })
        .collect();
    sigmas.sort_by(|a, b| a.total_cmp(b));
    sigmas.get(sigmas.len() / 2).copied()
}

/// Intensidad de limpieza de ruido, de 0 (nada) a 2 (fuerte).
fn denoise_strength(options: &EnhanceOptions, profile: &SourceProfile) -> u8 {
    match options.denoise {
        EnhanceLevel::Off => 0,
        EnhanceLevel::Light => 1,
        EnhanceLevel::Strong => 2,
        EnhanceLevel::Auto => match profile.noise_sigma {
            Some(sigma) if sigma > 2.5 => 2,
            Some(sigma) if sigma > 1.2 => 1,
            _ => 0,
        },
    }
}

/// Filtros de la limpieza de ruido. Temporal suave para no dejar estelas en
/// movimiento (agua, follaje).
fn denoise_filter(strength: u8) -> Option<&'static str> {
    match strength {
        1 => Some("hqdn3d=1.5:1.2:2.5:2"),
        2 => Some("hqdn3d=3:2.5:4.5:3.5"),
        _ => None,
    }
}

/// CAS según cuánto se reduce o amplía la imagen: al reducir 4K→1080p ya se
/// gana nitidez; al ampliar hace falta más.
fn sharpen_filter(options: &EnhanceOptions, scale_factor: f64) -> Option<String> {
    let strength = match options.sharpen {
        EnhanceLevel::Off => return None,
        EnhanceLevel::Light => 0.3,
        EnhanceLevel::Strong => 0.6,
        EnhanceLevel::Auto => {
            if scale_factor > 1.05 {
                0.5
            } else if scale_factor < 0.6 {
                0.2
            } else {
                0.3
            }
        }
    };
    Some(format!("cas=strength={strength:.2}"))
}

fn color_filter(options: &EnhanceOptions, profile: &SourceProfile) -> Option<String> {
    if !options.auto_color {
        return None;
    }
    let stats = profile.stats.as_ref()?;
    let suggestion = suggest_from_stats(stats);
    // A mitad de intensidad y sin tocar el balance de blancos: un atardecer
    // debe seguir pareciendo un atardecer.
    let contrast = 1.0 + suggestion.contrast / 200.0;
    let brightness = (suggestion.brightness / 200.0).clamp(-0.06, 0.06);
    let saturation = 1.0 + (suggestion.saturation - 100.0) / 200.0 + 0.04;
    if (contrast - 1.0).abs() < 0.005 && brightness.abs() < 0.005 && (saturation - 1.0).abs() < 0.005 {
        return None;
    }
    Some(format!(
        "eq=contrast={contrast:.3}:brightness={brightness:.3}:saturation={saturation:.3}"
    ))
}

/// Filtros de mejora, divididos en los que van antes y después del escalado.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct EnhanceChain {
    pub before_scale: Vec<String>,
    pub after_scale: Vec<String>,
}

impl EnhanceChain {
    pub fn is_empty(&self) -> bool {
        self.before_scale.is_empty() && self.after_scale.is_empty()
    }
}

/// Construye la cadena. `scale_factor` es salida/fuente (0.5 = 4K→1080p).
pub fn enhancement_chain(
    options: &EnhanceOptions,
    profile: &SourceProfile,
    scale_factor: f64,
    ten_bit_output: bool,
) -> EnhanceChain {
    let mut chain = EnhanceChain::default();
    let denoise = denoise_filter(denoise_strength(options, profile));
    if let Some(filter) = denoise {
        // Al reducir, limpiar ya en pequeño es más rápido y el escalado ya
        // promedia parte del grano; al ampliar, mejor limpiar antes.
        if scale_factor < 0.95 {
            chain.after_scale.push(filter.to_string());
        } else {
            chain.before_scale.push(filter.to_string());
        }
    }
    if let Some(filter) = color_filter(options, profile) {
        chain.after_scale.push(filter);
    }
    if let Some(filter) = sharpen_filter(options, scale_factor) {
        chain.after_scale.push(filter);
    }
    // Las bandas aparecen al cuantizar a 8 bits fuentes limpias (cielos).
    let clean = profile.noise_sigma.map(|sigma| sigma <= 1.2).unwrap_or(true);
    if options.deband && !ten_bit_output && clean {
        chain
            .after_scale
            .push("deband=1thr=0.012:2thr=0.012:3thr=0.012:range=12:blur=1".to_string());
    }
    chain
}

/// Analiza la fuente para las mejoras automáticas: mide el ruido en el centro
/// del tramo y, si hace falta color automático, la exposición y el color.
#[allow(clippy::too_many_arguments)]
pub fn analyze_source(
    ffmpeg: &std::path::Path,
    input: &str,
    width: u32,
    height: u32,
    start_sec: f64,
    duration_sec: f64,
    options: &EnhanceOptions,
) -> SourceProfile {
    let mut profile = SourceProfile::default();
    let needs_noise = options.denoise == EnhanceLevel::Auto || options.deband;
    let side = NOISE_CROP.min(width).min(height) & !1;
    if needs_noise && side >= 64 {
        let probe_start = start_sec + duration_sec / 2.0;
        if let Ok(output) = std::process::Command::new(ffmpeg)
            .args(build_noise_probe_args(input, probe_start, side))
            .output()
            && output.status.success()
        {
            profile.noise_sigma = estimate_noise_sigma(&output.stdout, side as usize);
        }
    }
    if options.auto_color {
        let args = crate::color::build_signalstats_args(input, start_sec, duration_sec);
        if let Ok(output) = std::process::Command::new(ffmpeg).args(&args).output() {
            let raw = format!(
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            let stats = crate::color::parse_signalstats(&raw);
            if stats.frames > 0 {
                profile.stats = Some(stats);
            }
        }
    }
    profile
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(sigma: f64) -> SourceProfile {
        SourceProfile {
            noise_sigma: Some(sigma),
            stats: None,
        }
    }

    #[test]
    fn auto_limpia_solo_fuentes_con_ruido() {
        let options = EnhanceOptions::default();
        let clean = enhancement_chain(&options, &profile(0.6), 0.5, false);
        assert!(!clean.after_scale.iter().any(|f| f.starts_with("hqdn3d")));
        let noisy = enhancement_chain(&options, &profile(3.2), 0.5, false);
        assert!(noisy.after_scale.iter().any(|f| f.starts_with("hqdn3d=3")));
        let same_size = enhancement_chain(&options, &profile(1.6), 1.0, true);
        assert!(same_size.before_scale.iter().any(|f| f.starts_with("hqdn3d=1.5")));
    }

    #[test]
    fn nitidez_segun_escala_y_deband_solo_en_8_bits() {
        let options = EnhanceOptions::default();
        let up = enhancement_chain(&options, &profile(0.6), 1.5, false);
        assert!(up.after_scale.contains(&"cas=strength=0.50".to_string()));
        assert!(up.after_scale.iter().any(|f| f.starts_with("deband")));
        let ten = enhancement_chain(&options, &profile(0.6), 1.0, true);
        assert!(!ten.after_scale.iter().any(|f| f.starts_with("deband")));
        assert!(enhancement_chain(&EnhanceOptions::off(), &profile(5.0), 0.5, false).is_empty());
    }

    #[test]
    fn estimador_de_ruido() {
        let side = 64;
        // Imagen lisa: sin ruido.
        let flat = vec![128u8; side * side * 2];
        assert!(estimate_noise_sigma(&flat, side).unwrap() < 0.01);
        // Ruido pseudoaleatorio uniforme ±8 (σ ≈ 4.6).
        let mut seed: u32 = 12345;
        let noisy: Vec<u8> = (0..side * side * 2)
            .map(|_| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                (128 + ((seed >> 16) % 17) as i32 - 8) as u8
            })
            .collect();
        let sigma = estimate_noise_sigma(&noisy, side).unwrap();
        assert!((3.5..6.0).contains(&sigma), "sigma {sigma}");
        assert_eq!(estimate_noise_sigma(&[0u8; 10], side), None);
    }
}

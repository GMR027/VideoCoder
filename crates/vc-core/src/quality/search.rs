//! Búsqueda de calidad por video (*per-title encoding*), como hacen YouTube y
//! Netflix: en vez de un CRF fijo por preset, se codifican muestras del video
//! con varios CRF, se mide VMAF contra una referencia sin pérdidas y se elige el
//! CRF más alto (archivo más ligero) que cumple el objetivo de calidad.
//!
//! Un clip con agua o follaje necesita más bits que una charla con fondo liso;
//! con CRF fijo uno sale borroso o el otro pesa el doble de lo necesario.

use crate::encoder::build_ffmpeg_args;
use crate::error::{Error, Result};
use crate::hardware::EncoderKind;
use crate::planner::{EncodePlan, QualityMode};
use crate::presets::PresetKind;
use crate::quality::SpeedMode;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Duración de cada muestra en segundos.
const SAMPLE_SEC: f64 = 2.0;
/// En 4K cada fotograma cuesta cuatro veces más: muestras algo más cortas.
const SAMPLE_SEC_LARGE: f64 = 1.5;

/// Duración de cada muestra según el tamaño de salida.
pub fn sample_seconds(width: u32, height: u32) -> f64 {
    if width as u64 * height as u64 > 2_300_000 {
        SAMPLE_SEC_LARGE
    } else {
        SAMPLE_SEC
    }
}
/// Máximo de codificaciones de prueba.
const MAX_TRIALS: usize = 4;

/// Objetivo de calidad VMAF (media y percentil 5, que detecta escenas que se
/// rompen aunque la media sea buena).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityTarget {
    pub mean: f64,
    pub p5: f64,
}

impl QualityTarget {
    /// "Subir a red" deja margen para la segunda compresión de la plataforma;
    /// "Archivo final" busca no distinguirse del original con el menor peso.
    pub fn for_plan(kind: PresetKind, quality: QualityMode, speed: SpeedMode) -> Self {
        let (mean, p5): (f64, f64) = match kind {
            PresetKind::Social => (97.0, 93.0),
            PresetKind::Archive => (95.0, 90.0),
        };
        let bonus: f64 = match quality {
            QualityMode::Ultra => 1.0,
            QualityMode::Max => 0.0,
            QualityMode::Balanced => -2.0,
        } + if speed == SpeedMode::Monster { 0.5 } else { 0.0 };
        Self {
            mean: (mean + bonus).min(99.0),
            p5: (p5 + bonus).min(97.0),
        }
    }

    pub fn met_by(&self, score: &TrialScore) -> bool {
        score.mean >= self.mean && score.p5 >= self.p5
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialScore {
    pub mean: f64,
    pub p5: f64,
    /// Bitrate de vídeo de la prueba, en kbps.
    pub kbps: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trial {
    pub crf: u8,
    pub score: TrialScore,
}

/// Resultado que se muestra en la interfaz y se guarda en el plan.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualitySearchResult {
    pub crf: u8,
    pub preset_crf: u8,
    pub target: QualityTarget,
    /// VMAF medido en las muestras con el CRF elegido (si se midió).
    pub predicted: Option<TrialScore>,
    pub trials: Vec<Trial>,
    pub model: String,
}

impl QualitySearchResult {
    /// ¿El CRF elegido cumple el objetivo medido? Con encoders por hardware,
    /// si no lo cumple hay que volver a la CPU.
    pub fn meets_target(&self) -> bool {
        self.predicted
            .as_ref()
            .is_some_and(|score| self.target.met_by(score))
    }

    pub fn summary(&self) -> String {
        match &self.predicted {
            Some(score) => format!(
                "Calidad por video: CRF {} (preset {}), VMAF {:.1} (p5 {:.1}, objetivo {:.0}) a ~{:.1} Mbps.",
                self.crf,
                self.preset_crf,
                score.mean,
                score.p5,
                self.target.mean,
                score.kbps / 1000.0
            ),
            None => format!(
                "Calidad por video: CRF {} estimado (preset {}), objetivo VMAF {:.0}.",
                self.crf, self.preset_crf, self.target.mean
            ),
        }
    }
}

/// Límites de CRF y sensibilidad aproximada (puntos VMAF por paso de CRF).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CrfScale {
    pub min: u8,
    pub max: u8,
    pub slope: f64,
}

impl CrfScale {
    /// Escala para el encoder del plan: los de hardware pierden menos VMAF por
    /// paso de QP (medido en la RX 6600: ~0.65 por paso con h264_vaapi).
    pub fn for_plan(plan: &EncodePlan) -> Self {
        let scale = Self::for_codec(&plan.codec);
        if plan.encoder_kind == EncoderKind::Software {
            scale
        } else {
            Self {
                slope: scale.slope * 0.6,
                ..scale
            }
        }
    }

    pub fn for_codec(codec: &str) -> Self {
        match codec {
            // Escala 0–63: cada paso cambia menos la calidad.
            "av1" => Self {
                min: 12,
                max: 48,
                slope: 0.55,
            },
            // Medido en el laboratorio: x264 pierde ~1.15 VMAF por paso.
            _ => Self {
                min: 10,
                max: 30,
                slope: 1.1,
            },
        }
    }
}

/// ¿Se puede buscar la calidad de este plan?
pub fn search_supported(plan: &EncodePlan) -> std::result::Result<(), &'static str> {
    // Medido: tras la recompresión de Instagram, másters de 85 MB a 2.2 GB
    // quedan en el mismo VMAF (~66). Afinar el CRF del máster no cambia lo
    // que ve el público, solo el tiempo de exportación.
    if plan.platform != "archive" {
        return Err("en «Subir a red» la plataforma vuelve a comprimir: buscar el CRF no cambia el resultado");
    }
    match plan.encoder_kind {
        EncoderKind::Software | EncoderKind::Nvenc => {}
        // VA-API probado en 8 bits (RX 6600); 10 bits queda con su ruta fija.
        EncoderKind::Vaapi if !plan.pix_fmt.contains("10") => {}
        _ => return Err("la búsqueda de calidad no está disponible para este encoder"),
    }
    if plan.hdr || plan.tonemap {
        return Err("la búsqueda de calidad no está disponible para fuentes HDR");
    }
    if plan.duration_sec < 1.0 {
        return Err("el video es demasiado corto");
    }
    Ok(())
}

/// Ventanas `(inicio, duración)` en segundos de la fuente, repartidas por el
/// tramo que se exporta.
pub fn sample_windows(start_sec: f64, duration_sec: f64, sample_sec: f64) -> Vec<(f64, f64)> {
    let sample = sample_sec.max(0.5);
    // Clip corto: una sola muestra central. Medir todo el clip haría que la
    // búsqueda tardase más que la propia exportación.
    if duration_sec <= sample * 5.0 {
        let length = duration_sec.min(sample);
        return vec![(start_sec + (duration_sec - length) / 2.0, length)];
    }
    let positions: &[f64] = if duration_sec > 180.0 {
        &[0.12, 0.37, 0.62, 0.87]
    } else {
        &[0.15, 0.5, 0.85]
    };
    positions
        .iter()
        .map(|position| {
            let center = start_sec + duration_sec * position;
            let start = (center - sample / 2.0)
                .max(start_sec)
                .min(start_sec + duration_sec - sample);
            (start, sample)
        })
        .collect()
}

/// Extrae las ventanas de la fuente original, sin pérdidas y concatenadas, para
/// que todas las pruebas lean el mismo material.
pub fn build_sample_source_args(input: &str, windows: &[(f64, f64)], output: &Path) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];
    for (start, duration) in windows {
        args.extend([
            "-ss".into(),
            format!("{start:.3}"),
            "-t".into(),
            format!("{duration:.3}"),
            "-i".into(),
            input.to_string(),
        ]);
    }
    let inputs: String = (0..windows.len()).map(|index| format!("[{index}:v]")).collect();
    args.extend([
        "-filter_complex".into(),
        format!("{inputs}concat=n={}:v=1:a=0[v]", windows.len()),
        "-map".into(),
        "[v]".into(),
        "-an".into(),
        "-c:v".into(),
        "ffv1".into(),
        "-level".into(),
        "3".into(),
        "-slices".into(),
        "24".into(),
        "-threads".into(),
        "0".into(),
        output.to_string_lossy().to_string(),
    ]);
    args
}

/// Plan de prueba sobre la fuente de muestras: sin audio, sin recorte y sin
/// estabilización (sus datos son del video completo).
fn sample_plan(plan: &EncodePlan, sample_source: &Path, duration: f64, output: &Path) -> EncodePlan {
    let mut sample = plan.clone();
    sample.input = sample_source.to_string_lossy().to_string();
    sample.output = output.to_string_lossy().to_string();
    sample.trim_sec = None;
    sample.trim_start_sec = None;
    sample.trim_end_sec = None;
    sample.duration_sec = duration;
    sample.audio = None;
    sample.audio_input = None;
    sample.audio_filter = None;
    sample.source_filter = None;
    sample.pre_filter = None;
    sample.faststart = false;
    sample
}

/// Bytes que ocupa la referencia sin comprimir.
pub fn raw_reference_bytes(plan: &EncodePlan, duration: f64) -> u64 {
    let bytes_per_sample = if plan.pix_fmt.contains("10") { 2.0 } else { 1.0 };
    (plan.width as f64 * plan.height as f64 * 1.5 * bytes_per_sample * plan.fps.max(1.0) * duration)
        as u64
}

/// Espacio libre en la carpeta, si se puede saber.
fn free_bytes(dir: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        let output = std::process::Command::new("df")
            .args(["-P", "-k"])
            .arg(dir)
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&output.stdout);
        let line = text.lines().nth(1)?;
        let available_kb: u64 = line.split_whitespace().nth(3)?.parse().ok()?;
        Some(available_kb * 1024)
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
        None
    }
}

/// Nombre de la referencia: `.y4m` sin comprimir si cabe con holgura en disco
/// (cada prueba y cada medición la leen sin decodificar), si no FFV1.
pub fn reference_path(plan: &EncodePlan, duration: f64, work_dir: &Path) -> PathBuf {
    let needed = raw_reference_bytes(plan, duration);
    let fits = free_bytes(work_dir).is_none_or(|free| free > needed * 2 + 2_000_000_000);
    work_dir.join(if fits { "referencia.y4m" } else { "referencia.nut" })
}

/// Referencia: los mismos filtros que la exportación, sin pérdidas (y4m o FFV1
/// según la extensión de `output`).
pub fn build_reference_args(
    plan: &EncodePlan,
    sample_source: &Path,
    duration: f64,
    output: &Path,
) -> Result<Vec<String>> {
    let mut reference = sample_plan(plan, sample_source, duration, output);
    let raw = output.extension().is_some_and(|ext| ext == "y4m");
    reference.encoder = if raw { "y4m" } else { "ffv1" }.to_string();
    reference.maxrate_kbps = None;
    reference.bufsize_kbps = None;
    build_ffmpeg_args(&reference)
}

/// Prueba con un CRF sobre la referencia ya filtrada: no repite escalado,
/// limpieza ni marca de agua en cada prueba. Hasta 1080p usa el mismo preset
/// que la exportación (predicción exacta); en 4K, uno más rápido: su curva
/// queda un poco por debajo, así que la elección es prudente.
pub fn build_trial_args(
    plan: &EncodePlan,
    reference: &Path,
    duration: f64,
    crf: u8,
    output: &Path,
) -> Result<Vec<String>> {
    let mut trial = sample_plan(plan, reference, duration, output);
    trial.crf = crf;
    // La referencia ya está escalada y filtrada: VA-API solo sube y codifica.
    trial.vaapi = None;
    trial.quality_rate = true;
    trial.filters.clear();
    trial.filter_complex = None;
    trial.blur = false;
    trial.tonemap = false;
    trial.source_full_range = false;
    trial.watermark = None;
    let large = plan.width as u64 * plan.height as u64 > 2_300_000;
    trial.speed = match (large, plan.speed) {
        (false, speed) => speed,
        (true, SpeedMode::Monster) => SpeedMode::Quality,
        (true, _) => SpeedMode::Fast,
    };
    build_ffmpeg_args(&trial)
}

/// Modelo VMAF según la resolución de salida.
pub fn vmaf_model(width: u32, height: u32) -> &'static str {
    if width.min(height) >= 1440 {
        "vmaf_4k_v0.6.1"
    } else {
        "vmaf_v0.6.1"
    }
}

/// Fotogramas que se saltan al medir: en 4K, uno de cada dos (la media apenas
/// cambia y la medición tarda la mitad).
pub fn vmaf_subsample(width: u32, height: u32) -> u32 {
    if width as u64 * height as u64 > 2_300_000 { 2 } else { 1 }
}

/// Compara prueba y referencia fotograma a fotograma (por índice, no por
/// marca de tiempo: con 29.97 fps el redondeo desalinea las parejas).
pub fn build_compare_args(
    distorted: &Path,
    reference: &Path,
    model: &str,
    subsample: u32,
    log: &Path,
) -> Vec<String> {
    let sync = "settb=1/90000,setpts=N*3000,format=yuv420p";
    vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostats".into(),
        "-i".into(),
        distorted.to_string_lossy().to_string(),
        "-i".into(),
        reference.to_string_lossy().to_string(),
        "-lavfi".into(),
        format!(
            "[0:v]{sync}[d];[1:v]{sync}[r];[d][r]libvmaf=model=version={model}:n_threads={}:n_subsample={}:log_fmt=json:log_path={}",
            std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4),
            subsample.max(1),
            crate::util::filter_path(log)
        ),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]
}

/// Media y percentil 5 del log JSON de libvmaf.
pub fn parse_trial_log(raw: &str) -> Result<(f64, f64)> {
    let value: serde_json::Value = serde_json::from_str(raw)?;
    let mut scores: Vec<f64> = value
        .get("frames")
        .and_then(|frames| frames.as_array())
        .map(|frames| {
            frames
                .iter()
                .filter_map(|frame| frame.pointer("/metrics/vmaf").and_then(|v| v.as_f64()))
                .collect()
        })
        .unwrap_or_default();
    if scores.is_empty() {
        return Err(Error::Other("El log de VMAF no tiene fotogramas.".to_string()));
    }
    scores.sort_by(|a, b| a.total_cmp(b));
    let mean = scores.iter().sum::<f64>() / scores.len() as f64;
    let p5 = scores[(scores.len() as f64 * 0.05).floor() as usize];
    Ok((mean, p5))
}

fn clamp_crf(value: f64, scale: CrfScale) -> u8 {
    value.round().clamp(scale.min as f64, scale.max as f64) as u8
}

/// Siguiente CRF a probar, o `None` si ya está decidido. Función pura.
pub fn next_crf(trials: &[Trial], target: QualityTarget, scale: CrfScale) -> Option<u8> {
    if trials.len() >= MAX_TRIALS {
        return None;
    }
    let tried = |crf: u8| trials.iter().any(|trial| trial.crf == crf);
    let passing = |trial: &&Trial| target.met_by(&trial.score);

    let gap = |trial: &Trial| (trial.score.mean - target.mean).min(trial.score.p5 - target.p5);
    // Ya hay un CRF que cumple y el siguiente más alto falla (medido, o
    // previsto porque el margen es menor que lo que cae un paso): decidido.
    if let Some(best) = trials.iter().filter(passing).max_by_key(|t| t.crf)
        && (best.crf >= scale.max
            || gap(best) < scale.slope * 0.75
            || trials.iter().any(|t| t.crf == best.crf + 1 && !target.met_by(&t.score)))
    {
        return None;
    }
    // Nada cumple y ya se probó el mínimo: no hay más que hacer.
    if !trials.iter().any(|t| target.met_by(&t.score)) && tried(scale.min) {
        return None;
    }
    if !trials.iter().any(|t| target.met_by(&t.score))
        && let Some(lowest) = trials.iter().min_by_key(|t| t.crf)
    {
        // El techo de bitrate manda: bajar el CRF ya no sube la calidad.
        if let Some(above) = trials
            .iter()
            .filter(|t| t.crf > lowest.crf)
            .min_by_key(|t| t.crf)
        {
            let expected = scale.slope * (above.crf - lowest.crf) as f64;
            if lowest.score.mean - above.score.mean < expected * 0.25 {
                return None;
            }
        }
        // Ni bajando hasta el mínimo llegaría: una sola prueba en el mínimo.
        let reachable = (lowest.crf - scale.min) as f64 * scale.slope * 1.5;
        if -gap(lowest) > reachable + 0.5 {
            return Some(scale.min);
        }
    }

    let estimate = match trials {
        [] => return None,
        // Primer salto de al menos 2 pasos: con 1 la curva apenas se mueve y
        // se gastan pruebas.
        [only] => {
            let step = gap(only) / scale.slope;
            only.crf as f64 + if step >= 0.0 { step.max(2.0) } else { step.min(-2.0) }
        }
        _ => {
            // Secante entre la prueba que cumple más alta y la que falla más baja.
            let pass = trials.iter().filter(passing).max_by_key(|t| t.crf);
            let fail = trials
                .iter()
                .filter(|t| !target.met_by(&t.score))
                .min_by_key(|t| t.crf);
            match (pass, fail) {
                (Some(pass), Some(fail)) if fail.crf > pass.crf + 1 => {
                    let gp = gap(pass);
                    let gf = gap(fail);
                    let ratio = if (gp - gf).abs() > 1e-6 { gp / (gp - gf) } else { 0.5 };
                    let value = pass.crf as f64 + ratio * (fail.crf - pass.crf) as f64;
                    value.floor().clamp(pass.crf as f64 + 1.0, fail.crf as f64 - 1.0)
                }
                (Some(_), Some(_)) => return None,
                (Some(pass), None) => pass.crf as f64 + (gap(pass) / scale.slope).max(2.0),
                (None, Some(fail)) => fail.crf as f64 + (gap(fail) / scale.slope).min(-2.0),
                (None, None) => return None,
            }
        }
    };
    let mut crf = clamp_crf(estimate, scale);
    // No repetir: moverse un paso en la dirección útil.
    while tried(crf) {
        let last = trials.last()?;
        let step: i16 = if target.met_by(&last.score) { 1 } else { -1 };
        let candidate = crf as i16 + step;
        if candidate < scale.min as i16 || candidate > scale.max as i16 {
            return None;
        }
        crf = candidate as u8;
    }
    Some(crf)
}

/// CRF final: el más alto que cumple. Si ninguno cumple, el de mejor calidad;
/// si varios empatan (el techo de bitrate manda), el más alto de ellos.
pub fn choose_crf(trials: &[Trial], target: QualityTarget, fallback: u8) -> (u8, Option<TrialScore>) {
    if let Some(best) = trials
        .iter()
        .filter(|trial| target.met_by(&trial.score))
        .max_by_key(|trial| trial.crf)
    {
        return (best.crf, Some(best.score));
    }
    let Some(best) = trials
        .iter()
        .max_by(|a, b| a.score.mean.total_cmp(&b.score.mean))
    else {
        return (fallback, None);
    };
    trials
        .iter()
        .filter(|trial| {
            trial.score.mean >= best.score.mean - 0.15 && trial.score.p5 >= best.score.p5 - 0.3
        })
        .max_by_key(|trial| trial.crf)
        .map(|trial| (trial.crf, Some(trial.score)))
        .unwrap_or((best.crf, Some(best.score)))
}

/// Aplica el CRF elegido al plan y actualiza el tamaño estimado.
pub fn apply_quality_search(plan: &mut EncodePlan, result: QualitySearchResult) {
    plan.crf = result.crf;
    plan.quality_rate = true;
    if let Some(score) = &result.predicted {
        let audio_kbps = plan.audio.as_ref().map(|a| a.bitrate_kbps as f64).unwrap_or(0.0);
        let mut video_kbps = score.kbps;
        if let Some(maxrate) = plan.maxrate_kbps {
            video_kbps = video_kbps.min(maxrate as f64);
        }
        plan.estimated_size_bytes =
            ((video_kbps + audio_kbps) * 1000.0 / 8.0 * plan.duration_sec) as u64;
    }
    plan.warnings.insert(0, result.summary());
    plan.quality_search = Some(result);
}

/// Qué binario de FFmpeg ejecuta un paso.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchTool {
    /// FFmpeg de codificación.
    Encode,
    /// FFmpeg con libvmaf.
    Vmaf,
}

/// Datos de una búsqueda sobre una referencia sin pérdidas ya preparada.
#[derive(Debug, Clone)]
pub struct SearchSpec {
    pub target: QualityTarget,
    pub scale: CrfScale,
    /// CRF de partida (el del preset).
    pub start_crf: u8,
    /// Duración de la referencia en segundos.
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    /// Extensión de las pruebas (`mp4` o `mkv`).
    pub ext: &'static str,
}

/// Busca el CRF sobre `reference`. `trial_args(crf, salida)` da la orden de
/// FFmpeg de cada prueba; sirve igual para la conversión y para el Editor.
pub fn search_crf(
    spec: &SearchSpec,
    reference: &Path,
    work_dir: &Path,
    trial_args: &dyn Fn(u8, &Path) -> Result<Vec<String>>,
    run: &mut dyn FnMut(SearchTool, &[String]) -> Result<()>,
    note: &mut dyn FnMut(String),
) -> Result<QualitySearchResult> {
    let model = vmaf_model(spec.width, spec.height).to_string();
    let subsample = vmaf_subsample(spec.width, spec.height);
    let mut temp: Vec<PathBuf> = Vec::new();
    let result = (|| -> Result<QualitySearchResult> {
        let mut trials: Vec<Trial> = Vec::new();
        let mut crf = spec.start_crf.clamp(spec.scale.min, spec.scale.max);
        loop {
            let output = work_dir.join(format!("prueba-crf{crf}.{}", spec.ext));
            let log = work_dir.join(format!("prueba-crf{crf}.json"));
            temp.push(output.clone());
            temp.push(log.clone());
            note(format!(
                "Analizando calidad: prueba {} con CRF {crf}…",
                trials.len() + 1
            ));
            run(SearchTool::Encode, &trial_args(crf, &output)?)?;
            run(
                SearchTool::Vmaf,
                &build_compare_args(&output, reference, &model, subsample, &log),
            )?;
            let (mean, p5) = parse_trial_log(&std::fs::read_to_string(&log)?)?;
            let bytes = std::fs::metadata(&output).map(|m| m.len()).unwrap_or(0);
            let kbps = bytes as f64 * 8.0 / spec.duration.max(0.1) / 1000.0;
            trials.push(Trial {
                crf,
                score: TrialScore { mean, p5, kbps },
            });
            match next_crf(&trials, spec.target, spec.scale) {
                Some(next) => crf = next,
                None => break,
            }
        }
        let (crf, predicted) = choose_crf(&trials, spec.target, spec.start_crf);
        Ok(QualitySearchResult {
            crf,
            preset_crf: spec.start_crf,
            target: spec.target,
            predicted,
            trials,
            model: model.clone(),
        })
    })();
    for path in temp {
        let _ = std::fs::remove_file(path);
    }
    result
}

/// Ejecuta la búsqueda. `run` lanza FFmpeg con los argumentos dados (la app lo
/// implementa con cancelación); `note` recibe mensajes de avance.
/// Clave de caché de una búsqueda: la fuente (ruta, tamaño, fecha), las
/// ventanas, el objetivo y las órdenes exactas de referencia y prueba, que ya
/// recogen encoder, preset, filtros, resolución y fps.
pub fn search_cache_key(
    plan: &EncodePlan,
    windows: &[(f64, f64)],
    target: QualityTarget,
) -> Option<String> {
    use std::hash::{Hash, Hasher};
    let metadata = std::fs::metadata(&plan.input).ok()?;
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let duration: f64 = windows.iter().map(|(_, d)| d).sum();
    let reference = build_reference_args(plan, Path::new("S"), duration, Path::new("R.y4m")).ok()?;
    let trial = build_trial_args(plan, Path::new("R"), duration, 0, Path::new("T")).ok()?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (2u32, &plan.input, metadata.len(), modified).hash(&mut hasher);
    for (start, length) in windows {
        (start.to_bits(), length.to_bits()).hash(&mut hasher);
    }
    (target.mean.to_bits(), target.p5.to_bits()).hash(&mut hasher);
    (reference, trial).hash(&mut hasher);
    Some(format!("{:016x}", hasher.finish()))
}

fn read_cached(path: &Path) -> Option<QualitySearchResult> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// Ejecuta la búsqueda. `run` lanza FFmpeg con los argumentos dados (la app lo
/// implementa con cancelación); `note` recibe mensajes de avance. Con
/// `cache_dir`, un resultado ya medido para la misma fuente y ajustes se
/// reutiliza sin codificar nada.
pub fn run_quality_search_cached(
    plan: &EncodePlan,
    preset_kind: PresetKind,
    quality: QualityMode,
    work_dir: &Path,
    cache_dir: Option<&Path>,
    run: &mut dyn FnMut(SearchTool, &[String]) -> Result<()>,
    note: &mut dyn FnMut(String),
) -> Result<QualitySearchResult> {
    if let Err(reason) = search_supported(plan) {
        return Err(Error::Other(reason.to_string()));
    }
    let start = plan.trim_start_sec.unwrap_or(0.0);
    let windows = sample_windows(start, plan.duration_sec, sample_seconds(plan.width, plan.height));
    let target = QualityTarget::for_plan(preset_kind, quality, plan.speed);
    let cache_file = cache_dir.and_then(|dir| {
        search_cache_key(plan, &windows, target).map(|key| dir.join(format!("{key}.json")))
    });
    if let Some(cached) = cache_file.as_deref().and_then(read_cached) {
        note(format!("Calidad ya medida para este video: CRF {}.", cached.crf));
        return Ok(cached);
    }
    let result = run_quality_search(plan, preset_kind, quality, work_dir, run, note)?;
    if let Some(path) = cache_file {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string(&result) {
            let _ = std::fs::write(path, json);
        }
    }
    Ok(result)
}

pub fn run_quality_search(
    plan: &EncodePlan,
    preset_kind: PresetKind,
    quality: QualityMode,
    work_dir: &Path,
    run: &mut dyn FnMut(SearchTool, &[String]) -> Result<()>,
    note: &mut dyn FnMut(String),
) -> Result<QualitySearchResult> {
    if let Err(reason) = search_supported(plan) {
        return Err(Error::Other(reason.to_string()));
    }
    std::fs::create_dir_all(work_dir)?;
    let start = plan.trim_start_sec.unwrap_or(0.0);
    let windows = sample_windows(start, plan.duration_sec, sample_seconds(plan.width, plan.height));
    let duration: f64 = windows.iter().map(|(_, d)| d).sum();
    let scale = CrfScale::for_plan(plan);
    let spec = SearchSpec {
        target: QualityTarget::for_plan(preset_kind, quality, plan.speed),
        scale,
        // Con hardware se empieza en el mínimo: si ni así cumple, se sabe en
        // una prueba y se pasa a la CPU sin gastar más.
        start_crf: if plan.encoder_kind == EncoderKind::Software {
            plan.crf
        } else {
            scale.min
        },
        duration,
        width: plan.width,
        height: plan.height,
        ext: if plan.container == "mp4" { "mp4" } else { "mkv" },
    };
    let source = work_dir.join("muestras.nut");
    let reference = reference_path(plan, duration, work_dir);

    let result = (|| -> Result<QualitySearchResult> {
        note(format!(
            "Analizando calidad: extrayendo {} muestra{}…",
            windows.len(),
            if windows.len() == 1 { "" } else { "s" }
        ));
        run(SearchTool::Encode, &build_sample_source_args(&plan.input, &windows, &source))?;
        run(
            SearchTool::Encode,
            &build_reference_args(plan, &source, duration, &reference)?,
        )?;
        let _ = std::fs::remove_file(&source);
        let trial_args =
            |crf: u8, output: &Path| build_trial_args(plan, &reference, duration, crf, output);
        search_crf(&spec, &reference, work_dir, &trial_args, run, note)
    })();
    let _ = std::fs::remove_file(&source);
    let _ = std::fs::remove_file(&reference);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trial(crf: u8, mean: f64) -> Trial {
        Trial {
            crf,
            score: TrialScore {
                mean,
                p5: mean - 3.0,
                kbps: 1000.0,
            },
        }
    }

    /// Curva simulada parecida a la medida con x264 en agua (CRF 18 → 97.9,
    /// CRF 22 → 93.3).
    fn curve(crf: u8) -> f64 {
        97.9 - (crf as f64 - 18.0) * 1.15
    }

    fn simulate(start: u8, target: QualityTarget) -> (u8, usize) {
        let scale = CrfScale::for_codec("h264");
        let mut trials = vec![trial(start, curve(start))];
        while let Some(next) = next_crf(&trials, target, scale) {
            trials.push(trial(next, curve(next)));
        }
        (choose_crf(&trials, target, start).0, trials.len())
    }

    #[test]
    fn encuentra_el_crf_mas_alto_que_cumple() {
        let target = QualityTarget { mean: 95.0, p5: 90.0 };
        // Exacto: 97.9 - (c-18)*1.15 >= 95 → c <= 20.5 → 20.
        let (crf, trials) = simulate(16, target);
        assert_eq!(crf, 20);
        assert!(trials <= MAX_TRIALS);
        let (crf, _) = simulate(26, target);
        assert_eq!(crf, 20);
    }

    #[test]
    fn sin_ninguna_prueba_valida_elige_la_mas_baja() {
        // Objetivo inalcanzable con esta curva.
        let target = QualityTarget { mean: 150.0, p5: 150.0 };
        let (crf, _) = simulate(16, target);
        assert!(crf <= 12, "crf {crf}");
    }

    #[test]
    fn con_techo_de_bitrate_deja_de_bajar() {
        // Medido con Instagram (24 Mbps) en mar 4K: la calidad no se mueve.
        let flat = |crf: u8, mean: f64| Trial {
            crf,
            score: TrialScore {
                mean,
                p5: mean - 3.3,
                kbps: 26_600.0,
            },
        };
        let target = QualityTarget { mean: 97.0, p5: 93.0 };
        let scale = CrfScale::for_codec("h264");
        let trials = vec![flat(16, 94.42), flat(14, 94.32)];
        assert_eq!(next_crf(&trials, target, scale), None);
        // Empatan: se queda el CRF más alto (menos bits, misma calidad).
        assert_eq!(choose_crf(&trials, target, 16).0, 16);
    }

    #[test]
    fn inalcanzable_salta_al_minimo() {
        // GPU en el techo: 89 con objetivo 97 y solo 2 pasos hasta el mínimo.
        let target = QualityTarget { mean: 97.0, p5: 93.0 };
        let scale = CrfScale {
            slope: 0.66,
            ..CrfScale::for_codec("h264")
        };
        let first = Trial {
            crf: 12,
            score: TrialScore {
                mean: 89.0,
                p5: 81.0,
                kbps: 25_000.0,
            },
        };
        assert_eq!(next_crf(&[first], target, scale), Some(scale.min));
    }

    #[test]
    fn objetivos_por_destino() {
        let social = QualityTarget::for_plan(PresetKind::Social, QualityMode::Max, SpeedMode::Quality);
        let archive = QualityTarget::for_plan(PresetKind::Archive, QualityMode::Max, SpeedMode::Quality);
        assert!(social.mean > archive.mean);
        let ultra = QualityTarget::for_plan(PresetKind::Archive, QualityMode::Ultra, SpeedMode::Monster);
        assert!(ultra.mean > archive.mean);
    }

    #[test]
    fn ventanas_dentro_del_tramo() {
        let windows = sample_windows(4.0, 60.0, 2.0);
        assert_eq!(windows.len(), 3);
        for (start, duration) in &windows {
            assert!(*start >= 4.0 && start + duration <= 64.0 + 1e-9);
        }
        assert_eq!(sample_windows(0.0, 6.0, 2.0), vec![(2.0, 2.0)]);
        assert_eq!(sample_windows(0.0, 1.5, 2.0), vec![(0.0, 1.5)]);
        assert_eq!(sample_windows(0.0, 600.0, 2.0).len(), 4);
    }

    #[test]
    fn lee_media_y_p5_del_log() {
        let frames: Vec<String> = (0..20)
            .map(|i| format!("{{\"frameNum\":{i},\"metrics\":{{\"vmaf\":{}}}}}", 80 + i))
            .collect();
        let raw = format!("{{\"frames\":[{}]}}", frames.join(","));
        let (mean, p5) = parse_trial_log(&raw).unwrap();
        assert!((mean - 89.5).abs() < 1e-9);
        assert!((p5 - 81.0).abs() < 1e-9);
    }

    #[test]
    fn modelo_4k_para_salidas_grandes() {
        assert_eq!(vmaf_model(2160, 3840), "vmaf_4k_v0.6.1");
        assert_eq!(vmaf_model(1080, 1920), "vmaf_v0.6.1");
    }
}

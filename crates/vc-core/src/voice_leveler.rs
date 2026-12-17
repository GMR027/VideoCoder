use crate::audio::{AudioLoudness, measure_loudness_range};
use crate::error::{Error, Result};
use crate::util::ffmpeg_bin;
use serde::{Deserialize, Serialize};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;

const ANALYSIS_RATE: u32 = 16_000;
const FRAME_MS: f64 = 20.0;
const MIN_SPEECH_FRAMES: usize = 6;
const SILENCE_FRAMES: usize = 10;

/// Presets de nivelación que puede elegir el usuario en el Preparador.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum VoiceLevelPreset {
    #[default]
    Off,
    /// Solo lleva el volumen global al target, sin tocar la dinámica.
    Normalize,
    Soft,
    Balanced,
    Strong,
    /// Ventana larga para contenido con música continua.
    Music,
    /// Analiza el archivo y elige uno de los presets anteriores.
    Auto,
}

impl VoiceLevelPreset {
    pub fn is_leveling(self) -> bool {
        matches!(
            self,
            Self::Soft | Self::Balanced | Self::Strong | Self::Music | Self::Auto
        )
    }

    pub fn is_active(self) -> bool {
        !matches!(self, Self::Off)
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Off => "Desactivado",
            Self::Normalize => "Solo normalizar",
            Self::Soft => "Suave",
            Self::Balanced => "Equilibrado",
            Self::Strong => "Fuerte",
            Self::Music => "Música/ambiente",
            Self::Auto => "Automático",
        }
    }

    pub fn params(self) -> Option<VoiceLevelParams> {
        match self {
            Self::Soft => Some(VoiceLevelParams {
                window_ms: 300,
                max_boost_db: 12.0,
                threshold_offset_db: 8.0,
                peak: 0.95,
                gaussian: 15,
                compressor_ratio: 2.0,
                compressor_threshold_db: -20.0,
            }),
            Self::Balanced => Some(VoiceLevelParams {
                window_ms: 200,
                max_boost_db: 24.0,
                threshold_offset_db: 6.0,
                peak: 0.92,
                gaussian: 15,
                compressor_ratio: 3.0,
                compressor_threshold_db: -22.0,
            }),
            Self::Strong => Some(VoiceLevelParams {
                window_ms: 150,
                max_boost_db: 30.0,
                threshold_offset_db: 3.0,
                peak: 0.90,
                gaussian: 15,
                compressor_ratio: 4.0,
                compressor_threshold_db: -25.0,
            }),
            Self::Music => Some(VoiceLevelParams {
                window_ms: 500,
                max_boost_db: 10.0,
                threshold_offset_db: 8.0,
                peak: 0.95,
                gaussian: 31,
                compressor_ratio: 1.5,
                compressor_threshold_db: -20.0,
            }),
            Self::Off | Self::Normalize | Self::Auto => None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct VoiceLevelParams {
    pub window_ms: u32,
    pub max_boost_db: f64,
    pub threshold_offset_db: f64,
    pub peak: f64,
    pub gaussian: u32,
    pub compressor_ratio: f64,
    pub compressor_threshold_db: f64,
}

/// Resultado del análisis de voz de un archivo o fragmento.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceLevelAnalysis {
    pub integrated_lufs: f64,
    pub true_peak_dbtp: f64,
    pub lra_lu: f64,
    pub speech_ratio: f64,
    pub noise_floor_dbfs: f64,
    pub p10_lufs: f64,
    pub p50_lufs: f64,
    pub p90_lufs: f64,
    pub variation_lu: f64,
    pub clipped_samples: u64,
    pub suggested_preset: VoiceLevelPreset,
}

impl VoiceLevelAnalysis {
    pub fn snr_db(&self) -> f64 {
        (self.p50_lufs - self.noise_floor_dbfs).max(0.0)
    }
}

impl Default for VoiceLevelAnalysis {
    fn default() -> Self {
        Self {
            integrated_lufs: -70.0,
            true_peak_dbtp: -70.0,
            lra_lu: 0.0,
            speech_ratio: 0.0,
            noise_floor_dbfs: -70.0,
            p10_lufs: -70.0,
            p50_lufs: -70.0,
            p90_lufs: -70.0,
            variation_lu: 0.0,
            clipped_samples: 0,
            suggested_preset: VoiceLevelPreset::Off,
        }
    }
}

/// Resuelve el modo automático con el análisis disponible.
pub fn resolve_preset(
    requested: VoiceLevelPreset,
    analysis: Option<&VoiceLevelAnalysis>,
) -> VoiceLevelPreset {
    if requested != VoiceLevelPreset::Auto {
        return requested;
    }
    analysis
        .map(|value| value.suggested_preset)
        .unwrap_or(VoiceLevelPreset::Balanced)
}

/// Cadena `dynaudnorm` ajustada al ruido de fondo y a la SNR del archivo.
///
/// Devuelve `None` si el preset no requiere nivelación dinámica.
pub fn leveling_filter(
    analysis: Option<&VoiceLevelAnalysis>,
    requested: VoiceLevelPreset,
) -> Option<String> {
    let preset = resolve_preset(requested, analysis);
    let params = preset.params()?;

    let snr = analysis.map(VoiceLevelAnalysis::snr_db).unwrap_or(30.0);
    let noise_floor = analysis
        .map(|value| value.noise_floor_dbfs)
        .unwrap_or(-60.0);
    let max_boost_db = params.max_boost_db.min((snr - 6.0).max(0.0));
    let max_gain = 10f64.powf(max_boost_db / 20.0).clamp(1.0, 31.6);
    let threshold_db = (noise_floor + params.threshold_offset_db).clamp(-70.0, -20.0);
    let threshold = 10f64.powf(threshold_db / 20.0).clamp(0.0001, 0.1);

    Some(format!(
        "dynaudnorm=f={}:g={}:p={:.2}:m={:.3}:n=true:c=true:t={threshold:.6},\
         acompressor=threshold={:.1}dB:ratio={:.2}:attack=10:release=200:makeup=1:knee=6",
        params.window_ms,
        params.gaussian,
        params.peak,
        max_gain,
        params.compressor_threshold_db,
        params.compressor_ratio
    ))
}

/// Argumentos para renderizar el audio nivelado a un WAV temporal.
pub fn build_level_audio_args(
    input: &str,
    start_sec: f64,
    duration_sec: f64,
    filter: &str,
    output: &Path,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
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
        "-map".into(),
        "0:a:0".into(),
        "-vn".into(),
        "-af".into(),
        format!("aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,{filter}"),
        "-c:a".into(),
        "pcm_s16le".into(),
        "-ar".into(),
        "48000".into(),
        "-ac".into(),
        "2".into(),
        output.to_string_lossy().to_string(),
    ]);
    args
}

/// Cadena de masterización final: ganancia lineal + limitador de pico.
pub fn build_mastering_filter(gain_db: f64, true_peak_dbtp: f64) -> String {
    let peak = if true_peak_dbtp.is_finite() {
        true_peak_dbtp.clamp(-9.0, 0.0) - 1.5
    } else {
        -2.5
    };
    let limit = 10f64.powf(peak / 20.0).clamp(0.06, 1.0);
    format!(
        "volume={:.3}dB,alimiter=limit={limit:.6}:level=false",
        gain_db.clamp(-24.0, 24.0)
    )
}

/// Ganancia lineal que lleva el audio al target. El limitador final se
/// encarga de que los picos no superen el techo configurado.
pub fn final_gain_db(loudness: &AudioLoudness, target_lufs: f64, _true_peak_dbtp: f64) -> f64 {
    if !loudness.integrated_lufs.is_finite() || loudness.integrated_lufs <= -69.0 {
        return 0.0;
    }
    let target = target_lufs.clamp(-30.0, -5.0);
    (target - loudness.integrated_lufs).clamp(-24.0, 24.0)
}

/// Analiza la variación de voz de un archivo o fragmento.
pub fn analyze_voice_level(
    path: &str,
    start_sec: f64,
    duration_sec: f64,
) -> Result<VoiceLevelAnalysis> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let loudness = measure_loudness_range(path, start_sec, duration_sec).unwrap_or(AudioLoudness {
        integrated_lufs: -70.0,
        true_peak_dbtp: -70.0,
        lra_lu: 0.0,
        threshold_lufs: None,
    });

    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into()];
    if start_sec.is_finite() && start_sec > 0.0 {
        args.extend(["-ss".into(), format!("{start_sec:.3}")]);
    }
    args.extend([
        "-i".into(),
        path.to_string(),
        "-t".into(),
        if duration_sec.is_finite() && duration_sec > 0.0 {
            format!("{duration_sec:.3}")
        } else {
            "36000".to_string()
        },
        "-vn".into(),
        "-ac".into(),
        "1".into(),
        "-ar".into(),
        ANALYSIS_RATE.to_string(),
        "-f".into(),
        "f32le".into(),
        "pipe:1".into(),
    ]);

    let mut child = Command::new(ffmpeg)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;

    let stderr = child.stderr.take();
    let stderr_thread = thread::spawn(move || {
        let mut buffer = String::new();
        if let Some(stderr) = stderr {
            let mut reader = BufReader::new(stderr);
            let _ = reader.read_to_string(&mut buffer);
        }
        buffer
    });

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| Error::Other("FFmpeg no expuso el audio para analizar.".to_string()))?;
    let mut reader = BufReader::new(stdout);
    let frame_samples = (ANALYSIS_RATE as f64 * FRAME_MS / 1000.0).round() as usize;
    let mut frame_energy = 0f64;
    let mut frame_count = 0usize;
    let mut energies: Vec<f64> = Vec::new();
    let mut clipped_samples = 0u64;
    let mut leftover: Vec<u8> = Vec::with_capacity(4);
    let mut buffer = [0u8; 64 * 1024];

    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        leftover.extend_from_slice(&buffer[..read]);
        let full = leftover.len() / 4 * 4;
        for chunk in leftover[..full].chunks_exact(4) {
            let sample = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            if !sample.is_finite() {
                continue;
            }
            if sample.abs() >= 0.999 {
                clipped_samples += 1;
            }
            frame_energy += (sample as f64) * (sample as f64);
            frame_count += 1;
            if frame_count >= frame_samples {
                energies.push((frame_energy / frame_count as f64).max(1e-12));
                frame_energy = 0.0;
                frame_count = 0;
            }
        }
        leftover.drain(..full);
    }
    if frame_count > 0 {
        energies.push((frame_energy / frame_count as f64).max(1e-12));
    }

    let status = child.wait().map_err(|source| Error::Process {
        tool: "ffmpeg".to_string(),
        source,
    })?;
    let error_log = stderr_thread.join().unwrap_or_default();
    if !status.success() {
        return Err(Error::EncodeFailed(error_log.trim().to_string()));
    }
    if energies.is_empty() {
        return Ok(VoiceLevelAnalysis {
            integrated_lufs: loudness.integrated_lufs,
            true_peak_dbtp: loudness.true_peak_dbtp,
            lra_lu: loudness.lra_lu,
            ..VoiceLevelAnalysis::default()
        });
    }

    let frame_db: Vec<f64> = energies
        .iter()
        .map(|energy| (10.0 * energy.log10()).clamp(-120.0, 0.0))
        .collect();
    let mut sorted_frames = frame_db.clone();
    sorted_frames.sort_by(|left, right| left.total_cmp(right));
    let noise_floor = percentile(&sorted_frames, 0.10).max(-70.0);
    let p50_all = percentile(&sorted_frames, 0.50);
    let p90_all = percentile(&sorted_frames, 0.90);
    let dynamic = (p90_all - noise_floor).max(1.0);
    let offset = (dynamic * 0.30).clamp(6.0, 18.0);
    let threshold = (noise_floor + offset).min(p50_all - 3.0).max(-60.0);

    let mut speech = vec![false; frame_db.len()];
    let mut speech_frames = 0usize;
    let mut segment_start: Option<usize> = None;
    let mut quiet_run = 0usize;
    for (index, db) in frame_db.iter().enumerate() {
        if *db >= threshold {
            quiet_run = 0;
            if segment_start.is_none() {
                segment_start = Some(index);
            }
        } else if let Some(start) = segment_start {
            quiet_run += 1;
            if quiet_run >= SILENCE_FRAMES {
                let end = index + 1 - quiet_run;
                if end.saturating_sub(start) >= MIN_SPEECH_FRAMES {
                    for value in &mut speech[start..end] {
                        *value = true;
                    }
                }
                segment_start = None;
                quiet_run = 0;
            }
        }
    }
    if let Some(start) = segment_start
        && frame_db.len().saturating_sub(start) >= MIN_SPEECH_FRAMES
    {
        for value in &mut speech[start..] {
            *value = true;
        }
    }
    for value in &speech {
        if *value {
            speech_frames += 1;
        }
    }

    let window_frames = (400.0 / FRAME_MS).round() as usize;
    let hop_frames = (100.0 / FRAME_MS).round() as usize;
    let mut speech_windows: Vec<f64> = Vec::new();
    let mut all_windows: Vec<f64> = Vec::new();
    if frame_db.len() <= window_frames {
        let energy = energies.iter().sum::<f64>() / energies.len() as f64;
        all_windows.push((10.0 * energy.log10()).clamp(-120.0, 0.0));
    } else {
        let mut start = 0usize;
        while start + window_frames <= frame_db.len() {
            let end = start + window_frames;
            let energy = energies[start..end].iter().sum::<f64>() / window_frames as f64;
            let db = (10.0 * energy.log10()).clamp(-120.0, 0.0);
            all_windows.push(db);
            let voiced = speech[start..end].iter().filter(|value| **value).count();
            if voiced * 2 >= window_frames {
                speech_windows.push(db);
            }
            start += hop_frames.max(1);
        }
    }
    let windows = if speech_windows.len() >= 3 {
        speech_windows
    } else {
        all_windows
    };
    let mut sorted_windows = windows;
    sorted_windows.sort_by(|left, right| left.total_cmp(right));
    let p10 = percentile(&sorted_windows, 0.10);
    let p50 = percentile(&sorted_windows, 0.50);
    let p90 = percentile(&sorted_windows, 0.90);
    let speech_ratio = speech_frames as f64 / frame_db.len() as f64;

    let mut analysis = VoiceLevelAnalysis {
        integrated_lufs: loudness.integrated_lufs,
        true_peak_dbtp: loudness.true_peak_dbtp,
        lra_lu: loudness.lra_lu,
        speech_ratio,
        noise_floor_dbfs: noise_floor,
        p10_lufs: p10,
        p50_lufs: p50,
        p90_lufs: p90,
        variation_lu: (p90 - p10).max(0.0),
        clipped_samples,
        suggested_preset: VoiceLevelPreset::Off,
    };
    analysis.suggested_preset = suggest_preset(&analysis);
    Ok(analysis)
}

fn suggest_preset(analysis: &VoiceLevelAnalysis) -> VoiceLevelPreset {
    if analysis.p50_lufs <= -60.0 {
        return VoiceLevelPreset::Off;
    }
    if analysis.variation_lu < 6.0 {
        return VoiceLevelPreset::Normalize;
    }
    if analysis.speech_ratio < 0.20 {
        return VoiceLevelPreset::Music;
    }
    if analysis.snr_db() < 12.0 {
        return VoiceLevelPreset::Soft;
    }
    if analysis.variation_lu < 12.0 {
        return VoiceLevelPreset::Soft;
    }
    if analysis.variation_lu < 20.0 {
        return VoiceLevelPreset::Balanced;
    }
    VoiceLevelPreset::Strong
}

fn percentile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return -70.0;
    }
    let position = (q.clamp(0.0, 1.0) * (sorted.len() - 1) as f64).round() as usize;
    sorted[position.min(sorted.len() - 1)]
}

/// Ruta temporal para el audio nivelado de un trabajo.
pub fn level_audio_temp_path(job_id: &str) -> PathBuf {
    let safe: String = job_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect();
    std::env::temp_dir().join(format!("vc-level-{}-{safe}.wav", std::process::id()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn analysis(variation: f64, speech_ratio: f64, snr: f64) -> VoiceLevelAnalysis {
        VoiceLevelAnalysis {
            p50_lufs: -20.0,
            noise_floor_dbfs: -20.0 - snr,
            variation_lu: variation,
            speech_ratio,
            ..VoiceLevelAnalysis::default()
        }
    }

    #[test]
    fn auto_elige_preset_segun_variacion() {
        assert_eq!(
            suggest_preset(&analysis(10.0, 0.8, 25.0)),
            VoiceLevelPreset::Soft
        );
        assert_eq!(
            suggest_preset(&analysis(15.0, 0.8, 25.0)),
            VoiceLevelPreset::Balanced
        );
        assert_eq!(
            suggest_preset(&analysis(25.0, 0.8, 25.0)),
            VoiceLevelPreset::Strong
        );
        assert_eq!(
            suggest_preset(&analysis(25.0, 0.8, 8.0)),
            VoiceLevelPreset::Soft
        );
        assert_eq!(
            suggest_preset(&analysis(10.0, 0.1, 25.0)),
            VoiceLevelPreset::Music
        );
        assert_eq!(
            suggest_preset(&analysis(4.0, 0.9, 5.0)),
            VoiceLevelPreset::Normalize
        );
    }

    #[test]
    fn filtro_usa_umbral_de_ruido_y_limita_ganancia() {
        let analysis = analysis(18.0, 0.9, 20.0);
        let filter = leveling_filter(Some(&analysis), VoiceLevelPreset::Balanced).unwrap();
        assert!(filter.contains("dynaudnorm=f=200"));
        assert!(filter.contains("n=true"));
        assert!(filter.contains("t=0.019953"));
        let gain = filter
            .split(":m=")
            .nth(1)
            .unwrap()
            .split(':')
            .next()
            .unwrap()
            .parse::<f64>()
            .unwrap();
        assert!((gain - 10f64.powf(14.0 / 20.0)).abs() < 0.01);
    }

    #[test]
    fn normalizar_no_genera_filtro_dinamico() {
        assert!(leveling_filter(None, VoiceLevelPreset::Normalize).is_none());
        assert!(leveling_filter(None, VoiceLevelPreset::Off).is_none());
    }

    #[test]
    fn ganancia_final_lleva_al_target() {
        let loudness = AudioLoudness {
            integrated_lufs: -20.0,
            true_peak_dbtp: -3.0,
            lra_lu: 8.0,
            threshold_lufs: None,
        };
        assert!((final_gain_db(&loudness, -14.0, -1.0) - 6.0).abs() < 0.001);
    }

    #[test]
    fn argumentos_de_nivelacion_incluyen_rango_y_wav() {
        let args = build_level_audio_args(
            "/tmp/voz.mp4",
            2.0,
            5.0,
            "dynaudnorm=f=200",
            Path::new("/tmp/nivelado.wav"),
        );
        assert!(args.windows(2).any(|pair| pair == ["-ss", "2.000"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "5.000"]));
        assert!(args.iter().any(|arg| arg.contains("dynaudnorm=f=200")));
        assert_eq!(args.last().unwrap(), "/tmp/nivelado.wav");
    }
}

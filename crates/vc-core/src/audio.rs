use crate::error::{Error, Result};
use crate::probe::probe_audio;
use crate::util::{ffmpeg_bin, filter_path};
use crate::voice_leveler::{VoiceLevelPreset, leveling_filter};
use serde::{Deserialize, Serialize};
use std::io::{BufReader, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;

pub const DEFAULT_TARGET_LUFS: f64 = -14.0;
pub const DEFAULT_TRUE_PEAK_DBTP: f64 = -1.0;

/// Efectos de audio aplicables a un clip (video con audio o audio externo).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioFx {
    #[serde(default)]
    pub highpass_hz: f64,
    #[serde(default)]
    pub denoise_db: f64,
    /// Reducción de ruido con red neuronal (RNNoise sobre el filtro `arnndn`).
    /// Requiere el modelo instalado desde Ajustes → Herramientas.
    #[serde(default)]
    pub denoise_neural: bool,
    #[serde(default)]
    pub compressor: bool,
    #[serde(default)]
    pub eq_preset: String,
    #[serde(default)]
    pub voice_leveling: VoiceLevelPreset,
    #[serde(default)]
    pub deesser: bool,
    /// Umbral de la puerta de ruido en dBFS. `0` (o mayor que -1) = apagada.
    #[serde(default)]
    pub gate_threshold_db: f64,
}

impl Default for AudioFx {
    fn default() -> Self {
        Self {
            highpass_hz: 0.0,
            denoise_db: 0.0,
            denoise_neural: false,
            compressor: false,
            eq_preset: "flat".to_string(),
            voice_leveling: VoiceLevelPreset::Off,
            deesser: false,
            gate_threshold_db: 0.0,
        }
    }
}

impl AudioFx {
    fn gate_active(&self) -> bool {
        self.gate_threshold_db.is_finite() && self.gate_threshold_db < -1.0
    }

    pub fn is_active(&self) -> bool {
        self.highpass_hz > 0.0
            || self.denoise_db > 0.0
            || self.denoise_neural
            || self.compressor
            || matches!(self.eq_preset.as_str(), "voice" | "warm" | "bright")
            || self.voice_leveling.is_active()
            || self.deesser
            || self.gate_active()
    }

    /// Cadena de filtros FFmpeg con coma inicial, o cadena vacía si está inactivo.
    pub fn filters(&self) -> String {
        let model = if self.denoise_neural {
            crate::tools::rnnoise_model_path()
        } else {
            None
        };
        self.filters_with_model(model.as_deref())
    }

    /// Como [`Self::filters`], recibiendo la ruta del modelo RNNoise ya
    /// resuelta (útil para pruebas y para validar que existe).
    pub fn filters_with_model(&self, rnnoise_model: Option<&Path>) -> String {
        let mut chain = String::new();
        if self.highpass_hz.is_finite() && self.highpass_hz > 0.0 {
            chain.push_str(&format!(
                ",highpass=f={:.1}",
                self.highpass_hz.clamp(20.0, 1000.0)
            ));
        }
        if self.gate_active() {
            let threshold = 10f64.powf(self.gate_threshold_db.clamp(-60.0, -15.0) / 20.0);
            chain.push_str(&format!(
                ",agate=threshold={threshold:.6}:ratio=2:attack=10:release=250:knee=2.82843:range=0.05"
            ));
        }
        if self.denoise_db.is_finite() && self.denoise_db > 0.0 {
            chain.push_str(&format!(
                ",afftdn=nr={:.1}:nf=-40",
                self.denoise_db.clamp(0.1, 40.0)
            ));
        }
        if self.denoise_neural
            && let Some(model) = rnnoise_model
        {
            // arnndn convierte a 48 kHz y acepta mono/estéreo por sí mismo.
            chain.push_str(&format!(",arnndn=m={}:mix=1.0", filter_path(model)));
        }
        if self.deesser {
            chain.push_str(",deesser=i=0.5:m=0.5");
        }
        if self.compressor {
            chain.push_str(
                ",compand=attacks=0.02:decays=0.2:points=-70/-70|-30/-18|-15/-10|0/-4:soft-knee=6",
            );
        }
        match self.eq_preset.as_str() {
            "voice" => {
                chain.push_str(",equalizer=f=250:t=q:w=1:g=-2,equalizer=f=3000:t=q:w=1.2:g=3")
            }
            "warm" => {
                chain.push_str(",equalizer=f=120:t=q:w=0.8:g=3,equalizer=f=8000:t=q:w=1:g=-1")
            }
            "bright" => {
                chain.push_str(",equalizer=f=250:t=q:w=1:g=-1,equalizer=f=6000:t=q:w=1:g=3")
            }
            _ => {}
        }
        if let Some(leveling) = leveling_filter(None, self.voice_leveling) {
            chain.push(',');
            chain.push_str(&leveling);
        }
        chain
    }
}

/// Cadena autónoma de RNNoise para el Preparador: solo `arnndn` (limpia la
/// voz y convierte a 48 kHz por su cuenta).
pub fn rnnoise_only_filter(model: &Path) -> String {
    format!("arnndn=m={}:mix=1.0", filter_path(model))
}

/// Filtro `sidechaincompress` compartido por Editor y Estudio para auto-ducking.
pub fn sidechain_compress_filter(
    reduction_db: f64,
    attack_ms: f64,
    release_ms: f64,
    sensitivity: f64,
) -> String {
    let sensitivity = if sensitivity.is_finite() {
        sensitivity.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let threshold_db = -30.0 + sensitivity * 18.0;
    let threshold_lin = 10f64.powf(threshold_db / 20.0).clamp(0.000976563, 1.0);
    let reduction = if reduction_db.is_finite() {
        reduction_db.clamp(0.0, 24.0)
    } else {
        12.0
    };
    let ratio = (2.0 + reduction).clamp(1.0, 20.0);
    let attack = if attack_ms.is_finite() {
        attack_ms.clamp(0.01, 2000.0)
    } else {
        20.0
    };
    let release = if release_ms.is_finite() {
        release_ms.clamp(0.01, 9000.0)
    } else {
        350.0
    };
    format!(
        "sidechaincompress=threshold={threshold_lin:.6}:ratio={ratio:.2}:attack={attack:.1}:release={release:.1}:makeup=1:level_sc=1:knee=2.82843"
    )
}

/// Silencio detectado en un archivo (segundos del archivo original).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioSilenceRange {
    pub start_sec: f64,
    pub end_sec: f64,
}

pub fn build_silence_detect_args(
    path: &str,
    threshold_db: f64,
    min_silence_sec: f64,
) -> Vec<String> {
    let threshold = if threshold_db.is_finite() {
        threshold_db.clamp(-80.0, -10.0)
    } else {
        -35.0
    };
    let min_silence = if min_silence_sec.is_finite() {
        min_silence_sec.clamp(0.05, 10.0)
    } else {
        0.35
    };
    vec![
        "-hide_banner".into(),
        "-nostats".into(),
        "-i".into(),
        path.to_string(),
        "-vn".into(),
        "-af".into(),
        format!("silencedetect=noise={threshold:.1}dB:d={min_silence:.2}"),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]
}

/// Extrae los tramos de silencio de la salida de `silencedetect`.
pub fn parse_silence_ranges(raw: &str, duration_sec: f64) -> Vec<AudioSilenceRange> {
    let mut ranges = Vec::new();
    let mut open_start: Option<f64> = None;
    let parse_after = |line: &str, marker: &str| -> Option<f64> {
        let index = line.find(marker)?;
        let token = line[index + marker.len()..]
            .trim()
            .split_whitespace()
            .next()?;
        token.parse::<f64>().ok().filter(|value| value.is_finite())
    };
    for line in raw.lines() {
        if line.contains("silence_start:") {
            if let Some(value) = parse_after(line, "silence_start:") {
                open_start = Some(value.max(0.0));
            }
        } else if line.contains("silence_end:") {
            if let (Some(start), Some(end)) =
                (open_start.take(), parse_after(line, "silence_end:"))
                && end > start
            {
                ranges.push(AudioSilenceRange {
                    start_sec: start,
                    end_sec: end,
                });
            }
        }
    }
    if let Some(start) = open_start {
        let end = if duration_sec.is_finite() && duration_sec > start {
            duration_sec
        } else {
            start
        };
        if end > start {
            ranges.push(AudioSilenceRange {
                start_sec: start,
                end_sec: end,
            });
        }
    }
    ranges.sort_by(|left, right| left.start_sec.total_cmp(&right.start_sec));
    ranges
}

/// Detecta los silencios de un archivo de audio o video con FFmpeg.
pub fn detect_audio_silences(
    path: &str,
    threshold_db: f64,
    min_silence_sec: f64,
) -> Result<Vec<AudioSilenceRange>> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let info = probe_audio(file)?;
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let output = Command::new(ffmpeg)
        .args(build_silence_detect_args(
            path,
            threshold_db,
            min_silence_sec,
        ))
        .output()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(Error::EncodeFailed(stderr.trim().to_string()));
    }
    Ok(parse_silence_ranges(&stderr, info.duration_sec))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioLoudness {
    pub integrated_lufs: f64,
    pub true_peak_dbtp: f64,
    pub lra_lu: f64,
    #[serde(default)]
    pub threshold_lufs: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WaveformData {
    pub duration_sec: f64,
    pub peaks_left: Vec<f32>,
    pub peaks_right: Vec<f32>,
}

/// Cadena de normalización de loudness + limitador de pico real.
pub fn loudness_normalization_filters(target_lufs: f64, true_peak_dbtp: f64) -> String {
    let target = if target_lufs.is_finite() {
        target_lufs.clamp(-30.0, -5.0)
    } else {
        DEFAULT_TARGET_LUFS
    };
    let peak = if true_peak_dbtp.is_finite() {
        true_peak_dbtp.clamp(-9.0, 0.0)
    } else {
        DEFAULT_TRUE_PEAK_DBTP
    };
    let linear_limit = 10f64.powf(peak / 20.0).clamp(0.06, 1.0);
    format!(
        ",loudnorm=I={target:.1}:TP={peak:.1}:LRA=11:linear=true,alimiter=limit={linear_limit:.6}:level=false"
    )
}

pub fn build_loudness_args(path: &str) -> Vec<String> {
    build_loudness_args_range(path, 0.0, 0.0)
}

/// Argumentos de `ebur128` para medir solo un rango del archivo.
pub fn build_loudness_args_range(path: &str, start_sec: f64, duration_sec: f64) -> Vec<String> {
    let mut args: Vec<String> = vec!["-hide_banner".into(), "-nostats".into()];
    if start_sec.is_finite() && start_sec > 0.0 {
        args.extend(["-ss".into(), format!("{start_sec:.3}")]);
    }
    args.extend(["-i".into(), path.to_string()]);
    if duration_sec.is_finite() && duration_sec > 0.0 {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    args.extend([
        "-vn".into(),
        "-filter_complex".into(),
        "ebur128=peak=true".into(),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]);
    args
}

pub fn measure_loudness(path: &str) -> Result<AudioLoudness> {
    measure_loudness_range(path, 0.0, 0.0)
}

/// Mide loudness integrado, LRA y pico real de un fragmento.
pub fn measure_loudness_range(
    path: &str,
    start_sec: f64,
    duration_sec: f64,
) -> Result<AudioLoudness> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let output = Command::new(ffmpeg)
        .args(build_loudness_args_range(path, start_sec, duration_sec))
        .output()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(Error::EncodeFailed(stderr.trim().to_string()));
    }
    parse_ebur128_summary(&stderr)
}

/// Extrae el resumen final de `ebur128=peak=true` del stderr de FFmpeg.
pub fn parse_ebur128_summary(raw: &str) -> Result<AudioLoudness> {
    let summary = raw
        .rfind("Summary:")
        .map(|index| &raw[index..])
        .ok_or_else(|| {
            Error::EncodeFailed("FFmpeg no devolvió el resumen de loudness.".to_string())
        })?;

    #[derive(Clone, Copy)]
    enum Section {
        None,
        Integrated,
        Range,
        Peak,
    }

    let mut section = Section::None;
    let mut integrated = None;
    let mut threshold = None;
    let mut lra = None;
    let mut true_peak = None;

    for line in summary.lines() {
        let line = line.trim();
        if line.starts_with("Integrated loudness") {
            section = Section::Integrated;
            continue;
        }
        if line.starts_with("Loudness range") {
            section = Section::Range;
            continue;
        }
        if line.starts_with("True peak") {
            section = Section::Peak;
            continue;
        }
        match section {
            Section::Integrated if line.starts_with("I:") => {
                integrated = parse_measurement(line);
            }
            Section::Integrated if line.starts_with("Threshold:") => {
                threshold = parse_measurement(line);
            }
            Section::Range if line.starts_with("LRA:") => {
                lra = parse_measurement(line);
            }
            Section::Peak if line.starts_with("Peak:") => {
                true_peak = parse_measurement(line);
            }
            _ => {}
        }
    }

    let integrated = integrated.ok_or_else(|| {
        Error::EncodeFailed("El resumen de loudness no contiene el valor integrado.".to_string())
    })?;
    Ok(AudioLoudness {
        integrated_lufs: integrated,
        true_peak_dbtp: true_peak.unwrap_or(-70.0),
        lra_lu: lra.unwrap_or(0.0),
        threshold_lufs: threshold,
    })
}

fn parse_measurement(line: &str) -> Option<f64> {
    let rest = line.split_once(':')?.1.trim();
    let token = rest.split_whitespace().next()?;
    if token.eq_ignore_ascii_case("-inf") {
        return Some(-70.0);
    }
    token.parse::<f64>().ok().filter(|value| value.is_finite())
}

/// Decodifica el audio a PCM estéreo 8 kHz y calcula picos normalizados por bucket.
pub fn compute_waveform_peaks(path: &str, buckets: u32) -> Result<WaveformData> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let info = probe_audio(file)?;
    let buckets = buckets.clamp(64, 2000) as usize;
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;

    let mut child = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path,
            "-vn",
            "-ac",
            "2",
            "-ar",
            "8000",
            "-f",
            "s16le",
            "pipe:1",
        ])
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
        .ok_or_else(|| Error::Other("FFmpeg no expuso la salida de audio.".to_string()))?;
    let mut reader = BufReader::new(stdout);
    let mut peaks_left = vec![0f32; buckets];
    let mut peaks_right = vec![0f32; buckets];
    let target_frames = (info.duration_sec.max(0.0) * 8000.0).round().max(1.0) as u128;
    let mut frame_index: u128 = 0;
    let mut leftover: Vec<u8> = Vec::with_capacity(4);
    let mut buffer = [0u8; 16 * 1024];

    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        leftover.extend_from_slice(&buffer[..read]);
        let full = leftover.len() / 4 * 4;
        for chunk in leftover[..full].chunks_exact(4) {
            let left = i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / 32768.0;
            let right = i16::from_le_bytes([chunk[2], chunk[3]]) as f32 / 32768.0;
            let bucket =
                ((frame_index * buckets as u128) / target_frames).min(buckets as u128 - 1) as usize;
            peaks_left[bucket] = peaks_left[bucket].max(left.abs());
            peaks_right[bucket] = peaks_right[bucket].max(right.abs());
            frame_index += 1;
        }
        leftover.drain(..full);
    }

    let status = child.wait().map_err(|source| Error::Process {
        tool: "ffmpeg".to_string(),
        source,
    })?;
    let error_log = stderr_thread.join().unwrap_or_default();
    if !status.success() {
        return Err(Error::EncodeFailed(error_log.trim().to_string()));
    }

    let duration_sec = if info.duration_sec > 0.0 {
        info.duration_sec
    } else {
        frame_index as f64 / 8000.0
    };
    Ok(WaveformData {
        duration_sec,
        peaks_left,
        peaks_right,
    })
}

/// Argumentos para renderizar un fragmento de audio con o sin efectos (A/B).
pub fn build_audio_preview_args(
    input: &str,
    start_sec: f64,
    duration_sec: f64,
    fx: &AudioFx,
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
    let duration = if duration_sec.is_finite() {
        duration_sec.clamp(0.5, 15.0)
    } else {
        6.0
    };
    args.extend([
        "-t".into(),
        format!("{duration:.3}"),
        "-i".into(),
        input.to_string(),
        "-vn".into(),
        "-af".into(),
        format!(
            "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo{}",
            fx.filters()
        ),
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

#[cfg(test)]
mod tests {
    use super::*;

    const SUMMARY: &str = r#"
[Parsed_ebur128_0 @ 0x1] t: 2.999977   TARGET:-23 LUFS    M: -32.2 S: -32.2     I: -32.2 LUFS       LRA:  20.0 LU  FTPK: -28.5 dBFS  TPK: -28.5 dBFS
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -14.2 LUFS
    Threshold: -24.5 LUFS

  Loudness range:
    LRA:         7.4 LU
    Threshold: -34.5 LUFS
    LRA low:   -20.1 LUFS
    LRA high:  -12.7 LUFS

  True peak:
    Peak:       -1.2 dBFS
"#;

    #[test]
    fn parsea_resumen_ebur128() {
        let result = parse_ebur128_summary(SUMMARY).unwrap();
        assert!((result.integrated_lufs + 14.2).abs() < 0.001);
        assert!((result.true_peak_dbtp + 1.2).abs() < 0.001);
        assert!((result.lra_lu - 7.4).abs() < 0.001);
        assert_eq!(result.threshold_lufs, Some(-24.5));
    }

    #[test]
    fn silencio_infinito_se_convierte_en_piso() {
        let raw = "\nSummary:\n\n  Integrated loudness:\n    I: -inf LUFS\n    Threshold: -inf LUFS\n\n  Loudness range:\n    LRA: 0.0 LU\n\n  True peak:\n    Peak: -inf dBFS\n";
        let result = parse_ebur128_summary(raw).unwrap();
        assert_eq!(result.integrated_lufs, -70.0);
        assert_eq!(result.true_peak_dbtp, -70.0);
    }

    #[test]
    fn efectos_generan_filtros_esperados() {
        let fx = AudioFx {
            highpass_hz: 90.0,
            denoise_db: 12.0,
            compressor: true,
            eq_preset: "voice".into(),
            ..AudioFx::default()
        };
        let chain = fx.filters();
        assert!(chain.contains("highpass=f=90.0"));
        assert!(chain.contains("afftdn=nr=12.0"));
        assert!(chain.contains("compand="));
        assert!(chain.contains("equalizer=f=3000"));
        assert!(!AudioFx::default().is_active());
    }

    #[test]
    fn nivelacion_de_voz_se_anade_a_los_efectos() {
        let fx = AudioFx {
            voice_leveling: VoiceLevelPreset::Balanced,
            ..AudioFx::default()
        };
        let chain = fx.filters();
        assert!(fx.is_active());
        assert!(chain.contains("dynaudnorm="));
        assert!(chain.contains("acompressor="));
    }

    #[test]
    fn ruido_neuronal_anade_rnnoise_y_ordena_la_cadena() {
        let fx = AudioFx {
            highpass_hz: 80.0,
            denoise_db: 6.0,
            denoise_neural: true,
            deesser: true,
            ..AudioFx::default()
        };
        let chain = fx.filters_with_model(Some(Path::new("/tmp/modelos/std.rnnn")));
        assert!(fx.is_active());
        let denoise = chain.find("afftdn=").unwrap();
        let neural = chain.find("arnndn=m='/tmp/modelos/std.rnnn':mix=1.0").unwrap();
        let deesser = chain.find("deesser=").unwrap();
        assert!(denoise < neural && neural < deesser);
        // Sin modelo instalado no se añade un filtro que FFmpeg no podría abrir.
        let without = fx.filters_with_model(None);
        assert!(!without.contains("arnndn"));
        assert!(without.contains("afftdn="));
        assert!(rnnoise_only_filter(Path::new("/tmp/std.rnnn")).starts_with("arnndn=m="));
    }

    #[test]
    fn normalizacion_incluye_loudnorm_y_limitador() {
        let chain = loudness_normalization_filters(-14.0, -1.0);
        assert!(chain.contains("loudnorm=I=-14.0:TP=-1.0"));
        assert!(chain.contains("alimiter=limit=0.891251:level=false"));
    }

    #[test]
    fn preview_de_audio_incluye_rango_y_efectos() {
        let fx = AudioFx {
            highpass_hz: 80.0,
            ..AudioFx::default()
        };
        let args =
            build_audio_preview_args("/tmp/voz.wav", 2.0, 5.0, &fx, Path::new("/tmp/salida.wav"));
        assert!(args.windows(2).any(|pair| pair == ["-ss", "2.000"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "5.000"]));
        assert!(args.iter().any(|arg| arg.contains("highpass=f=80.0")));
        assert_eq!(args.last().unwrap(), "/tmp/salida.wav");
    }

    #[test]
    fn deesser_y_puerta_se_anaden_en_orden() {
        let fx = AudioFx {
            highpass_hz: 80.0,
            denoise_db: 6.0,
            deesser: true,
            gate_threshold_db: -45.0,
            compressor: true,
            ..AudioFx::default()
        };
        let chain = fx.filters();
        assert!(fx.is_active());
        let highpass = chain.find("highpass=").unwrap();
        let gate = chain.find("agate=").unwrap();
        let denoise = chain.find("afftdn=").unwrap();
        let deesser = chain.find("deesser=").unwrap();
        let compressor = chain.find("compand=").unwrap();
        assert!(highpass < gate && gate < denoise && denoise < deesser && deesser < compressor);
        assert!(chain.contains("agate=threshold=0.005623"));
        assert!(chain.contains("deesser=i=0.5:m=0.5"));

        let off = AudioFx::default();
        assert!(!off.filters().contains("agate"));
        assert!(!off.filters().contains("deesser"));
        assert!(!off.is_active());
    }

    #[test]
    fn parsea_silencios_y_cierra_el_ultimo() {
        let raw = "[silencedetect @ 0x1] silence_start: 1.5\n[silencedetect @ 0x1] silence_end: 2.25 | silence_duration: 0.75\n[silencedetect @ 0x1] silence_start: 4.0\n";
        let ranges = parse_silence_ranges(raw, 5.5);
        assert_eq!(
            ranges,
            vec![
                AudioSilenceRange {
                    start_sec: 1.5,
                    end_sec: 2.25
                },
                AudioSilenceRange {
                    start_sec: 4.0,
                    end_sec: 5.5
                },
            ]
        );
    }

    #[test]
    fn argumentos_de_silencios_acotan_parametros() {
        let args = build_silence_detect_args("/tmp/voz.wav", -200.0, 0.0);
        let joined = args.join(" ");
        assert!(joined.contains("silencedetect=noise=-80.0dB:d=0.05"));
        assert!(args.last().unwrap() == "-");
    }
}

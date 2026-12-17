use crate::error::{Error, Result};
use crate::probe::probe_audio;
use crate::util::ffmpeg_bin;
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
    #[serde(default)]
    pub compressor: bool,
    #[serde(default)]
    pub eq_preset: String,
    #[serde(default)]
    pub voice_leveling: VoiceLevelPreset,
}

impl Default for AudioFx {
    fn default() -> Self {
        Self {
            highpass_hz: 0.0,
            denoise_db: 0.0,
            compressor: false,
            eq_preset: "flat".to_string(),
            voice_leveling: VoiceLevelPreset::Off,
        }
    }
}

impl AudioFx {
    pub fn is_active(&self) -> bool {
        self.highpass_hz > 0.0
            || self.denoise_db > 0.0
            || self.compressor
            || matches!(self.eq_preset.as_str(), "voice" | "warm" | "bright")
            || self.voice_leveling.is_active()
    }

    /// Cadena de filtros FFmpeg con coma inicial, o cadena vacía si está inactivo.
    pub fn filters(&self) -> String {
        let mut chain = String::new();
        if self.highpass_hz.is_finite() && self.highpass_hz > 0.0 {
            chain.push_str(&format!(
                ",highpass=f={:.1}",
                self.highpass_hz.clamp(20.0, 1000.0)
            ));
        }
        if self.denoise_db.is_finite() && self.denoise_db > 0.0 {
            chain.push_str(&format!(
                ",afftdn=nr={:.1}:nf=-40",
                self.denoise_db.clamp(0.1, 40.0)
            ));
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
}

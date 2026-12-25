//! Separa lo que suena en el centro de una mezcla estéreo de lo demás.
//!
//! La voz suele ir en el centro, pero esto no reconoce voces: también se van al
//! centro el bajo o la batería, y una voz con mucho estéreo se queda fuera.
//! `dialoguenhance` calcula el centro por frecuencias; lo demás es cada canal
//! menos ese centro, así que conserva el estéreo y no se anula al pasar a mono.

use crate::error::{Error, Result};
use crate::util::ffmpeg_bin;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StemKind {
    Vocals,
    Instrumental,
}

/// Retardo de `dialoguenhance` a 48 kHz, en muestras.
const CENTER_DELAY: u32 = 1536;
/// Nivel del centro que mejor lo cancela, medido con voz y música conocidas.
const CENTER_GAIN: f64 = 0.8;
/// Diferencia entre canales por debajo de la cual la fuente es mono (dB).
const MONO_DB: f64 = -50.0;

fn stem_filter(kind: StemKind) -> String {
    let mix = match kind {
        StemKind::Vocals => format!("c0={CENTER_GAIN}*c2|c1={CENTER_GAIN}*c2"),
        StemKind::Instrumental => format!("c0=c0-{CENTER_GAIN}*c2|c1=c1-{CENTER_GAIN}*c2"),
    };
    format!(
        "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=pad_len=4096,\
dialoguenhance=original=1:enhance=0:voice=2,atrim=start_sample={CENTER_DELAY},asetpts=N/SR/TB,\
pan=stereo|{mix}"
    )
}

/// Nivel medio (dB) de la suma y la diferencia de los dos canales.
fn side_level(input: &str, start_sec: f64, duration_sec: f64, sign: char) -> Result<f64> {
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-nostats", "-ss", &format!("{:.3}", start_sec.max(0.0))])
        .args(["-t", &format!("{duration_sec:.3}"), "-i", input, "-vn", "-af"])
        .arg(format!(
            "aformat=sample_fmts=fltp:channel_layouts=stereo,pan=mono|c0=0.5*c0{sign}0.5*c1,volumedetect"
        ))
        .args(["-f", "null", "-"])
        .output()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;
    let log = String::from_utf8_lossy(&output.stderr);
    log.lines()
        .find_map(|line| line.split("mean_volume:").nth(1)?.split_whitespace().next()?.parse().ok())
        .ok_or_else(|| Error::EncodeFailed(log.trim().lines().last().unwrap_or("").to_string()))
}

/// `true` si los dos canales llevan lo mismo y no hay nada que separar.
pub fn is_effectively_mono(input: &str, start_sec: f64, duration_sec: f64) -> Result<bool> {
    let side = side_level(input, start_sec, duration_sec, '-')?;
    Ok(side <= side_level(input, start_sec, duration_sec, '+')? + MONO_DB)
}

/// Argumentos de FFmpeg para extraer una pista separada a WAV estéreo 48 kHz.
pub fn build_stem_args(
    input: &str,
    start_sec: f64,
    duration_sec: f64,
    kind: StemKind,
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
    let limit = duration_sec.is_finite() && duration_sec > 0.0;
    if limit {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    args.extend(["-i".into(), input.to_string()]);
    // Otra vez en la salida: el filtro añade una cola de silencio.
    if limit {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    args.extend([
        "-vn".into(),
        "-af".into(),
        stem_filter(kind),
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

/// Genera el centro (voz) y el resto (instrumental) en WAV. Falla si la fuente
/// es mono: el centro sería todo.
pub fn separate_stems(
    input: &str,
    start_sec: f64,
    duration_sec: f64,
    vocals_output: &Path,
    instrumental_output: &Path,
) -> Result<()> {
    let source = Path::new(input);
    if !source.is_file() {
        return Err(Error::FileNotFound(source.to_path_buf()));
    }
    if is_effectively_mono(input, start_sec, duration_sec)? {
        return Err(Error::Other(
            "Este audio es mono: los dos canales suenan igual y no hay un centro que separar.".to_string(),
        ));
    }
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    for (kind, output) in [
        (StemKind::Vocals, vocals_output),
        (StemKind::Instrumental, instrumental_output),
    ] {
        let args = build_stem_args(input, start_sec, duration_sec, kind, output);
        let result = Command::new(&ffmpeg)
            .args(&args)
            .output()
            .map_err(|source| Error::Process {
                tool: "ffmpeg".to_string(),
                source,
            })?;
        if !result.status.success() || !output.is_file() {
            let message = String::from_utf8_lossy(&result.stderr).trim().to_string();
            return Err(Error::EncodeFailed(if message.is_empty() {
                "FFmpeg no pudo separar la pista.".to_string()
            } else {
                message
            }));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_tramo_se_lee_y_se_escribe_con_la_misma_duracion() {
        let args = build_stem_args("/tmp/v.mp4", 1.0, 5.0, StemKind::Vocals, Path::new("/tmp/voz.wav"));
        assert!(args.windows(2).any(|pair| pair == ["-ss", "1.000"]));
        assert_eq!(args.windows(2).filter(|pair| *pair == ["-t", "5.000"]).count(), 2);
    }

    fn samples(path: &Path) -> Vec<[f64; 2]> {
        let output = Command::new(ffmpeg_bin().unwrap())
            .args(["-v", "error", "-i"])
            .arg(path)
            .args(["-f", "f32le", "-ar", "48000", "-ac", "2", "-"])
            .output()
            .unwrap();
        output
            .stdout
            .chunks_exact(8)
            .map(|b| {
                let value = |i: usize| f32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]) as f64;
                [value(0), value(4)]
            })
            .collect()
    }

    /// Amplitud de un tono en una señal.
    fn tone(signal: impl Iterator<Item = f64>, frequency: f64) -> f64 {
        let (mut re, mut im, mut count) = (0.0, 0.0, 0.0);
        for (index, value) in signal.enumerate() {
            let angle = std::f64::consts::TAU * frequency * index as f64 / 48000.0;
            re += value * angle.cos();
            im += value * angle.sin();
            count += 1.0;
        }
        2.0 * (re * re + im * im).sqrt() / count
    }

    #[test]
    fn el_instrumental_sigue_sonando_en_mono() {
        if ffmpeg_bin().is_none() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("vc-stems-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let make = |name: &str, expression: &str| {
            let path = dir.join(name);
            let source = format!("aevalsrc={expression}:s=48000:d=4");
            let ok = Command::new(ffmpeg_bin().unwrap())
                .args(["-v", "error", "-y", "-f", "lavfi", "-i", &source])
                .arg(&path)
                .status()
                .unwrap()
                .success();
            assert!(ok);
            path
        };
        // Centro: 1000 Hz. Lados: 440 Hz a la izquierda y 2500 Hz a la derecha.
        let mix = make(
            "mezcla.wav",
            "'0.2*sin(2*PI*1000*t)+0.2*sin(2*PI*440*t)|0.2*sin(2*PI*1000*t)+0.2*sin(2*PI*2500*t)'",
        );
        let (voice, rest) = (dir.join("voz.wav"), dir.join("resto.wav"));
        separate_stems(&mix.to_string_lossy(), 0.5, 3.0, &voice, &rest).unwrap();
        let (voice, rest) = (samples(&voice), samples(&rest));
        assert_eq!((voice.len(), rest.len()), (144_000, 144_000));
        let mono = |signal: &[[f64; 2]], frequency: f64| {
            tone(signal[24_000..120_000].iter().map(|s| (s[0] + s[1]) * 0.5), frequency)
        };
        // En mono la música conserva casi todo (0,1 por tono) y la voz se va.
        assert!(mono(&rest, 440.0) > 0.08, "{}", mono(&rest, 440.0));
        assert!(mono(&rest, 2500.0) > 0.08, "{}", mono(&rest, 2500.0));
        assert!(mono(&rest, 1000.0) < 0.04, "{}", mono(&rest, 1000.0));
        assert!(mono(&voice, 1000.0) > 0.15, "{}", mono(&voice, 1000.0));
        assert!(mono(&voice, 440.0) < 0.03, "{}", mono(&voice, 440.0));

        let mono_source = make("mono.wav", "'0.2*sin(2*PI*500*t)|0.2*sin(2*PI*500*t)'");
        let error = separate_stems(
            &mono_source.to_string_lossy(), 0.0, 3.0, &dir.join("a.wav"), &dir.join("b.wav"),
        );
        assert!(error.unwrap_err().to_string().contains("mono"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

//! Separación rápida de voz e instrumental por matriz estéreo (mid/side).
//!
//! Funciona mejor cuando la voz está centrada en la mezcla (lo habitual en
//! música y muchos videos). Para separaciones de mayor calidad con modelos
//! neuronales pesados queda la integración opcional de Demucs/MDX en el futuro.

use crate::error::{Error, Result};
use crate::util::ffmpeg_bin;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StemKind {
    Vocals,
    Instrumental,
}

fn stem_filter(kind: StemKind) -> &'static str {
    match kind {
        StemKind::Vocals => {
            "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,\
pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1"
        }
        StemKind::Instrumental => {
            "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,\
pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c1-0.5*c0"
        }
    }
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
    args.extend(["-i".into(), input.to_string()]);
    if duration_sec.is_finite() && duration_sec > 0.0 {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    args.extend([
        "-vn".into(),
        "-af".into(),
        stem_filter(kind).into(),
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

/// Genera ambos stems (voz e instrumental) en WAV.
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
    fn filtros_de_voz_e_instrumental() {
        let vocals = build_stem_args(
            "/tmp/v.mp4",
            1.0,
            5.0,
            StemKind::Vocals,
            Path::new("/tmp/voz.wav"),
        );
        let joined = vocals.join(" ");
        assert!(joined.contains("0.5*c0+0.5*c1"));
        assert!(vocals.windows(2).any(|pair| pair == ["-ss", "1.000"]));
        assert!(vocals.windows(2).any(|pair| pair == ["-t", "5.000"]));
        let instr = build_stem_args(
            "/tmp/v.mp4",
            0.0,
            2.0,
            StemKind::Instrumental,
            Path::new("/tmp/inst.wav"),
        );
        assert!(instr.join(" ").contains("0.5*c0-0.5*c1"));
    }
}

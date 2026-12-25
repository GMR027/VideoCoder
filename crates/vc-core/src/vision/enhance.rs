//! Realce de detalle en caras: decodificar → worker → codificar por tuberías.
//!
//! No reconstruye rostros: solo aumenta el contraste fino dentro de cada cara.

use super::{Guard, VisionRuntime, worker_error};
use crate::error::{Error, Result};
use crate::probe::MediaInfo;
use crate::progress::ProgressParser;
use crate::tracking::fps_ratio;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{ChildStderr, Command, Stdio};

pub struct EnhanceRequest<'a> {
    pub path: &'a str,
    pub start_sec: f64,
    pub duration_sec: f64,
    /// 0–1.
    pub strength: f64,
}

/// Etiquetas de color de la fuente, para volver a YUV con la misma matriz.
struct Colors {
    matrix: &'static str,
    space: String,
    primaries: String,
    transfer: String,
    ten_bit: bool,
}

fn colors(info: &MediaInfo) -> Colors {
    let video = &info.video;
    let known = |value: &Option<String>| {
        value
            .clone()
            .filter(|name| !matches!(name.as_str(), "" | "unknown" | "reserved" | "gbr"))
    };
    // Sin etiquetar se supone lo mismo que los reproductores: BT.709 en HD.
    let fallback = if info.display_height.min(info.display_width) >= 720 { "bt709" } else { "smpte170m" };
    let space = known(&video.color_space).unwrap_or_else(|| fallback.to_string());
    let matrix = match space.as_str() {
        "bt2020nc" | "bt2020c" => "bt2020",
        "smpte170m" | "bt470bg" => "bt601",
        "smpte240m" => "smpte240m",
        "fcc" => "fcc",
        _ => "bt709",
    };
    Colors {
        matrix,
        primaries: known(&video.color_primaries).unwrap_or_else(|| fallback.to_string()),
        transfer: known(&video.color_transfer).unwrap_or_else(|| fallback.to_string()),
        space,
        ten_bit: info.is_hdr || ["10", "12", "16"].iter().any(|depth| {
            video.pix_fmt.contains(&format!("p{depth}")) || video.pix_fmt.contains(&format!("p0{depth}"))
        }),
    }
}

fn input_args(request: &EnhanceRequest) -> Vec<String> {
    let mut args = Vec::new();
    if request.start_sec > 0.0 {
        args.extend(["-ss".to_string(), format!("{:.6}", request.start_sec)]);
    }
    args.extend(["-t".to_string(), format!("{:.6}", request.duration_sec)]);
    args.extend(["-i".to_string(), request.path.to_string()]);
    args
}

fn raw_format(colors: &Colors) -> &'static str {
    if colors.ten_bit { "rgb48le" } else { "rgb24" }
}

fn decode_args(request: &EnhanceRequest, size: (u32, u32), rate: &str, colors: &Colors) -> Vec<String> {
    let mut args: Vec<String> =
        ["-hide_banner", "-loglevel", "error", "-nostdin"].map(String::from).to_vec();
    args.extend(input_args(request));
    args.extend(["-map", "0:v:0", "-an", "-sn", "-dn", "-vf"].map(String::from));
    args.push(format!(
        "fps={rate}:start_time=0,scale={}:{}:in_color_matrix={}:flags=bicubic+accurate_rnd+full_chroma_int",
        size.0, size.1, colors.matrix
    ));
    args.extend(["-f", "rawvideo", "-pix_fmt", raw_format(colors), "pipe:1"].map(String::from));
    args
}

fn encode_args(
    request: &EnhanceRequest,
    size: (u32, u32),
    rate: &str,
    colors: &Colors,
    output: &Path,
) -> Vec<String> {
    let mut args: Vec<String> =
        ["-hide_banner", "-loglevel", "error", "-nostats", "-y", "-f", "rawvideo", "-pix_fmt"]
            .map(String::from)
            .to_vec();
    args.extend([
        raw_format(colors).to_string(),
        "-s".into(),
        format!("{}x{}", size.0, size.1),
        "-r".into(),
        rate.to_string(),
        "-i".into(),
        "pipe:0".into(),
    ]);
    args.extend(input_args(request));
    let pixel = if colors.ten_bit { "yuv420p10le" } else { "yuv420p" };
    args.extend(["-map", "0:v:0", "-map", "1:a:0?", "-vf"].map(String::from));
    args.push(format!(
        "scale=out_color_matrix={}:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format={pixel},setsar=1,setparams=range=tv:colorspace={}:color_primaries={}:color_trc={}",
        colors.matrix, colors.space, colors.primaries, colors.transfer
    ));
    // Archivo intermedio: casi sin pérdida, porque se volverá a codificar.
    if colors.ten_bit {
        args.extend(
            ["-c:v", "libx265", "-preset", "fast", "-crf", "14", "-tag:v", "hvc1", "-x265-params", "log-level=error"]
                .map(String::from),
        );
    } else {
        args.extend(["-c:v", "libx264", "-preset", "fast", "-crf", "14"].map(String::from));
    }
    args.extend(
        ["-c:a", "aac", "-b:a", "320k", "-movflags", "+faststart", "-progress", "pipe:1"]
            .map(String::from),
    );
    args.push(output.to_string_lossy().to_string());
    args
}

fn collect(stderr: Option<ChildStderr>) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut stderr) = stderr {
            let _ = stderr.read_to_string(&mut text);
        }
        text
    })
}

/// Crea `output` (MP4) solo con el tramo pedido. `on_progress` recibe 0–1.
pub fn enhance_faces(
    request: &EnhanceRequest,
    info: &MediaInfo,
    output: &Path,
    cancelled: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(f64),
) -> Result<()> {
    if !(request.duration_sec > 0.0 && request.start_sec.is_finite()) {
        return Err(Error::Other("El tramo a procesar no es válido.".to_string()));
    }
    let result = run(request, info, output, cancelled, on_progress);
    if result.is_err() {
        let _ = std::fs::remove_file(output);
    }
    result
}

fn run(
    request: &EnhanceRequest,
    info: &MediaInfo,
    output: &Path,
    cancelled: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(f64),
) -> Result<()> {
    let runtime = VisionRuntime::locate()?;
    let ffmpeg = crate::util::ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let even = |value: u32| (value.max(2) / 2) * 2;
    let size = (even(info.display_width), even(info.display_height));
    let rate = fps_ratio(if info.video.fps > 0.0 { info.video.fps } else { 30.0 });
    let colors = colors(info);
    let launch = |tool: &str, source: std::io::Error| Error::Process {
        tool: tool.to_string(),
        source,
    };
    let missing = || Error::Other("No se pudo conectar el proceso de video.".to_string());

    let mut decoder = Guard(
        Command::new(&ffmpeg)
            .args(decode_args(request, size, &rate, &colors))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|source| launch("ffmpeg", source))?,
    );
    let decoder_errors = collect(decoder.0.stderr.take());
    let frames = decoder.0.stdout.take().ok_or_else(missing)?;
    let mut worker = Guard(
        runtime
            .command(size.0, size.1)
            .args(["--mode", "enhance"])
            .args(["--strength", &format!("{:.3}", request.strength.clamp(0.0, 1.0))])
            .args(["--depth", if colors.ten_bit { "16" } else { "8" }])
            .stdin(Stdio::from(frames))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|source| launch("python3", source))?,
    );
    let worker_errors = collect(worker.0.stderr.take());
    let enhanced = worker.0.stdout.take().ok_or_else(missing)?;
    let mut encoder = Guard(
        Command::new(&ffmpeg)
            .args(encode_args(request, size, &rate, &colors, output))
            .stdin(Stdio::from(enhanced))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|source| launch("ffmpeg", source))?,
    );
    let encoder_errors = collect(encoder.0.stderr.take());
    let progress = encoder.0.stdout.take().ok_or_else(missing)?;

    let mut parser = ProgressParser::new(request.duration_sec);
    for line in BufReader::new(progress).lines() {
        if cancelled() {
            return Err(Error::Cancelled);
        }
        if let Some(percent) = parser.feed(&line?).percent {
            on_progress((percent / 100.0).clamp(0.0, 1.0));
        }
    }
    let encoded = encoder.0.wait()?.success();
    let worked = worker.0.wait()?.success();
    let decoded = decoder.0.wait()?.success();
    if cancelled() {
        return Err(Error::Cancelled);
    }
    if !worked {
        return Err(worker_error(&worker_errors.join().unwrap_or_default()));
    }
    for (success, errors) in [(decoded, decoder_errors), (encoded, encoder_errors)] {
        if !success {
            let detail = errors.join().unwrap_or_default();
            return Err(Error::EncodeFailed(detail.trim().to_string()));
        }
    }
    Ok(())
}

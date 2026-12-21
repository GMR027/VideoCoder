//! IA acelerada para NVIDIA: ONNX Runtime con TensorRT (fp16, motores en
//! caché) o CUDA, en un entorno Python aislado que VC instala bajo demanda.
//!
//! A diferencia del camino ncnn-Vulkan (fotogramas a PNG en disco), aquí todo
//! va en memoria por tuberías:
//!
//! ```text
//! FFmpeg (decodifica, RGB24) → worker Python (Real-ESRGAN / RIFE en la GPU)
//!   → FFmpeg (escala al destino y codifica el intermedio casi sin pérdidas)
//! ```
//!
//! Modelos: Real-ESRGAN x4plus exportado 1:1 a ONNX (entrada dinámica) y RIFE
//! v4.25 de vs-mlrt (variante v2, entrada `[N, 7, H, W]`). Ambos con SHA-256.

use super::models::{GpuVendor, InstallStep, detect_gpu_vendor, models_root, sha256_file};
use super::pipeline::AiPrepass;
use crate::error::{Error, Result};
use crate::probe::MediaInfo;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

/// Script del worker (se escribe junto al entorno al instalar y al usar).
pub const WORKER_SCRIPT: &str = include_str!("vc_nvidia_ai.py");

/// ONNX Runtime GPU (CUDA 13 y cuDNN 9 llegan como dependencias de pip).
const ORT_SPEC: &str = "onnxruntime-gpu[cuda,cudnn]==1.32.0";
/// TensorRT opcional: si no instala o no carga, el worker usa CUDA.
const TENSORRT_SPEC: &str = "tensorrt-cu13-libs==11.5.0.63";

/// Archivo de modelo verificado.
#[derive(Debug, Clone, Copy)]
pub struct OnnxModel {
    pub url: &'static str,
    pub sha256: &'static str,
    pub bytes: u64,
    /// Nombre del archivo descargado.
    pub download: &'static str,
    /// Dentro del 7z (RIFE), el miembro que se extrae.
    pub member: Option<&'static str>,
    /// Nombre final del `.onnx`.
    pub file: &'static str,
}

pub const ESRGAN_MODEL: OnnxModel = OnnxModel {
    url: "https://huggingface.co/SceneWorks/real-esrgan-onnx/resolve/main/real_esrgan_x4.onnx",
    sha256: "5c586662929cbc686c1a5c38d9c060dbdb4ea5863a1f7672b8c0761e6b89c033",
    bytes: 67_051_616,
    download: "real_esrgan_x4.onnx",
    member: None,
    file: "real_esrgan_x4.onnx",
};

pub const RIFE_MODEL: OnnxModel = OnnxModel {
    url: "https://github.com/AmusementClub/vs-mlrt/releases/download/external-models/rife_v4.25.7z",
    sha256: "172fe975c1775134bb87108e4ec6d1a89e861cc5d3be2ac23bf08afe5ed626b8",
    bytes: 21_026_388,
    download: "rife_v4.25.7z",
    member: Some("rife_v2/rife_v4.25.onnx"),
    file: "rife_v4.25.onnx",
};

/// Descarga aproximada: ONNX Runtime GPU con CUDA y cuDNN, TensorRT y modelos.
pub const DOWNLOAD_MB: f64 = 3_200.0;

pub fn runtime_dir() -> PathBuf {
    models_root().join("nvidia")
}

fn venv_dir(dir: &Path) -> PathBuf {
    dir.join("venv")
}

pub fn python_path(dir: &Path) -> PathBuf {
    venv_dir(dir).join("bin").join("python")
}

pub fn script_path(dir: &Path) -> PathBuf {
    dir.join("vc_nvidia_ai.py")
}

pub fn model_path(dir: &Path, model: &OnnxModel) -> PathBuf {
    dir.join(model.file)
}

/// ¿Hay GPU NVIDIA? (solo entonces se ofrece este backend).
pub fn nvidia_gpu() -> bool {
    detect_gpu_vendor() == GpuVendor::Nvidia
}

/// Entorno y modelos instalados (no comprueba la GPU).
pub fn installed() -> bool {
    let dir = runtime_dir();
    python_path(&dir).is_file()
        && model_path(&dir, &ESRGAN_MODEL).is_file()
        && model_path(&dir, &RIFE_MODEL).is_file()
}

/// Este backend puede hacer la pasada pedida.
pub fn ready() -> bool {
    nvidia_gpu() && installed()
}

/// Pasos de instalación. Las descargas de modelos se verifican después de su
/// paso con [`sha256_file`]; ver [`install`].
pub fn install_steps(dir: &Path) -> Vec<InstallStep> {
    let venv = venv_dir(dir).to_string_lossy().to_string();
    let pip = venv_dir(dir).join("bin").join("pip").to_string_lossy().to_string();
    let python = python_path(dir).to_string_lossy().to_string();
    let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
    let mut steps = vec![
        InstallStep {
            program: "python3",
            args: vec!["-m".into(), "venv".into(), venv],
            message: "Creando el entorno de IA para NVIDIA…".to_string(),
        },
        InstallStep {
            program: "sh",
            args: vec![
                "-c".into(),
                format!(
                    "{} install --disable-pip-version-check --upgrade {} 'numpy<3' 'py7zr==1.1.4'",
                    quote(&pip),
                    quote(ORT_SPEC)
                ),
            ],
            message: "Descargando ONNX Runtime con CUDA y cuDNN (~2 GB)…".to_string(),
        },
        InstallStep {
            program: "sh",
            args: vec![
                "-c".into(),
                format!(
                    "{} install --disable-pip-version-check {} || echo 'TensorRT no se instaló; se usará CUDA.'",
                    quote(&pip),
                    quote(TENSORRT_SPEC)
                ),
            ],
            message: "Descargando TensorRT (opcional, ~1 GB)…".to_string(),
        },
    ];
    for model in [ESRGAN_MODEL, RIFE_MODEL] {
        steps.push(InstallStep {
            program: "curl",
            args: vec![
                "-fL".into(),
                "--retry".into(),
                "3".into(),
                "-o".into(),
                dir.join(model.download).to_string_lossy().to_string(),
                model.url.into(),
            ],
            message: format!(
                "Descargando {} ({:.0} MB)…",
                model.file,
                model.bytes as f64 / 1_048_576.0
            ),
        });
    }
    if let Some(member) = RIFE_MODEL.member {
        steps.push(InstallStep {
            // `env` lanza el Python del entorno recién creado.
            program: "env",
            args: vec![
                python,
                "-I".into(),
                script_path(dir).to_string_lossy().to_string(),
                "extract".into(),
                dir.join(RIFE_MODEL.download).to_string_lossy().to_string(),
                member.into(),
                model_path(dir, &RIFE_MODEL).to_string_lossy().to_string(),
            ],
            message: "Extrayendo RIFE…".to_string(),
        });
    }
    steps
}

/// Instala el entorno, los modelos (verificados con SHA-256) y el script.
/// Si algo falla, borra lo descargado.
pub fn install(run: &mut dyn FnMut(&InstallStep) -> Result<()>) -> Result<PathBuf> {
    let dir = runtime_dir();
    std::fs::create_dir_all(&dir)?;
    std::fs::write(script_path(&dir), WORKER_SCRIPT)?;
    let steps = install_steps(&dir);
    let result = (|| -> Result<PathBuf> {
        for step in &steps {
            run(step)?;
            for model in [ESRGAN_MODEL, RIFE_MODEL] {
                let path = dir.join(model.download);
                let is_download = step.program == "curl"
                    && step.args.iter().any(|arg| Path::new(arg) == path);
                if is_download && sha256_file(&path)? != model.sha256 {
                    let _ = std::fs::remove_file(&path);
                    return Err(Error::Other(format!(
                        "La descarga de {} no coincide con la firma esperada (SHA-256); se descartó.",
                        model.file
                    )));
                }
            }
        }
        let _ = std::fs::remove_file(dir.join(RIFE_MODEL.download));
        if !installed() {
            return Err(Error::Other(
                "La instalación de la IA para NVIDIA quedó incompleta.".to_string(),
            ));
        }
        Ok(python_path(&dir))
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    result
}

/// Órdenes de la cadena de tres procesos.
#[derive(Debug, Clone, PartialEq)]
pub struct NvidiaCommands {
    pub decode: Vec<String>,
    pub python: PathBuf,
    pub worker: Vec<String>,
    pub encode: Vec<String>,
    pub output: PathBuf,
    /// Fotogramas de la fuente que se procesan (para el avance).
    pub frames: usize,
}

/// Construye la cadena para una pasada.
pub fn build_commands(
    prepass: &AiPrepass,
    info: &MediaInfo,
    start_sec: f64,
    duration_sec: f64,
    dir: &Path,
    work_dir: &Path,
) -> NvidiaCommands {
    let width = info.display_width.max(2);
    let height = info.display_height.max(2);
    let decode = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-ss".into(),
        format!("{start_sec:.4}"),
        "-t".into(),
        format!("{duration_sec:.4}"),
        "-i".into(),
        info.path.clone(),
        "-an".into(),
        "-sn".into(),
        "-vf".into(),
        format!("fps={:.5},format=rgb24", prepass.source_fps),
        "-f".into(),
        "rawvideo".into(),
        "-".into(),
    ];
    let mut worker = vec![
        "-I".into(),
        script_path(dir).to_string_lossy().to_string(),
        "run".into(),
        "--width".into(),
        width.to_string(),
        "--height".into(),
        height.to_string(),
        "--cache".into(),
        dir.join("trt-cache").to_string_lossy().to_string(),
    ];
    let (worker_width, worker_height) = if prepass.upscale {
        worker.extend([
            "--upscale-model".into(),
            model_path(dir, &ESRGAN_MODEL).to_string_lossy().to_string(),
        ]);
        (width * 4, height * 4)
    } else {
        (width, height)
    };
    if prepass.fps_multiplier > 1 {
        worker.extend([
            "--rife-model".into(),
            model_path(dir, &RIFE_MODEL).to_string_lossy().to_string(),
            "--multiplier".into(),
            prepass.fps_multiplier.to_string(),
        ]);
    }
    let output = work_dir.join("intermedio-ia.mkv");
    let mut encode: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgb24".into(),
        "-s".into(),
        format!("{worker_width}x{worker_height}"),
        "-framerate".into(),
        format!("{:.5}", prepass.output_fps()),
        "-i".into(),
        "-".into(),
    ];
    if info.audio.is_some() {
        encode.extend([
            "-ss".into(),
            format!("{start_sec:.4}"),
            "-t".into(),
            format!("{duration_sec:.4}"),
            "-i".into(),
            info.path.clone(),
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "1:a:0".into(),
            "-c:a".into(),
            "flac".into(),
        ]);
    }
    encode.extend([
        "-vf".into(),
        format!(
            "scale={}:{}:flags=lanczos+accurate_rnd+full_chroma_int:out_range=tv:out_color_matrix=bt709,format=yuv420p",
            prepass.output_width, prepass.output_height
        ),
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "veryfast".into(),
        "-crf".into(),
        "6".into(),
        "-color_range".into(),
        "tv".into(),
        "-colorspace".into(),
        "bt709".into(),
        "-color_primaries".into(),
        "bt709".into(),
        "-color_trc".into(),
        "bt709".into(),
        output.to_string_lossy().to_string(),
    ]);
    NvidiaCommands {
        decode,
        python: python_path(dir),
        worker,
        encode,
        output,
        frames: ((duration_sec * prepass.source_fps).round() as usize).max(1),
    }
}

/// Ejecuta la cadena. `on_pid` recibe el PID del worker (para cancelar desde
/// la app); `cancelled` se consulta mientras corre.
#[allow(clippy::too_many_arguments)]
pub fn run_prepass(
    prepass: &AiPrepass,
    info: &MediaInfo,
    start_sec: f64,
    duration_sec: f64,
    work_dir: &Path,
    ffmpeg: &Path,
    cancelled: &AtomicBool,
    on_pid: &mut dyn FnMut(Option<u32>),
    progress: &mut dyn FnMut(f64, String),
) -> Result<PathBuf> {
    let dir = runtime_dir();
    if !installed() {
        return Err(Error::Other("La IA para NVIDIA no está instalada.".to_string()));
    }
    std::fs::create_dir_all(work_dir)?;
    // El script viaja con la app: así se actualiza con ella.
    std::fs::write(script_path(&dir), WORKER_SCRIPT)?;
    let commands = build_commands(prepass, info, start_sec, duration_sec, &dir, work_dir);

    let spawn_error = |what: &str, error: std::io::Error| Error::Other(format!("{what}: {error}"));
    let mut decode = Command::new(ffmpeg)
        .args(&commands.decode)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| spawn_error("FFmpeg", error))?;
    let mut worker = match Command::new(&commands.python)
        .args(&commands.worker)
        .stdin(decode.stdout.take().map(Stdio::from).unwrap_or(Stdio::null()))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            let _ = decode.kill();
            let _ = decode.wait();
            return Err(spawn_error("Python", error));
        }
    };
    let mut encode = match Command::new(ffmpeg)
        .args(&commands.encode)
        .stdin(worker.stdout.take().map(Stdio::from).unwrap_or(Stdio::null()))
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            for child in [&mut decode, &mut worker] {
                let _ = child.kill();
                let _ = child.wait();
            }
            return Err(spawn_error("FFmpeg", error));
        }
    };
    on_pid(Some(worker.id()));

    // stderr del worker en otro hilo: avance y mensajes.
    let (sender, receiver) = std::sync::mpsc::channel::<String>();
    let worker_stderr = worker.stderr.take();
    let reader = std::thread::spawn(move || {
        if let Some(stderr) = worker_stderr {
            for line in BufReader::new(stderr).lines().map_while(|line| line.ok()) {
                if sender.send(line).is_err() {
                    break;
                }
            }
        }
    });

    let mut log: Vec<String> = Vec::new();
    let mut backend = String::new();
    let mut was_cancelled = false;
    let status = loop {
        while let Ok(line) = receiver.try_recv() {
            if let Some(frame) = line.strip_prefix("frame ").and_then(|n| n.trim().parse::<f64>().ok()) {
                let fraction = (frame / commands.frames as f64).clamp(0.0, 1.0);
                progress(
                    fraction,
                    format!(
                        "{} · {:.0}%{}",
                        prepass.describe(),
                        fraction * 100.0,
                        if backend.is_empty() { String::new() } else { format!(" ({backend})") }
                    ),
                );
            } else {
                if let Some(rest) = line.strip_prefix("backend ") {
                    backend = rest
                        .split_whitespace()
                        .next()
                        .unwrap_or("")
                        .replace("ExecutionProvider", "");
                }
                log.push(line);
                if log.len() > 30 {
                    log.remove(0);
                }
            }
        }
        if cancelled.load(Ordering::SeqCst) {
            was_cancelled = true;
            for child in [&mut decode, &mut worker, &mut encode] {
                let _ = child.kill();
            }
        }
        match encode.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(150)),
            Err(error) => return Err(Error::Other(error.to_string())),
        }
    };
    let worker_status = worker.wait();
    let _ = decode.wait();
    let _ = reader.join();
    while let Ok(line) = receiver.try_recv() {
        log.push(line);
    }
    on_pid(None);
    let encode_error = encode
        .stderr
        .take()
        .map(|mut stderr| {
            let mut text = String::new();
            let _ = std::io::Read::read_to_string(&mut stderr, &mut text);
            text
        })
        .unwrap_or_default();

    if was_cancelled {
        let _ = std::fs::remove_file(&commands.output);
        return Err(Error::Other("cancelado".to_string()));
    }
    let worker_ok = worker_status.map(|status| status.success()).unwrap_or(false);
    if !status.success() || !worker_ok || !commands.output.is_file() {
        let _ = std::fs::remove_file(&commands.output);
        let detail = log
            .iter()
            .rev()
            .take(6)
            .rev()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        return Err(Error::Other(format!(
            "La IA para NVIDIA falló.\n{detail}\n{}",
            encode_error.trim()
        )));
    }
    Ok(commands.output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::probe::{AudioInfo, VideoInfo};

    fn info() -> MediaInfo {
        MediaInfo {
            path: "/v/clip.mp4".into(),
            format_name: "mp4".into(),
            duration_sec: 10.0,
            size_bytes: 0,
            bit_rate: 0,
            video: VideoInfo {
                codec: "h264".into(),
                width: 1280,
                height: 720,
                fps: 30.0,
                fps_rational: "30/1".into(),
                bit_rate: 0,
                pix_fmt: "yuv420p".into(),
                color_space: None,
                color_transfer: None,
                color_primaries: None,
                color_range: None,
                profile: None,
                level: None,
                nb_frames: None,
            },
            audio: Some(AudioInfo {
                codec: "aac".into(),
                channels: 2,
                sample_rate: 48000,
                bit_rate: 0,
            }),
            is_hdr: false,
            hdr: None,
            is_vfr: false,
            rotation: 0,
            display_width: 1280,
            display_height: 720,
            source_note: None,
        }
    }

    #[test]
    fn cadena_escala_e_interpola_sin_disco() {
        let prepass = AiPrepass {
            upscale: true,
            fps_multiplier: 2,
            source_fps: 30.0,
            output_width: 1920,
            output_height: 1080,
        };
        let dir = Path::new("/m/nvidia");
        let commands = build_commands(&prepass, &info(), 2.0, 4.0, dir, Path::new("/w"));
        assert_eq!(commands.frames, 120);
        assert!(commands.decode.windows(2).any(|p| p == ["-f", "rawvideo"]));
        assert!(commands.decode.iter().any(|a| a == "fps=30.00000,format=rgb24"));
        assert!(commands.worker.windows(2).any(|p| p == ["--width", "1280"]));
        assert!(commands.worker.windows(2).any(|p| p == ["--multiplier", "2"]));
        assert!(commands.worker.iter().any(|a| a.ends_with("real_esrgan_x4.onnx")));
        // El worker entrega ×4 y FFmpeg reduce al destino.
        assert!(commands.encode.windows(2).any(|p| p == ["-s", "5120x2880"]));
        assert!(commands.encode.windows(2).any(|p| p == ["-framerate", "60.00000"]));
        assert!(commands.encode.iter().any(|a| a.starts_with("scale=1920:1080")));
        assert!(commands.encode.windows(2).any(|p| p == ["-c:a", "flac"]));
        assert_eq!(commands.python, Path::new("/m/nvidia/venv/bin/python"));
    }

    #[test]
    fn instalacion_verifica_modelos_y_tensorrt_es_opcional() {
        let steps = install_steps(Path::new("/m/nvidia"));
        assert_eq!(steps[0].program, "python3");
        assert!(steps[1].args[1].contains("onnxruntime-gpu[cuda,cudnn]==1.32.0"));
        assert!(steps[2].args[1].contains("|| echo"));
        let downloads: Vec<_> = steps.iter().filter(|s| s.program == "curl").collect();
        assert_eq!(downloads.len(), 2);
        assert!(steps.last().unwrap().args.iter().any(|a| a == "rife_v2/rife_v4.25.onnx"));
    }
}

//! Detección local de caras y matrículas con OpenCV en un proceso auxiliar.
//!
//! El runtime (OpenCV headless + NumPy) y el modelo de matrículas se descargan
//! bajo demanda desde Ajustes → Herramientas. El detector de caras (YuNet, MIT)
//! va dentro de la app. FFmpeg entrega los fotogramas por tubería, así que la
//! memoria no depende de la duración.

mod enhance;
mod privacy;

pub use privacy::{Follow, PrivacyZone, find_privacy_zones};
pub(crate) use privacy::{Track, link};
pub use enhance::{EnhanceRequest, enhance_faces};

use crate::error::{Error, Result};
use crate::probe::MediaInfo;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

pub const WORKER_FILENAME: &str = "vision_worker.py";
pub const WORKER_SCRIPT: &str = include_str!("vision_worker.py");

/// Con otro nombre que el instalado: así una versión anterior de VC que comparta
/// la carpeta sigue encontrando el suyo.
const ACTIVE_WORKER_FILENAME: &str = "vision_worker_v2.py";
const FACE_MODEL_FILENAME: &str = "face_detection_yunet_2023mar.onnx";
const FACE_MODEL: &[u8] =
    include_bytes!("../../assets/yunet/face_detection_yunet_2023mar.onnx");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VisionKind {
    Face,
    Plate,
}

/// Caja en coordenadas 0–1 del fotograma mostrado.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VisionBox {
    pub kind: VisionKind,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub score: f64,
}

impl VisionBox {
    pub fn center(&self) -> (f64, f64) {
        (self.x + self.w * 0.5, self.y + self.h * 0.5)
    }

    pub fn area(&self) -> f64 {
        self.w.max(0.0) * self.h.max(0.0)
    }

    pub fn iou(&self, other: &Self) -> f64 {
        let width = (self.x + self.w).min(other.x + other.w) - self.x.max(other.x);
        let height = (self.y + self.h).min(other.y + other.h) - self.y.max(other.y);
        let shared = width.max(0.0) * height.max(0.0);
        let union = self.area() + other.area() - shared;
        if union > 1e-9 { shared / union } else { 0.0 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VisionFrame {
    /// Segundos absolutos del archivo.
    pub time_sec: f64,
    pub boxes: Vec<VisionBox>,
}

/// Tramo que se analiza.
#[derive(Debug, Clone)]
pub struct VisionRequest<'a> {
    pub path: &'a str,
    pub start_sec: f64,
    pub duration_sec: f64,
    pub fps: f64,
    /// Lado mayor del fotograma analizado; nunca se amplía la fuente.
    pub long_side: u32,
    pub plates: bool,
    /// Copia ligera del tramo, sacada en la misma decodificación. Empieza en 0,
    /// que es `start_sec` del original. Sirve para seguir zonas sin volver a
    /// decodificar un 4K una y otra vez.
    pub proxy: Option<&'a Path>,
}

/// Archivos del runtime instalado, con el worker y el modelo de esta versión.
pub struct VisionRuntime {
    pub worker: PathBuf,
    pub face_model: PathBuf,
    pub lib_dir: PathBuf,
}

impl VisionRuntime {
    /// Localiza el runtime y pone al día el worker: así una instalación hecha
    /// con otra versión de VC sigue sirviendo.
    pub fn locate() -> Result<Self> {
        let directory = crate::tools::vision_runtime_dir().ok_or_else(|| {
            Error::Other(
                "Falta Visión local (OpenCV). Instálala en Ajustes → Herramientas.".to_string(),
            )
        })?;
        let runtime = Self {
            worker: directory.join(ACTIVE_WORKER_FILENAME),
            face_model: directory.join(FACE_MODEL_FILENAME),
            lib_dir: directory.join("lib"),
        };
        write_if_changed(&runtime.worker, WORKER_SCRIPT.as_bytes())?;
        write_if_changed(&runtime.face_model, FACE_MODEL)?;
        Ok(runtime)
    }

    pub fn command(&self, width: u32, height: u32) -> Command {
        let mut command = Command::new("python3");
        command
            .arg("-s")
            .arg(&self.worker)
            .args(["--width", &width.to_string(), "--height", &height.to_string()])
            .arg("--faces")
            .arg(&self.face_model)
            .env("PYTHONPATH", &self.lib_dir)
            .env("PYTHONDONTWRITEBYTECODE", "1");
        command
    }
}

fn write_if_changed(path: &Path, contents: &[u8]) -> Result<()> {
    if std::fs::read(path).is_ok_and(|current| current == contents) {
        return Ok(());
    }
    let temporary = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&temporary, contents)?;
    std::fs::rename(&temporary, path)?;
    Ok(())
}

/// Explica en español el fallo del worker.
pub fn worker_error(stderr: &str) -> Error {
    let detail = stderr.trim().lines().last().unwrap_or("").trim();
    if stderr.contains("ImportError") || stderr.contains("ModuleNotFoundError") {
        return Error::Other(format!(
            "Visión local no funciona con el Python actual ({detail}). Desinstálala y vuelve a descargarla en Ajustes → Herramientas."
        ));
    }
    Error::Other(format!("El detector local falló: {detail}"))
}

/// Tamaño de análisis con la proporción del video y lados pares.
pub fn analysis_size(width: u32, height: u32, long_side: u32) -> (u32, u32) {
    let long = width.max(height).max(1) as f64;
    let scale = (long_side as f64 / long).min(1.0);
    let fit = |size: u32| ((size as f64 * scale / 2.0).round() as u32 * 2).max(16);
    (fit(width), fit(height))
}

/// Proceso que se detiene y recoge al soltarse.
struct Guard(Child);

impl Drop for Guard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn frame_args(request: &VisionRequest, width: u32, height: u32) -> Vec<String> {
    let mut args: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin"]
        .map(String::from)
        .to_vec();
    if request.start_sec > 0.0 {
        args.extend(["-ss".into(), format!("{:.6}", request.start_sec)]);
    }
    args.extend(["-i".into(), request.path.to_string()]);
    args.extend(["-t".into(), format!("{:.6}", request.duration_sec)]);
    args.extend(["-map", "0:v:0", "-an", "-sn", "-dn", "-vf"].map(String::from));
    // `round=up`: cada fotograma es el que se ve justo en su instante.
    args.push(format!(
        "fps={}:start_time=0:round=up,scale={width}:{height}:flags=area",
        request.fps
    ));
    args.extend(["-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"].map(String::from));
    if let Some(proxy) = request.proxy {
        args.extend(["-y".into(), "-t".into(), format!("{:.6}", request.duration_sec)]);
        args.extend(["-map", "0:v:0", "-an", "-sn", "-dn", "-vf"].map(String::from));
        args.push(format!("scale={width}:{height}:flags=area,format=yuv420p"));
        args.extend(
            ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-g", "12", "-f", "matroska"]
                .map(String::from),
        );
        args.push(proxy.to_string_lossy().to_string());
    }
    args
}

/// Detecta caras (y matrículas) fotograma a fotograma. `on_progress` recibe 0–1.
pub fn detect(
    request: &VisionRequest,
    info: &MediaInfo,
    cancelled: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(f64),
) -> Result<Vec<VisionFrame>> {
    if !(request.duration_sec > 0.0 && request.fps > 0.0 && request.start_sec.is_finite()) {
        return Err(Error::Other("El tramo a analizar no es válido.".to_string()));
    }
    let runtime = VisionRuntime::locate()?;
    let ffmpeg = crate::util::ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let (width, height) =
        analysis_size(info.display_width, info.display_height, request.long_side);
    let launch = |tool: &str, source: std::io::Error| Error::Process {
        tool: tool.to_string(),
        source,
    };

    let mut decoder = Guard(
        Command::new(&ffmpeg)
            .args(frame_args(request, width, height))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|source| launch("ffmpeg", source))?,
    );
    let frames = decoder
        .0
        .stdout
        .take()
        .ok_or_else(|| Error::Other("FFmpeg no entregó fotogramas.".to_string()))?;
    let mut command = runtime.command(width, height);
    if request.plates
        && let Some(cascade) = crate::tools::vision_plate_cascade()
    {
        command.arg("--plates").arg(cascade);
    }
    let mut worker = Guard(
        command
            .stdin(Stdio::from(frames))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|source| launch("python3", source))?,
    );
    let mut stderr = worker.0.stderr.take();
    let errors = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(stderr) = stderr.as_mut() {
            let _ = stderr.read_to_string(&mut text);
        }
        text
    });
    let output = worker
        .0
        .stdout
        .take()
        .ok_or_else(|| Error::Other("El detector no entregó resultados.".to_string()))?;

    let expected = (request.duration_sec * request.fps).max(1.0);
    let mut found = Vec::new();
    for line in BufReader::new(output).lines() {
        if cancelled() {
            return Err(Error::Cancelled);
        }
        let boxes: Vec<VisionBox> = serde_json::from_str(&line?)
            .map_err(|error| Error::Other(format!("Salida del detector inválida: {error}")))?;
        found.push(VisionFrame {
            time_sec: request.start_sec + found.len() as f64 / request.fps,
            boxes,
        });
        on_progress((found.len() as f64 / expected).min(1.0));
    }
    let status = worker.0.wait()?;
    if cancelled() {
        return Err(Error::Cancelled);
    }
    if !status.success() {
        return Err(worker_error(&errors.join().unwrap_or_default()));
    }
    if request.proxy.is_some() && !decoder.0.wait()?.success() {
        return Err(Error::Other(
            "No se pudo preparar la copia de trabajo del tramo.".to_string(),
        ));
    }
    if found.is_empty() {
        return Err(Error::Other(
            "No se pudieron leer fotogramas de este tramo.".to_string(),
        ));
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_analisis_conserva_la_proporcion() {
        assert_eq!(analysis_size(3840, 2160, 960), (960, 540));
        assert_eq!(analysis_size(2160, 3840, 960), (540, 960));
        assert_eq!(analysis_size(640, 480, 960), (640, 480));
    }

    #[test]
    fn lee_las_cajas_del_worker() {
        let raw = r#"[{"kind":"face","x":0.1,"y":0.2,"w":0.3,"h":0.4,"score":0.9}]"#;
        let boxes: Vec<VisionBox> = serde_json::from_str(raw).unwrap();
        assert_eq!(boxes[0].kind, VisionKind::Face);
        let (cx, cy) = boxes[0].center();
        assert!((cx - 0.25).abs() < 1e-9 && (cy - 0.4).abs() < 1e-9);
        assert!((boxes[0].iou(&boxes[0]) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn el_fallo_de_python_explica_que_hacer() {
        let error = worker_error("Traceback…\nImportError: numpy.core").to_string();
        assert!(error.contains("Desinstálala"));
    }
}

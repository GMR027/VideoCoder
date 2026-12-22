//! Herramientas descargables bajo demanda (modelos y binarios) con versión
//! fijada y verificación SHA-256.
//!
//! Se guardan en `~/.local/share/vc/tools/<herramienta>-<versión>/` (o
//! `$VC_TOOLS_DIR`) para no inflar el instalador. Los binarios se ejecutan
//! desde ahí y los modelos se pasan a FFmpeg o a los motores locales.

use crate::error::{Error, Result};
use crate::quality::ai::models::sha256_file;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

/// Herramienta descargable de forma individual.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tool {
    /// Modelo de voz para el filtro `arnndn` de FFmpeg (RNNoise).
    RnnoiseModel,
    /// Descargador de videos publicados (yt-dlp, binario Linux x86_64).
    YtDlp,
    /// Detección local de caras (OpenCV headless + worker Python).
    VisionRuntime,
    /// Clasificador Haar de matrículas (OpenCV).
    PlateCascade,
}

/// Paquete fijado de una herramienta.
#[derive(Debug, Clone, Copy)]
pub struct ToolPackage {
    pub tool: Tool,
    pub label: &'static str,
    pub description: &'static str,
    pub license: &'static str,
    pub version: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub bytes: u64,
    /// Nombre del archivo dentro de la carpeta de la herramienta.
    pub file_name: &'static str,
    /// Necesita permiso de ejecución tras instalarse.
    pub executable: bool,
}

pub const PACKAGES: &[ToolPackage] = &[
    ToolPackage {
        tool: Tool::RnnoiseModel,
        label: "Modelo de voz RNNoise",
        description: "Limpieza de ruido del micrófono con IA (filtro arnndn).",
        license: "RNNoise (Xiph) · BSD-3-Clause",
        version: "std-0fda24c",
        url: "https://raw.githubusercontent.com/richardpl/arnndn-models/0fda24c46d78f0207d820bb970fbe85c1971b39c/std.rnnn",
        sha256: "6b8943dc4a9b6b24425873992a44f29c0577503276456af46a8854774faeb294",
        bytes: 302_903,
        file_name: "std.rnnn",
        executable: false,
    },
    ToolPackage {
        tool: Tool::YtDlp,
        label: "yt-dlp",
        description: "Descarga el video publicado para comparar su calidad real.",
        license: "Unlicense",
        version: "2026.12.12",
        url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_linux",
        sha256: "57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a",
        bytes: 41_443_808,
        file_name: "yt-dlp",
        executable: true,
    },
    ToolPackage {
        tool: Tool::VisionRuntime,
        label: "Visión local (OpenCV)",
        description: "Detección de caras y matrículas para auto-reframe, privacidad y mejora de rostros.",
        license: "OpenCV (Apache-2.0) · NumPy (BSD-3-Clause)",
        version: "4.11.0.86",
        url: "",
        sha256: "",
        bytes: 62_000_000,
        file_name: crate::vision::WORKER_FILENAME,
        executable: false,
    },
    ToolPackage {
        tool: Tool::PlateCascade,
        label: "Detector de matrículas OpenCV",
        description: "Clasificador Haar para ocultar matrículas automáticamente.",
        license: "OpenCV (Apache-2.0)",
        version: "4.11.0",
        url: "https://raw.githubusercontent.com/opencv/opencv/4.11.0/data/haarcascades/haarcascade_russian_plate_number.xml",
        sha256: "814cb5954682af570e58361f9e5f8b5b513a4112776bb9ecacef9f0e4ca6c2d7",
        bytes: 75_482,
        file_name: "haarcascade_plate.xml",
        executable: false,
    },
];

/// Paquete de una herramienta.
pub fn package(tool: Tool) -> &'static ToolPackage {
    PACKAGES
        .iter()
        .find(|package| package.tool == tool)
        .expect("cada herramienta tiene paquete fijado")
}

fn slug(tool: Tool) -> &'static str {
    match tool {
        Tool::RnnoiseModel => "rnnoise",
        Tool::YtDlp => "yt-dlp",
        Tool::VisionRuntime => "vision",
        Tool::PlateCascade => "plate-cascade",
    }
}

/// `~/.local/share/vc/tools` (o `$VC_TOOLS_DIR`).
pub fn tools_root() -> PathBuf {
    if let Ok(path) = std::env::var("VC_TOOLS_DIR") {
        if !path.trim().is_empty() {
            return PathBuf::from(path);
        }
    }
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
        .unwrap_or_else(|| PathBuf::from("."));
    data.join("vc").join("tools")
}

fn tool_dir_in(root: &Path, tool: Tool) -> PathBuf {
    let package = package(tool);
    root.join(format!("{}-{}", slug(tool), package.version))
}

pub fn tool_dir(tool: Tool) -> PathBuf {
    tool_dir_in(&tools_root(), tool)
}

/// Ruta del archivo instalado dentro de una carpeta raíz (para pruebas).
pub fn installed_path_in(root: &Path, tool: Tool) -> PathBuf {
    tool_dir_in(root, tool).join(package(tool).file_name)
}

fn is_installed_in(root: &Path, tool: Tool) -> bool {
    if tool == Tool::VisionRuntime {
        let dir = tool_dir_in(root, tool);
        return dir.join(crate::vision::WORKER_FILENAME).is_file()
            && dir.join("lib").join("cv2").is_dir();
    }
    installed_path_in(root, tool).is_file()
}

/// Ruta instalada de la herramienta si existe en disco.
pub fn installed_path(tool: Tool) -> Option<PathBuf> {
    if tool == Tool::VisionRuntime {
        return vision_runtime_installed().then(|| {
            tool_dir(tool).join(crate::vision::WORKER_FILENAME)
        });
    }
    let path = installed_path_in(&tools_root(), tool);
    path.is_file().then_some(path)
}

/// Runtime de visión local con OpenCV listo para usar.
pub fn vision_runtime_installed() -> bool {
    let dir = tool_dir(Tool::VisionRuntime);
    dir.join(crate::vision::WORKER_FILENAME).is_file() && dir.join("lib").join("cv2").is_dir()
}

pub fn vision_runtime_dir() -> Option<PathBuf> {
    vision_runtime_installed().then(|| tool_dir(Tool::VisionRuntime))
}

pub fn vision_worker_path() -> Option<PathBuf> {
    vision_runtime_dir().map(|dir| dir.join(crate::vision::WORKER_FILENAME))
}

pub fn vision_lib_dir() -> Option<PathBuf> {
    vision_runtime_dir().map(|dir| dir.join("lib"))
}

pub fn vision_plate_cascade() -> Option<PathBuf> {
    installed_path(Tool::PlateCascade)
}

/// Modelo RNNoise instalado (solo carpeta de VC; no se busca en el PATH).
pub fn rnnoise_model_path() -> Option<PathBuf> {
    installed_path(Tool::RnnoiseModel)
}

/// Binario de yt-dlp: instalado por VC o disponible en el PATH.
pub fn ytdlp_path() -> Option<PathBuf> {
    installed_path(Tool::YtDlp)
        .or_else(|| crate::util::which("yt-dlp"))
        .or_else(|| crate::util::which("yt-dlp_linux"))
}

/// Ruta utilizable de una herramienta (incluye binarios del PATH).
pub fn binary_path(tool: Tool) -> Option<PathBuf> {
    match tool {
        Tool::RnnoiseModel => installed_path(tool),
        Tool::YtDlp => ytdlp_path(),
        Tool::VisionRuntime => vision_worker_path(),
        Tool::PlateCascade => installed_path(tool),
    }
}

/// Estado de una herramienta tal como lo muestra Ajustes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub tool: Tool,
    pub label: String,
    pub description: String,
    pub license: String,
    pub version: String,
    pub installed: bool,
    pub path: Option<String>,
    pub download_mb: f64,
}

pub fn status() -> Vec<ToolStatus> {
    let root = tools_root();
    PACKAGES
        .iter()
        .map(|package| {
            let path = match package.tool {
                Tool::RnnoiseModel => installed_path(package.tool),
                Tool::YtDlp => ytdlp_path(),
                Tool::VisionRuntime => vision_worker_path(),
                Tool::PlateCascade => installed_path(package.tool),
            };
            ToolStatus {
                tool: package.tool,
                label: package.label.to_string(),
                description: package.description.to_string(),
                license: package.license.to_string(),
                version: package.version.to_string(),
                installed: path.is_some() || is_installed_in(&root, package.tool),
                path: path.map(|path| path.to_string_lossy().to_string()),
                download_mb: (package.bytes as f64 / 1_048_576.0 * 10.0).round() / 10.0,
            }
        })
        .collect()
}

/// Paso de instalación ejecutable por la app con avisos de progreso.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallStep {
    pub program: &'static str,
    pub args: Vec<String>,
    pub message: String,
}

/// Argumentos de descarga con `curl` reutilizables por las pruebas.
pub fn build_download_args(url: &str, destination: &Path) -> Vec<String> {
    vec![
        "-fL".into(),
        "--retry".into(),
        "3".into(),
        "--connect-timeout".into(),
        "20".into(),
        "-o".into(),
        destination.to_string_lossy().to_string(),
        url.to_string(),
    ]
}

/// Pasos de descarga de un paquete en `dir`.
pub fn install_steps(package: &ToolPackage, destination: &Path) -> Vec<InstallStep> {
    let mb = package.bytes as f64 / 1_048_576.0;
    vec![InstallStep {
        program: "curl",
        args: build_download_args(package.url, destination),
        message: format!("Descargando {} ({mb:.1} MB)…", package.label),
    }]
}

/// Descarga, verifica el SHA-256 y coloca el archivo final. `run` ejecuta cada
/// paso (la app emite avisos y lanza el proceso).
pub fn install_package(
    tool: Tool,
    run: &mut dyn FnMut(&InstallStep) -> Result<()>,
) -> Result<PathBuf> {
    if tool == Tool::VisionRuntime {
        let dir = tool_dir(tool);
        let existed = dir.exists();
        std::fs::create_dir_all(&dir)?;
        let result = (|| -> Result<PathBuf> {
            let lib = dir.join("lib");
            let step = InstallStep {
                program: "python3",
                args: vec![
                    "-m".into(),
                    "pip".into(),
                    "install".into(),
                    "--disable-pip-version-check".into(),
                    "--no-input".into(),
                    "--target".into(),
                    lib.to_string_lossy().to_string(),
                    "opencv-python-headless==4.11.0.86".into(),
                    "numpy".into(),
                ],
                message: "Instalando visión local (OpenCV, ~55 MB)…".to_string(),
            };
            run(&step)?;
            if !dir.join("lib").join("cv2").is_dir() {
                return Err(Error::Other(
                    "No se pudo instalar OpenCV; revisa python3-pip y la conexión.".to_string(),
                ));
            }
            let worker = dir.join(crate::vision::WORKER_FILENAME);
            std::fs::write(&worker, crate::vision::WORKER_SCRIPT)?;
            Ok(worker)
        })();
        if result.is_err() && !existed {
            let _ = std::fs::remove_dir_all(&dir);
        }
        return result;
    }
    let package = package(tool);
    let root = tools_root();
    let dir = tool_dir_in(&root, tool);
    let existed = dir.exists();
    std::fs::create_dir_all(&dir)?;
    let temporary = dir.join("descarga.part");
    let destination = dir.join(package.file_name);
    let _ = std::fs::remove_file(&temporary);

    let result = (|| -> Result<PathBuf> {
        let steps = install_steps(package, &temporary);
        for step in &steps {
            run(step)?;
        }
        if !temporary.is_file() {
            return Err(Error::Other(format!(
                "La descarga de {} no generó ningún archivo.",
                package.label
            )));
        }
        let hash = sha256_file(&temporary)?;
        if !hash.eq_ignore_ascii_case(package.sha256) {
            return Err(Error::Other(format!(
                "La descarga de {} no coincide con la firma esperada (SHA-256); se descartó.",
                package.label
            )));
        }
        if destination.exists() {
            let _ = std::fs::remove_file(&destination);
        }
        std::fs::rename(&temporary, &destination)?;
        if package.executable {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(
                    &destination,
                    std::fs::Permissions::from_mode(0o755),
                )?;
            }
        }
        Ok(destination.clone())
    })();

    let _ = std::fs::remove_file(&temporary);
    if result.is_err() && !existed {
        let _ = std::fs::remove_dir_all(&dir);
    }
    result
}

/// Consulta el estado de un filtro de FFmpeg (para la pantalla de Ajustes).
pub fn ffmpeg_filter_available(filter: &str) -> bool {
    let Some(ffmpeg) = crate::util::ffmpeg_bin() else {
        return false;
    };
    ffmpeg_has_filter(&ffmpeg, filter)
}

fn ffmpeg_has_filter(ffmpeg: &Path, filter: &str) -> bool {
    let Ok(output) = Command::new(ffmpeg)
        .args(["-hide_banner", "-filters"])
        .output()
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .any(|line| line.split_whitespace().any(|token| token == filter))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cada_herramienta_tiene_paquete_con_firma_y_url_fijada() {
        for tool in [Tool::RnnoiseModel, Tool::YtDlp] {
            let package = package(tool);
            assert_eq!(package.sha256.len(), 64);
            assert!(package.sha256.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(package.url.starts_with("https://"));
            assert!(package.bytes > 0);
            assert!(!package.file_name.is_empty());
        }
    }

    #[test]
    fn pasos_de_descarga_apuntan_al_destino() {
        let package = package(Tool::YtDlp);
        let steps = install_steps(package, Path::new("/tmp/yt-dlp/descarga.part"));
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].program, "curl");
        assert!(steps[0]
            .args
            .contains(&"/tmp/yt-dlp/descarga.part".to_string()));
        assert_eq!(steps[0].args.last().unwrap(), package.url);
    }

    #[test]
    fn ruta_instalada_respeta_version() {
        let root = Path::new("/tmp/vc-tools");
        let path = installed_path_in(root, Tool::RnnoiseModel);
        assert!(path.starts_with(root));
        assert!(path.to_string_lossy().contains("rnnoise-std-"));
        assert!(path.ends_with("std.rnnn"));
        let yt = installed_path_in(root, Tool::YtDlp);
        assert!(yt.to_string_lossy().contains("yt-dlp-2026.12.12"));
        assert!(yt.ends_with("yt-dlp"));
    }

    #[test]
    fn serializa_identificadores_camel_case() {
        assert_eq!(
            serde_json::to_string(&Tool::RnnoiseModel).unwrap(),
            "\"rnnoiseModel\""
        );
        assert_eq!(
            serde_json::from_str::<Tool>("\"ytDlp\"").unwrap(),
            Tool::YtDlp
        );
    }
}

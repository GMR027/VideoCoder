//! Herramientas descargables bajo demanda (modelos y binarios) con versión
//! fijada y verificación SHA-256.
//!
//! Se guardan en `~/.local/share/vc/tools/<herramienta>-<versión>/` (o
//! `$VC_TOOLS_DIR`) para no inflar el instalador. Los binarios se ejecutan
//! desde ahí y los modelos se pasan a FFmpeg o a los motores locales.

use crate::error::{Error, Result};
use crate::quality::ai::models::{
    directory_bytes, download_step, megabytes, verify_download, version_dirs,
};
pub use crate::quality::ai::models::InstallStep;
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
        bytes: 66_500_000,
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
    /// Espacio de lo que instaló VC; 0 si no hay nada que desinstalar.
    pub disk_mb: f64,
    /// Hay una versión anterior instalada y esta es más nueva.
    pub outdated: bool,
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
            let versions = version_dirs(&root, slug(package.tool));
            ToolStatus {
                tool: package.tool,
                label: package.label.to_string(),
                description: package.description.to_string(),
                license: package.license.to_string(),
                version: package.version.to_string(),
                installed: path.is_some() || is_installed_in(&root, package.tool),
                path: path.map(|path| path.to_string_lossy().to_string()),
                download_mb: megabytes(package.bytes),
                disk_mb: megabytes(versions.iter().map(|dir| directory_bytes(dir)).sum()),
                outdated: !versions.is_empty() && !is_installed_in(&root, package.tool),
            }
        })
        .collect()
}

/// Paquete de PyPI (un zip) fijado por URL y firma.
#[derive(Debug, Clone, Copy)]
struct Wheel {
    label: &'static str,
    /// Versión menor de Python 3 que lo necesita; `None` vale para todas.
    python_minor: Option<u32>,
    arch: &'static str,
    url: &'static str,
    sha256: &'static str,
    bytes: u64,
}

/// Versiones menores de Python 3 con paquetes fijados.
const PYTHON_MINORS: std::ops::RangeInclusive<u32> = 10..=14;

const VISION_WHEELS: &[Wheel] = &[
    Wheel {
        label: "OpenCV",
        python_minor: None,
        arch: "aarch64",
        url: "https://files.pythonhosted.org/packages/45/be/1438ce43ebe65317344a87e4b150865c5585f4c0db880a34cdae5ac46881/opencv_python_headless-4.11.0.86-cp37-abi3-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
        sha256: "6efabcaa9df731f29e5ea9051776715b1bdd1845d7c9530065c7951d2a2899eb",
        bytes: 29_487_060,
    },
    Wheel {
        label: "OpenCV",
        python_minor: None,
        arch: "x86_64",
        url: "https://files.pythonhosted.org/packages/dd/5c/c139a7876099916879609372bfa513b7f1257f7f1a908b0bdc1c2328241b/opencv_python_headless-4.11.0.86-cp37-abi3-manylinux_2_17_x86_64.manylinux2014_x86_64.whl",
        sha256: "0e0a27c19dd1f40ddff94976cfe43066fbbe9dfbb2ec1907d66c19caef42a57b",
        bytes: 49_969_856,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(10),
        arch: "aarch64",
        url: "https://files.pythonhosted.org/packages/eb/17/96a3acd228cec142fcb8723bd3cc39c2a474f7dcf0a5d16731980bcafa95/numpy-2.2.6-cp310-cp310-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
        sha256: "efd28d4e9cd7d7a8d39074a4d44c63eda73401580c5c76acda2ce969e0a38e83",
        bytes: 14_297_320,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(10),
        arch: "x86_64",
        url: "https://files.pythonhosted.org/packages/b4/63/3de6a34ad7ad6646ac7d2f55ebc6ad439dbbf9c4370017c50cf403fb19b5/numpy-2.2.6-cp310-cp310-manylinux_2_17_x86_64.manylinux2014_x86_64.whl",
        sha256: "fc7b73d02efb0e18c000e9ad8b83480dfcd5dfd11065997ed4c6747470ae8915",
        bytes: 16_801_050,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(11),
        arch: "aarch64",
        url: "https://files.pythonhosted.org/packages/52/b8/7f0554d49b565d0171eab6e99001846882000883998e7b7d9f0d98b1f934/numpy-2.2.6-cp311-cp311-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
        sha256: "b64d8d4d17135e00c8e346e0a738deb17e754230d7e0810ac5012750bbd85a5a",
        bytes: 14_312_005,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(11),
        arch: "x86_64",
        url: "https://files.pythonhosted.org/packages/b3/dd/2238b898e51bd6d389b7389ffb20d7f4c10066d80351187ec8e303a5a475/numpy-2.2.6-cp311-cp311-manylinux_2_17_x86_64.manylinux2014_x86_64.whl",
        sha256: "ba10f8411898fc418a521833e014a77d3ca01c15b0c6cdcce6a0d2897e6dbbdf",
        bytes: 16_821_570,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(12),
        arch: "aarch64",
        url: "https://files.pythonhosted.org/packages/f8/35/8c80729f1ff76b3921d5c9487c7ac3de9b2a103b1cd05e905b3090513510/numpy-2.2.6-cp312-cp312-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
        sha256: "f2618db89be1b4e05f7a1a847a9c1c0abd63e63a1607d892dd54668dd92faf87",
        bytes: 14_018_462,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(12),
        arch: "x86_64",
        url: "https://files.pythonhosted.org/packages/8c/3d/1e1db36cfd41f895d266b103df00ca5b3cbe965184df824dec5c08c6b803/numpy-2.2.6-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl",
        sha256: "fd83c01228a688733f1ded5201c678f0c53ecc1006ffbc404db9f7a899ac6249",
        bytes: 16_527_618,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(13),
        arch: "aarch64",
        url: "https://files.pythonhosted.org/packages/85/c5/e19c8f99d83fd377ec8c7e0cf627a8049746da54afc24ef0a0cb73d5dfb5/numpy-2.2.6-cp313-cp313-manylinux_2_17_aarch64.manylinux2014_aarch64.whl",
        sha256: "f92729c95468a2f4f15e9bb94c432a9229d0d50de67304399627a943201baa2f",
        bytes: 14_010_719,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(13),
        arch: "x86_64",
        url: "https://files.pythonhosted.org/packages/19/49/4df9123aafa7b539317bf6d342cb6d227e49f7a35b99c287a6109b13dd93/numpy-2.2.6-cp313-cp313-manylinux_2_17_x86_64.manylinux2014_x86_64.whl",
        sha256: "1bc23a79bfabc5d056d106f9befb8d50c31ced2fbc70eedb8155aec74a45798f",
        bytes: 16_526_072,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(14),
        arch: "aarch64",
        url: "https://files.pythonhosted.org/packages/5e/a6/9ca0eecc489640615642a6cbc0ca9e10df70df38c4d43f5a928ff18d8827/numpy-2.3.5-cp314-cp314-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl",
        sha256: "727fd05b57df37dc0bcf1a27767a3d9a78cbbc92822445f32cc3436ba797337b",
        bytes: 14_262_696,
    },
    Wheel {
        label: "NumPy",
        python_minor: Some(14),
        arch: "x86_64",
        url: "https://files.pythonhosted.org/packages/c8/f6/07ec185b90ec9d7217a00eeeed7383b73d7e709dae2a9a021b051542a708/numpy-2.3.5-cp314-cp314-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl",
        sha256: "fffe29a1ef00883599d1dc2c51aa2e5d80afe49523c261a74933df395c15c520",
        bytes: 16_597_350,
    },
];

/// Paquetes de Visión local para un Python 3 y una arquitectura.
fn vision_wheels(python_minor: u32, arch: &str) -> Result<Vec<Wheel>> {
    let wheels: Vec<Wheel> = VISION_WHEELS
        .iter()
        .filter(|wheel| {
            wheel.arch == arch && wheel.python_minor.is_none_or(|minor| minor == python_minor)
        })
        .copied()
        .collect();
    if wheels.len() != 2 {
        return Err(Error::Other(format!(
            "Visión local necesita Python 3.{}–3.{} en x86_64 o ARM de 64 bits; este equipo tiene Python 3.{python_minor} ({arch}).",
            PYTHON_MINORS.start(),
            PYTHON_MINORS.end()
        )));
    }
    Ok(wheels)
}

fn system_python_minor() -> Result<u32> {
    let output = Command::new("python3")
        .args(["-I", "-c", "import sys; print(sys.version_info[1])"])
        .output()
        .map_err(|_| Error::Other("Visión local necesita Python 3 instalado.".to_string()))?;
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .map_err(|_| Error::Other("No se pudo leer la versión de Python 3.".to_string()))
}

/// Descarga una herramienta, comprueba su SHA-256 y la deja lista. Todo se
/// prepara en una carpeta aparte que se mueve al final: si se cancela o falla,
/// no quedan restos ni se pierde una versión anterior. `run` ejecuta cada paso.
pub fn install_package(
    tool: Tool,
    run: &mut dyn FnMut(&InstallStep) -> Result<()>,
) -> Result<PathBuf> {
    let wheels = if tool == Tool::VisionRuntime {
        vision_wheels(system_python_minor()?, std::env::consts::ARCH)?
    } else {
        Vec::new()
    };
    install_in(&tools_root(), tool, package(tool), &wheels, run)
}

fn install_in(
    root: &Path,
    tool: Tool,
    package: &ToolPackage,
    wheels: &[Wheel],
    run: &mut dyn FnMut(&InstallStep) -> Result<()>,
) -> Result<PathBuf> {
    let staging = root.join(format!(".instalando-{}", slug(tool)));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging)?;
    let target = tool_dir_in(root, tool);
    let result = (|| -> Result<PathBuf> {
        if tool == Tool::VisionRuntime {
            for wheel in wheels {
                let file = staging.join("paquete.whl");
                run(&download_step(wheel.label, wheel.url, wheel.bytes, &file))?;
                verify_download(wheel.label, &file, wheel.sha256)?;
                run(&InstallStep {
                    program: "unzip",
                    args: vec![
                        "-q".into(),
                        "-o".into(),
                        file.to_string_lossy().to_string(),
                        "-d".into(),
                        staging.join("lib").to_string_lossy().to_string(),
                    ],
                    message: format!("Extrayendo {}…", wheel.label),
                    download: None,
                })?;
                std::fs::remove_file(&file)?;
            }
            std::fs::write(staging.join(package.file_name), crate::vision::WORKER_SCRIPT)?;
        } else {
            let file = staging.join(package.file_name);
            run(&download_step(package.label, package.url, package.bytes, &file))?;
            verify_download(package.label, &file, package.sha256)?;
            #[cfg(unix)]
            if package.executable {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
            }
        }
        for old in version_dirs(root, slug(tool)) {
            std::fs::remove_dir_all(old)?;
        }
        std::fs::rename(&staging, &target)?;
        Ok(target.join(package.file_name))
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&staging);
    }
    result
}

/// Borra lo que VC instaló (todas las versiones). No toca binarios del PATH.
pub fn uninstall(tool: Tool) -> Result<()> {
    uninstall_in(&tools_root(), tool)
}

fn uninstall_in(root: &Path, tool: Tool) -> Result<()> {
    for dir in version_dirs(root, slug(tool)) {
        std::fs::remove_dir_all(dir)?;
    }
    Ok(())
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
        for tool in [Tool::RnnoiseModel, Tool::YtDlp, Tool::PlateCascade] {
            let package = package(tool);
            assert_eq!(package.sha256.len(), 64);
            assert!(package.sha256.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(package.url.starts_with("https://"));
            assert!(package.bytes > 0);
            assert!(!package.file_name.is_empty());
        }
    }

    #[test]
    fn vision_tiene_paquetes_firmados_para_cada_python() {
        for minor in PYTHON_MINORS {
            for arch in ["x86_64", "aarch64"] {
                let wheels = vision_wheels(minor, arch).unwrap();
                assert!(wheels.iter().all(|wheel| wheel.sha256.len() == 64
                    && wheel.url.starts_with("https://files.pythonhosted.org/")
                    && wheel.url.contains(arch)));
                let numpy = wheels.iter().find(|wheel| wheel.label == "NumPy").unwrap();
                assert!(numpy.url.contains(&format!("-cp3{minor}-cp3{minor}-")));
            }
        }
        assert!(vision_wheels(9, "x86_64").is_err());
        assert!(vision_wheels(12, "riscv64").is_err());
    }

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("vc-tools-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn instala_actualiza_y_desinstala() {
        let root = temp_root("instalar");
        let tool = Tool::PlateCascade;
        std::fs::create_dir_all(root.join("plate-cascade-1.0")).unwrap();
        std::fs::create_dir_all(root.join("otra-1.0")).unwrap();
        let content = b"<cascade/>";
        let mut fake = *package(tool);
        fake.sha256 = "0e8b3bd1f1d34e1f3a2a4d1c7d8b1f0e0000000000000000000000000000000";
        let mut run = |step: &InstallStep| -> Result<()> {
            std::fs::write(&step.download.as_ref().unwrap().0, content)?;
            Ok(())
        };
        // Firma incorrecta: no instala, no deja restos y conserva la anterior.
        assert!(install_in(&root, tool, &fake, &[], &mut run).is_err());
        assert!(root.join("plate-cascade-1.0").is_dir());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 2);

        let sample = root.join("otra-1.0/muestra");
        std::fs::write(&sample, content).unwrap();
        let hash = crate::quality::ai::models::sha256_file(&sample).unwrap();
        fake.sha256 = Box::leak(hash.into_boxed_str());
        let path = install_in(&root, tool, &fake, &[], &mut run).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), content);
        assert!(is_installed_in(&root, tool));
        assert!(!root.join("plate-cascade-1.0").exists());

        uninstall_in(&root, tool).unwrap();
        assert!(!is_installed_in(&root, tool));
        assert!(root.join("otra-1.0").is_dir());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn cancelar_no_deja_restos() {
        let root = temp_root("cancelar");
        let mut run = |step: &InstallStep| -> Result<()> {
            std::fs::write(&step.download.as_ref().unwrap().0, b"a medias")?;
            Err(Error::Other("cancelado".to_string()))
        };
        let tool = Tool::YtDlp;
        assert!(install_in(&root, tool, package(tool), &[], &mut run).is_err());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&root);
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

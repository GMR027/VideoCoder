//! Catálogo de herramientas de IA local, descarga bajo demanda y detección de
//! GPU.
//!
//! Real-ESRGAN (superresolución) y RIFE (interpolación de fotogramas) en su
//! versión ncnn-Vulkan: corren en GPUs AMD, NVIDIA e Intel sin CUDA ni Python.
//! Se descargan la primera vez a `~/.local/share/vc/models`, se verifican con
//! SHA-256 y del zip solo se conserva el binario y los modelos que se usan.

use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AiTool {
    /// Real-ESRGAN: escala ×2/×4 reconstruyendo detalle.
    Upscale,
    /// RIFE v4.6: genera fotogramas intermedios (30 → 60/120 fps).
    Interpolate,
    /// Aceleración NVIDIA (TensorRT/CUDA) para las dos anteriores.
    Nvidia,
}

/// Paquete descargable de una herramienta.
#[derive(Debug, Clone, Copy)]
pub struct AiPackage {
    pub tool: AiTool,
    pub label: &'static str,
    pub version: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub download_bytes: u64,
    /// Ruta del binario dentro del zip.
    pub binary_in_zip: &'static str,
    /// Archivos de modelo dentro del zip (comodines de `unzip`).
    pub models_in_zip: &'static [&'static str],
    /// Nombre del ejecutable en el PATH, si el usuario lo instaló a mano.
    pub binary_name: &'static str,
}

pub const PACKAGES: &[AiPackage] = &[
    AiPackage {
        tool: AiTool::Upscale,
        label: "Real-ESRGAN (superresolución)",
        version: "0.2.5.0",
        url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-ubuntu.zip",
        sha256: "e5aa6eb131234b87c0c51f82b89390f5e3e642b7b70f2b9bbe95b6a285a40c96",
        download_bytes: 46_931_474,
        binary_in_zip: "realesrgan-ncnn-vulkan",
        models_in_zip: &["models/realesrgan-x4plus.*", "models/realesr-animevideov3-x2.*"],
        binary_name: "realesrgan-ncnn-vulkan",
    },
    AiPackage {
        tool: AiTool::Interpolate,
        label: "RIFE v4.6 (interpolación de fotogramas)",
        version: "20221029",
        url: "https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/rife-ncnn-vulkan-20221029-ubuntu.zip",
        sha256: "1e2c7ee7fa7daa326542d50622f0afedc80cf6f1858bda411d16385ffa5cdf68",
        download_bytes: 431_302_796,
        binary_in_zip: "rife-ncnn-vulkan-20221029-ubuntu/rife-ncnn-vulkan",
        models_in_zip: &["rife-ncnn-vulkan-20221029-ubuntu/rife-v4.6/*"],
        binary_name: "rife-ncnn-vulkan",
    },
];

/// Paquete ncnn de una herramienta. `Nvidia` no tiene (ver [`super::nvidia`]).
pub fn package(tool: AiTool) -> &'static AiPackage {
    PACKAGES
        .iter()
        .find(|package| package.tool == tool)
        .expect("cada herramienta tiene paquete")
}

/// `~/.local/share/vc/models` (o `$XDG_DATA_HOME/vc/models`).
pub fn models_root() -> PathBuf {
    if let Ok(path) = std::env::var("VC_MODELS_DIR") {
        return PathBuf::from(path);
    }
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
        .unwrap_or_else(|| PathBuf::from("."));
    data.join("vc").join("models")
}

pub fn tool_dir(tool: AiTool) -> PathBuf {
    if tool == AiTool::Nvidia {
        return super::nvidia::runtime_dir();
    }
    models_root().join(format!("{}-{}", slug(tool), package(tool).version))
}

fn slug(tool: AiTool) -> &'static str {
    match tool {
        AiTool::Upscale => "realesrgan",
        AiTool::Interpolate => "rife",
        AiTool::Nvidia => "nvidia",
    }
}

/// Binario instalado por la app o, si no, el del PATH.
pub fn binary_path(tool: AiTool) -> Option<PathBuf> {
    if tool == AiTool::Nvidia {
        return super::nvidia::installed()
            .then(|| super::nvidia::python_path(&super::nvidia::runtime_dir()));
    }
    let package = package(tool);
    let installed = tool_dir(tool).join(package.binary_name);
    if installed.is_file() {
        return Some(installed);
    }
    crate::util::which(package.binary_name)
}

/// Carpeta de modelos de la herramienta instalada.
pub fn model_dir(tool: AiTool) -> PathBuf {
    match tool {
        AiTool::Upscale => tool_dir(tool).join("models"),
        AiTool::Interpolate => tool_dir(tool).join("rife-v4.6"),
        AiTool::Nvidia => tool_dir(tool),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GpuVendor {
    Nvidia,
    Amd,
    Intel,
    Unknown,
}

/// Fabricante de la GPU principal, leído de `/sys/class/drm` (sin procesos).
pub fn detect_gpu_vendor() -> GpuVendor {
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else {
        return GpuVendor::Unknown;
    };
    let mut found = GpuVendor::Unknown;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("card") || name.contains('-') {
            continue;
        }
        let vendor = std::fs::read_to_string(entry.path().join("device/vendor")).unwrap_or_default();
        match vendor.trim() {
            // Una NVIDIA dedicada manda sobre una integrada.
            "0x10de" => return GpuVendor::Nvidia,
            "0x1002" => found = GpuVendor::Amd,
            "0x8086" if found == GpuVendor::Unknown => found = GpuVendor::Intel,
            _ => {}
        }
    }
    found
}

/// Ajustes de ncnn por GPU: tamaño de tesela y hilos carga:proceso:guardado.
/// En NVIDIA, teselas grandes y más hilos de proceso aprovechan su VRAM y
/// el planificador de Vulkan; en integradas, teselas pequeñas para no agotar
/// memoria.
pub fn ncnn_tuning(vendor: GpuVendor) -> (u32, &'static str) {
    match vendor {
        GpuVendor::Nvidia => (400, "2:4:4"),
        GpuVendor::Amd => (256, "2:2:4"),
        GpuVendor::Intel => (128, "1:1:2"),
        GpuVendor::Unknown => (0, "1:2:2"),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolStatus {
    pub tool: AiTool,
    pub label: String,
    pub installed: bool,
    pub path: Option<String>,
    pub download_mb: f64,
    /// Espacio de lo que instaló VC; 0 si no hay nada que desinstalar.
    pub disk_mb: f64,
}

fn disk_mb(tool: AiTool) -> f64 {
    megabytes(installed_dirs(tool).iter().map(|dir| directory_bytes(dir)).sum())
}

pub fn ai_status() -> Vec<AiToolStatus> {
    let mut status: Vec<AiToolStatus> = PACKAGES
        .iter()
        .map(|package| {
            let path = binary_path(package.tool);
            AiToolStatus {
                tool: package.tool,
                label: package.label.to_string(),
                installed: path.is_some(),
                path: path.map(|path| path.to_string_lossy().to_string()),
                download_mb: megabytes(package.download_bytes),
                disk_mb: disk_mb(package.tool),
            }
        })
        .collect();
    // Con GPU NVIDIA se ofrece además el backend TensorRT/CUDA.
    if super::nvidia::nvidia_gpu() {
        let path = binary_path(AiTool::Nvidia);
        status.push(AiToolStatus {
            tool: AiTool::Nvidia,
            label: "Aceleración NVIDIA (TensorRT/CUDA)".to_string(),
            installed: path.is_some(),
            path: path.map(|path| path.to_string_lossy().to_string()),
            download_mb: super::nvidia::DOWNLOAD_MB,
            disk_mb: disk_mb(AiTool::Nvidia),
        });
    }
    status
}

/// Paso de la instalación, para ejecutarlo con cancelación desde la app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallStep {
    pub program: &'static str,
    pub args: Vec<String>,
    pub message: String,
    /// Archivo que se descarga y su tamaño, para mostrar el avance.
    pub download: Option<(PathBuf, u64)>,
}

/// Descarga `url` en `destination` con `curl`.
pub fn download_step(label: &str, url: &str, bytes: u64, destination: &Path) -> InstallStep {
    let args = [
        "-fL",
        "--retry",
        "3",
        "--connect-timeout",
        "20",
        "-o",
        &destination.to_string_lossy(),
        url,
    ];
    InstallStep {
        program: "curl",
        args: args.map(String::from).to_vec(),
        message: format!("Descargando {label} ({:.1} MB)…", bytes as f64 / 1_048_576.0),
        download: Some((destination.to_path_buf(), bytes)),
    }
}

/// Comprueba la firma de una descarga; si no coincide, la borra.
pub fn verify_download(label: &str, path: &Path, sha256: &str) -> Result<()> {
    if path.is_file() && sha256_file(path)?.eq_ignore_ascii_case(sha256) {
        return Ok(());
    }
    let _ = std::fs::remove_file(path);
    Err(Error::Other(format!(
        "La descarga de {label} no coincide con la firma esperada (SHA-256); se descartó."
    )))
}

/// Espacio que ocupa una carpeta, sin seguir enlaces.
pub fn directory_bytes(directory: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.metadata() {
            Ok(metadata) if metadata.is_dir() => directory_bytes(&entry.path()),
            Ok(metadata) if metadata.is_file() => metadata.len(),
            _ => 0,
        })
        .sum()
}

/// Carpetas `<nombre>-…` de `root`: todas las versiones de una herramienta.
pub fn version_dirs(root: &Path, name: &str) -> Vec<PathBuf> {
    let prefix = format!("{name}-");
    std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(&prefix))
        .map(|entry| entry.path())
        .collect()
}

pub fn megabytes(bytes: u64) -> f64 {
    (bytes as f64 / 1_048_576.0 * 10.0).round() / 10.0
}

/// Carpetas que VC instaló para una herramienta (incluidas versiones viejas).
fn installed_dirs(tool: AiTool) -> Vec<PathBuf> {
    if tool == AiTool::Nvidia {
        let dir = super::nvidia::runtime_dir();
        return if dir.is_dir() { vec![dir] } else { Vec::new() };
    }
    version_dirs(&models_root(), slug(tool))
}

/// Borra lo que VC instaló. No toca un binario propio que esté en el PATH.
pub fn uninstall(tool: AiTool) -> Result<()> {
    for dir in installed_dirs(tool) {
        std::fs::remove_dir_all(dir)?;
    }
    Ok(())
}

/// Pasos para descargar, verificar y extraer un paquete en `dir`.
pub fn install_steps(package: &AiPackage, dir: &Path) -> Vec<InstallStep> {
    let zip_path = dir.join("descarga.zip");
    let zip = zip_path.to_string_lossy().to_string();
    let target = dir.to_string_lossy().to_string();
    let mut steps = vec![download_step(
        package.label,
        package.url,
        package.download_bytes,
        &zip_path,
    )];
    // `-j` aplana las carpetas: binario en `dir`, modelos en su subcarpeta.
    steps.push(InstallStep {
        program: "unzip",
        args: vec![
            "-o".into(),
            "-j".into(),
            zip.clone(),
            package.binary_in_zip.into(),
            "-d".into(),
            target.clone(),
        ],
        message: "Extrayendo…".to_string(),
        download: None,
    });
    let models_dir = match package.tool {
        AiTool::Upscale => dir.join("models"),
        AiTool::Interpolate | AiTool::Nvidia => dir.join("rife-v4.6"),
    };
    let mut args = vec!["-o".into(), "-j".into(), zip];
    args.extend(package.models_in_zip.iter().map(|pattern| pattern.to_string()));
    args.extend(["-d".into(), models_dir.to_string_lossy().to_string()]);
    steps.push(InstallStep {
        program: "unzip",
        args,
        message: "Extrayendo modelos…".to_string(),
        download: None,
    });
    steps
}

/// SHA-256 de un archivo con `sha256sum`.
pub fn sha256_file(path: &Path) -> Result<String> {
    let output = std::process::Command::new("sha256sum")
        .arg(path)
        .output()
        .map_err(|source| Error::Process {
            tool: "sha256sum".to_string(),
            source,
        })?;
    let text = String::from_utf8_lossy(&output.stdout);
    text.split_whitespace()
        .next()
        .map(str::to_string)
        .ok_or_else(|| Error::Other("sha256sum no devolvió un hash.".to_string()))
}

/// Instala un paquete. `run` ejecuta cada paso (la app lo hace cancelable).
pub fn install_package(
    tool: AiTool,
    run: &mut dyn FnMut(&InstallStep) -> Result<()>,
) -> Result<PathBuf> {
    if tool == AiTool::Nvidia {
        return super::nvidia::install(run);
    }
    let package = package(tool);
    let dir = tool_dir(tool);
    std::fs::create_dir_all(&dir)?;
    let steps = install_steps(package, &dir);
    let zip = dir.join("descarga.zip");
    let result = (|| -> Result<PathBuf> {
        run(&steps[0])?;
        verify_download(package.label, &zip, package.sha256)?;
        for step in &steps[1..] {
            run(step)?;
        }
        let binary = dir.join(package.binary_name);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755))?;
        }
        Ok(binary)
    })();
    let _ = std::fs::remove_file(&zip);
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cada_herramienta_tiene_paquete_firmado() {
        for tool in [AiTool::Upscale, AiTool::Interpolate] {
            let package = package(tool);
            assert_eq!(package.sha256.len(), 64);
            assert!(package.url.starts_with("https://github.com/"));
        }
    }

    #[test]
    fn pasos_de_instalacion() {
        let steps = install_steps(package(AiTool::Interpolate), Path::new("/m/rife"));
        assert_eq!(steps[0].program, "curl");
        assert!(steps[0].args.contains(&"/m/rife/descarga.zip".to_string()));
        assert!(steps[2].args.contains(&"/m/rife/rife-v4.6".to_string()));
        assert!(steps[2]
            .args
            .contains(&"rife-ncnn-vulkan-20221029-ubuntu/rife-v4.6/*".to_string()));
    }

    #[test]
    fn ajustes_por_gpu() {
        assert!(ncnn_tuning(GpuVendor::Nvidia).0 > ncnn_tuning(GpuVendor::Intel).0);
    }
}

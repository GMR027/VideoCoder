use std::path::{Path, PathBuf};
use std::process::Command;

/// Devuelve el FFmpeg que debe usar la app.
///
/// En Linux preferimos `/usr/bin/ffmpeg` porque los builds estáticos modernos
/// pueden exigir una libva más nueva que la del sistema y romper VA-API.
/// `VC_FFMPEG` permite forzar otro binario (por ejemplo, para el laboratorio).
pub fn ffmpeg_bin() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("VC_FFMPEG") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }

    #[cfg(target_os = "linux")]
    {
        let system = PathBuf::from("/usr/bin/ffmpeg");
        if system.is_file() {
            return Some(system);
        }
    }

    which("ffmpeg")
}

/// Devuelve el ffprobe que acompaña al FFmpeg elegido.
pub fn ffprobe_bin() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("VC_FFPROBE") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }

    if let Some(ffmpeg) = ffmpeg_bin()
        && let Some(parent) = ffmpeg.parent()
    {
        let sibling = parent.join("ffprobe");
        if sibling.is_file() {
            return Some(sibling);
        }
    }

    which("ffprobe")
}

/// Devuelve los binarios FFmpeg candidatos en orden de preferencia.
///
/// Incluye `VC_FFMPEG`, el FFmpeg local del usuario, el del PATH y los del
/// sistema. Sirve para encontrar un build que tenga VA-API, NVENC, AMF, etc.
pub fn ffmpeg_candidates() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(path) = std::env::var("VC_FFMPEG_VMAF") {
        candidates.push(PathBuf::from(path));
    }
    if let Ok(path) = std::env::var("VC_FFMPEG") {
        candidates.push(PathBuf::from(path));
    }
    if let Some(home) = std::env::var_os("HOME") {
        for relative in [".local/bin/ffmpeg", "bin/ffmpeg"] {
            let path = PathBuf::from(&home).join(relative);
            if path.is_file() && !candidates.contains(&path) {
                candidates.push(path);
            }
        }
    }
    if let Some(path) = which("ffmpeg") {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    }
    #[cfg(target_os = "linux")]
    {
        for path in [
            PathBuf::from("/usr/local/bin/ffmpeg"),
            PathBuf::from("/usr/bin/ffmpeg"),
        ] {
            if path.is_file() && !candidates.contains(&path) {
                candidates.push(path);
            }
        }
    }
    candidates
        .into_iter()
        .filter(|path| path.is_file())
        .collect()
}

/// Busca un FFmpeg que incluya un filtro concreto (por ejemplo `libvmaf`).
///
/// El FFmpeg del sistema puede no traer libvmaf aunque otro binario del PATH sí.
pub fn ffmpeg_with_filter(filter: &str) -> Option<PathBuf> {
    ffmpeg_candidates()
        .into_iter()
        .find(|path| ffmpeg_has_filter(path, filter))
}

fn ffmpeg_has_filter(path: &Path, filter: &str) -> bool {
    Command::new(path)
        .args(["-hide_banner", "-filters"])
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).contains(filter))
        .unwrap_or(false)
}

/// Busca un FFmpeg que incluya un encoder concreto (por ejemplo `h264_vaapi`).
pub fn ffmpeg_with_encoder(encoder: &str) -> Option<PathBuf> {
    ffmpeg_candidates()
        .into_iter()
        .find(|path| ffmpeg_has_encoder(path, encoder))
}

fn ffmpeg_has_encoder(path: &Path, encoder: &str) -> bool {
    Command::new(path)
        .args(["-hide_banner", "-encoders"])
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).contains(encoder))
        .unwrap_or(false)
}

/// FFmpeg para un encoder por software (x264, x265, SVT-AV1, FFV1).
///
/// Los builds locales del usuario (`~/.local/bin`) suelen traer bibliotecas
/// mucho más nuevas que el FFmpeg del sistema: SVT-AV1 4.x codifica 2.2× más
/// rápido que la 1.7 de Ubuntu 24.04. Solo se usa sin VA-API, así que la libva
/// del build estático no importa. Para encoders por hardware devuelve `None`.
pub fn software_ffmpeg(encoder: &str) -> Option<PathBuf> {
    use std::collections::HashMap;
    use std::sync::Mutex;
    const SOFTWARE: [&str; 6] = ["libx264", "libx265", "libsvtav1", "libaom-av1", "libvpx-vp9", "ffv1"];
    if !SOFTWARE.contains(&encoder) || std::env::var_os("VC_FFMPEG").is_some() {
        return None;
    }
    static CACHE: Mutex<Option<HashMap<String, Option<PathBuf>>>> = Mutex::new(None);
    let mut cache = CACHE.lock().unwrap();
    cache
        .get_or_insert_with(HashMap::new)
        .entry(encoder.to_string())
        .or_insert_with(|| ffmpeg_with_encoder(encoder))
        .clone()
}

/// Busca un FFmpeg que incluya un decoder concreto (por ejemplo `webp_anim`).
pub fn ffmpeg_with_decoder(decoder: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(path) = std::env::var("VC_FFMPEG") {
        candidates.push(PathBuf::from(path));
    }
    if let Some(path) = which("ffmpeg") {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        for relative in [".local/bin/ffmpeg", "bin/ffmpeg"] {
            let path = PathBuf::from(&home).join(relative);
            if path.is_file() && !candidates.contains(&path) {
                candidates.push(path);
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        for path in [
            PathBuf::from("/usr/local/bin/ffmpeg"),
            PathBuf::from("/usr/bin/ffmpeg"),
        ] {
            if path.is_file() && !candidates.contains(&path) {
                candidates.push(path);
            }
        }
    }
    candidates
        .into_iter()
        .filter(|path| path.is_file())
        .find(|path| {
            Command::new(path)
                .args(["-hide_banner", "-decoders"])
                .output()
                .map(|output| String::from_utf8_lossy(&output.stdout).contains(decoder))
                .unwrap_or(false)
        })
}

/// Busca un binario en PATH. Si recibe una ruta con `/`, la comprueba tal cual.
pub fn which(bin: &str) -> Option<PathBuf> {
    if bin.contains('/') {
        let path = PathBuf::from(bin);
        return path.is_file().then_some(path);
    }

    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Convierte "30000/1001" o "29.97" a f64.
pub fn parse_rate(value: &str) -> Option<f64> {
    let value = value.trim();
    if value.is_empty() || value == "0/0" {
        return None;
    }
    if let Some((num, den)) = value.split_once('/') {
        let num: f64 = num.parse().ok()?;
        let den: f64 = den.parse().ok()?;
        if den == 0.0 { None } else { Some(num / den) }
    } else {
        value.parse().ok()
    }
}

/// Redondea hacia abajo al número par más cercano (mínimo 2).
/// Escapa una ruta para usarla como argumento de un filtro de FFmpeg.
pub fn filter_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let escaped = raw.replace('\\', "\\\\").replace('\'', "'\\''");
    format!("'{escaped}'")
}

pub fn even(n: u32) -> u32 {
    if n <= 2 {
        2
    } else if n.is_multiple_of(2) {
        n
    } else {
        n - 1
    }
}

pub fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let b = bytes as f64;

    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{bytes} B")
    }
}

pub fn format_duration(seconds: f64) -> String {
    let total = seconds.max(0.0).round() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

pub fn tool_version(bin: &str) -> String {
    let Ok(output) = Command::new(bin).arg("-version").output() else {
        return "desconocida".to_string();
    };
    if !output.status.success() {
        return "desconocida".to_string();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .unwrap_or("desconocida")
        .to_string()
}

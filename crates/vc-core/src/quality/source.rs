//! Detección de proxies de cámara y resolución del máster original.
//!
//! Las cámaras de acción graban, junto al video real, una copia de baja
//! resolución para vista previa: Insta360 (`LRV_*.lrv`/`.mp4` junto a
//! `VID_*.mp4`), GoPro (`GL*.LRV` junto a `GX*.MP4`) y DJI (`*.LRF` junto a
//! `*.MP4`). Convertir desde el proxy pierde todo el detalle: 1280×720 a
//! 4 Mbps frente a 4K a 50+ Mbps. Este módulo encuentra el original.

use crate::probe::{MediaInfo, probe_media};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Diferencia de duración tolerada entre proxy y original.
const DURATION_TOLERANCE_SEC: f64 = 0.6;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceResolution {
    /// Archivo que debe usarse como fuente.
    pub master: PathBuf,
    /// Proxy que se abrió, si se cambió por el original.
    pub proxy: Option<PathBuf>,
    /// El archivo parece un proxy pero no se encontró el original.
    pub proxy_without_master: bool,
}

impl SourceResolution {
    fn unchanged(path: &Path) -> Self {
        Self {
            master: path.to_path_buf(),
            proxy: None,
            proxy_without_master: false,
        }
    }

    pub fn swapped(&self) -> bool {
        self.proxy.is_some()
    }
}

fn extension_lower(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

/// `true` si el nombre indica un proxy de cámara (sin mirar el contenido).
pub fn looks_like_proxy(path: &Path) -> bool {
    let ext = extension_lower(path);
    if ext == "lrv" || ext == "lrf" {
        return true;
    }
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    // Insta360 exporta a veces el LRV con extensión de video normal.
    name.starts_with("LRV_") && matches!(ext.as_str(), "mp4" | "mov" | "insv")
        && is_plain_camera_stem(name)
}

/// Un nombre de cámara no lleva sufijos de la app (`…-instagram-reels.mp4`).
fn is_plain_camera_stem(name: &str) -> bool {
    let stem = name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name);
    stem.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn with_extensions(dir: &Path, stem: &str, extensions: &[&str]) -> Vec<PathBuf> {
    extensions
        .iter()
        .map(|ext| dir.join(format!("{stem}.{ext}")))
        .collect()
}

/// Posibles originales para un proxy, en orden de preferencia. Función pura:
/// no comprueba que existan.
pub fn master_candidates(path: &Path) -> Vec<PathBuf> {
    if !looks_like_proxy(path) {
        return Vec::new();
    }
    let dir = path.parent().unwrap_or_else(|| Path::new(""));
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return Vec::new();
    };
    let stem = name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name);
    let video_exts = ["mp4", "MP4", "mov", "MOV"];
    let mut candidates = Vec::new();

    // Insta360: LRV_20261219_171735_001 → VID_20261219_171735_001.
    if let Some(rest) = stem.strip_prefix("LRV_") {
        candidates.extend(with_extensions(dir, &format!("VID_{rest}"), &video_exts));
        // Algunos modelos numeran el proxy `_11_` y el video `_00_`/`_10_`.
        for (from, to) in [("_11_", "_00_"), ("_11_", "_10_")] {
            if rest.contains(from) {
                let swapped = rest.replacen(from, to, 1);
                candidates.extend(with_extensions(dir, &format!("VID_{swapped}"), &video_exts));
            }
        }
    }

    // GoPro: GL010123 → GX010123 (HEVC) o GH010123 (H.264).
    if let Some(rest) = stem.strip_prefix("GL").filter(|_| extension_lower(path) == "lrv") {
        for prefix in ["GX", "GH"] {
            candidates.extend(with_extensions(dir, &format!("{prefix}{rest}"), &video_exts));
        }
    }

    // DJI y genérico: mismo nombre con extensión de video.
    if matches!(extension_lower(path).as_str(), "lrf" | "lrv") {
        candidates.extend(with_extensions(dir, stem, &video_exts));
    }

    let mut unique = Vec::new();
    for candidate in candidates {
        if candidate != path && !unique.contains(&candidate) {
            unique.push(candidate);
        }
    }
    unique
}

/// `true` si `master` es el original de `proxy`: misma duración y más píxeles.
pub fn is_master_of(proxy: &MediaInfo, master: &MediaInfo) -> bool {
    let proxy_pixels = proxy.display_width as u64 * proxy.display_height as u64;
    let master_pixels = master.display_width as u64 * master.display_height as u64;
    master_pixels > proxy_pixels
        && (master.duration_sec - proxy.duration_sec).abs() <= DURATION_TOLERANCE_SEC
}

/// Devuelve el archivo que debe convertirse. Si `path` es un proxy de cámara
/// y su original está en la misma carpeta, devuelve el original.
pub fn resolve_master(path: impl AsRef<Path>) -> SourceResolution {
    let path = path.as_ref();
    let candidates = master_candidates(path);
    if candidates.is_empty() {
        return SourceResolution::unchanged(path);
    }
    let existing: Vec<PathBuf> = candidates.into_iter().filter(|c| c.is_file()).collect();
    if existing.is_empty() {
        return SourceResolution {
            proxy_without_master: true,
            ..SourceResolution::unchanged(path)
        };
    }

    let proxy_info = probe_media(path).ok();
    for candidate in existing {
        let Ok(master_info) = probe_media(&candidate) else {
            continue;
        };
        let accepted = match &proxy_info {
            Some(proxy_info) => is_master_of(proxy_info, &master_info),
            // Si el proxy no se puede leer, basta con que el original sí.
            None => true,
        };
        if accepted {
            return SourceResolution {
                master: candidate,
                proxy: Some(path.to_path_buf()),
                proxy_without_master: false,
            };
        }
    }

    SourceResolution {
        proxy_without_master: true,
        ..SourceResolution::unchanged(path)
    }
}

/// Mensaje para la interfaz sobre el cambio de fuente.
pub fn resolution_note(resolution: &SourceResolution, master: Option<&MediaInfo>) -> Option<String> {
    if resolution.swapped() {
        let proxy_name = resolution
            .proxy
            .as_ref()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let master_name = resolution
            .master
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let size = master
            .map(|info| format!(" ({}×{})", info.display_width, info.display_height))
            .unwrap_or_default();
        return Some(format!(
            "{proxy_name} es la copia de baja resolución de la cámara; se usará el original {master_name}{size}."
        ));
    }
    if resolution.proxy_without_master {
        return Some(
            "Este archivo es una copia de baja resolución de la cámara (proxy) y no se encontró el original en la misma carpeta. Copia también el archivo VID_/GX/MP4 original para no perder calidad."
                .to_string(),
        );
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detecta_proxies_por_nombre() {
        assert!(looks_like_proxy(Path::new("/a/LRV_20261219_171758_002.lrv")));
        assert!(looks_like_proxy(Path::new("/a/LRV_20261219_171758_002.mp4")));
        assert!(looks_like_proxy(Path::new("/a/GL010123.LRV")));
        assert!(looks_like_proxy(Path::new("/a/DJI_0001.LRF")));
        assert!(!looks_like_proxy(Path::new("/a/VID_20261219_171758_002.mp4")));
        // Salidas de la propia app hechas desde un proxy no son proxies.
        assert!(!looks_like_proxy(Path::new(
            "/a/LRV_20261219_171735_001-instagram-reels.mp4"
        )));
    }

    #[test]
    fn candidatos_insta360() {
        let candidates = master_candidates(Path::new("/v/LRV_20261219_171758_002.lrv"));
        assert_eq!(candidates[0], PathBuf::from("/v/VID_20261219_171758_002.mp4"));
        let numbered = master_candidates(Path::new("/v/LRV_20240101_101010_11_003.lrv"));
        assert!(numbered.contains(&PathBuf::from("/v/VID_20240101_101010_00_003.mp4")));
    }

    #[test]
    fn candidatos_gopro_y_dji() {
        let gopro = master_candidates(Path::new("/v/GL010123.LRV"));
        assert_eq!(gopro[0], PathBuf::from("/v/GX010123.mp4"));
        assert!(gopro.contains(&PathBuf::from("/v/GH010123.MP4")));
        let dji = master_candidates(Path::new("/v/DJI_0001.LRF"));
        assert!(dji.contains(&PathBuf::from("/v/DJI_0001.MP4")));
    }

    #[test]
    fn archivo_normal_no_cambia() {
        let resolution = resolve_master("/v/no-existe.mp4");
        assert_eq!(resolution.master, PathBuf::from("/v/no-existe.mp4"));
        assert!(!resolution.swapped());
        assert!(!resolution.proxy_without_master);
    }

    #[test]
    fn proxy_sin_original_se_avisa() {
        let resolution = resolve_master("/no/existe/LRV_20261219_171758_002.lrv");
        assert!(!resolution.swapped());
        assert!(resolution.proxy_without_master);
        assert!(resolution_note(&resolution, None).is_some());
    }
}

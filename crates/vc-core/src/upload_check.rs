//! Metadatos y selección de formato de yt-dlp para validar la calidad de un
//! video ya publicado en una plataforma.
//!
//! Solo se descarga el mejor video disponible (preferentemente sin audio) para
//! compararlo por VMAF contra el máster exportado. El archivo se elimina al
//! terminar la validación.

use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformVideoInfo {
    pub site: String,
    pub title: String,
    pub webpage_url: String,
    pub video_id: Option<String>,
    pub format_id: String,
    pub ext: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub filesize_bytes: Option<u64>,
    pub duration_sec: Option<f64>,
    pub video_bitrate_kbps: Option<f64>,
    pub audio_bitrate_kbps: Option<f64>,
    /// `true` si el formato elegido no trae pista de audio.
    pub video_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadSelection {
    pub info: PlatformVideoInfo,
    pub format_id: String,
}

/// Valida y normaliza una URL http(s) pegada por el usuario.
pub fn validate_publish_url(raw: &str) -> Result<String> {
    let url = raw.trim();
    if url.is_empty() {
        return Err(Error::Other(
            "Pega la URL del video que ya publicaste.".to_string(),
        ));
    }
    if url.len() > 2048 {
        return Err(Error::Other("La URL es demasiado larga.".to_string()));
    }
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err(Error::Other(
            "La URL debe empezar por http:// o https://.".to_string(),
        ));
    }
    if url.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
        return Err(Error::Other(
            "La URL contiene espacios o caracteres inválidos.".to_string(),
        ));
    }
    let rest = lower
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or_default();
    if rest.is_empty() || rest.starts_with('/') {
        return Err(Error::Other("La URL no tiene un dominio válido.".to_string()));
    }
    Ok(url.to_string())
}

/// Argumentos para pedir los metadatos (JSON) sin descargar el video.
pub fn build_ytdlp_metadata_args(url: &str) -> Vec<String> {
    vec![
        "-J".into(),
        "--no-playlist".into(),
        "--no-warnings".into(),
        "--skip-download".into(),
        "--no-color".into(),
        url.to_string(),
    ]
}

/// Argumentos para descargar un formato concreto. `output_template` puede
/// incluir `%(ext)s`.
pub fn build_ytdlp_download_args(url: &str, format_id: &str, output_template: &str) -> Vec<String> {
    vec![
        "-f".into(),
        format_id.to_string(),
        "--no-playlist".into(),
        "--no-warnings".into(),
        "--no-color".into(),
        "--newline".into(),
        "--progress".into(),
        "-o".into(),
        output_template.to_string(),
        url.to_string(),
    ]
}

fn string_field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty() && *text != "none")
        .map(str::to_string)
}

fn number_field(value: &Value, key: &str) -> Option<f64> {
    value
        .get(key)
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite() && *number > 0.0)
}

fn int_field(value: &Value, key: &str) -> Option<u64> {
    value
        .get(key)
        .and_then(|field| {
            field
                .as_u64()
                .or_else(|| field.as_f64().filter(|n| n.is_finite() && *n >= 0.0).map(|n| n as u64))
        })
        .filter(|number| *number > 0)
}

fn format_score(format: &Value) -> (u32, u64, u64, u64) {
    let height = int_field(format, "height").unwrap_or(0) as u32;
    let fps = number_field(format, "fps").unwrap_or(0.0) as u64;
    let bitrate = number_field(format, "vbr")
        .or_else(|| number_field(format, "tbr"))
        .unwrap_or(0.0) as u64;
    let size = int_field(format, "filesize")
        .or_else(|| int_field(format, "filesize_approx"))
        .unwrap_or(0);
    (height, fps, bitrate, size)
}

fn is_video_format(format: &Value) -> bool {
    let protocol = string_field(format, "protocol").unwrap_or_default();
    if protocol == "mhtml" || protocol.contains("storyboard") {
        return false;
    }
    let note = format
        .get("format_note")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if note.contains("storyboard") {
        return false;
    }
    let ext = format
        .get("ext")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if ext == "mhtml" || ext.is_empty() && format.get("vcodec").is_none() {
        return false;
    }
    // `vcodec` ausente/null en extractores directos (p. ej. un MP4 servido
    // tal cual): se acepta si el contenedor es de video y no es solo audio.
    let ext = format
        .get("ext")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    let audio_only = matches!(
        ext.as_str(),
        "m4a" | "mp3" | "aac" | "ogg" | "opus" | "wav" | "flac" | "weba"
    );
    if audio_only {
        return false;
    }
    match format.get("vcodec").and_then(Value::as_str) {
        Some("none") => false,
        Some(_) => true,
        None => {
            format.get("height").is_some()
                || matches!(
                    ext.as_str(),
                    "mp4" | "webm" | "mkv" | "mov" | "m4v" | "flv" | "3gp" | "ts"
                )
        }
    }
}

fn format_is_video_only(format: &Value) -> bool {
    match format.get("acodec").and_then(Value::as_str) {
        Some("none") => true,
        None => true,
        _ => false,
    }
}

fn info_from_format(root: &Value, format: &Value, format_id: String, video_only: bool) -> PlatformVideoInfo {
    let site = string_field(root, "extractor_key")
        .or_else(|| string_field(root, "extractor"))
        .unwrap_or_else(|| "Plataforma".to_string());
    let title = string_field(root, "title").unwrap_or_else(|| "Video publicado".to_string());
    let webpage_url = string_field(root, "webpage_url").unwrap_or_default();
    let duration_sec = number_field(format, "duration").or_else(|| number_field(root, "duration"));
    let video_bitrate_kbps = number_field(format, "vbr").or_else(|| {
        if format_is_video_only(format) {
            number_field(format, "tbr")
        } else {
            None
        }
    });
    let audio_bitrate_kbps = if video_only {
        None
    } else {
        number_field(format, "abr").or_else(|| number_field(format, "tbr"))
    };
    PlatformVideoInfo {
        site,
        title,
        webpage_url,
        video_id: string_field(root, "id"),
        format_id,
        ext: string_field(format, "ext").unwrap_or_else(|| "mp4".to_string()),
        width: int_field(format, "width").map(|value| value as u32),
        height: int_field(format, "height").map(|value| value as u32),
        fps: number_field(format, "fps"),
        video_codec: string_field(format, "vcodec"),
        audio_codec: string_field(format, "acodec"),
        filesize_bytes: int_field(format, "filesize")
            .or_else(|| int_field(format, "filesize_approx")),
        duration_sec,
        video_bitrate_kbps,
        audio_bitrate_kbps,
        video_only,
    }
}

/// Interpreta el JSON de `yt-dlp -J` y elige el mejor video disponible.
///
/// Prefiere un formato solo-video (más calidad para VMAF); si la plataforma
/// solo ofrece archivos combinados, descarga el mejor y FFmpeg ignora el audio.
pub fn parse_ytdlp_metadata(raw: &str) -> Result<DownloadSelection> {
    parse_ytdlp_metadata_for_height(raw, None)
}

/// Como [`parse_ytdlp_metadata`], prefiriendo la resolución servida más
/// cercana a la altura del máster (`target_height`), para comparar la misma
/// calidad que vería un espectador en esa resolución.
pub fn parse_ytdlp_metadata_for_height(
    raw: &str,
    target_height: Option<u32>,
) -> Result<DownloadSelection> {
    let root: Value = serde_json::from_str(raw)
        .map_err(|error| Error::Other(format!("yt-dlp devolvió metadatos inválidos: {error}")))?;
    if !root.is_object() {
        return Err(Error::Other(
            "yt-dlp no devolvió la información del video.".to_string(),
        ));
    }
    if root
        .get("entries")
        .and_then(Value::as_array)
        .is_some_and(|entries| !entries.is_empty())
    {
        return Err(Error::Other(
            "La URL parece una lista de reproducción; usa el enlace de un solo video."
                .to_string(),
        ));
    }
    if let Some(error) = root.get("error").and_then(Value::as_str) {
        return Err(Error::Other(format!("yt-dlp: {error}")));
    }
    let formats = root
        .get("formats")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut candidates: Vec<&Value> = formats.iter().filter(|item| is_video_format(item)).collect();
    let video_only_exist = candidates.iter().any(|item| format_is_video_only(item));
    if video_only_exist {
        candidates.retain(|item| format_is_video_only(item));
    }
    let candidates: Vec<&Value> = candidates
        .into_iter()
        .filter(|item| string_field(item, "format_id").is_some())
        .collect();
    let chosen = if let Some(target) = target_height {
        let target = target as i64;
        candidates
            .iter()
            .copied()
            .min_by(|left, right| {
                let distance = |format: &Value| {
                    int_field(format, "height")
                        .map(|height| (height as i64 - target).abs())
                        .unwrap_or(i64::MAX / 2)
                };
                distance(left)
                    .cmp(&distance(right))
                    .then_with(|| format_score(right).cmp(&format_score(left)))
            })
    } else {
        candidates.into_iter().max_by(|left, right| format_score(left).cmp(&format_score(right)))
    };
    if let Some(format) = chosen {
        let format_id = string_field(format, "format_id").unwrap_or_else(|| "best".to_string());
        let video_only = format_is_video_only(format);
        return Ok(DownloadSelection {
            info: info_from_format(&root, format, format_id.clone(), video_only),
            format_id,
        });
    }
    if root.get("formats").is_none() && root.get("url").is_some() {
        let info = info_from_format(&root, &root, "best".to_string(), true);
        return Ok(DownloadSelection {
            format_id: "best".to_string(),
            info,
        });
    }
    Err(Error::Other(
        "La plataforma no ofreció ningún formato de video descargable.".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const METADATA: &str = r#"{
        "id": "abc123",
        "title": "Prueba",
        "extractor_key": "Youtube",
        "webpage_url": "https://www.youtube.com/watch?v=abc123",
        "duration": 42.0,
        "formats": [
            {"format_id": "sb0", "ext": "mhtml", "protocol": "mhtml", "vcodec": "none"},
            {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128},
            {"format_id": "137", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "height": 1080, "width": 1920, "fps": 30, "vbr": 2500, "filesize": 12000000},
            {"format_id": "248", "ext": "webm", "vcodec": "vp9", "acodec": "none", "height": 1080, "width": 1920, "fps": 30, "vbr": 1800, "filesize": 9000000},
            {"format_id": "22", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a", "height": 720, "width": 1280, "fps": 30, "tbr": 1500}
        ]
    }"#;

    #[test]
    fn elige_mejor_video_solo_sin_musica() {
        let selection = parse_ytdlp_metadata(METADATA).unwrap();
        assert_eq!(selection.format_id, "137");
        assert!(selection.info.video_only);
        assert_eq!(selection.info.width, Some(1920));
        assert_eq!(selection.info.height, Some(1080));
        assert_eq!(selection.info.site, "Youtube");
        assert_eq!(selection.info.title, "Prueba");
        assert_eq!(selection.info.video_bitrate_kbps, Some(2500.0));
        assert_eq!(selection.info.audio_bitrate_kbps, None);
    }

    #[test]
    fn si_solo_hay_combinados_el_mejor_se_acepta() {
        let raw = r#"{
            "title": "Vertical",
            "extractor_key": "TikTok",
            "formats": [
                {"format_id": "low", "ext": "mp4", "vcodec": "h264", "acodec": "aac", "height": 540, "fps": 30, "tbr": 600},
                {"format_id": "high", "ext": "mp4", "vcodec": "h264", "acodec": "aac", "height": 1080, "fps": 60, "tbr": 1800, "abr": 128}
            ]
        }"#;
        let selection = parse_ytdlp_metadata(raw).unwrap();
        assert_eq!(selection.format_id, "high");
        assert!(!selection.info.video_only);
        assert_eq!(selection.info.audio_codec.as_deref(), Some("aac"));
        assert_eq!(selection.info.audio_bitrate_kbps, Some(128.0));
    }

    #[test]
    fn acepta_un_mp4_directo_sin_codec_en_metadatos() {
        let raw = r#"{
            "id": "mov_bbb",
            "title": "mov_bbb",
            "direct": true,
            "webpage_url": "https://example.com/mov.mp4",
            "formats": [
                {"format_id": "mp4", "url": "https://example.com/mov.mp4", "ext": "mp4", "vcodec": null, "acodec": null}
            ]
        }"#;
        let selection = parse_ytdlp_metadata(raw).unwrap();
        assert_eq!(selection.format_id, "mp4");
        assert_eq!(selection.info.ext, "mp4");
        assert!(selection.info.video_only);
    }

    #[test]
    fn prefiere_la_resolucion_mas_cercana_al_master() {
        let raw = r#"{
            "title": "Resoluciones",
            "extractor_key": "Youtube",
            "formats": [
                {"format_id": "1080", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "height": 1080, "fps": 30, "vbr": 2500},
                {"format_id": "2160", "ext": "webm", "vcodec": "vp9", "acodec": "none", "height": 2160, "fps": 60, "vbr": 9000}
            ]
        }"#;
        assert_eq!(parse_ytdlp_metadata(raw).unwrap().format_id, "2160");
        let matched = parse_ytdlp_metadata_for_height(raw, Some(1080)).unwrap();
        assert_eq!(matched.format_id, "1080");
        let lower = parse_ytdlp_metadata_for_height(raw, Some(1440)).unwrap();
        assert_eq!(lower.format_id, "1080");
    }

    #[test]
    fn rechaza_listas_y_formatos_vacios() {
        assert!(parse_ytdlp_metadata(r#"{"entries":[{"id":"x"}]}"#).is_err());
        assert!(parse_ytdlp_metadata(r#"{"formats":[]}"#).is_err());
        assert!(parse_ytdlp_metadata("no es json").is_err());
    }

    #[test]
    fn valida_url_y_argumentos() {
        assert_eq!(
            validate_publish_url(" https://www.youtube.com/watch?v=abc ").unwrap(),
            "https://www.youtube.com/watch?v=abc"
        );
        assert!(validate_publish_url("").is_err());
        assert!(validate_publish_url("ftp://ejemplo.com/v").is_err());
        assert!(validate_publish_url("https://ejemplo.com/con espacio").is_err());
        let args = build_ytdlp_metadata_args("https://youtu.be/abc");
        assert!(args.contains(&"-J".to_string()));
        assert!(args.last().unwrap() == "https://youtu.be/abc");
        let download = build_ytdlp_download_args("https://youtu.be/abc", "137", "/tmp/d/source.%(ext)s");
        assert_eq!(download[1], "137");
        assert!(download.windows(2).any(|pair| pair == ["-o", "/tmp/d/source.%(ext)s"]));
    }
}

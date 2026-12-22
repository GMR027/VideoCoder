//! Stickers de Telegram: descarga mediante la Bot API y conversión de los
//! formatos propios de Telegram (`.tgs` y `.webm` con alfa) a WebP animado,
//! que es lo que el editor ya sabe previsualizar y exportar.

use crate::error::{Error, Result};
use flate2::read::GzDecoder;
use rlottie::{Animation, Surface};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};

/// Límite de descarga de un archivo de Telegram (20 MB).
const MAX_DOWNLOAD_BYTES: usize = 20 * 1024 * 1024;
/// Un `.tgs` de Telegram ronda los 30–60 KB; admitimos hasta 8 MB comprimidos.
const MAX_TGS_COMPRESSED: u64 = 8 * 1024 * 1024;
/// Límite del JSON Lottie descomprimido para evitar gzip-bombs.
const MAX_TGS_JSON: u64 = 16 * 1024 * 1024;
/// Tope de fotogramas (15 s a 60 fps) para animaciones externas.
const MAX_TGS_FRAMES: usize = 900;
const MAX_TGS_DIMENSION: usize = 2048;
const WEBP_QUALITY: &str = "85";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelegramSticker {
    pub index: usize,
    pub file_id: String,
    pub file_unique_id: String,
    pub emoji: String,
    pub width: u32,
    pub height: u32,
    pub is_animated: bool,
    pub is_video: bool,
    pub thumbnail_file_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelegramBotInfo {
    pub username: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelegramStickerSet {
    pub name: String,
    pub title: String,
    pub sticker_type: String,
    pub stickers: Vec<TelegramSticker>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StickerFileKind {
    Tgs,
    WebM,
    Image,
    Other,
}

#[derive(Debug, Deserialize)]
struct RawStickerSet {
    name: String,
    title: String,
    #[serde(default)]
    sticker_type: String,
    #[serde(default)]
    stickers: Vec<RawSticker>,
}

#[derive(Debug, Deserialize)]
struct RawSticker {
    file_id: String,
    #[serde(default)]
    file_unique_id: String,
    #[serde(default)]
    emoji: Option<String>,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default)]
    is_animated: bool,
    #[serde(default)]
    is_video: bool,
    #[serde(default)]
    thumbnail: Option<RawPhotoSize>,
    #[serde(default)]
    thumb: Option<RawPhotoSize>,
}

#[derive(Debug, Deserialize)]
struct RawPhotoSize {
    file_id: String,
}

#[derive(Debug, Deserialize)]
struct RawFile {
    file_path: String,
}

#[derive(Debug, Deserialize)]
struct RawBot {
    #[serde(default)]
    first_name: Option<String>,
    #[serde(default)]
    username: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiEnvelope {
    ok: bool,
    #[serde(default)]
    result: Option<serde_json::Value>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    error_code: Option<i64>,
}

/// Extrae el nombre del pack de un enlace de Telegram
/// (`t.me/addstickers/<pack>`, `t.me/addemoji/<pack>`) o de un nombre suelto.
pub fn parse_sticker_set_name(input: &str) -> Result<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(Error::Other(
            "Escribe un enlace de Telegram, por ejemplo https://t.me/addstickers/gatitos."
                .into(),
        ));
    }
    let mut candidate = trimmed;
    let mut recognized = false;
    if let Some(position) = trimmed.find("addstickers/") {
        candidate = &trimmed[position + "addstickers/".len()..];
        recognized = true;
    } else if let Some(position) = trimmed.find("addemoji/") {
        candidate = &trimmed[position + "addemoji/".len()..];
        recognized = true;
    } else if let Some(position) = trimmed.find("set=") {
        candidate = &trimmed[position + "set=".len()..];
        recognized = true;
    } else if let Some(rest) = trimmed.strip_prefix('@') {
        candidate = rest;
        recognized = true;
    }
    if !recognized && (trimmed.contains('/') || trimmed.contains(':') || trimmed.contains('?')) {
        return Err(Error::Other(
            "Enlace de Telegram no válido. Usa t.me/addstickers/<pack> o t.me/addemoji/<pack>."
                .into(),
        ));
    }
    let name = candidate
        .split(['/', '?', '#', '&', ' '])
        .next()
        .unwrap_or("")
        .trim();
    if name.is_empty()
        || !name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Err(Error::Other(
            "Enlace de Telegram no válido. Usa t.me/addstickers/<pack> o t.me/addemoji/<pack>."
                .into(),
        ));
    }
    Ok(name.to_string())
}

/// Comprueba que el token tenga una forma segura antes de usarlo en curl.
pub fn validate_telegram_token(token: &str) -> Result<String> {
    let token = token.trim();
    if token.is_empty()
        || !token
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, ':' | '_' | '-'))
    {
        return Err(Error::Other(
            "El token del bot no es válido. Pega el token que te dio @BotFather.".into(),
        ));
    }
    Ok(token.to_string())
}

fn url_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn encode_url_path(path: &str) -> String {
    path.trim_start_matches('/')
        .split('/')
        .map(url_encode)
        .collect::<Vec<_>>()
        .join("/")
}

fn config_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Ejecuta curl pasando la URL por configuración en stdin para no exponer el
/// token en la lista de argumentos del proceso.
fn run_curl(args: &[&str], url: &str, timeout_secs: u32) -> Result<Vec<u8>> {
    let max_time = timeout_secs.to_string();
    let max_bytes = MAX_DOWNLOAD_BYTES.to_string();
    let mut child = Command::new("curl")
        .args(args)
        .args([
            "--connect-timeout",
            "15",
            "--max-time",
            &max_time,
            "--max-filesize",
            &max_bytes,
            "-K",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|source| Error::Process {
            tool: "curl".into(),
            source,
        })?;
    if let Some(mut stdin) = child.stdin.take() {
        let config = format!("url = \"{}\"\n", config_escape(url));
        if let Err(error) = stdin.write_all(config.as_bytes()) {
            let _ = child.wait();
            return Err(Error::Process {
                tool: "curl".into(),
                source: error,
            });
        }
    }
    let output = child.wait_with_output()?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(Error::Other(if message.is_empty() {
            "curl no pudo completar la descarga desde Telegram.".into()
        } else {
            truncate_message(&format!("curl falló: {message}"), 300)
        }));
    }
    Ok(output.stdout)
}

fn truncate_message(message: &str, max: usize) -> String {
    let trimmed = message.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        let mut cut: String = trimmed.chars().take(max).collect();
        cut.push('…');
        cut
    }
}

fn api_call(token: &str, method: &str, query: &str) -> Result<serde_json::Value> {
    let token = validate_telegram_token(token)?;
    let mut url = format!("https://api.telegram.org/bot{token}/{method}");
    if !query.is_empty() {
        url.push('?');
        url.push_str(query);
    }
    let body = run_curl(&["-sS"], &url, 60)?;
    let envelope: ApiEnvelope = serde_json::from_slice(&body).map_err(|_| {
        Error::Other(
            "Telegram devolvió una respuesta inesperada. Revisa tu conexión e inténtalo de nuevo."
                .into(),
        )
    })?;
    if !envelope.ok {
        let description = envelope
            .description
            .unwrap_or_else(|| "error desconocido".into());
        let message = if envelope.error_code == Some(401) {
            "El token del bot no es válido. Copia de nuevo el token de @BotFather.".to_string()
        } else if description.to_ascii_lowercase().contains("stickerset_invalid") {
            "No se encontró ese pack de stickers. Comprueba el enlace: debe ser público."
                .to_string()
        } else {
            format!("Telegram rechazó la solicitud: {description}")
        };
        return Err(Error::Other(message));
    }
    envelope
        .result
        .ok_or_else(|| Error::Other("Telegram no devolvió datos para esa solicitud.".into()))
}

fn parse_bot_me(value: serde_json::Value) -> Result<TelegramBotInfo> {
    let raw: RawBot = serde_json::from_value(value)
        .map_err(|_| Error::Other("Telegram no devolvió los datos del bot.".into()))?;
    let username = raw.username.unwrap_or_default().trim().to_string();
    if username.is_empty() {
        return Err(Error::Other(
            "Telegram no devolvió el usuario del bot. Vuelve a copiar el token de @BotFather."
                .into(),
        ));
    }
    let name = raw.first_name.unwrap_or_default().trim().to_string();
    Ok(TelegramBotInfo {
        name: if name.is_empty() {
            username.clone()
        } else {
            name
        },
        username,
    })
}

/// Valida el token con `getMe` y devuelve el nombre y usuario del bot.
pub fn telegram_get_me(token: &str) -> Result<TelegramBotInfo> {
    let value = api_call(token, "getMe", "")?;
    parse_bot_me(value)
}

/// Obtiene los datos de un pack de stickers o de emojis personalizados.
pub fn telegram_get_sticker_set(token: &str, name: &str) -> Result<TelegramStickerSet> {
    let name = parse_sticker_set_name(name)?;
    let query = format!("name={}", url_encode(&name));
    let value = api_call(token, "getStickerSet", &query)?;
    let raw: RawStickerSet = serde_json::from_value(value)
        .map_err(|_| Error::Other("No se pudo leer la lista de stickers del pack.".into()))?;
    let stickers = raw
        .stickers
        .into_iter()
        .enumerate()
        .map(|(index, sticker)| {
            let thumbnail_file_id = sticker
                .thumbnail
                .or(sticker.thumb)
                .map(|size| size.file_id)
                .filter(|value| !value.is_empty());
            TelegramSticker {
                index,
                file_id: sticker.file_id,
                file_unique_id: sticker.file_unique_id,
                emoji: sticker.emoji.unwrap_or_default().trim().to_string(),
                width: sticker.width,
                height: sticker.height,
                is_animated: sticker.is_animated,
                is_video: sticker.is_video,
                thumbnail_file_id,
            }
        })
        .collect();
    Ok(TelegramStickerSet {
        name: if raw.name.is_empty() {
            name
        } else {
            raw.name
        },
        title: raw.title.trim().to_string(),
        sticker_type: if raw.sticker_type.is_empty() {
            "regular".into()
        } else {
            raw.sticker_type
        },
        stickers,
    })
}

/// Pide a Telegram la ruta temporal de descarga de un archivo.
pub fn telegram_get_file_path(token: &str, file_id: &str) -> Result<String> {
    let query = format!("file_id={}", url_encode(file_id));
    let value = api_call(token, "getFile", &query)?;
    let raw: RawFile = serde_json::from_value(value)
        .map_err(|_| Error::Other("Telegram no devolvió la ruta del archivo.".into()))?;
    if raw.file_path.trim().is_empty() {
        return Err(Error::Other(
            "Telegram no devolvió una ruta de descarga válida.".into(),
        ));
    }
    Ok(raw.file_path)
}

/// Descarga un archivo de Telegram a memoria (con tope de tamaño).
pub fn telegram_download_bytes(token: &str, remote_path: &str) -> Result<Vec<u8>> {
    let token = validate_telegram_token(token)?;
    let url = format!(
        "https://api.telegram.org/file/bot{token}/{}",
        encode_url_path(remote_path)
    );
    let bytes = run_curl(&["-fsSL"], &url, 120)?;
    if bytes.is_empty() {
        return Err(Error::Other(
            "Telegram devolvió un archivo vacío. Inténtalo de nuevo.".into(),
        ));
    }
    Ok(bytes)
}

/// Descarga un archivo de Telegram a disco creando las carpetas necesarias.
pub fn telegram_download_file(token: &str, remote_path: &str, destination: &Path) -> Result<()> {
    let bytes = telegram_download_bytes(token, remote_path)?;
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(destination, bytes)?;
    Ok(())
}

/// Extensión en minúsculas de una ruta remota, si es razonable.
pub fn remote_extension(remote_path: &str) -> Option<String> {
    let name = remote_path.rsplit('/').next().unwrap_or(remote_path);
    let (_, extension) = name.rsplit_once('.')?;
    let extension = extension.to_ascii_lowercase();
    if !extension.is_empty()
        && extension.len() <= 8
        && extension.chars().all(|ch| ch.is_ascii_alphanumeric())
    {
        Some(extension)
    } else {
        None
    }
}

/// Clasifica un sticker local o descargado por su contenido (y extensión).
pub fn sticker_file_kind(path: &Path) -> StickerFileKind {
    let mut head = [0u8; 16];
    let read = fs::File::open(path)
        .and_then(|mut file| file.read(&mut head))
        .unwrap_or(0);
    let bytes = &head[..read];
    if bytes.starts_with(&[0x1f, 0x8b]) {
        return StickerFileKind::Tgs;
    }
    if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return StickerFileKind::WebM;
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
        || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(&[0xff, 0xd8, 0xff])
        || bytes.starts_with(b"GIF8")
    {
        return StickerFileKind::Image;
    }
    match extension.as_str() {
        "tgs" => StickerFileKind::Tgs,
        "webm" => StickerFileKind::WebM,
        "webp" | "png" | "jpg" | "jpeg" | "gif" | "apng" => StickerFileKind::Image,
        _ => StickerFileKind::Other,
    }
}

fn hash_file_bytes(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

fn ffmpeg_error(stderr: &[u8]) -> String {
    let message = String::from_utf8_lossy(stderr);
    let trimmed = message.trim();
    if trimmed.is_empty() {
        "FFmpeg no pudo convertir el sticker.".into()
    } else {
        truncate_message(&format!("FFmpeg no pudo convertir el sticker: {trimmed}"), 360)
    }
}

/// Convierte un `.tgs` (Lottie JSON comprimido con gzip) en un WebP animado
/// con transparencia usando rlottie para rasterizar y FFmpeg para codificar.
pub fn convert_tgs_to_webp(source: &Path, output: &Path) -> Result<()> {
    let metadata = fs::metadata(source)?;
    if metadata.len() > MAX_TGS_COMPRESSED {
        return Err(Error::Other(
            "El archivo TGS es demasiado grande para ser un sticker de Telegram.".into(),
        ));
    }
    let compressed = fs::read(source)?;
    let mut decoder = GzDecoder::new(&compressed[..]);
    let mut json = Vec::new();
    decoder
        .by_ref()
        .take(MAX_TGS_JSON + 1)
        .read_to_end(&mut json)
        .map_err(|error| Error::Other(format!("No se pudo descomprimir el TGS: {error}")))?;
    if json.len() as u64 > MAX_TGS_JSON {
        return Err(Error::Other(
            "La animación TGS es demasiado grande una vez descomprimida.".into(),
        ));
    }
    if json.is_empty() || json.contains(&0) {
        return Err(Error::Other("El archivo TGS no contiene una animación válida.".into()));
    }
    let cache_key = format!("vc-tgs-{:016x}", hash_file_bytes(&compressed));
    let mut animation = Animation::from_data(json, cache_key.into_bytes(), Path::new(""))
        .ok_or_else(|| Error::Other("No se pudo interpretar la animación TGS.".into()))?;
    let size = animation.size();
    if size.width == 0
        || size.height == 0
        || size.width > MAX_TGS_DIMENSION
        || size.height > MAX_TGS_DIMENSION
    {
        return Err(Error::Other(
            "La animación TGS tiene un tamaño no admitido.".into(),
        ));
    }
    let total_frames = animation.totalframe();
    if total_frames == 0 || total_frames > MAX_TGS_FRAMES {
        return Err(Error::Other(
            "La animación TGS está vacía o es demasiado larga.".into(),
        ));
    }
    let frame_rate = animation.framerate();
    let frame_rate = if frame_rate.is_finite() && frame_rate > 0.0 && frame_rate <= 120.0 {
        frame_rate
    } else {
        60.0
    };
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent)?;
    }
    let ffmpeg = crate::util::ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let size_arg = format!("{}x{}", size.width, size.height);
    let rate_arg = format!("{frame_rate:.6}");
    let mut child = Command::new(&ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgra",
            "-s",
            &size_arg,
            "-framerate",
            &rate_arg,
            "-i",
            "pipe:0",
            "-an",
            "-c:v",
            "libwebp_anim",
            "-q:v",
            WEBP_QUALITY,
            "-loop",
            "0",
            "-f",
            "webp",
        ])
        .arg(output)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".into(),
            source,
        })?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| Error::Other("No se pudo abrir la entrada de FFmpeg.".into()))?;
    let mut surface = Surface::new(size);
    let mut write_error: Option<std::io::Error> = None;
    for frame in 0..total_frames {
        animation.render(frame, &mut surface);
        if let Err(error) = stdin.write_all(surface.data_as_bytes()) {
            write_error = Some(error);
            break;
        }
    }
    drop(stdin);
    let output_result = child.wait_with_output()?;
    if !output_result.status.success() {
        return Err(Error::Other(ffmpeg_error(&output_result.stderr)));
    }
    if let Some(error) = write_error
        && error.kind() != std::io::ErrorKind::BrokenPipe
    {
        return Err(Error::Other(format!(
            "No se pudieron enviar los fotogramas a FFmpeg: {error}"
        )));
    }
    let produced = fs::metadata(output).map(|value| value.len()).unwrap_or(0);
    if produced == 0 {
        return Err(Error::Other(
            "La conversión del sticker TGS no generó ningún archivo.".into(),
        ));
    }
    Ok(())
}

fn run_webm_to_webp(
    ffmpeg: &Path,
    source: &Path,
    output: &Path,
    force_libvpx: bool,
) -> std::io::Result<std::process::Output> {
    let mut command = Command::new(ffmpeg);
    command.args(["-y", "-hide_banner", "-loglevel", "error"]);
    if force_libvpx {
        // El decodificador nativo ignora el canal alfa de VP9 en WebM.
        command.args(["-c:v", "libvpx-vp9"]);
    }
    command
        .arg("-i")
        .arg(source)
        .args([
            "-an",
            "-c:v",
            "libwebp_anim",
            "-pix_fmt",
            "yuva420p",
            "-q:v",
            WEBP_QUALITY,
            "-loop",
            "0",
            "-f",
            "webp",
        ])
        .arg(output)
        .output()
}

/// Convierte un `.webm` (VP9 con alfa) de Telegram en un WebP animado.
pub fn convert_webm_to_webp(source: &Path, output: &Path) -> Result<()> {
    let ffmpeg = crate::util::ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent)?;
    }
    let first = run_webm_to_webp(&ffmpeg, source, output, true)
        .map_err(|source| Error::Process {
            tool: "ffmpeg".into(),
            source,
        })?;
    if first.status.success() {
        let produced = fs::metadata(output).map(|value| value.len()).unwrap_or(0);
        if produced > 0 {
            return Ok(());
        }
    }
    let fallback = run_webm_to_webp(&ffmpeg, source, output, false)
        .map_err(|source| Error::Process {
            tool: "ffmpeg".into(),
            source,
        })?;
    if !fallback.status.success() {
        return Err(Error::Other(ffmpeg_error(&fallback.stderr)));
    }
    let produced = fs::metadata(output).map(|value| value.len()).unwrap_or(0);
    if produced == 0 {
        return Err(Error::Other(
            "La conversión del sticker WebM no generó ningún archivo.".into(),
        ));
    }
    Ok(())
}

/// Convierte un sticker TGS o WebM local a WebP animado.
pub fn convert_sticker_to_webp(source: &Path, output: &Path) -> Result<()> {
    if !source.is_file() {
        return Err(Error::FileNotFound(source.to_path_buf()));
    }
    match sticker_file_kind(source) {
        StickerFileKind::Tgs => convert_tgs_to_webp(source, output),
        StickerFileKind::WebM => convert_webm_to_webp(source, output),
        _ => Err(Error::Other(
            "Solo se pueden convertir stickers TGS o WebM de Telegram.".into(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_dir(name: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!(
            "vc-telegram-test-{name}-{}-{nanos}",
            std::process::id()
        ))
    }

    const SAMPLE_LOTTIE: &str = r##"{"v":"5.5.7","fr":30,"ip":0,"op":30,"w":64,"h":64,"nm":"test","ddd":0,"assets":[],"layers":[{"ddd":0,"ind":1,"ty":4,"nm":"rect","sr":1,"ks":{"o":{"a":0,"k":100},"r":{"a":0,"k":0},"p":{"a":0,"k":[32,32,0]},"a":{"a":0,"k":[0,0,0]},"s":{"a":0,"k":[100,100,100]}},"ao":0,"shapes":[{"ty":"rc","d":1,"s":{"a":0,"k":[40,40]},"p":{"a":0,"k":[0,0]},"r":{"a":0,"k":6}},{"ty":"fl","c":{"a":0,"k":[1,0,0,1]},"o":{"a":0,"k":100},"r":1}],"ip":0,"op":30,"st":0,"bm":0}]}"##;

    #[test]
    fn parsea_enlaces_de_packs() {
        assert_eq!(
            parse_sticker_set_name("https://t.me/addstickers/Gatitos_Felices").unwrap(),
            "Gatitos_Felices"
        );
        assert_eq!(
            parse_sticker_set_name("t.me/addemoji/Emojis?foo=1").unwrap(),
            "Emojis"
        );
        assert_eq!(
            parse_sticker_set_name("tg://addstickers?set=MiPack").unwrap(),
            "MiPack"
        );
        assert_eq!(
            parse_sticker_set_name("https://telegram.me/addstickers/OtroPack").unwrap(),
            "OtroPack"
        );
        assert_eq!(
            parse_sticker_set_name("Mira este pack: https://t.me/addemoji/Emojis").unwrap(),
            "Emojis"
        );
        assert_eq!(parse_sticker_set_name("@MiPack").unwrap(), "MiPack");
        assert_eq!(parse_sticker_set_name("  MiPack  ").unwrap(), "MiPack");
        assert!(parse_sticker_set_name("").is_err());
        assert!(parse_sticker_set_name("https://example.com/algo").is_err());
        assert!(parse_sticker_set_name("pack/con/barra").is_err());
    }

    #[test]
    fn lee_datos_del_bot() {
        let info = parse_bot_me(serde_json::json!({
            "id": 123,
            "is_bot": true,
            "first_name": "VC Stickers",
            "username": "vc_stickers_bot"
        }))
        .unwrap();
        assert_eq!(info.username, "vc_stickers_bot");
        assert_eq!(info.name, "VC Stickers");

        let sin_nombre = parse_bot_me(serde_json::json!({
            "id": 123,
            "is_bot": true,
            "username": "vc_stickers_bot"
        }))
        .unwrap();
        assert_eq!(sin_nombre.name, "vc_stickers_bot");
        assert!(parse_bot_me(serde_json::json!({ "id": 123, "is_bot": true })).is_err());
    }

    #[test]
    fn valida_tokens() {
        assert_eq!(
            validate_telegram_token(" 123456:ABC_def-ghi ").unwrap(),
            "123456:ABC_def-ghi"
        );
        assert!(validate_telegram_token("").is_err());
        assert!(validate_telegram_token("123:abc\nurl = \"x\"").is_err());
        assert!(validate_telegram_token("con espacio").is_err());
    }

    #[test]
    fn convierte_tgs_a_webp_animado() {
        let directory = unique_dir("tgs");
        fs::create_dir_all(&directory).unwrap();
        let tgs = directory.join("sticker.tgs");
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(SAMPLE_LOTTIE.as_bytes()).unwrap();
        fs::write(&tgs, encoder.finish().unwrap()).unwrap();
        let output = directory.join("sticker.webp");
        convert_tgs_to_webp(&tgs, &output).unwrap();
        let bytes = fs::read(&output).unwrap();
        assert!(bytes.len() > 32);
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WEBP");
        if let Some(ffprobe) = crate::util::ffprobe_bin() {
            let probe = Command::new(ffprobe)
                .args([
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=codec_name,pix_fmt",
                    "-of",
                    "default=nw=1",
                ])
                .arg(&output)
                .output()
                .unwrap();
            let info = String::from_utf8_lossy(&probe.stdout);
            assert!(info.contains("codec_name=webp"), "info: {info}");
        }
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn rechaza_archivos_que_no_son_tgs() {
        let directory = unique_dir("invalid");
        fs::create_dir_all(&directory).unwrap();
        let source = directory.join("malo.tgs");
        fs::write(&source, b"esto no es gzip").unwrap();
        let output = directory.join("malo.webp");
        let result = convert_tgs_to_webp(&source, &output);
        assert!(result.is_err());
        let _ = fs::remove_dir_all(&directory);
    }

    fn decoder_ffmpeg() -> Option<std::path::PathBuf> {
        crate::util::ffmpeg_with_decoder("webp_anim").or_else(crate::util::ffmpeg_bin)
    }

    #[test]
    fn limpia_el_lienzo_entre_fotogramas_tgs() {
        let Some(ffmpeg) = decoder_ffmpeg() else {
            return;
        };
        let directory = unique_dir("fade");
        fs::create_dir_all(&directory).unwrap();
        let lottie = r##"{"v":"5.5.7","fr":30,"ip":0,"op":30,"w":64,"h":64,"nm":"fade","ddd":0,"assets":[],"layers":[{"ddd":0,"ind":1,"ty":4,"nm":"rect","sr":1,"ks":{"o":{"a":1,"k":[{"t":0,"s":[100],"i":{"x":[0.5],"y":[0.5]},"o":{"x":[0.5],"y":[0.5]}},{"t":29,"s":[0]}]},"r":{"a":0,"k":0},"p":{"a":0,"k":[32,32,0]},"a":{"a":0,"k":[0,0,0]},"s":{"a":0,"k":[100,100,100]}},"ao":0,"shapes":[{"ty":"rc","d":1,"s":{"a":0,"k":[40,40]},"p":{"a":0,"k":[0,0]},"r":{"a":0,"k":6}},{"ty":"fl","c":{"a":0,"k":[1,0,0,1]},"o":{"a":0,"k":100},"r":1}],"ip":0,"op":30,"st":0,"bm":0}]}"##;
        let tgs = directory.join("fade.tgs");
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(lottie.as_bytes()).unwrap();
        fs::write(&tgs, encoder.finish().unwrap()).unwrap();
        let output = directory.join("fade.webp");
        convert_tgs_to_webp(&tgs, &output).unwrap();
        let extract = |frame: u32| -> Option<Vec<u8>> {
            let result = Command::new(&ffmpeg)
                .args(["-v", "error", "-i"])
                .arg(&output)
                .args([
                    "-vf",
                    &format!("select=eq(n\\,{frame})"),
                    "-frames:v",
                    "1",
                    "-pix_fmt",
                    "rgba",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .output()
                .ok()?;
            if result.status.success() {
                Some(result.stdout)
            } else {
                None
            }
        };
        if let Some(first) = extract(0) {
            assert_eq!(first.len(), 64 * 64 * 4);
            let max_alpha = first.chunks_exact(4).map(|pixel| pixel[3]).max().unwrap_or(0);
            assert!(max_alpha > 0, "el primer fotograma debe ser visible");
        }
        if let Some(last) = extract(29) {
            assert_eq!(last.len(), 64 * 64 * 4);
            let max_alpha = last.chunks_exact(4).map(|pixel| pixel[3]).max().unwrap_or(255);
            assert_eq!(max_alpha, 0, "el último fotograma debe ser transparente");
        }
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn convierte_webm_con_alfa_a_webp() {
        let Some(ffmpeg) = crate::util::ffmpeg_bin() else {
            return;
        };
        let Some(decode_ffmpeg) = decoder_ffmpeg() else {
            return;
        };
        let directory = unique_dir("webm");
        fs::create_dir_all(&directory).unwrap();
        let webm = directory.join("sticker.webm");
        let created = Command::new(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=64x64:d=0.4:r=25,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='128'",
                "-c:v",
                "libvpx-vp9",
                "-pix_fmt",
                "yuva420p",
                "-b:v",
                "0",
                "-crf",
                "30",
            ])
            .arg(&webm)
            .status();
        if !created.map(|status| status.success()).unwrap_or(false) {
            let _ = fs::remove_dir_all(&directory);
            return;
        }
        let output = directory.join("sticker.webp");
        convert_webm_to_webp(&webm, &output).unwrap();
        let decoded = Command::new(&decode_ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&output)
            .args(["-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"])
            .output()
            .unwrap();
        assert!(
            decoded.status.success(),
            "ffmpeg al leer el WebP: {}",
            String::from_utf8_lossy(&decoded.stderr)
        );
        assert_eq!(decoded.stdout.len(), 64 * 64 * 4);
        let alphas: Vec<u8> = decoded
            .stdout
            .chunks_exact(4)
            .map(|pixel| pixel[3])
            .collect();
        assert!(
            alphas.iter().any(|alpha| *alpha > 0 && *alpha < 255),
            "el WebP debe conservar la transparencia parcial del WebM"
        );
        if let Some(ffprobe) = decode_ffmpeg
            .parent()
            .map(|parent| parent.join("ffprobe"))
            .filter(|path| path.is_file())
            .or_else(crate::util::ffprobe_bin)
        {
            let probe = Command::new(ffprobe)
                .args(["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "default=nw=1:nk=1"])
                .arg(&output)
                .output()
                .unwrap();
            let frames: usize = String::from_utf8_lossy(&probe.stdout)
                .trim()
                .parse()
                .unwrap_or(0);
            assert!(frames > 1, "el WebP debe ser animado ({frames} fotogramas)");
        }
        let _ = fs::remove_dir_all(&directory);
    }
}

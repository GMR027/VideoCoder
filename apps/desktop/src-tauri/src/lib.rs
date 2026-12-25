mod projects;

use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use vc_core::tracking::{
    LayerSource, TrackOutcome, TrackRequest, render_anchored_graphic, render_clip_layers, simplify_samples, track_video,
};
use vc_core::{
    EditorGraphicKind, graphic_svg,
    TrackingLayers,
    AudioFileInfo, AudioFx, AudioLoudness, AudioSilenceRange, AutoColorSuggestion, EditorAssetKind,
    EditorAudioExportOptions, EditorEngine,
    EditorExportAudioCodec, EditorExportContainer, EditorExportFill, EditorExportQuality,
    EditorExportTarget, EditorExportVideoCodec, EditorOutputFormat, EditorProject, EditorTonemap,
    EditorTonemapAlgorithm, EncodePlan, EncoderCatalog, EncoderKind, EncoderPreference, CropFocus,
    FillMode, MediaInfo, Orientation, PlanOptions, PreviewAcceleration, PreviewBackend,
    PreviewPipelineKind,
    PreviewProxySpec, QualityMode, SpeedMode, ReframeAnalysis, StabilizationAnalysis, StabilizationEngine, StabilizationGeometry, ClipStabilization,
    clip_stabilization_geometry, plan_stabilization_geometry, EncodeProgress,
    StabilizationSettings, StudioExportFormat, StudioExportOptions, StudioProject, TrimRange,
    VoiceLevelAnalysis, VoiceLevelPreset, WatermarkOverlay, WatermarkSettings, WaveformData,
    analyze_auto_color as analyze_auto_color_core,
    analyze_reframe as analyze_reframe_core, analyze_trf_bytes,
    analyze_voice_level as analyze_voice_level_core, build_audio_preview_args,
    build_deshake_filter,
    build_editor_audio_premix_args, build_ffmpeg_args, build_level_audio_args,
    build_mastering_filter, build_preview_proxy_args, build_studio_export_args,
    build_studio_premix_args, build_studio_preview_args, build_studio_track_preview_args,
    build_vidstab_detect_args, build_vidstab_transform_filter, build_vmaf_args, builtin_stickers,
    compute_waveform_peaks, detect_audio_silences as detect_audio_silences_core,
    detect_encoders as detect_encoders_core, detect_preview_backends,
    editor_duration, editor_project_for_rendered_video, editor_titles_fonts_dir, editor_titles_path, ffmpeg_with_filter, final_gain_db,
    level_audio_temp_path, leveling_filter, load_builtin_presets, measure_loudness,
    measure_loudness_range, measure_studio_clip_loudness, parse_vmaf_log,
    plan_encode as plan_encode_core, preset_by_id,
    preview_acceleration_summary, preview_proxy_height, probe_audio as probe_audio_core,
    probe_media as probe_media_core, resolve_preset as resolve_voice_level_preset,
    resolve_stabilization_engine, software_preview_backend, studio_duration,
    studio_single_track_project, validate_editor_files, validate_editor_project,
    validate_studio_files, validate_studio_project,
};
use vc_core::telegram::StickerFileKind;

/// Comprueba que el modelo RNNoise y el filtro `arnndn` estén disponibles.
fn ensure_rnnoise_available() -> Result<PathBuf, String> {
    let model = vc_core::rnnoise_model_path().ok_or_else(|| {
        "Falta el modelo de voz RNNoise. Instálalo en Ajustes → Herramientas.".to_string()
    })?;
    if !vc_core::tools::ffmpeg_filter_available("arnndn") {
        return Err(
            "El FFmpeg configurado no incluye el filtro arnndn para limpiar ruido con IA."
                .to_string(),
        );
    }
    Ok(model)
}

/// Antepone un filtro de audio (limpieza de ruido) a la cadena final del plan.
fn prepend_audio_filter(plan: &mut EncodePlan, filter: &str) {
    if plan.audio.is_none() || filter.trim().is_empty() {
        return;
    }
    plan.audio_filter = Some(match plan.audio_filter.take() {
        Some(existing) if !existing.trim().is_empty() => format!("{filter},{existing}"),
        _ => filter.to_string(),
    });
}

fn validate_editor_audio_tools(project: &EditorProject) -> Result<(), String> {
    let needs = project
        .clips
        .iter()
        .any(|clip| clip.audio_fx.denoise_neural)
        || project
            .audio_clips
            .iter()
            .any(|clip| clip.audio_fx.denoise_neural);
    if needs {
        ensure_rnnoise_available()?;
    }
    Ok(())
}

fn validate_studio_audio_tools(project: &StudioProject) -> Result<(), String> {
    if project.clips.iter().any(|clip| clip.fx.denoise_neural) {
        ensure_rnnoise_available()?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    output_dir: String,
    encoder_preference: EncoderPreference,
    #[serde(default)]
    watermark: WatermarkSettings,
    #[serde(default)]
    voice_leveling: VoiceLevelPreset,
    /// Limpia el ruido del micrófono con RNNoise en el Preparador.
    #[serde(default)]
    voice_denoise: bool,
    #[serde(default)]
    stabilization: StabilizationSettings,
    /// Velocidad frente a calidad del motor (por defecto, calidad).
    #[serde(default)]
    speed: SpeedMode,
    /// Búsqueda de calidad por VMAF antes de exportar (por defecto, activa).
    #[serde(default = "default_true")]
    quality_search: bool,
    /// Mejoras de imagen al exportar.
    #[serde(default)]
    enhance: vc_core::quality::EnhanceOptions,
    /// En exportaciones por GPU omite las mejoras que solo corren en CPU.
    #[serde(default)]
    gpu_omit_cpu_filters: bool,
    /// Token de bot de Telegram para importar stickers. Solo se guarda local.
    #[serde(default)]
    telegram_bot_token: Option<String>,
    /// Usuario del bot conectado (se muestra en la interfaz, sin exponer el token).
    #[serde(default)]
    telegram_bot_username: Option<String>,
    /// Nombre visible del bot conectado.
    #[serde(default)]
    telegram_bot_name: Option<String>,
}

fn default_true() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            output_dir: default_output_dir(),
            encoder_preference: EncoderPreference::Auto,
            watermark: WatermarkSettings::default(),
            voice_leveling: VoiceLevelPreset::Off,
            voice_denoise: false,
            stabilization: StabilizationSettings::default(),
            speed: SpeedMode::default(),
            quality_search: true,
            enhance: vc_core::quality::EnhanceOptions::default(),
            gpu_omit_cpu_filters: false,
            telegram_bot_token: None,
            telegram_bot_username: None,
            telegram_bot_name: None,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StickerInfo {
    id: String,
    name: String,
    path: String,
}

#[tauri::command]
fn list_builtin_stickers(app: AppHandle) -> Result<Vec<StickerInfo>, String> {
    ensure_builtin_stickers(&app)
}

/// Escribe en la caché los stickers integrados que falten.
fn ensure_builtin_stickers(app: &AppHandle) -> Result<Vec<StickerInfo>, String> {
    let directory = cache_dir(app, "stickers")?;
    let mut stickers = Vec::new();
    for sticker in builtin_stickers() {
        let path = directory.join(format!("{}.svg", sticker.id));
        if !path.is_file() || fs::metadata(&path).map(|m| m.len()).unwrap_or(0) < 16 {
            fs::write(&path, sticker.svg).map_err(|error| error.to_string())?;
        }
        stickers.push(StickerInfo {
            id: sticker.id.to_string(),
            name: sticker.name.to_string(),
            path: path.to_string_lossy().to_string(),
        });
    }
    Ok(stickers)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TelegramStickerView {
    index: usize,
    emoji: String,
    width: u32,
    height: u32,
    is_animated: bool,
    is_video: bool,
    thumbnail_path: Option<String>,
    already_imported: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TelegramPackView {
    name: String,
    title: String,
    sticker_type: String,
    stickers: Vec<TelegramStickerView>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TelegramImportResult {
    imported: usize,
    skipped: usize,
    failed: usize,
    folder: String,
    errors: Vec<String>,
    imported_indices: Vec<usize>,
    skipped_indices: Vec<usize>,
}

fn saved_telegram_token(app: &AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let guard = state.settings.lock().unwrap();
    guard
        .telegram_bot_token
        .clone()
        .map(|token| token.trim().to_string())
        .filter(|token| !token.is_empty())
}

fn telegram_cache_key(value: &str, fallback: usize) -> String {
    let cleaned: String = value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-'))
        .take(48)
        .collect();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut hasher);
    let suffix = if cleaned.is_empty() {
        format!("s{fallback}")
    } else {
        cleaned
    };
    format!("{:016x}-{suffix}", hasher.finish())
}

fn thumbnail_remote_extension(remote_path: &str) -> String {
    match vc_core::telegram::remote_extension(remote_path).as_deref() {
        Some(extension @ ("webp" | "jpg" | "jpeg" | "png")) => extension.to_string(),
        _ => "webp".to_string(),
    }
}

fn cached_thumbnail(directory: &Path, file_unique_id: &str, position: usize) -> Option<PathBuf> {
    let key = telegram_cache_key(file_unique_id, position);
    for extension in ["webp", "jpg", "jpeg", "png"] {
        let candidate = directory.join(format!("{key}.{extension}"));
        if candidate.is_file()
            && fs::metadata(&candidate)
                .map(|metadata| metadata.len())
                .unwrap_or(0)
                > 0
        {
            return Some(candidate);
        }
    }
    None
}

fn fetch_thumbnail(
    token: &str,
    sticker: &vc_core::telegram::TelegramSticker,
    directory: &Path,
    position: usize,
) -> Option<PathBuf> {
    let file_id = sticker.thumbnail_file_id.as_deref()?;
    let remote = vc_core::telegram::telegram_get_file_path(token, file_id).ok()?;
    let extension = thumbnail_remote_extension(&remote);
    let key = telegram_cache_key(&sticker.file_unique_id, position);
    let destination = directory.join(format!("{key}.{extension}"));
    if destination.is_file()
        && fs::metadata(&destination)
            .map(|metadata| metadata.len())
            .unwrap_or(0)
            > 0
    {
        return Some(destination);
    }
    vc_core::telegram::telegram_download_file(token, &remote, &destination).ok()?;
    Some(destination)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TelegramConnectionView {
    connected: bool,
    username: Option<String>,
    name: Option<String>,
}

fn telegram_connection_from_settings(settings: &Settings) -> TelegramConnectionView {
    let connected = settings
        .telegram_bot_token
        .as_deref()
        .map(str::trim)
        .is_some_and(|token| !token.is_empty());
    TelegramConnectionView {
        connected,
        username: settings
            .telegram_bot_username
            .clone()
            .filter(|value| !value.trim().is_empty()),
        name: settings
            .telegram_bot_name
            .clone()
            .filter(|value| !value.trim().is_empty()),
    }
}

fn telegram_clear_connection(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut guard = state.settings.lock().unwrap();
    guard.telegram_bot_token = None;
    guard.telegram_bot_username = None;
    guard.telegram_bot_name = None;
    save_settings(app, &guard)
}

/// Devuelve el token de Telegram guardado (o null si no hay).
#[tauri::command]
fn telegram_get_token(state: State<AppState>) -> Option<String> {
    state
        .settings
        .lock()
        .unwrap()
        .telegram_bot_token
        .clone()
        .map(|token| token.trim().to_string())
        .filter(|token| !token.is_empty())
}

/// Estado de la conexión con Telegram sin exponer el token guardado.
#[tauri::command]
async fn telegram_connection_status(app: AppHandle) -> TelegramConnectionView {
    let (token, mut view) = {
        let state = app.state::<AppState>();
        let guard = state.settings.lock().unwrap();
        (
            guard
                .telegram_bot_token
                .clone()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            telegram_connection_from_settings(&guard),
        )
    };
    if !view.connected || view.username.is_some() {
        return view;
    }
    // Tokens guardados por versiones anteriores: se completa el usuario una vez.
    let Some(token) = token else {
        return view;
    };
    let app_for_task = app.clone();
    if let Ok(Ok(info)) = tauri::async_runtime::spawn_blocking(move || {
        vc_core::telegram::telegram_get_me(&token)
    })
    .await
    {
        let state = app_for_task.state::<AppState>();
        let mut guard = state.settings.lock().unwrap();
        guard.telegram_bot_username = Some(info.username.clone());
        guard.telegram_bot_name = Some(info.name.clone());
        let _ = save_settings(&app_for_task, &guard);
        view = telegram_connection_from_settings(&guard);
    }
    view
}

/// Valida el token con Telegram (`getMe`) y solo entonces lo guarda.
#[tauri::command]
async fn telegram_connect(app: AppHandle, token: String) -> Result<TelegramConnectionView, String> {
    let cleaned = vc_core::telegram::validate_telegram_token(&token)
        .map_err(|error| error.to_string())?;
    let token_for_task = cleaned.clone();
    let info = tauri::async_runtime::spawn_blocking(move || {
        vc_core::telegram::telegram_get_me(&token_for_task)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    let state = app.state::<AppState>();
    let mut guard = state.settings.lock().unwrap();
    guard.telegram_bot_token = Some(cleaned);
    guard.telegram_bot_username = Some(info.username);
    guard.telegram_bot_name = Some(info.name);
    save_settings(&app, &guard)?;
    Ok(telegram_connection_from_settings(&guard))
}

/// Borra la conexión de Telegram guardada en este equipo.
#[tauri::command]
fn telegram_disconnect(app: AppHandle) -> Result<(), String> {
    telegram_clear_connection(&app)
}

/// Abre @BotFather en Telegram o en el navegador.
#[tauri::command]
fn open_telegram_botfather(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url("https://t.me/BotFather", None::<&str>)
        .map_err(|error| error.to_string())
}

/// Borra el token de Telegram guardado en este equipo.
#[tauri::command]
fn telegram_forget_token(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    let mut guard = state.settings.lock().unwrap();
    guard.telegram_bot_token = None;
    guard.telegram_bot_username = None;
    guard.telegram_bot_name = None;
    save_settings(&app, &guard)
}

/// Busca un pack de stickers o de emojis personalizados y descarga sus
/// miniaturas en la caché local para mostrarlas en el selector.
#[tauri::command]
async fn telegram_list_stickers(
    app: AppHandle,
    link: String,
    token: Option<String>,
) -> Result<TelegramPackView, String> {
    let provided = token
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let resolved = provided.clone().or_else(|| saved_telegram_token(&app)).ok_or_else(|| {
        "Falta el token del bot de Telegram. Créalo con @BotFather y pégalo aquí.".to_string()
    })?;
    vc_core::telegram::validate_telegram_token(&resolved).map_err(|error| error.to_string())?;
    let thumbs_dir = cache_dir(&app, "telegram-thumbs")?;
    let pack = tauri::async_runtime::spawn_blocking(move || -> Result<TelegramPackView, String> {
        let name = vc_core::telegram::parse_sticker_set_name(&link).map_err(|error| error.to_string())?;
        let set = vc_core::telegram::telegram_get_sticker_set(&resolved, &name)
            .map_err(|error| error.to_string())?;
        if set.stickers.is_empty() {
            return Err("Ese pack no tiene stickers.".to_string());
        }
        let results: Mutex<Vec<Option<String>>> = Mutex::new(vec![None; set.stickers.len()]);
        let next = AtomicUsize::new(0);
        let workers = 4usize.min(set.stickers.len());
        std::thread::scope(|scope| {
            for _ in 0..workers {
                let token = &resolved;
                let stickers = &set.stickers;
                let thumbs_dir = thumbs_dir.as_path();
                let results = &results;
                let next = &next;
                scope.spawn(move || {
                    loop {
                        let position = next.fetch_add(1, Ordering::Relaxed);
                        if position >= stickers.len() {
                            break;
                        }
                        let sticker = &stickers[position];
                        let thumbnail = cached_thumbnail(thumbs_dir, &sticker.file_unique_id, position)
                            .or_else(|| fetch_thumbnail(token, sticker, thumbs_dir, position));
                        results.lock().unwrap()[position] =
                            thumbnail.map(|path| path.to_string_lossy().to_string());
                    }
                });
            }
        });
        let thumbnails = results.into_inner().unwrap_or_default();
        let folder_name = sanitize_pack_folder(&set.title, &set.name);
        let destination_dir = library_root()
            .join("imagenes")
            .join("Telegram")
            .join(&folder_name);
        let manifest = load_telegram_manifest(&destination_dir);
        let stickers = set
            .stickers
            .iter()
            .enumerate()
            .map(|(position, sticker)| TelegramStickerView {
                index: sticker.index,
                emoji: sticker.emoji.clone(),
                width: sticker.width,
                height: sticker.height,
                is_animated: sticker.is_animated,
                is_video: sticker.is_video,
                thumbnail_path: thumbnails.get(position).cloned().flatten(),
                already_imported: telegram_imported_file_name(
                    &destination_dir,
                    &manifest,
                    sticker,
                )
                .is_some(),
            })
            .collect();
        Ok(TelegramPackView {
            name: set.name,
            title: if set.title.is_empty() {
                name
            } else {
                set.title
            },
            sticker_type: set.sticker_type,
            stickers,
        })
    })
    .await
    .map_err(|error| error.to_string())??;
    if let Some(token_to_save) = provided {
        let state = app.state::<AppState>();
        let mut guard = state.settings.lock().unwrap();
        guard.telegram_bot_token = Some(token_to_save);
        guard.telegram_bot_username = None;
        guard.telegram_bot_name = None;
        save_settings(&app, &guard)?;
    }
    Ok(pack)
}

fn sanitize_filename_part(raw: &str) -> String {
    let mut cleaned = String::new();
    let mut pending_space = false;
    for ch in raw.chars() {
        let forbidden = ch.is_control()
            || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|');
        if forbidden || ch.is_whitespace() {
            pending_space = !cleaned.is_empty();
            continue;
        }
        if pending_space {
            cleaned.push(' ');
            pending_space = false;
        }
        cleaned.push(ch);
    }
    cleaned.trim().trim_matches('.').trim().to_string()
}

fn sanitize_pack_folder(title: &str, name: &str) -> String {
    let from_title = sanitize_filename_part(title);
    let base = if from_title.is_empty() {
        sanitize_filename_part(name)
    } else {
        from_title
    };
    let base = if base.is_empty() {
        "Pack".to_string()
    } else {
        base
    };
    let shortened: String = base.chars().take(60).collect();
    let shortened = shortened.trim().to_string();
    if shortened.is_empty() {
        "Pack".to_string()
    } else {
        shortened
    }
}

const STICKER_GROUP_MANIFEST_FILE: &str = ".vc-sticker-group.json";
const LEGACY_TELEGRAM_MANIFEST_FILE: &str = ".vc-telegram-pack.json";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TelegramImportedSticker {
    #[serde(default)]
    file_name: String,
    #[serde(default)]
    index: usize,
    #[serde(default)]
    emoji: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TelegramPackManifest {
    #[serde(default)]
    pack_name: String,
    /// Nombre visible personalizado del grupo (si falta, se usa la carpeta).
    #[serde(default)]
    title: Option<String>,
    /// Archivo de portada dentro de la carpeta del grupo.
    #[serde(default)]
    cover: Option<String>,
    #[serde(default)]
    stickers: HashMap<String, TelegramImportedSticker>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StickerGroupView {
    folder: String,
    name: String,
    title: String,
    cover_path: Option<String>,
    kind: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StickerGroupAddResult {
    added: usize,
    errors: Vec<String>,
}

fn telegram_sticker_key(sticker: &vc_core::telegram::TelegramSticker) -> String {
    let unique = sticker.file_unique_id.trim();
    if unique.is_empty() {
        format!("index-{}", sticker.index)
    } else {
        unique.to_string()
    }
}

fn load_telegram_manifest(directory: &Path) -> TelegramPackManifest {
    for name in [STICKER_GROUP_MANIFEST_FILE, LEGACY_TELEGRAM_MANIFEST_FILE] {
        if let Ok(raw) = fs::read_to_string(directory.join(name))
            && let Ok(manifest) = serde_json::from_str(&raw)
        {
            return manifest;
        }
    }
    TelegramPackManifest::default()
}

fn save_telegram_manifest(
    directory: &Path,
    manifest: &TelegramPackManifest,
) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let raw = serde_json::to_string_pretty(manifest).map_err(|error| error.to_string())?;
    fs::write(directory.join(STICKER_GROUP_MANIFEST_FILE), raw).map_err(|error| error.to_string())?;
    let legacy = directory.join(LEGACY_TELEGRAM_MANIFEST_FILE);
    if legacy.is_file() {
        let _ = fs::remove_file(legacy);
    }
    Ok(())
}

/// Busca un archivo ya importado por el prefijo `NN ` o `NN.` que usa el
/// importador (también cubre packs importados antes de existir el manifiesto).
fn telegram_existing_file_for_index(directory: &Path, index: usize) -> Option<String> {
    let dot_prefix = format!("{:02}.", index + 1);
    let space_prefix = format!("{:02} ", index + 1);
    let entries = fs::read_dir(directory).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(&dot_prefix) || name.starts_with(&space_prefix) {
            return Some(name);
        }
    }
    None
}

fn telegram_imported_file_name(
    directory: &Path,
    manifest: &TelegramPackManifest,
    sticker: &vc_core::telegram::TelegramSticker,
) -> Option<String> {
    let key = telegram_sticker_key(sticker);
    if let Some(entry) = manifest.stickers.get(&key)
        && !entry.file_name.is_empty()
        && directory.join(&entry.file_name).is_file()
    {
        return Some(entry.file_name.clone());
    }
    telegram_existing_file_for_index(directory, sticker.index)
}

fn telegram_register_imported_sticker(
    directory: &Path,
    manifest: &mut TelegramPackManifest,
    pack_name: &str,
    sticker: &vc_core::telegram::TelegramSticker,
    file_name: String,
) -> Result<(), String> {
    if manifest.pack_name.is_empty() {
        manifest.pack_name = pack_name.to_string();
    }
    manifest.stickers.insert(
        telegram_sticker_key(sticker),
        TelegramImportedSticker {
            file_name,
            index: sticker.index,
            emoji: sticker.emoji.clone(),
        },
    );
    save_telegram_manifest(directory, manifest)
}

fn sticker_group_location(folder: &str) -> Result<(PathBuf, &'static str), String> {
    let parts: Vec<&str> = folder.split('/').collect();
    let valid = parts.len() == 3
        && parts[0] == "imagenes"
        && matches!(parts[1], "Telegram" | "Stickers")
        && !parts[2].is_empty()
        && !parts[2].starts_with('.')
        && parts[2] != "..";
    if !valid {
        return Err("Grupo de stickers no válido.".to_string());
    }
    let kind = if parts[1] == "Telegram" {
        "telegram"
    } else {
        "custom"
    };
    let directory = library_root()
        .join("imagenes")
        .join(parts[1])
        .join(parts[2]);
    Ok((directory, kind))
}

fn sticker_group_view(folder: &str, directory: &Path, kind: &str) -> StickerGroupView {
    let manifest = load_telegram_manifest(directory);
    let name = folder
        .rsplit('/')
        .next()
        .unwrap_or("Grupo")
        .to_string();
    let title = manifest
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| name.clone());
    let cover_path = manifest
        .cover
        .as_deref()
        .filter(|file| {
            !file.is_empty()
                && !file.contains('/')
                && !file.contains('\\')
                && !file.starts_with("..")
        })
        .map(|file| directory.join(file))
        .filter(|path| path.is_file())
        .map(|path| path.to_string_lossy().to_string());
    StickerGroupView {
        folder: folder.to_string(),
        name,
        title,
        cover_path,
        kind: kind.to_string(),
    }
}

#[tauri::command]
fn sticker_groups_list() -> Result<Vec<StickerGroupView>, String> {
    let root = library_root();
    library_ensure_dirs(&root)?;
    let mut groups = Vec::new();
    for (subdir, kind) in [("Telegram", "telegram"), ("Stickers", "custom")] {
        let base = root.join("imagenes").join(subdir);
        fs::create_dir_all(&base).map_err(|error| error.to_string())?;
        let entries = fs::read_dir(&base).map_err(|error| error.to_string())?;
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let folder = format!("imagenes/{subdir}/{name}");
            groups.push(sticker_group_view(&folder, &path, kind));
        }
    }
    groups.sort_by(|left, right| {
        left.title
            .to_lowercase()
            .cmp(&right.title.to_lowercase())
            .then_with(|| left.folder.cmp(&right.folder))
    });
    Ok(groups)
}

#[tauri::command]
fn sticker_group_create(name: String) -> Result<StickerGroupView, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Escribe un nombre para el grupo.".to_string());
    }
    let clean = sanitize_filename_part(trimmed);
    let base_name: String = if clean.is_empty() {
        "Grupo".to_string()
    } else {
        clean.chars().take(60).collect::<String>().trim().to_string()
    };
    let root = library_root();
    library_ensure_dirs(&root)?;
    let base_dir = root.join("imagenes").join("Stickers");
    fs::create_dir_all(&base_dir).map_err(|error| error.to_string())?;
    let mut folder_name = base_name.clone();
    let mut suffix = 2usize;
    while base_dir.join(&folder_name).exists() {
        folder_name = format!("{base_name}-{suffix}");
        suffix += 1;
    }
    let directory = base_dir.join(&folder_name);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let manifest = TelegramPackManifest {
        title: Some(trimmed.to_string()),
        ..Default::default()
    };
    save_telegram_manifest(&directory, &manifest)?;
    let folder = format!("imagenes/Stickers/{folder_name}");
    Ok(sticker_group_view(&folder, &directory, "custom"))
}

#[tauri::command]
fn sticker_group_rename(folder: String, name: String) -> Result<StickerGroupView, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Escribe un nombre para el grupo.".to_string());
    }
    let (directory, kind) = sticker_group_location(&folder)?;
    if !directory.is_dir() {
        return Err("El grupo de stickers ya no existe.".to_string());
    }
    let mut manifest = load_telegram_manifest(&directory);
    manifest.title = Some(trimmed.to_string());
    save_telegram_manifest(&directory, &manifest)?;
    Ok(sticker_group_view(&folder, &directory, kind))
}

#[tauri::command]
fn sticker_group_set_cover(
    folder: String,
    source_path: Option<String>,
) -> Result<StickerGroupView, String> {
    let (directory, kind) = sticker_group_location(&folder)?;
    if !directory.is_dir() {
        return Err("El grupo de stickers ya no existe.".to_string());
    }
    let mut manifest = load_telegram_manifest(&directory);
    if let Some(old) = manifest.cover.take()
        && !old.is_empty()
        && !old.contains('/')
        && !old.contains('\\')
    {
        let previous = directory.join(old);
        if previous.is_file() {
            let _ = fs::remove_file(previous);
        }
    }
    let source = source_path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(source) = source {
        let source = PathBuf::from(source);
        if !source.is_file() {
            return Err("La imagen elegida para el grupo no existe.".to_string());
        }
        let extension = source
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !matches!(
            extension.as_str(),
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "apng"
        ) {
            return Err(
                "Formato de imagen no admitido. Usa PNG, JPG, WebP, GIF, SVG o APNG."
                    .to_string(),
            );
        }
        let file_name = format!(".vc-sticker-cover.{extension}");
        let destination = directory.join(&file_name);
        if destination.exists() {
            let _ = fs::remove_file(&destination);
        }
        fs::copy(&source, &destination).map_err(|error| error.to_string())?;
        manifest.cover = Some(file_name);
    }
    save_telegram_manifest(&directory, &manifest)?;
    Ok(sticker_group_view(&folder, &directory, kind))
}

#[tauri::command]
fn sticker_group_add_content(
    folder: String,
    paths: Vec<String>,
) -> Result<StickerGroupAddResult, String> {
    let (directory, _) = sticker_group_location(&folder)?;
    if !directory.is_dir() {
        return Err("El grupo de stickers ya no existe.".to_string());
    }
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let temporary_dir =
        std::env::temp_dir().join(format!("vc-sticker-group-{}-{stamp}", std::process::id()));
    fs::create_dir_all(&temporary_dir).map_err(|error| error.to_string())?;
    let mut added = 0usize;
    let mut errors = Vec::new();
    for (position, raw) in paths.into_iter().enumerate() {
        let source = PathBuf::from(raw.trim());
        let label = source
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("archivo")
            .to_string();
        if !source.is_file() {
            errors.push(format!("{label}: el archivo no existe."));
            continue;
        }
        let extension = source
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let needs_conversion = matches!(extension.as_str(), "tgs" | "webm");
        let (prepared, final_extension) = if needs_conversion {
            let converted = temporary_dir.join(format!("sticker-{position}.webp"));
            match vc_core::telegram::convert_sticker_to_webp(&source, &converted) {
                Ok(()) => (converted, "webp".to_string()),
                Err(error) => {
                    errors.push(format!("{label}: {error}"));
                    continue;
                }
            }
        } else if matches!(
            extension.as_str(),
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "apng" | "svg"
        ) {
            (source.clone(), extension)
        } else {
            errors.push(format!(
                "{label}: formato no admitido. Usa PNG, JPG, WebP, GIF, APNG, SVG, TGS o WebM."
            ));
            continue;
        };
        let stem = source
            .file_stem()
            .and_then(|value| value.to_str())
            .map(sanitize_filename_part)
            .unwrap_or_default();
        let stem: String = if stem.is_empty() {
            "sticker".to_string()
        } else {
            stem.chars().take(40).collect()
        };
        let mut file_name = format!("custom-{stem}.{final_extension}");
        let mut suffix = 2usize;
        while directory.join(&file_name).exists() {
            file_name = format!("custom-{stem}-{suffix}.{final_extension}");
            suffix += 1;
        }
        let destination = directory.join(&file_name);
        let result = if needs_conversion {
            telegram_replace_file(&prepared, &destination)
        } else {
            fs::copy(&prepared, &destination).map(|_| ())
        };
        match result {
            Ok(()) => added += 1,
            Err(error) => errors.push(format!("{label}: {error}")),
        }
    }
    let _ = fs::remove_dir_all(&temporary_dir);
    Ok(StickerGroupAddResult { added, errors })
}

fn telegram_sticker_file_name(index: usize, emoji: &str, extension: &str) -> String {
    let clean_emoji = sanitize_filename_part(emoji);
    let clean_emoji: String = clean_emoji.chars().take(16).collect();
    let clean_emoji = clean_emoji.trim();
    if clean_emoji.is_empty() {
        format!("{:02}.{extension}", index + 1)
    } else {
        format!("{:02} {clean_emoji}.{extension}", index + 1)
    }
}

fn telegram_replace_file(source: &Path, destination: &Path) -> std::io::Result<()> {
    if destination.exists() {
        let _ = fs::remove_file(destination);
    }
    match fs::rename(source, destination) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(source, destination)?;
            let _ = fs::remove_file(source);
            Ok(())
        }
    }
}

fn import_telegram_sticker(
    token: &str,
    sticker: &vc_core::telegram::TelegramSticker,
    temporary_dir: &Path,
    destination_dir: &Path,
) -> Result<PathBuf, String> {
    let remote = vc_core::telegram::telegram_get_file_path(token, &sticker.file_id)
        .map_err(|error| error.to_string())?;
    let remote_extension = vc_core::telegram::remote_extension(&remote);
    let temporary_extension = remote_extension.clone().unwrap_or_else(|| "bin".to_string());
    let temporary_path =
        temporary_dir.join(format!("sticker-{}.{temporary_extension}", sticker.index));
    vc_core::telegram::telegram_download_file(token, &remote, &temporary_path)
        .map_err(|error| error.to_string())?;
    let kind = vc_core::telegram::sticker_file_kind(&temporary_path);
    let (source_path, final_extension) = match kind {
        StickerFileKind::Tgs | StickerFileKind::WebM => {
            let converted = temporary_dir.join(format!("sticker-{}.webp", sticker.index));
            vc_core::telegram::convert_sticker_to_webp(&temporary_path, &converted)
                .map_err(|error| error.to_string())?;
            (converted, "webp".to_string())
        }
        StickerFileKind::Image => {
            let extension = match remote_extension.as_deref() {
                Some(value) if matches!(value, "webp" | "png" | "jpg" | "jpeg" | "gif" | "apng") => {
                    value.to_string()
                }
                _ => "webp".to_string(),
            };
            (temporary_path.clone(), extension)
        }
        StickerFileKind::Other => {
            return Err("El archivo del sticker tiene un formato no admitido.".to_string());
        }
    };
    let name = telegram_sticker_file_name(sticker.index, &sticker.emoji, &final_extension);
    let destination = destination_dir.join(name);
    telegram_replace_file(&source_path, &destination).map_err(|error| error.to_string())?;
    Ok(destination)
}

fn telegram_import_blocking(
    app: &AppHandle,
    pack_name: &str,
    indices: &[usize],
) -> Result<TelegramImportResult, String> {
    if indices.is_empty() {
        return Err("No hay stickers seleccionados para importar.".to_string());
    }
    let token = saved_telegram_token(app)
        .ok_or_else(|| "Falta el token del bot de Telegram.".to_string())?;
    let set = vc_core::telegram::telegram_get_sticker_set(&token, pack_name)
        .map_err(|error| error.to_string())?;
    let mut selected: Vec<usize> = indices
        .iter()
        .copied()
        .filter(|index| *index < set.stickers.len())
        .collect();
    selected.sort_unstable();
    selected.dedup();
    if selected.is_empty() {
        return Err("Ninguno de los stickers elegidos existe en el pack.".to_string());
    }
    let root = library_root();
    library_ensure_dirs(&root)?;
    let folder_name = sanitize_pack_folder(&set.title, &set.name);
    let relative_folder = format!("imagenes/Telegram/{folder_name}");
    let destination_dir = root.join("imagenes").join("Telegram").join(&folder_name);
    fs::create_dir_all(&destination_dir).map_err(|error| error.to_string())?;
    let mut manifest = load_telegram_manifest(&destination_dir);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let temporary_dir =
        std::env::temp_dir().join(format!("vc-telegram-{}-{stamp}", std::process::id()));
    fs::create_dir_all(&temporary_dir).map_err(|error| error.to_string())?;
    let total = selected.len();
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    let mut imported_indices = Vec::new();
    let mut skipped_indices = Vec::new();
    for (position, sticker_index) in selected.iter().enumerate() {
        let sticker = &set.stickers[*sticker_index];
        let label = if sticker.emoji.trim().is_empty() {
            format!("Sticker {}", sticker_index + 1)
        } else {
            format!("{} #{}", sticker.emoji, sticker_index + 1)
        };
        if let Some(existing) =
            telegram_imported_file_name(&destination_dir, &manifest, sticker)
        {
            // Si ya estaba en la Biblioteca no se vuelve a descargar ni a
            // sobrescribir; solo se completa el manifiesto si era un import antiguo.
            let _ = telegram_register_imported_sticker(
                &destination_dir,
                &mut manifest,
                &set.name,
                sticker,
                existing,
            );
            skipped += 1;
            skipped_indices.push(sticker.index);
        } else {
            match import_telegram_sticker(&token, sticker, &temporary_dir, &destination_dir) {
                Ok(path) => {
                    let file_name = path
                        .file_name()
                        .and_then(|value| value.to_str())
                        .unwrap_or_default()
                        .to_string();
                    if let Err(error) = telegram_register_imported_sticker(
                        &destination_dir,
                        &mut manifest,
                        &set.name,
                        sticker,
                        file_name,
                    ) {
                        errors.push(format!("{label}: no se pudo guardar el registro: {error}"));
                    } else {
                        imported += 1;
                        imported_indices.push(sticker.index);
                    }
                }
                Err(error) => errors.push(format!("{label}: {error}")),
            }
        }
        let _ = app.emit(
            "telegram-import-progress",
            serde_json::json!({
                "current": position + 1,
                "total": total,
                "label": label,
            }),
        );
    }
    let _ = fs::remove_dir_all(&temporary_dir);
    Ok(TelegramImportResult {
        imported,
        skipped,
        failed: errors.len(),
        folder: relative_folder,
        errors,
        imported_indices,
        skipped_indices,
    })
}

/// Descarga los stickers elegidos, los convierte a WebP animado y los guarda
/// en la Biblioteca permanente (`imagenes/Telegram/<pack>/`).
#[tauri::command]
async fn telegram_import_stickers(
    app: AppHandle,
    pack_name: String,
    indices: Vec<usize>,
) -> Result<TelegramImportResult, String> {
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        telegram_import_blocking(&app_for_task, &pack_name, &indices)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Convierte un `.tgs` o `.webm` local a WebP animado (cacheado) para
/// añadirlo como sticker propio. Las imágenes normales se devuelven intactas.
#[tauri::command]
async fn sticker_convert_file(app: AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = PathBuf::from(&path);
        if !source.is_file() {
            return Err("El archivo del sticker no existe.".to_string());
        }
        let kind = vc_core::telegram::sticker_file_kind(&source);
        if !matches!(kind, StickerFileKind::Tgs | StickerFileKind::WebM) {
            return Ok(path);
        }
        let directory = generated_dir(&app, "stickers")?;
        let key = artifact_key(&path, "webp")?;
        let output = directory.join(format!("{key}.webp"));
        if output.is_file() && fs::metadata(&output).map(|value| value.len()).unwrap_or(0) > 0 {
            return Ok(output.to_string_lossy().to_string());
        }
        let temporary = directory.join(format!("{key}.part"));
        match vc_core::telegram::convert_sticker_to_webp(&source, &temporary) {
            Ok(()) => {
                telegram_replace_file(&temporary, &output).map_err(|error| error.to_string())?;
                Ok(output.to_string_lossy().to_string())
            }
            Err(error) => {
                let _ = fs::remove_file(&temporary);
                Err(error.to_string())
            }
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn apply_plan_watermark(plan: &mut EncodePlan, settings: &Settings) {
    if let Some(overlay) = settings.watermark.overlay(plan.width, plan.height) {
        plan.watermark = Some(overlay);
    }
}

struct JobHandle {
    pid: Arc<Mutex<Option<u32>>>,
    cancelled: Arc<AtomicBool>,
}

#[derive(Default)]
struct PreviewState {
    backends: Mutex<Option<Vec<PreviewBackend>>>,
    last_hardware_pipeline: Mutex<Option<PreviewPipelineKind>>,
}

impl PreviewState {
    fn backends_for(&self, allow_hardware: bool) -> Vec<PreviewBackend> {
        if !allow_hardware {
            return vec![software_preview_backend()];
        }
        let mut guard = self.backends.lock().unwrap();
        if guard.is_none() {
            *guard = Some(detect_preview_backends(true));
        }
        let backends = guard
            .clone()
            .unwrap_or_else(|| vec![software_preview_backend()]);
        drop(guard);
        let last = *self.last_hardware_pipeline.lock().unwrap();
        if let Some(last) = last
            && let Some(position) = backends.iter().position(|backend| backend.pipeline == last)
        {
            let mut reordered = backends;
            let preferred = reordered.remove(position);
            reordered.insert(0, preferred);
            return reordered;
        }
        backends
    }

    fn remember_hardware(&self, pipeline: PreviewPipelineKind) {
        let mut last = self.last_hardware_pipeline.lock().unwrap();
        // Solo se memorizan los pipelines principales (con decodificación GPU
        // o AMF). Las variantes de subida siguen como respaldo secundario.
        *last = match pipeline {
            PreviewPipelineKind::NvidiaCuda
            | PreviewPipelineKind::AmdVaapi
            | PreviewPipelineKind::QsvDecode
            | PreviewPipelineKind::AmdAmf => Some(pipeline),
            _ => None,
        };
    }
}

struct ActiveRecording {
    id: String,
    child: Child,
    path: PathBuf,
    #[allow(dead_code)]
    started_at_ms: u64,
}

#[derive(Default)]
struct AppState {
    catalog: Mutex<Option<EncoderCatalog>>,
    jobs: Mutex<HashMap<String, JobHandle>>,
    settings: Mutex<Settings>,
    preview: Arc<PreviewState>,
    /// Análisis de ruido/color por archivo, para no repetirlo en cada plan.
    source_profiles: Mutex<HashMap<String, vc_core::quality::SourceProfile>>,
    /// Reparto de GPU y CPU entre trabajos simultáneos.
    lanes: Arc<Lanes>,
    /// Codificaciones idénticas que se reutilizan dentro de la sesión.
    shared_encodes: Arc<SharedEncodes>,
    /// Grabación de micrófono activa en Estudio.
    recordings: Mutex<Option<ActiveRecording>>,
}

/// Codificaciones idénticas (misma orden de FFmpeg salvo la salida, misma
/// fuente sin cambios) dentro de la sesión. Instagram, TikTok y Facebook
/// comparten especificación: en un lote se codifica una vez y se copia.
#[derive(Default)]
struct SharedEncodes {
    entries: Mutex<HashMap<u64, SharedEncodeState>>,
    changed: std::sync::Condvar,
}

#[derive(Clone)]
enum SharedEncodeState {
    Running,
    Done { path: PathBuf, size: u64 },
}

/// Reserva de una codificación compartida: si el trabajo no la completa
/// (error, cancelación), la libera para que otro la haga.
struct SharedEncodeClaim {
    shared: Arc<SharedEncodes>,
    key: u64,
    completed: bool,
}

impl SharedEncodeClaim {
    fn complete(mut self, path: PathBuf) {
        let size = fs::metadata(&path).map(|metadata| metadata.len()).unwrap_or(0);
        self.shared
            .entries
            .lock()
            .unwrap()
            .insert(self.key, SharedEncodeState::Done { path, size });
        self.completed = true;
        self.shared.changed.notify_all();
    }
}

impl Drop for SharedEncodeClaim {
    fn drop(&mut self) {
        if !self.completed {
            self.shared.entries.lock().unwrap().remove(&self.key);
            self.shared.changed.notify_all();
        }
    }
}

impl SharedEncodes {
    /// `Some(ruta)` si ya existe el mismo archivo; `None` si este trabajo debe
    /// codificar (y queda reservado). Espera si otro lo está codificando.
    fn claim(
        self: &Arc<Self>,
        key: u64,
        cancelled: &AtomicBool,
    ) -> Result<Result<PathBuf, SharedEncodeClaim>, JobError> {
        let mut entries = self.entries.lock().unwrap();
        loop {
            match entries.get(&key).cloned() {
                Some(SharedEncodeState::Running) => {
                    if cancelled.load(Ordering::SeqCst) {
                        return Err(JobError::Cancelled);
                    }
                    entries = self
                        .changed
                        .wait_timeout(entries, std::time::Duration::from_millis(250))
                        .unwrap()
                        .0;
                }
                Some(SharedEncodeState::Done { path, size })
                    if fs::metadata(&path).is_ok_and(|metadata| metadata.len() == size) =>
                {
                    return Ok(Ok(path));
                }
                _ => {
                    entries.insert(key, SharedEncodeState::Running);
                    return Ok(Err(SharedEncodeClaim {
                        shared: self.clone(),
                        key,
                        completed: false,
                    }));
                }
            }
        }
    }
}

/// Clave de una codificación: argumentos sin la salida (el último), binario y
/// fuente con su tamaño y fecha.
fn shared_encode_key(args: &[String], binary: &str, input: &str) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let (_, without_output) = args.split_last()?;
    let metadata = fs::metadata(input).ok()?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    without_output.hash(&mut hasher);
    binary.hash(&mut hasher);
    input.hash(&mut hasher);
    metadata.len().hash(&mut hasher);
    metadata.modified().ok()?.hash(&mut hasher);
    Some(hasher.finish())
}

/// Recurso que ocupa la codificación de un trabajo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lane {
    Gpu = 0,
    Cpu = 1,
}

impl Lane {
    fn for_encoder(encoder: &str) -> Self {
        if encoder.starts_with("lib") || encoder == "ffv1" {
            Lane::Cpu
        } else {
            Lane::Gpu
        }
    }

    fn label(self) -> &'static str {
        match self {
            Lane::Gpu => "la GPU",
            Lane::Cpu => "la CPU",
        }
    }
}

/// Un trabajo por recurso: dos codificaciones por CPU a la vez se reparten los
/// mismos núcleos y no terminan antes; una por GPU y otra por CPU, sí.
#[derive(Default)]
struct Lanes {
    busy: Mutex<[bool; 2]>,
    freed: std::sync::Condvar,
}

struct LaneGuard {
    lanes: Arc<Lanes>,
    lane: Lane,
}

impl Drop for LaneGuard {
    fn drop(&mut self) {
        self.lanes.busy.lock().unwrap()[self.lane as usize] = false;
        self.lanes.freed.notify_all();
    }
}

impl Lanes {
    fn is_busy(&self, lane: Lane) -> bool {
        self.busy.lock().unwrap()[lane as usize]
    }

    /// Espera a que el recurso quede libre (o a que se cancele el trabajo).
    fn acquire(
        self: &Arc<Self>,
        lane: Lane,
        cancelled: &AtomicBool,
        on_wait: impl FnOnce(),
    ) -> Result<LaneGuard, JobError> {
        let mut on_wait = Some(on_wait);
        let mut busy = self.busy.lock().unwrap();
        while busy[lane as usize] {
            if let Some(notify) = on_wait.take() {
                notify();
            }
            if cancelled.load(Ordering::SeqCst) {
                return Err(JobError::Cancelled);
            }
            busy = self
                .freed
                .wait_timeout(busy, std::time::Duration::from_millis(250))
                .unwrap()
                .0;
        }
        busy[lane as usize] = true;
        Ok(LaneGuard {
            lanes: self.clone(),
            lane,
        })
    }
}

/// FFmpeg para un encoder: por software, el build con bibliotecas más nuevas
/// (SVT-AV1 4.x es 2.2× más rápido que el del sistema).
fn encode_binary(default: &str, encoder: &str) -> String {
    vc_core::util::software_ffmpeg(encoder)
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_else(|| default.to_string())
}

enum JobError {
    Cancelled,
    Failed(String),
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    job_id: String,
    #[serde(flatten)]
    progress: vc_core::EncodeProgress,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DonePayload {
    job_id: String,
    output_path: String,
    size_bytes: u64,
    elapsed_sec: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VmafResultPayload {
    score: f64,
    min_score: f64,
    max_score: f64,
    frames: u64,
    elapsed_sec: f64,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AudioExportOptionsPayload {
    #[serde(default)]
    normalize_loudness: bool,
    target_lufs: Option<f64>,
    true_peak_dbtp: Option<f64>,
    /// Pistas de audio del proyecto que se incrustan como streams extra.
    #[serde(default)]
    extra_track_ids: Vec<String>,
}

impl AudioExportOptionsPayload {
    fn resolve(self) -> EditorAudioExportOptions {
        let defaults = EditorAudioExportOptions::default();
        EditorAudioExportOptions {
            normalize_loudness: self.normalize_loudness,
            target_lufs: self.target_lufs.unwrap_or(defaults.target_lufs),
            true_peak_dbtp: self.true_peak_dbtp.unwrap_or(defaults.true_peak_dbtp),
            linear_gain_db: None,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TonemapPayload {
    algorithm: Option<String>,
    desat: Option<f64>,
    peak: Option<f64>,
}

impl TonemapPayload {
    fn resolve(self) -> EditorTonemap {
        let defaults = EditorTonemap::default();
        let algorithm = match self.algorithm.as_deref() {
            Some("mobius") => EditorTonemapAlgorithm::Mobius,
            Some("reinhard") => EditorTonemapAlgorithm::Reinhard,
            Some("clip") => EditorTonemapAlgorithm::Clip,
            Some("hable") | None => EditorTonemapAlgorithm::Hable,
            Some(_) => defaults.algorithm,
        };
        EditorTonemap {
            algorithm,
            desat: self.desat.unwrap_or(defaults.desat),
            peak: self.peak.unwrap_or(defaults.peak),
        }
    }
}

static MEDIA_SERVER_PORT: AtomicU16 = AtomicU16::new(0);

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                output.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        output.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&output).into_owned()
}

fn media_mime_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        Some("ts") | Some("mts") | Some("m2ts") => "video/mp2t",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("m4a") | Some("aac") => "audio/mp4",
        Some("ogg") | Some("opus") => "audio/ogg",
        Some("flac") => "audio/flac",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

fn media_path_allowed(canonical: &Path) -> bool {
    if let Ok(home) = std::env::var("HOME") {
        let home = fs::canonicalize(&home).unwrap_or_else(|_| PathBuf::from(home));
        if canonical.starts_with(&home) {
            return true;
        }
    }
    let temp = std::env::temp_dir();
    let temp = fs::canonicalize(&temp).unwrap_or(temp);
    canonical.starts_with(&temp)
}

fn parse_http_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let spec = header.strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_text, end_text) = first.split_once('-')?;
    if len == 0 {
        return None;
    }
    let (start, end) = if start_text.is_empty() {
        let suffix = end_text.parse::<u64>().ok()?;
        let suffix = suffix.min(len).max(1);
        (len - suffix, len - 1)
    } else {
        let start = start_text.parse::<u64>().ok()?;
        let end = if end_text.is_empty() {
            len.saturating_sub(1)
        } else {
            end_text.parse::<u64>().ok()?.min(len - 1)
        };
        (start, end)
    };
    if start >= len || end < start {
        return None;
    }
    Some((start, end))
}

/// Servidor HTTP local para medios. WebKitGTK rechaza la reproducción de
/// `<video>`/`<audio>` desde los esquemas personalizados (`asset://`) con el
/// error 4; servirlos por HTTP en loopback con CORS abierto y peticiones Range
/// hace que la vista previa del Editor funcione de forma fiable.
fn start_media_server() -> std::io::Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    MEDIA_SERVER_PORT.store(port, Ordering::SeqCst);
    thread::Builder::new()
        .name("vc-media-server".to_string())
        .spawn(move || {
            for stream in listener.incoming() {
                if let Ok(stream) = stream {
                    thread::spawn(move || {
                        let _ = handle_media_connection(stream);
                    });
                }
            }
        })?;
    Ok(port)
}

#[tauri::command]
fn media_base_url() -> Result<String, String> {
    let port = MEDIA_SERVER_PORT.load(Ordering::SeqCst);
    if port == 0 {
        Err("El servidor de medios no está iniciado.".to_string())
    } else {
        Ok(format!("http://127.0.0.1:{port}"))
    }
}

fn write_media_headers(
    stream: &mut TcpStream,
    status: &str,
    headers: &[(&str, String)],
) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Expose-Headers: content-range, accept-ranges, content-length\r\n"
    );
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())
}

fn handle_media_connection(mut stream: TcpStream) -> std::io::Result<()> {
    stream.set_read_timeout(Some(std::time::Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(std::time::Duration::from_secs(30)))?;
    let reader_stream = stream.try_clone()?;
    let mut reader = BufReader::new(reader_stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("").to_string();
    let mut range_header: Option<String> = None;
    loop {
        let mut header = String::new();
        let read = reader.read_line(&mut header)?;
        if read == 0 || header == "\r\n" || header == "\n" {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.trim().eq_ignore_ascii_case("range") {
                range_header = Some(value.trim().to_string());
            }
        }
        if header.len() > 16 * 1024 {
            break;
        }
    }
    if method != "GET" && method != "HEAD" {
        write_media_headers(
            &mut stream,
            "405 Method Not Allowed",
            &[("Content-Length", "0".to_string())],
        )?;
        return Ok(());
    }
    let path_part = target.split('?').next().unwrap_or("");
    let Some(encoded) = path_part.strip_prefix("/media/") else {
        write_media_headers(
            &mut stream,
            "404 Not Found",
            &[("Content-Length", "0".to_string())],
        )?;
        return Ok(());
    };
    let decoded = percent_decode_path(encoded);
    let canonical = match fs::canonicalize(&decoded) {
        Ok(path) if path.is_file() => path,
        _ => {
            write_media_headers(
                &mut stream,
                "404 Not Found",
                &[("Content-Length", "0".to_string())],
            )?;
            return Ok(());
        }
    };
    if !media_path_allowed(&canonical) {
        write_media_headers(
            &mut stream,
            "403 Forbidden",
            &[("Content-Length", "0".to_string())],
        )?;
        return Ok(());
    }
    let len = fs::metadata(&canonical)?.len();
    let mime = media_mime_type(&canonical);
    let range = match range_header.as_deref() {
        Some(header) => match parse_http_range(header, len) {
            Some(range) => Some(range),
            None => {
                write_media_headers(
                    &mut stream,
                    "416 Range Not Satisfiable",
                    &[
                        ("Content-Range", format!("bytes */{len}")),
                        ("Content-Length", "0".to_string()),
                    ],
                )?;
                return Ok(());
            }
        },
        None => None,
    };
    let (start, end, status) = match range {
        Some((start, end)) => (start, end, "206 Partial Content"),
        None => (0, len.saturating_sub(1), "200 OK"),
    };
    let count = if len == 0 { 0 } else { end - start + 1 };
    let mut headers: Vec<(&str, String)> = vec![
        ("Content-Type", mime.to_string()),
        ("Accept-Ranges", "bytes".to_string()),
        ("Content-Length", count.to_string()),
    ];
    if range.is_some() {
        headers.push(("Content-Range", format!("bytes {start}-{end}/{len}")));
    }
    write_media_headers(&mut stream, status, &headers)?;
    if method == "HEAD" || count == 0 {
        return Ok(());
    }
    let mut file = fs::File::open(&canonical)?;
    if range.is_some() {
        file.seek(SeekFrom::Start(start))?;
    }
    let mut limited = file.take(count);
    let _ = std::io::copy(&mut limited, &mut stream);
    Ok(())
}

fn cache_dir(app: &AppHandle, subdir: &str) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join(subdir);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

/// Archivos generados que un proyecto guardado puede usar: van con los datos de
/// la app, no en la caché, para que limpiarla no rompa proyectos.
fn generated_dir(app: &AppHandle, subdir: &str) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("generados")
        .join(subdir);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn artifact_key(path: &str, extra: &str) -> Result<String, String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut hasher);
    metadata.len().hash(&mut hasher);
    if let Ok(modified) = metadata.modified()
        && let Ok(duration) = modified.duration_since(UNIX_EPOCH)
    {
        duration.as_secs().hash(&mut hasher);
        duration.subsec_nanos().hash(&mut hasher);
    }
    extra.hash(&mut hasher);
    Ok(format!("{:016x}", hasher.finish()))
}

fn stabilization_trf_cache_path(
    app: &AppHandle,
    request: &StabilizationRequest,
) -> Result<PathBuf, String> {
    let directory = cache_dir(app, "stabilize")?;
    let key = artifact_key(
        &request.input,
        &format!(
            "{}:{:.3}:{:.3}:{}",
            vc_core::STABILIZATION_CACHE_VERSION,
            request.start_sec,
            request.duration_sec,
            request.geometry.analysis_key()
        ),
    )?;
    Ok(directory.join(format!("{key}.trf")))
}

/// Qué se analiza y a qué tamaño.
#[derive(Clone)]
struct StabilizationRequest {
    input: String,
    start_sec: f64,
    duration_sec: f64,
    geometry: StabilizationGeometry,
}

/// Con qué FFmpeg y qué recursos se puede estabilizar.
#[derive(Clone)]
struct StabilizationTools {
    ffmpeg: String,
    has_vidstab: bool,
    has_deshake: bool,
    /// Dispositivo para decodificar y reducir en la GPU durante el análisis.
    vaapi_device: Option<String>,
}

impl StabilizationTools {
    fn new(catalog: &EncoderCatalog, preference: EncoderPreference) -> Self {
        let has_vaapi = catalog
            .encoders
            .iter()
            .any(|encoder| encoder.available && encoder.kind == EncoderKind::Vaapi);
        Self {
            ffmpeg: catalog.ffmpeg_path.clone(),
            has_vidstab: catalog.has_vidstab,
            has_deshake: catalog.has_deshake,
            vaapi_device: (has_vaapi && preference != EncoderPreference::Software)
                .then(vc_core::hardware::vaapi_device)
                .flatten(),
        }
    }
}

const STABILIZATION_CACHE_LIMIT: u64 = 500 * 1024 * 1024;
/// Margen para no borrar un análisis que otro trabajo puede estar leyendo.
const STABILIZATION_CACHE_MIN_AGE: Duration = Duration::from_secs(12 * 60 * 60);

/// Borra los `.trf` más antiguos hasta volver al límite. Los usados hace poco
/// se conservan siempre.
fn prune_stabilization_cache(directory: &Path, limit: u64, min_age: Duration) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    let mut files: Vec<(SystemTime, u64, PathBuf)> = entries
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|value| value == "trf"))
        .filter_map(|entry| {
            let metadata = entry.metadata().ok()?;
            Some((metadata.modified().ok()?, metadata.len(), entry.path()))
        })
        .collect();
    let mut total: u64 = files.iter().map(|file| file.1).sum();
    files.sort_by_key(|file| file.0);
    for (modified, size, path) in files {
        if total <= limit {
            break;
        }
        let old_enough = modified.elapsed().is_ok_and(|age| age >= min_age);
        if old_enough && fs::remove_file(&path).is_ok() {
            total -= size;
        }
    }
}

/// Marca un análisis como recién usado para que la limpieza lo respete.
fn touch_trf(path: &Path) {
    if let Ok(file) = fs::File::options().append(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

fn ensure_analysis_range(start_sec: f64, duration_sec: f64) -> Result<(), String> {
    if !start_sec.is_finite() || start_sec < 0.0 {
        return Err("El inicio del rango para estabilizar no es válido.".to_string());
    }
    if !duration_sec.is_finite() || duration_sec <= 0.0 {
        return Err("La duración del rango para estabilizar no es válida.".to_string());
    }
    Ok(())
}

fn trf_file_ready(path: &Path) -> bool {
    fs::metadata(path).map(|meta| meta.len() > 16).unwrap_or(false)
}

fn stabilization_temp_trf(trf: &Path, suffix: &str) -> PathBuf {
    let name = trf
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("transforms.trf");
    let safe: String = suffix
        .chars()
        .filter(|value| value.is_ascii_alphanumeric() || *value == '-')
        .collect();
    trf.with_file_name(format!("{name}.{safe}.tmp"))
}

/// Devuelve el `.trf` del rango pedido, desde la caché o analizando el video.
/// Si la GPU no puede con el análisis, se repite por CPU.
fn ensure_stabilization_trf(
    app: &AppHandle,
    request: &StabilizationRequest,
    tools: &StabilizationTools,
    suffix: &str,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
    on_start: &dyn Fn(),
    on_progress: &dyn Fn(EncodeProgress),
) -> Result<PathBuf, JobError> {
    ensure_analysis_range(request.start_sec, request.duration_sec).map_err(JobError::Failed)?;
    let trf = stabilization_trf_cache_path(app, request).map_err(JobError::Failed)?;
    if trf_file_ready(&trf) {
        touch_trf(&trf);
        return Ok(trf);
    }
    if cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }
    if let Some(directory) = trf.parent() {
        prune_stabilization_cache(
            directory,
            STABILIZATION_CACHE_LIMIT,
            STABILIZATION_CACHE_MIN_AGE,
        );
    }
    on_start();
    let temporary = stabilization_temp_trf(&trf, suffix);
    let run = |device: Option<&str>| {
        let _ = fs::remove_file(&temporary);
        let result = run_stabilization_detect(
            request,
            device,
            &temporary,
            &tools.ffmpeg,
            cancelled,
            pid_slot,
            on_progress,
        );
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result
    };
    match tools.vaapi_device.as_deref() {
        Some(device) => match run(Some(device)) {
            Err(JobError::Failed(_)) => run(None),
            other => other,
        },
        None => run(None),
    }?;
    fs::rename(&temporary, &trf).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        JobError::Failed(format!(
            "No se pudo guardar el análisis de estabilización en caché: {error}"
        ))
    })?;
    Ok(trf)
}

fn run_stabilization_detect(
    request: &StabilizationRequest,
    vaapi_device: Option<&str>,
    temporary: &Path,
    ffmpeg: &str,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
    on_progress: &dyn Fn(EncodeProgress),
) -> Result<(), JobError> {
    let args = build_vidstab_detect_args(
        &request.input,
        &request.geometry,
        vaapi_device,
        request.start_sec,
        request.duration_sec,
        temporary,
    );
    let mut child = Command::new(ffmpeg)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            JobError::Failed(format!(
                "No se pudo ejecutar FFmpeg para analizar la vibración: {error}"
            ))
        })?;
    *pid_slot.lock().unwrap() = Some(child.id());

    let stderr = child.stderr.take();
    let tail = Arc::new(Mutex::new(Vec::<String>::new()));
    let tail_clone = tail.clone();
    let stderr_thread = thread::spawn(move || {
        if let Some(stderr) = stderr {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let mut lines = tail_clone.lock().unwrap();
                if lines.len() >= 80 {
                    lines.remove(0);
                }
                lines.push(line);
            }
        }
    });

    let mut parser = vc_core::ProgressParser::new(request.duration_sec);
    let mut last_emit = Instant::now();
    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if cancelled.load(Ordering::SeqCst) {
                let _ = child.kill();
                break;
            }
            let progress = parser.feed(&line).clone();
            if line.starts_with("progress=") && last_emit.elapsed().as_millis() >= 250 {
                on_progress(progress);
                last_emit = Instant::now();
            }
        }
    }

    let status = child.wait().map_err(|error| {
        JobError::Failed(format!(
            "Error esperando el análisis de estabilización: {error}"
        ))
    });
    let _ = stderr_thread.join();
    *pid_slot.lock().unwrap() = None;
    let status = status?;
    if cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }
    if !status.success() {
        let lines = tail.lock().unwrap().clone();
        return Err(JobError::Failed(if lines.is_empty() {
            "FFmpeg no pudo analizar la vibración del video.".to_string()
        } else {
            lines.join("\n")
        }));
    }
    if !trf_file_ready(temporary) {
        return Err(JobError::Failed(
            "FFmpeg no generó el archivo de transformaciones de estabilización.".to_string(),
        ));
    }
    Ok(())
}

/// Adapta el análisis al tamaño de transformación y lo guarda junto al original.
fn trf_for_transform(
    trf: &Path,
    geometry: &StabilizationGeometry,
    suffix: &str,
) -> Result<PathBuf, JobError> {
    if geometry.transform == geometry.analysis {
        return Ok(trf.to_path_buf());
    }
    let stem = trf
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("transforms");
    let target = trf.with_file_name(format!(
        "{stem}-{}x{}.trf",
        geometry.transform.0, geometry.transform.1
    ));
    if trf_file_ready(&target) {
        touch_trf(&target);
        return Ok(target);
    }
    let failed = |error: std::io::Error| {
        JobError::Failed(format!("No se pudo adaptar el análisis de estabilización: {error}"))
    };
    let raw = fs::read(trf).map_err(failed)?;
    let scaled = vc_core::scale_trf(&raw, geometry.trf_scale()).ok_or_else(|| {
        JobError::Failed("El análisis de estabilización tiene un formato desconocido.".to_string())
    })?;
    let temporary = stabilization_temp_trf(&target, suffix);
    fs::write(&temporary, scaled)
        .and_then(|()| fs::rename(&temporary, &target))
        .map_err(|error| {
            let _ = fs::remove_file(&temporary);
            failed(error)
        })?;
    Ok(target)
}

#[allow(clippy::too_many_arguments)]
fn prepare_stabilization_filter(
    app: &AppHandle,
    job_id: &str,
    request: &StabilizationRequest,
    settings: &StabilizationSettings,
    tools: &StabilizationTools,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
    progress_event: &str,
    note_event: &str,
    analyzing_message: &str,
) -> Result<Option<ClipStabilization>, JobError> {
    let Some(engine) =
        resolve_stabilization_engine(settings, tools.has_vidstab, tools.has_deshake)
            .map_err(|error| JobError::Failed(error.to_string()))?
    else {
        return Ok(None);
    };
    let filter = match engine {
        StabilizationEngine::Deshake => build_deshake_filter(settings),
        StabilizationEngine::Vidstab => {
            let trf = ensure_stabilization_trf(
                app,
                request,
                tools,
                job_id,
                cancelled,
                pid_slot,
                &|| {
                    let _ = app.emit(
                        note_event,
                        serde_json::json!({ "jobId": job_id, "message": analyzing_message }),
                    );
                },
                &|progress| {
                    let _ = app.emit(
                        progress_event,
                        ProgressPayload {
                            job_id: job_id.to_string(),
                            progress,
                        },
                    );
                },
            )?;
            let trf = trf_for_transform(&trf, &request.geometry, job_id)?;
            build_vidstab_transform_filter(&trf, settings, &request.geometry)
        }
    };
    let _ = app.emit(
        note_event,
        serde_json::json!({
            "jobId": job_id,
            "message": format!(
                "Estabilización: {} ({}).",
                engine.label(),
                settings.preset.label()
            )
        }),
    );
    Ok(Some(ClipStabilization {
        source_filter: request.geometry.source_filter(),
        filter,
    }))
}

#[allow(clippy::too_many_arguments)]
fn prepare_editor_stabilization_filters(
    app: &AppHandle,
    job_id: &str,
    project: &EditorProject,
    tools: &StabilizationTools,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<HashMap<String, ClipStabilization>, JobError> {
    let mut filters = HashMap::new();
    for clip in &project.clips {
        if !clip.stabilization.is_active() {
            continue;
        }
        if project
            .video_tracks
            .iter()
            .find(|track| track.id == clip.track_id)
            .map(|track| track.hidden)
            .unwrap_or(false)
        {
            continue;
        }
        let Some(asset) = project.assets.iter().find(|asset| asset.id == clip.asset_id) else {
            return Err(JobError::Failed(format!(
                "El clip {} apunta a un archivo que no está en el proyecto.",
                clip.id
            )));
        };
        if asset.kind != EditorAssetKind::Video {
            continue;
        }
        let info =
            probe_media_core(&asset.path).map_err(|error| JobError::Failed(error.to_string()))?;
        let request = StabilizationRequest {
            input: asset.path.clone(),
            start_sec: clip.trim_start_sec,
            duration_sec: (clip.trim_end_sec - clip.trim_start_sec).max(0.01),
            geometry: clip_stabilization_geometry(
                project,
                clip,
                info.display_width,
                info.display_height,
                info.video.fps,
            )
            .with_full_range(info.is_full_range_sdr()),
        };
        let asset_name = Path::new(&asset.path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("clip");
        let analyzing = format!("Analizando estabilización de {asset_name}…");
        let filter = prepare_stabilization_filter(
            app,
            job_id,
            &request,
            &clip.stabilization,
            tools,
            cancelled,
            pid_slot,
            "editor-progress",
            "editor-note",
            &analyzing,
        )?;
        if let Some(filter) = filter {
            filters.insert(clip.id.clone(), filter);
        }
    }
    Ok(filters)
}

/// Borra los archivos temporales al salir, también si falla o se cancela.
#[derive(Default)]
struct TempFiles(Vec<PathBuf>);

impl Drop for TempFiles {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

/// Dibuja las capas de seguimiento de cada clip visible antes de exportar.
fn prepare_editor_tracking_layers(
    app: &AppHandle,
    job_id: &str,
    project: &EditorProject,
    ffmpeg: &str,
    temporary: &mut TempFiles,
    cancelled: &Arc<AtomicBool>,
) -> Result<TrackingLayers, JobError> {
    let mut layers = TrackingLayers::default();
    for (clip_index, clip) in project.clips.iter().enumerate() {
        let hidden = project
            .video_tracks
            .iter()
            .any(|track| track.id == clip.track_id && track.hidden);
        if hidden
            || !clip
                .trackers
                .iter()
                .any(|tracker| tracker.draws_between(clip.trim_start_sec, clip.trim_end_sec))
        {
            continue;
        }
        let Some(asset) = project
            .assets
            .iter()
            .find(|asset| asset.id == clip.asset_id && asset.kind == EditorAssetKind::Video)
        else {
            continue;
        };
        let info =
            probe_media_core(&asset.path).map_err(|error| JobError::Failed(error.to_string()))?;
        let stem = format!(
            "vc-track-{}-{}-{clip_index}",
            std::process::id(),
            sanitize_file_stem(job_id)
        );
        let path_for = |layer: usize| std::env::temp_dir().join(format!("{stem}-{layer}.mkv"));
        temporary
            .0
            .extend((0..clip.trackers.len()).map(path_for));
        let asset_name = Path::new(&asset.path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("clip");
        let mut last_percent = -1;
        let rendered = render_clip_layers(
            ffmpeg,
            clip,
            &project.assets,
            LayerSource {
                width: info.display_width,
                height: info.display_height,
                fps: info.video.fps,
            },
            &path_for,
            &|| cancelled.load(Ordering::SeqCst),
            &mut |done| {
                let percent = (done * 20.0) as i32 * 5;
                if percent != last_percent {
                    last_percent = percent;
                    let _ = app.emit(
                        "editor-note",
                        serde_json::json!({
                            "jobId": job_id,
                            "message": format!(
                                "Preparando seguimiento de {asset_name}… {percent} %"
                            ),
                        }),
                    );
                }
            },
        );
        if cancelled.load(Ordering::SeqCst) {
            return Err(JobError::Cancelled);
        }
        let rendered = rendered.map_err(|error| JobError::Failed(error.to_string()))?;
        layers.clips.insert(clip.id.clone(), rendered);
    }
    for (index, graphic) in project.graphics.iter().enumerate() {
        let needs_layer = !graphic.anchor_path.is_empty()
            || vc_core::has_enabled_animation(graphic)
            || graphic.rotation.abs() > 0.0005;
        if graphic.kind == EditorGraphicKind::Progress || !needs_layer {
            continue;
        }
        let stem = format!(
            "vc-anchor-{}-{}-{index}",
            std::process::id(),
            sanitize_file_stem(job_id)
        );
        let layer_path = std::env::temp_dir().join(format!("{stem}.mkv"));
        let svg_path = std::env::temp_dir().join(format!("{stem}.svg"));
        temporary.0.extend([layer_path.clone(), svg_path.clone()]);
        let failed = |error: vc_core::Error| JobError::Failed(error.to_string());
        let raster =
            match graphic_svg(graphic, project.canvas.width, project.canvas.height)
                .map_err(failed)?
            {
                Some(svg) => {
                    fs::write(&svg_path, svg)
                        .map_err(|error| JobError::Failed(error.to_string()))?;
                    svg_path
                }
                None => match graphic.asset_path.as_deref().map(str::trim) {
                    Some(path) if !path.is_empty() => PathBuf::from(path),
                    _ => continue,
                },
            };
        let rendered = render_anchored_graphic(
            ffmpeg,
            graphic,
            &raster,
            &project.canvas,
            editor_duration(project),
            layer_path,
            &|| cancelled.load(Ordering::SeqCst),
            &mut |_| {},
        );
        if cancelled.load(Ordering::SeqCst) {
            return Err(JobError::Cancelled);
        }
        if let Some(layer) = rendered.map_err(failed)? {
            layers.graphics.insert(graphic.id.clone(), layer);
        }
    }
    Ok(layers)
}

#[tauri::command]
async fn analyze_stabilization(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    start_sec: f64,
    duration_sec: f64,
) -> Result<StabilizationAnalysis, String> {
    let catalog = catalog_for(state.inner())?;
    if !catalog.has_vidstab {
        return Err(
            "Este FFmpeg no incluye vidstab: no se puede analizar la vibración; se usará deshake si está disponible."
                .to_string(),
        );
    }
    let tools = StabilizationTools::new(
        &catalog,
        state.settings.lock().unwrap().encoder_preference,
    );
    tauri::async_runtime::spawn_blocking(move || {
        let info = probe_media_core(&path).map_err(|error| error.to_string())?;
        // 60 fps es el máximo de los destinos: así la exportación reutiliza el análisis.
        let geometry = StabilizationGeometry::new(
            info.display_width,
            info.display_height,
            info.video.fps,
            1.0,
            Some((60.0, "60")),
        );
        let height = Some(geometry.analysis.1 as f64);
        let request = StabilizationRequest {
            input: path,
            start_sec,
            duration_sec,
            geometry,
        };
        let trf = ensure_stabilization_trf(
            &app,
            &request,
            &tools,
            &format!("analysis-{}", std::process::id()),
            &Arc::new(AtomicBool::new(false)),
            &Arc::new(Mutex::new(None)),
            &|| {},
            &|_| {},
        )
        .map_err(|error| match error {
            JobError::Failed(message) => message,
            JobError::Cancelled => "Análisis cancelado.".to_string(),
        })?;
        let raw = fs::read(&trf)
            .map_err(|error| format!("No se pudo leer el análisis de vibración: {error}"))?;
        Ok(analyze_trf_bytes(&raw, duration_sec, height))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn read_json_cache<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_json_cache<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let raw = serde_json::to_string(value).map_err(|error| error.to_string())?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, raw).map_err(|error| error.to_string())?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(temporary, path).map_err(|error| error.to_string())
}

/// Estado de las herramientas de IA local.
#[tauri::command]
fn ai_tools_status() -> Vec<vc_core::quality::ai::AiToolStatus> {
    vc_core::quality::ai::ai_status()
}

/// Estado de las herramientas ligeras descargables (modelos y binarios).
#[tauri::command]
fn tools_status() -> Vec<vc_core::tools::ToolStatus> {
    vc_core::tools::status()
}

/// Ejecuta un paso de instalación con avance y cancelación. Va en su propio
/// grupo de procesos para detener también a los hijos (p. ej. pip).
fn run_install_step(
    step: &vc_core::tools::InstallStep,
    cancelled: &AtomicBool,
    on_progress: &mut dyn FnMut(Option<f64>),
) -> vc_core::Result<()> {
    let failure = |message: String| vc_core::Error::Other(message);
    on_progress(step.download.as_ref().map(|_| 0.0));
    let mut command = Command::new(step.program);
    command
        .args(&step.args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|error| failure(format!("{}: {error}", step.program)))?;
    let mut stderr = child.stderr.take();
    let errors = thread::spawn(move || {
        let mut output = Vec::new();
        if let Some(stderr) = stderr.as_mut() {
            let _ = stderr.read_to_end(&mut output);
        }
        String::from_utf8_lossy(&output).trim().to_string()
    });
    let status = loop {
        if cancelled.load(Ordering::SeqCst) {
            #[cfg(unix)]
            // SAFETY: el grupo es el del proceso recién lanzado, aún sin recoger.
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.kill();
            let _ = child.wait();
            return Err(failure("Instalación cancelada.".to_string()));
        }
        if let Some(status) = child.try_wait().map_err(|error| failure(error.to_string()))? {
            break status;
        }
        if let Some((path, bytes)) = &step.download {
            let done = fs::metadata(path).map(|value| value.len()).unwrap_or(0);
            on_progress(Some((done as f64 / (*bytes).max(1) as f64).min(1.0)));
        }
        thread::sleep(Duration::from_millis(150));
    };
    if status.success() {
        return Ok(());
    }
    // La última línea de curl y pip es la que explica el fallo.
    let detail = errors.join().unwrap_or_default();
    let last = detail.lines().last().unwrap_or("").trim();
    Err(failure(if last.is_empty() {
        format!("{} no pudo terminar.", step.program)
    } else {
        truncate_error(last, 240)
    }))
}

/// Instala con `install`, emitiendo `tools-progress`. Se cancela con
/// `cancel_encode(job_id)`.
async fn install_with_progress<T: Serialize + Copy + Send + 'static>(
    app: AppHandle,
    job_id: String,
    tool: T,
    install: fn(
        T,
        &mut dyn FnMut(&vc_core::tools::InstallStep) -> vc_core::Result<()>,
    ) -> vc_core::Result<PathBuf>,
) -> Result<String, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    app.state::<AppState>().jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: Arc::new(Mutex::new(None)),
            cancelled: cancelled.clone(),
        },
    );
    let worker_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        install(tool, &mut |step| {
            run_install_step(step, &cancelled, &mut |progress| {
                let _ = worker_app.emit(
                    "tools-progress",
                    serde_json::json!({
                        "tool": tool,
                        "message": step.message,
                        "progress": progress,
                    }),
                );
            })
        })
    })
    .await;
    app.state::<AppState>().jobs.lock().unwrap().remove(&job_id);
    result
        .map_err(|error| error.to_string())?
        .map(|path| path.to_string_lossy().to_string())
        .map_err(|error| error.to_string())
}

/// Descarga e instala una herramienta verificada con SHA-256.
#[tauri::command]
async fn tools_install(
    app: AppHandle,
    job_id: String,
    tool: vc_core::tools::Tool,
) -> Result<String, String> {
    install_with_progress(app, job_id, tool, vc_core::tools::install_package).await
}

#[tauri::command]
async fn tools_uninstall(tool: vc_core::tools::Tool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || vc_core::tools::uninstall(tool))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

/// Descarga e instala una herramienta de IA para GPU.
#[tauri::command]
async fn ai_install(
    app: AppHandle,
    job_id: String,
    tool: vc_core::quality::ai::AiTool,
) -> Result<String, String> {
    install_with_progress(app, job_id, tool, vc_core::quality::ai::install_package).await
}

#[tauri::command]
async fn ai_uninstall(tool: vc_core::quality::ai::AiTool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        vc_core::quality::ai::models::uninstall(tool)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn suggest_auto_color(
    app: AppHandle,
    path: String,
    start_sec: f64,
    duration_sec: f64,
) -> Result<AutoColorSuggestion, String> {
    tauri::async_runtime::spawn_blocking(move || {
        suggest_auto_color_blocking(&app, &path, start_sec, duration_sec)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn suggest_auto_color_blocking(
    app: &AppHandle,
    path: &str,
    start_sec: f64,
    duration_sec: f64,
) -> Result<AutoColorSuggestion, String> {
    let directory = cache_dir(app, "analysis")?;
    let key = artifact_key(
        path,
        &format!("auto-color-v1:{start_sec:.3}:{duration_sec:.3}"),
    )?;
    let cache_path = directory.join(format!("{key}.json"));
    if let Some(cached) = read_json_cache::<AutoColorSuggestion>(&cache_path) {
        return Ok(cached);
    }
    let suggestion = analyze_auto_color_core(path, start_sec, duration_sec)
        .map_err(|error| error.to_string())?;
    let _ = write_json_cache(&cache_path, &suggestion);
    Ok(suggestion)
}

/// Trabajo de un clip en curso: se cancela con `cancel_encode` y avisa del
/// avance con `clip-job-progress`.
#[derive(Clone)]
struct ClipJob {
    app: AppHandle,
    id: String,
    cancelled: Arc<AtomicBool>,
    pid: Arc<Mutex<Option<u32>>>,
}

impl ClipJob {
    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Informa del avance (0–1) dentro de `from..to`, sin saturar la interfaz.
    fn reporter(&self, from: f64, to: f64) -> impl FnMut(f64) + use<> {
        let job = self.clone();
        let mut last: Option<Instant> = None;
        move |progress| {
            if last.is_some_and(|time| time.elapsed() < Duration::from_millis(120)) {
                return;
            }
            last = Some(Instant::now());
            let _ = job.app.emit(
                "clip-job-progress",
                serde_json::json!({
                    "jobId": job.id,
                    "progress": from + (to - from) * progress.clamp(0.0, 1.0),
                }),
            );
        }
    }
}

const CLIP_JOB_CANCELLED: &str = "Trabajo cancelado.";

fn clip_job_error(error: vc_core::Error) -> String {
    match error {
        vc_core::Error::Cancelled => CLIP_JOB_CANCELLED.to_string(),
        other => truncate_error(&other.to_string(), 400),
    }
}

async fn run_clip_job<T: Send + 'static>(
    app: AppHandle,
    job_id: String,
    work: impl FnOnce(ClipJob) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let job = ClipJob {
        app: app.clone(),
        id: job_id.clone(),
        cancelled: Arc::new(AtomicBool::new(false)),
        pid: Arc::new(Mutex::new(None)),
    };
    app.state::<AppState>().jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: job.pid.clone(),
            cancelled: job.cancelled.clone(),
        },
    );
    let result = tauri::async_runtime::spawn_blocking(move || work(job)).await;
    app.state::<AppState>().jobs.lock().unwrap().remove(&job_id);
    result.map_err(|error| error.to_string())?
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StemsPayload {
    vocals_path: String,
    instrumental_path: String,
    note: String,
}

/// Separa voz e instrumental por matriz estéreo (mid/side) a WAV 48 kHz.
#[tauri::command]
async fn separate_stems(
    app: AppHandle,
    job_id: String,
    input: String,
    start_sec: f64,
    duration_sec: f64,
) -> Result<StemsPayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !Path::new(&input).is_file() {
            return Err("El archivo de audio ya no existe.".to_string());
        }
        let base = app
            .path()
            .app_data_dir()
            .or_else(|_| app.path().app_cache_dir())
            .map_err(|error| error.to_string())?
            .join("stems");
        fs::create_dir_all(&base).map_err(|error| error.to_string())?;
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_millis())
            .unwrap_or(0);
        let stem = format!("{}-{}", sanitize_file_stem(&job_id), stamp);
        let vocals = base.join(format!("{stem}-voz.wav"));
        let instrumental = base.join(format!("{stem}-instrumental.wav"));
        vc_core::separate_stems(
            &input,
            start_sec,
            duration_sec,
            &vocals,
            &instrumental,
        )
        .map_err(|error| error.to_string())?;
        Ok(StemsPayload {
            vocals_path: vocals.to_string_lossy().to_string(),
            instrumental_path: instrumental.to_string_lossy().to_string(),
            note: "Separación estéreo (voz central e instrumental). Funciona mejor con voz centrada y audio estéreo.".to_string(),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Análisis de privacidad: suficiente para no perder una cara que pasa rápido.
const PRIVACY_FPS: f64 = 8.0;
const REFRAME_FACE_FPS: f64 = 4.0;
/// Las caras lejanas necesitan resolución: en un 4K real, a 960 se encontraba
/// una cuarta parte de lo que se encuentra a 1920.
const PRIVACY_LONG_SIDE: u32 = 1920;
const REFRAME_LONG_SIDE: u32 = 960;

/// Se borra al terminar, también si el trabajo falla o se cancela.
struct TemporaryFile(Option<PathBuf>);

impl Drop for TemporaryFile {
    fn drop(&mut self) {
        if let Some(path) = &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

/// Zonas que cubren las caras y matrículas de un tramo.
#[tauri::command]
async fn detect_privacy_zones(
    app: AppHandle,
    job_id: String,
    path: String,
    start_sec: f64,
    duration_sec: f64,
) -> Result<Vec<vc_core::PrivacyZone>, String> {
    run_clip_job(app, job_id, move |job| {
        let info = probe_media_core(&path).map_err(|error| error.to_string())?;
        let proxy = TemporaryFile(
            (info.display_width.max(info.display_height) > PRIVACY_LONG_SIDE)
                .then(|| cache_dir(&job.app, "vision"))
                .transpose()?
                .map(|dir| dir.join(format!("{}.mkv", sanitize_file_stem(&job.id)))),
        );
        // La copia empieza en 0; el original, en su propio tiempo.
        let (follow_path, offset) = match &proxy.0 {
            Some(file) => (file.to_string_lossy().to_string(), start_sec),
            None => (path.clone(), 0.0),
        };
        let request = vc_core::VisionRequest {
            proxy: proxy.0.as_deref(),
            path: &path,
            start_sec,
            duration_sec,
            fps: PRIVACY_FPS,
            long_side: PRIVACY_LONG_SIDE,
            plates: true,
        };
        let cancelled = || job.is_cancelled();
        let frames =
            vc_core::vision::detect(&request, &info, &cancelled, &mut job.reporter(0.0, 0.8))
                .map_err(clip_job_error)?;
        let mut report = job.reporter(0.8, 1.0);
        let mut done = 0.0;
        let mut zones = vc_core::find_privacy_zones(
            &frames,
            start_sec,
            start_sec + duration_sec,
            PRIVACY_FPS,
            &mut |area, from_sec, to_sec| {
                // El número de seguimientos no se sabe antes: el avance frena
                // al acercarse al final.
                done += 1.0;
                report(done / (done + 6.0));
                if job.is_cancelled() {
                    return Vec::new();
                }
                let (left, top) = (area.x, area.y);
                let (right, bottom) = (area.x + area.w, area.y + area.h);
                let request = TrackRequest {
                    path: follow_path.clone(),
                    outline: vec![[left, top], [right, top], [right, bottom], [left, bottom]],
                    quad: [left, top, right, top, right, bottom, left, bottom],
                    mode: Default::default(),
                    from_sec: from_sec - offset,
                    to_sec: to_sec - offset,
                };
                let mut samples = track_video(&request, &cancelled, &mut |_, _| {})
                    .map(|outcome| outcome.samples)
                    .unwrap_or_default();
                for sample in &mut samples {
                    sample.time_sec += offset;
                }
                samples
            },
        );
        if job.is_cancelled() {
            return Err(CLIP_JOB_CANCELLED.to_string());
        }
        for zone in &mut zones {
            zone.samples = simplify_samples(&zone.samples, TRACKING_TOLERANCE);
        }
        Ok(zones)
    })
    .await
}

/// Procesa un video mejorando las zonas de rostro detectadas (experimental).
#[tauri::command]
async fn enhance_faces(
    app: AppHandle,
    job_id: String,
    input: String,
    strength: Option<f64>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let source = probe_media_core(&input).map_err(|error| error.to_string())?;
        let runtime = vc_core::vision::VisionRuntime::locate()
            .map_err(|error| error.to_string())?;
        let ffmpeg = vc_core::util::ffmpeg_bin()
            .ok_or_else(|| "FFmpeg no encontrado.".to_string())?;
        let width = (source.display_width.max(2) / 2) * 2;
        let height = (source.display_height.max(2) / 2) * 2;
        let fps = if source.video.fps > 0.0 {
            source.video.fps
        } else {
            30.0
        };
        let base = app
            .path()
            .app_data_dir()
            .or_else(|_| app.path().app_cache_dir())
            .map_err(|error| error.to_string())?
            .join("rostros");
        fs::create_dir_all(&base).map_err(|error| error.to_string())?;
        let output = base.join(format!("{}-caras.mp4", sanitize_file_stem(&job_id)));
        let strength = strength.unwrap_or(0.55).clamp(0.1, 1.0);
        let decode_args = [
            "-hide_banner", "-loglevel", "error", "-i", &input, "-an",
            "-vf", &format!("scale={width}:{height}"),
            "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
        ];
        let mut decode = Command::new(&ffmpeg)
            .args(decode_args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("No se pudo decodificar el video: {error}"))?;
        let decode_stdout = decode.stdout.take().ok_or("FFmpeg no expuso el video.")?;
        let mut worker_child = runtime
            .command(width, height)
            .args(["--mode", "enhance", "--strength", &strength.to_string()])
            .stdin(Stdio::from(decode_stdout))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("No se pudo lanzar el mejorador de rostros: {error}"))?;
        let worker_stdout = worker_child.stdout.take().ok_or("El mejorador no expuso el video.")?;
        let fps_arg = format!("{fps:.6}");
        let encode_args = [
            "-hide_banner", "-loglevel", "error", "-y",
            "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", &format!("{width}x{height}"), "-r", &fps_arg, "-i", "pipe:0",
            "-i", &input,
            "-map", "0:v:0", "-map", "1:a?",
            "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
            "-c:a", "copy", "-shortest",
            &output.to_string_lossy(),
        ];
        let mut encode = Command::new(&ffmpeg)
            .args(encode_args)
            .stdin(Stdio::from(worker_stdout))
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("No se pudo codificar el resultado: {error}"))?;
        let encode_status = encode.wait().map_err(|error| error.to_string())?;
        let worker_output = worker_child.wait_with_output().map_err(|error| error.to_string())?;
        let decode_status = decode.wait().map_err(|error| error.to_string())?;
        if !decode_status.success() || !worker_output.status.success() || !encode_status.success() {
            let _ = fs::remove_file(&output);
            return Err(format!(
                "No se pudo mejorar las caras: {}",
                truncate_error(String::from_utf8_lossy(&worker_output.stderr).trim(), 240)
            ));
        }
        Ok(output.to_string_lossy().to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Lo que cuesta calcular del auto-reframe; el recorrido se planifica aparte
/// porque depende del lienzo.
#[derive(Clone, Serialize, Deserialize)]
struct ReframeObservations {
    faces: Vec<vc_core::VisionFrame>,
    cuts: Vec<f64>,
    fallback: Vec<vc_core::ReframeSample>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReframePayload {
    #[serde(flatten)]
    analysis: ReframeAnalysis,
    faces_found: bool,
    vision_installed: bool,
}

/// Recorrido del encuadre para seguir al sujeto. `view` es la parte de la
/// imagen que cabe en el lienzo.
#[tauri::command]
async fn analyze_reframe(
    app: AppHandle,
    job_id: String,
    path: String,
    start_sec: f64,
    duration_sec: f64,
    view: vc_core::ReframeView,
) -> Result<ReframePayload, String> {
    run_clip_job(app, job_id, move |job| {
        let vision_installed = vc_core::tools::vision_runtime_installed();
        let key = artifact_key(
            &path,
            &format!("reframe-v3:{start_sec:.3}:{duration_sec:.3}:{vision_installed}"),
        )?;
        let cache_path = cache_dir(&job.app, "reframe")?.join(format!("{key}.json"));
        let observed = match read_json_cache::<ReframeObservations>(&cache_path) {
            Some(cached) => cached,
            None => {
                let observed =
                    observe_reframe(&job, &path, start_sec, duration_sec, vision_installed)?;
                let _ = write_json_cache(&cache_path, &observed);
                observed
            }
        };
        Ok(ReframePayload {
            analysis: vc_core::plan_reframe(
                &observed.faces,
                start_sec,
                &observed.fallback,
                &observed.cuts,
                duration_sec,
                view,
            ),
            faces_found: observed.faces.iter().any(|frame| !frame.boxes.is_empty()),
            vision_installed,
        })
    })
    .await
}

fn observe_reframe(
    job: &ClipJob,
    path: &str,
    start_sec: f64,
    duration_sec: f64,
    vision_installed: bool,
) -> Result<ReframeObservations, String> {
    let ffmpeg = vc_core::util::ffmpeg_bin().ok_or_else(|| "FFmpeg no encontrado.".to_string())?;
    let info = probe_media_core(path).map_err(|error| error.to_string())?;
    let (cuts, faces) = thread::scope(|scope| {
        let cuts = scope.spawn(|| {
            let threshold = vc_core::DEFAULT_SCENE_THRESHOLD;
            let args = vc_core::build_scdet_args(path, start_sec, duration_sec, threshold);
            let (_, stderr) =
                run_process_streaming(&ffmpeg, &args, &job.cancelled, &job.pid, |_| {}).map_err(
                    |error| match error {
                        JobError::Cancelled => CLIP_JOB_CANCELLED.to_string(),
                        JobError::Failed(message) => message,
                    },
                )?;
            let scenes = vc_core::finalize_scene_analysis(
                &stderr,
                start_sec,
                duration_sec,
                threshold,
                vc_core::DEFAULT_MIN_SHOT_SEC,
            );
            // Medio fotograma antes: el primero de la toma ya sale encuadrado.
            let half_frame = 0.5 / info.video.fps.max(24.0);
            Ok::<_, String>(
                scenes
                    .cuts
                    .iter()
                    .map(|cut| cut.time_sec - start_sec - half_frame)
                    .collect::<Vec<f64>>(),
            )
        });
        let faces = if vision_installed {
            vc_core::vision::detect(
                &vc_core::VisionRequest {
                    path,
                    start_sec,
                    duration_sec,
                    fps: REFRAME_FACE_FPS,
                    long_side: REFRAME_LONG_SIDE,
                    plates: false,
                    proxy: None,
                },
                &info,
                &|| job.is_cancelled(),
                &mut job.reporter(0.0, 0.95),
            )
            .map_err(clip_job_error)
        } else {
            Ok(Vec::new())
        };
        let cuts = cuts
            .join()
            .unwrap_or_else(|_| Err("Falló el análisis de cortes.".to_string()));
        Ok::<_, String>((cuts?, faces?))
    })?;
    let fallback = if vc_core::reframe_needs_fallback(&faces, start_sec, &cuts, duration_sec) {
        analyze_reframe_core(path, start_sec, duration_sec, &cuts)
            .map_err(|error| error.to_string())?
            .samples
    } else {
        Vec::new()
    };
    if job.is_cancelled() {
        return Err(CLIP_JOB_CANCELLED.to_string());
    }
    Ok(ReframeObservations {
        faces,
        cuts,
        fallback,
    })
}

/// Sigue una zona del video. Cancelable con `cancel_encode`; va emitiendo
/// `tracking-progress` para que la zona se mueva mientras analiza.
#[tauri::command]
async fn track_zone(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
    request: TrackRequest,
) -> Result<TrackOutcome, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    state.jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: Arc::new(Mutex::new(None)),
            cancelled: cancelled.clone(),
        },
    );
    let worker_app = app.clone();
    let worker_job = job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut last_emit = Instant::now();
        let mut outcome = track_video(
            &request,
            &|| cancelled.load(Ordering::SeqCst),
            &mut |sample, progress| {
                if last_emit.elapsed() < Duration::from_millis(120) {
                    return;
                }
                last_emit = Instant::now();
                let _ = worker_app.emit(
                    "tracking-progress",
                    serde_json::json!({
                        "jobId": worker_job,
                        "progress": progress,
                        "sample": sample,
                    }),
                );
            },
        )?;
        outcome.samples = simplify_samples(&outcome.samples, TRACKING_TOLERANCE);
        Ok::<_, vc_core::Error>(outcome)
    })
    .await;
    state.jobs.lock().unwrap().remove(&job_id);
    result
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn capture_frame(
    app: AppHandle,
    path: String,
    time_sec: f64,
    is_hdr: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        capture_frame_blocking(&app, &path, time_sec, is_hdr.unwrap_or(false))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn capture_frame_blocking(
    app: &AppHandle,
    path: &str,
    time_sec: f64,
    is_hdr: bool,
) -> Result<String, String> {
    let directory = generated_dir(app, "fotogramas")?;
    let time = if time_sec.is_finite() {
        time_sec.max(0.0)
    } else {
        0.0
    };
    let key = artifact_key(path, &format!("frame-v1:{time:.3}:{is_hdr}"))?;
    let output = directory.join(format!("{key}.png"));
    if output.is_file()
        && fs::metadata(&output)
            .map(|metadata| metadata.len() > 128)
            .unwrap_or(false)
    {
        return Ok(output.to_string_lossy().to_string());
    }
    let ffmpeg = vc_core::util::ffmpeg_bin().ok_or_else(|| "FFmpeg no encontrado".to_string())?;
    let temporary = directory.join(format!("{key}.part.png"));
    let _ = fs::remove_file(&temporary);
    let mut command = Command::new(&ffmpeg);
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        &format!("{time:.3}"),
        "-i",
        path,
        "-frames:v",
        "1",
    ]);
    if is_hdr {
        command.args([
            "-vf",
            "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=rgb24",
        ]);
    }
    command.args(["-update", "1"]);
    command.arg(&temporary);
    let result = command.output().map_err(|error| error.to_string())?;
    if !result.status.success() || !temporary.is_file() {
        let _ = fs::remove_file(&temporary);
        let message = String::from_utf8_lossy(&result.stderr).trim().to_string();
        return Err(if message.is_empty() {
            "No se pudo capturar el fotograma.".to_string()
        } else {
            message
        });
    }
    let _ = fs::remove_file(&output);
    fs::rename(&temporary, &output).map_err(|error| error.to_string())?;
    Ok(output.to_string_lossy().to_string())
}

#[tauri::command]
async fn analyze_audio_loudness(app: AppHandle, path: String) -> Result<AudioLoudness, String> {
    tauri::async_runtime::spawn_blocking(move || analyze_audio_loudness_blocking(&app, &path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn analyze_studio_clip_loudness(
    app: AppHandle,
    path: String,
    start_sec: f64,
    duration_sec: f64,
    speed: f64,
    fx: AudioFx,
) -> Result<AudioLoudness, String> {
    tauri::async_runtime::spawn_blocking(move || {
        analyze_studio_clip_loudness_blocking(&app, &path, start_sec, duration_sec, speed, &fx)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn analyze_studio_clip_loudness_blocking(
    app: &AppHandle,
    path: &str,
    start_sec: f64,
    duration_sec: f64,
    speed: f64,
    fx: &AudioFx,
) -> Result<AudioLoudness, String> {
    let directory = cache_dir(app, "analysis")?;
    let fx_key = serde_json::to_string(fx).map_err(|error| error.to_string())?;
    let key = artifact_key(
        path,
        &format!(
            "clip-loudness-v1:{start_sec:.3}:{duration_sec:.3}:{speed:.4}:{fx_key}"
        ),
    )?;
    let cache_path = directory.join(format!("{key}.json"));
    if let Some(cached) = read_json_cache::<AudioLoudness>(&cache_path) {
        return Ok(cached);
    }
    let loudness = measure_studio_clip_loudness(path, start_sec, duration_sec, speed, fx)
        .map_err(|error| error.to_string())?;
    let _ = write_json_cache(&cache_path, &loudness);
    Ok(loudness)
}

#[tauri::command]
async fn detect_audio_silences(
    app: AppHandle,
    path: String,
    threshold_db: f64,
    min_silence_sec: f64,
) -> Result<Vec<AudioSilenceRange>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        detect_audio_silences_blocking(&app, &path, threshold_db, min_silence_sec)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn detect_audio_silences_blocking(
    app: &AppHandle,
    path: &str,
    threshold_db: f64,
    min_silence_sec: f64,
) -> Result<Vec<AudioSilenceRange>, String> {
    let directory = cache_dir(app, "analysis")?;
    let key = artifact_key(
        path,
        &format!("silence-v1:{threshold_db:.1}:{min_silence_sec:.2}"),
    )?;
    let cache_path = directory.join(format!("{key}.json"));
    if let Some(cached) = read_json_cache::<Vec<AudioSilenceRange>>(&cache_path) {
        return Ok(cached);
    }
    let ranges = detect_audio_silences_core(path, threshold_db, min_silence_sec)
        .map_err(|error| error.to_string())?;
    let _ = write_json_cache(&cache_path, &ranges);
    Ok(ranges)
}

fn analyze_audio_loudness_blocking(app: &AppHandle, path: &str) -> Result<AudioLoudness, String> {
    let directory = cache_dir(app, "analysis")?;
    let key = artifact_key(path, "loudness-v1")?;
    let cache_path = directory.join(format!("{key}.json"));
    if let Some(cached) = read_json_cache::<AudioLoudness>(&cache_path) {
        return Ok(cached);
    }
    let loudness = measure_loudness(path).map_err(|error| error.to_string())?;
    let _ = write_json_cache(&cache_path, &loudness);
    Ok(loudness)
}

#[tauri::command]
async fn analyze_voice_level(
    app: AppHandle,
    path: String,
    start_sec: Option<f64>,
    duration_sec: Option<f64>,
) -> Result<VoiceLevelAnalysis, String> {
    let start = start_sec.unwrap_or(0.0);
    let duration = duration_sec.unwrap_or(0.0);
    tauri::async_runtime::spawn_blocking(move || {
        analyze_voice_level_blocking(&app, &path, start, duration)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn analyze_voice_level_blocking(
    app: &AppHandle,
    path: &str,
    start: f64,
    duration: f64,
) -> Result<VoiceLevelAnalysis, String> {
    let directory = cache_dir(app, "voice-level")?;
    let key = artifact_key(path, &format!("voice-level-v1:{start:.3}:{duration:.3}"))?;
    let cache_path = directory.join(format!("{key}.json"));
    if let Some(cached) = read_json_cache::<VoiceLevelAnalysis>(&cache_path) {
        return Ok(cached);
    }
    let analysis =
        analyze_voice_level_core(path, start, duration).map_err(|error| error.to_string())?;
    let _ = write_json_cache(&cache_path, &analysis);
    Ok(analysis)
}

#[tauri::command]
async fn generate_audio_waveform(
    app: AppHandle,
    path: String,
    buckets: Option<u32>,
) -> Result<WaveformData, String> {
    let buckets = buckets.unwrap_or(600);
    tauri::async_runtime::spawn_blocking(move || {
        generate_audio_waveform_blocking(&app, &path, buckets)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn generate_audio_waveform_blocking(
    app: &AppHandle,
    path: &str,
    buckets: u32,
) -> Result<WaveformData, String> {
    let buckets = buckets.clamp(64, 2000);
    let directory = cache_dir(app, "waveforms")?;
    let key = artifact_key(path, &format!("waveform-v1:{buckets}"))?;
    let cache_path = directory.join(format!("{key}.json"));
    if let Some(cached) = read_json_cache::<WaveformData>(&cache_path) {
        return Ok(cached);
    }
    let waveform = compute_waveform_peaks(path, buckets).map_err(|error| error.to_string())?;
    let _ = write_json_cache(&cache_path, &waveform);
    Ok(waveform)
}

#[tauri::command]
async fn render_audio_preview(
    app: AppHandle,
    path: String,
    start_sec: f64,
    duration_sec: f64,
    fx: AudioFx,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        render_audio_preview_blocking(&app, &path, start_sec, duration_sec, &fx)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn render_audio_preview_blocking(
    app: &AppHandle,
    path: &str,
    start_sec: f64,
    duration_sec: f64,
    fx: &AudioFx,
) -> Result<String, String> {
    let directory = cache_dir(app, "previews/audio")?;
    let fx_key = serde_json::to_string(fx).map_err(|error| error.to_string())?;
    let key = artifact_key(
        path,
        &format!("audio-preview-v1:{start_sec:.3}:{duration_sec:.3}:{fx_key}"),
    )?;
    let output = directory.join(format!("{key}.wav"));
    if output.is_file()
        && fs::metadata(&output)
            .map(|metadata| metadata.len() > 128)
            .unwrap_or(false)
    {
        return Ok(output.to_string_lossy().to_string());
    }
    let ffmpeg = vc_core::util::ffmpeg_bin().ok_or_else(|| "FFmpeg no encontrado".to_string())?;
    let temporary = directory.join(format!("{key}.part.wav"));
    let _ = fs::remove_file(&temporary);
    let args = build_audio_preview_args(path, start_sec, duration_sec, fx, &temporary);
    let result = Command::new(&ffmpeg)
        .args(&args)
        .output()
        .map_err(|error| error.to_string())?;
    if !result.status.success() || !temporary.is_file() {
        let _ = fs::remove_file(&temporary);
        let message = String::from_utf8_lossy(&result.stderr).trim().to_string();
        return Err(if message.is_empty() {
            "No se pudo generar la vista previa de audio.".to_string()
        } else {
            message
        });
    }
    let _ = fs::remove_file(&output);
    fs::rename(&temporary, &output).map_err(|error| error.to_string())?;
    Ok(output.to_string_lossy().to_string())
}

/// Analiza un video. Si es un proxy de cámara (LRV/LRF) y el original está al
/// lado, devuelve el original: la app nunca convierte desde la copia de baja
/// resolución.
#[tauri::command]
async fn probe_media(path: String) -> Result<MediaInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let resolution = vc_core::resolve_master(&path);
        let mut info = probe_media_core(&resolution.master).map_err(|error| error.to_string())?;
        info.source_note = vc_core::quality::resolution_note(&resolution, Some(&info));
        Ok(info)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Análisis de la fuente para las mejoras automáticas (en caché por archivo).
fn source_profile_for(
    state: &AppState,
    catalog: &EncoderCatalog,
    info: &MediaInfo,
    enhance: &vc_core::quality::EnhanceOptions,
) -> vc_core::quality::SourceProfile {
    let key = format!("{}|{}", info.path, enhance.auto_color);
    if let Some(profile) = state.source_profiles.lock().unwrap().get(&key) {
        return profile.clone();
    }
    let profile = vc_core::quality::analyze_source(
        Path::new(&catalog.ffmpeg_path),
        &info.path,
        info.display_width,
        info.display_height,
        0.0,
        info.duration_sec,
        enhance,
    );
    state
        .source_profiles
        .lock()
        .unwrap()
        .insert(key, profile.clone());
    profile
}

/// Fuente real de una conversión (el original si `input` es un proxy).
fn resolve_input(input: &str) -> String {
    vc_core::resolve_master(input)
        .master
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
async fn probe_audio(path: String) -> Result<AudioFileInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        probe_audio_core(path).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn thumbnail_ffmpeg_candidates(path: &str) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(primary) = vc_core::util::ffmpeg_bin() {
        candidates.push(primary);
    }
    let _ = path;
    if let Some(decoder_ffmpeg) = vc_core::util::ffmpeg_with_decoder("webp_anim")
        && !candidates.contains(&decoder_ffmpeg)
    {
        candidates.push(decoder_ffmpeg);
    }
    candidates
}

#[tauri::command]
async fn generate_thumbnail(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let candidates = thumbnail_ffmpeg_candidates(&path);
        let mut last_error = "FFmpeg no encontrado".to_string();
        for ffmpeg in candidates {
            let result = thumbnail_at(&ffmpeg, &path, "0.5")
                .or_else(|_| thumbnail_at(&ffmpeg, &path, "0"));
            match result {
                Ok(bytes) if !bytes.is_empty() => {
                    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
                    return Ok(format!("data:image/jpeg;base64,{encoded}"));
                }
                Ok(_) => {}
                Err(error) => last_error = error,
            }
        }
        Err(format!("No se pudo generar la miniatura: {last_error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn generate_image_thumbnail(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let candidates = thumbnail_ffmpeg_candidates(&path);
        let mut last_error = "FFmpeg no encontrado".to_string();
        for ffmpeg in candidates {
            let output = Command::new(&ffmpeg)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    &path,
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=480:-2:flags=lanczos,format=rgba",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "-",
                ])
                .output();
            match output {
                Ok(output) if output.status.success() && !output.stdout.is_empty() => {
                    let encoded = base64::engine::general_purpose::STANDARD.encode(output.stdout);
                    return Ok(format!("data:image/png;base64,{encoded}"));
                }
                Ok(output) => {
                    let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
                    if !message.is_empty() {
                        last_error = message;
                    }
                }
                Err(error) => last_error = error.to_string(),
            }
        }
        Err(last_error)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CustomFontInfo {
    family: String,
    data_url: String,
}

#[tauri::command]
async fn load_custom_font(path: String) -> Result<CustomFontInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let family = vc_core::font_family_name(&path).map_err(|error| error.to_string())?;
        let metadata = fs::metadata(&path).map_err(|error| error.to_string())?;
        if metadata.len() > 25 * 1024 * 1024 {
            return Err("La fuente es demasiado grande (máximo 25 MB).".to_string());
        }
        let bytes = fs::read(&path).map_err(|error| error.to_string())?;
        let extension = Path::new(&path)
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        let mime = match extension.as_str() {
            "otf" => "font/otf",
            "ttc" => "font/collection",
            _ => "font/ttf",
        };
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        Ok(CustomFontInfo {
            family,
            data_url: format!("data:{mime};base64,{encoded}"),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Contenido de una LUT `.cube` para aplicarla en la vista previa del Editor.
#[tauri::command]
async fn load_lut(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_lut(Path::new(&path)))
        .await
        .map_err(|error| error.to_string())?
}

fn read_lut(path: &Path) -> Result<String, String> {
    let is_cube = path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("cube"));
    if !is_cube {
        return Err("Solo se admiten LUT .cube.".to_string());
    }
    let metadata = fs::metadata(path)
        .map_err(|error| format!("no se encuentra el archivo ({error})"))?;
    if metadata.len() > 64 * 1024 * 1024 {
        return Err("La LUT es demasiado grande (máximo 64 MB).".to_string());
    }
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Lee un archivo de subtítulos SRT/VTT en UTF-8 (máximo 10 MB).
#[tauri::command]
async fn read_subtitle_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let file = Path::new(&path);
        let extension = file
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        if extension != "srt" && extension != "vtt" {
            return Err("Solo se admiten subtítulos .srt o .vtt.".to_string());
        }
        let metadata = fs::metadata(file).map_err(|error| {
            format!("No se encuentra el archivo de subtítulos: {error}")
        })?;
        if metadata.len() > 10 * 1024 * 1024 {
            return Err("El archivo de subtítulos es demasiado grande (máximo 10 MB).".to_string());
        }
        let bytes = fs::read(file).map_err(|error| error.to_string())?;
        let text = String::from_utf8(bytes)
            .map_err(|_| "El archivo de subtítulos no está en UTF-8 válido.".to_string())?;
        Ok(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Error admitido al descartar muestras: unos 0,4 px en 1080p.
const TRACKING_TOLERANCE: f64 = 0.0002;

fn cleanup_editor_title_files(titles_path: &Path) {
    let _ = fs::remove_file(titles_path);
    let _ = fs::remove_dir_all(editor_titles_fonts_dir(titles_path));
}

fn cleanup_editor_export_files(partial: &Path, titles_path: &Path) {
    cleanup_editor_title_files(titles_path);
    vc_core::cleanup_editor_mux_files(partial);
}

#[tauri::command]
async fn generate_storyboard(path: String, count: Option<u32>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || storyboard_blocking(&path, count.unwrap_or(12)))
        .await
        .map_err(|error| error.to_string())?
}

/// Fotogramas repartidos a lo largo del video para la pista de la timeline.
/// Igual que el storyboard del recorte pero con más cuadros y en caché.
#[tauri::command]
async fn generate_filmstrip(
    app: AppHandle,
    path: String,
    count: Option<u32>,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let count = count.unwrap_or(32).clamp(4, 48);
        let directory = cache_dir(&app, "filmstrips")?;
        let key = artifact_key(&path, &format!("filmstrip-v1:{count}"))?;
        let cache_path = directory.join(format!("{key}.json"));
        if let Some(cached) = read_json_cache::<Vec<String>>(&cache_path)
            && !cached.is_empty()
        {
            return Ok(cached);
        }
        let frames = frames_blocking(&path, count)?;
        let _ = write_json_cache(&cache_path, &frames);
        Ok(frames)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn storyboard_blocking(path: &str, count: u32) -> Result<Vec<String>, String> {
    frames_blocking(path, count.clamp(4, 20))
}

fn frames_blocking(path: &str, count: u32) -> Result<Vec<String>, String> {
    let info = probe_media_core(path).map_err(|error| error.to_string())?;
    if info.duration_sec <= 0.0 {
        return Err("El video no tiene una duración válida.".to_string());
    }

    let ffmpeg = vc_core::util::ffmpeg_bin().ok_or_else(|| "FFmpeg no encontrado".to_string())?;
    let filter = if info.is_hdr {
        "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,scale=160:-2:flags=lanczos"
    } else {
        "scale=160:-2:flags=lanczos"
    };

    let total = count as usize;
    let workers = total.min(4).max(1);
    let next = AtomicUsize::new(0);
    let mut ordered: Vec<Option<String>> = vec![None; total];
    std::thread::scope(|scope| {
        let (sender, receiver) = std::sync::mpsc::channel();
        for _ in 0..workers {
            let sender = sender.clone();
            let ffmpeg = &ffmpeg;
            let next = &next;
            scope.spawn(move || loop {
                let index = next.fetch_add(1, Ordering::Relaxed);
                if index >= total {
                    break;
                }
                let seek = info.duration_sec * (index as f64 + 0.5) / count as f64;
                if let Ok(bytes) =
                    thumbnail_at_filter(ffmpeg, path, &format!("{seek:.3}"), filter)
                {
                    let frame = format!(
                        "data:image/jpeg;base64,{}",
                        base64::engine::general_purpose::STANDARD.encode(bytes)
                    );
                    let _ = sender.send((index, frame));
                }
            });
        }
        drop(sender);
        for (index, frame) in receiver {
            ordered[index] = Some(frame);
        }
    });
    let frames: Vec<String> = ordered.into_iter().flatten().collect();

    if frames.is_empty() {
        return Err("No se pudo generar el filmstrip.".to_string());
    }

    Ok(frames)
}

fn preview_hardware_allowed(state: &AppState) -> bool {
    state.settings.lock().unwrap().encoder_preference != EncoderPreference::Software
}

#[tauri::command]
async fn preview_acceleration(state: State<'_, AppState>) -> Result<PreviewAcceleration, String> {
    let allow_hardware = preview_hardware_allowed(&state);
    let preview_state = state.preview.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let backends = if allow_hardware {
            let mut guard = preview_state.backends.lock().unwrap();
            if guard.is_none() {
                *guard = Some(detect_preview_backends(true));
            }
            guard.clone().unwrap_or_default()
        } else {
            vec![software_preview_backend()]
        };
        Ok::<PreviewAcceleration, String>(preview_acceleration_summary(&backends))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn generate_preview_proxy(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    max_height: Option<u32>,
) -> Result<String, String> {
    let allow_hardware = preview_hardware_allowed(&state);
    let preview_state = state.preview.clone();
    tauri::async_runtime::spawn_blocking(move || {
        preview_proxy_range_blocking(
            &app,
            &path,
            0.0,
            None,
            max_height,
            &preview_state,
            allow_hardware,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn generate_editor_proxy(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    start_sec: f64,
    duration_sec: f64,
    max_height: Option<u32>,
) -> Result<String, String> {
    let allow_hardware = preview_hardware_allowed(&state);
    let preview_state = state.preview.clone();
    tauri::async_runtime::spawn_blocking(move || {
        preview_proxy_range_blocking(
            &app,
            &path,
            start_sec,
            Some(duration_sec),
            max_height,
            &preview_state,
            allow_hardware,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn preview_proxy_range_blocking(
    app: &AppHandle,
    path: &str,
    start_sec: f64,
    duration_sec: Option<f64>,
    max_height: Option<u32>,
    preview_state: &PreviewState,
    allow_hardware: bool,
) -> Result<String, String> {
    let requested_height = max_height.unwrap_or(360).clamp(180, 1440);
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| error.to_string())?
        .join("previews");
    fs::create_dir_all(&cache_dir).map_err(|error| error.to_string())?;

    // La clave de caché no depende de ffprobe: si el proxy ya existe se devuelve
    // al instante, sin lanzar procesos, para que el scrubbing sea inmediato.
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    "vc-preview-proxy-v3".hash(&mut hasher);
    path.hash(&mut hasher);
    metadata.len().hash(&mut hasher);
    if let Ok(modified) = metadata.modified()
        && let Ok(duration) = modified.duration_since(UNIX_EPOCH)
    {
        duration.as_secs().hash(&mut hasher);
        duration.subsec_nanos().hash(&mut hasher);
    }
    start_sec.to_bits().hash(&mut hasher);
    duration_sec.map(f64::to_bits).hash(&mut hasher);
    requested_height.hash(&mut hasher);
    let hash = hasher.finish();
    let output = cache_dir.join(format!("{hash:016x}.mp4"));

    if output.exists()
        && fs::metadata(&output)
            .map(|metadata| metadata.len() > 1024)
            .unwrap_or(false)
    {
        return Ok(output.to_string_lossy().to_string());
    }

    let info = probe_media_core(path).map_err(|error| error.to_string())?;
    let source_height = info.display_height.max(1);
    let proxy_height = preview_proxy_height(requested_height, source_height);
    let temporary = cache_dir.join(format!("{hash:016x}.part.mp4"));
    let temporary_arg = temporary.to_string_lossy().to_string();
    let output_arg = output.to_string_lossy().to_string();
    let spec = PreviewProxySpec {
        path,
        start_sec,
        duration_sec,
        height: proxy_height,
        source_height,
        has_audio: info.audio.is_some(),
        is_hdr: info.is_hdr,
    };

    let mut backends = preview_state.backends_for(allow_hardware);
    if info.is_hdr {
        // En HDR el tonemapping se hace en CPU; solo los pipelines que suben
        // fotogramas ya convertidos a la GPU pueden codificar el proxy.
        backends.retain(|backend| {
            matches!(
                backend.pipeline,
                PreviewPipelineKind::NvidiaNvenc
                    | PreviewPipelineKind::AmdVaapiUpload
                    | PreviewPipelineKind::AmdAmf
                    | PreviewPipelineKind::QsvUpload
                    | PreviewPipelineKind::Software
            )
        });
        if backends.is_empty() {
            backends.push(software_preview_backend());
        }
    }

    let mut errors: Vec<String> = Vec::new();
    for backend in &backends {
        let _ = fs::remove_file(&temporary);
        let args = build_preview_proxy_args(&spec, backend, &temporary_arg);
        let result = Command::new(&backend.ffmpeg).args(&args).output();
        match result {
            Ok(output_result) if output_result.status.success() => {
                fs::rename(&temporary, &output).map_err(|error| error.to_string())?;
                preview_state.remember_hardware(backend.pipeline);
                return Ok(output_arg);
            }
            Ok(output_result) => {
                let stderr = String::from_utf8_lossy(&output_result.stderr)
                    .trim()
                    .to_string();
                let detail = if stderr.is_empty() {
                    format!("código de salida {:?}", output_result.status.code())
                } else {
                    truncate_error(&stderr, 360)
                };
                errors.push(format!("{}: {detail}", backend.label));
            }
            Err(error) => errors.push(format!("{}: {error}", backend.label)),
        }
    }
    let _ = fs::remove_file(&temporary);
    Err(format!(
        "No se pudo generar la vista previa: {}",
        errors.join(" | ")
    ))
}

fn truncate_error(message: &str, max_chars: usize) -> String {
    if message.chars().count() <= max_chars {
        return message.to_string();
    }
    let tail: String = message
        .chars()
        .rev()
        .take(max_chars)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    format!("…{tail}")
}

fn thumbnail_at(ffmpeg: &Path, path: &str, seek: &str) -> Result<Vec<u8>, String> {
    thumbnail_at_filter(ffmpeg, path, seek, "scale=480:-2:flags=lanczos")
}

fn thumbnail_at_filter(
    ffmpeg: &Path,
    path: &str,
    seek: &str,
    filter: &str,
) -> Result<Vec<u8>, String> {
    let output = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            seek,
            "-i",
            path,
            "-frames:v",
            "1",
            "-vf",
            filter,
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-",
        ])
        .output()
        .map_err(|error| error.to_string())?;

    if !output.status.success() || output.stdout.is_empty() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }

    Ok(output.stdout)
}

#[tauri::command]
async fn detect_encoders(app: AppHandle) -> Result<EncoderCatalog, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        catalog_for(state.inner())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn list_presets() -> Result<Vec<vc_core::Preset>, String> {
    load_builtin_presets().map_err(|error| error.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn plan_encode(
    app: AppHandle,
    input: String,
    preset_id: String,
    quality: QualityMode,
    fill: FillMode,
    orientation: Option<Orientation>,
    trim: Option<TrimRange>,
    crop_focus: Option<CropFocus>,
    encoder_override: Option<String>,
    speed: Option<SpeedMode>,
) -> Result<EncodePlan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let resolution = vc_core::resolve_master(&input);
        let input = resolution.master.to_string_lossy().to_string();
        let info = probe_media_core(&input).map_err(|error| error.to_string())?;
        let preset = preset_by_id(&preset_id).map_err(|error| error.to_string())?;
        let catalog = catalog_for(state.inner())?;
        let settings = state.settings.lock().unwrap().clone();

        fs::create_dir_all(&settings.output_dir).map_err(|error| error.to_string())?;
        let output = unique_output_path(&input, &preset.id, &settings.output_dir);
        let watermark_active = settings.watermark.is_active();
        let options = PlanOptions {
            quality,
            fill,
            orientation,
            trim,
            crop_focus: crop_focus.unwrap_or_default(),
            encoder_preference: if watermark_active {
                EncoderPreference::Software
            } else {
                settings.encoder_preference
            },
            encoder_override: if watermark_active {
                None
            } else {
                encoder_override
            },
            output,
            speed: speed.unwrap_or(settings.speed),
            enhance: settings.enhance,
            source_profile: Some(source_profile_for(
                state.inner(),
                &catalog,
                &info,
                &settings.enhance,
            )),
            gpu_omit_cpu_filters: settings.gpu_omit_cpu_filters,
        };

        let mut plan =
            plan_encode_core(&info, &preset, &options, &catalog).map_err(|error| error.to_string())?;
        apply_plan_watermark(&mut plan, &settings);
        if let Some(note) = vc_core::quality::resolution_note(&resolution, Some(&info)) {
            plan.warnings.insert(0, note);
        }
        Ok(plan)
    })
    .await
    .map_err(|error| error.to_string())?
}

enum AudioPrep {
    None,
    Filter(String),
    Leveled { path: PathBuf, filter: String },
}

impl AudioPrep {
    fn apply(&self, plan: &mut EncodePlan) {
        match self {
            Self::None => {
                plan.audio_input = None;
                plan.audio_filter = None;
            }
            Self::Filter(filter) => {
                plan.audio_input = None;
                plan.audio_filter = Some(filter.clone());
            }
            Self::Leveled { path, filter } => {
                plan.audio_input = Some(path.to_string_lossy().to_string());
                plan.audio_filter = Some(filter.clone());
            }
        }
    }

    fn cleanup(&self) {
        if let Self::Leveled { path, .. } = self {
            let _ = fs::remove_file(path);
        }
    }
}

fn run_audio_ffmpeg(
    args: &[String],
    ffmpeg: &str,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<(), JobError> {
    run_cancellable_process(args, ffmpeg, cancelled, pid_slot)
}

/// Ejecuta un proceso que se puede cancelar desde la cola de trabajos.
fn run_cancellable_process(
    args: &[String],
    program: &str,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<(), JobError> {
    let mut child = Command::new(program)
        .args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| JobError::Failed(format!("no se pudo ejecutar {program}: {error}")))?;
    *pid_slot.lock().unwrap() = Some(child.id());

    let stderr = child.stderr.take();
    let stderr_thread = thread::spawn(move || {
        let mut output = String::new();
        if let Some(stderr) = stderr {
            let mut reader = BufReader::new(stderr);
            let _ = reader.read_to_string(&mut output);
        }
        output
    });

    loop {
        if cancelled.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            *pid_slot.lock().unwrap() = None;
            let _ = stderr_thread.join();
            return Err(JobError::Cancelled);
        }
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => thread::sleep(std::time::Duration::from_millis(50)),
            Err(error) => {
                *pid_slot.lock().unwrap() = None;
                let _ = stderr_thread.join();
                return Err(JobError::Failed(format!(
                    "error esperando a {program}: {error}"
                )));
            }
        }
    }

    let status = child
        .wait()
        .map_err(|error| JobError::Failed(format!("error esperando a {program}: {error}")))?;
    *pid_slot.lock().unwrap() = None;
    let log = stderr_thread.join().unwrap_or_default();
    if status.success() {
        Ok(())
    } else {
        Err(JobError::Failed(if log.trim().is_empty() {
            format!("{program} terminó con error.")
        } else {
            log.trim().to_string()
        }))
    }
}

/// Borra una carpeta temporal al terminar el trabajo, también si falla.
struct TempDirGuard(Option<PathBuf>);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

/// Herramientas que hacen falta para la pasada de IA: `(nvidia_lista, faltan)`.
fn ai_prepass_missing(
    prepass: &vc_core::quality::ai::AiPrepass,
) -> (bool, Vec<&'static str>) {
    use vc_core::quality::ai;
    let nvidia = ai::nvidia::ready();
    let missing = [
        (prepass.upscale, ai::AiTool::Upscale, "Real-ESRGAN"),
        (prepass.fps_multiplier > 1, ai::AiTool::Interpolate, "RIFE"),
    ]
    .into_iter()
    .filter(|(needed, tool, _)| *needed && ai::binary_path(*tool).is_none())
    .map(|(_, _, name)| name)
    .collect::<Vec<_>>();
    (nvidia, missing)
}

/// Ejecuta la pasada de IA en la GPU: NVIDIA (TensorRT/CUDA) si está lista y,
/// si falla, ncnn-Vulkan. Ocupa el carril GPU mientras procesa. Devuelve
/// `Ok(None)` con un aviso si falta una herramienta o la pasada falla.
#[allow(clippy::too_many_arguments)]
fn run_ai_engine_prepass(
    emit_note: &dyn Fn(String),
    prepass: &vc_core::quality::ai::AiPrepass,
    info: &MediaInfo,
    start_sec: f64,
    duration_sec: f64,
    work_dir: &Path,
    ffmpeg: &str,
    lanes: &Arc<Lanes>,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<Option<PathBuf>, JobError> {
    use vc_core::quality::ai;
    let (nvidia, missing) = ai_prepass_missing(prepass);
    if !nvidia && !missing.is_empty() {
        emit_note(format!(
            "{} no está instalado (Ajustes → IA local); se exporta sin IA.",
            missing.join(" y ")
        ));
        return Ok(None);
    }
    let _lane = lanes.acquire(Lane::Gpu, cancelled, || {
        emit_note("En espera: la GPU está procesando IA en otro video…".to_string())
    })?;
    // NVIDIA: TensorRT/CUDA en memoria. Si falla, ncnn-Vulkan (si está).
    let mut nvidia_result = None;
    if nvidia {
        let mut on_pid = |pid: Option<u32>| *pid_slot.lock().unwrap() = pid;
        let mut progress = |_fraction: f64, message: String| emit_note(message);
        let result = ai::nvidia::run_prepass(
            prepass,
            info,
            start_sec,
            duration_sec,
            work_dir,
            Path::new(ffmpeg),
            cancelled,
            &mut on_pid,
            &mut progress,
        );
        if cancelled.load(Ordering::SeqCst) {
            return Err(JobError::Cancelled);
        }
        match result {
            Ok(path) => nvidia_result = Some(path),
            Err(error) => {
                let message = truncate_error(&error.to_string(), 200);
                if missing.is_empty() {
                    emit_note(format!(
                        "La IA NVIDIA falló ({message}); se reintenta con Vulkan."
                    ));
                } else {
                    emit_note(format!("La IA NVIDIA falló ({message}); se exporta sin IA."));
                    return Ok(None);
                }
            }
        }
    }
    let mut was_cancelled = false;
    let mut run = |tool: ai::PrepassTool, args: &[String]| -> vc_core::Result<()> {
        let program = match tool {
            ai::PrepassTool::Ffmpeg => ffmpeg.to_string(),
            ai::PrepassTool::Upscale => ai::binary_path(ai::AiTool::Upscale)
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_default(),
            ai::PrepassTool::Interpolate => ai::binary_path(ai::AiTool::Interpolate)
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_default(),
        };
        match run_cancellable_process(args, &program, cancelled, pid_slot) {
            Ok(()) => Ok(()),
            Err(JobError::Cancelled) => {
                was_cancelled = true;
                Err(vc_core::Error::Other("cancelado".into()))
            }
            Err(JobError::Failed(message)) => Err(vc_core::Error::Other(message)),
        }
    };
    let mut progress = |_fraction: f64, message: String| emit_note(message);
    let result = match nvidia_result {
        Some(path) => Ok(path),
        None => ai::run_prepass(
            prepass,
            info,
            start_sec,
            duration_sec,
            work_dir,
            ai::detect_gpu_vendor(),
            &mut run,
            &mut progress,
        ),
    };
    if was_cancelled || cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }
    match result {
        Ok(path) => Ok(Some(path)),
        Err(error) => {
            emit_note(format!(
                "La IA no pudo procesar el video ({}); se exporta sin IA.",
                truncate_error(&error.to_string(), 160)
            ));
            Ok(None)
        }
    }
}

/// Pasada de IA (superresolución / interpolación). Si se hace, devuelve el plan
/// rehecho sobre el video intermedio.
#[allow(clippy::too_many_arguments)]
fn run_ai_prepass_job(
    app: &AppHandle,
    job_id: &str,
    plan: &EncodePlan,
    info: &MediaInfo,
    preset: &vc_core::Preset,
    options: &PlanOptions,
    catalog: &EncoderCatalog,
    settings: &Settings,
    work_dir: &Path,
    lanes: &Arc<Lanes>,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<Option<(EncodePlan, MediaInfo, PlanOptions)>, JobError> {
    use vc_core::quality::ai;
    let emit_note = |message: String| {
        let _ = app.emit(
            "encode-note",
            serde_json::json!({ "jobId": job_id, "message": message }),
        );
    };
    let Some(prepass) = ai::plan_prepass(
        info,
        Some(plan.width.min(plan.height)),
        options.enhance.upscale_ai,
        options.enhance.fps_target,
    ) else {
        return Ok(None);
    };
    let ffmpeg = catalog.ffmpeg_path.clone();
    let start_sec = plan.trim_start_sec.unwrap_or(0.0);
    let Some(intermediate) = run_ai_engine_prepass(
        &emit_note,
        &prepass,
        info,
        start_sec,
        plan.duration_sec,
        work_dir,
        &ffmpeg,
        lanes,
        cancelled,
        pid_slot,
    )?
    else {
        return Ok(None);
    };
    let new_info = probe_media_core(&intermediate).map_err(|error| JobError::Failed(error.to_string()))?;
    let mut new_options = options.clone();
    new_options.trim = None;
    let mut new_plan = plan_encode_core(&new_info, preset, &new_options, catalog)
        .map_err(|error| JobError::Failed(error.to_string()))?;
    apply_plan_watermark(&mut new_plan, settings);
    new_plan.warnings.insert(0, prepass.describe());
    Ok(Some((new_plan, new_info, new_options)))
}

/// Busca el CRF de este video por VMAF y lo aplica al plan. Si no se puede
/// (encoder por hardware, HDR, sin libvmaf…), avisa y sigue con el preset.
#[allow(clippy::too_many_arguments)]
fn run_quality_search_job(
    app: &AppHandle,
    job_id: &str,
    plan: &mut EncodePlan,
    preset_kind: vc_core::PresetKind,
    quality: QualityMode,
    ffmpeg: &str,
    work_dir: &Path,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<(), JobError> {
    let emit_note = |message: String| {
        let _ = app.emit(
            "encode-note",
            serde_json::json!({ "jobId": job_id, "message": message }),
        );
    };
    if vc_core::search_supported(plan).is_err() {
        return Ok(());
    }
    let Some(vmaf_ffmpeg) = ffmpeg_with_filter("libvmaf") else {
        emit_note(
            "Este FFmpeg no incluye libvmaf; se usa la calidad fija del preset.".to_string(),
        );
        return Ok(());
    };
    let vmaf_ffmpeg = vmaf_ffmpeg.to_string_lossy().to_string();
    let encode_ffmpeg = encode_binary(ffmpeg, &plan.encoder);
    let mut cancelled_during = false;
    let mut run = |tool: vc_core::SearchTool, args: &[String]| -> vc_core::Result<()> {
        let binary = match tool {
            vc_core::SearchTool::Encode => encode_ffmpeg.as_str(),
            vc_core::SearchTool::Vmaf => vmaf_ffmpeg.as_str(),
        };
        match run_audio_ffmpeg(args, binary, cancelled, pid_slot) {
            Ok(()) => Ok(()),
            Err(JobError::Cancelled) => {
                cancelled_during = true;
                Err(vc_core::Error::Other("cancelado".to_string()))
            }
            Err(JobError::Failed(message)) => Err(vc_core::Error::Other(message)),
        }
    };
    let mut note = |message: String| emit_note(message);
    // Resultados ya medidos para la misma fuente y ajustes: junto a las
    // carpetas de trabajo de cada búsqueda.
    let results_dir = work_dir.parent().map(|dir| dir.join("resultados"));
    let result = vc_core::run_quality_search_cached(
        plan,
        preset_kind,
        quality,
        work_dir,
        results_dir.as_deref(),
        &mut run,
        &mut note,
    );
    let _ = fs::remove_dir_all(work_dir);
    if cancelled_during || cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }
    match result {
        Ok(result) => {
            emit_note(result.summary());
            vc_core::apply_quality_search(plan, result);
        }
        Err(error) => emit_note(format!(
            "No se pudo analizar la calidad ({}); se usa la del preset.",
            truncate_error(&error.to_string(), 160)
        )),
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn prepare_voice_leveling(
    app: &AppHandle,
    job_id: &str,
    input: &str,
    start_sec: f64,
    duration_sec: f64,
    requested: VoiceLevelPreset,
    target_lufs: Option<f64>,
    ffmpeg: &str,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<AudioPrep, JobError> {
    if !requested.is_active() {
        return Ok(AudioPrep::None);
    }

    let _ = app.emit(
        "encode-note",
        serde_json::json!({
            "jobId": job_id,
            "message": "Analizando y nivelando la voz…"
        }),
    );

    let analysis = if requested.is_leveling() {
        Some(
            analyze_voice_level_blocking(app, input, start_sec, duration_sec)
                .map_err(JobError::Failed)?,
        )
    } else {
        None
    };
    let resolved = resolve_voice_level_preset(requested, analysis.as_ref());

    if cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }
    if resolved == VoiceLevelPreset::Off {
        return Ok(AudioPrep::None);
    }

    if resolved == VoiceLevelPreset::Normalize {
        let Some(target) = target_lufs else {
            return Ok(AudioPrep::None);
        };
        let loudness = measure_loudness_range(input, start_sec, duration_sec)
            .map_err(|error| JobError::Failed(error.to_string()))?;
        if loudness.integrated_lufs <= -69.0 {
            return Ok(AudioPrep::None);
        }
        let gain = final_gain_db(&loudness, target, -1.0);
        return Ok(AudioPrep::Filter(build_mastering_filter(gain, -1.0)));
    }

    let Some(level_filter) = leveling_filter(analysis.as_ref(), resolved) else {
        return Ok(AudioPrep::None);
    };
    let temp = level_audio_temp_path(job_id);
    let _ = fs::remove_file(&temp);
    let args = build_level_audio_args(input, start_sec, duration_sec, &level_filter, &temp);
    if let Err(error) = run_audio_ffmpeg(&args, ffmpeg, cancelled, pid_slot) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    if cancelled.load(Ordering::SeqCst) {
        let _ = fs::remove_file(&temp);
        return Err(JobError::Cancelled);
    }

    let loudness = match measure_loudness_range(temp.to_string_lossy().as_ref(), 0.0, 0.0) {
        Ok(loudness) => loudness,
        Err(error) => {
            let _ = fs::remove_file(&temp);
            return Err(JobError::Failed(error.to_string()));
        }
    };
    let gain = target_lufs
        .map(|target| final_gain_db(&loudness, target, -1.0))
        .unwrap_or(0.0);
    let filter = build_mastering_filter(gain, -1.0);

    if let Some(analysis) = analysis {
        let target = target_lufs
            .map(|value| format!("{value:.1} LUFS"))
            .unwrap_or_else(|| "sin normalización".to_string());
        let _ = app.emit(
            "encode-note",
            serde_json::json!({
                "jobId": job_id,
                "message": format!(
                    "Voz: {:.1} LU → {} · objetivo {}",
                    analysis.variation_lu,
                    resolved.label(),
                    target
                )
            }),
        );
    }

    Ok(AudioPrep::Leveled { path: temp, filter })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn start_encode(
    app: AppHandle,
    job_id: String,
    input: String,
    preset_id: String,
    quality: QualityMode,
    fill: FillMode,
    orientation: Option<Orientation>,
    trim: Option<TrimRange>,
    crop_focus: Option<CropFocus>,
    encoder_override: Option<String>,
    voice_leveling: Option<VoiceLevelPreset>,
    voice_denoise: Option<bool>,
    stabilization: Option<StabilizationSettings>,
    speed: Option<SpeedMode>,
    quality_search: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        start_encode_blocking(
            app,
            job_id,
            input,
            preset_id,
            quality,
            fill,
            orientation,
            trim,
            crop_focus,
            encoder_override,
            voice_leveling,
            voice_denoise,
            stabilization,
            speed,
            quality_search,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[allow(clippy::too_many_arguments)]
fn start_encode_blocking(
    app: AppHandle,
    job_id: String,
    input: String,
    preset_id: String,
    quality: QualityMode,
    fill: FillMode,
    orientation: Option<Orientation>,
    trim: Option<TrimRange>,
    crop_focus: Option<CropFocus>,
    encoder_override: Option<String>,
    voice_leveling: Option<VoiceLevelPreset>,
    voice_denoise: Option<bool>,
    stabilization: Option<StabilizationSettings>,
    speed: Option<SpeedMode>,
    quality_search: Option<bool>,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    let input = resolve_input(&input);
    let info = probe_media_core(&input).map_err(|error| error.to_string())?;
    let preset = preset_by_id(&preset_id).map_err(|error| error.to_string())?;
    let catalog = catalog_for(state.inner())?;
    let settings = state.settings.lock().unwrap().clone();

    fs::create_dir_all(&settings.output_dir).map_err(|error| error.to_string())?;
    let output = unique_output_path(&input, &preset.id, &settings.output_dir);
    let watermark_active = settings.watermark.is_active();
    let options = PlanOptions {
        quality,
        fill,
        orientation,
        trim,
        crop_focus: crop_focus.unwrap_or_default(),
        encoder_preference: if watermark_active {
            EncoderPreference::Software
        } else {
            settings.encoder_preference
        },
        encoder_override: if watermark_active {
            None
        } else {
            encoder_override
        },
        output,
        speed: speed.unwrap_or(settings.speed),
        enhance: settings.enhance,
        source_profile: Some(source_profile_for(state.inner(), &catalog, &info, &settings.enhance)),
        gpu_omit_cpu_filters: settings.gpu_omit_cpu_filters,
    };
    let mut plan =
        plan_encode_core(&info, &preset, &options, &catalog).map_err(|error| error.to_string())?;
    apply_plan_watermark(&mut plan, &settings);

    let requested_voice_leveling = voice_leveling.unwrap_or(settings.voice_leveling);
    let requested_voice_denoise = voice_denoise.unwrap_or(settings.voice_denoise);
    let rnnoise_filter = if requested_voice_denoise {
        Some(vc_core::rnnoise_only_filter(&ensure_rnnoise_available()?))
    } else {
        None
    };
    let audio_target_lufs = preset.audio.target_lufs;
    let audio_start = plan.trim_start_sec.unwrap_or(0.0);
    let audio_duration = plan.duration_sec;
    let input_for_audio = input.clone();
    let requested_stabilization = stabilization.unwrap_or_else(|| settings.stabilization.clone());
    if plan.hdr && requested_stabilization.is_active() {
        return Err(
            "La estabilización no está disponible para exportaciones HDR (vidstab trabaja en 8 bits). Elige un destino SDR o desactívala."
                .to_string(),
        );
    }
    let stabilization_request = StabilizationRequest {
        input: input.clone(),
        start_sec: plan.trim_start_sec.unwrap_or(0.0),
        duration_sec: plan.duration_sec,
        geometry: plan_stabilization_geometry(&info, &plan, &options),
    };
    let stabilization_tools = StabilizationTools::new(&catalog, settings.encoder_preference);

    let fallback = if plan.encoder_kind != EncoderKind::Software {
        catalog
            .software_for(&plan.codec)
            .map(|software| {
                let mut fallback_options = options.clone();
                fallback_options.encoder_preference = EncoderPreference::Software;
                fallback_options.encoder_override = Some(software.name.clone());
                fallback_options.output = PathBuf::from(&plan.output);
                plan_encode_core(&info, &preset, &fallback_options, &catalog)
            })
            .transpose()
            .map_err(|error| error.to_string())?
            .map(|mut fallback_plan| {
                apply_plan_watermark(&mut fallback_plan, &settings);
                fallback_plan
            })
    } else {
        None
    };

    let cancelled = Arc::new(AtomicBool::new(false));
    let pid_slot: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));

    state.jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: pid_slot.clone(),
            cancelled: cancelled.clone(),
        },
    );

    let ffmpeg_path = catalog.ffmpeg_path.clone();
    let search_enabled = quality_search.unwrap_or(settings.quality_search);
    let preset_kind = preset.kind;
    let lanes = state.lanes.clone();
    // Modo Rápido en automático: si la GPU ya está ocupada, este video puede
    // ir por CPU para usar los dos recursos a la vez.
    let balance = options.speed == SpeedMode::Fast
        && options.encoder_preference == EncoderPreference::Auto
        && options.encoder_override.is_none();
    let search_dir = cache_dir(&app, "calidad")?;
    let ai_dir = cache_dir(&app, "ia")?.join(&job_id);
    let ai_context = (
        info.clone(),
        preset.clone(),
        options.clone(),
        catalog.clone(),
        settings.clone(),
    );
    spawn_job(
        app.clone(),
        job_id,
        cancelled,
        pid_slot,
        "encode",
        move |app, job_id, cancelled, pid_slot| {
            let mut plan = plan;
            let mut fallback = fallback;
            let mut stabilization_request = stabilization_request;
            let mut input_for_audio = input_for_audio;
            let mut audio_start = audio_start;
            let _ai_guard = TempDirGuard(Some(ai_dir.clone()));
            let (ai_info, ai_preset, ai_options, ai_catalog, ai_settings) = &ai_context;
            if let Some((new_plan, new_info, new_options)) = run_ai_prepass_job(
                app,
                job_id,
                &plan,
                ai_info,
                ai_preset,
                ai_options,
                ai_catalog,
                ai_settings,
                &ai_dir,
                &lanes,
                cancelled,
                pid_slot,
            )? {
                stabilization_request = StabilizationRequest {
                    input: new_info.path.clone(),
                    start_sec: 0.0,
                    duration_sec: new_plan.duration_sec,
                    geometry: plan_stabilization_geometry(&new_info, &new_plan, &new_options),
                };
                input_for_audio = new_info.path.clone();
                audio_start = 0.0;
                plan = new_plan;
                // El respaldo por software se rehace solo si hacía falta.
                fallback = None;
            }
            let stabilization_filter = prepare_stabilization_filter(
                app,
                job_id,
                &stabilization_request,
                &requested_stabilization,
                &stabilization_tools,
                cancelled,
                pid_slot,
                "encode-progress",
                "encode-note",
                "Analizando estabilización de imagen…",
            )?;
            if let Some(stabilization) = stabilization_filter {
                if let Some(fallback) = fallback.as_mut() {
                    fallback.source_filter = stabilization.source_filter.clone();
                    fallback.pre_filter = Some(stabilization.filter.clone());
                }
                plan.source_filter = stabilization.source_filter;
                plan.pre_filter = Some(stabilization.filter);
            }
            let note = |message: &str| {
                let _ = app.emit(
                    "encode-note",
                    serde_json::json!({ "jobId": job_id, "message": message }),
                );
            };
            if balance
                && plan.encoder_kind != EncoderKind::Software
                && lanes.is_busy(Lane::Gpu)
                && !lanes.is_busy(Lane::Cpu)
                && let Some(software) = fallback.take()
            {
                plan = software;
                note("La GPU está codificando otro video: este va por CPU para usar las dos a la vez.");
            }
            let lane = Lane::for_encoder(&plan.encoder);
            let _lane = lanes.acquire(lane, cancelled, || {
                note(&format!("En espera: {} está codificando otro video…", lane.label()))
            })?;
            if search_enabled {
                run_quality_search_job(
                    app,
                    job_id,
                    &mut plan,
                    preset_kind,
                    quality,
                    &ffmpeg_path,
                    &search_dir.join(job_id),
                    cancelled,
                    pid_slot,
                )?;
            }
            let prep = if plan.audio.is_some() {
                prepare_voice_leveling(
                    app,
                    job_id,
                    &input_for_audio,
                    audio_start,
                    audio_duration,
                    requested_voice_leveling,
                    audio_target_lufs,
                    &ffmpeg_path,
                    cancelled,
                    pid_slot,
                )
            } else {
                Ok(AudioPrep::None)
            };

            match prep {
                Ok(prep) => {
                    prep.apply(&mut plan);
                    if let Some(fallback) = fallback.as_mut() {
                        prep.apply(fallback);
                    }
                    if let Some(filter) = rnnoise_filter.as_deref() {
                        prepend_audio_filter(&mut plan, filter);
                        if let Some(fallback) = fallback.as_mut() {
                            prepend_audio_filter(fallback, filter);
                        }
                    }
                    let result = run_job(
                        app,
                        job_id,
                        &plan,
                        fallback.as_ref(),
                        cancelled,
                        pid_slot,
                        &ffmpeg_path,
                    );
                    prep.cleanup();
                    result
                }
                Err(JobError::Cancelled) => Err(JobError::Cancelled),
                Err(JobError::Failed(message)) => {
                    let _ = app.emit(
                        "encode-note",
                        serde_json::json!({
                            "jobId": job_id,
                            "message": format!(
                                "No se pudo preparar el audio ({message}); se exporta sin nivelación."
                            )
                        }),
                    );
                    if let Some(filter) = rnnoise_filter.as_deref() {
                        prepend_audio_filter(&mut plan, filter);
                        if let Some(fallback) = fallback.as_mut() {
                            prepend_audio_filter(fallback, filter);
                        }
                    }
                    run_job(
                        app,
                        job_id,
                        &plan,
                        fallback.as_ref(),
                        cancelled,
                        pid_slot,
                        &ffmpeg_path,
                    )
                }
            }
        },
    );

    Ok(())
}

#[tauri::command]
fn cancel_encode(state: State<AppState>, job_id: String) -> Result<(), String> {
    let jobs = state.jobs.lock().unwrap();
    if let Some(job) = jobs.get(&job_id) {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(pid) = *job.pid.lock().unwrap() {
            #[cfg(unix)]
            unsafe {
                libc::kill(pid as i32, libc::SIGKILL);
            }
            #[cfg(windows)]
            {
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/F"])
                    .status();
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn get_settings(state: State<AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(
    app: AppHandle,
    state: State<AppState>,
    mut settings: Settings,
) -> Result<(), String> {
    let existing = state.settings.lock().unwrap().clone();
    if settings.telegram_bot_token.is_none() {
        settings.telegram_bot_token = existing.telegram_bot_token;
    }
    if settings.telegram_bot_username.is_none() {
        settings.telegram_bot_username = existing.telegram_bot_username;
    }
    if settings.telegram_bot_name.is_none() {
        settings.telegram_bot_name = existing.telegram_bot_name;
    }
    fs::create_dir_all(&settings.output_dir).map_err(|error| error.to_string())?;
    save_settings(&app, &settings)?;
    *state.settings.lock().unwrap() = settings;
    Ok(())
}

#[tauri::command]
fn open_path(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|error| error.to_string())
}

fn choose_editor_encoder(
    catalog: &EncoderCatalog,
    codec: EditorExportVideoCodec,
    preference: EncoderPreference,
) -> String {
    if codec == EditorExportVideoCodec::Vp9 {
        return "libvpx-vp9".to_string();
    }
    let codec_name = match codec {
        EditorExportVideoCodec::H264 => "h264",
        EditorExportVideoCodec::Hevc => "hevc",
        EditorExportVideoCodec::Vp9 => "vp9",
        EditorExportVideoCodec::Av1 => "av1",
    };
    catalog
        .choose(codec_name, preference)
        .or_else(|| catalog.choose(codec_name, EncoderPreference::Software))
        .map(|encoder| encoder.name.clone())
        .unwrap_or_else(|| match codec {
            EditorExportVideoCodec::Hevc => "libx265".to_string(),
            EditorExportVideoCodec::Av1 => "libsvtav1".to_string(),
            _ => "libx264".to_string(),
        })
}

fn catalog_for(state: &AppState) -> Result<EncoderCatalog, String> {
    if let Some(catalog) = state.catalog.lock().unwrap().clone() {
        return Ok(catalog);
    }

    let catalog = detect_encoders_core().map_err(|error| error.to_string())?;
    *state.catalog.lock().unwrap() = Some(catalog.clone());
    Ok(catalog)
}

#[allow(clippy::too_many_arguments)]
fn spawn_job<F>(
    app: AppHandle,
    job_id: String,
    cancelled: Arc<AtomicBool>,
    pid_slot: Arc<Mutex<Option<u32>>>,
    event_prefix: &'static str,
    worker: F,
) where
    F: FnOnce(
            &AppHandle,
            &str,
            &Arc<AtomicBool>,
            &Arc<Mutex<Option<u32>>>,
        ) -> Result<DonePayload, JobError>
        + Send
        + 'static,
{
    let app_handle = app.clone();
    let thread_job_id = job_id.clone();
    thread::spawn(move || {
        let result = worker(&app_handle, &thread_job_id, &cancelled, &pid_slot);

        match result {
            Ok(done) => {
                let _ = app_handle.emit(&format!("{event_prefix}-done"), done);
            }
            Err(JobError::Cancelled) => {
                let _ = app_handle.emit(
                    &format!("{event_prefix}-cancelled"),
                    serde_json::json!({ "jobId": thread_job_id.clone() }),
                );
            }
            Err(JobError::Failed(message)) => {
                let _ = app_handle.emit(
                    &format!("{event_prefix}-error"),
                    serde_json::json!({ "jobId": thread_job_id.clone(), "message": message }),
                );
            }
        }

        let state = app_handle.state::<AppState>();
        state.jobs.lock().unwrap().remove(&thread_job_id);
    });
}

fn run_job(
    app: &AppHandle,
    job_id: &str,
    primary: &EncodePlan,
    fallback: Option<&EncodePlan>,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
    ffmpeg: &str,
) -> Result<DonePayload, JobError> {
    match run_encode_plan(app, job_id, primary, cancelled, pid_slot, ffmpeg) {
        Ok(done) => Ok(done),
        Err(JobError::Cancelled) => Err(JobError::Cancelled),
        Err(JobError::Failed(primary_error)) => {
            let Some(fallback) = fallback else {
                return Err(JobError::Failed(primary_error));
            };

            if cancelled.load(Ordering::SeqCst) {
                return Err(JobError::Cancelled);
            }

            let _ = app.emit(
                "encode-note",
                serde_json::json!({
                    "jobId": job_id,
                    "message": "El encoder por hardware falló; reintentando con software."
                }),
            );

            match run_encode_plan(app, job_id, fallback, cancelled, pid_slot, ffmpeg) {
                Ok(done) => Ok(done),
                Err(JobError::Cancelled) => Err(JobError::Cancelled),
                Err(JobError::Failed(fallback_error)) => Err(JobError::Failed(format!(
                    "{primary_error}\n\nFallback software:\n{fallback_error}"
                ))),
            }
        }
    }
}

fn run_encode_plan(
    app: &AppHandle,
    job_id: &str,
    plan: &EncodePlan,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
    ffmpeg: &str,
) -> Result<DonePayload, JobError> {
    let partial = partial_path(&plan.output);
    let mut partial_plan = plan.clone();
    partial_plan.output = partial;
    let args =
        build_ffmpeg_args(&partial_plan).map_err(|error| JobError::Failed(error.to_string()))?;
    let binary = encode_binary(ffmpeg, &plan.encoder);
    let shared = app.state::<AppState>().shared_encodes.clone();
    let mut claim = None;
    if let Some(key) = shared_encode_key(&args, &binary, &plan.input) {
        match shared.claim(key, cancelled)? {
            Ok(source) => {
                let started = Instant::now();
                copy_shared_output(&source, &plan.output)?;
                let _ = app.emit(
                    "encode-note",
                    serde_json::json!({
                        "jobId": job_id,
                        "message": format!(
                            "Mismo archivo que {}: se copia sin volver a codificar.",
                            source.file_name().unwrap_or_default().to_string_lossy()
                        )
                    }),
                );
                return Ok(done_payload(job_id, &plan.output, started));
            }
            Err(reserved) => claim = Some(reserved),
        }
    }
    let result = run_ffmpeg_job(
        app,
        job_id,
        &args,
        &plan.output,
        plan.duration_sec,
        "encode-progress",
        cancelled,
        pid_slot,
        &binary,
        &[],
    );
    if let (Ok(_), Some(claim)) = (&result, claim) {
        claim.complete(PathBuf::from(&plan.output));
    }
    result
}

/// Copia una salida ya codificada (vía `.part` y renombrado, como una
/// codificación normal).
fn copy_shared_output(source: &Path, output: &str) -> Result<(), JobError> {
    if let Some(parent) = Path::new(output).parent() {
        fs::create_dir_all(parent)
            .map_err(|error| JobError::Failed(format!("no se pudo crear la carpeta: {error}")))?;
    }
    let partial = partial_path(output);
    fs::copy(source, &partial).map_err(|error| {
        let _ = fs::remove_file(&partial);
        JobError::Failed(format!("no se pudo copiar el archivo ya codificado: {error}"))
    })?;
    let _ = fs::remove_file(output);
    fs::rename(&partial, output)
        .map_err(|error| JobError::Failed(format!("no se pudo mover el archivo final: {error}")))
}

/// Ejecuta FFmpeg en segundo plano con progreso, cancelación y renombrado atómico.
#[allow(clippy::too_many_arguments)]
fn run_ffmpeg_job(
    app: &AppHandle,
    job_id: &str,
    args: &[String],
    output: &str,
    duration_sec: f64,
    progress_event: &str,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
    ffmpeg: &str,
    cleanup_paths: &[PathBuf],
) -> Result<DonePayload, JobError> {
    let started = Instant::now();
    let partial = partial_path(output);

    if let Some(parent) = Path::new(output).parent() {
        fs::create_dir_all(parent)
            .map_err(|error| JobError::Failed(format!("no se pudo crear la carpeta: {error}")))?;
    }
    let _ = fs::remove_file(&partial);

    let mut child = Command::new(ffmpeg)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| JobError::Failed(format!("no se pudo lanzar ffmpeg: {error}")))?;

    *pid_slot.lock().unwrap() = Some(child.id());

    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| JobError::Failed("ffmpeg no expuso stderr".to_string()))?;
    let tail = Arc::new(Mutex::new(Vec::<String>::new()));
    let tail_clone = tail.clone();
    let stderr_thread = thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let mut lines = tail_clone.lock().unwrap();
            if lines.len() >= 80 {
                lines.remove(0);
            }
            lines.push(line);
        }
    });

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| JobError::Failed("ffmpeg no expuso stdout".to_string()))?;

    let mut parser = vc_core::ProgressParser::new(duration_sec);
    let mut last_emit = Instant::now();

    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if cancelled.load(Ordering::SeqCst) {
            let _ = child.kill();
            break;
        }

        let progress = parser.feed(&line).clone();
        if line.starts_with("progress=") && last_emit.elapsed().as_millis() >= 250 {
            let _ = app.emit(
                progress_event,
                ProgressPayload {
                    job_id: job_id.to_string(),
                    progress,
                },
            );
            last_emit = Instant::now();
        }
    }

    let status = child
        .wait()
        .map_err(|error| JobError::Failed(format!("error esperando a ffmpeg: {error}")))?;
    let _ = stderr_thread.join();
    *pid_slot.lock().unwrap() = None;
    for path in cleanup_paths {
        let _ = fs::remove_file(path);
    }

    if cancelled.load(Ordering::SeqCst) {
        let _ = fs::remove_file(&partial);
        return Err(JobError::Cancelled);
    }

    if status.success() {
        let _ = fs::remove_file(output);
        fs::rename(&partial, output).map_err(|error| {
            JobError::Failed(format!("no se pudo mover el archivo final: {error}"))
        })?;
        Ok(done_payload(job_id, output, started))
    } else {
        let _ = fs::remove_file(&partial);
        let lines = tail.lock().unwrap().clone();
        Err(JobError::Failed(if lines.is_empty() {
            "FFmpeg terminó con error.".to_string()
        } else {
            lines.join("\n")
        }))
    }
}

fn done_payload(job_id: &str, output: &str, started: Instant) -> DonePayload {
    DonePayload {
        job_id: job_id.to_string(),
        output_path: output.to_string(),
        size_bytes: fs::metadata(output)
            .map(|metadata| metadata.len())
            .unwrap_or(0),
        elapsed_sec: started.elapsed().as_secs_f64(),
    }
}

fn partial_path(output: &str) -> String {
    let path = Path::new(output);
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let extension = path.extension().unwrap_or_default().to_string_lossy();
    if extension.is_empty() {
        path.with_file_name(format!("{stem}.part.mp4"))
            .to_string_lossy()
            .to_string()
    } else {
        path.with_file_name(format!("{stem}.part.{extension}"))
            .to_string_lossy()
            .to_string()
    }
}

fn unique_output_path(input: &str, preset_id: &str, output_dir: &str) -> PathBuf {
    let stem = Path::new(input)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    let base = format!("{stem}-{preset_id}");
    let directory = PathBuf::from(output_dir);
    let mut candidate = directory.join(format!("{base}.mp4"));
    let mut index = 1;

    while candidate.exists() {
        candidate = directory.join(format!("{base}-{index}.mp4"));
        index += 1;
    }

    candidate
}

fn default_vc_dir() -> PathBuf {
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        for name in ["Vídeos", "Videos"] {
            let videos = home.join(name);
            if videos.is_dir() {
                return videos.join("VC");
            }
        }
        return home.join("Videos").join("VC");
    }
    PathBuf::from(".")
}

fn default_output_dir() -> String {
    default_vc_dir().to_string_lossy().to_string()
}

/// Carpeta fija de la biblioteca permanente de recursos, dentro de la carpeta VC.
fn library_root() -> PathBuf {
    default_vc_dir().join("Biblioteca")
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|directory| directory.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Settings {
    let Some(path) = settings_path(app) else {
        return Settings::default();
    };

    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let Some(path) = settings_path(app) else {
        return Err("no se pudo resolver la carpeta de configuración".to_string());
    };

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }

    let raw = serde_json::to_string_pretty(settings).map_err(|error| error.to_string())?;
    fs::write(&path, raw).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // El archivo puede contener el token del bot de Telegram.
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn queue_file_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|directory| directory.join("queue.json"))
}

fn state_load_from_path(path: &Path) -> Result<Option<String>, String> {
    if !path.is_file() {
        return Ok(None);
    }

    fs::read_to_string(path)
        .map(Some)
        .map_err(|error| error.to_string())
}

fn state_save_to_path(path: &Path, state: &str) -> Result<(), String> {
    // Valida el JSON antes de escribir para no corromper el estado.
    serde_json::from_str::<serde_json::Value>(state).map_err(|error| error.to_string())?;
    projects::write_atomic(path, state)
}

#[tauri::command]
fn queue_load(app: AppHandle) -> Result<Option<String>, String> {
    let Some(path) = queue_file_path(&app) else {
        return Ok(None);
    };
    state_load_from_path(&path)
}

#[tauri::command]
fn queue_save(app: AppHandle, state: String) -> Result<(), String> {
    let Some(path) = queue_file_path(&app) else {
        return Err("no se pudo resolver la carpeta de configuración".to_string());
    };
    state_save_to_path(&path, &state)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AudioInputDevice {
    id: String,
    label: String,
    is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StudioRecordingStart {
    id: String,
    path: String,
    started_at_ms: u64,
    sample_rate: u32,
    channels: u32,
}

fn ffmpeg_has_input_device(name: &str) -> bool {
    let Some(ffmpeg) = vc_core::util::ffmpeg_bin() else {
        return false;
    };
    let Ok(output) = Command::new(ffmpeg)
        .args(["-hide_banner", "-devices"])
        .output()
    else {
        return false;
    };
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    text.lines().any(|line| {
        line.split_whitespace()
            .nth(1)
            .is_some_and(|value| value == name)
    })
}

fn audio_input_devices() -> Vec<AudioInputDevice> {
    let pulse_supported = ffmpeg_has_input_device("pulse");
    let alsa_supported = ffmpeg_has_input_device("alsa");
    let mut devices = Vec::new();
    if pulse_supported {
        let default_name = Command::new("pactl")
            .args(["get-default-source"])
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .filter(|name| !name.is_empty());
        if let Ok(output) = Command::new("pactl")
            .args(["list", "short", "sources"])
            .output()
            && output.status.success()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let mut parts = line.split_whitespace();
                let _index = parts.next();
                let Some(name) = parts.next() else {
                    continue;
                };
                if name.ends_with(".monitor") {
                    continue;
                }
                devices.push(AudioInputDevice {
                    id: format!("pulse:{name}"),
                    label: name.to_string(),
                    is_default: default_name.as_deref() == Some(name),
                });
            }
        }
        if devices.is_empty() {
            devices.push(AudioInputDevice {
                id: "pulse:default".to_string(),
                label: "Entrada predeterminada (PulseAudio)".to_string(),
                is_default: true,
            });
        }
    }
    if devices.is_empty() && alsa_supported {
        devices.push(AudioInputDevice {
            id: "alsa:default".to_string(),
            label: "Entrada predeterminada (ALSA)".to_string(),
            is_default: true,
        });
    }
    if !devices.is_empty() && !devices.iter().any(|device| device.is_default) {
        if let Some(first) = devices.first_mut() {
            first.is_default = true;
        }
    }
    devices
}

#[tauri::command]
fn list_audio_inputs() -> Result<Vec<AudioInputDevice>, String> {
    Ok(audio_input_devices())
}

#[tauri::command]
fn start_audio_recording(
    app: AppHandle,
    state: State<AppState>,
    device_id: Option<String>,
) -> Result<StudioRecordingStart, String> {
    let ffmpeg =
        vc_core::util::ffmpeg_bin().ok_or_else(|| "FFmpeg no encontrado".to_string())?;
    let mut guard = state.recordings.lock().unwrap();
    if guard.is_some() {
        return Err("Ya hay una grabación en curso.".to_string());
    }
    let devices = audio_input_devices();
    if devices.is_empty() {
        return Err(
            "No hay entradas de audio disponibles (FFmpeg necesita soporte pulse o alsa)."
                .to_string(),
        );
    }
    let selected = device_id
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            devices
                .iter()
                .find(|device| device.is_default)
                .or_else(|| devices.first())
                .map(|device| device.id.clone())
                .unwrap_or_else(|| "pulse:default".to_string())
        });
    let (backend, device) = match selected.split_once(':') {
        Some((backend @ ("pulse" | "alsa"), value)) if !value.is_empty() => (backend, value),
        _ => return Err(format!("Dispositivo de entrada no válido: {selected}")),
    };
    let base = app
        .path()
        .app_data_dir()
        .or_else(|_| app.path().app_cache_dir())
        .map_err(|error| error.to_string())?;
    let directory = base.join("recordings");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let started_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    let mut path = directory.join(format!("rec-{started_at_ms}.wav"));
    let mut index = 1;
    while path.exists() {
        path = directory.join(format!("rec-{started_at_ms}-{index}.wav"));
        index += 1;
    }
    let mut child = Command::new(&ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            backend,
            "-i",
            device,
            "-ac",
            "2",
            "-ar",
            "48000",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(&path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("No se pudo iniciar la grabación: {error}"))?;
    // Si FFmpeg falla al abrir el dispositivo, avisar antes de mostrar "REC".
    thread::sleep(Duration::from_millis(180));
    if let Ok(Some(status)) = child.try_wait() {
        let mut stderr = String::new();
        if let Some(mut handle) = child.stderr.take() {
            let _ = handle.read_to_string(&mut stderr);
        }
        let _ = fs::remove_file(&path);
        let message = stderr.trim().to_string();
        return Err(if message.is_empty() {
            format!("No se pudo iniciar la grabación ({status}).")
        } else {
            message
        });
    }
    let id = format!("rec-{started_at_ms}-{index}");
    let path_string = path.to_string_lossy().to_string();
    *guard = Some(ActiveRecording {
        id: id.clone(),
        child,
        path,
        started_at_ms,
    });
    Ok(StudioRecordingStart {
        id,
        path: path_string,
        started_at_ms,
        sample_rate: 48_000,
        channels: 2,
    })
}

#[tauri::command]
fn stop_audio_recording(state: State<AppState>, id: String) -> Result<AudioFileInfo, String> {
    let mut guard = state.recordings.lock().unwrap();
    let Some(mut active) = guard.take() else {
        return Err("No hay una grabación en curso.".to_string());
    };
    if active.id != id {
        *guard = Some(active);
        return Err("La grabación indicada no está activa.".to_string());
    }
    drop(guard);
    let path = active.path.clone();
    if let Some(mut stdin) = active.child.stdin.take() {
        let _ = stdin.write_all(b"q\n");
        let _ = stdin.flush();
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut success = false;
    let mut exited = false;
    loop {
        match active.child.try_wait() {
            Ok(Some(status)) => {
                success = status.success();
                exited = true;
                break;
            }
            Ok(None) if Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(40));
            }
            _ => break,
        }
    }
    if !exited {
        let _ = active.child.kill();
        success = active
            .child
            .wait()
            .map(|status| status.success())
            .unwrap_or(false);
    }
    let mut stderr = String::new();
    if let Some(mut handle) = active.child.stderr.take() {
        let _ = handle.read_to_string(&mut stderr);
    }
    if !success || !path.is_file() {
        let _ = fs::remove_file(&path);
        let message = stderr.trim().to_string();
        return Err(if message.is_empty() {
            "No se pudo guardar la grabación.".to_string()
        } else {
            message
        });
    }
    let info = probe_audio_core(&path).map_err(|error| error.to_string())?;
    if info.duration_sec <= 0.05 {
        let _ = fs::remove_file(&path);
        return Err("La grabación es demasiado corta.".to_string());
    }
    Ok(info)
}

#[tauri::command]
fn cancel_audio_recording(state: State<AppState>, id: String) -> Result<(), String> {
    let mut guard = state.recordings.lock().unwrap();
    let Some(mut active) = guard.take() else {
        return Ok(());
    };
    if active.id != id {
        *guard = Some(active);
        return Ok(());
    }
    drop(guard);
    let _ = active.child.kill();
    let _ = active.child.wait();
    let _ = fs::remove_file(&active.path);
    Ok(())
}

const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "mkv", "webm", "avi", "m4v", "ts", "mts", "m2ts",
];
const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "wav", "m4a", "aac", "ogg", "opus", "flac", "aiff", "aif", "alac",
];
const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "apng"];
const LIBRARY_IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "apng", "svg"];
const LUT_EXTENSIONS: &[&str] = &["cube"];
const FONT_EXTENSIONS: &[&str] = &["ttf", "otf"];
const LIBRARY_KINDS: [&str; 5] = ["video", "image", "audio", "lut", "font"];
const LIBRARY_ALL_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "mkv", "webm", "avi", "m4v", "ts", "mts", "m2ts", "mp3", "wav", "m4a", "aac",
    "ogg", "opus", "flac", "aiff", "aif", "alac", "jpg", "jpeg", "png", "webp", "gif", "apng",
    "svg", "cube", "ttf", "otf",
];

fn scan_folder_with_extensions(dir: &str, extensions: &[&str]) -> Result<Vec<String>, String> {
    let directory = PathBuf::from(dir);
    if !directory.is_dir() {
        return Err("La carpeta no existe o no es accesible.".to_string());
    }

    let mut files = Vec::new();
    for entry in fs::read_dir(&directory).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
            continue;
        };
        if extensions
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(extension))
        {
            files.push(path.to_string_lossy().to_string());
        }
    }

    files.sort();
    Ok(files)
}

#[tauri::command]
fn scan_video_folder(dir: String) -> Result<Vec<String>, String> {
    scan_folder_with_extensions(&dir, VIDEO_EXTENSIONS)
}

#[tauri::command]
fn scan_audio_folder(dir: String) -> Result<Vec<String>, String> {
    scan_folder_with_extensions(&dir, AUDIO_EXTENSIONS)
}

#[tauri::command]
fn scan_image_folder(dir: String) -> Result<Vec<String>, String> {
    scan_folder_with_extensions(&dir, IMAGE_EXTENSIONS)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryItem {
    path: String,
    name: String,
    kind: String,
    folder: String,
    size_bytes: u64,
    modified_ms: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryScanResult {
    items: Vec<LibraryItem>,
    folders: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryImportResult {
    items: Vec<LibraryItem>,
    errors: Vec<String>,
}

fn library_kind_for_extension(extension: &str) -> Option<&'static str> {
    if VIDEO_EXTENSIONS
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(extension))
    {
        Some("video")
    } else if AUDIO_EXTENSIONS
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(extension))
    {
        Some("audio")
    } else if LIBRARY_IMAGE_EXTENSIONS
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(extension))
    {
        Some("image")
    } else if LUT_EXTENSIONS
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(extension))
    {
        Some("lut")
    } else if FONT_EXTENSIONS
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(extension))
    {
        Some("font")
    } else {
        None
    }
}

fn library_kind_for_path(path: &Path) -> Option<&'static str> {
    path.extension()
        .and_then(|value| value.to_str())
        .and_then(library_kind_for_extension)
}

fn library_subdir(kind: &str) -> &'static str {
    match kind {
        "video" => "videos",
        "audio" => "audio",
        "image" => "imagenes",
        "lut" => "luts",
        "font" => "fuentes",
        _ => "otros",
    }
}

fn library_ensure_dirs(root: &Path) -> Result<(), String> {
    for kind in LIBRARY_KINDS {
        let directory = root.join(library_subdir(kind));
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn file_modified_ms(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn library_relative_folder(root: &Path, path: &Path) -> String {
    path.parent()
        .and_then(|parent| parent.strip_prefix(root).ok())
        .map(|relative| {
            relative
                .components()
                .filter_map(|component| match component {
                    Component::Normal(value) => value.to_str(),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default()
}

fn library_item(root: &Path, path: &Path, kind: &str) -> Option<LibraryItem> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    Some(LibraryItem {
        path: path.to_string_lossy().to_string(),
        name: path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("Recurso")
            .to_string(),
        kind: kind.to_string(),
        folder: library_relative_folder(root, path),
        size_bytes: metadata.len(),
        modified_ms: file_modified_ms(&metadata),
    })
}

const LIBRARY_SCAN_MAX_DEPTH: usize = 32;

fn library_walk(
    root: &Path,
    directory: &Path,
    depth: usize,
    items: &mut Vec<LibraryItem>,
    folders: &mut Vec<String>,
) -> Result<(), String> {
    if depth > LIBRARY_SCAN_MAX_DEPTH {
        return Ok(());
    }
    for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let file_type = entry.file_type().map_err(|error| error.to_string())?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            let folder = library_relative_folder(root, &path.join("placeholder"));
            if !folder.is_empty() {
                folders.push(folder);
            }
            library_walk(root, &path, depth + 1, items, folders)?;
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let Some(kind) = library_kind_for_path(&path) else {
            continue;
        };
        if let Some(item) = library_item(root, &path, kind) {
            items.push(item);
        }
    }
    Ok(())
}

fn library_scan_at(root: &Path) -> Result<Vec<LibraryItem>, String> {
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    let mut folders = Vec::new();
    library_walk(root, root, 0, &mut items, &mut folders)?;
    items.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.folder.cmp(&right.folder))
            .then_with(|| left.path.cmp(&right.path))
    });
    Ok(items)
}

fn library_folders_at(root: &Path) -> Result<Vec<String>, String> {
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    let mut folders = Vec::new();
    library_walk(root, root, 0, &mut items, &mut folders)?;
    folders.sort_by(|left, right| {
        left.to_lowercase()
            .cmp(&right.to_lowercase())
            .then_with(|| left.cmp(right))
    });
    folders.dedup();
    Ok(folders)
}

fn library_reserved_folder(name: &str) -> bool {
    LIBRARY_KINDS
        .iter()
        .any(|kind| library_subdir(kind) == name)
}

fn library_is_reserved_path(relative: &str) -> bool {
    !relative.contains('/') && library_reserved_folder(relative)
}

fn validate_library_folder_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Escribe un nombre para la carpeta.".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("Ese nombre de carpeta no es válido.".to_string());
    }
    if trimmed.starts_with('.') {
        return Err("El nombre de la carpeta no puede empezar por punto.".to_string());
    }
    if trimmed.chars().count() > 120 {
        return Err("El nombre de la carpeta es demasiado largo.".to_string());
    }
    if trimmed
        .chars()
        .any(|character| character == '/' || character == '\\' || character == '\0' || character.is_control())
    {
        return Err("El nombre de la carpeta no puede contener / ni \\.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_library_relative_path(relative: &str) -> Result<(), String> {
    if relative.is_empty() {
        return Ok(());
    }
    let path = Path::new(relative);
    for component in path.components() {
        match component {
            Component::Normal(value) if !value.to_string_lossy().starts_with('.') => {}
            _ => return Err("Ruta de carpeta no válida.".to_string()),
        }
    }
    Ok(())
}

fn resolve_library_dir(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let root_canonical =
        fs::canonicalize(root).map_err(|_| "La biblioteca permanente no existe.".to_string())?;
    validate_library_relative_path(relative)?;
    let candidate = if relative.is_empty() {
        root_canonical.clone()
    } else {
        fs::canonicalize(root_canonical.join(relative))
            .map_err(|_| "La carpeta no existe.".to_string())?
    };
    if !candidate.starts_with(&root_canonical) {
        return Err("La carpeta debe estar dentro de la biblioteca permanente.".to_string());
    }
    if !candidate.is_dir() {
        return Err("La ruta indicada no es una carpeta.".to_string());
    }
    Ok(candidate)
}

fn relative_library_folder(root_canonical: &Path, directory: &Path) -> String {
    directory
        .strip_prefix(root_canonical)
        .map(|relative| {
            relative
                .components()
                .filter_map(|component| match component {
                    Component::Normal(value) => value.to_str(),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default()
}

fn library_create_folder_in(root: &Path, parent: &str, name: &str) -> Result<String, String> {
    let root_canonical =
        fs::canonicalize(root).map_err(|_| "La biblioteca permanente no existe.".to_string())?;
    let parent_dir = resolve_library_dir(&root_canonical, parent)?;
    let name = validate_library_folder_name(name)?;
    if parent.is_empty() && library_reserved_folder(&name) {
        return Err(format!("Ya existe una carpeta reservada llamada {name}."));
    }
    let destination = parent_dir.join(&name);
    if destination.exists() {
        return Err(format!("Ya existe una carpeta llamada {name}."));
    }
    fs::create_dir(&destination).map_err(|error| error.to_string())?;
    Ok(relative_library_folder(&root_canonical, &destination))
}

fn library_rename_folder_in(root: &Path, path: &str, new_name: &str) -> Result<String, String> {
    let root_canonical =
        fs::canonicalize(root).map_err(|_| "La biblioteca permanente no existe.".to_string())?;
    let folder = resolve_library_dir(&root_canonical, path)?;
    if folder == root_canonical {
        return Err("No se puede renombrar la carpeta raíz de la biblioteca.".to_string());
    }
    let relative = relative_library_folder(&root_canonical, &folder);
    if library_is_reserved_path(&relative) {
        return Err("Las carpetas de tipo de la biblioteca no se pueden renombrar.".to_string());
    }
    let new_name = validate_library_folder_name(new_name)?;
    let parent = folder
        .parent()
        .ok_or_else(|| "No se pudo resolver la carpeta padre.".to_string())?;
    let destination = parent.join(&new_name);
    if destination == folder {
        return Ok(relative);
    }
    if destination.exists() {
        return Err(format!("Ya existe una carpeta llamada {new_name}."));
    }
    fs::rename(&folder, &destination).map_err(|error| error.to_string())?;
    Ok(relative_library_folder(&root_canonical, &destination))
}

fn library_delete_folder_in(root: &Path, path: &str) -> Result<(), String> {
    let root_canonical =
        fs::canonicalize(root).map_err(|_| "La biblioteca permanente no existe.".to_string())?;
    let folder = resolve_library_dir(&root_canonical, path)?;
    if folder == root_canonical {
        return Err("No se puede eliminar la carpeta raíz de la biblioteca.".to_string());
    }
    let relative = relative_library_folder(&root_canonical, &folder);
    if library_is_reserved_path(&relative) {
        return Err("Las carpetas de tipo de la biblioteca no se pueden eliminar.".to_string());
    }
    let mut entries = fs::read_dir(&folder).map_err(|error| error.to_string())?;
    if entries.next().is_some() {
        return Err(
            "La carpeta no está vacía. Mueve o elimina su contenido antes de borrarla.".to_string(),
        );
    }
    fs::remove_dir(&folder).map_err(|error| error.to_string())
}

fn library_move_item_in(root: &Path, path: &str, folder: &str) -> Result<LibraryItem, String> {
    let root_canonical =
        fs::canonicalize(root).map_err(|_| "La biblioteca permanente no existe.".to_string())?;
    let source = fs::canonicalize(path).map_err(|error| error.to_string())?;
    if !source.starts_with(&root_canonical) {
        return Err("Solo se pueden mover archivos de la biblioteca permanente.".to_string());
    }
    let metadata = fs::metadata(&source).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("Solo se pueden mover archivos de la biblioteca.".to_string());
    }
    let kind = library_kind_for_path(&source)
        .ok_or_else(|| "Formato no admitido en la biblioteca.".to_string())?;
    let destination_dir = resolve_library_dir(&root_canonical, folder)?;
    if source.parent() == Some(destination_dir.as_path()) {
        return library_item(&root_canonical, &source, kind)
            .ok_or_else(|| "No se pudo leer el recurso.".to_string());
    }
    let name = source
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "Nombre de archivo no válido.".to_string())?
        .to_string();
    let destination = unique_library_destination(&destination_dir, &name);
    if fs::rename(&source, &destination).is_err() {
        fs::copy(&source, &destination).map_err(|error| error.to_string())?;
        fs::remove_file(&source).map_err(|error| error.to_string())?;
    }
    library_item(&root_canonical, &destination, kind)
        .ok_or_else(|| "No se pudo leer el recurso movido.".to_string())
}

fn unique_library_destination(directory: &Path, file_name: &str) -> PathBuf {
    let source_name = Path::new(file_name);
    let raw_stem = source_name
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("recurso");
    let stem = sanitize_file_stem(raw_stem);
    let extension = source_name
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_default();
    let name_for = |base: &str| {
        if extension.is_empty() {
            base.to_string()
        } else {
            format!("{base}.{extension}")
        }
    };
    let mut candidate = directory.join(name_for(&stem));
    let mut index = 1;
    while candidate.exists() {
        candidate = directory.join(name_for(&format!("{stem}-{index}")));
        index += 1;
    }
    candidate
}

fn library_import_into(
    root: &Path,
    paths: &[String],
    target_folder: Option<&str>,
) -> LibraryImportResult {
    let mut items = Vec::new();
    let mut errors = Vec::new();
    let canonical_root = match fs::canonicalize(root) {
        Ok(value) => value,
        Err(error) => {
            return LibraryImportResult {
                items,
                errors: vec![error.to_string()],
            };
        }
    };
    let target_dir = match target_folder {
        Some(folder) => match resolve_library_dir(&canonical_root, folder) {
            Ok(directory) => Some(directory),
            Err(error) => {
                return LibraryImportResult {
                    items,
                    errors: vec![error],
                };
            }
        },
        None => None,
    };

    for raw in paths {
        let source = PathBuf::from(raw);
        let Some(name) = source
            .file_name()
            .and_then(|value| value.to_str())
            .map(|value| value.to_string())
        else {
            errors.push(format!("{raw}: ruta no válida"));
            continue;
        };
        let Some(kind) = library_kind_for_path(&source) else {
            errors.push(format!(
                "{name}: formato no admitido (video, imagen, audio, LUT .cube o fuente .ttf/.otf)"
            ));
            continue;
        };
        match fs::metadata(&source) {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => {
                errors.push(format!("{name}: no es un archivo"));
                continue;
            }
            Err(error) => {
                errors.push(format!("{name}: {error}"));
                continue;
            }
        }
        if let Ok(source_canonical) = fs::canonicalize(&source)
            && source_canonical.starts_with(&canonical_root)
        {
            errors.push(format!("{name}: ya está en la biblioteca"));
            continue;
        }
        let directory = target_dir
            .clone()
            .unwrap_or_else(|| canonical_root.join(library_subdir(kind)));
        if let Err(error) = fs::create_dir_all(&directory) {
            errors.push(format!("{name}: {error}"));
            continue;
        }
        let destination = unique_library_destination(&directory, &name);
        match fs::copy(&source, &destination) {
            Ok(_) => {
                if let Some(item) = library_item(&canonical_root, &destination, kind) {
                    items.push(item);
                }
            }
            Err(error) => errors.push(format!("{name}: {error}")),
        }
    }

    LibraryImportResult { items, errors }
}

fn library_delete_in(root: &Path, path: &str) -> Result<(), String> {
    let root_canonical =
        fs::canonicalize(root).map_err(|_| "La biblioteca permanente no existe.".to_string())?;
    let candidate = fs::canonicalize(path).map_err(|error| error.to_string())?;
    if !candidate.starts_with(&root_canonical) {
        return Err("Solo se pueden borrar archivos de la biblioteca permanente.".to_string());
    }
    let metadata = fs::metadata(&candidate).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("Solo se pueden borrar archivos de la biblioteca.".to_string());
    }
    fs::remove_file(&candidate).map_err(|error| error.to_string())
}

#[tauri::command]
fn library_dir() -> Result<String, String> {
    let root = library_root();
    library_ensure_dirs(&root)?;
    Ok(root.to_string_lossy().to_string())
}

#[tauri::command]
fn library_scan() -> Result<LibraryScanResult, String> {
    let root = library_root();
    library_ensure_dirs(&root)?;
    Ok(LibraryScanResult {
        items: library_scan_at(&root)?,
        folders: library_folders_at(&root)?,
    })
}

#[tauri::command]
async fn library_import(
    paths: Vec<String>,
    folder: Option<String>,
) -> Result<LibraryImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = library_root();
        library_ensure_dirs(&root)?;
        Ok(library_import_into(&root, &paths, folder.as_deref()))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn library_create_folder(parent: String, name: String) -> Result<String, String> {
    let root = library_root();
    library_ensure_dirs(&root)?;
    library_create_folder_in(&root, &parent, &name)
}

#[tauri::command]
fn library_rename_folder(path: String, name: String) -> Result<String, String> {
    let root = library_root();
    library_ensure_dirs(&root)?;
    library_rename_folder_in(&root, &path, &name)
}

#[tauri::command]
fn library_delete_folder(path: String) -> Result<(), String> {
    let root = library_root();
    library_ensure_dirs(&root)?;
    library_delete_folder_in(&root, &path)
}

#[tauri::command]
fn library_move_item(path: String, folder: String) -> Result<LibraryItem, String> {
    let root = library_root();
    library_ensure_dirs(&root)?;
    library_move_item_in(&root, &path, &folder)
}

#[tauri::command]
fn scan_library_folder(dir: String) -> Result<Vec<String>, String> {
    scan_folder_with_extensions(&dir, LIBRARY_ALL_EXTENSIONS)
}

#[tauri::command]
fn library_delete(path: String) -> Result<(), String> {
    let root = library_root();
    library_delete_in(&root, &path)
}

fn sanitize_file_stem(name: &str) -> String {
    let sanitized: String = name
        .chars()
        .map(|character| {
            if character.is_alphanumeric()
                || character == '-'
                || character == '_'
                || character == ' '
            {
                character
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = sanitized.trim().trim_matches('-').trim();
    if trimmed.is_empty() {
        "proyecto".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_editor_output_path(
    name: &str,
    output_dir: &str,
    suffix: Option<&str>,
    extension: &str,
) -> PathBuf {
    let stem = sanitize_file_stem(name);
    let base = match suffix {
        Some(suffix) => format!("{stem}-edit-{}", sanitize_file_stem(suffix)),
        None => format!("{stem}-edit"),
    };
    let directory = PathBuf::from(output_dir);
    let mut candidate = directory.join(format!("{base}.{extension}"));
    let mut index = 1;
    while candidate.exists() {
        candidate = directory.join(format!("{base}-{index}.{extension}"));
        index += 1;
    }
    candidate
}

fn unique_studio_output_path(name: &str, output_dir: &str, extension: &str) -> PathBuf {
    let stem = sanitize_file_stem(name);
    let base = format!("{stem}-estudio");
    let directory = PathBuf::from(output_dir);
    let mut candidate = directory.join(format!("{base}.{extension}"));
    let mut index = 1;
    while candidate.exists() {
        candidate = directory.join(format!("{base}-{index}.{extension}"));
        index += 1;
    }
    candidate
}

fn studio_preview_key(project: &StudioProject) -> String {
    // El nombre y la fecha no afectan al audio: así la caché se reutiliza.
    let mut audio_state = project.clone();
    audio_state.name.clear();
    audio_state.updated_at = 0;
    let raw = serde_json::to_string(&audio_state).unwrap_or_default();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    "studio-preview-v1".hash(&mut hasher);
    raw.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Devuelve el WAV de la mezcla como bytes crudos (respaldo de reproducción
/// cuando el protocolo `asset://` no puede cargarlo en el elemento de audio).
#[tauri::command]
fn read_studio_preview(app: AppHandle, path: String) -> Result<tauri::ipc::Response, String> {
    let directory = cache_dir(&app, "previews/studio")?;
    let root = fs::canonicalize(&directory).map_err(|error| error.to_string())?;
    let candidate = fs::canonicalize(&path).map_err(|error| error.to_string())?;
    if !candidate.starts_with(&root) {
        return Err("Ruta de mezcla no permitida.".to_string());
    }
    let bytes = fs::read(&candidate).map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn render_studio_preview(app: AppHandle, project: StudioProject) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || render_studio_preview_blocking(&app, &project))
        .await
        .map_err(|error| error.to_string())?
}

fn render_studio_preview_blocking(
    app: &AppHandle,
    project: &StudioProject,
) -> Result<String, String> {
    validate_studio_project(project).map_err(|error| error.to_string())?;
    validate_studio_files(project).map_err(|error| error.to_string())?;
    let directory = cache_dir(app, "previews/studio")?;
    let key = studio_preview_key(project);
    let output = directory.join(format!("{key}.wav"));
    if output.is_file()
        && fs::metadata(&output)
            .map(|metadata| metadata.len() > 128)
            .unwrap_or(false)
    {
        return Ok(output.to_string_lossy().to_string());
    }
    let ffmpeg = vc_core::util::ffmpeg_bin().ok_or_else(|| "FFmpeg no encontrado".to_string())?;
    let temporary = directory.join(format!("{key}.part.wav"));
    let _ = fs::remove_file(&temporary);
    let args = build_studio_preview_args(project, &temporary).map_err(|error| error.to_string())?;
    let result = Command::new(&ffmpeg)
        .args(&args)
        .output()
        .map_err(|error| error.to_string())?;
    if !result.status.success() || !temporary.is_file() {
        let _ = fs::remove_file(&temporary);
        let message = String::from_utf8_lossy(&result.stderr).trim().to_string();
        return Err(if message.is_empty() {
            "No se pudo preparar la mezcla de audio.".to_string()
        } else {
            message
        });
    }
    let _ = fs::remove_file(&output);
    fs::rename(&temporary, &output).map_err(|error| error.to_string())?;
    Ok(output.to_string_lossy().to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StudioHandoffFile {
    name: String,
    path: String,
    muted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StudioHandoffMode {
    Combined,
    Separate,
}

impl StudioHandoffMode {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "combined" => Ok(Self::Combined),
            "separate" => Ok(Self::Separate),
            other => Err(format!("Modo de envío desconocido: {other}")),
        }
    }
}

fn studio_handoff_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .or_else(|_| app.path().app_cache_dir())
        .map_err(|error| error.to_string())?;
    let directory = base.join("studio-handoff");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory)
}

fn run_studio_handoff_ffmpeg(ffmpeg: &Path, args: &[String], output: &Path) -> Result<(), String> {
    let result = Command::new(ffmpeg)
        .args(args)
        .output()
        .map_err(|error| error.to_string())?;
    if !result.status.success() || !output.is_file() {
        let message = String::from_utf8_lossy(&result.stderr).trim().to_string();
        return Err(if message.is_empty() {
            "No se pudo renderizar el audio para el Editor.".to_string()
        } else {
            message
        });
    }
    Ok(())
}

static STUDIO_HANDOFF_SEQ: AtomicU64 = AtomicU64::new(0);

fn render_studio_handoff_blocking(
    app: &AppHandle,
    project: &StudioProject,
    mode: &str,
) -> Result<Vec<StudioHandoffFile>, String> {
    let root = studio_handoff_dir(app)?;
    render_studio_handoff_into(&root, project, mode)
}

fn render_studio_handoff_into(
    root: &Path,
    project: &StudioProject,
    mode: &str,
) -> Result<Vec<StudioHandoffFile>, String> {
    let mode = StudioHandoffMode::parse(mode)?;
    validate_studio_project(project).map_err(|error| error.to_string())?;
    validate_studio_files(project).map_err(|error| error.to_string())?;
    validate_studio_audio_tools(project)?;
    let ffmpeg = vc_core::util::ffmpeg_bin().ok_or_else(|| "FFmpeg no encontrado".to_string())?;
    let timestamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let sequence = STUDIO_HANDOFF_SEQ.fetch_add(1, Ordering::SeqCst);
    let project_name = if project.name.trim().is_empty() {
        "Estudio"
    } else {
        project.name.trim()
    };
    let directory = root.join(format!(
        "{}-{}-{}",
        sanitize_file_stem(project_name),
        timestamp,
        sequence
    ));
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;

    let result = (|| -> Result<Vec<StudioHandoffFile>, String> {
        match mode {
            StudioHandoffMode::Combined => {
                validate_studio_project(project).map_err(|error| error.to_string())?;
                validate_studio_files(project).map_err(|error| error.to_string())?;
                let output =
                    directory.join(format!("{}-mezcla.wav", sanitize_file_stem(project_name)));
                let args = build_studio_preview_args(project, &output)
                    .map_err(|error| error.to_string())?;
                run_studio_handoff_ffmpeg(&ffmpeg, &args, &output)?;
                Ok(vec![StudioHandoffFile {
                    name: format!("Mezcla · {project_name}"),
                    path: output.to_string_lossy().to_string(),
                    muted: false,
                }])
            }
            StudioHandoffMode::Separate => {
                let any_solo = project.tracks.iter().any(|track| track.solo);
                let mut files = Vec::new();
                for (index, track) in project.tracks.iter().enumerate() {
                    let Some(single) = studio_single_track_project(project, &track.id) else {
                        continue;
                    };
                    if validate_studio_project(&single).is_err() {
                        continue;
                    }
                    validate_studio_files(&single).map_err(|error| error.to_string())?;
                    let track_name = if track.name.trim().is_empty() {
                        format!("Pista {}", index + 1)
                    } else {
                        track.name.trim().to_string()
                    };
                    let output = directory.join(format!(
                        "{:02}-{}.wav",
                        index + 1,
                        sanitize_file_stem(&track_name)
                    ));
                    let args = build_studio_track_preview_args(project, &track.id, &output)
                        .map_err(|error| error.to_string())?;
                    run_studio_handoff_ffmpeg(&ffmpeg, &args, &output)?;
                    files.push(StudioHandoffFile {
                        name: track_name,
                        path: output.to_string_lossy().to_string(),
                        muted: track.muted || (any_solo && !track.solo),
                    });
                }
                if files.is_empty() {
                    return Err("No hay pistas con audio para enviar al Editor.".to_string());
                }
                Ok(files)
            }
        }
    })();

    if result.is_err() {
        let _ = fs::remove_dir_all(&directory);
    }
    result
}

#[tauri::command]
async fn render_studio_handoff(
    app: AppHandle,
    project: StudioProject,
    mode: String,
) -> Result<Vec<StudioHandoffFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        render_studio_handoff_blocking(&app, &project, &mode)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[allow(clippy::too_many_arguments)]
fn prepare_studio_export_args(
    project: &StudioProject,
    format: StudioExportFormat,
    bitrate_kbps: Option<u32>,
    mut options: StudioExportOptions,
    partial: &Path,
    job_id: &str,
    ffmpeg: &str,
    cancelled: &Arc<AtomicBool>,
) -> Result<Vec<String>, JobError> {
    if options.normalize_loudness {
        let premix_path = std::env::temp_dir().join(format!(
            "vc-studio-mix-{}-{}.wav",
            std::process::id(),
            sanitize_file_stem(job_id)
        ));
        let _ = fs::remove_file(&premix_path);
        let premix_args = build_studio_premix_args(project, &premix_path)
            .map_err(|error| JobError::Failed(error.to_string()))?;
        if cancelled.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&premix_path);
            return Err(JobError::Cancelled);
        }
        let output = Command::new(ffmpeg).args(&premix_args).output();
        let mut measured = false;
        if let Ok(output) = output
            && output.status.success()
            && premix_path.is_file()
            && let Ok(loudness) = measure_loudness(premix_path.to_string_lossy().as_ref())
            && loudness.integrated_lufs.is_finite()
        {
            measured = true;
            if loudness.integrated_lufs > -69.0 {
                options.linear_gain_db = Some(options.target_lufs - loudness.integrated_lufs);
            } else {
                // Mezcla en silencio: no amplificar ruido de fondo.
                options.normalize_loudness = false;
            }
        }
        if !measured {
            options.normalize_loudness = false;
        }
        let _ = fs::remove_file(&premix_path);
        if cancelled.load(Ordering::SeqCst) {
            return Err(JobError::Cancelled);
        }
    }
    build_studio_export_args(project, format, bitrate_kbps, &options, partial)
        .map_err(|error| JobError::Failed(error.to_string()))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn start_studio_export(
    app: AppHandle,
    state: State<AppState>,
    job_id: String,
    project: StudioProject,
    format: StudioExportFormat,
    bitrate_kbps: Option<u32>,
    normalize_loudness: Option<bool>,
    target_lufs: Option<f64>,
    true_peak_dbtp: Option<f64>,
) -> Result<String, String> {
    validate_studio_project(&project).map_err(|error| error.to_string())?;
    validate_studio_files(&project).map_err(|error| error.to_string())?;
    validate_studio_audio_tools(&project)?;
    let settings = state.settings.lock().unwrap().clone();
    fs::create_dir_all(&settings.output_dir).map_err(|error| error.to_string())?;
    let output = unique_studio_output_path(&project.name, &settings.output_dir, format.extension());
    let output_string = output.to_string_lossy().to_string();
    let partial = partial_path(&output_string);
    let duration = studio_duration(&project);
    let ffmpeg_path = catalog_for(state.inner())?.ffmpeg_path;

    let mut options = StudioExportOptions::from_project(&project);
    if let Some(value) = normalize_loudness {
        options.normalize_loudness = value;
    }
    if let Some(value) = target_lufs {
        options.target_lufs = value;
    }
    if let Some(value) = true_peak_dbtp {
        options.true_peak_dbtp = value;
    }

    let cancelled = Arc::new(AtomicBool::new(false));
    let pid_slot: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));
    state.jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: pid_slot.clone(),
            cancelled: cancelled.clone(),
        },
    );

    let thread_output = output_string.clone();
    let partial_for_worker = partial.clone();
    let project_for_worker = project.clone();
    spawn_job(
        app.clone(),
        job_id,
        cancelled,
        pid_slot,
        "studio",
        move |app, job_id, cancelled, pid_slot| {
            let args = prepare_studio_export_args(
                &project_for_worker,
                format,
                bitrate_kbps,
                options,
                Path::new(&partial_for_worker),
                job_id,
                &ffmpeg_path,
                cancelled,
            )?;
            run_ffmpeg_job(
                app,
                job_id,
                &args,
                &thread_output,
                duration,
                "studio-progress",
                cancelled,
                pid_slot,
                &ffmpeg_path,
                &[],
            )
        },
    );

    Ok(output_string)
}

#[tauri::command]
async fn analyze_vmaf(
    app: AppHandle,
    job_id: String,
    input: String,
    output: String,
    preset_id: String,
    fill: FillMode,
    orientation: Option<Orientation>,
    trim: Option<TrimRange>,
    crop_focus: Option<CropFocus>,
) -> Result<VmafResultPayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        analyze_vmaf_blocking(
            app,
            job_id,
            input,
            output,
            preset_id,
            fill,
            orientation,
            trim,
            crop_focus,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn analyze_vmaf_blocking(
    app: AppHandle,
    job_id: String,
    input: String,
    output: String,
    preset_id: String,
    fill: FillMode,
    orientation: Option<Orientation>,
    trim: Option<TrimRange>,
    crop_focus: Option<CropFocus>,
) -> Result<VmafResultPayload, String> {
    let state = app.state::<AppState>();
    let cancelled = Arc::new(AtomicBool::new(false));
    let pid_slot: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));
    state.jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: pid_slot.clone(),
            cancelled: cancelled.clone(),
        },
    );

    let result = (|| -> Result<VmafResultPayload, String> {
        if !Path::new(&output).is_file() {
            return Err("El archivo exportado ya no existe.".to_string());
        }
        if cancelled.load(Ordering::SeqCst) {
            return Err("Análisis de calidad cancelado.".to_string());
        }

        let input = resolve_input(&input);
        let info = probe_media_core(&input).map_err(|error| error.to_string())?;
        let preset = preset_by_id(&preset_id).map_err(|error| error.to_string())?;
        let catalog = catalog_for(state.inner())?;
        let settings = state.settings.lock().unwrap().clone();
        let options = PlanOptions {
            quality: QualityMode::Max,
            fill,
            orientation,
            trim,
            crop_focus: crop_focus.unwrap_or_default(),
            encoder_preference: settings.encoder_preference,
            encoder_override: None,
            output: PathBuf::from(&output),
            speed: settings.speed,
            enhance: settings.enhance,
            source_profile: Some(source_profile_for(state.inner(), &catalog, &info, &settings.enhance)),
            gpu_omit_cpu_filters: settings.gpu_omit_cpu_filters,
        };
        let plan = plan_encode_core(&info, &preset, &options, &catalog)
            .map_err(|error| error.to_string())?;
        if plan.hdr {
            return Err("VMAF no está disponible para exportaciones HDR en esta fase.".to_string());
        }
        if cancelled.load(Ordering::SeqCst) {
            return Err("Análisis de calidad cancelado.".to_string());
        }

        let log_path =
            std::env::temp_dir().join(format!("vc-vmaf-{}.json", sanitize_file_stem(&job_id)));
        let args = build_vmaf_args(&plan, &log_path).map_err(|error| error.to_string())?;
        let ffmpeg = ffmpeg_with_filter("libvmaf").ok_or_else(|| {
            "Este FFmpeg no incluye libvmaf; instala una versión con --enable-libvmaf.".to_string()
        })?;

        match run_vmaf(
            &app,
            &job_id,
            &plan,
            &args,
            &log_path,
            &cancelled,
            &pid_slot,
            &ffmpeg.to_string_lossy(),
        ) {
            Ok(result) => Ok(result),
            Err(JobError::Cancelled) => Err("Análisis de calidad cancelado.".to_string()),
            Err(JobError::Failed(message)) => Err(message),
        }
    })();

    state.jobs.lock().unwrap().remove(&job_id);
    result
}

fn run_vmaf(
    app: &AppHandle,
    job_id: &str,
    plan: &EncodePlan,
    args: &[String],
    log_path: &Path,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
    ffmpeg: &str,
) -> Result<VmafResultPayload, JobError> {
    let started = Instant::now();
    let _ = fs::remove_file(log_path);
    if cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }

    let mut child = Command::new(ffmpeg)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| JobError::Failed(format!("no se pudo lanzar ffmpeg: {error}")))?;
    *pid_slot.lock().unwrap() = Some(child.id());

    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| JobError::Failed("ffmpeg no expuso stderr".to_string()))?;
    let tail = Arc::new(Mutex::new(Vec::<String>::new()));
    let tail_clone = tail.clone();
    let stderr_thread = thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let mut lines = tail_clone.lock().unwrap();
            if lines.len() >= 80 {
                lines.remove(0);
            }
            lines.push(line);
        }
    });

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| JobError::Failed("ffmpeg no expuso stdout".to_string()))?;

    let mut parser = vc_core::ProgressParser::new(plan.duration_sec);
    let mut last_emit = Instant::now();

    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if cancelled.load(Ordering::SeqCst) {
            let _ = child.kill();
            break;
        }

        let progress = parser.feed(&line).clone();
        if line.starts_with("progress=") && last_emit.elapsed().as_millis() >= 250 {
            let _ = app.emit(
                "vmaf-progress",
                ProgressPayload {
                    job_id: job_id.to_string(),
                    progress,
                },
            );
            last_emit = Instant::now();
        }
    }

    let status = child
        .wait()
        .map_err(|error| JobError::Failed(format!("error esperando a ffmpeg: {error}")))?;
    let _ = stderr_thread.join();
    *pid_slot.lock().unwrap() = None;

    if cancelled.load(Ordering::SeqCst) {
        let _ = fs::remove_file(log_path);
        return Err(JobError::Cancelled);
    }

    if !status.success() {
        let _ = fs::remove_file(log_path);
        let lines = tail.lock().unwrap().clone();
        return Err(JobError::Failed(if lines.is_empty() {
            "FFmpeg terminó con error durante el análisis VMAF.".to_string()
        } else {
            lines.join("\n")
        }));
    }

    let raw = fs::read_to_string(log_path).map_err(|error| {
        JobError::Failed(format!("no se pudo leer el resultado de VMAF: {error}"))
    })?;
    let metrics = parse_vmaf_log(&raw).map_err(|error| JobError::Failed(error.to_string()))?;
    let _ = fs::remove_file(log_path);

    Ok(VmafResultPayload {
        score: metrics.score,
        min_score: metrics.min_score,
        max_score: metrics.max_score,
        frames: metrics.frames,
        elapsed_sec: started.elapsed().as_secs_f64(),
    })
}

/// Resultado de la pasada de IA del Editor: proyecto de un solo clip sobre el
/// intermedio ya compuesto, listo para la búsqueda de calidad y la codificación final.
struct EditorAiWork {
    project: EditorProject,
}

fn editor_ai_fps_target(
    target: Option<EditorExportTarget>,
    requested: Option<u32>,
) -> Option<u32> {
    requested.map(|fps| match target {
        Some(target) => fps.min(target.fps_max.floor().max(1.0) as u32),
        None => fps,
    })
}

/// Decide si la composición necesita superresolución/interpolación con IA.
fn editor_ai_plan(
    project: &EditorProject,
    target: Option<EditorExportTarget>,
    options: &vc_core::quality::EnhanceOptions,
) -> Option<vc_core::quality::ai::AiPrepass> {
    let short = project.canvas.width.min(project.canvas.height).max(1);
    let target_short = target
        .map(|target| target.width.min(target.height))
        .unwrap_or(short);
    vc_core::quality::ai::plan_prepass_dims(
        project.canvas.width,
        project.canvas.height,
        project.canvas.fps,
        Some(target_short),
        options.upscale_ai,
        editor_ai_fps_target(target, options.fps_target),
    )
}

/// Renderiza la composición del Editor con pérdidas mínimas, le aplica la IA
/// (si hace falta y hay herramientas) y devuelve el proyecto sobre el resultado.
/// Devuelve `Ok(None)` si no se aplica IA (se sigue con la exportación normal).
#[allow(clippy::too_many_arguments)]
fn run_editor_ai_prepass(
    app: &AppHandle,
    job_id: &str,
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    stabilization_filters: &HashMap<String, ClipStabilization>,
    tracking_layers: &TrackingLayers,
    options: &vc_core::quality::EnhanceOptions,
    output_format: EditorOutputFormat,
    ffmpeg: &str,
    work_dir: &Path,
    duration: f64,
    lanes: &Arc<Lanes>,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<Option<EditorAiWork>, JobError> {
    use vc_core::quality::ai;
    let emit_note = |message: String| {
        let _ = app.emit(
            "editor-note",
            serde_json::json!({ "jobId": job_id, "message": message }),
        );
    };
    let Some(prepass) = editor_ai_plan(project, target, options) else {
        return Ok(None);
    };
    if output_format.ten_bit {
        emit_note(
            "La IA local trabaja en 8 bits; se exporta sin IA para no perder precisión."
                .to_string(),
        );
        return Ok(None);
    }
    let (nvidia, missing) = ai_prepass_missing(&prepass);
    if !nvidia && !missing.is_empty() {
        emit_note(format!(
            "{} no está instalado (Ajustes → IA local); se exporta sin IA.",
            missing.join(" y ")
        ));
        return Ok(None);
    }
    fs::create_dir_all(work_dir)
        .map_err(|error| JobError::Failed(format!("no se pudo crear la carpeta de IA: {error}")))?;

    // 1) Composición completa a FFV1 + FLAC (títulos, efectos y audio mezclados).
    let intermediate = work_dir.join("composicion.mkv");
    emit_note(format!(
        "{} · preparando la composición del Editor…",
        prepass.describe()
    ));
    let intermediate_format = EditorOutputFormat {
        container: EditorExportContainer::Mkv,
        video_codec: EditorExportVideoCodec::H264,
        audio_codec: EditorExportAudioCodec::Flac,
        audio_bitrate_kbps: None,
        ten_bit: false,
    };
    let intermediate_partial = PathBuf::from(partial_path(
        intermediate.to_string_lossy().as_ref(),
    ));
    let intermediate_args = prepare_editor_export_args(
        project,
        quality,
        None,
        audio_options,
        tonemap,
        None,
        &intermediate_partial,
        job_id,
        ffmpeg,
        "ffv1",
        intermediate_format,
        stabilization_filters,
        tracking_layers,
        &EditorEngine {
            intermediate: true,
            ..Default::default()
        },
        &[],
        cancelled,
    )?;
    run_ffmpeg_job(
        app,
        job_id,
        &intermediate_args,
        intermediate.to_string_lossy().as_ref(),
        duration,
        "editor-progress",
        cancelled,
        pid_slot,
        ffmpeg,
        &[],
    )?;
    if cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }

    // 2) IA sobre el intermedio ya compuesto.
    let info = probe_media_core(intermediate.to_string_lossy().as_ref())
        .map_err(|error| JobError::Failed(error.to_string()))?;
    let target_short = target
        .map(|target| target.width.min(target.height))
        .unwrap_or(info.display_width.min(info.display_height));
    let actual = ai::plan_prepass(
        &info,
        Some(target_short),
        options.upscale_ai,
        editor_ai_fps_target(target, options.fps_target),
    );
    let Some(actual) = actual else {
        return Ok(None);
    };
    let ai_dir = work_dir.join("ia");
    fs::create_dir_all(&ai_dir)
        .map_err(|error| JobError::Failed(format!("no se pudo crear la carpeta de IA: {error}")))?;
    let note_ref = |message: String| emit_note(message);
    let Some(ai_path) = run_ai_engine_prepass(
        &note_ref,
        &actual,
        &info,
        0.0,
        duration,
        &ai_dir,
        ffmpeg,
        lanes,
        cancelled,
        pid_slot,
    )?
    else {
        return Ok(None);
    };
    let ai_info = probe_media_core(ai_path.to_string_lossy().as_ref())
        .map_err(|error| JobError::Failed(error.to_string()))?;
    // El compositor ya no hace falta: libera disco antes de la codificación final.
    let _ = fs::remove_file(&intermediate);
    let synthetic = editor_project_for_rendered_video(
        ai_path.to_string_lossy().as_ref(),
        actual.output_width,
        actual.output_height,
        actual.output_fps(),
        duration,
        ai_info.audio.is_some(),
    );
    emit_note(format!(
        "{} · composición lista ({}×{}, {:.0} fps).",
        actual.describe(),
        actual.output_width,
        actual.output_height,
        actual.output_fps()
    ));
    Ok(Some(EditorAiWork {
        project: synthetic,
    }))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn start_editor_export(
    app: AppHandle,
    state: State<AppState>,
    job_id: String,
    project: EditorProject,
    quality: EditorExportQuality,
    preset_id: Option<String>,
    fill: Option<EditorExportFill>,
    audio_options: Option<AudioExportOptionsPayload>,
    tonemap: Option<TonemapPayload>,
    container: Option<EditorExportContainer>,
    video_codec: Option<EditorExportVideoCodec>,
    audio_codec: Option<EditorExportAudioCodec>,
    audio_bitrate_kbps: Option<u32>,
    ten_bit: Option<bool>,
) -> Result<String, String> {
    validate_editor_project(&project).map_err(|error| error.to_string())?;
    validate_editor_files(&project).map_err(|error| error.to_string())?;
    validate_editor_audio_tools(&project)?;
    let output_format = EditorOutputFormat {
        container: container.unwrap_or_default(),
        video_codec: video_codec.unwrap_or_default(),
        audio_codec: audio_codec.unwrap_or_default(),
        audio_bitrate_kbps,
        ten_bit: ten_bit.unwrap_or(false),
    }
    .normalized()
    .map_err(|error| error.to_string())?;

    let mut preset_slug: Option<String> = None;
    let mut preset_kind = vc_core::PresetKind::Archive;
    let target = match preset_id.as_deref() {
        Some(id) => {
            let preset = preset_by_id(id).map_err(|error| error.to_string())?;
            preset_slug = Some(preset.id.clone());
            preset_kind = preset.kind;
            Some(EditorExportTarget {
                width: preset.video.width.unwrap_or(project.canvas.width),
                height: preset.video.height.unwrap_or(project.canvas.height),
                fill: fill.unwrap_or(EditorExportFill::Fill),
                maxrate_kbps: preset
                    .video
                    .maxrate_mbps
                    .map(|mbps| (mbps * 1000.0).round() as u32),
                bufsize_kbps: preset
                    .video
                    .bufsize_mbps
                    .map(|mbps| (mbps * 1000.0).round() as u32),
                audio_bitrate_kbps: preset.audio.bitrate_kbps,
                fps_max: preset.video.fps_max,
            })
        }
        None => None,
    };

    let audio_payload = audio_options.unwrap_or_default();
    let extra_track_ids = audio_payload.extra_track_ids.clone();
    let audio_options = audio_payload.resolve();
    let tonemap = tonemap.unwrap_or_default().resolve();
    let settings = state.settings.lock().unwrap().clone();
    fs::create_dir_all(&settings.output_dir).map_err(|error| error.to_string())?;
    let (watermark_width, watermark_height) = match target {
        Some(target) => (target.width, target.height),
        None => (project.canvas.width, project.canvas.height),
    };
    let watermark = settings
        .watermark
        .overlay(watermark_width, watermark_height);
    let output = unique_editor_output_path(
        &project.name,
        &settings.output_dir,
        preset_slug.as_deref(),
        output_format.extension(),
    );
    let output_string = output.to_string_lossy().to_string();
    let partial = partial_path(&output_string);
    let duration = editor_duration(&project);

    let catalog = catalog_for(state.inner())?;
    let stabilization_tools = StabilizationTools::new(&catalog, settings.encoder_preference);
    let needs_webp_anim = project
        .assets
        .iter()
        .any(|asset| asset.animated && asset.path.to_ascii_lowercase().ends_with(".webp"))
        || project.graphics.iter().any(|graphic| {
            graphic
                .asset_path
                .as_deref()
                .map(|path| path.to_ascii_lowercase().ends_with(".webp"))
                .unwrap_or(false)
        });
    let ffmpeg_path = if needs_webp_anim {
        vc_core::util::ffmpeg_with_decoder("webp_anim")
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_else(|| catalog.ffmpeg_path.clone())
    } else {
        catalog.ffmpeg_path.clone()
    };
    let encoder_name = choose_editor_encoder(
        &catalog,
        output_format.video_codec,
        // La composición por GPU sube fotogramas de 8 bits. En automático,
        // el modo Calidad/Monstruo codifica por CPU como la conversión.
        if output_format.ten_bit
            || (settings.encoder_preference == EncoderPreference::Auto
                && settings.speed.prefers_software())
        {
            EncoderPreference::Software
        } else {
            settings.encoder_preference
        },
    );
    let lanes = state.lanes.clone();
    let speed = settings.speed;
    let enhance_options = settings.enhance.clone();
    let search_enabled = settings.quality_search;
    let search_dir = cache_dir(&app, "calidad")?.join(format!("editor-{job_id}"));
    let editor_ai_dir = cache_dir(&app, "ia")?.join(format!("editor-{job_id}"));
    let (output_width, output_height) = (watermark_width, watermark_height);
    // SVT-AV1 del build local: mucho más rápido que el del sistema.
    let primary_ffmpeg = if !needs_webp_anim && encoder_name == "libsvtav1" {
        encode_binary(&ffmpeg_path, &encoder_name)
    } else {
        ffmpeg_path.clone()
    };
    let fallback_encoder = match output_format.video_codec {
        EditorExportVideoCodec::H264 if encoder_name != "libx264" => Some("libx264".to_string()),
        EditorExportVideoCodec::Hevc if encoder_name != "libx265" => Some("libx265".to_string()),
        EditorExportVideoCodec::Av1 if encoder_name != "libsvtav1" => {
            Some("libsvtav1".to_string())
        }
        _ => None,
    };

    let cancelled = Arc::new(AtomicBool::new(false));
    let pid_slot: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));

    state.jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: pid_slot.clone(),
            cancelled: cancelled.clone(),
        },
    );

    let thread_output = output_string.clone();
    let partial_for_worker = partial.clone();
    let project_for_worker = project.clone();
    let titles_path = editor_titles_path(Path::new(&partial));
    spawn_job(
        app.clone(),
        job_id,
        cancelled,
        pid_slot,
        "editor",
        move |app, job_id, cancelled, pid_slot| {
            let stabilization_filters = prepare_editor_stabilization_filters(
                app,
                job_id,
                &project_for_worker,
                &stabilization_tools,
                cancelled,
                pid_slot,
            )
            .map_err(|error| {
                cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                error
            })?;
            let mut temporary = TempFiles::default();
            let tracking_layers = prepare_editor_tracking_layers(
                app,
                job_id,
                &project_for_worker,
                &ffmpeg_path,
                &mut temporary,
                cancelled,
            )
            .map_err(|error| {
                cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                error
            })?;
            let note = |message: &str| {
                let _ = app.emit(
                    "editor-note",
                    serde_json::json!({ "jobId": job_id, "message": message }),
                );
            };
            let extra_audio_dir = cache_dir(app, "editor-extra-audio")
                .map_err(|message| {
                    cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                    JobError::Failed(message)
                })?
                .join(format!("{}-{}-{}", sanitize_file_stem(job_id), std::process::id(), job_id.len()));
            let _extra_audio_guard = TempDirGuard(Some(extra_audio_dir.clone()));
            let extra_audio_tracks = prepare_editor_extra_audio_tracks(
                &project_for_worker,
                &extra_track_ids,
                &extra_audio_dir,
                &ffmpeg_path,
                cancelled,
                pid_slot,
            )
            .inspect_err(|_| {
                cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path)
            })?;
            let _ai_guard = TempDirGuard(Some(editor_ai_dir.clone()));
            let ai_work = if enhance_options.upscale_ai || enhance_options.fps_target.is_some() {
                run_editor_ai_prepass(
                    app,
                    job_id,
                    &project_for_worker,
                    quality,
                    target,
                    audio_options,
                    tonemap,
                    &stabilization_filters,
                    &tracking_layers,
                    &enhance_options,
                    output_format,
                    &ffmpeg_path,
                    &editor_ai_dir,
                    duration,
                    &lanes,
                    cancelled,
                    pid_slot,
                )
                .inspect_err(|_| cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path))?
            } else {
                None
            };
            let empty_stabilization: HashMap<String, ClipStabilization> = HashMap::new();
            let empty_tracking = TrackingLayers::default();
            let final_audio_options = EditorAudioExportOptions {
                normalize_loudness: false,
                target_lufs: audio_options.target_lufs,
                true_peak_dbtp: audio_options.true_peak_dbtp,
                linear_gain_db: None,
            };
            let (
                render_project,
                render_tonemap,
                render_watermark,
                render_stabilization,
                render_tracking,
                render_audio_options,
            ) = match &ai_work {
                Some(work) => (
                    &work.project,
                    EditorTonemap::default(),
                    watermark.clone(),
                    &empty_stabilization,
                    &empty_tracking,
                    final_audio_options,
                ),
                None => (
                    &project_for_worker,
                    tonemap,
                    watermark.clone(),
                    &stabilization_filters,
                    &tracking_layers,
                    audio_options,
                ),
            };

            let lane = Lane::for_encoder(&encoder_name);
            let _lane = lanes
                .acquire(lane, cancelled, || {
                    note(&format!("En espera: {} está codificando otro video…", lane.label()))
                })
                .inspect_err(|_| cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path))?;
            let mut engine = EditorEngine {
                speed,
                enhance: editor_enhance_filter(
                    &project_for_worker,
                    &ffmpeg_path,
                    &enhance_options,
                    output_width,
                    output_height,
                    output_format.ten_bit,
                ),
                ..Default::default()
            };
            if search_enabled {
                run_editor_quality_search(
                    app,
                    job_id,
                    &EditorSearchInput {
                        project: render_project,
                        quality,
                        target,
                        tonemap: render_tonemap,
                        watermark: render_watermark.clone(),
                        encoder_name: &encoder_name,
                        output_format,
                        stabilization_filters: render_stabilization,
                        tracking_layers: render_tracking,
                        preset_kind,
                        output_width,
                        output_height,
                    },
                    &mut engine,
                    &ffmpeg_path,
                    &search_dir,
                    cancelled,
                    pid_slot,
                )
                .inspect_err(|_| cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path))?;
            }
            let primary_args = prepare_editor_export_args(
                render_project,
                quality,
                target,
                render_audio_options,
                render_tonemap,
                render_watermark.clone(),
                Path::new(&partial_for_worker),
                job_id,
                &ffmpeg_path,
                &encoder_name,
                output_format,
                render_stabilization,
                render_tracking,
                &engine,
                &extra_audio_tracks,
                cancelled,
            )
            .map_err(|error| {
                cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                error
            })?;
            let primary_result = run_ffmpeg_job(
                app,
                job_id,
                &primary_args,
                &thread_output,
                duration,
                "editor-progress",
                cancelled,
                pid_slot,
                &primary_ffmpeg,
                &[],
            );
            let primary_error = match primary_result {
                Ok(done) => {
                    cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                    return Ok(done);
                }
                Err(JobError::Cancelled) => {
                    cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                    return Err(JobError::Cancelled);
                }
                Err(JobError::Failed(message)) => message,
            };

            let Some(fallback_encoder) = fallback_encoder else {
                cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                return Err(JobError::Failed(primary_error));
            };
            if cancelled.load(Ordering::SeqCst) {
                cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                return Err(JobError::Cancelled);
            }
            let _ = app.emit(
                "editor-note",
                serde_json::json!({
                    "jobId": job_id,
                    "message": "El encoder por hardware falló; reintentando con software."
                }),
            );
            let fallback_args = match prepare_editor_export_args(
                render_project,
                quality,
                target,
                render_audio_options,
                render_tonemap,
                render_watermark,
                Path::new(&partial_for_worker),
                job_id,
                &ffmpeg_path,
                &fallback_encoder,
                output_format,
                render_stabilization,
                render_tracking,
                &EditorEngine {
                    crf: None,
                    ..engine.clone()
                },
                &extra_audio_tracks,
                cancelled,
            ) {
                Ok(args) => args,
                Err(JobError::Cancelled) => {
                    cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                    return Err(JobError::Cancelled);
                }
                Err(JobError::Failed(message)) => {
                    cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
                    return Err(JobError::Failed(format!(
                        "{primary_error}\n\nFallback software:\n{message}"
                    )));
                }
            };
            let fallback_result = run_ffmpeg_job(
                app,
                job_id,
                &fallback_args,
                &thread_output,
                duration,
                "editor-progress",
                cancelled,
                pid_slot,
                &ffmpeg_path,
                &[],
            );
            cleanup_editor_export_files(Path::new(&partial_for_worker), &titles_path);
            match fallback_result {
                Ok(done) => Ok(done),
                Err(JobError::Cancelled) => Err(JobError::Cancelled),
                Err(JobError::Failed(message)) => Err(JobError::Failed(format!(
                    "{primary_error}\n\nFallback software:\n{message}"
                ))),
            }
        },
    );

    Ok(output_string)
}

/// Renderiza cada pista de audio elegida a un WAV temporal, por separado de
/// la mezcla principal, para incrustarla como stream adicional en la salida.
fn prepare_editor_extra_audio_tracks(
    project: &EditorProject,
    track_ids: &[String],
    directory: &Path,
    ffmpeg: &str,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<Vec<vc_core::EditorAdditionalAudioTrack>, JobError> {
    if track_ids.is_empty() {
        return Ok(Vec::new());
    }
    fs::create_dir_all(directory).map_err(|error| {
        JobError::Failed(format!(
            "no se pudo crear la carpeta temporal de pistas de audio: {error}"
        ))
    })?;
    let mut seen: Vec<&str> = Vec::new();
    let mut output: Vec<vc_core::EditorAdditionalAudioTrack> = Vec::new();
    for (index, track_id) in track_ids.iter().enumerate() {
        if seen.contains(&track_id.as_str()) {
            continue;
        }
        seen.push(track_id.as_str());
        let Some(track) = project
            .audio_tracks
            .iter()
            .find(|track| &track.id == track_id)
        else {
            continue;
        };
        let has_clips = project
            .audio_clips
            .iter()
            .any(|clip| clip.track_id == track.id && clip.volume > 0.001);
        if !has_clips {
            continue;
        }
        let mut mix_project = project.clone();
        for clip in &mut mix_project.clips {
            clip.muted = true;
        }
        mix_project.audio_clips = project
            .audio_clips
            .iter()
            .filter(|clip| clip.track_id == track.id)
            .cloned()
            .collect();
        for item in &mut mix_project.audio_tracks {
            item.muted = item.id != track.id;
        }
        let path = directory.join(format!("extra-{index}.wav"));
        let _ = fs::remove_file(&path);
        let Some(args) = vc_core::build_editor_audio_premix_args(&mix_project, &path)
            .map_err(|error| JobError::Failed(error.to_string()))?
        else {
            continue;
        };
        run_process_streaming(Path::new(ffmpeg), &args, cancelled, pid_slot, |_| {})
            .map_err(|error| match error {
                JobError::Cancelled => JobError::Cancelled,
                JobError::Failed(message) => JobError::Failed(format!(
                    "No se pudo preparar la pista de audio «{}»: {message}",
                    track.name
                )),
            })?;
        if !path.is_file() {
            return Err(JobError::Failed(format!(
                "No se pudo generar la pista de audio «{}».",
                track.name
            )));
        }
        output.push(vc_core::EditorAdditionalAudioTrack {
            path: path.to_string_lossy().to_string(),
            title: track.name.clone(),
            language: "und".to_string(),
            is_default: false,
        });
    }
    Ok(output)
}

/// Si la normalización está activa, mide la mezcla sin masterizar y aplica
/// una ganancia lineal exacta antes de construir los argumentos finales.
#[allow(clippy::too_many_arguments)]
fn prepare_editor_export_args(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    mut audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    partial: &Path,
    job_id: &str,
    ffmpeg: &str,
    encoder_name: &str,
    output_format: EditorOutputFormat,
    stabilization_filters: &HashMap<String, ClipStabilization>,
    tracking_layers: &TrackingLayers,
    engine: &EditorEngine,
    extra_audio_tracks: &[vc_core::EditorAdditionalAudioTrack],
    cancelled: &Arc<AtomicBool>,
) -> Result<Vec<String>, JobError> {
    if audio_options.normalize_loudness {
        let premix_path = std::env::temp_dir().join(format!(
            "vc-audio-mix-{}-{}.wav",
            std::process::id(),
            sanitize_file_stem(job_id)
        ));
        let _ = fs::remove_file(&premix_path);
        let premix_args = build_editor_audio_premix_args(project, &premix_path)
            .map_err(|error| JobError::Failed(error.to_string()))?;
        if let Some(args) = premix_args {
            if cancelled.load(Ordering::SeqCst) {
                let _ = fs::remove_file(&premix_path);
                return Err(JobError::Cancelled);
            }
            let output = Command::new(ffmpeg)
                .args(&args)
                .output()
                .map_err(|error| JobError::Failed(format!("no se pudo medir el audio: {error}")));
            let mut measured = false;
            if let Ok(output) = output
                && output.status.success()
                && premix_path.is_file()
                && let Ok(loudness) = measure_loudness(premix_path.to_string_lossy().as_ref())
                && loudness.integrated_lufs.is_finite()
            {
                measured = true;
                if loudness.integrated_lufs > -69.0 {
                    audio_options.linear_gain_db =
                        Some(audio_options.target_lufs - loudness.integrated_lufs);
                } else {
                    // Mezcla en silencio: no amplificar ruido de fondo.
                    audio_options.normalize_loudness = false;
                }
            }
            if !measured {
                audio_options.normalize_loudness = false;
            }
            let _ = fs::remove_file(&premix_path);
        } else {
            audio_options.normalize_loudness = false;
        }
    }
    vc_core::build_editor_args_with_engine_and_audio_tracks(
        project,
        quality,
        target,
        audio_options,
        tonemap,
        watermark,
        encoder_name,
        output_format,
        stabilization_filters,
        tracking_layers,
        engine,
        extra_audio_tracks,
        partial,
    )
    .map_err(|error| JobError::Failed(error.to_string()))
}

/// Mejoras de imagen para la exportación del Editor, medidas sobre el clip
/// de video más largo. El color se deja a las herramientas del Editor.
fn editor_enhance_filter(
    project: &EditorProject,
    ffmpeg: &str,
    options: &vc_core::quality::EnhanceOptions,
    output_width: u32,
    output_height: u32,
    ten_bit: bool,
) -> Option<String> {
    let mut options = options.clone();
    options.auto_color = false;
    options.upscale_ai = false;
    options.fps_target = None;
    let (clip, asset) = project
        .clips
        .iter()
        .filter_map(|clip| {
            let asset = project.assets.iter().find(|asset| {
                asset.id == clip.asset_id && asset.kind == vc_core::EditorAssetKind::Video
            })?;
            Some((clip, asset))
        })
        .max_by(|a, b| {
            (a.0.trim_end_sec - a.0.trim_start_sec).total_cmp(&(b.0.trim_end_sec - b.0.trim_start_sec))
        })?;
    let profile = vc_core::quality::analyze_source(
        Path::new(ffmpeg),
        &asset.path,
        asset.width,
        asset.height,
        clip.trim_start_sec,
        (clip.trim_end_sec - clip.trim_start_sec).max(0.1),
        &options,
    );
    let factor = (output_width as f64 / asset.width.max(1) as f64)
        .min(output_height as f64 / asset.height.max(1) as f64);
    let chain = vc_core::quality::enhancement_chain(&options, &profile, factor, ten_bit);
    let filters: Vec<String> = chain.before_scale.into_iter().chain(chain.after_scale).collect();
    (!filters.is_empty()).then(|| filters.join(","))
}

/// Lo que la búsqueda de calidad del Editor necesita para renderizar muestras.
struct EditorSearchInput<'a> {
    project: &'a EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    encoder_name: &'a str,
    output_format: EditorOutputFormat,
    stabilization_filters: &'a HashMap<String, ClipStabilization>,
    tracking_layers: &'a TrackingLayers,
    preset_kind: vc_core::PresetKind,
    output_width: u32,
    output_height: u32,
}

/// Búsqueda VMAF sobre la composición: renderiza unos tramos de la línea de
/// tiempo sin pérdidas y prueba CRF sobre ellos. Si falla, se exporta con la
/// calidad elegida.
#[allow(clippy::too_many_arguments)]
fn run_editor_quality_search(
    app: &AppHandle,
    job_id: &str,
    input: &EditorSearchInput,
    engine: &mut EditorEngine,
    ffmpeg: &str,
    work_dir: &Path,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<(), JobError> {
    let emit_note = |message: String| {
        let _ = app.emit(
            "editor-note",
            serde_json::json!({ "jobId": job_id, "message": message }),
        );
    };
    let codec = match input.output_format.video_codec {
        EditorExportVideoCodec::H264 => "h264",
        EditorExportVideoCodec::Hevc => "hevc",
        EditorExportVideoCodec::Av1 => "av1",
        EditorExportVideoCodec::Vp9 => return Ok(()),
    };
    if !matches!(input.encoder_name, "libx264" | "libx265" | "libsvtav1") {
        return Ok(());
    }
    let duration = vc_core::editor_duration(input.project);
    if duration < 1.0 {
        return Ok(());
    }
    let Some(vmaf_ffmpeg) = ffmpeg_with_filter("libvmaf") else {
        emit_note("Este FFmpeg no incluye libvmaf; se usa la calidad elegida.".to_string());
        return Ok(());
    };
    let vmaf_ffmpeg = vmaf_ffmpeg.to_string_lossy().to_string();
    let encode_ffmpeg = encode_binary(ffmpeg, input.encoder_name);
    let (width, height) = (input.output_width, input.output_height);
    let windows = vc_core::quality::sample_windows(
        0.0,
        duration,
        vc_core::quality::sample_seconds(width, height),
    );
    let sample_duration: f64 = windows.iter().map(|(_, length)| length).sum();
    let quality_mode = match input.quality {
        EditorExportQuality::Ultra => QualityMode::Ultra,
        EditorExportQuality::High => QualityMode::Max,
        EditorExportQuality::Balanced => QualityMode::Balanced,
    };
    let spec = vc_core::quality::SearchSpec {
        target: vc_core::quality::QualityTarget::for_plan(input.preset_kind, quality_mode, engine.speed),
        scale: vc_core::quality::CrfScale::for_codec(codec),
        start_crf: vc_core::editor_default_crf(input.quality, input.output_format.video_codec),
        duration: sample_duration,
        width,
        height,
        ext: "mkv",
    };
    // En 4K las pruebas usan un preset más rápido (curva prudente).
    let large = width as u64 * height as u64 > 2_300_000;
    let trial_engine = EditorEngine {
        speed: match (large, engine.speed) {
            (false, speed) => speed,
            (true, SpeedMode::Monster) => SpeedMode::Quality,
            (true, _) => SpeedMode::Fast,
        },
        ..Default::default()
    };
    let fps = input
        .target
        .map(|target| target.fps_max.min(input.project.canvas.fps))
        .unwrap_or(input.project.canvas.fps);
    let reference = work_dir.join("referencia.nut");
    let mut cancelled_during = false;

    let result = (|| -> vc_core::Result<vc_core::QualitySearchResult> {
        fs::create_dir_all(work_dir)?;
        emit_note(format!(
            "Analizando calidad: renderizando {} muestra{} de la composición…",
            windows.len(),
            if windows.len() == 1 { "" } else { "s" }
        ));
        let sample_engine = EditorEngine {
            sample_windows: Some(windows.clone()),
            ..engine.clone()
        };
        let args = vc_core::build_editor_args_with_engine(
            input.project,
            input.quality,
            input.target,
            EditorAudioExportOptions::default(),
            input.tonemap,
            input.watermark.clone(),
            input.encoder_name,
            input.output_format,
            input.stabilization_filters,
            input.tracking_layers,
            &sample_engine,
            &reference,
        )?;
        let mut run = |tool: vc_core::SearchTool, args: &[String]| -> vc_core::Result<()> {
            let binary = match tool {
                vc_core::SearchTool::Encode => encode_ffmpeg.as_str(),
                vc_core::SearchTool::Vmaf => vmaf_ffmpeg.as_str(),
            };
            match run_cancellable_process(args, binary, cancelled, pid_slot) {
                Ok(()) => Ok(()),
                Err(JobError::Cancelled) => {
                    cancelled_during = true;
                    Err(vc_core::Error::Other("cancelado".to_string()))
                }
                Err(JobError::Failed(message)) => Err(vc_core::Error::Other(message)),
            }
        };
        // La composición se renderiza con el FFmpeg del Editor (filtros,
        // fuentes, webp animado).
        match run_cancellable_process(&args, ffmpeg, cancelled, pid_slot) {
            Ok(()) => {}
            Err(JobError::Cancelled) => {
                cancelled_during = true;
                return Err(vc_core::Error::Other("cancelado".to_string()));
            }
            Err(JobError::Failed(message)) => return Err(vc_core::Error::Other(message)),
        }
        let trial_args = |crf: u8, output: &Path| {
            vc_core::build_editor_trial_args(
                &reference,
                input.encoder_name,
                input.quality,
                &EditorEngine {
                    crf: Some(crf),
                    ..trial_engine.clone()
                },
                input.output_format,
                input.target,
                fps,
                output,
            )
        };
        let mut note = |message: String| emit_note(message);
        vc_core::quality::search_crf(&spec, &reference, work_dir, &trial_args, &mut run, &mut note)
    })();
    let _ = fs::remove_dir_all(work_dir);
    if cancelled_during || cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }
    match result {
        Ok(result) => {
            emit_note(result.summary());
            engine.crf = Some(result.crf);
        }
        Err(error) => emit_note(format!(
            "No se pudo analizar la calidad ({}); se usa la elegida.",
            truncate_error(&error.to_string(), 160)
        )),
    }
    Ok(())
}

fn kill_all_jobs(state: &AppState) {
    let jobs = state.jobs.lock().unwrap();
    for job in jobs.values() {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(pid) = *job.pid.lock().unwrap() {
            #[cfg(unix)]
            unsafe {
                libc::kill(pid as i32, libc::SIGKILL);
            }
            #[cfg(windows)]
            {
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/F"])
                    .status();
            }
        }
    }
}

/// Sube el límite de archivos abiertos (1024 por defecto en Linux). Cada video
/// del editor usa una docena de descriptores dentro del proceso web, que hereda
/// este límite; al agotarlo WebKit aborta y la ventana se queda congelada.
#[cfg(target_os = "linux")]
fn raise_open_file_limit() {
    const WANTED: libc::rlim_t = 16_384;
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: `limit` es válido durante ambas llamadas.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0 {
            return;
        }
        let target = WANTED.min(limit.rlim_max);
        if limit.rlim_cur < target {
            limit.rlim_cur = target;
            libc::setrlimit(libc::RLIMIT_NOFILE, &limit);
        }
    }
}

/// En Linux, pide a GStreamer/WebKit que prefiera los decodificadores por
/// hardware (NVIDIA NVDEC y VA-API de AMD/Intel) cuando estén instalados.
fn configure_media_acceleration() {
    #[cfg(target_os = "linux")]
    {
        let has_amd_or_intel = fs::read_dir("/sys/class/drm")
            .map(|entries| {
                entries.flatten().any(|entry| {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if !name.starts_with("card") || name.contains('-') {
                        return false;
                    }
                    matches!(
                        fs::read_to_string(entry.path().join("device/vendor"))
                            .unwrap_or_default()
                            .trim()
                            .to_ascii_lowercase()
                            .as_str(),
                        "0x1002" | "0x8086"
                    )
                })
            })
            .unwrap_or(false);
        // SAFETY: se ejecuta al arrancar, antes de crear hilos o el webview.
        unsafe {
            if std::env::var_os("GST_PLUGIN_FEATURE_RANK").is_none() {
                // Ranking alto para decodificadores GPU; si el elemento no está
                // instalado GStreamer lo ignora y usa el siguiente disponible.
                std::env::set_var(
                    "GST_PLUGIN_FEATURE_RANK",
                    "nvh264dec:512,nvh265dec:512,nvav1dec:512,\
                     vah264dec:512,vah265dec:512,vavp9dec:512,\
                     vaapih264dec:512,vaapih265dec:512,vaapivp9dec:512",
                );
            }
            if has_amd_or_intel && std::env::var_os("WEBKIT_GST_ENABLE_LEGACY_VAAPI").is_none() {
                std::env::set_var("WEBKIT_GST_ENABLE_LEGACY_VAAPI", "1");
            }
            // El editor dibuja los videos en un pool oculto y los compone en
            // canvas: hay que permitir que WebKit siga decodificándolos.
            if std::env::var_os("WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS").is_none() {
                std::env::set_var("WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS", "1");
            }
        }
    }
}

/// Ejecuta un proceso leyendo stdout línea a línea (para progreso) mientras
/// drena stderr en otro hilo. Se puede cancelar con `cancel_encode`.
fn run_process_streaming(
    program: &Path,
    args: &[String],
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
    mut on_stdout: impl FnMut(&str),
) -> Result<(String, String), JobError> {
    if cancelled.load(Ordering::SeqCst) {
        return Err(JobError::Cancelled);
    }
    let mut child = Command::new(program)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            JobError::Failed(format!(
                "no se pudo lanzar {}: {error}",
                program.file_name().and_then(|name| name.to_str()).unwrap_or("proceso")
            ))
        })?;
    *pid_slot.lock().unwrap() = Some(child.id());

    let stderr = child.stderr.take();
    let stderr_thread = thread::spawn(move || {
        let mut output = String::new();
        if let Some(stderr) = stderr {
            let mut reader = BufReader::new(stderr);
            let _ = reader.read_to_string(&mut output);
        }
        output
    });

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| JobError::Failed("el proceso no expuso stdout".to_string()))?;
    let mut captured = String::new();
    let mut was_cancelled = false;
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        if cancelled.load(Ordering::SeqCst) {
            was_cancelled = true;
            let _ = child.kill();
            break;
        }
        captured.push_str(&line);
        captured.push('\n');
        on_stdout(&line);
    }
    if cancelled.load(Ordering::SeqCst) {
        was_cancelled = true;
        let _ = child.kill();
    }
    let status = child.wait().map_err(|error| JobError::Failed(error.to_string()))?;
    *pid_slot.lock().unwrap() = None;
    let stderr = stderr_thread.join().unwrap_or_default();
    if was_cancelled {
        return Err(JobError::Cancelled);
    }
    if !status.success() {
        let stderr = stderr.trim();
        let detail = if stderr.is_empty() {
            truncate_error(captured.trim(), 400)
        } else {
            truncate_error(stderr, 400)
        };
        return Err(JobError::Failed(detail));
    }
    Ok((captured, stderr))
}

fn analyze_scenes_error_message(error: JobError) -> String {
    match error {
        JobError::Cancelled => "Análisis de escenas cancelado.".to_string(),
        JobError::Failed(message) => message,
    }
}

/// Detecta cortes de escena en un tramo del video. Emite `scenes-progress`;
/// cancelable con `cancel_encode`.
#[tauri::command]
async fn analyze_scenes(
    app: AppHandle,
    job_id: String,
    input: String,
    start_sec: f64,
    duration_sec: f64,
    threshold: Option<f64>,
    min_shot_sec: Option<f64>,
) -> Result<vc_core::SceneAnalysis, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    let pid_slot: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));
    app.state::<AppState>().jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: pid_slot.clone(),
            cancelled: cancelled.clone(),
        },
    );

    let worker_app = app.clone();
    let worker_job = job_id.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || -> Result<vc_core::SceneAnalysis, String> {
        if !Path::new(&input).is_file() {
            return Err("El video ya no existe.".to_string());
        }
        if !duration_sec.is_finite() || duration_sec <= 0.05 {
            return Err("El clip es demasiado corto para analizar escenas.".to_string());
        }
        let threshold = vc_core::normalize_threshold(
            threshold.unwrap_or(vc_core::DEFAULT_SCENE_THRESHOLD),
        );
        let min_shot = vc_core::normalize_min_shot(
            min_shot_sec.unwrap_or(vc_core::DEFAULT_MIN_SHOT_SEC),
        );
        let ffmpeg = vc_core::util::ffmpeg_bin()
            .ok_or_else(|| "FFmpeg no encontrado.".to_string())?;
        let args = vc_core::build_scdet_args(&input, start_sec, duration_sec, threshold);
        let mut parser = vc_core::ProgressParser::new(duration_sec);
        let mut last_emit = Instant::now();
        let (_, stderr) = run_process_streaming(
            &ffmpeg,
            &args,
            &cancelled,
            &pid_slot,
            |line| {
                let progress = parser.feed(line).clone();
                if line.starts_with("progress=")
                    && last_emit.elapsed() >= Duration::from_millis(200)
                {
                    last_emit = Instant::now();
                    let _ = worker_app.emit(
                        "scenes-progress",
                        serde_json::json!({
                            "jobId": worker_job,
                            "progress": progress,
                        }),
                    );
                }
            },
        )
        .map_err(analyze_scenes_error_message)?;
        Ok(vc_core::finalize_scene_analysis(
            &stderr,
            start_sec,
            duration_sec,
            threshold,
            min_shot,
        ))
    })
    .await;
    app.state::<AppState>().jobs.lock().unwrap().remove(&job_id);
    joined.map_err(|error| error.to_string())?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UploadValidationPayload {
    score: f64,
    min_score: f64,
    max_score: f64,
    frames: u64,
    elapsed_sec: f64,
    analyzed_duration_sec: f64,
    reference_width: u32,
    reference_height: u32,
    reference_fps: f64,
    reference_duration_sec: f64,
    platform: vc_core::PlatformVideoInfo,
    downloaded_bytes: u64,
    note: Option<String>,
}

fn emit_upload_stage(
    app: &AppHandle,
    job_id: &str,
    stage: &str,
    percent: Option<f64>,
    message: &str,
) {
    let _ = app.emit(
        "upload-validation-progress",
        serde_json::json!({
            "jobId": job_id,
            "stage": stage,
            "percent": percent,
            "message": message,
        }),
    );
}

fn parse_download_percent(line: &str) -> Option<u8> {
    if !line.contains("[download]") {
        return None;
    }
    let index = line.find('%')?;
    let before = &line[..index];
    let token = before.split_whitespace().last()?;
    token
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
        .map(|value| value.clamp(0.0, 100.0).round() as u8)
}

fn find_downloaded_file(directory: &Path) -> Option<PathBuf> {
    let mut candidates: Vec<(u64, PathBuf)> = fs::read_dir(directory)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = path.file_name()?.to_string_lossy().to_string();
            if !path.is_file()
                || !name.starts_with("source.")
                || name.ends_with(".part")
                || name.ends_with(".ytdl")
            {
                return None;
            }
            let size = entry.metadata().ok().map(|metadata| metadata.len()).unwrap_or(0);
            (size > 0).then_some((size, path))
        })
        .collect();
    candidates.sort_by_key(|(size, _)| *size);
    candidates.pop().map(|(_, path)| path)
}

fn upload_validation_error(error: JobError) -> String {
    match error {
        JobError::Cancelled => "Validación cancelada.".to_string(),
        JobError::Failed(message) => message,
    }
}

#[allow(clippy::too_many_arguments)]
fn validate_upload_blocking(
    app: &AppHandle,
    job_id: &str,
    master_path: &str,
    url: &str,
    cancelled: &Arc<AtomicBool>,
    pid_slot: &Arc<Mutex<Option<u32>>>,
) -> Result<UploadValidationPayload, String> {
    let started = Instant::now();
    let url = vc_core::validate_publish_url(url).map_err(|error| error.to_string())?;
    let master = PathBuf::from(master_path);
    if !master.is_file() {
        return Err("El máster exportado ya no existe.".to_string());
    }
    let master_info = probe_media_core(master_path).map_err(|error| error.to_string())?;
    if master_info.duration_sec <= 0.0 {
        return Err("El máster no tiene una duración válida.".to_string());
    }
    if master_info.is_hdr {
        return Err(
            "La validación tras publicar no está disponible para másters HDR en esta fase."
                .to_string(),
        );
    }
    let reference_width = master_info.display_width.max(1);
    let reference_height = master_info.display_height.max(1);
    let ytdlp = vc_core::ytdlp_path().ok_or_else(|| {
        "Falta yt-dlp. Instálalo en Ajustes → Herramientas para validar el video publicado."
            .to_string()
    })?;
    let ffmpeg = ffmpeg_with_filter("libvmaf").ok_or_else(|| {
        "Este FFmpeg no incluye libvmaf; instala una versión con --enable-libvmaf.".to_string()
    })?;

    let directory = cache_dir(app, "upload-check")?.join(sanitize_file_stem(job_id));
    let _ = fs::remove_dir_all(&directory);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let _guard = TempDirGuard(Some(directory.clone()));

    emit_upload_stage(app, job_id, "metadata", None, "Consultando el video publicado…");
    let metadata_args = vc_core::build_ytdlp_metadata_args(&url);
    let (metadata_raw, _) = run_process_streaming(
        &ytdlp,
        &metadata_args,
        cancelled,
        pid_slot,
        |_| {},
    )
    .map_err(upload_validation_error)?;
    let selection = vc_core::parse_ytdlp_metadata_for_height(
        &metadata_raw,
        Some(reference_height),
    )
    .map_err(|error| error.to_string())?;

    emit_upload_stage(
        app,
        job_id,
        "download",
        Some(0.0),
        &format!("Descargando la versión publicada (formato {})…", selection.format_id),
    );
    let template = directory.join("source.%(ext)s");
    let download_args = vc_core::build_ytdlp_download_args(
        &url,
        &selection.format_id,
        &template.to_string_lossy(),
    );
    let mut last_percent: Option<u8> = None;
    let mut last_emit = Instant::now();
    let (download_out, _) = run_process_streaming(
        &ytdlp,
        &download_args,
        cancelled,
        pid_slot,
        |line| {
            if let Some(percent) = parse_download_percent(line)
                && last_percent != Some(percent)
                && (percent == 100 || last_emit.elapsed() >= Duration::from_millis(250))
            {
                last_percent = Some(percent);
                last_emit = Instant::now();
                emit_upload_stage(
                    app,
                    job_id,
                    "download",
                    Some(percent as f64),
                    &format!("Descargando la versión publicada… {percent}%"),
                );
            }
        },
    )
    .map_err(|error| match error {
        JobError::Failed(message) if message.trim().is_empty() => {
            JobError::Failed("yt-dlp no pudo descargar el video publicado.".to_string())
        }
        other => other,
    })
    .map_err(upload_validation_error)?;
    let _ = download_out;

    let downloaded = find_downloaded_file(&directory)
        .ok_or_else(|| "yt-dlp no descargó ningún archivo de video.".to_string())?;
    let downloaded_name = downloaded.to_string_lossy().to_string();
    let downloaded_info = probe_media_core(&downloaded_name).map_err(|error| error.to_string())?;
    let downloaded_bytes = fs::metadata(&downloaded).map(|value| value.len()).unwrap_or(0);
    let analyzed_duration = master_info
        .duration_sec
        .min(downloaded_info.duration_sec)
        .max(0.0);
    if analyzed_duration < 0.5 {
        return Err("El video descargado es demasiado corto para compararlo.".to_string());
    }
    let mut notes: Vec<String> = Vec::new();
    if (master_info.duration_sec - downloaded_info.duration_sec).abs() > 1.0 {
        notes.push(format!(
            "La duración difiere: máster {:.1} s y plataforma {:.1} s; se comparó el tramo común.",
            master_info.duration_sec, downloaded_info.duration_sec
        ));
    }
    if !selection.info.video_only {
        notes.push(
            "La plataforma solo ofreció un archivo combinado con audio; se analizó solo el video."
                .to_string(),
        );
    }
    let fps_arg = if master_info.video.fps_rational.trim().is_empty() {
        format!("{:.6}", master_info.video.fps.max(1.0))
    } else {
        master_info.video.fps_rational.clone()
    };
    let log_path = directory.join("vmaf.json");
    let args = vc_core::build_upload_compare_args(
        &downloaded,
        &master,
        analyzed_duration,
        reference_width,
        reference_height,
        &fps_arg,
        &log_path,
    )
    .map_err(|error| error.to_string())?;

    emit_upload_stage(app, job_id, "analyze", Some(0.0), "Comparando calidad con VMAF…");
    let mut parser = vc_core::ProgressParser::new(analyzed_duration);
    let mut last_emit = Instant::now();
    run_process_streaming(
        &ffmpeg,
        &args,
        cancelled,
        pid_slot,
        |line| {
            let progress = parser.feed(line).clone();
            if line.starts_with("progress=")
                && last_emit.elapsed() >= Duration::from_millis(250)
            {
                last_emit = Instant::now();
                let percent = progress.percent;
                let message = match percent {
                    Some(value) => format!("Comparando calidad con VMAF… {:.0}%", value),
                    None => "Comparando calidad con VMAF…".to_string(),
                };
                emit_upload_stage(app, job_id, "analyze", percent, &message);
            }
        },
    )
    .map_err(upload_validation_error)?;
    let raw = fs::read_to_string(&log_path)
        .map_err(|error| format!("no se pudo leer el resultado de VMAF: {error}"))?;
    let metrics = vc_core::parse_vmaf_log(&raw).map_err(|error| error.to_string())?;

    Ok(UploadValidationPayload {
        score: metrics.score,
        min_score: metrics.min_score,
        max_score: metrics.max_score,
        frames: metrics.frames,
        elapsed_sec: started.elapsed().as_secs_f64(),
        analyzed_duration_sec: analyzed_duration,
        reference_width,
        reference_height,
        reference_fps: master_info.video.fps,
        reference_duration_sec: master_info.duration_sec,
        platform: selection.info,
        downloaded_bytes,
        note: if notes.is_empty() {
            None
        } else {
            Some(notes.join(" "))
        },
    })
}

/// Descarga el video publicado y lo compara contra el máster exportado.
/// Emite `upload-validation-progress`; cancelable con `cancel_encode`.
#[tauri::command]
async fn validate_upload(
    app: AppHandle,
    job_id: String,
    master_path: String,
    url: String,
) -> Result<UploadValidationPayload, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    let pid_slot: Arc<Mutex<Option<u32>>> = Arc::new(Mutex::new(None));
    app.state::<AppState>().jobs.lock().unwrap().insert(
        job_id.clone(),
        JobHandle {
            pid: pid_slot.clone(),
            cancelled: cancelled.clone(),
        },
    );
    let worker_app = app.clone();
    let worker_job = job_id.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        validate_upload_blocking(
            &worker_app,
            &worker_job,
            &master_path,
            &url,
            &cancelled,
            &pid_slot,
        )
    })
    .await;
    app.state::<AppState>().jobs.lock().unwrap().remove(&job_id);
    joined.map_err(|error| error.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    raise_open_file_limit();
    configure_media_acceleration();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            start_media_server()?;
            let settings = load_settings(app.handle());
            app.manage(AppState {
                catalog: Mutex::new(None),
                jobs: Mutex::new(HashMap::new()),
                settings: Mutex::new(settings),
                preview: Arc::new(PreviewState::default()),
                source_profiles: Mutex::new(HashMap::new()),
                lanes: Arc::new(Lanes::default()),
                shared_encodes: Arc::new(SharedEncodes::default()),
                recordings: Mutex::new(None),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ai_tools_status,
            ai_install,
            ai_uninstall,
            tools_status,
            tools_install,
            tools_uninstall,
            media_base_url,
            probe_media,
            probe_audio,
            generate_thumbnail,
            generate_image_thumbnail,
            load_custom_font,
            load_lut,
            read_subtitle_file,
            generate_storyboard,
            generate_filmstrip,
            generate_preview_proxy,
            generate_editor_proxy,
            preview_acceleration,
            detect_encoders,
            list_presets,
            plan_encode,
            start_encode,
            cancel_encode,
            get_settings,
            set_settings,
            open_path,
            queue_load,
            queue_save,
            projects::project_default_dir,
            projects::project_save,
            projects::project_open,
            projects::project_relink,
            projects::project_recents,
            projects::project_recovery_save,
            projects::project_recovery_take,
            projects::project_recovery_discard,
            render_studio_preview,
            read_studio_preview,
            render_studio_handoff,
            start_studio_export,
            analyze_studio_clip_loudness,
            detect_audio_silences,
            list_audio_inputs,
            start_audio_recording,
            stop_audio_recording,
            cancel_audio_recording,
            scan_video_folder,
            scan_audio_folder,
            scan_image_folder,
            scan_library_folder,
            library_dir,
            library_scan,
            library_import,
            library_delete,
            library_create_folder,
            library_rename_folder,
            library_delete_folder,
            library_move_item,
            analyze_audio_loudness,
            analyze_voice_level,
            analyze_stabilization,
            generate_audio_waveform,
            render_audio_preview,
            capture_frame,
            analyze_reframe,
            detect_privacy_zones,
            separate_stems,
            enhance_faces,
            track_zone,
            suggest_auto_color,
            list_builtin_stickers,
            telegram_get_token,
            telegram_connection_status,
            telegram_connect,
            telegram_disconnect,
            open_telegram_botfather,
            telegram_forget_token,
            telegram_list_stickers,
            telegram_import_stickers,
            sticker_groups_list,
            sticker_group_create,
            sticker_group_rename,
            sticker_group_set_cover,
            sticker_group_add_content,
            sticker_convert_file,
            analyze_vmaf,
            analyze_scenes,
            validate_upload,
            start_editor_export
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::ExitRequested { .. } = event
            && let Some(state) = app_handle.try_state::<AppState>()
        {
            kill_all_jobs(state.inner());
            if let Ok(mut guard) = state.recordings.lock()
                && let Some(mut active) = guard.take()
            {
                let _ = active.child.kill();
                let _ = active.child.wait();
                let _ = fs::remove_file(&active.path);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn instalar_informa_del_avance_y_se_cancela_con_sus_hijos() {
        let dir = std::env::temp_dir().join(format!("vc-paso-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("descarga");
        let step = |script: &str| vc_core::tools::InstallStep {
            program: "sh",
            args: vec!["-c".into(), script.into(), "sh".into(), file.to_string_lossy().into()],
            message: String::new(),
            download: Some((file.clone(), 100)),
        };
        let cancelled = AtomicBool::new(false);
        let mut seen = Vec::new();
        run_install_step(&step("head -c 50 /dev/zero > \"$1\"; sleep 0.4"), &cancelled, &mut |value| {
            seen.push(value.unwrap())
        })
        .unwrap();
        assert!(seen.contains(&0.5), "{seen:?}");
        let error = run_install_step(&step("echo uno >&2; echo dos >&2; exit 3"), &cancelled, &mut |_| {})
            .unwrap_err();
        assert!(error.to_string().contains("dos"));
        // El hijo escribiría el archivo si sobreviviera a la cancelación.
        let late = dir.join("tarde");
        let started = Instant::now();
        let script = format!("(sleep 0.6; touch '{}') & wait", late.display());
        let result = run_install_step(&step(&script), &cancelled, &mut |_| {
            if started.elapsed() > Duration::from_millis(200) {
                cancelled.store(true, Ordering::SeqCst);
            }
        });
        assert!(result.is_err());
        thread::sleep(Duration::from_millis(700));
        assert!(!late.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn raises_the_open_file_limit() {
        super::raise_open_file_limit();
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: `limit` es válido durante la llamada.
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) },
            0
        );
        assert!(limit.rlim_cur >= limit.rlim_max.min(16_384));
    }

    #[test]
    fn codificaciones_identicas_se_reutilizan() {
        let dir = std::env::temp_dir().join(format!("vc-compartida-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let input = dir.join("fuente.mp4");
        fs::write(&input, b"fuente").unwrap();
        let input = input.to_string_lossy().to_string();
        let args = |output: &str| {
            vec!["-i".to_string(), input.clone(), "-crf".to_string(), "16".to_string(), output.to_string()]
        };
        // La salida no cuenta; cualquier otro argumento sí.
        let key = shared_encode_key(&args("/a/instagram.mp4"), "ffmpeg", &input).unwrap();
        assert_eq!(shared_encode_key(&args("/a/tiktok.mp4"), "ffmpeg", &input), Some(key));
        let mut other = args("/a/tiktok.mp4");
        other[3] = "18".to_string();
        assert_ne!(shared_encode_key(&other, "ffmpeg", &input), Some(key));

        let shared = Arc::new(SharedEncodes::default());
        let cancelled = AtomicBool::new(false);
        // Falla (se suelta sin completar): el siguiente vuelve a codificar.
        let first = shared.claim(key, &cancelled).ok().unwrap();
        assert!(first.is_err());
        drop(first);
        let second = shared.claim(key, &cancelled).ok().unwrap();
        let Err(claim) = second else { panic!("debía codificar") };
        let output = dir.join("instagram.mp4");
        fs::write(&output, b"codificado").unwrap();
        claim.complete(output.clone());
        match shared.claim(key, &cancelled).ok().unwrap() {
            Ok(path) => assert_eq!(path, output),
            Err(_) => panic!("debía reutilizar"),
        }
        // Si el archivo cambió (lo editaron o borraron), se vuelve a codificar.
        fs::write(&output, b"otro contenido distinto").unwrap();
        assert!(shared.claim(key, &cancelled).ok().unwrap().is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn carriles_reparten_gpu_y_cpu() {
        let lanes = Arc::new(Lanes::default());
        let cancelled = AtomicBool::new(false);
        let gpu = lanes.acquire(Lane::Gpu, &cancelled, || {}).ok().unwrap();
        assert!(lanes.is_busy(Lane::Gpu));
        assert!(!lanes.is_busy(Lane::Cpu));
        // La CPU sigue libre mientras la GPU trabaja.
        let cpu = lanes.acquire(Lane::Cpu, &cancelled, || {}).ok().unwrap();
        // Un segundo trabajo de GPU espera hasta que se libere.
        let waiter = {
            let lanes = lanes.clone();
            std::thread::spawn(move || {
                let cancelled = AtomicBool::new(false);
                let mut waited = false;
                let guard = lanes.acquire(Lane::Gpu, &cancelled, || waited = true).ok();
                (guard.is_some(), waited)
            })
        };
        std::thread::sleep(std::time::Duration::from_millis(100));
        drop(gpu);
        assert_eq!(waiter.join().unwrap(), (true, true));
        drop(cpu);
        // Cancelar mientras espera.
        let _busy = lanes.acquire(Lane::Cpu, &cancelled, || {}).ok().unwrap();
        cancelled.store(true, Ordering::SeqCst);
        assert!(matches!(
            lanes.acquire(Lane::Cpu, &cancelled, || {}),
            Err(JobError::Cancelled)
        ));
        assert_eq!(Lane::for_encoder("libsvtav1"), Lane::Cpu);
        assert_eq!(Lane::for_encoder("h264_vaapi"), Lane::Gpu);
    }

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("vc-queue-{}-{name}.json", std::process::id()))
    }

    #[test]
    fn queue_roundtrip() {
        let path = temp_path("roundtrip");
        let _ = fs::remove_file(&path);
        let raw = r#"{"version":1,"items":[],"paused":false,"updatedAt":0}"#;

        state_save_to_path(&path, raw).unwrap();
        let loaded = state_load_from_path(&path).unwrap();
        assert_eq!(loaded.as_deref(), Some(raw));

        let _ = fs::remove_file(path);
    }

    #[test]
    fn queue_rejects_invalid_json() {
        let path = temp_path("invalid");
        let _ = fs::remove_file(&path);

        assert!(state_save_to_path(&path, "{no es json").is_err());
        assert!(!path.exists());

        let _ = fs::remove_file(path);
    }

    #[test]
    fn queue_missing_file_is_none() {
        let path = temp_path("missing");
        let _ = fs::remove_file(&path);
        assert_eq!(state_load_from_path(&path).unwrap(), None);
    }

    #[test]
    fn scan_video_folder_filters_extensions() {
        let directory = std::env::temp_dir().join(format!("vc-scan-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("uno.mp4"), b"x").unwrap();
        fs::write(directory.join("dos.MOV"), b"x").unwrap();
        fs::write(directory.join("tres.txt"), b"x").unwrap();

        let files = scan_video_folder(directory.to_string_lossy().to_string()).unwrap();
        assert_eq!(files.len(), 2);
        assert!(files.iter().any(|path| path.ends_with("uno.mp4")));
        assert!(files.iter().any(|path| path.ends_with("dos.MOV")));

        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn limpieza_de_trf_respeta_limite_y_antiguedad() {
        let dir = temp_path("trf-prune");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let day = Duration::from_secs(24 * 60 * 60);
        for (name, age) in [("viejo.trf", 3), ("medio.trf", 2), ("nuevo.trf", 0)] {
            let path = dir.join(name);
            fs::write(&path, [0u8; 100]).unwrap();
            let file = fs::File::options().append(true).open(&path).unwrap();
            file.set_modified(SystemTime::now() - day * age).unwrap();
        }
        fs::write(dir.join("otro.txt"), [0u8; 1000]).unwrap();
        prune_stabilization_cache(&dir, 250, day);
        assert!(!dir.join("viejo.trf").exists());
        assert!(dir.join("medio.trf").exists());
        prune_stabilization_cache(&dir, 0, day);
        assert!(!dir.join("medio.trf").exists());
        // Lo recién usado no se borra aunque se supere el límite.
        assert!(dir.join("nuevo.trf").exists());
        assert!(dir.join("otro.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn library_kind_detection() {
        assert_eq!(library_kind_for_extension("mp4"), Some("video"));
        assert_eq!(library_kind_for_extension("MOV"), Some("video"));
        assert_eq!(library_kind_for_extension("mp3"), Some("audio"));
        assert_eq!(library_kind_for_extension("flac"), Some("audio"));
        assert_eq!(library_kind_for_extension("png"), Some("image"));
        assert_eq!(library_kind_for_extension("SVG"), Some("image"));
        assert_eq!(library_kind_for_extension("cube"), Some("lut"));
        assert_eq!(library_kind_for_extension("TTF"), Some("font"));
        assert_eq!(library_kind_for_extension("otf"), Some("font"));
        assert_eq!(library_kind_for_extension("txt"), None);
    }

    #[test]
    fn scan_library_folder_filters_all_library_types() {
        let directory = std::env::temp_dir().join(format!("vc-library-scan-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        for name in ["a.mp4", "b.png", "c.svg", "d.cube", "e.flac", "f.txt", "g.ttf"] {
            fs::write(directory.join(name), b"x").unwrap();
        }

        let files = scan_library_folder(directory.to_string_lossy().to_string()).unwrap();
        assert_eq!(files.len(), 6);

        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn library_import_scan_and_delete_roundtrip() {
        let root = std::env::temp_dir().join(format!("vc-library-root-{}", std::process::id()));
        let sources = std::env::temp_dir().join(format!("vc-library-src-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&sources);
        fs::create_dir_all(&sources).unwrap();
        fs::write(sources.join("clip.mp4"), b"video").unwrap();
        fs::write(sources.join("look.CUBE"), b"lut").unwrap();
        fs::write(sources.join("notas.txt"), b"x").unwrap();
        fs::write(sources.join("Titulo.otf"), b"fuente").unwrap();
        library_ensure_dirs(&root).unwrap();

        let result = library_import_into(
            &root,
            &[
                sources.join("clip.mp4").to_string_lossy().to_string(),
                sources.join("look.CUBE").to_string_lossy().to_string(),
                sources.join("notas.txt").to_string_lossy().to_string(),
                sources.join("Titulo.otf").to_string_lossy().to_string(),
            ],
            None,
        );
        assert_eq!(result.items.len(), 3);
        assert_eq!(result.errors.len(), 1);
        assert!(root.join("fuentes").join("Titulo.otf").is_file());
        assert!(result.items.iter().any(|item| item.kind == "video"));
        assert!(result.items.iter().any(|item| item.kind == "lut"));
        assert!(root.join("videos").join("clip.mp4").is_file());
        assert!(root.join("luts").join("look.cube").is_file());
        assert!(sources.join("clip.mp4").is_file());

        let second = library_import_into(
            &root,
            &[sources.join("clip.mp4").to_string_lossy().to_string()],
            None,
        );
        assert_eq!(second.items.len(), 1);
        assert!(second.items[0].name.contains("clip-1"));

        let inside = library_import_into(&root, &[second.items[0].path.clone()], None);
        assert!(inside.items.is_empty());
        assert_eq!(inside.errors.len(), 1);

        let items = library_scan_at(&root).unwrap();
        assert_eq!(items.len(), 4);

        assert!(
            library_delete_in(&root, &sources.join("clip.mp4").to_string_lossy()).is_err()
        );
        library_delete_in(&root, &result.items[0].path).unwrap();
        assert_eq!(library_scan_at(&root).unwrap().len(), 3);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&sources);
    }

    #[test]
    fn library_subfolders_import_move_and_scan() {
        let root = std::env::temp_dir().join(format!("vc-library-folders-{}", std::process::id()));
        let sources = std::env::temp_dir().join(format!("vc-library-folders-src-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&sources);
        fs::create_dir_all(&sources).unwrap();
        fs::write(sources.join("clip.mp4"), b"video").unwrap();
        fs::write(sources.join("foto.png"), b"imagen").unwrap();
        library_ensure_dirs(&root).unwrap();

        let project = library_create_folder_in(&root, "", "Boda 2026").unwrap();
        assert_eq!(project, "Boda 2026");
        assert!(root.join("Boda 2026").is_dir());
        assert!(library_create_folder_in(&root, "", "Boda 2026").is_err());
        assert!(library_create_folder_in(&root, "", "videos").is_err());
        assert!(library_create_folder_in(&root, "", "../fuera").is_err());

        let sub = library_create_folder_in(&root, "Boda 2026", "Música").unwrap();
        assert_eq!(sub, "Boda 2026/Música");

        let imported = library_import_into(
            &root,
            &[
                sources.join("clip.mp4").to_string_lossy().to_string(),
                sources.join("foto.png").to_string_lossy().to_string(),
            ],
            Some("Boda 2026"),
        );
        assert_eq!(imported.items.len(), 2);
        assert_eq!(imported.errors.len(), 0);
        assert!(root.join("Boda 2026").join("clip.mp4").is_file());
        assert!(root.join("Boda 2026").join("foto.png").is_file());
        assert!(imported.items.iter().all(|item| item.folder == "Boda 2026"));

        let moved = library_move_item_in(&root, &imported.items[0].path, "Boda 2026/Música").unwrap();
        assert_eq!(moved.folder, "Boda 2026/Música");
        assert_eq!(moved.kind, "video");
        assert!(!root.join("Boda 2026").join("clip.mp4").exists());
        assert!(root.join("Boda 2026").join("Música").join("clip.mp4").is_file());

        let items = library_scan_at(&root).unwrap();
        assert_eq!(items.len(), 2);
        assert!(items.iter().any(|item| item.folder == "Boda 2026/Música"));
        let folders = library_folders_at(&root).unwrap();
        assert!(folders.contains(&"Boda 2026".to_string()));
        assert!(folders.contains(&"Boda 2026/Música".to_string()));
        assert!(folders.contains(&"videos".to_string()));

        assert!(library_delete_folder_in(&root, "Boda 2026").is_err());
        let renamed = library_rename_folder_in(&root, "Boda 2026/Música", "Audio").unwrap();
        assert_eq!(renamed, "Boda 2026/Audio");
        assert!(library_rename_folder_in(&root, "videos", "otra").is_err());
        assert!(library_delete_folder_in(&root, "videos").is_err());
        assert!(library_move_item_in(&root, &sources.join("clip.mp4").to_string_lossy(), "").is_err());

        let foto = items.iter().find(|item| item.name == "foto.png").unwrap();
        let to_root = library_move_item_in(&root, &foto.path, "").unwrap();
        assert_eq!(to_root.folder, "");
        assert!(library_delete_folder_in(&root, "Boda 2026/Audio").is_err());
        let clip = library_scan_at(&root)
            .unwrap()
            .into_iter()
            .find(|item| item.name == "clip.mp4")
            .unwrap();
        assert!(library_move_item_in(&root, &clip.path, "../fuera").is_err());
        library_delete_in(&root, &clip.path).unwrap();
        assert!(library_delete_folder_in(&root, "Boda 2026/Audio").is_ok());
        assert!(library_delete_folder_in(&root, "Boda 2026").is_ok());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&sources);
    }

    #[test]
    fn envio_estudio_genera_combinada_y_separadas_con_ffmpeg() {
        use vc_core::{
            StudioAsset, StudioClip, StudioDucking, StudioMaster, StudioTrack, StudioTrackRole,
        };

        let Some(ffmpeg) = vc_core::util::ffmpeg_bin() else {
            return;
        };
        let root = std::env::temp_dir().join(format!("vc-handoff-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let sources = root.join("sources");
        fs::create_dir_all(&sources).unwrap();
        let first = sources.join("voz.wav");
        let second = sources.join("musica.wav");
        for (path, frequency) in [(&first, "440"), (&second, "660")] {
            let status = Command::new(&ffmpeg)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("sine=frequency={frequency}:duration=4"),
                    "-ar",
                    "48000",
                    "-ac",
                    "2",
                    path.to_string_lossy().as_ref(),
                ])
                .status()
                .unwrap();
            assert!(status.success());
        }
        let project = StudioProject {
            version: 1,
            name: "Envío".into(),
            sample_rate: 48_000,
            tracks: vec![
                StudioTrack {
                    id: "t1".into(),
                    name: "Voz".into(),
                    volume: 1.0,
                    muted: false,
                    solo: false,
                    role: StudioTrackRole::Neutral,
                    ducking: StudioDucking::default(),
                },
                StudioTrack {
                    id: "t2".into(),
                    name: "Música".into(),
                    volume: 0.5,
                    muted: true,
                    solo: false,
                    role: StudioTrackRole::Neutral,
                    ducking: StudioDucking::default(),
                },
            ],
            clips: vec![
                StudioClip {
                    id: "c1".into(),
                    asset_id: "a1".into(),
                    track_id: "t1".into(),
                    start_sec: 0.5,
                    trim_start_sec: 0.5,
                    trim_end_sec: 3.0,
                    volume: 1.0,
                    fade_in_sec: 0.2,
                    fade_out_sec: 0.2,
                    speed: 1.0,
                    muted: false,
                    fx: AudioFx::default(),
                },
                StudioClip {
                    id: "c2".into(),
                    asset_id: "a2".into(),
                    track_id: "t2".into(),
                    start_sec: 1.0,
                    trim_start_sec: 0.0,
                    trim_end_sec: 2.0,
                    volume: 0.8,
                    fade_in_sec: 0.0,
                    fade_out_sec: 0.0,
                    speed: 1.0,
                    muted: false,
                    fx: AudioFx::default(),
                },
            ],
            assets: vec![
                StudioAsset {
                    id: "a1".into(),
                    path: first.to_string_lossy().to_string(),
                    duration_sec: 4.0,
                },
                StudioAsset {
                    id: "a2".into(),
                    path: second.to_string_lossy().to_string(),
                    duration_sec: 4.0,
                },
            ],
            master: StudioMaster::default(),
            updated_at: 0,
        };
        let peak = |path: &str| -> i32 {
            let bytes = fs::read(path).unwrap();
            let start = bytes
                .windows(4)
                .position(|window| window == b"data")
                .unwrap()
                + 8;
            bytes[start..]
                .chunks_exact(2)
                .map(|chunk| i16::from_le_bytes([chunk[0], chunk[1]]) as i32)
                .map(i32::abs)
                .max()
                .unwrap_or(0)
        };

        let dest = root.join("handoff");
        fs::create_dir_all(&dest).unwrap();
        let combined = render_studio_handoff_into(&dest, &project, "combined").unwrap();
        assert_eq!(combined.len(), 1);
        assert!(combined[0].name.starts_with("Mezcla"));
        assert!(!combined[0].muted);
        let combined_info = probe_audio_core(&combined[0].path).unwrap();
        assert!((combined_info.duration_sec - 3.0).abs() < 0.15);
        assert_eq!(combined_info.sample_rate, 48_000);
        assert_eq!(combined_info.channels, 2);
        assert!(peak(&combined[0].path) > 500);

        let separate = render_studio_handoff_into(&dest, &project, "separate").unwrap();
        assert_eq!(separate.len(), 2);
        assert_eq!(separate[0].name, "Voz");
        assert_eq!(separate[1].name, "Música");
        assert!(!separate[0].muted);
        assert!(separate[1].muted);
        for item in &separate {
            let info = probe_audio_core(&item.path).unwrap();
            assert!((info.duration_sec - 3.0).abs() < 0.15);
        }
        assert!(peak(&separate[0].path) > peak(&separate[1].path));

        let mut solo_project = project.clone();
        solo_project.tracks[1].muted = false;
        solo_project.tracks[1].solo = true;
        let solo = render_studio_handoff_into(&dest, &solo_project, "separate").unwrap();
        assert_eq!(solo.len(), 2);
        assert!(solo[0].muted);
        assert!(!solo[1].muted);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn servidor_medios_sirve_rangos_con_cors() {
        let directory = std::env::temp_dir().join(format!("vc-media-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        let file = directory.join("clip.mp4");
        fs::write(&file, b"0123456789abcdef").unwrap();
        let canonical = fs::canonicalize(&file).unwrap();
        let encoded = canonical.to_string_lossy().replace('/', "%2F");
        let port = start_media_server().unwrap();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(
            stream,
            "GET /media/{encoded} HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=4-9\r\n\r\n"
        )
        .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        assert!(response.starts_with("HTTP/1.1 206 Partial Content"));
        assert!(response.contains("Access-Control-Allow-Origin: *"));
        assert!(response.contains("Content-Range: bytes 4-9/16"));
        assert!(response.ends_with("456789"));
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn telegram_detecta_stickers_ya_importados() {
        let directory =
            std::env::temp_dir().join(format!("vc-telegram-dup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        let sticker = vc_core::telegram::TelegramSticker {
            index: 0,
            file_id: "file-1".to_string(),
            file_unique_id: "unique-1".to_string(),
            emoji: "😀".to_string(),
            width: 512,
            height: 512,
            is_animated: true,
            is_video: false,
            thumbnail_file_id: None,
        };
        let mut manifest = load_telegram_manifest(&directory);
        assert!(telegram_imported_file_name(&directory, &manifest, &sticker).is_none());

        // Import antiguo sin manifiesto: se detecta por el prefijo del nombre.
        fs::write(directory.join("01 😀.webp"), b"webp").unwrap();
        assert_eq!(
            telegram_imported_file_name(&directory, &manifest, &sticker).as_deref(),
            Some("01 😀.webp")
        );
        telegram_register_imported_sticker(
            &directory,
            &mut manifest,
            "MiPack",
            &sticker,
            "01 😀.webp".to_string(),
        )
        .unwrap();
        let reloaded = load_telegram_manifest(&directory);
        assert_eq!(reloaded.pack_name, "MiPack");
        assert!(reloaded.stickers.contains_key("unique-1"));
        assert_eq!(
            telegram_imported_file_name(&directory, &reloaded, &sticker).as_deref(),
            Some("01 😀.webp")
        );

        // Si el usuario borra el archivo de la Biblioteca, se puede reimportar.
        fs::remove_file(directory.join("01 😀.webp")).unwrap();
        assert!(telegram_imported_file_name(&directory, &reloaded, &sticker).is_none());
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn grupo_de_stickers_guarda_nombre_y_portada() {
        let directory =
            std::env::temp_dir().join(format!("vc-sticker-group-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join(".vc-sticker-cover.png"), b"png").unwrap();
        let manifest = TelegramPackManifest {
            title: Some("Mis favoritos".to_string()),
            cover: Some(".vc-sticker-cover.png".to_string()),
            ..Default::default()
        };
        save_telegram_manifest(&directory, &manifest).unwrap();
        let view = sticker_group_view("imagenes/Stickers/MisFavoritos", &directory, "custom");
        assert_eq!(view.title, "Mis favoritos");
        assert_eq!(view.kind, "custom");
        assert!(
            view.cover_path
                .as_deref()
                .is_some_and(|path| path.ends_with(".vc-sticker-cover.png"))
        );

        let loaded = load_telegram_manifest(&directory);
        assert_eq!(loaded.title.as_deref(), Some("Mis favoritos"));
        assert_eq!(loaded.cover.as_deref(), Some(".vc-sticker-cover.png"));
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn progreso_de_descarga_y_filtro_de_audio() {
        assert_eq!(
            parse_download_percent("[download]  42.7% of 10.00MiB at 1.00MiB/s"),
            Some(43)
        );
        assert_eq!(parse_download_percent("[download] 100% of 3MiB"), Some(100));
        assert_eq!(parse_download_percent("sin porcentaje"), None);
        assert_eq!(parse_download_percent("texto 12% %"), None);

        let mut plan = EncodePlan {
            input: "/tmp/v.mp4".into(),
            output: "/tmp/o.mp4".into(),
            preset_id: "tiktok".into(),
            preset_label: "TikTok".into(),
            platform: "tiktok".into(),
            duration_sec: 2.0,
            trim_sec: None,
            trim_start_sec: None,
            trim_end_sec: None,
            trim_warning: None,
            width: 1080,
            height: 1920,
            fps: 30.0,
            fps_arg: "30".into(),
            codec: "h264".into(),
            profile: "high".into(),
            level: "4.0".into(),
            encoder: "libx264".into(),
            encoder_kind: EncoderKind::Software,
            crf: 18,
            maxrate_kbps: None,
            bufsize_kbps: None,
            gop: 60,
            scene_cut: false,
            speed: SpeedMode::Quality,
            pix_fmt: "yuv420p".into(),
            filters: vec![],
            filter_complex: None,
            vaapi: None,
            source_filter: None,
            source_full_range: false,
            pre_filter: None,
            blur: false,
            tonemap: false,
            source_hdr: false,
            hdr: false,
            hdr_format: None,
            color_primaries: "bt709".into(),
            color_transfer: "bt709".into(),
            colorspace: "bt709".into(),
            color_range: "tv".into(),
            color_tags: true,
            x265_params: None,
            audio: Some(vc_core::AudioPlan {
                bitrate_kbps: 128,
                sample_rate: 48_000,
                channels: 2,
            }),
            audio_input: None,
            audio_filter: Some("volume=1.000dB,alimiter=limit=0.89:level=false".into()),
            container: "mp4".into(),
            faststart: true,
            estimated_size_bytes: 0,
            warnings: vec![],
            watermark: None,
            quality_search: None,
            quality_rate: false,
        };
        prepend_audio_filter(&mut plan, "arnndn=m='/tmp/std.rnnn':mix=1.0");
        let filter = plan.audio_filter.clone().unwrap();
        assert!(filter.starts_with("arnndn="));
        assert!(filter.contains(",volume=1.000dB"));
        plan.audio = None;
        prepend_audio_filter(&mut plan, "otro");
        assert!(plan.audio_filter.unwrap().starts_with("arnndn="));
    }
}

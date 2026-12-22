//! Proyecto de audio del Estudio: mezcla multipista, previsualización y
//! exportación con FFmpeg.

use crate::audio::{
    AudioFx, AudioLoudness, DEFAULT_TARGET_LUFS, DEFAULT_TRUE_PEAK_DBTP,
    loudness_normalization_filters, parse_ebur128_summary, sidechain_compress_filter,
};
use crate::error::{Error, Result};
use crate::util::ffmpeg_bin;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::Command;

pub const STUDIO_SCHEMA_VERSION: u32 = 2;
const MIN_CLIP_SOURCE_SEC: f64 = 0.02;
const MIN_SPEED: f64 = 0.25;
const MAX_SPEED: f64 = 4.0;
const MAX_VOLUME: f64 = 4.0;

fn default_version() -> u32 {
    STUDIO_SCHEMA_VERSION
}

fn default_sample_rate() -> u32 {
    48_000
}

fn default_volume() -> f64 {
    1.0
}

fn default_speed() -> f64 {
    1.0
}

fn default_target_lufs() -> f64 {
    DEFAULT_TARGET_LUFS
}

fn default_true_peak() -> f64 {
    DEFAULT_TRUE_PEAK_DBTP
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioProject {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_sample_rate")]
    pub sample_rate: u32,
    #[serde(default)]
    pub tracks: Vec<StudioTrack>,
    #[serde(default)]
    pub clips: Vec<StudioClip>,
    #[serde(default)]
    pub assets: Vec<StudioAsset>,
    #[serde(default)]
    pub master: StudioMaster,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioMaster {
    #[serde(default = "default_true")]
    pub normalize_loudness: bool,
    #[serde(default = "default_target_lufs")]
    pub target_lufs: f64,
    #[serde(default = "default_true_peak")]
    pub true_peak_dbtp: f64,
}

impl Default for StudioMaster {
    fn default() -> Self {
        Self {
            normalize_loudness: true,
            target_lufs: DEFAULT_TARGET_LUFS,
            true_peak_dbtp: DEFAULT_TRUE_PEAK_DBTP,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum StudioTrackRole {
    #[default]
    Neutral,
    Voz,
    Musica,
    Efectos,
}

fn default_duck_amount() -> f64 {
    12.0
}

fn default_duck_attack() -> f64 {
    20.0
}

fn default_duck_release() -> f64 {
    350.0
}

fn default_duck_sensitivity() -> f64 {
    0.5
}

/// Auto-ducking de una pista de Estudio (mismo comportamiento que el Editor).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioDucking {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_duck_amount")]
    pub reduction_db: f64,
    #[serde(default = "default_duck_attack")]
    pub attack_ms: f64,
    #[serde(default = "default_duck_release")]
    pub release_ms: f64,
    #[serde(default = "default_duck_sensitivity")]
    pub sensitivity: f64,
}

impl Default for StudioDucking {
    fn default() -> Self {
        Self {
            enabled: false,
            reduction_db: default_duck_amount(),
            attack_ms: default_duck_attack(),
            release_ms: default_duck_release(),
            sensitivity: default_duck_sensitivity(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioTrack {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub solo: bool,
    #[serde(default)]
    pub role: StudioTrackRole,
    #[serde(default)]
    pub ducking: StudioDucking,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioClip {
    pub id: String,
    pub asset_id: String,
    pub track_id: String,
    #[serde(default)]
    pub start_sec: f64,
    #[serde(default)]
    pub trim_start_sec: f64,
    #[serde(default)]
    pub trim_end_sec: f64,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub fx: AudioFx,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioAsset {
    pub id: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum StudioExportFormat {
    #[default]
    Wav,
    Mp3,
    M4a,
    Flac,
    Ogg,
}

impl StudioExportFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Wav => "wav",
            Self::Mp3 => "mp3",
            Self::M4a => "m4a",
            Self::Flac => "flac",
            Self::Ogg => "ogg",
        }
    }

    pub fn uses_bitrate(self) -> bool {
        matches!(self, Self::Mp3 | Self::M4a | Self::Ogg)
    }

    /// Códec y parámetros de salida para el formato elegido.
    pub fn codec_args(self, bitrate_kbps: Option<u32>) -> Vec<String> {
        let bitrate = bitrate_kbps
            .filter(|value| (32..=512).contains(value))
            .unwrap_or(192);
        match self {
            Self::Wav => vec!["-c:a".into(), "pcm_s16le".into()],
            Self::Mp3 => vec![
                "-c:a".into(),
                "libmp3lame".into(),
                "-b:a".into(),
                format!("{bitrate}k"),
            ],
            Self::M4a => vec![
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                format!("{bitrate}k"),
            ],
            Self::Flac => vec!["-c:a".into(), "flac".into()],
            Self::Ogg => vec![
                "-c:a".into(),
                "libopus".into(),
                "-b:a".into(),
                format!("{bitrate}k"),
            ],
        }
    }
}

/// Opciones de masterizado para la exportación.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudioExportOptions {
    #[serde(default)]
    pub normalize_loudness: bool,
    #[serde(default = "default_target_lufs")]
    pub target_lufs: f64,
    #[serde(default = "default_true_peak")]
    pub true_peak_dbtp: f64,
    /// Ganancia lineal calculada tras medir la premezcla (segunda pasada).
    #[serde(default)]
    pub linear_gain_db: Option<f64>,
}

impl Default for StudioExportOptions {
    fn default() -> Self {
        Self {
            normalize_loudness: false,
            target_lufs: DEFAULT_TARGET_LUFS,
            true_peak_dbtp: DEFAULT_TRUE_PEAK_DBTP,
            linear_gain_db: None,
        }
    }
}

impl StudioExportOptions {
    pub fn from_project(project: &StudioProject) -> Self {
        Self {
            normalize_loudness: project.master.normalize_loudness,
            target_lufs: project.master.target_lufs,
            true_peak_dbtp: project.master.true_peak_dbtp,
            linear_gain_db: None,
        }
    }
}

pub fn normalize_sample_rate(sample_rate: u32) -> u32 {
    match sample_rate {
        44_100 | 48_000 => sample_rate,
        8_000..=192_000 => sample_rate,
        _ => 48_000,
    }
}

fn normalize_speed(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(MIN_SPEED, MAX_SPEED)
    } else {
        1.0
    }
}

fn normalize_volume(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, MAX_VOLUME)
    } else {
        1.0
    }
}

fn normalize_sec(value: f64) -> f64 {
    if value.is_finite() {
        value.max(0.0)
    } else {
        0.0
    }
}

/// Duración en el timeline de un clip (ya aplicada la velocidad).
pub fn studio_clip_duration(clip: &StudioClip) -> f64 {
    let source = (normalize_sec(clip.trim_end_sec) - normalize_sec(clip.trim_start_sec)).max(0.0);
    source / normalize_speed(clip.speed)
}

pub fn studio_clip_end(clip: &StudioClip) -> f64 {
    normalize_sec(clip.start_sec) + studio_clip_duration(clip)
}

/// Duración total del proyecto según el último clip del timeline.
pub fn studio_duration(project: &StudioProject) -> f64 {
    project
        .clips
        .iter()
        .map(studio_clip_end)
        .fold(0.0_f64, f64::max)
}

fn has_solo_track(project: &StudioProject) -> bool {
    project.tracks.iter().any(|track| track.solo)
}

fn clip_is_audible(clip: &StudioClip, track: &StudioTrack, any_solo: bool) -> bool {
    if track.muted || (any_solo && !track.solo) {
        return false;
    }
    if clip.muted {
        return false;
    }
    if normalize_volume(clip.volume) <= 0.0005 || normalize_volume(track.volume) <= 0.0005 {
        return false;
    }
    let source = normalize_sec(clip.trim_end_sec) - normalize_sec(clip.trim_start_sec);
    source > MIN_CLIP_SOURCE_SEC
}

struct StudioSource<'a> {
    input_index: usize,
    clip: &'a StudioClip,
    track: &'a StudioTrack,
}

fn collect_sources<'a>(
    project: &'a StudioProject,
    assets: &HashMap<&str, &'a StudioAsset>,
) -> Vec<StudioSource<'a>> {
    let tracks: HashMap<&str, &StudioTrack> = project
        .tracks
        .iter()
        .map(|track| (track.id.as_str(), track))
        .collect();
    let any_solo = has_solo_track(project);
    let mut sources = Vec::new();
    for clip in &project.clips {
        let Some(track) = tracks.get(clip.track_id.as_str()).copied() else {
            continue;
        };
        if !clip_is_audible(clip, track, any_solo) {
            continue;
        }
        if !assets.contains_key(clip.asset_id.as_str()) {
            continue;
        }
        let input_index = sources.len();
        sources.push(StudioSource {
            input_index,
            clip,
            track,
        });
    }
    sources
}

/// Fuentes para renderizar una sola pista: siempre la pista destino (aunque
/// esté silenciada o en solo) y, si esa pista usa auto-ducking, las pistas de
/// voz que alimentan el sidechain sin mezclarse en la salida.
fn collect_sources_for_track<'a>(
    project: &'a StudioProject,
    assets: &HashMap<&str, &'a StudioAsset>,
    track_id: &str,
) -> Vec<StudioSource<'a>> {
    let tracks: HashMap<&str, &StudioTrack> = project
        .tracks
        .iter()
        .map(|track| (track.id.as_str(), track))
        .collect();
    let target_track = tracks.get(track_id).copied();
    let needs_sidechain = target_track
        .map(|track| track.ducking.enabled && track.role != StudioTrackRole::Voz)
        .unwrap_or(false);
    let any_solo = has_solo_track(project);
    let mut sources = Vec::new();
    for clip in &project.clips {
        let Some(track) = tracks.get(clip.track_id.as_str()).copied() else {
            continue;
        };
        if !assets.contains_key(clip.asset_id.as_str()) {
            continue;
        }
        if clip.track_id == track_id {
            let mut audible = track.clone();
            audible.muted = false;
            audible.solo = false;
            if !clip_is_audible(clip, &audible, false) {
                continue;
            }
        } else {
            if !needs_sidechain || track.role != StudioTrackRole::Voz {
                continue;
            }
            if !clip_is_audible(clip, track, any_solo) {
                continue;
            }
        }
        let input_index = sources.len();
        sources.push(StudioSource {
            input_index,
            clip,
            track,
        });
    }
    sources
}

/// Comprueba que el proyecto tenga clips audibles y referencias válidas.
pub fn validate_studio_project(project: &StudioProject) -> Result<()> {
    let tracks: HashMap<&str, &StudioTrack> = project
        .tracks
        .iter()
        .map(|track| (track.id.as_str(), track))
        .collect();
    let assets: HashMap<&str, &StudioAsset> = project
        .assets
        .iter()
        .map(|asset| (asset.id.as_str(), asset))
        .collect();

    for clip in &project.clips {
        if !tracks.contains_key(clip.track_id.as_str()) {
            return Err(Error::Other(format!(
                "El clip {} pertenece a una pista que no existe.",
                clip.id
            )));
        }
        if !assets.contains_key(clip.asset_id.as_str()) {
            return Err(Error::Other(format!(
                "El clip {} referencia un audio que no está en la biblioteca.",
                clip.id
            )));
        }
    }

    let duration = studio_duration(project);
    if duration <= 0.0 {
        return Err(Error::Other(
            "El proyecto no tiene clips de audio en la pista.".to_string(),
        ));
    }

    if collect_sources(project, &assets).is_empty() {
        return Err(Error::Other(
            "No hay clips audibles: revisa silencios, volumen o pistas en solo.".to_string(),
        ));
    }

    Ok(())
}

/// Comprueba que existan los archivos de los clips audibles.
pub fn validate_studio_files(project: &StudioProject) -> Result<()> {
    let assets: HashMap<&str, &StudioAsset> = project
        .assets
        .iter()
        .map(|asset| (asset.id.as_str(), asset))
        .collect();
    let sources = collect_sources(project, &assets);
    for source in sources {
        let Some(asset) = assets.get(source.clip.asset_id.as_str()) else {
            continue;
        };
        let path = Path::new(&asset.path);
        if asset.path.is_empty() || !path.is_file() {
            return Err(Error::FileNotFound(path.to_path_buf()));
        }
    }
    Ok(())
}

fn atempo_filters(speed: f64) -> String {
    let speed = normalize_speed(speed);
    if (speed - 1.0).abs() < 0.0005 {
        return String::new();
    }
    let mut remaining = speed;
    let mut parts: Vec<f64> = Vec::new();
    while remaining > 2.0 {
        parts.push(2.0);
        remaining /= 2.0;
    }
    while remaining < 0.5 {
        parts.push(0.5);
        remaining /= 0.5;
    }
    parts.push(remaining);
    parts
        .iter()
        .map(|value| format!(",atempo={value:.4}"))
        .collect()
}

enum StudioMastering<'a> {
    Raw,
    Standard,
    Normalized(&'a StudioExportOptions),
}

fn mastering_filter(mastering: &StudioMastering) -> String {
    match mastering {
        StudioMastering::Raw => String::new(),
        StudioMastering::Standard => ",alimiter=limit=0.98:level=false".to_string(),
        StudioMastering::Normalized(options) => {
            if let Some(gain_db) = options.linear_gain_db.filter(|value| value.is_finite()) {
                let peak = if options.true_peak_dbtp.is_finite() {
                    options.true_peak_dbtp.clamp(-9.0, 0.0)
                } else {
                    DEFAULT_TRUE_PEAK_DBTP
                };
                let linear_limit = 10f64.powf(peak / 20.0).clamp(0.06, 1.0);
                format!(
                    ",volume={:.3}dB,alimiter=limit={linear_limit:.6}:level=false",
                    gain_db.clamp(-60.0, 60.0)
                )
            } else {
                loudness_normalization_filters(options.target_lufs, options.true_peak_dbtp)
            }
        }
    }
}

fn sound_format_args(sample_rate: u32) -> String {
    format!("aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo")
}

fn append_source_chain(graph: &mut String, source: &StudioSource, sample_rate: u32) {
    let clip = source.clip;
    let label = format!("as{}", source.input_index);
    let timeline_duration = studio_clip_duration(clip);
    let source_span = (normalize_sec(clip.trim_end_sec) - normalize_sec(clip.trim_start_sec))
        .max(MIN_CLIP_SOURCE_SEC);
    let gain =
        (normalize_volume(clip.volume) * normalize_volume(source.track.volume)).clamp(0.0, 16.0);
    let fx = clip.fx.filters();
    let atempo = atempo_filters(clip.speed);

    let mut chain = format!(
        "[{}:a]atrim=end={source_span:.3},asetpts=PTS-STARTPTS,{}{fx}{atempo},volume={gain:.3}",
        source.input_index,
        sound_format_args(sample_rate)
    );

    let fade_in = normalize_sec(clip.fade_in_sec).clamp(0.0, timeline_duration);
    if fade_in > 0.001 {
        chain.push_str(&format!(",afade=t=in:st=0:d={fade_in:.3}"));
    }
    let fade_out = normalize_sec(clip.fade_out_sec).clamp(0.0, timeline_duration);
    if fade_out > 0.001 {
        let fade_start = (timeline_duration - fade_out).max(0.0);
        chain.push_str(&format!(",afade=t=out:st={fade_start:.3}:d={fade_out:.3}"));
    }
    let delay_ms = (normalize_sec(clip.start_sec) * 1000.0).round() as u64;
    if delay_ms > 0 {
        chain.push_str(&format!(",adelay=delays={delay_ms}:all=1"));
    }
    chain.push_str(&format!("[{label}]"));
    graph.push_str(&format!(";{chain}"));
}

#[allow(clippy::too_many_arguments)]
fn build_mix_args(
    project: &StudioProject,
    output: &Path,
    sample_rate: u32,
    mastering: StudioMastering,
    output_format: Option<(StudioExportFormat, Option<u32>)>,
    with_progress: bool,
    render_track: Option<&str>,
) -> Result<Vec<String>> {
    let sample_rate = normalize_sample_rate(sample_rate);
    let assets: HashMap<&str, &StudioAsset> = project
        .assets
        .iter()
        .map(|asset| (asset.id.as_str(), asset))
        .collect();
    let only_target = render_track
        .and_then(|id| project.tracks.iter().position(|track| track.id == id));
    if let Some(track_id) = render_track
        && only_target.is_none()
    {
        return Err(Error::Other(format!(
            "La pista {track_id} no existe en el proyecto."
        )));
    }
    let sources = if let (Some(track_id), Some(_)) = (render_track, only_target) {
        collect_sources_for_track(project, &assets, track_id)
    } else {
        validate_studio_project(project)?;
        collect_sources(project, &assets)
    };
    if sources.is_empty() {
        return Err(Error::Other(
            "No hay clips audibles en el proyecto.".to_string(),
        ));
    }
    let duration = match only_target {
        None => studio_duration(project),
        Some(position) => project
            .clips
            .iter()
            .filter(|clip| clip.track_id == project.tracks[position].id)
            .map(studio_clip_end)
            .fold(0.0_f64, f64::max),
    };
    if duration <= 0.0 {
        return Err(Error::Other(
            "El proyecto no tiene clips de audio en la pista.".to_string(),
        ));
    }

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];

    for source in &sources {
        let Some(asset) = assets.get(source.clip.asset_id.as_str()) else {
            continue;
        };
        let trim_start = normalize_sec(source.clip.trim_start_sec);
        let source_span =
            (normalize_sec(source.clip.trim_end_sec) - trim_start).max(MIN_CLIP_SOURCE_SEC);
        if trim_start > 0.0 {
            args.push("-ss".into());
            args.push(format!("{trim_start:.3}"));
        }
        args.push("-t".into());
        args.push(format!("{source_span:.3}"));
        args.push("-i".into());
        args.push(asset.path.clone());
    }

    let mut graph = String::new();
    let mut final_labels: Vec<Option<String>> = vec![None; project.tracks.len()];

    // Cada pista mezcla sus propios clips; después las pistas se combinan.
    for (track_pos, track) in project.tracks.iter().enumerate() {
        let indices: Vec<usize> = sources
            .iter()
            .enumerate()
            .filter(|(_, source)| source.track.id == track.id)
            .map(|(index, _)| index)
            .collect();
        if indices.is_empty() {
            continue;
        }
        for &index in &indices {
            append_source_chain(&mut graph, &sources[index], sample_rate);
        }
        let label = if indices.len() == 1 {
            format!("as{}", indices[0])
        } else {
            let label = format!("trk{track_pos}");
            let inputs = indices
                .iter()
                .map(|index| format!("[as{index}]"))
                .collect::<String>();
            graph.push_str(&format!(
                ";{inputs}amix=inputs={}:duration=longest:normalize=0[{label}]",
                indices.len()
            ));
            label
        };
        final_labels[track_pos] = Some(label);
    }

    // Auto-ducking: las pistas de voz alimentan el sidechain de las pistas
    // de música/ambiente que lo tengan activado.
    let mut voice_tracks: Vec<usize> = Vec::new();
    let mut duck_targets: Vec<usize> = Vec::new();
    for (position, track) in project.tracks.iter().enumerate() {
        if final_labels[position].is_none() {
            continue;
        }
        if track.role == StudioTrackRole::Voz {
            voice_tracks.push(position);
        } else if track.ducking.enabled && (only_target.is_none() || only_target == Some(position)) {
            duck_targets.push(position);
        }
    }
    if !voice_tracks.is_empty() && !duck_targets.is_empty() {
        let mut sidechain_labels: Vec<String> = Vec::new();
        for &position in &voice_tracks {
            let Some(label) = final_labels[position].clone() else {
                continue;
            };
            if only_target.is_some() {
                // Al renderizar una sola pista la voz solo alimenta el sidechain.
                sidechain_labels.push(label);
            } else {
                let main_label = format!("{label}main");
                let sc_label = format!("{label}sc");
                graph.push_str(&format!(";[{label}]asplit=2[{main_label}][{sc_label}]"));
                final_labels[position] = Some(main_label);
                sidechain_labels.push(sc_label);
            }
        }
        if !sidechain_labels.is_empty() {
            let bus_label = if sidechain_labels.len() == 1 {
                sidechain_labels[0].clone()
            } else {
                let inputs = sidechain_labels
                    .iter()
                    .map(|label| format!("[{label}]"))
                    .collect::<String>();
                graph.push_str(&format!(
                    ";{inputs}amix=inputs={}:duration=longest:normalize=0[voicebus]",
                    sidechain_labels.len()
                ));
                "voicebus".to_string()
            };
            let sidechain_for_target: Vec<String> = if duck_targets.len() == 1 {
                vec![bus_label]
            } else {
                let outputs = (0..duck_targets.len())
                    .map(|index| format!("[scg{index}]"))
                    .collect::<String>();
                graph.push_str(&format!(
                    ";[{bus_label}]asplit={}{outputs}",
                    duck_targets.len()
                ));
                (0..duck_targets.len())
                    .map(|index| format!("scg{index}"))
                    .collect()
            };
            for (target_index, &position) in duck_targets.iter().enumerate() {
                let track = &project.tracks[position];
                let Some(bed_label) = final_labels[position].clone() else {
                    continue;
                };
                let ducked_label = format!("duck{target_index}");
                let compress = sidechain_compress_filter(
                    track.ducking.reduction_db,
                    track.ducking.attack_ms,
                    track.ducking.release_ms,
                    track.ducking.sensitivity,
                );
                graph.push_str(&format!(
                    ";[{bed_label}][{}]{compress}[{ducked_label}]",
                    sidechain_for_target[target_index]
                ));
                final_labels[position] = Some(ducked_label);
            }
        }
    }

    let output_labels: Vec<String> = match only_target {
        Some(position) => final_labels[position].clone().into_iter().collect(),
        None => final_labels.into_iter().flatten().collect(),
    };
    if output_labels.is_empty() {
        return Err(Error::Other(
            "No hay clips audibles en el proyecto.".to_string(),
        ));
    }
    let mastering = mastering_filter(&mastering);
    if output_labels.len() == 1 {
        graph.push_str(&format!(
            ";[{}]apad,atrim=0:{duration:.3}{mastering}[aout]",
            output_labels[0]
        ));
    } else {
        let labels = output_labels
            .iter()
            .map(|label| format!("[{label}]"))
            .collect::<String>();
        graph.push_str(&format!(
            ";{labels}amix=inputs={}:duration=longest:normalize=0,apad,atrim=0:{duration:.3}{mastering}[aout]",
            output_labels.len()
        ));
    }

    let graph = graph.trim_start_matches(';').to_string();
    args.extend([
        "-filter_complex".into(),
        graph,
        "-map".into(),
        "[aout]".into(),
        "-vn".into(),
    ]);

    match output_format {
        None => {
            args.extend(["-c:a".into(), "pcm_s16le".into()]);
        }
        Some((format, bitrate_kbps)) => {
            args.extend(format.codec_args(bitrate_kbps));
            // Opus trabaja de forma nativa a 48 kHz.
            if format == StudioExportFormat::Ogg {
                args.extend(["-ar".into(), "48000".into()]);
            } else {
                args.extend(["-ar".into(), sample_rate.to_string()]);
            }
        }
    }
    if output_format.is_none() {
        args.extend(["-ar".into(), sample_rate.to_string()]);
    }
    args.extend(["-ac".into(), "2".into()]);

    if with_progress {
        args.extend(["-progress".into(), "pipe:1".into(), "-nostats".into()]);
    }
    args.push(output.to_string_lossy().to_string());
    Ok(args)
}

/// Argumentos para renderizar la mezcla completa sin masterizar (WAV PCM).
pub fn build_studio_premix_args(project: &StudioProject, output: &Path) -> Result<Vec<String>> {
    build_mix_args(
        project,
        output,
        normalize_sample_rate(project.sample_rate),
        StudioMastering::Raw,
        None,
        false,
        None,
    )
}

/// Argumentos para la previsualización en el Estudio: mezcla completa con
/// limitador de seguridad, sin normalización de loudness (rápida y cacheable).
pub fn build_studio_preview_args(project: &StudioProject, output: &Path) -> Result<Vec<String>> {
    build_mix_args(
        project,
        output,
        normalize_sample_rate(project.sample_rate),
        StudioMastering::Standard,
        None,
        false,
        None,
    )
}

/// Copia del proyecto reducida a una sola pista (para renderizar stems o
/// pistas separadas). La pista queda audible aunque esté silenciada o en solo:
/// el estado de silencio/solo se traslada aparte al Editor.
pub fn studio_single_track_project(
    project: &StudioProject,
    track_id: &str,
) -> Option<StudioProject> {
    let track = project.tracks.iter().find(|item| item.id == track_id)?;
    let mut single_track = track.clone();
    single_track.muted = false;
    single_track.solo = false;
    let mut copy = project.clone();
    copy.tracks = vec![single_track];
    copy.clips = project
        .clips
        .iter()
        .filter(|clip| clip.track_id == track_id)
        .cloned()
        .collect();
    copy.master.normalize_loudness = false;
    Some(copy)
}

/// Argumentos para renderizar una sola pista del Estudio (mismos recortes,
/// fundidos, efectos y volumen; sin normalización de máster). Si la pista usa
/// auto-ducking, las pistas de voz del proyecto alimentan el sidechain.
pub fn build_studio_track_preview_args(
    project: &StudioProject,
    track_id: &str,
    output: &Path,
) -> Result<Vec<String>> {
    if !project.tracks.iter().any(|track| track.id == track_id) {
        return Err(Error::Other(format!(
            "La pista {track_id} no existe en el proyecto."
        )));
    }
    build_mix_args(
        project,
        output,
        normalize_sample_rate(project.sample_rate),
        StudioMastering::Standard,
        None,
        false,
        Some(track_id),
    )
}

/// Argumentos para medir el loudness de un clip del Estudio con su recorte,
/// velocidad y efectos (sin el volumen ni la pista).
pub fn build_studio_clip_loudness_args(
    path: &str,
    trim_start_sec: f64,
    duration_sec: f64,
    speed: f64,
    fx: &AudioFx,
) -> Vec<String> {
    let mut args: Vec<String> = vec!["-hide_banner".into(), "-nostats".into()];
    let trim_start = normalize_sec(trim_start_sec);
    if trim_start > 0.0 {
        args.extend(["-ss".into(), format!("{trim_start:.3}")]);
    }
    let span = normalize_sec(duration_sec).max(MIN_CLIP_SOURCE_SEC);
    args.extend([
        "-t".into(),
        format!("{span:.3}"),
        "-i".into(),
        path.to_string(),
        "-vn".into(),
        "-af".into(),
        format!(
            "{}{}{},ebur128=peak=true",
            sound_format_args(48_000),
            fx.filters(),
            atempo_filters(speed)
        ),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]);
    args
}

/// Mide loudness integrado, LRA y pico real de un clip con sus efectos.
pub fn measure_studio_clip_loudness(
    path: &str,
    trim_start_sec: f64,
    duration_sec: f64,
    speed: f64,
    fx: &AudioFx,
) -> Result<AudioLoudness> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let output = Command::new(ffmpeg)
        .args(build_studio_clip_loudness_args(
            path,
            trim_start_sec,
            duration_sec,
            speed,
            fx,
        ))
        .output()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(Error::EncodeFailed(stderr.trim().to_string()));
    }
    parse_ebur128_summary(&stderr)
}

/// Argumentos para exportar la mezcla final en el formato solicitado.
pub fn build_studio_export_args(
    project: &StudioProject,
    format: StudioExportFormat,
    bitrate_kbps: Option<u32>,
    options: &StudioExportOptions,
    output: &Path,
) -> Result<Vec<String>> {
    let mastering = if options.normalize_loudness || options.linear_gain_db.is_some() {
        StudioMastering::Normalized(options)
    } else {
        StudioMastering::Standard
    };
    build_mix_args(
        project,
        output,
        normalize_sample_rate(project.sample_rate),
        mastering,
        Some((format, bitrate_kbps)),
        true,
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_leveler::VoiceLevelPreset;

    fn make_project() -> StudioProject {
        StudioProject {
            version: 1,
            name: "Prueba".into(),
            sample_rate: 48_000,
            tracks: vec![StudioTrack {
                id: "t1".into(),
                name: "Pista 1".into(),
                volume: 1.0,
                muted: false,
                solo: false,
                role: StudioTrackRole::Neutral,
                ducking: StudioDucking::default(),
            }],
            clips: vec![
                StudioClip {
                    id: "c1".into(),
                    asset_id: "a1".into(),
                    track_id: "t1".into(),
                    start_sec: 1.5,
                    trim_start_sec: 2.0,
                    trim_end_sec: 8.5,
                    volume: 0.8,
                    fade_in_sec: 0.5,
                    fade_out_sec: 1.0,
                    speed: 1.0,
                    muted: false,
                    fx: AudioFx::default(),
                },
                StudioClip {
                    id: "c2".into(),
                    asset_id: "a2".into(),
                    track_id: "t1".into(),
                    start_sec: 4.0,
                    trim_start_sec: 0.0,
                    trim_end_sec: 3.0,
                    volume: 1.0,
                    fade_in_sec: 0.0,
                    fade_out_sec: 0.0,
                    speed: 2.0,
                    muted: false,
                    fx: AudioFx::default(),
                },
            ],
            assets: vec![
                StudioAsset {
                    id: "a1".into(),
                    path: "/tmp/uno.wav".into(),
                    duration_sec: 10.0,
                },
                StudioAsset {
                    id: "a2".into(),
                    path: "/tmp/dos.wav".into(),
                    duration_sec: 3.0,
                },
            ],
            master: StudioMaster::default(),
            updated_at: 0,
        }
    }

    #[test]
    fn duracion_tiene_en_cuenta_velocidad_y_inicio() {
        let project = make_project();
        assert!((studio_clip_duration(&project.clips[0]) - 6.5).abs() < 0.001);
        assert!((studio_clip_duration(&project.clips[1]) - 1.5).abs() < 0.001);
        assert!((studio_duration(&project) - 8.0).abs() < 0.001);
    }

    #[test]
    fn preview_incluye_recorte_fades_velocidad_y_mezcla() {
        let project = make_project();
        let args = build_studio_preview_args(&project, Path::new("/tmp/out.wav")).unwrap();
        let joined = args.join(" ");
        assert!(args.windows(2).any(|pair| pair == ["-ss", "2.000"]));
        assert!(joined.contains("afade=t=in:st=0:d=0.500"));
        assert!(joined.contains("afade=t=out:st=5.500:d=1.000"));
        assert!(joined.contains("atempo=2.0000"));
        assert!(joined.contains("adelay=delays=1500:all=1"));
        assert!(joined.contains("amix=inputs=2"));
        assert!(joined.contains("alimiter=limit=0.98"));
        assert_eq!(args.last().unwrap(), "/tmp/out.wav");
    }

    #[test]
    fn preview_aplica_nivelacion_de_audio() {
        let mut project = make_project();
        project.clips[0].fx.voice_leveling = VoiceLevelPreset::Balanced;
        let args = build_studio_preview_args(&project, Path::new("/tmp/out.wav")).unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("dynaudnorm="));
        assert!(joined.contains("acompressor="));
    }

    #[test]
    fn pista_separada_incluye_solo_su_pista_y_respeta_silencio() {
        let mut project = make_project();
        project.tracks.push(StudioTrack {
            id: "t2".into(),
            name: "Pista 2".into(),
            volume: 0.5,
            muted: true,
            solo: false,
            role: StudioTrackRole::Neutral,
            ducking: StudioDucking::default(),
        });
        project.clips.push(StudioClip {
            id: "c3".into(),
            asset_id: "a2".into(),
            track_id: "t2".into(),
            start_sec: 0.0,
            trim_start_sec: 0.0,
            trim_end_sec: 2.0,
            volume: 1.0,
            fade_in_sec: 0.0,
            fade_out_sec: 0.0,
            speed: 1.0,
            muted: false,
            fx: AudioFx::default(),
        });
        let single = studio_single_track_project(&project, "t2").unwrap();
        assert_eq!(single.tracks.len(), 1);
        assert!(!single.tracks[0].muted);
        assert_eq!(single.clips.len(), 1);
        assert_eq!(single.clips[0].id, "c3");
        let args =
            build_studio_track_preview_args(&project, "t2", Path::new("/tmp/t2.wav")).unwrap();
        let joined = args.join(" ");
        assert!(!joined.contains("amix"));
        assert!(joined.contains("volume=0.500"));
        assert!(!joined.contains("afade"));
        assert_eq!(args.last().unwrap(), "/tmp/t2.wav");
    }

    #[test]
    fn pista_en_solo_silencia_el_resto() {
        let mut project = make_project();
        project.tracks.push(StudioTrack {
            id: "t2".into(),
            name: "Pista 2".into(),
            volume: 1.0,
            muted: false,
            solo: true,
            role: StudioTrackRole::Neutral,
            ducking: StudioDucking::default(),
        });
        let assets: HashMap<&str, &StudioAsset> = project
            .assets
            .iter()
            .map(|asset| (asset.id.as_str(), asset))
            .collect();
        assert!(collect_sources(&project, &assets).is_empty());
        assert!(validate_studio_project(&project).is_err());

        project.clips.push(StudioClip {
            id: "c3".into(),
            asset_id: "a2".into(),
            track_id: "t2".into(),
            start_sec: 0.0,
            trim_start_sec: 0.0,
            trim_end_sec: 2.0,
            volume: 1.0,
            fade_in_sec: 0.0,
            fade_out_sec: 0.0,
            speed: 1.0,
            muted: false,
            fx: AudioFx::default(),
        });
        let sources = collect_sources(&project, &assets);
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].clip.id, "c3");
    }

    #[test]
    fn mezcla_real_con_ffmpeg() {
        use crate::probe::probe_audio;
        use crate::util::ffmpeg_bin;
        use std::process::Command;

        let Some(ffmpeg) = ffmpeg_bin() else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("vc-studio-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let first = dir.join("uno.wav");
        let second = dir.join("dos.wav");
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

        let mut project = make_project();
        project.assets[0].path = first.to_string_lossy().to_string();
        project.assets[0].duration_sec = 4.0;
        project.assets[1].path = second.to_string_lossy().to_string();
        project.assets[1].duration_sec = 4.0;
        // Ajusta los recortes a la duración real de los archivos de prueba.
        project.clips[0].start_sec = 0.5;
        project.clips[0].trim_start_sec = 0.5;
        project.clips[0].trim_end_sec = 3.5;
        project.clips[1].start_sec = 2.0;
        project.clips[1].trim_start_sec = 0.0;
        project.clips[1].trim_end_sec = 3.0;

        let preview = dir.join("preview.wav");
        let args = build_studio_preview_args(&project, &preview).unwrap();
        let output = Command::new(&ffmpeg).args(&args).output().unwrap();
        assert!(
            output.status.success(),
            "preview falló: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let info = probe_audio(&preview).unwrap();
        assert!(
            (info.duration_sec - 3.5).abs() < 0.15,
            "duración {}",
            info.duration_sec
        );

        // Exportación normalizada (con ganancia lineal) a MP3 y OGG.
        let options = StudioExportOptions {
            normalize_loudness: true,
            linear_gain_db: Some(1.5),
            ..StudioExportOptions::default()
        };
        for (format, extension) in [
            (StudioExportFormat::Mp3, "mp3"),
            (StudioExportFormat::Ogg, "ogg"),
        ] {
            let target = dir.join(format!("salida.{extension}"));
            let export_args =
                build_studio_export_args(&project, format, Some(192), &options, &target).unwrap();
            let output = Command::new(&ffmpeg).args(&export_args).output().unwrap();
            assert!(
                output.status.success(),
                "export {extension} falló: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(std::fs::metadata(&target).unwrap().len() > 1000);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn extrae_audio_de_video_con_ffmpeg() {
        use crate::probe::probe_audio;
        use crate::util::ffmpeg_bin;
        use std::process::Command;

        let Some(ffmpeg) = ffmpeg_bin() else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("vc-studio-video-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let video = dir.join("entrevista.mp4");
        let status = Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x90:rate=10:duration=3",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=3",
                "-c:v",
                "mpeg4",
                "-q:v",
                "12",
                "-c:a",
                "aac",
                "-b:a",
                "96k",
                "-shortest",
                video.to_string_lossy().as_ref(),
            ])
            .status()
            .unwrap();
        assert!(status.success());

        let info = probe_audio(&video).unwrap();
        assert!((info.duration_sec - 3.0).abs() < 0.25);

        let project = StudioProject {
            version: 1,
            name: "Video a audio".into(),
            sample_rate: 48_000,
            tracks: vec![StudioTrack {
                id: "t1".into(),
                name: "Pista 1".into(),
                volume: 1.0,
                muted: false,
                solo: false,
                role: StudioTrackRole::Neutral,
                ducking: StudioDucking::default(),
            }],
            clips: vec![StudioClip {
                id: "c1".into(),
                asset_id: "a1".into(),
                track_id: "t1".into(),
                start_sec: 0.5,
                trim_start_sec: 0.0,
                trim_end_sec: 2.0,
                volume: 1.0,
                fade_in_sec: 0.2,
                fade_out_sec: 0.2,
                speed: 1.0,
                muted: false,
                fx: AudioFx::default(),
            }],
            assets: vec![StudioAsset {
                id: "a1".into(),
                path: video.to_string_lossy().to_string(),
                duration_sec: info.duration_sec,
            }],
            master: StudioMaster::default(),
            updated_at: 0,
        };
        validate_studio_project(&project).unwrap();
        validate_studio_files(&project).unwrap();

        let preview = dir.join("preview.wav");
        let args = build_studio_preview_args(&project, &preview).unwrap();
        let output = Command::new(&ffmpeg).args(&args).output().unwrap();
        assert!(
            output.status.success(),
            "preview de video falló: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let mixed = probe_audio(&preview).unwrap();
        assert!(
            (mixed.duration_sec - 2.5).abs() < 0.15,
            "duración {}",
            mixed.duration_sec
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn exportacion_elige_codec_y_bitrate() {
        let project = make_project();
        let options = StudioExportOptions {
            normalize_loudness: true,
            linear_gain_db: Some(2.5),
            ..StudioExportOptions::default()
        };
        let args = build_studio_export_args(
            &project,
            StudioExportFormat::Mp3,
            Some(256),
            &options,
            Path::new("/tmp/out.mp3"),
        )
        .unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("-c:a libmp3lame -b:a 256k"));
        assert!(joined.contains("volume=2.500dB"));
        assert!(joined.contains("-progress pipe:1"));
        assert!(!joined.contains("loudnorm"));
        assert_eq!(args.last().unwrap(), "/tmp/out.mp3");

        let ogg = build_studio_export_args(
            &project,
            StudioExportFormat::Ogg,
            None,
            &StudioExportOptions::default(),
            Path::new("/tmp/out.ogg"),
        )
        .unwrap();
        let ogg_joined = ogg.join(" ");
        assert!(ogg_joined.contains("-c:a libopus -b:a 192k"));
        assert!(ogg_joined.contains("-ar 48000"));
    }

    #[test]
    fn proyecto_antiguo_normaliza_rol_y_ducking() {
        let raw = r#"{
            "version": 1,
            "name": "Viejo",
            "sampleRate": 48000,
            "tracks": [{"id": "t1", "name": "Pista 1", "volume": 1.0}],
            "clips": [],
            "assets": []
        }"#;
        let project: StudioProject = serde_json::from_str(raw).unwrap();
        assert_eq!(project.tracks[0].role, StudioTrackRole::Neutral);
        assert!(!project.tracks[0].ducking.enabled);
        assert_eq!(project.tracks[0].ducking.reduction_db, 12.0);
    }

    fn add_music_ducking(project: &mut StudioProject) {
        project.tracks[0].role = StudioTrackRole::Voz;
        project.tracks.push(StudioTrack {
            id: "t2".into(),
            name: "Música".into(),
            volume: 1.0,
            muted: false,
            solo: false,
            role: StudioTrackRole::Musica,
            ducking: StudioDucking {
                enabled: true,
                ..StudioDucking::default()
            },
        });
        project.clips.push(StudioClip {
            id: "c3".into(),
            asset_id: "a2".into(),
            track_id: "t2".into(),
            start_sec: 0.0,
            trim_start_sec: 0.0,
            trim_end_sec: 2.0,
            volume: 1.0,
            fade_in_sec: 0.0,
            fade_out_sec: 0.0,
            speed: 1.0,
            muted: false,
            fx: AudioFx::default(),
        });
    }

    #[test]
    fn ducking_usa_la_pista_de_voz_como_sidechain() {
        let mut project = make_project();
        add_music_ducking(&mut project);
        let args = build_studio_preview_args(&project, Path::new("/tmp/out.wav")).unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("sidechaincompress=threshold="));
        assert!(joined.contains("asplit=2"));
        assert!(joined.contains("duck0"));
    }

    #[test]
    fn ducking_no_actua_sin_voz_o_sin_activarlo() {
        let mut project = make_project();
        add_music_ducking(&mut project);
        project.tracks[1].ducking.enabled = false;
        let joined = build_studio_preview_args(&project, Path::new("/tmp/out.wav"))
            .unwrap()
            .join(" ");
        assert!(!joined.contains("sidechaincompress"));

        project.tracks[1].ducking.enabled = true;
        project.tracks[0].role = StudioTrackRole::Neutral;
        let joined = build_studio_preview_args(&project, Path::new("/tmp/out.wav"))
            .unwrap()
            .join(" ");
        assert!(!joined.contains("sidechaincompress"));
    }

    #[test]
    fn pista_separada_conserva_ducking_con_la_voz_en_sidechain() {
        let mut project = make_project();
        add_music_ducking(&mut project);
        let args = build_studio_track_preview_args(&project, "t2", Path::new("/tmp/t2.wav"))
            .unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("sidechaincompress="));
        assert_eq!(args.last().unwrap(), "/tmp/t2.wav");
    }

    #[test]
    fn medicion_por_clip_incluye_recorte_efectos_y_velocidad() {
        let fx = AudioFx {
            deesser: true,
            ..AudioFx::default()
        };
        let args = build_studio_clip_loudness_args("/tmp/voz.wav", 1.5, 4.0, 2.0, &fx);
        let joined = args.join(" ");
        assert!(args.windows(2).any(|pair| pair == ["-ss", "1.500"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "4.000"]));
        assert!(joined.contains("deesser=i=0.5:m=0.5"));
        assert!(joined.contains("atempo=2.0000"));
        assert!(joined.contains("ebur128=peak=true"));
    }

    #[test]
    fn ducking_silencios_y_loudness_funcionan_con_ffmpeg_real() {
        use crate::audio::{detect_audio_silences, parse_silence_ranges};
        use crate::probe::probe_audio;
        use crate::util::ffmpeg_bin;
        use std::process::Command;

        let Some(ffmpeg) = ffmpeg_bin() else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("vc-studio-voz-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let voice = dir.join("voz.wav");
        let music = dir.join("musica.wav");
        // Voz con silencio entre 1,5 y 2,5 s.
        let status = Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "aevalsrc=if(between(t\\,1.5\\,2.5)\\,0\\,0.3*sin(2*PI*440*t)):s=48000:d=4",
                "-ac",
                "2",
                voice.to_string_lossy().as_ref(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        let status = Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=660:duration=4:sample_rate=48000",
                "-ac",
                "2",
                music.to_string_lossy().as_ref(),
            ])
            .status()
            .unwrap();
        assert!(status.success());

        let clip = |id: &str, asset: &str, track: &str, end: f64| StudioClip {
            id: id.into(),
            asset_id: asset.into(),
            track_id: track.into(),
            start_sec: 0.0,
            trim_start_sec: 0.0,
            trim_end_sec: end,
            volume: 1.0,
            fade_in_sec: 0.0,
            fade_out_sec: 0.0,
            speed: 1.0,
            muted: false,
            fx: AudioFx::default(),
        };
        let project = StudioProject {
            version: STUDIO_SCHEMA_VERSION,
            name: "Voz y música".into(),
            sample_rate: 48_000,
            tracks: vec![
                StudioTrack {
                    id: "t1".into(),
                    name: "Voz".into(),
                    volume: 1.0,
                    muted: false,
                    solo: false,
                    role: StudioTrackRole::Voz,
                    ducking: StudioDucking::default(),
                },
                StudioTrack {
                    id: "t2".into(),
                    name: "Música".into(),
                    volume: 1.0,
                    muted: false,
                    solo: false,
                    role: StudioTrackRole::Musica,
                    ducking: StudioDucking {
                        enabled: true,
                        ..StudioDucking::default()
                    },
                },
            ],
            clips: vec![
                clip("c1", "a1", "t1", 4.0),
                clip("c2", "a2", "t2", 4.0),
            ],
            assets: vec![
                StudioAsset {
                    id: "a1".into(),
                    path: voice.to_string_lossy().to_string(),
                    duration_sec: 4.0,
                },
                StudioAsset {
                    id: "a2".into(),
                    path: music.to_string_lossy().to_string(),
                    duration_sec: 4.0,
                },
            ],
            master: StudioMaster::default(),
            updated_at: 0,
        };

        let preview = dir.join("preview.wav");
        let args = build_studio_preview_args(&project, &preview).unwrap();
        let output = Command::new(&ffmpeg).args(&args).output().unwrap();
        assert!(
            output.status.success(),
            "mezcla con ducking falló: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let info = probe_audio(&preview).unwrap();
        assert!((info.duration_sec - 4.0).abs() < 0.2);

        let music_only = dir.join("musica-sola.wav");
        let args = build_studio_track_preview_args(&project, "t2", &music_only).unwrap();
        let output = Command::new(&ffmpeg).args(&args).output().unwrap();
        assert!(
            output.status.success(),
            "pista con ducking falló: {}",
            String::from_utf8_lossy(&output.stderr)
        );

        let fx = AudioFx::default();
        let loudness = measure_studio_clip_loudness(
            voice.to_string_lossy().as_ref(),
            0.0,
            4.0,
            1.0,
            &fx,
        )
        .unwrap();
        assert!(loudness.integrated_lufs < -5.0);
        assert!(loudness.integrated_lufs > -40.0);

        let silences =
            detect_audio_silences(voice.to_string_lossy().as_ref(), -40.0, 0.3).unwrap();
        assert!(
            silences.iter().any(|range| {
                range.start_sec >= 1.3
                    && range.start_sec <= 1.8
                    && range.end_sec >= 2.2
                    && range.end_sec <= 2.8
            }),
            "silencios detectados: {silences:?}"
        );
        // El parser también acepta un silencio abierto al final.
        let parsed = parse_silence_ranges("silence_start: 3.0", 4.0);
        assert_eq!(parsed.len(), 1);
        assert!((parsed[0].end_sec - 4.0).abs() < 0.001);

        let _ = std::fs::remove_dir_all(&dir);
    }
}

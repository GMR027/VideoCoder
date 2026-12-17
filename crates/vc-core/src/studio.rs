//! Proyecto de audio del Estudio: mezcla multipista, previsualización y
//! exportación con FFmpeg.

use crate::audio::{
    AudioFx, DEFAULT_TARGET_LUFS, DEFAULT_TRUE_PEAK_DBTP, loudness_normalization_filters,
};
use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

pub const STUDIO_SCHEMA_VERSION: u32 = 1;
const MIN_CLIP_SOURCE_SEC: f64 = 0.02;
const MIN_SPEED: f64 = 0.25;
const MAX_SPEED: f64 = 4.0;
const MAX_VOLUME: f64 = 2.0;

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

fn build_mix_args(
    project: &StudioProject,
    output: &Path,
    sample_rate: u32,
    mastering: StudioMastering,
    output_format: Option<(StudioExportFormat, Option<u32>)>,
    with_progress: bool,
) -> Result<Vec<String>> {
    validate_studio_project(project)?;
    let sample_rate = normalize_sample_rate(sample_rate);
    let duration = studio_duration(project);
    let assets: HashMap<&str, &StudioAsset> = project
        .assets
        .iter()
        .map(|asset| (asset.id.as_str(), asset))
        .collect();
    let sources = collect_sources(project, &assets);
    if sources.is_empty() {
        return Err(Error::Other(
            "No hay clips audibles en el proyecto.".to_string(),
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
    for source in &sources {
        append_source_chain(&mut graph, source, sample_rate);
    }

    let labels = sources
        .iter()
        .map(|source| format!("[as{}]", source.input_index))
        .collect::<String>();
    let mastering = mastering_filter(&mastering);
    if sources.len() == 1 {
        graph.push_str(&format!(
            ";{}apad,atrim=0:{duration:.3}{mastering}[aout]",
            labels
        ));
    } else {
        graph.push_str(&format!(
            ";{labels}amix=inputs={}:duration=longest:normalize=0,apad,atrim=0:{duration:.3}{mastering}[aout]",
            sources.len()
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
/// fundidos, efectos y volumen; sin normalización de máster).
pub fn build_studio_track_preview_args(
    project: &StudioProject,
    track_id: &str,
    output: &Path,
) -> Result<Vec<String>> {
    let single = studio_single_track_project(project, track_id)
        .ok_or_else(|| Error::Other(format!("La pista {track_id} no existe en el proyecto.")))?;
    build_mix_args(
        &single,
        output,
        normalize_sample_rate(project.sample_rate),
        StudioMastering::Standard,
        None,
        false,
    )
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
}

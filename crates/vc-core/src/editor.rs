use crate::tracking::{
    AnchorFrame, AnchoredGraphicLayer, ContentKind, EditorTracker, TrackerLayer, layers_graph,
};
use crate::audio::{
    AudioFx, DEFAULT_TARGET_LUFS, DEFAULT_TRUE_PEAK_DBTP, loudness_normalization_filters,
};
use crate::error::{Error, Result};
use crate::graphics::{
    EditorGraphic, EditorGraphicKind, color_to_ffmpeg, graphic_pixel_box, graphic_svg,
    validate_graphic,
};
use crate::stabilize::{StabilizationGeometry, StabilizationSettings};
use crate::util::{even, filter_path};
use crate::watermark::WatermarkOverlay;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_TRANSITION_SEC: f64 = 10.0;
pub const EDITOR_SCHEMA_VERSION: u32 = 2;
pub const MIN_CLIP_SPEED: f64 = 0.25;
pub const MAX_CLIP_SPEED: f64 = 4.0;
pub const SPEED_RAMP_STEPS: usize = 24;

pub(crate) const TONEMAP_FILTER: &str = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditorExportQuality {
    Ultra,
    High,
    Balanced,
}

impl EditorExportQuality {
    pub fn crf(self) -> u8 {
        match self {
            Self::Ultra => 16,
            Self::High => 18,
            Self::Balanced => 20,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum EditorExportContainer {
    #[default]
    Mp4,
    Mkv,
    Webm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum EditorExportVideoCodec {
    #[default]
    H264,
    Hevc,
    Vp9,
    Av1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum EditorExportAudioCodec {
    #[default]
    Aac,
    Opus,
    Flac,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EditorOutputFormat {
    pub container: EditorExportContainer,
    pub video_codec: EditorExportVideoCodec,
    pub audio_codec: EditorExportAudioCodec,
    pub audio_bitrate_kbps: Option<u32>,
    /// Codifica en 10 bits (solo HEVC y AV1).
    pub ten_bit: bool,
}

impl Default for EditorOutputFormat {
    fn default() -> Self {
        Self {
            container: EditorExportContainer::Mp4,
            video_codec: EditorExportVideoCodec::H264,
            audio_codec: EditorExportAudioCodec::Aac,
            audio_bitrate_kbps: None,
            ten_bit: false,
        }
    }
}

impl EditorOutputFormat {
    pub fn normalized(self) -> Result<Self> {
        let valid = match (self.container, self.video_codec, self.audio_codec) {
            (
                EditorExportContainer::Mp4,
                EditorExportVideoCodec::Hevc | EditorExportVideoCodec::Av1,
                EditorExportAudioCodec::Aac,
            )
            | (
                EditorExportContainer::Mp4,
                EditorExportVideoCodec::H264,
                EditorExportAudioCodec::Aac,
            )
            | (EditorExportContainer::Mkv, _, _)
            | (
                EditorExportContainer::Webm,
                EditorExportVideoCodec::Vp9 | EditorExportVideoCodec::Av1,
                EditorExportAudioCodec::Opus,
            ) => true,
            _ => false,
        };
        if !valid {
            return Err(Error::Other(
                "Combinación de contenedor, vídeo y audio no compatible.".to_string(),
            ));
        }
        Ok(Self {
            audio_bitrate_kbps: self.audio_bitrate_kbps.map(|value| value.clamp(32, 512)),
            ten_bit: self.ten_bit
                && matches!(
                    self.video_codec,
                    EditorExportVideoCodec::Hevc | EditorExportVideoCodec::Av1
                ),
            ..self
        })
    }

    pub fn extension(self) -> &'static str {
        match self.container {
            EditorExportContainer::Mp4 => "mp4",
            EditorExportContainer::Mkv => "mkv",
            EditorExportContainer::Webm => "webm",
        }
    }

    pub fn video_codec_name(self) -> &'static str {
        match self.video_codec {
            EditorExportVideoCodec::H264 => "h264",
            EditorExportVideoCodec::Hevc => "hevc",
            EditorExportVideoCodec::Vp9 => "vp9",
            EditorExportVideoCodec::Av1 => "av1",
        }
    }

    pub fn audio_codec_name(self) -> &'static str {
        match self.audio_codec {
            EditorExportAudioCodec::Aac => "aac",
            EditorExportAudioCodec::Opus => "opus",
            EditorExportAudioCodec::Flac => "flac",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditorExportFill {
    Fit,
    Fill,
}

#[derive(Debug, Clone, Copy)]
pub struct EditorExportTarget {
    pub width: u32,
    pub height: u32,
    pub fill: EditorExportFill,
    pub maxrate_kbps: Option<u32>,
    pub bufsize_kbps: Option<u32>,
    pub audio_bitrate_kbps: u32,
    pub fps_max: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorCanvas {
    pub width: u32,
    pub height: u32,
    #[serde(default = "default_fps")]
    pub fps: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorVideoTrack {
    pub id: String,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorAudioTrackRole {
    #[default]
    Neutral,
    Voz,
    Musica,
    Efectos,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorDucking {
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

impl Default for EditorDucking {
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

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorAudioTrack {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub role: EditorAudioTrackRole,
    #[serde(default)]
    pub ducking: EditorDucking,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorVolumeKeyframe {
    pub time_sec: f64,
    #[serde(default = "default_volume")]
    pub volume: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorSpeedKeyframe {
    pub progress: f64,
    pub speed: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorAudioClip {
    pub id: String,
    pub asset_id: String,
    pub track_id: String,
    pub start_sec: f64,
    #[serde(default)]
    pub trim_start_sec: f64,
    pub trim_end_sec: f64,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    #[serde(default)]
    pub volume_keyframes: Vec<EditorVolumeKeyframe>,
    #[serde(default)]
    pub audio_fx: AudioFx,
    #[serde(default = "default_speed")]
    pub speed: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorAssetKind {
    #[default]
    Video,
    Audio,
    Image,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorAsset {
    pub id: String,
    pub path: String,
    #[serde(default)]
    pub kind: EditorAssetKind,
    #[serde(default)]
    pub has_audio: bool,
    #[serde(default)]
    pub is_hdr: bool,
    #[serde(default)]
    pub animated: bool,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorChromaKey {
    #[serde(default)]
    pub enabled: bool,
    /// Quita un fondo estático sin croma (filtro backgroundkey).
    #[serde(default)]
    pub auto: bool,
    #[serde(default = "default_chroma_color")]
    pub color: String,
    #[serde(default = "default_chroma_similarity")]
    pub similarity: f64,
    #[serde(default = "default_chroma_blend")]
    pub blend: f64,
    #[serde(default)]
    pub spill: f64,
}

impl Default for EditorChromaKey {
    fn default() -> Self {
        Self {
            enabled: false,
            auto: false,
            color: default_chroma_color(),
            similarity: default_chroma_similarity(),
            blend: default_chroma_blend(),
            spill: 0.0,
        }
    }
}

impl EditorChromaKey {
    fn normalized(&self) -> Self {
        let color = crate::graphics::sanitize_color(&self.color, "#00ff00");
        Self {
            enabled: self.enabled,
            auto: self.auto,
            color,
            similarity: if self.similarity.is_finite() {
                self.similarity.clamp(0.01, 1.0)
            } else {
                default_chroma_similarity()
            },
            blend: if self.blend.is_finite() {
                self.blend.clamp(0.0, 1.0)
            } else {
                default_chroma_blend()
            },
            spill: if self.spill.is_finite() {
                self.spill.clamp(0.0, 1.0)
            } else {
                0.0
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorFit {
    #[default]
    Fit,
    Fill,
    Blur,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EditorTransitionType {
    Fade,
    Fadeblack,
    Fadewhite,
    SlideLeft,
    SlideRight,
    SlideUp,
    SlideDown,
    WipeLeft,
    WipeRight,
    WipeUp,
    WipeDown,
    Circle,
    Zoom,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorTransition {
    #[serde(rename = "type")]
    pub kind: EditorTransitionType,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorTitle {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub font_size: f64,
    pub color: String,
    #[serde(default)]
    pub background: Option<String>,
    #[serde(default = "default_background_opacity")]
    pub background_opacity: f64,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default)]
    pub font_path: Option<String>,
    #[serde(default = "default_true")]
    pub bold: bool,
    #[serde(default)]
    pub italic: bool,
    #[serde(default)]
    pub underline: bool,
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    /// Recorrido calculado por el editor si el título va anclado a una zona.
    #[serde(default)]
    pub anchor_path: Vec<AnchorFrame>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorTransform {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorTransformKeyframe {
    pub time_sec: f64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorCrop {
    #[serde(default)]
    pub left: f64,
    #[serde(default)]
    pub top: f64,
    #[serde(default)]
    pub right: f64,
    #[serde(default)]
    pub bottom: f64,
}

impl Default for EditorCrop {
    fn default() -> Self {
        Self {
            left: 0.0,
            top: 0.0,
            right: 0.0,
            bottom: 0.0,
        }
    }
}

impl EditorCrop {
    fn is_default(&self) -> bool {
        self.left <= 0.0001 && self.top <= 0.0001 && self.right <= 0.0001 && self.bottom <= 0.0001
    }

    fn normalized(&self) -> Self {
        let sanitize = |value: f64| {
            if value.is_finite() {
                value.clamp(0.0, 0.45)
            } else {
                0.0
            }
        };
        Self {
            left: sanitize(self.left),
            top: sanitize(self.top),
            right: sanitize(self.right),
            bottom: sanitize(self.bottom),
        }
    }

    fn width_factor(&self) -> f64 {
        (1.0 - self.left - self.right).max(0.05)
    }

    fn height_factor(&self) -> f64 {
        (1.0 - self.top - self.bottom).max(0.05)
    }
}

fn default_saturation() -> f64 {
    100.0
}

fn default_lut_intensity() -> f64 {
    100.0
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorColor {
    #[serde(default)]
    pub brightness: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default = "default_saturation")]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub tint: f64,
    #[serde(default)]
    pub sharpness: f64,
}

impl Default for EditorColor {
    fn default() -> Self {
        Self {
            brightness: 0.0,
            contrast: 0.0,
            saturation: 100.0,
            temperature: 0.0,
            tint: 0.0,
            sharpness: 0.0,
        }
    }
}

impl EditorColor {
    fn normalized(&self) -> Self {
        let safe = |value: f64, fallback: f64| {
            if value.is_finite() { value } else { fallback }
        };
        Self {
            brightness: safe(self.brightness, 0.0).clamp(-100.0, 100.0),
            contrast: safe(self.contrast, 0.0).clamp(-100.0, 100.0),
            saturation: safe(self.saturation, 100.0).clamp(0.0, 200.0),
            temperature: safe(self.temperature, 0.0).clamp(-100.0, 100.0),
            tint: safe(self.tint, 0.0).clamp(-100.0, 100.0),
            sharpness: safe(self.sharpness, 0.0).clamp(0.0, 100.0),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorTonemapAlgorithm {
    #[default]
    Hable,
    Mobius,
    Reinhard,
    Clip,
    /// Tonemapping con libplacebo (mejor en HDR/HDR10+ cuando FFmpeg lo incluye).
    Placebo,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorTonemap {
    #[serde(default)]
    pub algorithm: EditorTonemapAlgorithm,
    #[serde(default)]
    pub desat: f64,
    #[serde(default)]
    pub peak: f64,
}

impl Default for EditorTonemap {
    fn default() -> Self {
        Self {
            algorithm: EditorTonemapAlgorithm::Hable,
            desat: 0.0,
            peak: 0.0,
        }
    }
}

impl EditorTonemap {
    pub fn filter_string(self) -> String {
        if self.algorithm == EditorTonemapAlgorithm::Placebo {
            let strength = if self.desat.is_finite() {
                self.desat.clamp(0.0, 2.0)
            } else {
                0.0
            };
            let mut filter = String::from(
                "libplacebo=tonemapping=bt.2390:colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv",
            );
            if strength > 0.001 {
                filter.push_str(&format!(":contrast_recovery={strength:.2}"));
            }
            filter.push_str(",format=yuv420p");
            return filter;
        }
        let algorithm = match self.algorithm {
            EditorTonemapAlgorithm::Hable => "hable",
            EditorTonemapAlgorithm::Mobius => "mobius",
            EditorTonemapAlgorithm::Reinhard => "reinhard",
            EditorTonemapAlgorithm::Clip => "clip",
            EditorTonemapAlgorithm::Placebo => unreachable!(),
        };
        let desat = if self.desat.is_finite() {
            self.desat.clamp(0.0, 2.0)
        } else {
            0.0
        };
        let peak = if self.peak.is_finite() {
            self.peak.clamp(0.0, 4000.0)
        } else {
            0.0
        };
        if algorithm == "hable" && desat <= 0.0001 && peak <= 0.0001 {
            return TONEMAP_FILTER.to_string();
        }
        let mut tonemap = format!("tonemap=tonemap={algorithm}:desat={desat:.2}");
        if peak > 0.0001 {
            tonemap.push_str(&format!(":peak={peak:.1}"));
        }
        format!(
            "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,{tonemap},zscale=t=bt709:m=bt709:r=tv,format=yuv420p"
        )
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorClip {
    pub id: String,
    pub asset_id: String,
    pub track_id: String,
    pub start_sec: f64,
    #[serde(default)]
    pub trim_start_sec: f64,
    pub trim_end_sec: f64,
    #[serde(default)]
    pub fit: EditorFit,
    pub transform: EditorTransform,
    #[serde(default)]
    pub transform_keyframes: Vec<EditorTransformKeyframe>,
    #[serde(default)]
    pub crop: EditorCrop,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default)]
    pub rotation: i32,
    #[serde(default)]
    pub color: EditorColor,
    #[serde(default)]
    pub chroma_key: EditorChromaKey,
    #[serde(default)]
    pub lut_path: Option<String>,
    #[serde(default = "default_lut_intensity")]
    pub lut_intensity: f64,
    #[serde(default)]
    pub transition_in: Option<EditorTransition>,
    #[serde(default)]
    pub muted: bool,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default)]
    pub video_fade_in_sec: f64,
    #[serde(default)]
    pub video_fade_out_sec: f64,
    #[serde(default)]
    pub audio_fade_in_sec: f64,
    #[serde(default)]
    pub audio_fade_out_sec: f64,
    #[serde(default)]
    pub volume_keyframes: Vec<EditorVolumeKeyframe>,
    #[serde(default)]
    pub audio_fx: AudioFx,
    #[serde(default = "default_speed")]
    pub speed: f64,
    #[serde(default)]
    pub speed_keyframes: Vec<EditorSpeedKeyframe>,
    #[serde(default)]
    pub stabilization: StabilizationSettings,
    /// Zonas con seguimiento, en coordenadas del archivo original.
    #[serde(default)]
    pub trackers: Vec<EditorTracker>,
}

/// Capítulo de la timeline (marcador con nombre que se exporta como capítulo).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorChapter {
    pub id: String,
    pub start_sec: f64,
    pub title: String,
}

/// Subtítulo individual dentro de una pista suave.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorSubtitleCue {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

/// Pista de subtítulos suaves (incrustada como pista, no quemada).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorSubtitleTrack {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub language: String,
    #[serde(default, rename = "default")]
    pub is_default: bool,
    #[serde(default)]
    pub forced: bool,
    #[serde(default)]
    pub cues: Vec<EditorSubtitleCue>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorProject {
    #[serde(default = "default_schema_version")]
    pub version: u32,
    #[serde(default)]
    pub name: String,
    pub canvas: EditorCanvas,
    #[serde(default)]
    pub video_tracks: Vec<EditorVideoTrack>,
    #[serde(default)]
    pub clips: Vec<EditorClip>,
    #[serde(default)]
    pub audio_tracks: Vec<EditorAudioTrack>,
    #[serde(default)]
    pub audio_clips: Vec<EditorAudioClip>,
    #[serde(default)]
    pub titles: Vec<EditorTitle>,
    #[serde(default)]
    pub graphics: Vec<EditorGraphic>,
    #[serde(default)]
    pub assets: Vec<EditorAsset>,
    #[serde(default)]
    pub chapters: Vec<EditorChapter>,
    #[serde(default)]
    pub subtitles: Vec<EditorSubtitleTrack>,
}

/// Pista de audio ya renderizada a WAV que se incrusta como stream adicional.
#[derive(Debug, Clone, PartialEq)]
pub struct EditorAdditionalAudioTrack {
    pub path: String,
    pub title: String,
    pub language: String,
    pub is_default: bool,
}

pub fn editor_duration(project: &EditorProject) -> f64 {
    let video_end = project
        .clips
        .iter()
        .map(|clip| clip.start_sec + clip_timeline_duration(clip))
        .fold(0.0, f64::max);
    let audio_end = project
        .audio_clips
        .iter()
        .map(|clip| clip.start_sec + audio_clip_timeline_duration(clip))
        .fold(0.0, f64::max);
    let title_end = project
        .titles
        .iter()
        .filter(|title| title.start_sec.is_finite() && title.end_sec.is_finite())
        .map(|title| title.end_sec.max(0.0))
        .fold(0.0, f64::max);
    let graphics_end = project
        .graphics
        .iter()
        .filter(|graphic| graphic.start_sec.is_finite() && graphic.end_sec.is_finite())
        .map(|graphic| graphic.end_sec.max(0.0))
        .fold(0.0, f64::max);
    video_end.max(audio_end).max(title_end).max(graphics_end)
}

/// Proyecto de un solo clip de video para volver a codificar el intermedio ya
/// compuesto (tras la IA): conserva el audio incrustado, sin títulos, gráficos
/// ni pistas extra porque ya están quemados en el archivo.
pub fn editor_project_for_rendered_video(
    path: &str,
    width: u32,
    height: u32,
    fps: f64,
    duration_sec: f64,
    has_audio: bool,
) -> EditorProject {
    let width = even(width.max(2));
    let height = even(height.max(2));
    let fps = if fps.is_finite() && fps > 0.0 {
        fps.clamp(1.0, 240.0)
    } else {
        30.0
    };
    let asset_id = "intermediate-asset".to_string();
    let track_id = "intermediate-track".to_string();
    EditorProject {
        version: EDITOR_SCHEMA_VERSION,
        name: "Intermedio IA".to_string(),
        canvas: EditorCanvas {
            width,
            height,
            fps,
        },
        video_tracks: vec![EditorVideoTrack {
            id: track_id.clone(),
            hidden: false,
            opacity: 1.0,
        }],
        clips: vec![EditorClip {
            id: "intermediate-clip".to_string(),
            asset_id: asset_id.clone(),
            track_id,
            start_sec: 0.0,
            trim_start_sec: 0.0,
            trim_end_sec: duration_sec.max(0.02),
            fit: EditorFit::Fill,
            transform: EditorTransform {
                x: 0.0,
                y: 0.0,
                width: 1.0,
                height: 1.0,
                opacity: 1.0,
            },
            transform_keyframes: Vec::new(),
            crop: EditorCrop::default(),
            flip_h: false,
            flip_v: false,
            rotation: 0,
            color: EditorColor::default(),
            chroma_key: EditorChromaKey::default(),
            lut_path: None,
            lut_intensity: default_lut_intensity(),
            transition_in: None,
            muted: false,
            volume: 1.0,
            video_fade_in_sec: 0.0,
            video_fade_out_sec: 0.0,
            audio_fade_in_sec: 0.0,
            audio_fade_out_sec: 0.0,
            volume_keyframes: Vec::new(),
            audio_fx: AudioFx::default(),
            speed: 1.0,
            speed_keyframes: Vec::new(),
            stabilization: StabilizationSettings::default(),
            trackers: Vec::new(),
        }],
        audio_tracks: Vec::new(),
        audio_clips: Vec::new(),
        titles: Vec::new(),
        graphics: Vec::new(),
        chapters: Vec::new(),
        subtitles: Vec::new(),
        assets: vec![EditorAsset {
            id: asset_id,
            path: path.to_string(),
            kind: EditorAssetKind::Video,
            has_audio,
            is_hdr: false,
            animated: false,
            width,
            height,
            duration_sec: duration_sec.max(0.02),
        }],
    }
}

pub fn validate_editor_project(project: &EditorProject) -> Result<()> {
    if project.clips.is_empty() {
        return Err(Error::Other(
            "El proyecto no tiene clips para exportar.".to_string(),
        ));
    }
    if project.canvas.width == 0 || project.canvas.height == 0 {
        return Err(Error::Other(
            "El lienzo del proyecto no es válido.".to_string(),
        ));
    }
    if !project.canvas.fps.is_finite() || project.canvas.fps <= 0.0 {
        return Err(Error::Other(
            "El frame rate del proyecto no es válido.".to_string(),
        ));
    }
    for clip in &project.clips {
        if !clip.start_sec.is_finite() || clip.start_sec < 0.0 {
            return Err(Error::Other(
                "Hay un clip con un tiempo de inicio inválido.".to_string(),
            ));
        }
        if !clip.trim_start_sec.is_finite()
            || !clip.trim_end_sec.is_finite()
            || clip.trim_end_sec - clip.trim_start_sec <= 0.01
        {
            return Err(Error::Other(
                "Hay un clip con un recorte inválido.".to_string(),
            ));
        }
        if !clip.speed.is_finite() || clip.speed < MIN_CLIP_SPEED || clip.speed > MAX_CLIP_SPEED {
            return Err(Error::Other(
                "Hay un clip con una velocidad inválida.".to_string(),
            ));
        }
        for point in &clip.speed_keyframes {
            if !point.progress.is_finite()
                || !point.speed.is_finite()
                || point.speed < MIN_CLIP_SPEED
                || point.speed > MAX_CLIP_SPEED
            {
                return Err(Error::Other(
                    "Hay una rampa de velocidad inválida.".to_string(),
                ));
            }
        }
    }
    for clip in &project.audio_clips {
        if !clip.start_sec.is_finite() || clip.start_sec < 0.0 {
            return Err(Error::Other(
                "Hay un audio con un tiempo de inicio inválido.".to_string(),
            ));
        }
        if !clip.trim_start_sec.is_finite()
            || !clip.trim_end_sec.is_finite()
            || clip.trim_end_sec - clip.trim_start_sec <= 0.01
        {
            return Err(Error::Other(
                "Hay un audio con un recorte inválido.".to_string(),
            ));
        }
        if !clip.speed.is_finite() || clip.speed < MIN_CLIP_SPEED || clip.speed > MAX_CLIP_SPEED {
            return Err(Error::Other(
                "Hay un audio con una velocidad inválida.".to_string(),
            ));
        }
    }
    for title in &project.titles {
        if !title.start_sec.is_finite()
            || title.start_sec < 0.0
            || !title.end_sec.is_finite()
            || title.end_sec - title.start_sec <= 0.01
        {
            return Err(Error::Other(
                "Hay un título con un tiempo inválido.".to_string(),
            ));
        }
        if !title.font_size.is_finite() || title.font_size <= 0.0 {
            return Err(Error::Other(
                "Hay un título con un tamaño de letra inválido.".to_string(),
            ));
        }
    }
    for graphic in &project.graphics {
        validate_graphic(graphic)?;
    }
    for chapter in &project.chapters {
        if !chapter.start_sec.is_finite() || chapter.start_sec < 0.0 {
            return Err(Error::Other(
                "Hay un capítulo con un tiempo inválido.".to_string(),
            ));
        }
    }
    for track in &project.subtitles {
        for cue in &track.cues {
            if !cue.start_sec.is_finite()
                || !cue.end_sec.is_finite()
                || cue.start_sec < 0.0
                || cue.end_sec - cue.start_sec <= 0.01
            {
                return Err(Error::Other(
                    "Hay un subtítulo con un tiempo inválido.".to_string(),
                ));
            }
        }
    }
    Ok(())
}

pub fn validate_editor_files(project: &EditorProject) -> Result<()> {
    let assets: HashMap<&str, &EditorAsset> = project
        .assets
        .iter()
        .map(|asset| (asset.id.as_str(), asset))
        .collect();
    for clip in &project.clips {
        if let Some(asset) = assets.get(clip.asset_id.as_str())
            && !Path::new(&asset.path).is_file()
        {
            return Err(Error::FileNotFound(asset.path.clone().into()));
        }
        if clip.lut_intensity > 0.001
            && let Some(lut_path) = clip
                .lut_path
                .as_deref()
                .map(str::trim)
                .filter(|path| !path.is_empty())
            && !Path::new(lut_path).is_file()
        {
            return Err(Error::FileNotFound(lut_path.into()));
        }
        for tracker in &clip.trackers {
            if tracker.draws_between(clip.trim_start_sec, clip.trim_end_sec)
                && let Some(asset) = tracker
                    .content
                    .asset_id
                    .as_deref()
                    .filter(|_| matches!(tracker.content.kind, ContentKind::Image | ContentKind::Video))
                    .and_then(|id| assets.get(id))
                && !Path::new(&asset.path).is_file()
            {
                return Err(Error::FileNotFound(asset.path.clone().into()));
            }
        }
    }
    for clip in &project.audio_clips {
        if let Some(asset) = assets.get(clip.asset_id.as_str())
            && !Path::new(&asset.path).is_file()
        {
            return Err(Error::FileNotFound(asset.path.clone().into()));
        }
    }
    Ok(())
}

fn clamp_fade_values(duration: f64, fade_in: f64, fade_out: f64) -> (f64, f64) {
    let total = duration.max(0.0);
    let mut input = if fade_in.is_finite() {
        fade_in.clamp(0.0, total)
    } else {
        0.0
    };
    let mut output = if fade_out.is_finite() {
        fade_out.clamp(0.0, total)
    } else {
        0.0
    };
    if input + output > total && input + output > 0.0001 {
        let scale = total / (input + output);
        input *= scale;
        output *= scale;
    }
    (input, output)
}

fn overlay_progress(start: f64, duration: f64) -> String {
    let raw = format!("min(1\\,max(0\\,(t-{start:.3})/{duration:.3}))");
    format!("({raw}*{raw}*(3-2*{raw}))")
}

fn local_progress(duration: f64) -> String {
    let raw = format!("min(1\\,max(0\\,T/{duration:.3}))");
    format!("({raw}*{raw}*(3-2*{raw}))")
}

fn transition_mask_filter(
    kind: EditorTransitionType,
    width: u32,
    height: u32,
    duration: f64,
) -> Option<String> {
    if !matches!(
        kind,
        EditorTransitionType::WipeLeft
            | EditorTransitionType::WipeRight
            | EditorTransitionType::WipeUp
            | EditorTransitionType::WipeDown
            | EditorTransitionType::Circle
    ) {
        return None;
    }
    let progress = local_progress(duration);
    let alpha = match kind {
        EditorTransitionType::WipeLeft => {
            format!("if(lt(X\\,{width}*{progress})\\,255\\,0)")
        }
        EditorTransitionType::WipeRight => {
            format!("if(gt(X\\,{width}*(1-{progress}))\\,255\\,0)")
        }
        EditorTransitionType::WipeUp => {
            format!("if(lt(Y\\,{height}*{progress})\\,255\\,0)")
        }
        EditorTransitionType::WipeDown => {
            format!("if(gt(Y\\,{height}*(1-{progress}))\\,255\\,0)")
        }
        EditorTransitionType::Circle => {
            let cx = width as f64 / 2.0;
            let cy = height as f64 / 2.0;
            let radius = (cx * cx + cy * cy).sqrt();
            format!(
                "if(lte(pow(X-{cx:.3}\\,2)+pow(Y-{cy:.3}\\,2)\\,pow({radius:.3}*{progress}\\,2))\\,255\\,0)"
            )
        }
        _ => return None,
    };
    Some(format!(
        ",geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='{alpha}':enable='lte(t\\,{duration:.3})'"
    ))
}

fn transition_zoom_filter(
    kind: EditorTransitionType,
    width: u32,
    height: u32,
    fps: f64,
    duration: f64,
) -> Option<String> {
    if kind != EditorTransitionType::Zoom {
        return None;
    }
    let frames = (fps * duration).max(1.0);
    Some(format!(
        ",zoompan=z='1+0.12*(1-min(1\\,on/{frames:.3}))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={width}x{height}:fps={fps:.3}"
    ))
}

fn build_alpha_filters(
    clip_duration: f64,
    clip_fade_in: f64,
    clip_fade_out: f64,
    transition_in: Option<(f64, EditorTransitionType)>,
    transition_out: Option<(f64, EditorTransitionType)>,
) -> String {
    let mut filters = String::new();
    if clip_fade_in > 0.001 {
        filters.push_str(&format!(",fade=t=in:st=0:d={clip_fade_in:.3}:alpha=1"));
    }
    if clip_fade_out > 0.001 {
        let start = (clip_duration - clip_fade_out).max(0.0);
        filters.push_str(&format!(
            ",fade=t=out:st={start:.3}:d={clip_fade_out:.3}:alpha=1"
        ));
    }

    if let Some((fade, kind)) = transition_in {
        match kind {
            EditorTransitionType::Fade | EditorTransitionType::Zoom => {
                filters.push_str(&format!(",fade=t=in:st=0:d={fade:.3}:alpha=1"));
            }
            EditorTransitionType::Fadeblack => {
                filters.push_str(&format!(
                    ",fade=t=in:st={:.3}:d={:.3}:alpha=1",
                    fade / 2.0,
                    fade / 2.0
                ));
            }
            EditorTransitionType::Fadewhite => {
                filters.push_str(&format!(
                    ",fade=t=in:st={:.3}:d={:.3}:alpha=1",
                    fade / 2.0,
                    fade / 2.0
                ));
            }
            _ => {}
        }
    }

    if let Some((fade, kind)) = transition_out {
        let start = (clip_duration - fade).max(0.0);
        match kind {
            EditorTransitionType::Fadeblack => {
                filters.push_str(&format!(
                    ",fade=t=out:st={start:.3}:d={:.3}:alpha=1",
                    fade / 2.0
                ));
            }
            EditorTransitionType::Fadewhite => {
                filters.push_str(&format!(
                    ",fade=t=out:st={start:.3}:d={:.3}:alpha=0:color=white",
                    fade / 2.0
                ));
            }
            _ => {}
        }
    }

    filters
}

fn volume_envelope_expression(keyframes: &[EditorVolumeKeyframe], duration: f64) -> Option<String> {
    let total = duration.max(0.01);
    let mut points: Vec<(f64, f64)> = keyframes
        .iter()
        .filter(|point| point.time_sec.is_finite() && point.volume.is_finite())
        .map(|point| {
            (
                point.time_sec.clamp(0.0, total),
                point.volume.clamp(0.0, 1.0),
            )
        })
        .collect();
    if points.is_empty() {
        return None;
    }
    points.sort_by(|left, right| left.0.total_cmp(&right.0));
    points.dedup_by(|left, right| (left.0 - right.0).abs() < 0.0005);
    if points.len() == 1 {
        return Some(format!("{:.4}", points[0].1));
    }

    let last = points[points.len() - 1];
    let mut expression = format!("{:.4}", last.1);
    for pair in points.windows(2).rev() {
        let (start, start_volume) = pair[0];
        let (end, end_volume) = pair[1];
        let span = (end - start).max(0.0001);
        let segment = format!(
            "({start_volume:.4}+({end_volume:.4}-{start_volume:.4})*(t-{start:.3})/{span:.3})"
        );
        expression = format!("if(lt(t\\,{end:.3})\\,{segment}\\,{expression})");
    }
    let first = points[0];
    if first.0 > 0.0005 {
        expression = format!("if(lt(t\\,{:.3})\\,{:.4}\\,{expression})", first.0, first.1);
    }
    Some(expression)
}

#[derive(Debug, Clone, Copy)]
pub struct EditorAudioExportOptions {
    pub normalize_loudness: bool,
    pub target_lufs: f64,
    pub true_peak_dbtp: f64,
    /// Ganancia lineal (dB) medida en una pasada previa sobre la mezcla.
    pub linear_gain_db: Option<f64>,
}

impl Default for EditorAudioExportOptions {
    fn default() -> Self {
        Self {
            normalize_loudness: false,
            target_lufs: DEFAULT_TARGET_LUFS,
            true_peak_dbtp: DEFAULT_TRUE_PEAK_DBTP,
            linear_gain_db: None,
        }
    }
}

pub fn build_editor_args(
    project: &EditorProject,
    quality: EditorExportQuality,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_target(project, quality, None, output)
}

pub fn build_editor_args_with_target(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_audio_options(
        project,
        quality,
        target,
        EditorAudioExportOptions::default(),
        output,
    )
}

pub fn build_editor_args_with_audio_options(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_render_options(
        project,
        quality,
        target,
        audio_options,
        EditorTonemap::default(),
        output,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_editor_args_with_render_options(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_all_options(
        project,
        quality,
        target,
        audio_options,
        tonemap,
        None,
        output,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_editor_args_with_all_options(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_encoder(
        project,
        quality,
        target,
        audio_options,
        tonemap,
        watermark,
        "libx264",
        output,
    )
}

/// Construye la exportación del Editor con un encoder de vídeo concreto
/// (`libx264`, `h264_vaapi`, `h264_nvenc`, `h264_qsv` o `h264_amf`).
#[allow(clippy::too_many_arguments)]
pub fn build_editor_args_with_encoder(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    encoder_name: &str,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_encoder_and_format(
        project,
        quality,
        target,
        audio_options,
        tonemap,
        watermark,
        encoder_name,
        EditorOutputFormat::default(),
        output,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_editor_args_with_encoder_and_format(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    encoder_name: &str,
    output_format: EditorOutputFormat,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_encoder_format_and_stabilization(
        project,
        quality,
        target,
        audio_options,
        tonemap,
        watermark,
        encoder_name,
        output_format,
        &HashMap::new(),
        output,
    )
}

/// Igual que `build_editor_args_with_encoder_and_format`, pero inserta un
/// filtro de estabilización al inicio de la cadena de cada clip (por `clip.id`).
#[allow(clippy::too_many_arguments)]
pub fn build_editor_args_with_encoder_format_and_stabilization(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    encoder_name: &str,
    output_format: EditorOutputFormat,
    stabilization_filters: &HashMap<String, ClipStabilization>,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_tracking(
        project,
        quality,
        target,
        audio_options,
        tonemap,
        watermark,
        encoder_name,
        output_format,
        stabilization_filters,
        &TrackingLayers::default(),
        output,
    )
}

/// Motor de calidad aplicado a la exportación del Editor.
#[derive(Debug, Clone, Default)]
pub struct EditorEngine {
    /// Preset de los encoders por software.
    pub speed: crate::quality::SpeedMode,
    /// Mejoras de imagen tras el escalado final (limpieza, nitidez, deband).
    pub enhance: Option<String>,
    /// CRF elegido por la búsqueda VMAF (sustituye al de la calidad).
    pub crf: Option<u8>,
    /// Solo muestras: renderiza estos tramos `(inicio, duración)` de la línea
    /// de tiempo a FFV1 sin pérdidas y sin audio, como referencia de VMAF.
    pub sample_windows: Option<Vec<(f64, f64)>>,
    /// Compositor intermedio para la pasada de IA: FFV1 sin pérdidas en MKV
    /// con el audio mezclado, sin codificar con el códec final.
    pub intermediate: bool,
}

/// Capas de seguimiento ya escritas en disco, por clip.
#[derive(Debug, Clone, Default)]
pub struct TrackingLayers {
    pub clips: HashMap<String, Vec<TrackerLayer>>,
    /// Gráficos anclados, ya dibujados a tamaño de lienzo.
    pub graphics: HashMap<String, AnchoredGraphicLayer>,
}

#[allow(clippy::too_many_arguments)]
pub fn build_editor_args_with_tracking(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    encoder_name: &str,
    output_format: EditorOutputFormat,
    stabilization_filters: &HashMap<String, ClipStabilization>,
    tracking: &TrackingLayers,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_engine(
        project,
        quality,
        target,
        audio_options,
        tonemap,
        watermark,
        encoder_name,
        output_format,
        stabilization_filters,
        tracking,
        &EditorEngine::default(),
        output,
    )
}

/// Como [`build_editor_args_with_tracking`], con el motor de calidad.
#[allow(clippy::too_many_arguments)]
/// Como [`build_editor_args_with_engine`], sin pistas de audio adicionales.
#[allow(clippy::too_many_arguments)]
pub fn build_editor_args_with_engine(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    encoder_name: &str,
    output_format: EditorOutputFormat,
    stabilization_filters: &HashMap<String, ClipStabilization>,
    tracking: &TrackingLayers,
    engine: &EditorEngine,
    output: &Path,
) -> Result<Vec<String>> {
    build_editor_args_with_engine_and_audio_tracks(
        project,
        quality,
        target,
        audio_options,
        tonemap,
        watermark,
        encoder_name,
        output_format,
        stabilization_filters,
        tracking,
        engine,
        &[],
        output,
    )
}

/// Como [`build_editor_args_with_engine`], incrustando pistas de audio ya
/// renderizadas (WAV) como streams adicionales del archivo final.
#[allow(clippy::too_many_arguments)]
pub fn build_editor_args_with_engine_and_audio_tracks(
    project: &EditorProject,
    quality: EditorExportQuality,
    target: Option<EditorExportTarget>,
    audio_options: EditorAudioExportOptions,
    tonemap: EditorTonemap,
    watermark: Option<WatermarkOverlay>,
    encoder_name: &str,
    output_format: EditorOutputFormat,
    stabilization_filters: &HashMap<String, ClipStabilization>,
    tracking: &TrackingLayers,
    engine: &EditorEngine,
    extra_audio_tracks: &[EditorAdditionalAudioTrack],
    output: &Path,
) -> Result<Vec<String>> {
    validate_editor_project(project)?;
    let output_format = output_format.normalized()?;
    let encoder_codec = if encoder_name.contains("265") || encoder_name.contains("hevc") {
        EditorExportVideoCodec::Hevc
    } else if encoder_name.contains("vp9") || encoder_name.contains("vpx") {
        EditorExportVideoCodec::Vp9
    } else if encoder_name.contains("av1") {
        EditorExportVideoCodec::Av1
    } else {
        EditorExportVideoCodec::H264
    };
    if !engine.intermediate && encoder_codec != output_format.video_codec {
        return Err(Error::Other(format!(
            "El encoder {encoder_name} no corresponde al códec de vídeo {}.",
            output_format.video_codec_name()
        )));
    }
    let sampling = engine.sample_windows.as_deref().filter(|windows| !windows.is_empty());
    let lossless = sampling.is_some() || engine.intermediate;
    let include_extras = sampling.is_none() && !engine.intermediate;
    let encoder_name: &str = if lossless { "ffv1" } else { encoder_name };

    let width = even(project.canvas.width);
    let height = even(project.canvas.height);
    let output_width = target
        .map(|target| even(target.width.max(2)))
        .unwrap_or(width);
    let output_height = target
        .map(|target| even(target.height.max(2)))
        .unwrap_or(height);
    let fps = target
        .map(|target| target.fps_max.min(project.canvas.fps))
        .unwrap_or(project.canvas.fps)
        .clamp(1.0, 240.0);
    let fps_arg = format_fps(fps);
    let duration = editor_duration(project);
    if duration <= 0.0 {
        return Err(Error::InvalidDuration(duration));
    }

    let assets: HashMap<&str, &EditorAsset> = project
        .assets
        .iter()
        .map(|asset| (asset.id.as_str(), asset))
        .collect();
    let tracks: HashMap<&str, (usize, bool, f64)> = project
        .video_tracks
        .iter()
        .enumerate()
        .map(|(index, track)| {
            (
                track.id.as_str(),
                (index, track.hidden, track.opacity.clamp(0.0, 1.0)),
            )
        })
        .collect();
    let audio_tracks: HashMap<&str, &EditorAudioTrack> = project
        .audio_tracks
        .iter()
        .map(|track| (track.id.as_str(), track))
        .collect();

    let render_clips = collect_render_clips(project, &tracks, &assets)?;
    let (previous_indices, next_indices) = neighbor_indices(&render_clips);

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];

    let hardware_upload = encoder_name.ends_with("_vaapi") || encoder_name.ends_with("_qsv");
    if encoder_name.ends_with("_vaapi") {
        let device = crate::hardware::vaapi_device().ok_or_else(|| {
            Error::EncoderUnavailable("VA-API necesita /dev/dri/renderD*".to_string())
        })?;
        args.extend(["-vaapi_device".into(), device]);
    } else if encoder_name.ends_with("_qsv") {
        args.extend([
            "-init_hw_device".into(),
            "qsv=hw".into(),
            "-filter_hw_device".into(),
            "hw".into(),
        ]);
    }

    push_video_inputs(&mut args, &render_clips, &fps_arg);
    let (prepared_graphics, next_input_index) = prepare_graphics_inputs(
        project,
        &mut args,
        &fps_arg,
        render_clips.len(),
        output,
        width,
        height,
        duration,
        tracking,
    )?;
    let watermark_input = if let Some(overlay) = watermark.as_ref() {
        args.push("-loop".into());
        args.push("1".into());
        args.push("-framerate".into());
        args.push(fps_arg.clone());
        args.push("-t".into());
        args.push(format!("{duration:.3}"));
        args.push("-i".into());
        args.push(overlay.path.clone());
        let index = next_input_index;
        Some((overlay, index))
    } else {
        None
    };
    let audio_input_base = next_input_index + usize::from(watermark_input.is_some());

    // Las capas de seguimiento van detrás de todas las demás entradas: así no
    // cambian los índices de gráficos, marca de agua ni audio.
    let audible_clips = project
        .audio_clips
        .iter()
        .filter(|clip| {
            clip.volume > 0.001
                && audio_tracks
                    .get(clip.track_id.as_str())
                    .is_some_and(|track| !track.muted)
                && assets.contains_key(clip.asset_id.as_str())
        })
        .count();
    let tracking_input_base = audio_input_base + audible_clips;

    let mut graph = build_video_graph(
        project,
        &render_clips,
        &previous_indices,
        &next_indices,
        width,
        height,
        output_width,
        output_height,
        fps,
        &fps_arg,
        duration,
        target,
        tonemap,
        &prepared_graphics,
        watermark_input,
        hardware_upload,
        stabilization_filters,
        tracking,
        tracking_input_base,
        engine.enhance.as_deref(),
        sampling.map(sample_select_filter),
        output,
    )?;

    let mut audio_sources: Vec<AudioSource> = Vec::new();
    for (index, entry) in render_clips.iter().enumerate() {
        if !entry.asset.has_audio || entry.clip.muted || entry.clip.volume <= 0.001 {
            continue;
        }
        let transition_in = previous_indices[index]
            .and_then(|previous| effective_transition(&render_clips, previous, index));
        let transition_out =
            next_indices[index].and_then(|next| effective_transition(&render_clips, index, next));
        audio_sources.push(AudioSource {
            input_index: index,
            kind: AudioSourceKind::Clip {
                clip: entry.clip,
                transition_in: transition_in.map(|(duration, _)| duration),
                transition_out: transition_out.map(|(duration, _)| duration),
            },
        });
    }

    let mut extra_audio_inputs = 0usize;
    for audio_clip in &project.audio_clips {
        let Some(track) = audio_tracks.get(audio_clip.track_id.as_str()).copied() else {
            continue;
        };
        if track.muted || audio_clip.volume <= 0.001 {
            continue;
        }
        let Some(asset) = assets.get(audio_clip.asset_id.as_str()).copied() else {
            continue;
        };
        let duration = (audio_clip.trim_end_sec - audio_clip.trim_start_sec).max(0.01);
        let input_index = audio_input_base + extra_audio_inputs;

        if audio_clip.trim_start_sec > 0.0 {
            args.push("-ss".into());
            args.push(format!("{:.3}", audio_clip.trim_start_sec));
        }
        args.push("-t".into());
        args.push(format!("{duration:.3}"));
        args.push("-i".into());
        args.push(asset.path.clone());
        extra_audio_inputs += 1;

        audio_sources.push(AudioSource {
            input_index,
            kind: AudioSourceKind::External {
                clip: audio_clip,
                track,
            },
        });
    }

    debug_assert_eq!(audible_clips, extra_audio_inputs);
    let mut next_input_index = audio_input_base + extra_audio_inputs;
    for entry in &render_clips {
        for layer in tracking.clips.get(&entry.clip.id).into_iter().flatten() {
            args.push("-i".into());
            args.push(layer.path.to_string_lossy().to_string());
            next_input_index += 1;
        }
    }

    let mut extra_audio_streams: Vec<(usize, &EditorAdditionalAudioTrack)> = Vec::new();
    if include_extras {
        for track in extra_audio_tracks {
            if track.path.trim().is_empty() {
                continue;
            }
            args.push("-i".into());
            args.push(track.path.clone());
            extra_audio_streams.push((next_input_index, track));
            next_input_index += 1;
        }
    }

    let mut chapter_metadata_input: Option<usize> = None;
    let mut subtitle_streams: Vec<(usize, &EditorSubtitleTrack)> = Vec::new();
    if include_extras
        && (!project.chapters.is_empty()
            || project.subtitles.iter().any(|track| !track.cues.is_empty()))
    {
        let mux_dir = editor_mux_dir(output);
        let _ = fs::remove_dir_all(&mux_dir);
        fs::create_dir_all(&mux_dir)?;
        if let Some(path) = write_editor_chapters_file(project, duration, &mux_dir)? {
            args.extend([
                "-f".into(),
                "ffmetadata".into(),
                "-i".into(),
                path.to_string_lossy().to_string(),
            ]);
            chapter_metadata_input = Some(next_input_index);
            next_input_index += 1;
        }
        for (index, track) in project.subtitles.iter().enumerate() {
            if track.cues.is_empty() {
                continue;
            }
            let path = mux_dir.join(format!("sub-{index}.srt"));
            fs::write(&path, build_srt_text(&track.cues)).map_err(|error| {
                Error::Other(format!(
                    "No se pudo escribir el subtítulo temporal: {error}"
                ))
            })?;
            args.extend(["-i".into(), path.to_string_lossy().to_string()]);
            subtitle_streams.push((next_input_index, track));
            next_input_index += 1;
        }
    }

    let audio_label = if sampling.is_some() {
        None
    } else {
        append_audio_graph(&audio_sources, duration, audio_options, &mut graph)
    };

    args.extend(["-filter_complex".into(), graph]);
    args.extend(["-map".into(), "[vout]".into()]);
    if let Some(label) = audio_label {
        args.extend(["-map".into(), format!("[{label}]")]);
    }
    for (index, _) in &extra_audio_streams {
        args.extend(["-map".into(), format!("{index}:a:0")]);
    }
    if audio_label.is_none() && extra_audio_streams.is_empty() {
        args.push("-an".into());
    }
    for (index, _) in &subtitle_streams {
        args.extend(["-map".into(), format!("{index}:s:0")]);
    }

    let gop = (fps * 2.0).round().max(1.0) as u32;
    let maxrate = target.and_then(|target| target.maxrate_kbps);
    let bufsize = target.and_then(|target| target.bufsize_kbps);
    if lossless {
        let pix_fmt = if output_format.ten_bit && output_format.video_codec != EditorExportVideoCodec::H264 {
            "yuv420p10le"
        } else {
            "yuv420p"
        };
        args.extend([
            "-c:v".into(),
            "ffv1".into(),
            "-level".into(),
            "3".into(),
            "-slices".into(),
            "24".into(),
            "-threads".into(),
            "0".into(),
            "-pix_fmt".into(),
            pix_fmt.into(),
        ]);
    } else {
        push_editor_video_codec(
            &mut args,
            encoder_name,
            quality,
            engine,
            output_format,
            gop,
            maxrate,
            bufsize,
        )?;
    }
    if !lossless && encoder_name == "hevc_vaapi"
        && let Some(filter) = crate::hardware::hevc_vaapi_crop_filter(output_width, output_height)
    {
        args.extend(["-bsf:v".into(), filter]);
    }
    args.extend(["-fps_mode".into(), "cfr".into(), "-r".into(), fps_arg]);
    if !lossless
        && output_format.video_codec == EditorExportVideoCodec::Hevc
        && output_format.container == EditorExportContainer::Mp4
    {
        args.extend(["-tag:v".into(), "hvc1".into()]);
    }

    if audio_label.is_some() || !extra_audio_streams.is_empty() {
        let audio_bitrate = output_format.audio_bitrate_kbps.unwrap_or_else(|| {
            target
                .map(|target| target.audio_bitrate_kbps)
                .unwrap_or(192)
        });
        let audio_codec = if engine.intermediate {
            EditorExportAudioCodec::Flac
        } else {
            output_format.audio_codec
        };
        match audio_codec {
            EditorExportAudioCodec::Aac => {
                args.extend([
                    "-c:a".into(),
                    "aac".into(),
                    "-b:a".into(),
                    format!("{audio_bitrate}k"),
                    "-ar".into(),
                    "48000".into(),
                    "-ac".into(),
                    "2".into(),
                ]);
            }
            EditorExportAudioCodec::Opus => {
                args.extend([
                    "-c:a".into(),
                    "libopus".into(),
                    "-b:a".into(),
                    format!("{audio_bitrate}k"),
                    "-ar".into(),
                    "48000".into(),
                    "-ac".into(),
                    "2".into(),
                ]);
            }
            EditorExportAudioCodec::Flac => {
                args.extend([
                    "-c:a".into(),
                    "flac".into(),
                    "-ar".into(),
                    "48000".into(),
                    "-ac".into(),
                    "2".into(),
                ]);
            }
        }

        if !extra_audio_streams.is_empty() {
            let default_extra = extra_audio_streams
                .iter()
                .position(|(_, track)| track.is_default);
            let mut stream_index = 0usize;
            if audio_label.is_some() {
                let disposition = if default_extra.is_none() { "default" } else { "0" };
                args.extend([
                    format!("-disposition:a:{stream_index}"),
                    disposition.into(),
                ]);
                stream_index += 1;
            }
            for (position, (_, track)) in extra_audio_streams.iter().enumerate() {
                let title = sanitize_metadata_value(&track.title);
                if !title.is_empty() {
                    args.extend([
                        format!("-metadata:s:a:{stream_index}"),
                        format!("title={title}"),
                    ]);
                }
                let language = sanitize_metadata_value(&track.language);
                if !language.is_empty() {
                    args.extend([
                        format!("-metadata:s:a:{stream_index}"),
                        format!("language={language}"),
                    ]);
                }
                let disposition = if default_extra == Some(position) {
                    "default"
                } else {
                    "0"
                };
                args.extend([
                    format!("-disposition:a:{stream_index}"),
                    disposition.into(),
                ]);
                stream_index += 1;
            }
        }
    }

    if !subtitle_streams.is_empty() {
        let codec = match output_format.container {
            EditorExportContainer::Mp4 => "mov_text",
            EditorExportContainer::Mkv => "srt",
            EditorExportContainer::Webm => "webvtt",
        };
        args.extend(["-c:s".into(), codec.into()]);
        for (index, (_, track)) in subtitle_streams.iter().enumerate() {
            let language = sanitize_metadata_value(&track.language);
            if !language.is_empty() {
                args.extend([
                    format!("-metadata:s:s:{index}"),
                    format!("language={language}"),
                ]);
            }
            let name = sanitize_metadata_value(&track.name);
            if !name.is_empty() {
                args.extend([
                    format!("-metadata:s:s:{index}"),
                    format!("title={name}"),
                ]);
            }
            let mut disposition: Vec<&str> = Vec::new();
            if track.is_default {
                disposition.push("default");
            }
            if track.forced {
                disposition.push("forced");
            }
            let value = if disposition.is_empty() {
                "0".to_string()
            } else {
                disposition.join("+")
            };
            args.extend([format!("-disposition:s:{index}"), value]);
        }
    }

    if let Some(index) = chapter_metadata_input {
        args.extend([
            "-map_metadata".into(),
            index.to_string(),
            "-map_chapters".into(),
            index.to_string(),
        ]);
    } else {
        args.extend(["-map_metadata".into(), "-1".into()]);
    }
    args.extend([
        "-color_primaries".into(),
        "bt709".into(),
        "-color_trc".into(),
        "bt709".into(),
        "-colorspace".into(),
        "bt709".into(),
        "-color_range".into(),
        "tv".into(),
    ]);
    if !lossless && output_format.container == EditorExportContainer::Mp4 {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    args.extend([
        "-t".into(),
        format!("{duration:.3}"),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
        output.to_string_lossy().to_string(),
    ]);

    Ok(args)
}

/// Argumentos del encoder de video del Editor (también para las pruebas de
/// la búsqueda de calidad).
#[allow(clippy::too_many_arguments)]
fn push_editor_video_codec(
    args: &mut Vec<String>,
    encoder_name: &str,
    quality: EditorExportQuality,
    engine: &EditorEngine,
    output_format: EditorOutputFormat,
    gop: u32,
    maxrate: Option<u32>,
    bufsize: Option<u32>,
) -> Result<()> {
    let crf = engine.crf.unwrap_or_else(|| quality.crf());
    let profile = if output_format.video_codec == EditorExportVideoCodec::Hevc {
        "main"
    } else {
        "high"
    };
    match encoder_name {
        "libx264" => {
            args.extend([
                "-c:v".into(),
                "libx264".into(),
                "-preset".into(),
                engine.speed.x264_preset().into(),
                "-crf".into(),
                crf.to_string(),
                "-profile:v".into(),
                "high".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-g".into(),
                gop.to_string(),
                "-x264-params".into(),
                crate::encoder::X264_PSY_PARAMS.into(),
            ]);
            push_editor_rate(args, maxrate, bufsize);
        }
        "libx265" => {
            args.extend([
                "-c:v".into(),
                "libx265".into(),
                "-preset".into(),
                engine.speed.x265_preset().into(),
                "-crf".into(),
                crf.to_string(),
                "-profile:v".into(),
                if output_format.ten_bit { "main10" } else { "main" }.into(),
                "-pix_fmt".into(),
                if output_format.ten_bit { "yuv420p10le" } else { "yuv420p" }.into(),
                "-x265-params".into(),
                format!("keyint={gop}:min-keyint={gop}:scenecut=0:open-gop=0:aq-mode=3"),
            ]);
            push_editor_rate(args, maxrate, bufsize);
        }
        "libvpx-vp9" => {
            args.extend([
                "-c:v".into(),
                "libvpx-vp9".into(),
                "-deadline".into(),
                "good".into(),
                "-cpu-used".into(),
                "2".into(),
                "-row-mt".into(),
                "1".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-g".into(),
                gop.to_string(),
            ]);
            if let Some(kbps) = maxrate {
                args.extend([
                    "-b:v".into(),
                    format!("{kbps}k"),
                    "-maxrate".into(),
                    format!("{kbps}k"),
                ]);
                if let Some(kbps) = bufsize {
                    args.extend(["-bufsize".into(), format!("{kbps}k")]);
                }
            } else {
                args.extend(["-crf".into(), crf.to_string(), "-b:v".into(), "0".into()]);
            }
        }
        name if output_format.video_codec == EditorExportVideoCodec::Av1 => {
            // Equivalencias con los CRF 16/18/20 del Editor en la escala de AV1.
            let crf = engine
                .crf
                .unwrap_or_else(|| editor_default_crf(quality, EditorExportVideoCodec::Av1));
            let pix_fmt = if output_format.ten_bit { "yuv420p10le" } else { "yuv420p" };
            crate::encoder::push_av1_args(
                args,
                name,
                crf,
                gop,
                pix_fmt,
                engine.speed.svtav1_preset(),
            );
        }
        name if name.ends_with("_nvenc") => {
            let cq = (crf as i16 + 3).clamp(0, 51);
            args.extend([
                "-c:v".into(),
                name.into(),
                "-preset".into(),
                "p6".into(),
                "-tune".into(),
                "hq".into(),
                "-rc".into(),
                "vbr".into(),
                "-cq".into(),
                cq.to_string(),
                "-b:v".into(),
                "0".into(),
                "-profile:v".into(),
                profile.into(),
                "-g".into(),
                gop.to_string(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
            push_editor_rate(args, maxrate, bufsize);
        }
        name if name.ends_with("_qsv") => {
            args.extend([
                "-c:v".into(),
                name.into(),
                "-preset".into(),
                "veryslow".into(),
            ]);
            if let Some(kbps) = maxrate {
                args.extend([
                    "-b:v".into(),
                    format!("{kbps}k"),
                    "-maxrate".into(),
                    format!("{kbps}k"),
                ]);
                if let Some(kbps) = bufsize {
                    args.extend(["-bufsize".into(), format!("{kbps}k")]);
                }
            } else {
                args.extend([
                    "-global_quality".into(),
                    ((crf as i16 + 3).clamp(0, 51)).to_string(),
                ]);
            }
            args.extend([
                "-profile:v".into(),
                profile.into(),
                "-g".into(),
                gop.to_string(),
            ]);
        }
        name if name.ends_with("_vaapi") => {
            args.extend([
                "-c:v".into(),
                name.into(),
                "-profile:v".into(),
                profile.into(),
                "-g".into(),
                gop.to_string(),
            ]);
            if let Some(kbps) = maxrate {
                args.extend([
                    "-rc_mode".into(),
                    "VBR".into(),
                    "-b:v".into(),
                    format!("{kbps}k"),
                    "-maxrate".into(),
                    format!("{kbps}k"),
                ]);
                if let Some(kbps) = bufsize {
                    args.extend(["-bufsize".into(), format!("{kbps}k")]);
                }
            } else {
                args.extend([
                    "-rc_mode".into(),
                    "CQP".into(),
                    "-qp".into(),
                    ((crf as i16 + 3).clamp(0, 51)).to_string(),
                ]);
            }
        }
        name if name.ends_with("_amf") => {
            args.extend([
                "-c:v".into(),
                name.into(),
                "-quality".into(),
                "quality".into(),
                "-profile:v".into(),
                profile.into(),
                "-g".into(),
                gop.to_string(),
            ]);
            if let Some(kbps) = maxrate {
                args.extend([
                    "-rc".into(),
                    "vbr_peak".into(),
                    "-b:v".into(),
                    format!("{kbps}k"),
                    "-maxrate".into(),
                    format!("{kbps}k"),
                ]);
                if let Some(kbps) = bufsize {
                    args.extend(["-bufsize".into(), format!("{kbps}k")]);
                }
            } else {
                let qp = (crf as i16 + 3).clamp(0, 51);
                args.extend([
                    "-rc".into(),
                    "cqp".into(),
                    "-qp_i".into(),
                    qp.to_string(),
                    "-qp_p".into(),
                    qp.to_string(),
                ]);
            }
        }
        other => {
            return Err(Error::EncoderUnavailable(other.to_string()));
        }
    }
    Ok(())
}

/// CRF por defecto del Editor en la escala del códec (AV1 usa 0–63).
pub fn editor_default_crf(quality: EditorExportQuality, codec: EditorExportVideoCodec) -> u8 {
    if codec == EditorExportVideoCodec::Av1 {
        match quality {
            EditorExportQuality::Ultra => 22,
            EditorExportQuality::High => 26,
            EditorExportQuality::Balanced => 32,
        }
    } else {
        quality.crf()
    }
}

/// Prueba de la búsqueda de calidad: codifica la referencia de muestras con
/// el encoder y el CRF indicados.
#[allow(clippy::too_many_arguments)]
pub fn build_editor_trial_args(
    reference: &Path,
    encoder_name: &str,
    quality: EditorExportQuality,
    engine: &EditorEngine,
    output_format: EditorOutputFormat,
    target: Option<EditorExportTarget>,
    fps: f64,
    output: &Path,
) -> Result<Vec<String>> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-i".into(),
        reference.to_string_lossy().to_string(),
        "-map".into(),
        "0:v:0".into(),
        "-an".into(),
    ];
    push_editor_video_codec(
        &mut args,
        encoder_name,
        quality,
        engine,
        output_format,
        (fps * 2.0).round().max(1.0) as u32,
        target.and_then(|target| target.maxrate_kbps),
        target.and_then(|target| target.bufsize_kbps),
    )?;
    args.push(output.to_string_lossy().to_string());
    Ok(args)
}

/// `select` que deja solo los tramos de muestra y renumera los fotogramas.
fn sample_select_filter(windows: &[(f64, f64)]) -> String {
    let terms: Vec<String> = windows
        .iter()
        .map(|(start, duration)| format!("between(t,{start:.3},{:.3})", start + duration))
        .collect();
    format!(",select='{}',setpts=N/FRAME_RATE/TB", terms.join("+"))
}

#[derive(Clone, Copy)]
struct RenderClip<'a> {
    clip: &'a EditorClip,
    asset: &'a EditorAsset,
    track_index: usize,
    track_opacity: f64,
}

fn clip_span(clip: &EditorClip) -> f64 {
    clip_timeline_duration(clip).max(0.01)
}

fn clip_source_span(clip: &EditorClip) -> f64 {
    (clip.trim_end_sec - clip.trim_start_sec).max(0.01)
}

fn audio_clip_source_span(clip: &EditorAudioClip) -> f64 {
    (clip.trim_end_sec - clip.trim_start_sec).max(0.01)
}

fn audio_clip_span(clip: &EditorAudioClip) -> f64 {
    audio_clip_timeline_duration(clip).max(0.01)
}

fn canonical_rotation(rotation: i32) -> i32 {
    let normalized = rotation.rem_euclid(360);
    match normalized {
        45..=134 => 90,
        135..=224 => 180,
        225..=314 => 270,
        _ => 0,
    }
}

/// El auto-reframe usa un punto por cada cambio de rumbo del sujeto.
const MAX_TRANSFORM_KEYFRAMES: usize = 240;

fn normalize_transform_keyframes(clip: &EditorClip, duration: f64) -> Vec<EditorTransformKeyframe> {
    let total = duration.max(0.01);
    let mut points: Vec<EditorTransformKeyframe> = clip
        .transform_keyframes
        .iter()
        .filter(|point| {
            point.time_sec.is_finite()
                && point.x.is_finite()
                && point.y.is_finite()
                && point.width.is_finite()
                && point.height.is_finite()
                && point.opacity.is_finite()
        })
        .map(|point| EditorTransformKeyframe {
            time_sec: point.time_sec.clamp(0.0, total),
            x: point.x.clamp(-10.0, 10.0),
            y: point.y.clamp(-10.0, 10.0),
            width: point.width.clamp(0.02, 10.0),
            height: point.height.clamp(0.02, 10.0),
            opacity: point.opacity.clamp(0.0, 1.0),
        })
        .collect();
    points.sort_by(|left, right| left.time_sec.total_cmp(&right.time_sec));
    points.dedup_by(|left, right| (left.time_sec - right.time_sec).abs() < 0.0005);
    points.truncate(MAX_TRANSFORM_KEYFRAMES);
    points
}

fn transform_value_expression(
    points: &[EditorTransformKeyframe],
    time_var: &str,
    field: fn(&EditorTransformKeyframe) -> f64,
) -> String {
    if points.len() == 1 {
        return format!("{:.5}", field(&points[0]));
    }
    if points.iter().all(|point| (field(point) - field(&points[0])).abs() < 5e-6) {
        return format!("{:.5}", field(&points[0]));
    }
    // Árbol equilibrado: FFmpeg limita cuántos `if` se pueden anidar.
    fn branch(
        points: &[EditorTransformKeyframe],
        time_var: &str,
        field: fn(&EditorTransformKeyframe) -> f64,
    ) -> String {
        if points.len() == 2 {
            let (start, end) = (points[0], points[1]);
            let (from, to) = (field(&start), field(&end));
            if (to - from).abs() < 5e-6 {
                return format!("{from:.5}");
            }
            let span = (end.time_sec - start.time_sec).max(0.0001);
            return format!(
                "{from:.5}+({to:.5}-{from:.5})*({time_var}-{:.3})/{span:.4}",
                start.time_sec
            );
        }
        let middle = points.len() / 2;
        format!(
            "if(lt({time_var}\\,{:.3})\\,{}\\,{})",
            points[middle].time_sec,
            branch(&points[..=middle], time_var, field),
            branch(&points[middle..], time_var, field)
        )
    }
    let first = points[0];
    let last = points[points.len() - 1];
    let mut expression = format!(
        "if(lt({time_var}\\,{:.3})\\,{}\\,{:.5})",
        last.time_sec,
        branch(points, time_var, field),
        field(&last)
    );
    if first.time_sec > 0.0005 {
        expression = format!(
            "if(lt({time_var}\\,{:.3})\\,{:.5}\\,{expression})",
            first.time_sec,
            field(&first)
        );
    }
    expression
}

/// Encuadre animado de la pista base que solo desplaza la imagen y siempre
/// llena el lienzo (auto-reframe). Se recorta de la imagen a su tamaño real: el
/// camino general la reduce al lienzo y luego la amplía, y pierde detalle.
/// Devuelve los filtros y la opacidad.
fn panning_crop(
    clip: &EditorClip,
    asset: &EditorAsset,
    keyframes: &[EditorTransformKeyframe],
    width: u32,
    height: u32,
) -> Option<(String, f64)> {
    let first = keyframes.first()?;
    let same = |a: f64, b: f64| (a - b).abs() < 1e-4;
    if clip.fit != EditorFit::Fit
        || asset.width == 0
        || asset.height == 0
        || !same(first.width, first.height)
        || keyframes.iter().any(|point| {
            !same(point.width, first.width)
                || !same(point.height, first.height)
                || !same(point.opacity, first.opacity)
        })
    {
        return None;
    }
    let crop = clip.crop.normalized();
    let mut source = (
        asset.width as f64 * crop.width_factor(),
        asset.height as f64 * crop.height_factor(),
    );
    if matches!(canonical_rotation(clip.rotation), 90 | 270) {
        source = (source.1, source.0);
    }
    // Tamaño de la imagen encajada, en partes del lienzo.
    let relative = (source.0 / source.1) / (width as f64 / height as f64);
    let fitted = (relative.min(1.0), (1.0 / relative).min(1.0));
    let size = (fitted.0 * first.width, fitted.1 * first.height);
    let margin = 2e-3;
    let covers = |position: f64, box_size: f64, content: f64| {
        let start = position + (box_size - content) * 0.5;
        start <= margin && start + content >= 1.0 - margin
    };
    if keyframes
        .iter()
        .any(|p| !covers(p.x, p.width, size.0) || !covers(p.y, p.height, size.1))
    {
        return None;
    }
    // `increase` llena el lienzo justo; el resto es el zoom pedido de más.
    let zoom = (size.0.min(size.1)).max(1.0);
    let scaled = |value: u32| even((value as f64 * zoom).round() as u32);
    let offset = |field: fn(&EditorTransformKeyframe) -> f64, canvas: u32, axis: &str, out: &str| {
        let position = transform_value_expression(keyframes, "t", field);
        format!(
            "'clip(-(({position})*{canvas}+({:.5}*{canvas}-{axis})/2)\\,0\\,{axis}-{out})'",
            first.width
        )
    };
    Some((
        format!(
            ",scale={}:{}:force_original_aspect_ratio=increase,format=rgba,crop={width}:{height}:x={}:y={}",
            scaled(width),
            scaled(height),
            offset(|point| point.x, width, "iw", "ow"),
            offset(|point| point.y, height, "ih", "oh"),
        ),
        first.opacity,
    ))
}

/// Filtros de estabilización de un clip del Editor.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ClipStabilization {
    /// Reducción de fps y tamaño previa, la primera de la cadena del clip.
    pub source_filter: Option<String>,
    pub filter: String,
}

/// Geometría de estabilización de un clip: la resolución que necesita en su
/// momento de mayor ampliación y los fps que conservan la cámara lenta.
pub fn clip_stabilization_geometry(
    project: &EditorProject,
    clip: &EditorClip,
    source_width: u32,
    source_height: u32,
    source_fps: f64,
) -> StabilizationGeometry {
    let keyframes = normalize_transform_keyframes(clip, clip_span(clip));
    let is_base = project
        .video_tracks
        .first()
        .is_some_and(|track| track.id == clip.track_id);
    let largest = |base: f64, pick: fn(&EditorTransformKeyframe) -> f64| {
        keyframes.iter().map(pick).fold(base, f64::max)
    };
    let (box_width, box_height) = if is_base {
        (largest(1.0, |k| k.width), largest(1.0, |k| k.height))
    } else {
        (
            largest(clip.transform.width, |k| k.width),
            largest(clip.transform.height, |k| k.height),
        )
    };

    let crop = clip.crop.normalized();
    let mut visible_width = source_width as f64 * crop.width_factor();
    let mut visible_height = source_height as f64 * crop.height_factor();
    if matches!(canonical_rotation(clip.rotation), 90 | 270) {
        std::mem::swap(&mut visible_width, &mut visible_height);
    }
    let horizontal = project.canvas.width as f64 * box_width / visible_width.max(1.0);
    let vertical = project.canvas.height as f64 * box_height / visible_height.max(1.0);
    let scale = if is_base && clip.fit == EditorFit::Fill {
        horizontal.max(vertical)
    } else {
        horizontal.min(vertical)
    };

    let slowest = normalized_speed_points(&clip.speed_keyframes)
        .iter()
        .map(|point| point.1)
        .fold(normalize_speed(clip.speed), f64::min);
    let fps_limit = project.canvas.fps / slowest.max(MIN_CLIP_SPEED);
    StabilizationGeometry::new(
        source_width,
        source_height,
        source_fps,
        scale,
        Some((fps_limit, &format_fps(fps_limit))),
    )
}

fn clip_geometry_filters(clip: &EditorClip) -> String {
    let mut filters = String::new();
    let crop = clip.crop.normalized();
    if !crop.is_default() {
        filters.push_str(&format!(
            ",crop=iw*{:.4}:ih*{:.4}:iw*{:.4}:ih*{:.4}",
            crop.width_factor(),
            crop.height_factor(),
            crop.left,
            crop.top
        ));
    }
    if clip.flip_h {
        filters.push_str(",hflip");
    }
    if clip.flip_v {
        filters.push_str(",vflip");
    }
    match canonical_rotation(clip.rotation) {
        90 => filters.push_str(",transpose=1"),
        180 => filters.push_str(",transpose=1,transpose=1"),
        270 => filters.push_str(",transpose=2"),
        _ => {}
    }
    filters
}

fn clip_chroma_filters(chroma: &EditorChromaKey) -> String {
    let chroma = chroma.normalized();
    if !chroma.enabled {
        return String::new();
    }
    if chroma.auto {
        return format!(
            ",backgroundkey=threshold=0.08:similarity={:.3}:blend={:.3}",
            chroma.similarity, chroma.blend
        );
    }
    let hex = color_to_ffmpeg(&chroma.color, "#00ff00");
    let mut filters = format!(
        ",chromakey=color=0x{hex}:similarity={:.3}:blend={:.3}",
        chroma.similarity, chroma.blend
    );
    if chroma.spill > 0.01 {
        let r = u8::from_str_radix(&hex[0..2], 16).unwrap_or(0);
        let g = u8::from_str_radix(&hex[2..4], 16).unwrap_or(255);
        let b = u8::from_str_radix(&hex[4..6], 16).unwrap_or(0);
        let screen = if b > g && b > r { "blue" } else { "green" };
        filters.push_str(&format!(",despill=type={screen}:mix={:.2}", chroma.spill));
    }
    filters
}

fn clip_color_filters(color: &EditorColor) -> String {
    let color = color.normalized();
    let mut filters = String::new();
    if color.brightness.abs() > 0.001
        || color.contrast.abs() > 0.001
        || (color.saturation - 100.0).abs() > 0.001
    {
        let contrast = (1.0 + color.contrast / 100.0).clamp(0.05, 2.5);
        let brightness = (color.brightness / 100.0).clamp(-1.0, 1.0);
        let saturation = (color.saturation / 100.0).clamp(0.0, 2.0);
        filters.push_str(&format!(
            ",eq=contrast={contrast:.4}:brightness={brightness:.4}:saturation={saturation:.4}"
        ));
    }
    if color.temperature.abs() > 0.001 || color.tint.abs() > 0.001 {
        let warm = (color.temperature / 100.0 * 0.35).clamp(-1.0, 1.0);
        let tint = (-(color.tint / 100.0) * 0.3).clamp(-1.0, 1.0);
        filters.push_str(&format!(
            ",colorbalance=rm={warm:.4}:bm={:.4}:gm={tint:.4}",
            -warm
        ));
    }
    if color.sharpness > 0.001 {
        let amount = (color.sharpness / 100.0 * 1.5).clamp(0.0, 2.0);
        filters.push_str(&format!(",unsharp=5:5:{amount:.3}:5:5:0"));
    }
    filters
}

fn append_lut_filter(
    clip: &EditorClip,
    index: usize,
    graph: &mut String,
    mut chain: String,
) -> String {
    let Some(path) = clip
        .lut_path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
    else {
        return chain;
    };
    let intensity = if clip.lut_intensity.is_finite() {
        clip.lut_intensity.clamp(0.0, 100.0) / 100.0
    } else {
        1.0
    };
    if intensity <= 0.001 {
        return chain;
    }
    let lut = format!(
        "lut3d=file={}:interp=tetrahedral",
        filter_path(Path::new(path))
    );
    if intensity >= 0.995 {
        chain.push(',');
        chain.push_str(&lut);
        return chain;
    }
    let color_in = format!("colorin{index}");
    let base = format!("colorbase{index}");
    let lut_in = format!("colorlutin{index}");
    let lut_out = format!("colorlut{index}");
    let out = format!("colorout{index}");
    graph.push_str(&format!(";{chain}[{color_in}]"));
    graph.push_str(&format!(";[{color_in}]split=2[{base}][{lut_in}]"));
    graph.push_str(&format!(";[{lut_in}]{lut}[{lut_out}]"));
    graph.push_str(&format!(
        ";[{base}][{lut_out}]blend=all_expr='A*(1-{intensity:.4})+B*{intensity:.4}':shortest=1[{out}]"
    ));
    format!("[{out}]null")
}

fn atempo_filters(speed: f64) -> String {
    let mut speed = normalize_speed(speed);
    if (speed - 1.0).abs() < 0.0005 {
        return String::new();
    }
    let mut filters = Vec::new();
    while speed > 2.0 {
        filters.push("atempo=2.0".to_string());
        speed /= 2.0;
    }
    while speed < 0.5 {
        filters.push("atempo=0.5".to_string());
        speed /= 0.5;
    }
    filters.push(format!("atempo={speed:.4}"));
    format!(",{}", filters.join(","))
}

fn collect_render_clips<'a>(
    project: &'a EditorProject,
    tracks: &HashMap<&str, (usize, bool, f64)>,
    assets: &HashMap<&str, &'a EditorAsset>,
) -> Result<Vec<RenderClip<'a>>> {
    let mut render_clips = Vec::new();
    for clip in &project.clips {
        let Some((track_index, hidden, track_opacity)) = tracks.get(clip.track_id.as_str()) else {
            return Err(Error::Other(format!(
                "El clip {} apunta a una pista que no existe.",
                clip.id
            )));
        };
        if *hidden {
            continue;
        }
        let Some(asset) = assets.get(clip.asset_id.as_str()).copied() else {
            return Err(Error::Other(format!(
                "El clip {} apunta a un archivo que no está en el proyecto.",
                clip.id
            )));
        };
        render_clips.push(RenderClip {
            clip,
            asset,
            track_index: *track_index,
            track_opacity: *track_opacity,
        });
    }

    render_clips.sort_by(|left, right| {
        left.track_index
            .cmp(&right.track_index)
            .then_with(|| left.clip.start_sec.total_cmp(&right.clip.start_sec))
    });

    if render_clips.is_empty() {
        return Err(Error::Other(
            "Todas las pistas del proyecto están ocultas.".to_string(),
        ));
    }
    Ok(render_clips)
}

fn neighbor_indices(render_clips: &[RenderClip]) -> (Vec<Option<usize>>, Vec<Option<usize>>) {
    let mut previous_indices: Vec<Option<usize>> = vec![None; render_clips.len()];
    let mut next_indices: Vec<Option<usize>> = vec![None; render_clips.len()];
    let mut last_by_track: HashMap<usize, usize> = HashMap::new();
    for (index, entry) in render_clips.iter().enumerate() {
        if let Some(previous) = last_by_track.get(&entry.track_index) {
            previous_indices[index] = Some(*previous);
        }
        last_by_track.insert(entry.track_index, index);
    }
    for (index, previous) in previous_indices.iter().enumerate() {
        if let Some(previous) = previous {
            next_indices[*previous] = Some(index);
        }
    }
    (previous_indices, next_indices)
}

fn effective_transition(
    render_clips: &[RenderClip],
    previous_index: usize,
    current_index: usize,
) -> Option<(f64, EditorTransitionType)> {
    let previous = &render_clips[previous_index];
    let current = &render_clips[current_index];
    let transition = current.clip.transition_in.as_ref()?;
    let previous_span = clip_span(previous.clip);
    let current_span = clip_span(current.clip);
    let overlap = previous.clip.start_sec + previous_span - current.clip.start_sec;
    let duration = transition
        .duration_sec
        .min(MAX_TRANSITION_SEC)
        .min(overlap)
        .min(previous_span)
        .min(current_span);
    if duration <= 0.01 {
        None
    } else {
        Some((duration, transition.kind))
    }
}

fn push_video_inputs(args: &mut Vec<String>, render_clips: &[RenderClip], fps_arg: &str) {
    for entry in render_clips {
        if entry.asset.kind == EditorAssetKind::Image {
            if entry.asset.animated {
                if entry.clip.trim_start_sec > 0.0 {
                    args.push("-ss".into());
                    args.push(format!("{:.3}", entry.clip.trim_start_sec));
                }
                args.push("-stream_loop".into());
                args.push("-1".into());
            } else {
                args.push("-loop".into());
                args.push("1".into());
                args.push("-framerate".into());
                args.push(fps_arg.to_string());
            }
        } else if entry.clip.trim_start_sec > 0.0 {
            args.push("-ss".into());
            args.push(format!("{:.3}", entry.clip.trim_start_sec));
        }
        let duration = clip_source_span(entry.clip);
        args.push("-t".into());
        args.push(format!("{duration:.3}"));
        args.push("-i".into());
        args.push(entry.asset.path.clone());
    }
}

struct PreparedGraphic<'a> {
    graphic: &'a EditorGraphic,
    background_input: usize,
    fill_input: Option<usize>,
    start: f64,
    /// Dónde empieza su archivo en la timeline.
    layer_start: f64,
    duration: f64,
    box_x: i32,
    box_y: i32,
    box_w: u32,
    box_h: u32,
}

fn editor_graphic_path(output: &Path, index: usize) -> PathBuf {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    output.hash(&mut hasher);
    index.hash(&mut hasher);
    std::env::temp_dir().join(format!("vc-graphic-{:016x}.svg", hasher.finish()))
}

#[allow(clippy::too_many_arguments)]
fn prepare_graphics_inputs<'a>(
    project: &'a EditorProject,
    args: &mut Vec<String>,
    fps_arg: &str,
    base_input_index: usize,
    output: &Path,
    canvas_width: u32,
    canvas_height: u32,
    duration_total: f64,
    tracking: &TrackingLayers,
) -> Result<(Vec<PreparedGraphic<'a>>, usize)> {
    let mut prepared = Vec::new();
    let mut next_input = base_input_index;
    for (graphic_index, graphic) in project.graphics.iter().enumerate() {
        validate_graphic(graphic)?;
        let Some((start, end)) = graphic.clamp_times(duration_total) else {
            continue;
        };
        let duration = (end - start).max(0.05);
        if let Some(layer) = tracking.graphics.get(&graphic.id) {
            args.push("-i".into());
            args.push(layer.path.to_string_lossy().to_string());
            prepared.push(PreparedGraphic {
                graphic,
                background_input: next_input,
                fill_input: None,
                start,
                layer_start: layer.start_sec,
                duration,
                box_x: 0,
                box_y: 0,
                box_w: canvas_width,
                box_h: canvas_height,
            });
            next_input += 1;
            continue;
        }
        let (box_x, box_y, box_w, box_h) = graphic_pixel_box(graphic, canvas_width, canvas_height);
        if graphic.kind == EditorGraphicKind::Sticker {
            let Some(path) = graphic
                .asset_path
                .as_deref()
                .map(str::trim)
                .filter(|path| !path.is_empty())
            else {
                continue;
            };
            let extension = Path::new(path)
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            if matches!(extension.as_str(), "gif" | "apng" | "webp") {
                args.push("-stream_loop".into());
                args.push("-1".into());
                args.push("-t".into());
                args.push(format!("{duration:.3}"));
            } else {
                args.push("-loop".into());
                args.push("1".into());
                args.push("-framerate".into());
                args.push(fps_arg.to_string());
                args.push("-t".into());
                args.push(format!("{duration:.3}"));
            }
            args.push("-i".into());
            args.push(path.to_string());
            prepared.push(PreparedGraphic {
                graphic,
                background_input: next_input,
                fill_input: None,
                start,
                layer_start: start,
                duration,
                box_x,
                box_y,
                box_w,
                box_h,
            });
            next_input += 1;
            continue;
        }
        let Some(svg) = graphic_svg(graphic, canvas_width, canvas_height)? else {
            continue;
        };
        let path = editor_graphic_path(output, graphic_index);
        fs::write(&path, svg).map_err(|error| {
            Error::Other(format!(
                "No se pudo escribir el gráfico temporal {}: {error}",
                path.display()
            ))
        })?;
        args.push("-loop".into());
        args.push("1".into());
        args.push("-framerate".into());
        args.push(fps_arg.to_string());
        args.push("-t".into());
        args.push(format!("{duration:.3}"));
        args.push("-i".into());
        args.push(path.to_string_lossy().to_string());
        let background_input = next_input;
        next_input += 1;
        let fill_input = if graphic.kind == EditorGraphicKind::Progress {
            let hex = color_to_ffmpeg(&graphic.color, "#d8d3c8");
            args.push("-f".into());
            args.push("lavfi".into());
            args.push("-i".into());
            args.push(format!(
                "color=c=0x{hex}:s={box_w}x{box_h}:r={fps_arg}:d={duration:.3}"
            ));
            let input = next_input;
            next_input += 1;
            Some(input)
        } else {
            None
        };
        prepared.push(PreparedGraphic {
            graphic,
            background_input,
            fill_input,
            start,
            layer_start: start,
            duration,
            box_x,
            box_y,
            box_w,
            box_h,
        });
    }
    Ok((prepared, next_input))
}

#[allow(clippy::too_many_arguments)]
fn build_video_graph(
    project: &EditorProject,
    render_clips: &[RenderClip],
    previous_indices: &[Option<usize>],
    next_indices: &[Option<usize>],
    width: u32,
    height: u32,
    output_width: u32,
    output_height: u32,
    fps: f64,
    fps_arg: &str,
    duration: f64,
    target: Option<EditorExportTarget>,
    tonemap: EditorTonemap,
    graphics: &[PreparedGraphic],
    watermark: Option<(&WatermarkOverlay, usize)>,
    hardware_upload: bool,
    stabilization_filters: &HashMap<String, ClipStabilization>,
    tracking: &TrackingLayers,
    tracking_input_base: usize,
    enhance: Option<&str>,
    sample_select: Option<String>,
    output: &Path,
) -> Result<String> {
    let mut graph =
        format!("color=c=black:s={width}x{height}:r={fps_arg}:d={duration:.3},format=rgba[bg]");
    let mut last_label = "bg".to_string();
    let tonemap_filter = tonemap.filter_string();
    let mut next_tracking_input = tracking_input_base;

    for (index, entry) in render_clips.iter().enumerate() {
        let clip = entry.clip;
        let layer_label = format!("v{index}");
        let overlay_label = format!("o{index}");
        let clip_duration = clip_span(clip);
        let transition_in = previous_indices[index]
            .and_then(|previous| effective_transition(render_clips, previous, index));
        let transition_out =
            next_indices[index].and_then(|next| effective_transition(render_clips, index, next));

        let is_base = entry.track_index == 0;
        let is_image = entry.asset.kind == EditorAssetKind::Image;
        let transform_keyframes = normalize_transform_keyframes(clip, clip_duration);
        let animated_transform = !transform_keyframes.is_empty();
        let layer_opacity =
            (clip.transform.opacity.clamp(0.0, 1.0) * entry.track_opacity).clamp(0.0, 1.0);
        let box_width = if is_base {
            width
        } else {
            even(((clip.transform.width.clamp(0.01, 4.0) * width as f64).round() as u32).max(2))
                .min(width)
        };
        let box_height = if is_base {
            height
        } else {
            even(((clip.transform.height.clamp(0.01, 4.0) * height as f64).round() as u32).max(2))
                .min(height)
        };
        let box_x = if is_base {
            0
        } else {
            (clip.transform.x * width as f64)
                .round()
                .clamp(0.0, (width.saturating_sub(box_width)) as f64) as u32
        };
        let box_y = if is_base {
            0
        } else {
            (clip.transform.y * height as f64)
                .round()
                .clamp(0.0, (height.saturating_sub(box_height)) as f64) as u32
        };

        let (clip_fade_in, clip_fade_out) = clamp_fade_values(
            clip_duration,
            clip.video_fade_in_sec,
            clip.video_fade_out_sec,
        );
        let alpha_filters = build_alpha_filters(
            clip_duration,
            clip_fade_in,
            clip_fade_out,
            transition_in,
            transition_out,
        );
        let mask_filter = transition_in
            .and_then(|(duration, kind)| {
                transition_mask_filter(kind, box_width, box_height, duration)
            })
            .unwrap_or_default();
        let zoom_filter = transition_in
            .and_then(|(duration, kind)| {
                transition_zoom_filter(kind, box_width, box_height, fps, duration)
            })
            .unwrap_or_default();

        let mut overlay_x = box_x.to_string();
        let mut overlay_y = box_y.to_string();
        if let Some((slide, kind)) = transition_in
            && matches!(
                kind,
                EditorTransitionType::SlideLeft
                    | EditorTransitionType::SlideRight
                    | EditorTransitionType::SlideUp
                    | EditorTransitionType::SlideDown
            )
        {
            let progress = overlay_progress(clip.start_sec, slide);
            match kind {
                EditorTransitionType::SlideLeft => {
                    overlay_x = format!("{box_x}+({width}-{box_x})*(1-{progress})");
                }
                EditorTransitionType::SlideRight => {
                    overlay_x = format!("{box_x}-({box_x}+{box_width})*(1-{progress})");
                }
                EditorTransitionType::SlideUp => {
                    overlay_y = format!("{box_y}+({height}-{box_y})*(1-{progress})");
                }
                EditorTransitionType::SlideDown => {
                    overlay_y = format!("{box_y}-({box_y}+{box_height})*(1-{progress})");
                }
                _ => {}
            }
        }

        let source_span = clip_source_span(clip);
        let speed = if is_image {
            1.0
        } else {
            normalize_speed(clip.speed)
        };
        let speed_points = if is_image {
            Vec::new()
        } else {
            normalized_speed_points(&clip.speed_keyframes)
        };
        let stabilization_filter = if is_image {
            None
        } else {
            stabilization_filters
                .get(&clip.id)
                .filter(|stabilization| !stabilization.filter.trim().is_empty())
        };
        let mut source_prefix = format!("[{index}:v]");
        // El seguimiento se compone sobre la fuente: estabilización, velocidad
        // y encuadre lo arrastran igual que al propio video.
        let tracker_layers = tracking.clips.get(&clip.id).map_or(&[][..], Vec::as_slice);
        if !tracker_layers.is_empty() {
            let inputs: Vec<usize> =
                (next_tracking_input..next_tracking_input + tracker_layers.len()).collect();
            next_tracking_input += tracker_layers.len();
            let label = format!("trk{index}");
            graph.push(';');
            graph.push_str(&layers_graph(
                &source_prefix,
                &label,
                tracker_layers,
                &inputs,
                entry.asset.is_hdr.then_some(tonemap_filter.as_str()),
            ));
            source_prefix = format!("[{label}]");
        }
        let needs_tonemap = entry.asset.is_hdr && tracker_layers.is_empty();
        let tonemap_before_stabilization = stabilization_filter.is_some() && needs_tonemap;
        if let Some(stabilization) = stabilization_filter {
            if let Some(filter) = &stabilization.source_filter {
                source_prefix.push_str(filter);
                source_prefix.push(',');
            }
            if tonemap_before_stabilization {
                source_prefix.push_str(&tonemap_filter);
                source_prefix.push(',');
            }
            source_prefix.push_str(stabilization.filter.trim());
            source_prefix.push(',');
        }
        let mut chain = if !speed_points.is_empty() {
            // Una sola expresión por tramos: cortar y unir cada tramo con su
            // propio `fps` redondeaba cada uno y el video se desfasaba.
            let step_source = source_span / SPEED_RAMP_STEPS as f64;
            let mut expression = String::new();
            let mut elapsed = 0.0;
            for step in 0..SPEED_RAMP_STEPS {
                let progress = (step as f64 + 0.5) / SPEED_RAMP_STEPS as f64;
                let segment_speed = speed_on_curve(&speed_points, speed, progress);
                let start = step as f64 * step_source;
                let piece = format!("{elapsed:.6}+(T-{start:.6})/{segment_speed:.6}");
                if step + 1 == SPEED_RAMP_STEPS {
                    expression.push_str(&piece);
                } else {
                    expression.push_str(&format!(
                        "if(lt(T\\,{:.6})\\,{piece}\\,",
                        start + step_source
                    ));
                }
                elapsed += step_source / segment_speed;
            }
            expression.push_str(&")".repeat(SPEED_RAMP_STEPS - 1));
            format!(
                "{source_prefix}trim=end={source_span:.4},setpts='({expression})/TB',fps={fps_arg}:eof_action=pass,setpts=PTS-STARTPTS"
            )
        } else if (speed - 1.0).abs() >= 0.0005 {
            format!("{source_prefix}setpts=(PTS-STARTPTS)/{speed:.4}")
        } else {
            format!("{source_prefix}setpts=PTS-STARTPTS")
        };
        if needs_tonemap && !tonemap_before_stabilization {
            chain.push(',');
            chain.push_str(&tonemap_filter);
        }
        chain.push_str(&clip_geometry_filters(clip));
        chain.push_str(&clip_chroma_filters(&clip.chroma_key));
        chain.push_str(&clip_color_filters(&clip.color));
        chain = append_lut_filter(clip, index, &mut graph, chain);

        let panning = if is_base {
            panning_crop(clip, entry.asset, &transform_keyframes, width, height)
        } else {
            None
        };
        if let Some((filters, opacity)) = panning {
            let opacity = (opacity * entry.track_opacity).clamp(0.0, 1.0);
            chain.push_str(&format!(
                "{filters}{zoom_filter},format=rgba{mask_filter},colorchannelmixer=aa={opacity:.3}{alpha_filters},setpts=PTS+{:.3}/TB[{layer_label}]",
                clip.start_sec
            ));
            graph.push_str(&format!(";{chain}"));
            graph.push_str(&format!(
                ";[{last_label}][{layer_label}]overlay={overlay_x}:{overlay_y}:eof_action=pass:shortest=0[{overlay_label}]"
            ));
        } else if animated_transform {
            let time_overlay = format!("(t-{:.3})", clip.start_sec);
            let width_scale = transform_value_expression(&transform_keyframes, "t", |k| k.width);
            let height_scale = transform_value_expression(&transform_keyframes, "t", |k| k.height);
            let width_overlay =
                transform_value_expression(&transform_keyframes, &time_overlay, |k| k.width);
            let height_overlay =
                transform_value_expression(&transform_keyframes, &time_overlay, |k| k.height);
            let x_overlay =
                transform_value_expression(&transform_keyframes, &time_overlay, |k| k.x);
            let y_overlay =
                transform_value_expression(&transform_keyframes, &time_overlay, |k| k.y);
            let opacity_local =
                transform_value_expression(&transform_keyframes, "T", |k| k.opacity);

            if is_base {
                if clip.fit == EditorFit::Blur {
                    let split_a = format!("bg{index}");
                    let split_b = format!("fg{index}");
                    let blur = format!("blur{index}");
                    let scaled = format!("scaled{index}");
                    let full = format!("basefull{index}");
                    graph.push_str(&format!(";{chain},split=2[{split_a}][{split_b}]"));
                    graph.push_str(&format!(
                        ";[{split_a}]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},gblur=sigma=30[{blur}]"
                    ));
                    graph.push_str(&format!(
                        ";[{split_b}]scale={width}:{height}:force_original_aspect_ratio=decrease[{scaled}]"
                    ));
                    graph.push_str(&format!(
                        ";[{blur}][{scaled}]overlay=(W-w)/2:(H-h)/2:format=auto[{full}]"
                    ));
                    chain = format!("[{full}]");
                } else {
                    match clip.fit {
                        EditorFit::Fill => chain.push_str(&format!(
                            ",scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}"
                        )),
                        EditorFit::Fit => chain.push_str(&format!(
                            ",scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black"
                        )),
                        EditorFit::Blur => {}
                    }
                }
                // Un `format` tras el escalado animado congelaría su tamaño.
                chain.push_str(&format!(
                    ",format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*({opacity_local})*{:.5}',scale=w='iw*({width_scale})':h='ih*({height_scale})':eval=frame{mask_filter}{alpha_filters},setpts=PTS+{:.3}/TB[{layer_label}]",
                    entry.track_opacity, clip.start_sec
                ));
                graph.push_str(&format!(";{chain}"));
                let animated_x = format!("({x_overlay})*{width}");
                let animated_y = format!("({y_overlay})*{height}");
                graph.push_str(&format!(
                    ";[{last_label}][{layer_label}]overlay={animated_x}:{animated_y}:eof_action=pass:shortest=0[{overlay_label}]"
                ));
            } else {
                // Un `format` tras el escalado animado congelaría su tamaño.
                chain.push_str(&format!(
                    ",format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*({opacity_local})*{:.5}',scale=w={width}*({width_scale}):h={height}*({height_scale}):force_original_aspect_ratio=decrease:eval=frame{mask_filter}{alpha_filters},setpts=PTS+{:.3}/TB[{layer_label}]",
                    entry.track_opacity, clip.start_sec
                ));
                graph.push_str(&format!(";{chain}"));
                let animated_x = format!("({x_overlay})*{width}+(({width_overlay})*{width}-w)/2");
                let animated_y =
                    format!("({y_overlay})*{height}+(({height_overlay})*{height}-h)/2");
                graph.push_str(&format!(
                    ";[{last_label}][{layer_label}]overlay={animated_x}:{animated_y}:eof_action=pass:shortest=0[{overlay_label}]"
                ));
            }
        } else if is_base {
            match clip.fit {
                EditorFit::Fill => {
                    chain.push_str(&format!(
                        ",scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}"
                    ));
                }
                EditorFit::Blur => {
                    let split_a = format!("bg{index}");
                    let split_b = format!("fg{index}");
                    let blur = format!("blur{index}");
                    let scaled = format!("scaled{index}");
                    graph.push_str(&format!(";{chain},split=2[{split_a}][{split_b}]"));
                    graph.push_str(&format!(
                        ";[{split_a}]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},gblur=sigma=30[{blur}]"
                    ));
                    graph.push_str(&format!(
                        ";[{split_b}]scale={width}:{height}:force_original_aspect_ratio=decrease[{scaled}]"
                    ));
                    graph.push_str(&format!(
                        ";[{blur}][{scaled}]overlay=(W-w)/2:(H-h)/2:format=auto{zoom_filter},format=rgba{mask_filter},colorchannelmixer=aa={layer_opacity:.3}{alpha_filters},setpts=PTS+{:.3}/TB[{layer_label}]",
                        clip.start_sec
                    ));
                    graph.push_str(&format!(
                        ";[{last_label}][{layer_label}]overlay={overlay_x}:{overlay_y}:eof_action=pass:shortest=0[{overlay_label}]"
                    ));
                    last_label = overlay_label;
                    continue;
                }
                EditorFit::Fit => {
                    chain.push_str(&format!(
                        ",scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black"
                    ));
                }
            }
            chain.push_str(&format!(
                "{zoom_filter},format=rgba{mask_filter},colorchannelmixer=aa={layer_opacity:.3}{alpha_filters},setpts=PTS+{:.3}/TB[{layer_label}]",
                clip.start_sec
            ));
            graph.push_str(&format!(";{chain}"));
            graph.push_str(&format!(
                ";[{last_label}][{layer_label}]overlay={overlay_x}:{overlay_y}:eof_action=pass:shortest=0[{overlay_label}]"
            ));
        } else {
            let pad_color = if is_image { "black@0" } else { "black" };
            if is_image {
                chain.push_str(",format=rgba");
            }
            chain.push_str(&format!(
                ",scale={box_width}:{box_height}:force_original_aspect_ratio=decrease,pad={box_width}:{box_height}:(ow-iw)/2:(oh-ih)/2:color={pad_color}{zoom_filter},format=rgba{mask_filter},colorchannelmixer=aa={layer_opacity:.3}{alpha_filters},setpts=PTS+{:.3}/TB[{layer_label}]",
                clip.start_sec
            ));
            graph.push_str(&format!(";{chain}"));
            graph.push_str(&format!(
                ";[{last_label}][{layer_label}]overlay={overlay_x}:{overlay_y}:eof_action=pass:shortest=0[{overlay_label}]"
            ));
        }

        last_label = overlay_label;
    }
    for (graphic_index, prepared) in graphics.iter().enumerate() {
        let graphic = prepared.graphic;
        let opacity = graphic.safe_opacity();
        let fade_in = if graphic.fade_in_sec.is_finite() {
            graphic.fade_in_sec.clamp(0.0, prepared.duration)
        } else {
            0.0
        };
        let fade_out = if graphic.fade_out_sec.is_finite() {
            graphic.fade_out_sec.clamp(0.0, prepared.duration)
        } else {
            0.0
        };
        let background_label = format!("graphic{graphic_index}");
        let mut chain = format!(
            "[{}:v]format=rgba,scale={}:{}:force_original_aspect_ratio=decrease",
            prepared.background_input, prepared.box_w, prepared.box_h
        );
        if fade_in > 0.001 {
            chain.push_str(&format!(",fade=t=in:st=0:d={fade_in:.3}:alpha=1"));
        }
        if fade_out > 0.001 {
            let fade_start = (prepared.duration - fade_out).max(0.0);
            chain.push_str(&format!(
                ",fade=t=out:st={fade_start:.3}:d={fade_out:.3}:alpha=1"
            ));
        }
        chain.push_str(&format!(
            ",colorchannelmixer=aa={opacity:.3},setpts=PTS+{:.4}/TB[{background_label}]",
            prepared.layer_start
        ));
        graph.push_str(&format!(";{chain}"));
        let x_expr = format!("{}+({}-w)/2", prepared.box_x, prepared.box_w);
        let y_expr = format!("{}+({}-h)/2", prepared.box_y, prepared.box_h);
        let enable = format!(
            "enable='between(t\\,{:.3}\\,{:.3})'",
            prepared.start,
            prepared.start + prepared.duration
        );
        let background_out = format!("graphicout{graphic_index}");
        graph.push_str(&format!(
            ";[{last_label}][{background_label}]overlay={x_expr}:{y_expr}:eof_action=pass:shortest=0:{enable}[{background_out}]"
        ));
        last_label = background_out;

        if let Some(fill_input) = prepared.fill_input {
            let fill_label = format!("graphicfill{graphic_index}");
            let fill_out = format!("graphicfillout{graphic_index}");
            let progress = format!("min(1\\,max(0\\,T/{:.3}))", prepared.duration);
            let alpha_expr = format!("if(lt(X\\,{}*{progress})\\,alpha(X,Y)\\,0)", prepared.box_w);
            let mut fill_chain = format!(
                "[{fill_input}:v]format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='{alpha_expr}'"
            );
            if fade_in > 0.001 {
                fill_chain.push_str(&format!(",fade=t=in:st=0:d={fade_in:.3}:alpha=1"));
            }
            if fade_out > 0.001 {
                let fade_start = (prepared.duration - fade_out).max(0.0);
                fill_chain.push_str(&format!(
                    ",fade=t=out:st={fade_start:.3}:d={fade_out:.3}:alpha=1"
                ));
            }
            fill_chain.push_str(&format!(
                ",colorchannelmixer=aa={opacity:.3},setpts=PTS+{:.3}/TB[{fill_label}]",
                prepared.start
            ));
            graph.push_str(&format!(";{fill_chain}"));
            graph.push_str(&format!(
                ";[{last_label}][{fill_label}]overlay={}:{}:eof_action=pass:shortest=0:{enable}[{fill_out}]",
                prepared.box_x, prepared.box_y
            ));
            last_label = fill_out;
        }
    }

    let titles_path = write_editor_titles(project, output)?;
    let mut video_chain = format!("[{last_label}]format=yuv420p");
    if let Some(titles_path) = &titles_path {
        let fonts_dir = editor_titles_fonts_dir(titles_path);
        if fonts_dir.is_dir() {
            video_chain.push_str(&format!(
                ",ass=filename={}:fontsdir={}",
                filter_path(titles_path),
                filter_path(&fonts_dir)
            ));
        } else {
            video_chain.push_str(&format!(",ass=filename={}", filter_path(titles_path)));
        }
    }
    if output_width != width || output_height != height {
        let fill = target
            .map(|target| target.fill)
            .unwrap_or(EditorExportFill::Fill);
        match fill {
            EditorExportFill::Fit => video_chain.push_str(&format!(
                ",scale={output_width}:{output_height}:force_original_aspect_ratio=decrease,pad={output_width}:{output_height}:(ow-iw)/2:(oh-ih)/2:color=black"
            )),
            EditorExportFill::Fill => video_chain.push_str(&format!(
                ",scale={output_width}:{output_height}:force_original_aspect_ratio=increase,crop={output_width}:{output_height}"
            )),
        }
    }
    if let Some(enhance) = enhance.map(str::trim).filter(|filter| !filter.is_empty()) {
        video_chain.push_str(&format!(",{enhance}"));
    }
    // La selección de muestras va al final: los títulos usan la marca de tiempo.
    let upload = format!(
        "{}{}",
        sample_select.as_deref().unwrap_or(""),
        if hardware_upload { ",format=nv12,hwupload" } else { "" }
    );
    if let Some((overlay, watermark_input)) = watermark {
        video_chain.push_str("[vpre]");
        graph.push_str(&format!(";{video_chain}"));
        graph.push_str(&format!(
            ";{};[vpre][wm]overlay={}:{}:format=auto{upload}[vout]",
            overlay.filter_chain(watermark_input, "wm"),
            overlay.overlay_x(),
            overlay.overlay_y()
        ));
    } else {
        video_chain.push_str(&upload);
        video_chain.push_str("[vout]");
        graph.push_str(&format!(";{video_chain}"));
    }
    Ok(graph)
}

struct AudioSource<'a> {
    input_index: usize,
    kind: AudioSourceKind<'a>,
}

enum AudioSourceKind<'a> {
    Clip {
        clip: &'a EditorClip,
        transition_in: Option<f64>,
        transition_out: Option<f64>,
    },
    External {
        clip: &'a EditorAudioClip,
        track: &'a EditorAudioTrack,
    },
}

fn audio_source_chain(source: &AudioSource, label: &str) -> (Vec<String>, String) {
    match &source.kind {
        AudioSourceKind::Clip {
            clip,
            transition_in,
            transition_out,
        } => {
            let source_duration = clip_source_span(clip);
            let timeline_duration = clip_span(clip);
            let speed = normalize_speed(clip.speed);
            let speed_points = normalized_speed_points(&clip.speed_keyframes);
            let fx = clip.audio_fx.filters();
            let mut pre_segments = Vec::new();
            let mut chain = if !speed_points.is_empty() {
                let remap_label = format!("aremapped{label}");
                let step_source = source_duration / SPEED_RAMP_STEPS as f64;
                let split_outputs = (0..SPEED_RAMP_STEPS)
                    .map(|step| format!("[as{label}_{step}]"))
                    .collect::<String>();
                pre_segments.push(format!(
                    "[{}:a]asplit={SPEED_RAMP_STEPS}{split_outputs}",
                    source.input_index
                ));
                let mut concat_inputs = String::new();
                for step in 0..SPEED_RAMP_STEPS {
                    let progress = (step as f64 + 0.5) / SPEED_RAMP_STEPS as f64;
                    let segment_speed = speed_on_curve(&speed_points, speed, progress);
                    let start = step as f64 * step_source;
                    let end = if step + 1 == SPEED_RAMP_STEPS {
                        source_duration
                    } else {
                        (step + 1) as f64 * step_source
                    };
                    pre_segments.push(format!(
                        "[as{label}_{step}]atrim=start={start:.4}:end={end:.4},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atempo={segment_speed:.4}[ar{label}_{step}]"
                    ));
                    concat_inputs.push_str(&format!("[ar{label}_{step}]"));
                }
                pre_segments.push(format!(
                    "{concat_inputs}concat=n={SPEED_RAMP_STEPS}:v=0:a=1[{remap_label}]"
                ));
                format!(
                    "[{remap_label}]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo{fx}"
                )
            } else {
                let atempo = atempo_filters(speed);
                format!(
                    "[{}:a]atrim=end={source_duration:.3},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo{fx}{atempo}",
                    source.input_index
                )
            };
            let (audio_fade_in, audio_fade_out) = clamp_fade_values(
                timeline_duration,
                clip.audio_fade_in_sec,
                clip.audio_fade_out_sec,
            );
            if audio_fade_in > 0.001 {
                chain.push_str(&format!(",afade=t=in:st=0:d={audio_fade_in:.3}"));
            }
            if audio_fade_out > 0.001 {
                let fade_start = (timeline_duration - audio_fade_out).max(0.0);
                chain.push_str(&format!(
                    ",afade=t=out:st={fade_start:.3}:d={audio_fade_out:.3}"
                ));
            }
            if let Some(fade) = transition_in {
                chain.push_str(&format!(",afade=t=in:st=0:d={fade:.3}"));
            }
            if let Some(fade) = transition_out {
                let fade_start = (timeline_duration - fade).max(0.0);
                chain.push_str(&format!(",afade=t=out:st={fade_start:.3}:d={fade:.3}"));
            }
            chain.push_str(&format!(",volume={:.3}", clip.volume.clamp(0.0, 1.0)));
            if let Some(expression) =
                volume_envelope_expression(&clip.volume_keyframes, timeline_duration)
            {
                chain.push_str(&format!(",volume='{expression}':eval=frame"));
            }
            let delay_ms = (clip.start_sec.max(0.0) * 1000.0).round() as u64;
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
            }
            chain.push_str(&format!("[{label}]"));
            (pre_segments, chain)
        }
        AudioSourceKind::External { clip, track } => {
            let source_duration = audio_clip_source_span(clip);
            let timeline_duration = audio_clip_span(clip);
            let speed = normalize_speed(clip.speed);
            let atempo = atempo_filters(speed);
            let gain = (clip.volume * track.volume).clamp(0.0, 1.0);
            let fx = clip.audio_fx.filters();
            let mut chain = format!(
                "[{}:a]atrim=end={source_duration:.3},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo{fx}{atempo},volume={gain:.3}",
                source.input_index
            );
            let fade_in = clip.fade_in_sec.clamp(0.0, timeline_duration);
            if fade_in > 0.001 {
                chain.push_str(&format!(",afade=t=in:st=0:d={fade_in:.3}"));
            }
            let fade_out = clip.fade_out_sec.clamp(0.0, timeline_duration);
            if fade_out > 0.001 {
                let fade_start = (timeline_duration - fade_out).max(0.0);
                chain.push_str(&format!(",afade=t=out:st={fade_start:.3}:d={fade_out:.3}"));
            }
            if let Some(expression) =
                volume_envelope_expression(&clip.volume_keyframes, timeline_duration)
            {
                chain.push_str(&format!(",volume='{expression}':eval=frame"));
            }
            let delay_ms = (clip.start_sec.max(0.0) * 1000.0).round() as u64;
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
            }
            chain.push_str(&format!("[{label}]"));
            (Vec::new(), chain)
        }
    }
}

fn sidechain_compress_filter(ducking: &EditorDucking) -> String {
    crate::audio::sidechain_compress_filter(
        ducking.reduction_db,
        ducking.attack_ms,
        ducking.release_ms,
        ducking.sensitivity,
    )
}

enum AudioMastering<'a> {
    Raw,
    Standard,
    Normalized(&'a EditorAudioExportOptions),
}

fn append_audio_graph(
    sources: &[AudioSource],
    duration: f64,
    options: EditorAudioExportOptions,
    graph: &mut String,
) -> Option<&'static str> {
    if options.normalize_loudness {
        let mastering = AudioMastering::Normalized(&options);
        append_audio_graph_with_mastering(sources, duration, mastering, graph)
    } else {
        append_audio_graph_with_mastering(sources, duration, AudioMastering::Standard, graph)
    }
}

fn append_audio_graph_with_mastering(
    sources: &[AudioSource],
    duration: f64,
    mastering: AudioMastering,
    graph: &mut String,
) -> Option<&'static str> {
    if sources.is_empty() {
        return None;
    }

    let mut labels: Vec<String> = Vec::with_capacity(sources.len());
    let mut voice_indices: Vec<usize> = Vec::new();
    let mut duck_groups: Vec<(&str, EditorDucking, Vec<usize>)> = Vec::new();

    for (index, source) in sources.iter().enumerate() {
        let label = format!("a{index}");
        let (pre_segments, chain) = audio_source_chain(source, &label);
        for segment in pre_segments {
            graph.push_str(&format!(";{segment}"));
        }
        graph.push_str(&format!(";{chain}"));
        labels.push(label);
        if let AudioSourceKind::External { track, .. } = &source.kind {
            if track.role == EditorAudioTrackRole::Voz {
                voice_indices.push(index);
            }
            if track.ducking.enabled && track.role != EditorAudioTrackRole::Voz {
                if let Some(group) = duck_groups
                    .iter_mut()
                    .find(|(track_id, _, _)| *track_id == track.id.as_str())
                {
                    group.2.push(index);
                } else {
                    duck_groups.push((track.id.as_str(), track.ducking.clone(), vec![index]));
                }
            }
        }
    }

    let mut final_labels: Vec<Option<String>> = labels.iter().cloned().map(Some).collect();
    let ducking_active = !voice_indices.is_empty() && !duck_groups.is_empty();

    if ducking_active {
        let mut sidechain_labels: Vec<String> = Vec::new();
        for &index in &voice_indices {
            let label = &labels[index];
            let main_label = format!("{label}main");
            let sc_label = format!("{label}sc");
            graph.push_str(&format!(";[{label}]asplit=2[{main_label}][{sc_label}]"));
            final_labels[index] = Some(main_label);
            sidechain_labels.push(sc_label);
        }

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

        let sidechain_for_group: Vec<String> = if duck_groups.len() == 1 {
            vec![bus_label]
        } else {
            let outputs = (0..duck_groups.len())
                .map(|index| format!("[scg{index}]"))
                .collect::<String>();
            graph.push_str(&format!(
                ";[{bus_label}]asplit={}{outputs}",
                duck_groups.len()
            ));
            (0..duck_groups.len())
                .map(|index| format!("scg{index}"))
                .collect()
        };

        for (group_index, (_, ducking, source_indices)) in duck_groups.iter().enumerate() {
            let bed_label = if source_indices.len() == 1 {
                labels[source_indices[0]].clone()
            } else {
                let bed = format!("duckbed{group_index}");
                let inputs = source_indices
                    .iter()
                    .map(|index| format!("[{}]", labels[*index]))
                    .collect::<String>();
                graph.push_str(&format!(
                    ";{inputs}amix=inputs={}:duration=longest:normalize=0[{bed}]",
                    source_indices.len()
                ));
                bed
            };
            let ducked_label = format!("duck{group_index}");
            let compress = sidechain_compress_filter(ducking);
            graph.push_str(&format!(
                ";[{bed_label}][{}]{compress}[{ducked_label}]",
                sidechain_for_group[group_index]
            ));
            for (position, &source_index) in source_indices.iter().enumerate() {
                final_labels[source_index] = if position == 0 {
                    Some(ducked_label.clone())
                } else {
                    None
                };
            }
        }
    }

    let final_labels: Vec<String> = final_labels.into_iter().flatten().collect();
    if final_labels.is_empty() {
        return None;
    }

    let normalization = match mastering {
        AudioMastering::Raw => String::new(),
        AudioMastering::Standard => ",alimiter=limit=0.98:level=false".to_string(),
        AudioMastering::Normalized(options) => {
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
    };

    if final_labels.len() == 1 {
        graph.push_str(&format!(
            ";[{}]apad,atrim=0:{duration:.3}{normalization}[aout]",
            final_labels[0]
        ));
    } else {
        let inputs = final_labels
            .iter()
            .map(|label| format!("[{label}]"))
            .collect::<String>();
        graph.push_str(&format!(
            ";{inputs}amix=inputs={}:duration=longest:normalize=0,apad,atrim=0:{duration:.3}{normalization}[aout]",
            final_labels.len()
        ));
    }
    Some("aout")
}

/// Construye FFmpeg para renderizar solo la mezcla de audio sin masterizar.
/// Se usa para medir loudness y aplicar después una ganancia lineal exacta.
pub fn build_editor_audio_premix_args(
    project: &EditorProject,
    output: &Path,
) -> Result<Option<Vec<String>>> {
    validate_editor_project(project)?;
    let assets: HashMap<&str, &EditorAsset> = project
        .assets
        .iter()
        .map(|asset| (asset.id.as_str(), asset))
        .collect();
    let tracks: HashMap<&str, (usize, bool, f64)> = project
        .video_tracks
        .iter()
        .enumerate()
        .map(|(index, track)| {
            (
                track.id.as_str(),
                (index, track.hidden, track.opacity.clamp(0.0, 1.0)),
            )
        })
        .collect();
    let audio_tracks: HashMap<&str, &EditorAudioTrack> = project
        .audio_tracks
        .iter()
        .map(|track| (track.id.as_str(), track))
        .collect();
    let render_clips = collect_render_clips(project, &tracks, &assets)?;
    let (previous_indices, next_indices) = neighbor_indices(&render_clips);
    let duration = editor_duration(project);
    if duration <= 0.0 {
        return Err(Error::InvalidDuration(duration));
    }

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];
    let mut sources: Vec<AudioSource> = Vec::new();

    for (index, entry) in render_clips.iter().enumerate() {
        if !entry.asset.has_audio || entry.clip.muted || entry.clip.volume <= 0.001 {
            continue;
        }
        let input_index = sources.len();
        let source_duration = clip_source_span(entry.clip);
        if entry.clip.trim_start_sec > 0.0 {
            args.push("-ss".into());
            args.push(format!("{:.3}", entry.clip.trim_start_sec));
        }
        args.push("-t".into());
        args.push(format!("{source_duration:.3}"));
        args.push("-i".into());
        args.push(entry.asset.path.clone());
        let transition_in = previous_indices[index]
            .and_then(|previous| effective_transition(&render_clips, previous, index));
        let transition_out =
            next_indices[index].and_then(|next| effective_transition(&render_clips, index, next));
        sources.push(AudioSource {
            input_index,
            kind: AudioSourceKind::Clip {
                clip: entry.clip,
                transition_in: transition_in.map(|(duration, _)| duration),
                transition_out: transition_out.map(|(duration, _)| duration),
            },
        });
    }

    for audio_clip in &project.audio_clips {
        let Some(track) = audio_tracks.get(audio_clip.track_id.as_str()).copied() else {
            continue;
        };
        if track.muted || audio_clip.volume <= 0.001 {
            continue;
        }
        let Some(asset) = assets.get(audio_clip.asset_id.as_str()).copied() else {
            continue;
        };
        let input_index = sources.len();
        let clip_duration = (audio_clip.trim_end_sec - audio_clip.trim_start_sec).max(0.01);
        if audio_clip.trim_start_sec > 0.0 {
            args.push("-ss".into());
            args.push(format!("{:.3}", audio_clip.trim_start_sec));
        }
        args.push("-t".into());
        args.push(format!("{clip_duration:.3}"));
        args.push("-i".into());
        args.push(asset.path.clone());
        sources.push(AudioSource {
            input_index,
            kind: AudioSourceKind::External {
                clip: audio_clip,
                track,
            },
        });
    }

    if sources.is_empty() {
        return Ok(None);
    }

    let mut graph = String::new();
    append_audio_graph_with_mastering(&sources, duration, AudioMastering::Raw, &mut graph);
    let graph = graph.trim_start_matches(';').to_string();
    args.extend([
        "-filter_complex".into(),
        graph,
        "-map".into(),
        "[aout]".into(),
        "-vn".into(),
        "-c:a".into(),
        "pcm_s16le".into(),
        "-ar".into(),
        "48000".into(),
        "-ac".into(),
        "2".into(),
        output.to_string_lossy().to_string(),
    ]);
    Ok(Some(args))
}

fn push_editor_rate(args: &mut Vec<String>, maxrate: Option<u32>, bufsize: Option<u32>) {
    if let Some(kbps) = maxrate {
        args.extend(["-maxrate".into(), format!("{kbps}k")]);
    }
    if let Some(kbps) = bufsize {
        args.extend(["-bufsize".into(), format!("{kbps}k")]);
    }
}

fn format_fps(fps: f64) -> String {
    if (fps - fps.round()).abs() < 0.0005 {
        format!("{}", fps.round() as u32)
    } else {
        format!("{fps:.3}")
    }
}

/// Carpeta temporal para capítulos/subtítulos muxeados por exportación.
pub fn editor_mux_dir(output: &Path) -> PathBuf {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut hasher = DefaultHasher::new();
    output.hash(&mut hasher);
    let hash = hasher.finish();
    std::env::temp_dir().join(format!("vc-mux-{hash:016x}"))
}

/// Borra los archivos temporales de capítulos y subtítulos de una exportación.
pub fn cleanup_editor_mux_files(output: &Path) {
    let _ = fs::remove_dir_all(editor_mux_dir(output));
}

fn sanitize_metadata_value(value: &str) -> String {
    value
        .trim()
        .replace(['\r', '\n'], " ")
        .trim()
        .to_string()
}

fn escape_ffmetadata(value: &str) -> String {
    let mut escaped = String::new();
    for character in value.trim().chars() {
        match character {
            '\\' => escaped.push_str("\\\\"),
            '=' => escaped.push_str("\\="),
            ';' => escaped.push_str("\\;"),
            '#' => escaped.push_str("\\#"),
            '\r' | '\n' => escaped.push(' '),
            other => escaped.push(other),
        }
    }
    escaped
}

fn write_editor_chapters_file(
    project: &EditorProject,
    duration: f64,
    directory: &Path,
) -> Result<Option<PathBuf>> {
    if !duration.is_finite() || duration <= 0.0 {
        return Ok(None);
    }
    let mut chapters: Vec<&EditorChapter> = project
        .chapters
        .iter()
        .filter(|chapter| {
            chapter.start_sec.is_finite()
                && chapter.start_sec >= 0.0
                && chapter.start_sec < duration
                && !chapter.title.trim().is_empty()
        })
        .collect();
    if chapters.is_empty() {
        return Ok(None);
    }
    chapters.sort_by(|left, right| left.start_sec.total_cmp(&right.start_sec));
    let mut content = String::from(";FFMETADATA1\n");
    if !project.name.trim().is_empty() {
        content.push_str(&format!(
            "title={}\n",
            escape_ffmetadata(&project.name)
        ));
    }
    for (index, chapter) in chapters.iter().enumerate() {
        let start_sec = chapter.start_sec.max(0.0);
        let end_sec = chapters
            .get(index + 1)
            .map(|next| next.start_sec)
            .unwrap_or(duration)
            .min(duration);
        if end_sec - start_sec < 0.05 {
            continue;
        }
        content.push_str("[CHAPTER]\nTIMEBASE=1/1000\n");
        content.push_str(&format!("START={}\n", (start_sec * 1000.0).round() as i64));
        content.push_str(&format!("END={}\n", (end_sec * 1000.0).round() as i64));
        content.push_str(&format!(
            "title={}\n",
            escape_ffmetadata(&chapter.title)
        ));
    }
    if !content.contains("[CHAPTER]") {
        return Ok(None);
    }
    let path = directory.join("chapters.txt");
    fs::write(&path, content).map_err(|error| {
        Error::Other(format!(
            "No se pudo escribir el archivo temporal de capítulos: {error}"
        ))
    })?;
    Ok(Some(path))
}

fn format_srt_time(seconds: f64) -> String {
    let total_ms = (seconds.max(0.0) * 1000.0).round() as u64;
    let hours = total_ms / 3_600_000;
    let minutes = (total_ms / 60_000) % 60;
    let secs = (total_ms / 1000) % 60;
    let millis = total_ms % 1000;
    format!("{hours:02}:{minutes:02}:{secs:02},{millis:03}")
}

/// Genera un SRT a partir de las entradas de una pista de subtítulos.
pub fn build_srt_text(cues: &[EditorSubtitleCue]) -> String {
    let mut sorted: Vec<&EditorSubtitleCue> = cues
        .iter()
        .filter(|cue| {
            cue.start_sec.is_finite()
                && cue.end_sec.is_finite()
                && cue.start_sec >= 0.0
                && cue.end_sec - cue.start_sec > 0.01
                && !cue.text.trim().is_empty()
        })
        .collect();
    sorted.sort_by(|left, right| left.start_sec.total_cmp(&right.start_sec));
    let mut output = String::new();
    for (index, cue) in sorted.iter().enumerate() {
        let text = cue
            .text
            .trim()
            .replace("\r\n", "\n")
            .replace('\r', "\n")
            .replace('\0', "");
        output.push_str(&format!(
            "{}\n{} --> {}\n{}\n\n",
            index + 1,
            format_srt_time(cue.start_sec),
            format_srt_time(cue.end_sec),
            text
        ));
    }
    output
}

/// Ruta temporal del archivo ASS que se quema durante la exportación.
pub fn editor_titles_path(output: &Path) -> PathBuf {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    let mut hasher = DefaultHasher::new();
    output.hash(&mut hasher);
    let hash = hasher.finish();
    std::env::temp_dir().join(format!("vc-titles-{hash:016x}.ass"))
}

/// Carpeta temporal donde se copian las fuentes personalizadas para libass.
pub fn editor_titles_fonts_dir(titles_path: &Path) -> PathBuf {
    let mut path = titles_path.as_os_str().to_os_string();
    path.push(".fonts");
    PathBuf::from(path)
}

/// Escribe los títulos del proyecto en un archivo ASS temporal.
pub fn write_editor_titles(project: &EditorProject, output: &Path) -> Result<Option<PathBuf>> {
    if project.titles.is_empty() {
        return Ok(None);
    }
    let path = editor_titles_path(output);
    let fonts_dir = editor_titles_fonts_dir(&path);
    let _ = fs::remove_dir_all(&fonts_dir);
    let mut custom_fonts: Vec<&str> = project
        .titles
        .iter()
        .filter_map(|title| title.font_path.as_deref())
        .filter(|font_path| !font_path.trim().is_empty())
        .collect();
    custom_fonts.sort_unstable();
    custom_fonts.dedup();
    if !custom_fonts.is_empty() {
        fs::create_dir_all(&fonts_dir).map_err(|error| {
            Error::Other(format!(
                "No se pudo preparar la carpeta de fuentes: {error}"
            ))
        })?;
        let mut copied = 0usize;
        for (index, font_path) in custom_fonts.iter().enumerate() {
            let source = Path::new(font_path);
            if !source.is_file() {
                continue;
            }
            let extension = source
                .extension()
                .and_then(|value| value.to_str())
                .map(|value| value.to_ascii_lowercase())
                .filter(|value| value == "ttf" || value == "otf" || value == "ttc")
                .unwrap_or_else(|| "ttf".to_string());
            let target = fonts_dir.join(format!("font-{index}.{extension}"));
            if fs::copy(source, target).is_ok() {
                copied += 1;
            }
        }
        if copied == 0 {
            let _ = fs::remove_dir_all(&fonts_dir);
        }
    }
    let script = editor_titles_script(project);
    fs::write(&path, script).map_err(|error| {
        Error::Other(format!(
            "No se pudo escribir el archivo de títulos: {error}"
        ))
    })?;
    Ok(Some(path))
}

fn editor_titles_script(project: &EditorProject) -> String {
    let width = project.canvas.width.max(2);
    let height = project.canvas.height.max(2);
    let mut script = String::new();
    script.push_str("[Script Info]\n");
    script.push_str("ScriptType: v4.00+\n");
    script.push_str(&format!("PlayResX: {width}\n"));
    script.push_str(&format!("PlayResY: {height}\n"));
    script.push_str("WrapStyle: 0\n");
    script.push_str("ScaledBorderAndShadow: yes\n");
    script.push_str("\n[V4+ Styles]\n");
    script.push_str("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n");
    script.push_str("Style: VC,Inter,64,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,3,0,0,5,40,40,40,1\n");
    script.push_str("\n[Events]\n");
    script.push_str(
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
    );

    for title in &project.titles {
        let duration = title.end_sec - title.start_sec;
        if !duration.is_finite() || duration <= 0.0 {
            continue;
        }
        let fade_in = title.fade_in_sec.clamp(0.0, duration).max(0.0);
        let fade_out = title.fade_out_sec.clamp(0.0, duration).max(0.0);
        if !title.anchor_path.is_empty() {
            push_anchored_title(&mut script, title, width as f64, height as f64);
            continue;
        }
        let mut tags = String::new();
        tags.push_str(&format!(
            "\\an5\\pos({:.0},{:.0})",
            title.x.clamp(0.0, 1.0) * width as f64,
            title.y.clamp(0.0, 1.0) * height as f64
        ));
        tags.push_str(&format!(
            "\\fn{}\\fs{:.0}",
            title.font_family.replace(['{', '}', '\\'], ""),
            title.font_size.clamp(4.0, 1000.0)
        ));
        tags.push_str(if title.bold { "\\b1" } else { "\\b0" });
        tags.push_str(if title.italic { "\\i1" } else { "\\i0" });
        tags.push_str(if title.underline { "\\u1" } else { "\\u0" });
        tags.push_str(&format!("\\c{}", ass_color(&title.color)));
        match &title.background {
            Some(background) => {
                let padding = (title.font_size * 0.14).round().max(2.0);
                tags.push_str(&format!("\\bord{padding:.0}"));
                tags.push_str(&format!("\\3c{}", ass_color(background)));
                tags.push_str(&format!(
                    "\\3a{}",
                    ass_alpha(1.0 - title.background_opacity.clamp(0.0, 1.0))
                ));
            }
            None => tags.push_str("\\bord0\\shad0"),
        }
        let (in_ms, out_ms) = if fade_in > 0.0 || fade_out > 0.0 {
            (
                (fade_in * 1000.0).round() as u64,
                (fade_out * 1000.0).round() as u64,
            )
        } else {
            (0, 0)
        };
        if in_ms > 0 || out_ms > 0 {
            tags.push_str(&format!("\\fad({in_ms},{out_ms})"));
        }
        let text = escape_ass_text(&title.text);
        if text.trim().is_empty() {
            continue;
        }
        script.push_str(&format!(
            "Dialogue: 0,{},{},VC,,0,0,0,,{{{tags}}}{text}\n",
            ass_time(title.start_sec),
            ass_time(title.end_sec)
        ));
    }
    script
}

/// Un evento por fotograma. El fundido se expresa en tiempos del título
/// completo, que respecto a cada evento pueden ser negativos.
fn push_anchored_title(script: &mut String, title: &EditorTitle, width: f64, height: f64) {
    let text = escape_ass_text(&title.text);
    if text.trim().is_empty() {
        return;
    }
    let duration = title.end_sec - title.start_sec;
    let fade_in = title.fade_in_sec.clamp(0.0, duration);
    let fade_out = title.fade_out_sec.clamp(0.0, duration);
    let mut style = format!("\\fn{}", title.font_family.replace(['{', '}', '\\'], ""));
    style.push_str(if title.bold { "\\b1" } else { "\\b0" });
    style.push_str(if title.italic { "\\i1" } else { "\\i0" });
    style.push_str(if title.underline { "\\u1" } else { "\\u0" });
    style.push_str(&format!("\\c{}", ass_color(&title.color)));
    if let Some(background) = &title.background {
        style.push_str(&format!(
            "\\3c{}\\3a{}",
            ass_color(background),
            ass_alpha(1.0 - title.background_opacity.clamp(0.0, 1.0))
        ));
    }
    let frames = &title.anchor_path;
    for (index, &[time, x, y, scale, angle]) in frames.iter().enumerate() {
        // Los cortes caen entre fotogramas: ASS solo guarda centésimas.
        let start = match index.checked_sub(1) {
            Some(before) => (frames[before][0] + time) / 2.0,
            None => title.start_sec,
        }
        .max(title.start_sec);
        let end = match frames.get(index + 1) {
            Some(next) => (time + next[0]) / 2.0,
            None => title.end_sec,
        }
        .min(title.end_sec);
        let (from, to) = (ass_time(start), ass_time(end));
        if ![time, x, y, scale, angle].iter().all(|v| v.is_finite()) || end <= start || from == to
        {
            continue;
        }
        let size = (title.font_size * scale).clamp(1.0, 4000.0);
        let border = if title.background.is_some() {
            (size * 0.14).max(1.0)
        } else {
            0.0
        };
        let mut tags = format!(
            "\\an5\\pos({:.2},{:.2})\\fs{size:.2}\\bord{border:.2}\\shad0\\frz{:.3}",
            x * width,
            y * height,
            -angle
        );
        if fade_in > 0.0 || fade_out > 0.0 {
            let at = |sec: f64| ((title.start_sec + sec - start) * 1000.0).round() as i64;
            tags.push_str(&format!(
                "\\fade(255,0,255,{},{},{},{})",
                at(0.0),
                at(fade_in),
                at(duration - fade_out),
                at(duration)
            ));
        }
        script.push_str(&format!(
            "Dialogue: 0,{from},{to},VC,,0,0,0,,{{{tags}{style}}}{text}\n"
        ));
    }
}

fn ass_color(hex: &str) -> String {
    let value = hex.trim_start_matches('#');
    if value.len() != 6 || !value.chars().all(|c| c.is_ascii_hexdigit()) {
        return "&H00FFFFFF&".to_string();
    }
    let red = &value[0..2];
    let green = &value[2..4];
    let blue = &value[4..6];
    format!("&H00{blue}{green}{red}&")
}

fn ass_alpha(opacity: f64) -> String {
    let alpha = (opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("&H{alpha:02X}&")
}

fn ass_time(seconds: f64) -> String {
    let total_centis = (seconds.max(0.0) * 100.0).round() as u64;
    let centis = total_centis % 100;
    let total_secs = total_centis / 100;
    let secs = total_secs % 60;
    let total_mins = total_secs / 60;
    let mins = total_mins % 60;
    let hours = total_mins / 60;
    format!("{hours}:{mins:02}:{secs:02}.{centis:02}")
}

fn escape_ass_text(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars() {
        match ch {
            '\r' => {}
            '\n' => out.push_str("\\N"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\\' => out.push_str("\\\\"),
            _ => out.push(ch),
        }
    }
    out
}

fn default_schema_version() -> u32 {
    1
}

fn default_speed() -> f64 {
    1.0
}

fn default_chroma_color() -> String {
    "#00ff00".to_string()
}

fn default_chroma_similarity() -> f64 {
    0.25
}

fn default_chroma_blend() -> f64 {
    0.15
}

fn normalize_speed(speed: f64) -> f64 {
    if speed.is_finite() {
        speed.clamp(MIN_CLIP_SPEED, MAX_CLIP_SPEED)
    } else {
        1.0
    }
}

fn normalized_speed_points(keyframes: &[EditorSpeedKeyframe]) -> Vec<(f64, f64)> {
    let mut points: Vec<(f64, f64)> = keyframes
        .iter()
        .filter(|point| {
            point.progress.is_finite()
                && point.speed.is_finite()
                && point.speed >= MIN_CLIP_SPEED
                && point.speed <= MAX_CLIP_SPEED
        })
        .map(|point| (point.progress.clamp(0.0, 1.0), point.speed))
        .collect();
    points.sort_by(|left, right| left.0.total_cmp(&right.0));
    points.dedup_by(|left, right| (left.0 - right.0).abs() < 0.0005);
    points.truncate(32);
    points
}

fn speed_on_curve(points: &[(f64, f64)], base_speed: f64, progress: f64) -> f64 {
    if points.is_empty() {
        return normalize_speed(base_speed);
    }
    let progress = progress.clamp(0.0, 1.0);
    if progress <= points[0].0 {
        return points[0].1;
    }
    let last = points[points.len() - 1];
    if progress >= last.0 {
        return last.1;
    }
    for pair in points.windows(2) {
        let (start_progress, start_speed) = pair[0];
        let (end_progress, end_speed) = pair[1];
        if progress <= end_progress {
            let span = (end_progress - start_progress).max(0.0001);
            let mix = (progress - start_progress) / span;
            return normalize_speed(start_speed + (end_speed - start_speed) * mix);
        }
    }
    last.1
}

/// Duración en la timeline de un clip de video (en segundos).
pub fn clip_timeline_duration(clip: &EditorClip) -> f64 {
    let source_span = (clip.trim_end_sec - clip.trim_start_sec).max(0.0);
    if source_span <= 0.0 {
        return 0.0;
    }
    let points = normalized_speed_points(&clip.speed_keyframes);
    if points.is_empty() {
        return source_span / normalize_speed(clip.speed);
    }
    let step_source = source_span / SPEED_RAMP_STEPS as f64;
    let mut total = 0.0;
    for step in 0..SPEED_RAMP_STEPS {
        let progress = (step as f64 + 0.5) / SPEED_RAMP_STEPS as f64;
        let speed = speed_on_curve(&points, clip.speed, progress);
        total += step_source / speed;
    }
    total
}

/// Duración en la timeline de un clip de audio externo.
pub fn audio_clip_timeline_duration(clip: &EditorAudioClip) -> f64 {
    let source_span = (clip.trim_end_sec - clip.trim_start_sec).max(0.0);
    (source_span / normalize_speed(clip.speed)).max(0.0)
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

fn default_fps() -> f64 {
    30.0
}

fn default_opacity() -> f64 {
    1.0
}

fn default_volume() -> f64 {
    1.0
}

fn default_background_opacity() -> f64 {
    0.55
}

fn default_font_family() -> String {
    "Inter".into()
}

fn default_true() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn project() -> EditorProject {
        EditorProject {
            version: EDITOR_SCHEMA_VERSION,
            name: "Prueba".into(),
            canvas: EditorCanvas {
                width: 1920,
                height: 1080,
                fps: 30.0,
            },
            video_tracks: vec![
                EditorVideoTrack {
                    id: "V1".into(),
                    hidden: false,
                    opacity: 1.0,
                },
                EditorVideoTrack {
                    id: "V2".into(),
                    hidden: false,
                    opacity: 1.0,
                },
            ],
            clips: vec![
                EditorClip {
                    id: "c1".into(),
                    asset_id: "a1".into(),
                    track_id: "V1".into(),
                    start_sec: 0.0,
                    trim_start_sec: 0.0,
                    trim_end_sec: 4.0,
                    fit: EditorFit::Fit,
                    transform: EditorTransform {
                        x: 0.0,
                        y: 0.0,
                        width: 1.0,
                        height: 1.0,
                        opacity: 1.0,
                    },
                    transition_in: None,
                    muted: false,
                    volume: 1.0,
                    video_fade_in_sec: 0.0,
                    video_fade_out_sec: 0.0,
                    audio_fade_in_sec: 0.0,
                    audio_fade_out_sec: 0.0,
                    volume_keyframes: vec![],
                    audio_fx: AudioFx::default(),
                    speed: 1.0,
                    speed_keyframes: vec![],
                    transform_keyframes: vec![],
                    crop: EditorCrop::default(),
                    flip_h: false,
                    flip_v: false,
                    rotation: 0,
                    color: EditorColor::default(),
                    chroma_key: EditorChromaKey::default(),
                    lut_path: None,
                    lut_intensity: 100.0,
                    stabilization: StabilizationSettings::default(),
                    trackers: Vec::new(),
                },
                EditorClip {
                    id: "c2".into(),
                    asset_id: "a2".into(),
                    track_id: "V2".into(),
                    start_sec: 2.0,
                    trim_start_sec: 0.0,
                    trim_end_sec: 3.0,
                    fit: EditorFit::Fit,
                    transform: EditorTransform {
                        x: 0.5,
                        y: 0.5,
                        width: 0.4,
                        height: 0.4,
                        opacity: 0.8,
                    },
                    transition_in: None,
                    muted: false,
                    volume: 1.0,
                    video_fade_in_sec: 0.0,
                    video_fade_out_sec: 0.0,
                    audio_fade_in_sec: 0.0,
                    audio_fade_out_sec: 0.0,
                    volume_keyframes: vec![],
                    audio_fx: AudioFx::default(),
                    speed: 1.0,
                    speed_keyframes: vec![],
                    transform_keyframes: vec![],
                    crop: EditorCrop::default(),
                    flip_h: false,
                    flip_v: false,
                    rotation: 0,
                    color: EditorColor::default(),
                    chroma_key: EditorChromaKey::default(),
                    lut_path: None,
                    lut_intensity: 100.0,
                    stabilization: StabilizationSettings::default(),
                    trackers: Vec::new(),
                },
            ],
            audio_tracks: vec![],
            audio_clips: vec![],
            titles: vec![],
            graphics: vec![],
            chapters: vec![],
            subtitles: vec![],
            assets: vec![
                EditorAsset {
                    id: "a1".into(),
                    path: "/tmp/uno.mp4".into(),
                    kind: EditorAssetKind::Video,
                    has_audio: true,
                    is_hdr: false,
                    animated: false,
                    width: 1920,
                    height: 1080,
                    duration_sec: 10.0,
                },
                EditorAsset {
                    id: "a2".into(),
                    path: "/tmp/dos.mp4".into(),
                    kind: EditorAssetKind::Video,
                    has_audio: true,
                    is_hdr: false,
                    animated: false,
                    width: 1920,
                    height: 1080,
                    duration_sec: 10.0,
                },
            ],
        }
    }

    #[test]
    fn duration_is_timeline_end() {
        assert!((editor_duration(&project()) - 5.0).abs() < 0.001);
    }

    #[test]
    fn estabilizacion_hdr_aplica_tonemap_antes_del_filtro() {
        let mut project = project();
        project.assets[0].is_hdr = true;
        let mut filters = HashMap::new();
        filters.insert(
            "c1".to_string(),
            only_filter("vidstabtransform=input='/tmp/c1.trf':smoothing=15"),
        );
        let output = PathBuf::from("/tmp/salida.mp4");
        let args = build_editor_args_with_encoder_and_stabilization_for_test(
            &project,
            &filters,
            &output,
        );
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        let tonemap = graph.find("zscale=t=linear").unwrap();
        let stabilize = graph.find("vidstabtransform=input='/tmp/c1.trf'").unwrap();
        assert!(tonemap < stabilize);
        let after = &graph[stabilize..];
        assert!(after.contains(",setpts=PTS-STARTPTS"));
        assert_eq!(graph.matches("zscale=t=linear").count(), 1);
        assert!(graph.contains("vidstabtransform=input='/tmp/c1.trf':smoothing=15,setpts=PTS-STARTPTS"));
    }

    fn only_filter(filter: &str) -> ClipStabilization {
        ClipStabilization {
            source_filter: None,
            filter: filter.to_string(),
        }
    }

    #[test]
    fn estabilizacion_reduce_la_fuente_antes_del_tonemap() {
        let mut project = project();
        project.assets[0].is_hdr = true;
        let filters = HashMap::from([(
            "c1".to_string(),
            ClipStabilization {
                source_filter: Some("fps=30,scale=1920:1080".into()),
                filter: "vidstabtransform=input='/tmp/c1.trf'".into(),
            },
        )]);
        let args = build_editor_args_with_encoder_and_stabilization_for_test(
            &project,
            &filters,
            &PathBuf::from("/tmp/salida.mp4"),
        );
        let graph = args.iter().find(|arg| arg.contains("vidstabtransform")).unwrap();
        assert!(graph.contains("[0:v]fps=30,scale=1920:1080,zscale=t=linear"));
        assert!(graph.contains("format=yuv420p,vidstabtransform=input='/tmp/c1.trf',setpts="));
    }

    #[test]
    fn geometria_de_clip_respeta_zoom_recorte_y_camara_lenta() {
        let mut project = project();
        project.canvas.width = 1920;
        project.canvas.height = 1080;
        project.canvas.fps = 30.0;
        project.clips[0].fit = EditorFit::Fit;
        let geometry = |project: &EditorProject| {
            clip_stabilization_geometry(project, &project.clips[0], 3840, 2160, 120.0)
        };
        let normal = geometry(&project);
        assert_eq!(normal.transform, (1920, 1080));
        assert_eq!(normal.fps_arg.as_deref(), Some("30"));

        let mut slow = project.clone();
        slow.clips[0].speed = 0.25;
        assert_eq!(geometry(&slow).fps_arg, None);

        // Un recorte a la mitad necesita toda la resolución de la fuente.
        let mut cropped = project.clone();
        cropped.clips[0].crop.left = 0.5;
        cropped.clips[0].crop.top = 0.5;
        assert_eq!(geometry(&cropped).transform, (3840, 2160));
    }

    fn build_editor_args_with_encoder_and_stabilization_for_test(
        project: &EditorProject,
        filters: &HashMap<String, ClipStabilization>,
        output: &Path,
    ) -> Vec<String> {
        build_editor_args_with_encoder_format_and_stabilization(
            project,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libx264",
            EditorOutputFormat::default(),
            filters,
            output,
        )
        .unwrap()
    }

    #[test]
    fn stabilization_filter_se_inserta_al_inicio_de_cada_clip() {
        let project = project();
        let mut filters = HashMap::new();
        filters.insert(
            "c1".to_string(),
            only_filter("vidstabtransform=input='/tmp/c1.trf':smoothing=15"),
        );
        filters.insert(
            "c2".to_string(),
            only_filter("deshake=rx=16:ry=16"),
        );
        let output = PathBuf::from("/tmp/salida.mp4");
        let args = build_editor_args_with_encoder_format_and_stabilization(
            &project,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libx264",
            EditorOutputFormat::default(),
            &filters,
            &output,
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains(
            "[0:v]vidstabtransform=input='/tmp/c1.trf':smoothing=15,setpts=PTS-STARTPTS"
        ));
        assert!(graph.contains("[1:v]deshake=rx=16:ry=16,setpts=PTS-STARTPTS"));
        // La imagen no recibe el filtro aunque exista una entrada en el mapa.
        let mut with_image = filters.clone();
        with_image.insert("c2".to_string(), only_filter("vidstabtransform=input='/tmp/x.trf'"));
        let mut project_image = project.clone();
        project_image.assets[1].kind = EditorAssetKind::Image;
        project_image.assets[1].path = "/tmp/logo.png".into();
        let image_args = build_editor_args_with_encoder_format_and_stabilization(
            &project_image,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libx264",
            EditorOutputFormat::default(),
            &with_image,
            &output,
        )
        .unwrap();
        let image_graph = image_args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| image_args[index + 1].clone())
            .unwrap();
        assert!(!image_graph.contains("[1:v]vidstabtransform"));
    }

    #[test]
    fn image_clip_is_looped_and_keeps_alpha() {
        let mut project = project();
        project.assets[1].kind = EditorAssetKind::Image;
        project.assets[1].has_audio = false;
        project.assets[1].path = "/tmp/logo.png".into();
        project.video_tracks[1].opacity = 0.5;
        project.clips[1].transform.opacity = 0.8;

        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();

        assert!(
            args.windows(2)
                .any(|pair| pair[0] == "-loop" && pair[1] == "1")
        );
        assert!(args.iter().any(|arg| arg == "/tmp/logo.png"));
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].as_str())
            .unwrap();
        assert!(graph.contains("black@0"));
        assert!(graph.contains("colorchannelmixer=aa=0.400"));
    }

    #[test]
    fn args_include_layers_and_audio_mix() {
        let args = build_editor_args(
            &project(),
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("overlay=0:0"));
        assert!(graph.contains("overlay=960:540"));
        assert!(graph.contains("amix=inputs=2"));
        assert!(graph.contains("colorchannelmixer=aa=0.800"));
        assert!(args.iter().any(|arg| arg == "libx264"));
        assert_eq!(args.last().unwrap(), "/tmp/salida.mp4");
    }

    #[test]
    fn muted_clip_is_not_in_audio_mix() {
        let mut project = project();
        project.clips[1].muted = true;
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(!graph.contains("amix=inputs=2"));
        assert!(graph.contains("apad"));
    }

    #[test]
    fn external_audio_is_faded_and_mixed() {
        let mut project = project();
        project.audio_tracks = vec![EditorAudioTrack {
            id: "A1".into(),
            name: "Voz".into(),
            volume: 0.8,
            muted: false,
            role: EditorAudioTrackRole::Neutral,
            ducking: EditorDucking::default(),
        }];
        project.audio_clips = vec![EditorAudioClip {
            id: "ac1".into(),
            asset_id: "a1".into(),
            track_id: "A1".into(),
            start_sec: 1.0,
            trim_start_sec: 0.0,
            trim_end_sec: 2.0,
            volume: 1.0,
            fade_in_sec: 0.5,
            fade_out_sec: 0.5,
            volume_keyframes: vec![],
            audio_fx: AudioFx::default(),
            speed: 1.0,
        }];

        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("afade=t=in:st=0:d=0.500"));
        assert!(graph.contains("afade=t=out:st=1.500:d=0.500"));
        assert!(graph.contains("adelay=1000|1000"));
        assert!(graph.contains("amix=inputs=3"));
        assert!(graph.contains("volume=0.800"));
    }

    #[test]
    fn fadeblack_transition_adds_video_and_audio_fades() {
        let mut project = project();
        project.clips[1].track_id = "V1".into();
        project.clips[1].start_sec = 3.5;
        project.clips[1].transition_in = Some(EditorTransition {
            kind: EditorTransitionType::Fadeblack,
            duration_sec: 0.5,
        });

        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("fade=t=in:st=0.250:d=0.250:alpha=1"));
        assert!(graph.contains("fade=t=out:st=3.500:d=0.250:alpha=1"));
        assert!(graph.contains("afade=t=in:st=0:d=0.500"));
        assert!(graph.contains("afade=t=out:st=3.500:d=0.500"));
    }

    #[test]
    fn slide_transition_uses_time_expression() {
        let mut project = project();
        project.clips[1].track_id = "V1".into();
        project.clips[1].start_sec = 3.5;
        project.clips[1].transition_in = Some(EditorTransition {
            kind: EditorTransitionType::SlideLeft,
            duration_sec: 0.5,
        });

        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("(t-3.500)"));
        assert!(graph.contains("overlay="));
    }

    #[test]
    fn titles_are_written_as_ass_and_burned() {
        let mut project = project();
        project.canvas.width = 1280;
        project.canvas.height = 720;
        project.titles.push(EditorTitle {
            start_sec: 0.5,
            end_sec: 3.0,
            text: "Hola\nMundo".into(),
            x: 0.5,
            y: 0.82,
            font_size: 64.0,
            color: "#ff8800".into(),
            background: Some("#000000".into()),
            background_opacity: 0.5,
            font_family: "DejaVu Sans".into(),
            font_path: None,
            bold: true,
            italic: false,
            underline: false,
            fade_in_sec: 0.2,
            fade_out_sec: 0.3,
            anchor_path: Vec::new(),
        });

        let output = PathBuf::from("/tmp/vc titles test.mp4");
        let args = build_editor_args(&project, EditorExportQuality::High, &output).unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        let titles_path = editor_titles_path(&output);
        assert!(graph.contains(&format!("ass=filename='{}'", titles_path.to_string_lossy())));

        let script = std::fs::read_to_string(&titles_path).unwrap();
        assert!(script.contains("PlayResX: 1280"));
        assert!(script.contains("\\pos(640,590)"));
        assert!(script.contains("\\fnDejaVu Sans\\fs64"));
        assert!(script.contains("\\c&H000088ff&"));
        assert!(script.contains("\\3a&H80&"));
        assert!(script.contains("\\fad(200,300)"));
        assert!(script.contains("Hola\\NMundo"));
        assert!(script.contains("0:00:00.50,0:00:03.00"));

        let _ = std::fs::remove_file(&titles_path);
    }

    #[test]
    fn social_target_resizes_and_caps_bitrate() {
        let args = build_editor_args_with_target(
            &project(),
            EditorExportQuality::High,
            Some(EditorExportTarget {
                width: 1080,
                height: 1920,
                fill: EditorExportFill::Fill,
                maxrate_kbps: Some(20_000),
                bufsize_kbps: Some(40_000),
                audio_bitrate_kbps: 192,
                fps_max: 60.0,
            }),
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(
            graph.contains("scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920")
        );
        assert!(args.windows(2).any(|pair| pair == ["-maxrate", "20000k"]));
        assert!(args.windows(2).any(|pair| pair == ["-bufsize", "40000k"]));
        assert!(args.windows(2).any(|pair| pair == ["-b:a", "192k"]));
    }

    #[test]
    fn social_target_can_fit_with_black_bars() {
        let mut project = project();
        project.canvas.fps = 60.0;
        let args = build_editor_args_with_target(
            &project,
            EditorExportQuality::High,
            Some(EditorExportTarget {
                width: 1080,
                height: 1920,
                fill: EditorExportFill::Fit,
                maxrate_kbps: None,
                bufsize_kbps: None,
                audio_bitrate_kbps: 128,
                fps_max: 30.0,
            }),
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(
            graph.contains("scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920")
        );
        assert!(args.windows(2).any(|pair| pair == ["-r", "30"]));
    }
    #[test]
    fn clip_fades_and_volume_keyframes_are_exported() {
        let mut project = project();
        project.clips[0].video_fade_in_sec = 0.5;
        project.clips[0].video_fade_out_sec = 0.75;
        project.clips[0].audio_fade_in_sec = 0.4;
        project.clips[0].audio_fade_out_sec = 0.6;
        project.clips[0].volume_keyframes = vec![
            EditorVolumeKeyframe {
                time_sec: 0.0,
                volume: 1.0,
            },
            EditorVolumeKeyframe {
                time_sec: 1.0,
                volume: 0.2,
            },
            EditorVolumeKeyframe {
                time_sec: 3.0,
                volume: 1.0,
            },
        ];

        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("fade=t=in:st=0:d=0.500:alpha=1"));
        assert!(graph.contains("fade=t=out:st=3.250:d=0.750:alpha=1"));
        assert!(graph.contains("afade=t=in:st=0:d=0.400"));
        assert!(graph.contains("afade=t=out:st=3.400:d=0.600"));
        assert!(graph.contains("volume='if(lt(t\\,1.000)"));
        assert!(graph.contains("eval=frame"));
    }

    #[test]
    fn new_transitions_use_their_own_filters() {
        fn graph_for(kind: EditorTransitionType) -> String {
            let mut project = project();
            project.clips[1].track_id = "V1".into();
            project.clips[1].start_sec = 3.5;
            project.clips[1].transition_in = Some(EditorTransition {
                kind,
                duration_sec: 0.5,
            });
            let args = build_editor_args(
                &project,
                EditorExportQuality::High,
                &PathBuf::from("/tmp/salida.mp4"),
            )
            .unwrap();
            args.iter()
                .position(|arg| arg == "-filter_complex")
                .map(|index| args[index + 1].clone())
                .unwrap()
        }

        assert!(
            graph_for(EditorTransitionType::Fadewhite)
                .contains("fade=t=in:st=0.250:d=0.250:alpha=1")
        );
        assert!(graph_for(EditorTransitionType::WipeLeft).contains("geq="));
        assert!(graph_for(EditorTransitionType::WipeLeft).contains("if(lt(X\\,1920*"));
        assert!(graph_for(EditorTransitionType::Circle).contains("pow(X-"));
        assert!(graph_for(EditorTransitionType::Zoom).contains("zoompan="));
        assert!(graph_for(EditorTransitionType::Zoom).contains("zoompan=z='1+0.12*(1-min(1\\,on/"));
    }

    #[test]
    fn old_project_json_gets_audio_defaults() {
        let raw = r#"{
            "name": "Viejo",
            "canvas": { "width": 1280, "height": 720, "fps": 30 },
            "videoTracks": [{ "id": "V1" }],
            "clips": [{
                "id": "c1", "assetId": "a1", "trackId": "V1",
                "startSec": 0, "trimStartSec": 0, "trimEndSec": 2,
                "transform": { "x": 0, "y": 0, "width": 1, "height": 1 }
            }],
            "audioTracks": [{ "id": "A1", "volume": 1, "muted": false }],
            "audioClips": [{
                "id": "ac1", "assetId": "a1", "trackId": "A1",
                "startSec": 0, "trimStartSec": 0, "trimEndSec": 2
            }],
            "assets": [{ "id": "a1", "path": "/tmp/a.mp4", "hasAudio": true }]
        }"#;
        let parsed: EditorProject = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.version, 1);
        assert_eq!(parsed.audio_tracks[0].role, EditorAudioTrackRole::Neutral);
        assert!(!parsed.audio_tracks[0].ducking.enabled);
        assert_eq!(parsed.audio_tracks[0].ducking.reduction_db, 12.0);
        assert_eq!(parsed.audio_clips[0].audio_fx, AudioFx::default());
        assert_eq!(parsed.clips[0].audio_fx, AudioFx::default());
    }

    #[test]
    fn audio_fx_is_applied_to_clip_and_external_audio() {
        let mut project = project();
        let fx = AudioFx {
            highpass_hz: 90.0,
            denoise_db: 12.0,
            compressor: true,
            eq_preset: "voice".into(),
            voice_leveling: crate::voice_leveler::VoiceLevelPreset::Balanced,
            ..AudioFx::default()
        };
        project.clips[0].audio_fx = fx.clone();
        project.clips[1].muted = true;
        project.audio_tracks = vec![EditorAudioTrack {
            id: "A1".into(),
            name: "Voz".into(),
            volume: 1.0,
            muted: false,
            role: EditorAudioTrackRole::Neutral,
            ducking: EditorDucking::default(),
        }];
        project.audio_clips = vec![EditorAudioClip {
            id: "ac1".into(),
            asset_id: "a1".into(),
            track_id: "A1".into(),
            start_sec: 0.0,
            trim_start_sec: 0.0,
            trim_end_sec: 2.0,
            volume: 1.0,
            fade_in_sec: 0.0,
            fade_out_sec: 0.0,
            volume_keyframes: vec![],
            audio_fx: fx,
            speed: 1.0,
        }];

        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert_eq!(graph.matches("highpass=f=90.0").count(), 2);
        assert_eq!(graph.matches("afftdn=nr=12.0").count(), 2);
        assert_eq!(graph.matches("compand=").count(), 2);
        assert_eq!(graph.matches("equalizer=f=3000").count(), 2);
        assert_eq!(graph.matches("dynaudnorm=").count(), 2);
        assert_eq!(graph.matches("acompressor=").count(), 2);
    }

    #[test]
    fn ducking_uses_voice_track_as_sidechain() {
        let mut project = project();
        project.clips[0].muted = true;
        project.clips[1].muted = true;
        let mut music_ducking = EditorDucking::default();
        music_ducking.enabled = true;
        music_ducking.reduction_db = 12.0;
        music_ducking.sensitivity = 0.5;
        project.audio_tracks = vec![
            EditorAudioTrack {
                id: "A1".into(),
                name: "Voz".into(),
                volume: 1.0,
                muted: false,
                role: EditorAudioTrackRole::Voz,
                ducking: EditorDucking::default(),
            },
            EditorAudioTrack {
                id: "A2".into(),
                name: "Música".into(),
                volume: 1.0,
                muted: false,
                role: EditorAudioTrackRole::Musica,
                ducking: music_ducking,
            },
        ];
        project.audio_clips = vec![
            EditorAudioClip {
                id: "voice".into(),
                asset_id: "a1".into(),
                track_id: "A1".into(),
                start_sec: 0.0,
                trim_start_sec: 0.0,
                trim_end_sec: 2.0,
                volume: 1.0,
                fade_in_sec: 0.0,
                fade_out_sec: 0.0,
                volume_keyframes: vec![],
                audio_fx: AudioFx::default(),
                speed: 1.0,
            },
            EditorAudioClip {
                id: "music".into(),
                asset_id: "a1".into(),
                track_id: "A2".into(),
                start_sec: 0.0,
                trim_start_sec: 0.0,
                trim_end_sec: 4.0,
                volume: 1.0,
                fade_in_sec: 0.0,
                fade_out_sec: 0.0,
                volume_keyframes: vec![],
                audio_fx: AudioFx::default(),
                speed: 1.0,
            },
        ];

        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("[a0]asplit=2[a0main][a0sc]"));
        assert!(graph.contains("[a1][a0sc]sidechaincompress=threshold="));
        assert!(graph.contains("[duck0]"));
        assert!(graph.contains("amix=inputs=2:duration=longest:normalize=0,apad"));
        assert!(!graph.contains("amix=inputs=3"));
    }

    #[test]
    fn ducking_does_nothing_without_voice_track() {
        let mut project = project();
        project.clips[0].muted = true;
        project.clips[1].muted = true;
        let mut ducking = EditorDucking::default();
        ducking.enabled = true;
        project.audio_tracks = vec![EditorAudioTrack {
            id: "A1".into(),
            name: "Voz".into(),
            volume: 1.0,
            muted: false,
            role: EditorAudioTrackRole::Musica,
            ducking,
        }];
        project.audio_clips = vec![EditorAudioClip {
            id: "music".into(),
            asset_id: "a1".into(),
            track_id: "A1".into(),
            start_sec: 0.0,
            trim_start_sec: 0.0,
            trim_end_sec: 2.0,
            volume: 1.0,
            fade_in_sec: 0.0,
            fade_out_sec: 0.0,
            volume_keyframes: vec![],
            audio_fx: AudioFx::default(),
            speed: 1.0,
        }];
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(!graph.contains("sidechaincompress"));
    }

    #[test]
    fn loudness_normalization_adds_loudnorm_and_limiter() {
        let args = build_editor_args_with_audio_options(
            &project(),
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions {
                normalize_loudness: true,
                target_lufs: -12.0,
                true_peak_dbtp: -2.0,
                linear_gain_db: None,
            },
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("loudnorm=I=-12.0:TP=-2.0:LRA=11:linear=true"));
        assert!(graph.contains("alimiter=limit=0.794328:level=false"));
    }

    #[test]
    fn linear_gain_replaces_loudnorm_with_volume_and_limiter() {
        let args = build_editor_args_with_audio_options(
            &project(),
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions {
                normalize_loudness: true,
                target_lufs: -14.0,
                true_peak_dbtp: -1.0,
                linear_gain_db: Some(3.25),
            },
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("volume=3.250dB,alimiter=limit=0.891251:level=false"));
        assert!(!graph.contains("loudnorm="));
    }

    #[test]
    fn clip_speed_changes_duration_and_export_filters() {
        let mut project = project();
        project.clips[0].speed = 2.0;
        project.clips[1].speed = 2.0;
        assert!((clip_timeline_duration(&project.clips[0]) - 2.0).abs() < 0.001);
        assert!((clip_timeline_duration(&project.clips[1]) - 1.5).abs() < 0.001);
        assert!((editor_duration(&project) - 3.5).abs() < 0.001);

        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("setpts=(PTS-STARTPTS)/2.0000"));
        assert!(graph.contains("atempo=2.0000"));
        assert!(args.windows(2).any(|pair| pair == ["-t", "4.000"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "3.500"]));
    }

    #[test]
    fn external_audio_speed_uses_atempo_and_shortens_timeline() {
        let mut project = project();
        project.clips[0].muted = true;
        project.clips[1].muted = true;
        project.audio_tracks = vec![EditorAudioTrack {
            id: "A1".into(),
            name: "Voz".into(),
            volume: 1.0,
            muted: false,
            role: EditorAudioTrackRole::Neutral,
            ducking: EditorDucking::default(),
        }];
        project.audio_clips = vec![EditorAudioClip {
            id: "ac1".into(),
            asset_id: "a1".into(),
            track_id: "A1".into(),
            start_sec: 0.0,
            trim_start_sec: 0.0,
            trim_end_sec: 2.0,
            volume: 1.0,
            fade_in_sec: 0.5,
            fade_out_sec: 0.5,
            volume_keyframes: vec![],
            audio_fx: AudioFx::default(),
            speed: 2.0,
        }];
        assert!((audio_clip_timeline_duration(&project.audio_clips[0]) - 1.0).abs() < 0.001);
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("atrim=end=2.000"));
        assert!(graph.contains("atempo=2.0000"));
        assert!(graph.contains("afade=t=out:st=0.500:d=0.500"));
    }

    #[test]
    fn speed_ramp_builds_video_and_audio_segments() {
        let mut project = project();
        project.clips[0].speed_keyframes = vec![
            EditorSpeedKeyframe {
                progress: 0.0,
                speed: 1.0,
            },
            EditorSpeedKeyframe {
                progress: 0.5,
                speed: 2.0,
            },
            EditorSpeedKeyframe {
                progress: 1.0,
                speed: 1.0,
            },
        ];
        let duration = clip_timeline_duration(&project.clips[0]);
        assert!(duration > 2.0 && duration < 4.0, "duration={duration}");

        let args = build_editor_args_with_audio_options(
            &project,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("setpts='(if(lt(T\\,"), "graph={graph}");
        assert!(!graph.contains("concat=n=24:v=1"));
        assert!(graph.contains("asplit=24[asa0_0]"));
        assert!(graph.contains("concat=n=24:v=0:a=1[aremappeda0]"));
    }

    #[test]
    fn anchored_title_writes_one_event_per_frame() {
        let mut project = project();
        let path: Vec<AnchorFrame> = (0..10)
            .map(|frame| [1.0 + frame as f64 / 10.0, 0.5, 0.25, 2.0, 30.0])
            .collect();
        project.titles = vec![
            serde_json::from_value(serde_json::json!({
                "startSec": 1.0, "endSec": 1.95, "text": "Hola", "x": 0.0, "y": 0.0,
                "fontSize": 50.0, "color": "#ffffff", "background": "#000000",
                "fadeInSec": 0.2, "fadeOutSec": 0.0,
            }))
            .unwrap(),
        ];
        project.titles[0].anchor_path = path;
        let script = editor_titles_script(&project);
        let events: Vec<&str> = script.lines().filter(|line| line.starts_with("Dialogue")).collect();
        assert_eq!(events.len(), 10, "{script}");
        assert!(events[0].starts_with("Dialogue: 0,0:00:01.00,0:00:01.05,"));
        assert!(events[9].contains(",0:00:01.85,0:00:01.95,"));
        // Posición, tamaño doble, giro y un fundido medido desde el título.
        assert!(events[3].contains("\\pos(960.00,270.00)\\fs100.00"), "{}", events[3]);
        assert!(events[3].contains("\\frz-30.000"));
        assert!(events[3].contains("\\fade(255,0,255,-250,-50,700,700)"), "{}", events[3]);
    }

    #[test]
    fn invalid_speed_is_rejected() {
        let mut project = project();
        project.clips[0].speed = 0.0;
        let error = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap_err();
        assert!(error.to_string().contains("velocidad inválida"));
    }

    #[test]
    fn animated_transform_generates_dynamic_expressions() {
        let mut project = project();
        project.clips[1].transform_keyframes = vec![
            EditorTransformKeyframe {
                time_sec: 0.0,
                x: 0.5,
                y: 0.5,
                width: 0.4,
                height: 0.4,
                opacity: 1.0,
            },
            EditorTransformKeyframe {
                time_sec: 2.0,
                x: 0.2,
                y: 0.3,
                width: 0.5,
                height: 0.5,
                opacity: 0.5,
            },
        ];
        project.canvas.width = 640;
        project.canvas.height = 360;
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("scale=w=640*("), "graph={graph}");
        assert!(graph.contains(":eval=frame"), "graph={graph}");
        assert!(graph.contains("geq=r='r(X,Y)'"), "graph={graph}");
        assert!(graph.contains("overlay=("), "graph={graph}");
    }

    #[test]
    fn el_auto_reframe_recorta_a_tamano_real() {
        let mut project = project();
        project.canvas.width = 1080;
        project.canvas.height = 1920;
        project.assets[0].width = 3840;
        project.assets[0].height = 2160;
        project.clips[0].fit = EditorFit::Fit;
        let scale = (16.0 / 9.0) * (16.0 / 9.0);
        let point = |time_sec: f64, x: f64, y: f64| EditorTransformKeyframe {
            time_sec,
            x,
            y,
            width: scale,
            height: scale,
            opacity: 1.0,
        };
        let centered = 0.5 - scale / 2.0;
        let graph = |project: &EditorProject| {
            let args =
                build_editor_args(project, EditorExportQuality::High, &PathBuf::from("/tmp/s.mp4"))
                    .unwrap();
            let index = args.iter().position(|arg| arg == "-filter_complex").unwrap();
            args[index + 1].clone()
        };
        project.clips[0].transform_keyframes =
            (0..200).map(|i| point(i as f64 * 0.02, -0.01 * i as f64, centered)).collect();
        let wide = graph(&project);
        assert!(wide.contains("scale=1080:1920:force_original_aspect_ratio=increase,format=rgba,crop=1080:1920:x='clip("), "{wide}");
        assert!(!wide.contains("geq="));
        // Pocos `if` anidados aunque haya 200 puntos.
        let depth = wide.split("+(").next().unwrap().matches("if(lt(t").count();
        assert!(depth <= 10, "{depth}");
        // Si deja ver el fondo, sigue por el camino general.
        project.clips[0].transform_keyframes = vec![point(0.0, 0.2, centered), point(2.0, 0.0, centered)];
        assert!(graph(&project).contains("geq="));
    }

    #[test]
    fn base_transform_keyframes_use_relative_time_and_track_opacity() {
        let mut project = project();
        project.canvas.width = 640;
        project.canvas.height = 360;
        project.video_tracks[0].opacity = 0.8;
        project.clips[0].transform_keyframes = vec![
            EditorTransformKeyframe {
                time_sec: 0.0,
                x: 0.0,
                y: 0.0,
                width: 1.0,
                height: 1.0,
                opacity: 1.0,
            },
            EditorTransformKeyframe {
                time_sec: 4.0,
                x: -0.1,
                y: -0.1,
                width: 1.2,
                height: 1.2,
                opacity: 0.6,
            },
        ];
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("scale=w='iw*("), "graph={graph}");
        assert!(graph.contains("alpha(X,Y)*("), "graph={graph}");
        assert!(graph.contains("0.80000"), "graph={graph}");
    }

    #[test]
    fn crop_flip_and_rotation_add_geometry_filters() {
        let mut project = project();
        project.clips[0].crop = EditorCrop {
            left: 0.1,
            top: 0.05,
            right: 0.15,
            bottom: 0.05,
        };
        project.clips[0].flip_h = true;
        project.clips[0].rotation = 90;
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("crop=iw*0.7500:ih*0.9000:iw*0.1000:ih*0.0500"));
        assert!(graph.contains(",hflip"));
        assert!(graph.contains(",transpose=1"));
    }

    #[test]
    fn color_adjustments_generate_filters() {
        let mut project = project();
        project.clips[0].color = EditorColor {
            brightness: 10.0,
            contrast: 20.0,
            saturation: 120.0,
            temperature: 30.0,
            tint: -10.0,
            sharpness: 50.0,
        };
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("eq=contrast=1.2000:brightness=0.1000:saturation=1.2000"));
        assert!(graph.contains("colorbalance=rm=0.1050:bm=-0.1050:gm=0.0300"));
        assert!(graph.contains("unsharp=5:5:0.750:5:5:0"));
    }

    #[test]
    fn lut_full_and_blend_intensity() {
        let mut project = project();
        project.clips[0].lut_path = Some("/tmp/mi-lut.cube".into());
        project.clips[0].lut_intensity = 100.0;
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("lut3d=file='/tmp/mi-lut.cube':interp=tetrahedral"));
        assert!(!graph.contains("blend=all_expr="));

        project.clips[0].lut_intensity = 50.0;
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("split=2[colorbase0][colorlutin0]"));
        assert!(graph.contains("blend=all_expr='A*(1-0.5000)+B*0.5000'"));
    }

    #[test]
    fn tonemap_options_change_hdr_filter() {
        let mut project = project();
        project.assets[0].is_hdr = true;
        let args = build_editor_args_with_render_options(
            &project,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap {
                algorithm: EditorTonemapAlgorithm::Mobius,
                desat: 0.5,
                peak: 1000.0,
            },
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("tonemap=tonemap=mobius:desat=0.50:peak=1000.0"));

        let default_args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let default_graph = default_args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| default_args[index + 1].clone())
            .unwrap();
        assert!(default_graph.contains("tonemap=tonemap=hable:desat=0"));
    }

    #[test]
    fn animated_image_uses_stream_loop_input() {
        let mut project = project();
        project.assets[1].kind = EditorAssetKind::Image;
        project.assets[1].has_audio = false;
        project.assets[1].animated = true;
        project.assets[1].path = "/tmp/anim.gif".into();
        project.canvas.width = 640;
        project.canvas.height = 360;
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let anim_position = args.iter().position(|arg| arg == "/tmp/anim.gif").unwrap();
        assert!(
            args[..anim_position]
                .windows(2)
                .any(|pair| pair == ["-stream_loop", "-1"])
        );
        assert_eq!(args.iter().filter(|arg| *arg == "-loop").count(), 0);
    }

    #[test]
    fn chroma_key_and_despill_filters_are_exported() {
        let mut project = project();
        project.clips[0].chroma_key = EditorChromaKey {
            enabled: true,
            auto: false,
            color: "#00ff00".into(),
            similarity: 0.3,
            blend: 0.1,
            spill: 0.2,
        };
        let args = build_editor_args(
            &project,
            EditorExportQuality::High,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("chromakey=color=0x00ff00:similarity=0.300:blend=0.100"));
        assert!(graph.contains("despill=type=green:mix=0.20"));
    }

    #[test]
    fn extra_export_formats_generated_arguments() {
        let webm = build_editor_args_with_encoder_and_format(
            &project(),
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libvpx-vp9",
            EditorOutputFormat {
                container: EditorExportContainer::Webm,
                video_codec: EditorExportVideoCodec::Vp9,
                audio_codec: EditorExportAudioCodec::Opus,
                audio_bitrate_kbps: Some(128),
                ten_bit: false,
            },
            &PathBuf::from("/tmp/salida.webm"),
        )
        .unwrap();
        assert!(webm.iter().any(|arg| arg == "libvpx-vp9"));
        assert!(webm.windows(2).any(|pair| pair == ["-c:a", "libopus"]));
        assert!(webm.windows(2).any(|pair| pair == ["-b:a", "128k"]));
        assert!(!webm.iter().any(|arg| arg == "-movflags"));

        let mkv = build_editor_args_with_encoder_and_format(
            &project(),
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libx264",
            EditorOutputFormat {
                container: EditorExportContainer::Mkv,
                video_codec: EditorExportVideoCodec::H264,
                audio_codec: EditorExportAudioCodec::Flac,
                audio_bitrate_kbps: None,
                ten_bit: false,
            },
            &PathBuf::from("/tmp/salida.mkv"),
        )
        .unwrap();
        assert!(mkv.windows(2).any(|pair| pair == ["-c:a", "flac"]));

        let hevc = build_editor_args_with_encoder_and_format(
            &project(),
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libx265",
            EditorOutputFormat {
                container: EditorExportContainer::Mp4,
                video_codec: EditorExportVideoCodec::Hevc,
                audio_codec: EditorExportAudioCodec::Aac,
                audio_bitrate_kbps: Some(192),
                ten_bit: false,
            },
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        assert!(hevc.windows(2).any(|pair| pair == ["-c:v", "libx265"]));
        assert!(hevc.windows(2).any(|pair| pair == ["-tag:v", "hvc1"]));
        assert!(
            hevc.windows(2)
                .any(|pair| pair == ["-movflags", "+faststart"])
        );
    }

    #[test]
    fn motor_de_calidad_en_el_editor() {
        let format = EditorOutputFormat {
            container: EditorExportContainer::Mp4,
            video_codec: EditorExportVideoCodec::Av1,
            audio_codec: EditorExportAudioCodec::Aac,
            audio_bitrate_kbps: None,
            ten_bit: true,
        };
        let engine = EditorEngine {
            speed: crate::quality::SpeedMode::Fast,
            enhance: Some("cas=strength=0.3".to_string()),
            crf: Some(37),
            sample_windows: None,
            intermediate: false,
        };
        let build = |engine: &EditorEngine| {
            build_editor_args_with_engine(
                &project(),
                EditorExportQuality::High,
                None,
                EditorAudioExportOptions::default(),
                EditorTonemap::default(),
                None,
                "libsvtav1",
                format,
                &HashMap::new(),
                &TrackingLayers::default(),
                engine,
                Path::new("/tmp/salida.mp4"),
            )
            .unwrap()
        };
        let args = build(&engine);
        let graph = args[args.iter().position(|a| a == "-filter_complex").unwrap() + 1].clone();
        assert!(graph.contains(",cas=strength=0.3"));
        assert!(args.windows(2).any(|pair| pair == ["-crf", "37"]));
        assert!(args.windows(2).any(|pair| pair == ["-preset", "8"]));

        // Muestras: referencia FFV1 sin audio, solo los tramos pedidos.
        let sample = build(&EditorEngine {
            sample_windows: Some(vec![(0.5, 1.0), (3.0, 1.0)]),
            ..engine.clone()
        });
        let graph = sample[sample.iter().position(|a| a == "-filter_complex").unwrap() + 1].clone();
        assert!(graph.contains("select='between(t,0.500,1.500)+between(t,3.000,4.000)'"));
        assert!(sample.windows(2).any(|pair| pair == ["-c:v", "ffv1"]));
        assert!(sample.windows(2).any(|pair| pair == ["-pix_fmt", "yuv420p10le"]));
        assert!(sample.contains(&"-an".to_string()));
        assert!(!sample.contains(&"-movflags".to_string()));

        let trial = build_editor_trial_args(
            Path::new("/tmp/ref.nut"),
            "libsvtav1",
            EditorExportQuality::High,
            &EditorEngine { crf: Some(40), ..engine },
            format,
            None,
            30.0,
            Path::new("/tmp/prueba.mp4"),
        )
        .unwrap();
        assert!(trial.windows(2).any(|pair| pair == ["-i", "/tmp/ref.nut"]));
        assert!(trial.windows(2).any(|pair| pair == ["-crf", "40"]));
        assert_eq!(trial.last().unwrap(), "/tmp/prueba.mp4");
    }

    #[test]
    fn av1_funciona_en_los_tres_contenedores_y_respeta_10_bits() {
        for (container, audio_codec) in [
            (EditorExportContainer::Mp4, EditorExportAudioCodec::Aac),
            (EditorExportContainer::Mkv, EditorExportAudioCodec::Flac),
            (EditorExportContainer::Webm, EditorExportAudioCodec::Opus),
        ] {
            let args = build_editor_args_with_encoder_format_and_stabilization(
                &project(),
                EditorExportQuality::High,
                None,
                EditorAudioExportOptions::default(),
                EditorTonemap::default(),
                None,
                "libsvtav1",
                EditorOutputFormat {
                    container,
                    video_codec: EditorExportVideoCodec::Av1,
                    audio_codec,
                    audio_bitrate_kbps: None,
                    ten_bit: true,
                },
                &HashMap::new(),
                Path::new("/tmp/salida.mkv"),
            )
            .unwrap();
            assert!(args.windows(2).any(|pair| pair == ["-c:v", "libsvtav1"]));
            assert!(args.windows(2).any(|pair| pair == ["-pix_fmt", "yuv420p10le"]));
        }
        // H.264 ignora los 10 bits y WebM no admite HEVC.
        let h264 = EditorOutputFormat {
            ten_bit: true,
            ..Default::default()
        };
        assert!(!h264.normalized().unwrap().ten_bit);
        let invalid = EditorOutputFormat {
            container: EditorExportContainer::Webm,
            video_codec: EditorExportVideoCodec::Hevc,
            audio_codec: EditorExportAudioCodec::Opus,
            ..Default::default()
        };
        assert!(invalid.normalized().is_err());
    }

    #[test]
    fn av1_estabilizado_a_camara_lenta_funciona_con_ffmpeg_real() {
        use std::process::Command;
        let Some(ffmpeg) = crate::util::ffmpeg_bin() else {
            return;
        };
        let supports = |flag: &str, name: &str| {
            Command::new(&ffmpeg)
                .args(["-hide_banner", flag])
                .output()
                .is_ok_and(|output| String::from_utf8_lossy(&output.stdout).contains(name))
        };
        if !supports("-encoders", "libsvtav1")
            || !supports("-encoders", "libopus")
            || !supports("-filters", "vidstabtransform")
        {
            return;
        }
        let dir = std::env::temp_dir().join(format!("vc-av1-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let input = dir.join("fuente.mp4");
        let run = |args: &[String]| {
            let output = Command::new(&ffmpeg).args(args).output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        };
        let mut source: Vec<String> =
            "-v error -y -f lavfi -i testsrc2=size=320x180:rate=60:duration=1 -f lavfi -i sine=duration=1 -c:v libx264 -pix_fmt yuv420p"
                .split(' ')
                .map(String::from)
                .collect();
        source.push(input.to_string_lossy().to_string());
        run(&source);

        let mut project = project();
        project.canvas.width = 320;
        project.canvas.height = 180;
        project.canvas.fps = 30.0;
        project.clips.truncate(1);
        project.audio_clips.clear();
        project.titles.clear();
        project.graphics.clear();
        project.assets[0].path = input.to_string_lossy().to_string();
        project.clips[0].trim_start_sec = 0.0;
        project.clips[0].trim_end_sec = 0.5;
        project.clips[0].speed = 0.25;
        project.clips[0].stabilization.preset = crate::stabilize::StabilizationPreset::Balanced;

        let geometry = clip_stabilization_geometry(&project, &project.clips[0], 320, 180, 60.0);
        let trf = dir.join("clip.trf");
        run(&crate::stabilize::build_vidstab_detect_args(
            &project.assets[0].path,
            &geometry,
            None,
            0.0,
            0.5,
            &trf,
        ));
        let filters = HashMap::from([(
            project.clips[0].id.clone(),
            ClipStabilization {
                source_filter: geometry.source_filter(),
                filter: crate::stabilize::build_vidstab_transform_filter(
                    &trf,
                    &project.clips[0].stabilization,
                    &geometry,
                ),
            },
        )]);
        for (container, audio_codec) in [
            (EditorExportContainer::Mp4, EditorExportAudioCodec::Aac),
            (EditorExportContainer::Mkv, EditorExportAudioCodec::Flac),
            (EditorExportContainer::Webm, EditorExportAudioCodec::Opus),
        ] {
            let format = EditorOutputFormat {
                container,
                video_codec: EditorExportVideoCodec::Av1,
                audio_codec,
                audio_bitrate_kbps: None,
                ten_bit: true,
            };
            let output = dir.join(format!("salida.{}", format.extension()));
            run(&build_editor_args_with_encoder_format_and_stabilization(
                &project,
                EditorExportQuality::Balanced,
                None,
                EditorAudioExportOptions::default(),
                EditorTonemap::default(),
                None,
                "libsvtav1",
                format,
                &filters,
                &output,
            )
            .unwrap());
            let info = crate::probe::probe_media(&output).unwrap();
            assert_eq!(info.video.codec, "av1");
            assert_eq!(info.video.pix_fmt, "yuv420p10le");
            // 0.5 s a 0.25x son 2 s.
            assert!((info.duration_sec - 2.0).abs() < 0.15, "{}", info.duration_sec);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hardware_vaapi_uses_upload_and_encoder() {
        if crate::hardware::vaapi_device().is_none() {
            return;
        }
        let args = build_editor_args_with_encoder(
            &project(),
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "h264_vaapi",
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        assert!(args.windows(2).any(|pair| pair[0] == "-vaapi_device"));
        assert!(args.iter().any(|arg| arg == "h264_vaapi"));
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("format=nv12,hwupload[vout]"));
    }

    #[test]
    fn graphics_progress_and_watermark_are_exported() {
        let mut project = project();
        project.canvas.width = 360;
        project.canvas.height = 240;
        project.graphics = vec![
            EditorGraphic {
                id: "g1".into(),
                kind: EditorGraphicKind::Shape,
                start_sec: 0.0,
                end_sec: 1.0,
                x: 0.1,
                y: 0.2,
                width: 0.3,
                height: 0.2,
                opacity: 0.8,
                rotation: 0.0,
                asset_path: None,
                shape: crate::graphics::EditorGraphicShape::Circle,
                color: "#ff8800".into(),
                color2: "#111315".into(),
                text_color: "#ffffff".into(),
                text: String::new(),
                subtitle: String::new(),
                font_size: 44.0,
                background_opacity: 0.75,
                bold: true,
                fade_in_sec: 0.1,
                fade_out_sec: 0.1,
                animations: Vec::new(),
                anchor_path: Vec::new(),
            },
            EditorGraphic {
                id: "g2".into(),
                kind: EditorGraphicKind::Progress,
                start_sec: 0.0,
                end_sec: 2.0,
                x: 0.1,
                y: 0.9,
                width: 0.8,
                height: 0.02,
                opacity: 1.0,
                rotation: 0.0,
                asset_path: None,
                shape: crate::graphics::EditorGraphicShape::Rect,
                color: "#8ee6c8".into(),
                color2: "#ffffff".into(),
                text_color: "#ffffff".into(),
                text: String::new(),
                subtitle: String::new(),
                font_size: 44.0,
                background_opacity: 0.35,
                bold: true,
                fade_in_sec: 0.0,
                fade_out_sec: 0.0,
                animations: Vec::new(),
                anchor_path: Vec::new(),
            },
        ];
        let watermark = crate::watermark::WatermarkSettings {
            enabled: true,
            path: Some("/tmp/logo.png".into()),
            position: crate::watermark::WatermarkPosition::BottomRight,
            size_percent: 15.0,
            margin_percent: 3.0,
            opacity: 80.0,
        };
        let overlay = watermark.overlay(360, 240).or_else(|| {
            Some(WatermarkOverlay {
                path: "/tmp/logo.png".into(),
                width: 54,
                margin: 11,
                opacity: 0.8,
                position: crate::watermark::WatermarkPosition::BottomRight,
            })
        });
        let args = build_editor_args_with_all_options(
            &project,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            overlay,
            &PathBuf::from("/tmp/salida.mp4"),
        )
        .unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("format=rgba,scale=108:48"));
        assert!(graph.contains("geq=r='r(X,Y)'"));
        assert!(graph.contains("[vpre][wm]overlay=W-w-11:H-h-11"));
        assert!(args.windows(2).any(|pair| pair == ["-loop", "1"]));
    }

    #[test]
    fn intermedio_de_ia_es_ffv1_con_audio_y_sin_faststart() {
        let p = project();
        let format = EditorOutputFormat {
            container: EditorExportContainer::Mkv,
            video_codec: EditorExportVideoCodec::H264,
            audio_codec: EditorExportAudioCodec::Flac,
            audio_bitrate_kbps: None,
            ten_bit: false,
        };
        let args = build_editor_args_with_engine(
            &p,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "ffv1",
            format,
            &HashMap::new(),
            &TrackingLayers::default(),
            &EditorEngine {
                intermediate: true,
                ..Default::default()
            },
            &PathBuf::from("/tmp/composicion.mkv"),
        )
        .unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-c:v", "ffv1"]));
        assert!(args.windows(2).any(|pair| pair == ["-c:a", "flac"]));
        assert!(args.windows(2).any(|pair| pair == ["-map", "[aout]"]));
        assert!(!args.iter().any(|arg| arg == "-an"));
        assert!(!args.iter().any(|arg| arg == "+faststart"));
    }

    #[test]
    fn proyecto_intermedio_conserva_audio_y_se_puede_recodificar() {
        let synthetic =
            editor_project_for_rendered_video("/tmp/ia.mkv", 1920, 1080, 60.0, 2.5, true);
        assert_eq!(synthetic.clips.len(), 1);
        assert_eq!(synthetic.assets.len(), 1);
        let args = build_editor_args_with_engine(
            &synthetic,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libx264",
            EditorOutputFormat::default(),
            &HashMap::new(),
            &TrackingLayers::default(),
            &EditorEngine::default(),
            &PathBuf::from("/tmp/final.mp4"),
        )
        .unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-c:v", "libx264"]));
        assert!(args.windows(2).any(|pair| pair == ["-c:a", "aac"]));
        assert!(args.windows(2).any(|pair| pair == ["-r", "60"]));
        assert!(args.contains(&"/tmp/ia.mkv".to_string()));
    }

    #[test]
    fn capitulos_y_subtitulos_generan_archivos_y_mapas() {
        let mut p = project();
        p.chapters = vec![
            EditorChapter {
                id: "ch1".into(),
                start_sec: 0.0,
                title: "Inicio = 1; #prueba".into(),
            },
            EditorChapter {
                id: "ch2".into(),
                start_sec: 2.0,
                title: "Final".into(),
            },
        ];
        p.subtitles = vec![EditorSubtitleTrack {
            id: "s1".into(),
            name: "Español".into(),
            language: "spa".into(),
            is_default: true,
            forced: false,
            cues: vec![
                EditorSubtitleCue {
                    start_sec: 0.5,
                    end_sec: 1.5,
                    text: "Hola".into(),
                },
                EditorSubtitleCue {
                    start_sec: 2.0,
                    end_sec: 3.0,
                    text: "Mundo\nen dos líneas".into(),
                },
            ],
        }];
        let output = PathBuf::from("/tmp/vc-prueba-mux.mp4");
        let args = build_editor_args_with_engine(
            &p,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libx264",
            EditorOutputFormat::default(),
            &HashMap::new(),
            &TrackingLayers::default(),
            &EditorEngine::default(),
            &output,
        )
        .unwrap();
        let joined = args.join(" ");
        assert!(args.windows(2).any(|pair| pair == ["-f", "ffmetadata"]));
        assert!(args.windows(2).any(|pair| pair == ["-c:s", "mov_text"]));
        assert!(joined.contains("-map_metadata"));
        assert!(joined.contains("-map_chapters"));
        assert!(joined.contains("language=spa"));
        assert!(joined.contains("title=Español"));
        assert!(joined.contains("-metadata:s:s:0"));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-disposition:s:0", "default"]));
        let mux_dir = editor_mux_dir(&output);
        let chapters = std::fs::read_to_string(mux_dir.join("chapters.txt")).unwrap();
        assert!(chapters.contains("title=Inicio \\= 1\\; \\#prueba"));
        assert!(chapters.contains("END=2000"));
        let srt = std::fs::read_to_string(mux_dir.join("sub-0.srt")).unwrap();
        assert!(srt.contains("00:00:00,500 --> 00:00:01,500"));
        assert!(srt.contains("Mundo\nen dos líneas"));
        cleanup_editor_mux_files(&output);
        assert!(!mux_dir.exists());
        let _ = std::fs::remove_file(editor_titles_path(&output));
    }

    #[test]
    fn audio_extra_se_mapea_con_titulo_e_idioma() {
        let p = project();
        let output = PathBuf::from("/tmp/vc-prueba-extra.mp4");
        let extra = EditorAdditionalAudioTrack {
            path: "/tmp/voz.wav".into(),
            title: "Voz limpia".into(),
            language: "spa".into(),
            is_default: false,
        };
        let args = build_editor_args_with_engine_and_audio_tracks(
            &p,
            EditorExportQuality::High,
            None,
            EditorAudioExportOptions::default(),
            EditorTonemap::default(),
            None,
            "libx264",
            EditorOutputFormat::default(),
            &HashMap::new(),
            &TrackingLayers::default(),
            &EditorEngine::default(),
            &[extra],
            &output,
        )
        .unwrap();
        let joined = args.join(" ");
        assert!(args.windows(2).any(|pair| pair == ["-i", "/tmp/voz.wav"]));
        assert!(
            args.windows(2)
                .any(|pair| pair[0] == "-map" && pair[1].ends_with(":a:0")),
            "{args:?}"
        );
        assert!(joined.contains("title=Voz limpia"));
        assert!(joined.contains("language=spa"));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-disposition:a:0", "default"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["-disposition:a:1", "0"]));
        assert!(!args.iter().any(|arg| arg == "-an"));
        cleanup_editor_mux_files(&output);
        let _ = std::fs::remove_file(editor_titles_path(&output));
    }

    #[test]
    fn valida_tiempos_de_subtitulos() {
        let mut p = project();
        p.subtitles = vec![EditorSubtitleTrack {
            id: "s".into(),
            name: "Mal".into(),
            language: "spa".into(),
            is_default: false,
            forced: false,
            cues: vec![EditorSubtitleCue {
                start_sec: 2.0,
                end_sec: 1.0,
                text: "x".into(),
            }],
        }];
        assert!(validate_editor_project(&p).is_err());
    }
}

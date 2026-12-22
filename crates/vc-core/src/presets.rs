use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PresetKind {
    Social,
    Archive,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub id: String,
    pub platform: String,
    pub label: String,
    pub description: String,
    pub kind: PresetKind,
    pub container: String,
    pub video: VideoPreset,
    pub audio: AudioPreset,
    pub limits: Limits,
    pub faststart: bool,
    pub default_fill: bool,
    pub allow_hdr: bool,
    pub allow_upscale: bool,
    #[serde(default)]
    pub hdr: Option<HdrPreset>,
    /// Preset superior al que se pasa si la fuente es suficientemente grande.
    #[serde(default)]
    pub upgrade_to: Option<PresetUpgrade>,
    /// Preset mejor que se sugiere (sin cambiarlo) cuando la fuente llega al
    /// tamaño indicado; el usuario decide.
    #[serde(default)]
    pub suggest: Option<PresetSuggestion>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetUpgrade {
    pub preset_id: String,
    /// Lado corto mínimo de la fuente (p. ej. 1440).
    pub min_short_side: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HdrPreset {
    pub codec: String,
    pub profile: String,
    pub level: String,
    pub pix_fmt: String,
    pub crf: u8,
    pub maxrate_mbps: f64,
    pub bufsize_mbps: f64,
    pub prefer_software: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoPreset {
    pub codec: String,
    pub profile: String,
    pub level: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps_max: f64,
    pub crf: u8,
    pub maxrate_mbps: Option<f64>,
    pub bufsize_mbps: Option<f64>,
    pub gop_seconds: f64,
    pub pix_fmt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioPreset {
    pub codec: String,
    pub bitrate_kbps: u32,
    pub sample_rate: u32,
    pub channels: u32,
    #[serde(default)]
    pub target_lufs: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub max_file_size_mb: Option<u64>,
    pub max_duration_sec: Option<u64>,
    #[serde(default)]
    pub trim_to_limit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetSuggestion {
    pub preset_id: String,
    pub min_short_side: u32,
    /// Por qué conviene, en una frase para el usuario.
    pub reason: String,
}

const BUILTIN_PRESETS: &[&str] = &[
    include_str!("../../../presets/youtube-1080p.json"),
    include_str!("../../../presets/youtube-1440p.json"),
    include_str!("../../../presets/youtube-4k.json"),
    include_str!("../../../presets/instagram-reels.json"),
    include_str!("../../../presets/tiktok.json"),
    include_str!("../../../presets/facebook-reels.json"),
    include_str!("../../../presets/whatsapp-status.json"),
    include_str!("../../../presets/archive-av1.json"),
    include_str!("../../../presets/archive-hevc.json"),
];

pub fn load_builtin_presets() -> Result<Vec<Preset>> {
    BUILTIN_PRESETS
        .iter()
        .map(|raw| serde_json::from_str(raw).map_err(Error::from))
        .collect()
}

pub fn preset_by_id(id: &str) -> Result<Preset> {
    load_builtin_presets()?
        .into_iter()
        .find(|preset| preset.id == id)
        .ok_or_else(|| Error::UnknownPreset(id.to_string()))
}

pub fn social_presets() -> Result<Vec<Preset>> {
    Ok(load_builtin_presets()?
        .into_iter()
        .filter(|preset| preset.kind == PresetKind::Social)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn social_presets_define_target_loudness() {
        let social = social_presets().unwrap();
        assert!(!social.is_empty());
        assert!(
            social
                .iter()
                .all(|preset| preset.audio.target_lufs == Some(-14.0))
        );
        let archive = preset_by_id("archive-hevc").unwrap();
        assert_eq!(archive.audio.target_lufs, None);
    }
}

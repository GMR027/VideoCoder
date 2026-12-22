//! Motor de calidad: fuente correcta, búsqueda de calidad por VMAF y
//! preprocesado de imagen.

pub mod ai;
pub mod prefilter;
pub mod search;
pub mod source;

use serde::{Deserialize, Serialize};

/// Cuánto tiempo se invierte a cambio de calidad por bit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SpeedMode {
    /// Encoder por hardware si existe. Rápido, pero necesita más bitrate.
    Fast,
    /// Encoder por software con presets lentos (por defecto).
    #[default]
    Quality,
    /// Presets más lentos y objetivo de calidad más alto.
    Monster,
}

impl SpeedMode {
    pub fn prefers_software(self) -> bool {
        !matches!(self, Self::Fast)
    }

    pub fn x264_preset(self) -> &'static str {
        match self {
            Self::Fast => "medium",
            Self::Quality => "slower",
            Self::Monster => "veryslow",
        }
    }

    pub fn x265_preset(self) -> &'static str {
        match self {
            Self::Fast => "medium",
            Self::Quality => "slow",
            Self::Monster => "slower",
        }
    }

    pub fn svtav1_preset(self) -> &'static str {
        match self {
            Self::Fast => "8",
            Self::Quality => "6",
            Self::Monster => "4",
        }
    }
}

pub use prefilter::{EnhanceChain, EnhanceLevel, EnhanceOptions, SourceProfile, analyze_source,
    enhancement_chain};
pub use search::{
    CrfScale, QualitySearchResult, QualityTarget, SearchSpec, SearchTool, sample_seconds, sample_windows, search_crf, apply_quality_search, run_quality_search, run_quality_search_cached,
    search_supported,
};
pub use source::{
    SourceResolution, is_master_of, looks_like_proxy, master_candidates, resolution_note,
    resolve_master,
};

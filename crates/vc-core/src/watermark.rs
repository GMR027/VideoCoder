use crate::util::even;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum WatermarkPosition {
    TopLeft,
    #[default]
    TopRight,
    BottomLeft,
    BottomRight,
    Center,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatermarkSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub position: WatermarkPosition,
    #[serde(default = "default_size_percent")]
    pub size_percent: f64,
    #[serde(default = "default_margin_percent")]
    pub margin_percent: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
}

impl Default for WatermarkSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            path: None,
            position: WatermarkPosition::default(),
            size_percent: default_size_percent(),
            margin_percent: default_margin_percent(),
            opacity: default_opacity(),
        }
    }
}

impl WatermarkSettings {
    pub fn normalized(&self) -> Self {
        let path = self
            .path
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(str::to_string);
        Self {
            enabled: self.enabled,
            path,
            position: self.position,
            size_percent: if self.size_percent.is_finite() {
                self.size_percent.clamp(3.0, 50.0)
            } else {
                default_size_percent()
            },
            margin_percent: if self.margin_percent.is_finite() {
                self.margin_percent.clamp(0.0, 20.0)
            } else {
                default_margin_percent()
            },
            opacity: if self.opacity.is_finite() {
                self.opacity.clamp(0.0, 100.0)
            } else {
                default_opacity()
            },
        }
    }

    pub fn is_active(&self) -> bool {
        let normalized = self.normalized();
        normalized.enabled
            && normalized.opacity > 0.01
            && normalized
                .path
                .as_deref()
                .map(|path| Path::new(path).is_file())
                .unwrap_or(false)
    }

    pub fn overlay(&self, target_width: u32, target_height: u32) -> Option<WatermarkOverlay> {
        if !self.is_active() {
            return None;
        }
        let normalized = self.normalized();
        let path = normalized.path?;
        let width = even(
            ((normalized.size_percent / 100.0) * target_width as f64)
                .round()
                .max(8.0) as u32,
        )
        .min(even(target_width.max(2)));
        let margin = ((normalized.margin_percent / 100.0) * target_width as f64).round() as i32;
        // Se conserva una altura de referencia solo para documentar el destino.
        let _ = target_height;
        Some(WatermarkOverlay {
            path,
            width,
            margin,
            opacity: (normalized.opacity / 100.0).clamp(0.0, 1.0),
            position: normalized.position,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatermarkOverlay {
    pub path: String,
    pub width: u32,
    pub margin: i32,
    pub opacity: f64,
    pub position: WatermarkPosition,
}

impl WatermarkOverlay {
    pub fn filter_chain(&self, input_index: usize, output_label: &str) -> String {
        format!(
            "[{input_index}:v]format=rgba,scale={}:-2,colorchannelmixer=aa={:.3}[{output_label}]",
            self.width, self.opacity
        )
    }

    pub fn overlay_x(&self) -> String {
        match self.position {
            WatermarkPosition::TopLeft | WatermarkPosition::BottomLeft => self.margin.to_string(),
            WatermarkPosition::Center => "(W-w)/2".to_string(),
            WatermarkPosition::TopRight | WatermarkPosition::BottomRight => {
                format!("W-w-{}", self.margin)
            }
        }
    }

    pub fn overlay_y(&self) -> String {
        match self.position {
            WatermarkPosition::TopLeft | WatermarkPosition::TopRight => self.margin.to_string(),
            WatermarkPosition::Center => "(H-h)/2".to_string(),
            WatermarkPosition::BottomLeft | WatermarkPosition::BottomRight => {
                format!("H-h-{}", self.margin)
            }
        }
    }
}

fn default_size_percent() -> f64 {
    14.0
}

fn default_margin_percent() -> f64 {
    3.0
}

fn default_opacity() -> f64 {
    80.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desactivada_no_genera_overlay() {
        let settings = WatermarkSettings::default();
        assert!(settings.overlay(1920, 1080).is_none());
    }

    #[test]
    fn overlay_calcula_ancho_margen_y_posicion() {
        let path = std::env::temp_dir().join("vc-watermark-test.png");
        let _ = std::fs::write(&path, b"x");
        let settings = WatermarkSettings {
            enabled: true,
            path: Some(path.to_string_lossy().to_string()),
            position: WatermarkPosition::BottomRight,
            size_percent: 12.5,
            margin_percent: 2.0,
            opacity: 75.0,
        };
        let overlay = settings.overlay(1920, 1080).unwrap();
        assert_eq!(overlay.width, 240);
        assert_eq!(overlay.margin, 38);
        assert_eq!(overlay.overlay_x(), "W-w-38");
        assert_eq!(overlay.overlay_y(), "H-h-38");
        assert!((overlay.opacity - 0.75).abs() < 0.001);
        let _ = std::fs::remove_file(path);
    }
}

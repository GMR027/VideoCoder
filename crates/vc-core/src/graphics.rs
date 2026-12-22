use crate::error::{Error, Result};
use crate::graphic_animation::EditorGraphicAnimation;
use crate::tracking::AnchorFrame;
use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorGraphicKind {
    #[default]
    Sticker,
    Shape,
    LowerThird,
    Progress,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorGraphicShape {
    #[default]
    Rect,
    Circle,
    Line,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorGraphic {
    pub id: String,
    #[serde(default)]
    pub kind: EditorGraphicKind,
    pub start_sec: f64,
    pub end_sec: f64,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default = "default_graphic_width")]
    pub width: f64,
    #[serde(default = "default_graphic_height")]
    pub height: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default)]
    pub asset_path: Option<String>,
    #[serde(default)]
    pub shape: EditorGraphicShape,
    #[serde(default = "default_color")]
    pub color: String,
    #[serde(default = "default_color2")]
    pub color2: String,
    #[serde(default = "default_text_color")]
    pub text_color: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default = "default_font_size")]
    pub font_size: f64,
    #[serde(default = "default_background_opacity")]
    pub background_opacity: f64,
    #[serde(default = "default_true")]
    pub bold: bool,
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    /// Animaciones relativas a la posición base (presets y keyframes).
    #[serde(default)]
    pub animations: Vec<EditorGraphicAnimation>,
    /// Recorrido calculado por el editor si va anclado a una zona.
    #[serde(default)]
    pub anchor_path: Vec<AnchorFrame>,
}

impl EditorGraphic {
    pub fn clamp_times(&self, duration: f64) -> Option<(f64, f64)> {
        if !self.start_sec.is_finite() || !self.end_sec.is_finite() {
            return None;
        }
        let start = self.start_sec.max(0.0).min(duration);
        let end = self
            .end_sec
            .max(start + 0.05)
            .min(duration.max(start + 0.05));
        if end - start < 0.05 {
            return None;
        }
        Some((start, end.min(duration.max(start + 0.05))))
    }

    pub fn safe_opacity(&self) -> f64 {
        if self.opacity.is_finite() {
            self.opacity.clamp(0.0, 1.0)
        } else {
            1.0
        }
    }

    pub fn safe_box(&self) -> (f64, f64, f64, f64) {
        let x = if self.x.is_finite() {
            self.x.clamp(-1.0, 2.0)
        } else {
            0.0
        };
        let y = if self.y.is_finite() {
            self.y.clamp(-1.0, 2.0)
        } else {
            0.0
        };
        let width = if self.width.is_finite() {
            self.width.clamp(0.005, 2.0)
        } else {
            0.2
        };
        let height = if self.height.is_finite() {
            self.height.clamp(0.005, 2.0)
        } else {
            0.2
        };
        (x, y, width, height)
    }
}

pub struct BuiltinSticker {
    pub id: &'static str,
    pub name: &'static str,
    pub svg: &'static str,
}

pub fn builtin_stickers() -> &'static [BuiltinSticker] {
    &[
        BuiltinSticker {
            id: "star",
            name: "Estrella",
            svg: r##"<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><polygon points="128,14 158,96 246,96 176,148 202,236 128,184 54,236 80,148 10,96 98,96" fill="#ffd24a" stroke="#ffffff" stroke-width="10" stroke-linejoin="round"/></svg>"##,
        },
        BuiltinSticker {
            id: "heart",
            name: "Corazón",
            svg: r##"<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><path d="M128 226C64 178 22 140 22 88 22 50 50 24 84 24c18 0 34 8 44 24 10-16 26-24 44-24 34 0 62 26 62 64 0 52-42 90-106 138z" fill="#ff4d6d" stroke="#ffffff" stroke-width="10" stroke-linejoin="round"/></svg>"##,
        },
        BuiltinSticker {
            id: "arrow",
            name: "Flecha",
            svg: r##"<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><path d="M24 100h126V42l82 86-82 86v-58H24z" fill="#8ee6c8" stroke="#ffffff" stroke-width="10" stroke-linejoin="round"/></svg>"##,
        },
        BuiltinSticker {
            id: "check",
            name: "Check",
            svg: r##"<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><circle cx="128" cy="128" r="106" fill="#4cc38a" stroke="#ffffff" stroke-width="10"/><path d="M72 132l38 38 76-86" fill="none" stroke="#ffffff" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/></svg>"##,
        },
        BuiltinSticker {
            id: "bell",
            name: "Campana",
            svg: r##"<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><path d="M128 26c-44 0-68 34-68 82v38l-22 30h180l-22-30v-38c0-48-24-82-68-82z" fill="#ffb84d" stroke="#ffffff" stroke-width="10" stroke-linejoin="round"/><circle cx="128" cy="204" r="22" fill="#ffb84d" stroke="#ffffff" stroke-width="10"/></svg>"##,
        },
        BuiltinSticker {
            id: "fire",
            name: "Fuego",
            svg: r##"<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><path d="M140 16c12 46-20 66-20 104 0 18 12 30 28 30 22 0 32-24 26-46 34 28 54 62 54 96 0 46-38 76-100 76S28 246 28 200c0-44 28-76 62-112 2 26 8 42 20 48-4-48 10-86 30-120z" fill="#ff7a3d" stroke="#ffe0b8" stroke-width="8" stroke-linejoin="round"/></svg>"##,
        },
        BuiltinSticker {
            id: "subscribe",
            name: "Suscríbete",
            svg: r##"<svg xmlns="http://www.w3.org/2000/svg" width="420" height="120" viewBox="0 0 420 120"><rect x="6" y="6" width="408" height="108" rx="28" fill="#e53935" stroke="#ffffff" stroke-width="8"/><text x="210" y="75" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="44" font-weight="700" fill="#ffffff">SUSCRÍBETE</text></svg>"##,
        },
        BuiltinSticker {
            id: "new",
            name: "Nuevo",
            svg: r##"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120" viewBox="0 0 300 120"><rect x="6" y="6" width="288" height="108" rx="24" fill="#7c5cff" stroke="#ffffff" stroke-width="8"/><text x="150" y="76" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="48" font-weight="700" fill="#ffffff">NUEVO</text></svg>"##,
        },
    ]
}

pub fn sticker_svg(id: &str) -> Option<&'static str> {
    builtin_stickers()
        .iter()
        .find(|sticker| sticker.id == id)
        .map(|sticker| sticker.svg)
}

pub fn graphic_svg(
    graphic: &EditorGraphic,
    canvas_width: u32,
    canvas_height: u32,
) -> Result<Option<String>> {
    let (_, _, box_w, box_h) = graphic.safe_box();
    let pixel_width = ((box_w * canvas_width as f64).round() as u32).max(2);
    let pixel_height = ((box_h * canvas_height as f64).round() as u32).max(2);
    let opacity = graphic.safe_opacity();
    let color = sanitize_color(&graphic.color, "#d8d3c8");
    let color2 = sanitize_color(&graphic.color2, "#111315");
    let text_color = sanitize_color(&graphic.text_color, "#ffffff");
    match graphic.kind {
        EditorGraphicKind::Sticker => Ok(None),
        EditorGraphicKind::Shape => {
            let body = match graphic.shape {
                EditorGraphicShape::Rect => format!(
                    r##"<rect x="1" y="1" width="{}" height="{}" rx="{}" fill="{color}"/>"##,
                    pixel_width.saturating_sub(2).max(1),
                    pixel_height.saturating_sub(2).max(1),
                    (pixel_width.min(pixel_height) as f64 * 0.12)
                        .round()
                        .max(0.0)
                ),
                EditorGraphicShape::Circle => format!(
                    r##"<ellipse cx="{}" cy="{}" rx="{}" ry="{}" fill="{color}"/>"##,
                    pixel_width as f64 / 2.0,
                    pixel_height as f64 / 2.0,
                    pixel_width as f64 / 2.0 - 1.0,
                    pixel_height as f64 / 2.0 - 1.0
                ),
                EditorGraphicShape::Line => format!(
                    r##"<rect x="0" y="{}" width="{pixel_width}" height="{}" rx="{}" fill="{color}"/>"##,
                    pixel_height as f64 * 0.35,
                    (pixel_height as f64 * 0.3).max(2.0),
                    (pixel_height as f64 * 0.15).max(1.0)
                ),
            };
            let svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="{pixel_width}" height="{pixel_height}" viewBox="0 0 {pixel_width} {pixel_height}">{body}</svg>"##
            );
            Ok(Some(wrap_opacity_svg(svg, opacity, graphic.rotation)))
        }
        EditorGraphicKind::LowerThird => {
            let background_opacity = if graphic.background_opacity.is_finite() {
                graphic.background_opacity.clamp(0.0, 1.0)
            } else {
                0.75
            };
            let scale = canvas_height as f64 / 1080.0;
            let main_size = (graphic.font_size * scale)
                .clamp(12.0, pixel_height as f64 * 0.48)
                .max(10.0);
            let sub_size = (main_size * 0.52).max(9.0);
            let accent_w = (pixel_width as f64 * 0.018).clamp(4.0, 18.0);
            let pad = (pixel_height as f64 * 0.12).max(6.0);
            let bold = if graphic.bold { "700" } else { "400" };
            let mut content = format!(
                r##"<rect x="0" y="0" width="{pixel_width}" height="{pixel_height}" rx="{}" fill="{color2}" fill-opacity="{background_opacity:.3}"/><rect x="0" y="0" width="{accent_w:.1}" height="{pixel_height}" rx="{}" fill="{color}"/>"##,
                (pixel_height as f64 * 0.10).min(20.0),
                (accent_w / 2.0).min(8.0)
            );
            let text_x = accent_w + pad;
            if !graphic.text.trim().is_empty() {
                let has_subtitle = !graphic.subtitle.trim().is_empty();
                let main_y = if has_subtitle {
                    pixel_height as f64 * 0.46
                } else {
                    pixel_height as f64 * 0.64
                };
                content.push_str(&format!(
                    r##"<text x="{text_x:.1}" y="{main_y:.1}" font-family="DejaVu Sans, Inter, sans-serif" font-size="{main_size:.1}" font-weight="{bold}" fill="{text_color}">{}</text>"##,
                    escape_xml(&graphic.text)
                ));
                if has_subtitle {
                    content.push_str(&format!(
                        r##"<text x="{text_x:.1}" y="{:.1}" font-family="DejaVu Sans, Inter, sans-serif" font-size="{sub_size:.1}" font-weight="400" fill="{text_color}" fill-opacity="0.78">{}</text>"##,
                        pixel_height as f64 * 0.80,
                        escape_xml(&graphic.subtitle)
                    ));
                }
            }
            let svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="{pixel_width}" height="{pixel_height}" viewBox="0 0 {pixel_width} {pixel_height}">{content}</svg>"##
            );
            Ok(Some(wrap_opacity_svg(svg, opacity, graphic.rotation)))
        }
        EditorGraphicKind::Progress => {
            let background_opacity = if graphic.background_opacity.is_finite() {
                graphic.background_opacity.clamp(0.0, 1.0)
            } else {
                0.35
            };
            let svg = format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="{pixel_width}" height="{pixel_height}" viewBox="0 0 {pixel_width} {pixel_height}"><rect x="0" y="0" width="{pixel_width}" height="{pixel_height}" rx="{}" fill="{color2}" fill-opacity="{background_opacity:.3}"/></svg>"##,
                (pixel_height as f64 / 2.0).min(20.0)
            );
            Ok(Some(wrap_opacity_svg(svg, opacity, graphic.rotation)))
        }
    }
}

fn wrap_opacity_svg(svg: String, _opacity: f64, rotation: f64) -> String {
    let _ = rotation;
    svg
}

fn escape_xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn sanitize_color(value: &str, fallback: &str) -> String {
    let trimmed = value.trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() == 6 && hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        format!("#{hex}")
    } else if hex.len() == 8 && hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        format!("#{}", &hex[0..6])
    } else {
        fallback.to_string()
    }
}

pub fn color_to_ffmpeg(value: &str, fallback: &str) -> String {
    sanitize_color(value, fallback)
        .trim_start_matches('#')
        .to_string()
}

pub fn graphic_pixel_box(
    graphic: &EditorGraphic,
    canvas_width: u32,
    canvas_height: u32,
) -> (i32, i32, u32, u32) {
    let (x, y, width, height) = graphic.safe_box();
    let box_x = (x * canvas_width as f64).round() as i32;
    let box_y = (y * canvas_height as f64).round() as i32;
    let box_width = ((width * canvas_width as f64).round() as u32).max(2);
    let box_height = ((height * canvas_height as f64).round() as u32).max(2);
    (box_x, box_y, box_width, box_height)
}

pub fn validate_graphic(graphic: &EditorGraphic) -> Result<()> {
    if !graphic.start_sec.is_finite()
        || !graphic.end_sec.is_finite()
        || graphic.start_sec < 0.0
        || graphic.end_sec - graphic.start_sec <= 0.05
    {
        return Err(Error::Other(format!(
            "El gráfico {} tiene un tiempo inválido.",
            graphic.id
        )));
    }
    if graphic.kind == EditorGraphicKind::Sticker {
        let Some(path) = graphic.asset_path.as_deref() else {
            return Err(Error::Other(format!(
                "El sticker {} no tiene archivo.",
                graphic.id
            )));
        };
        if !std::path::Path::new(path).is_file() {
            return Err(Error::FileNotFound(path.into()));
        }
    }
    for animation in &graphic.animations {
        if !animation.start_sec.is_finite()
            || animation.start_sec < 0.0
            || !animation.duration_sec.is_finite()
            || animation.duration_sec <= 0.0
            || !animation.strength.is_finite()
            || !(0.0..=3.0).contains(&animation.strength)
        {
            return Err(Error::Other(format!(
                "El gráfico {} tiene una animación con parámetros inválidos.",
                graphic.id
            )));
        }
        for keyframe in &animation.keyframes {
            if !keyframe.time_sec.is_finite()
                || keyframe.time_sec < 0.0
                || !keyframe.dx.is_finite()
                || !keyframe.dy.is_finite()
                || !keyframe.scale.is_finite()
                || keyframe.scale <= 0.0
                || !keyframe.rotation.is_finite()
                || !keyframe.opacity.is_finite()
                || !(0.0..=1.0).contains(&keyframe.opacity)
            {
                return Err(Error::Other(format!(
                    "El gráfico {} tiene un keyframe inválido.",
                    graphic.id
                )));
            }
        }
    }
    Ok(())
}

fn default_graphic_width() -> f64 {
    0.2
}

fn default_graphic_height() -> f64 {
    0.2
}

fn default_opacity() -> f64 {
    1.0
}

fn default_color() -> String {
    "#d8d3c8".to_string()
}

fn default_color2() -> String {
    "#111315".to_string()
}

fn default_text_color() -> String {
    "#ffffff".to_string()
}

fn default_font_size() -> f64 {
    44.0
}

fn default_background_opacity() -> f64 {
    0.75
}

fn default_true() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shape_graphic() -> EditorGraphic {
        EditorGraphic {
            id: "g1".into(),
            kind: EditorGraphicKind::Shape,
            start_sec: 0.0,
            end_sec: 2.0,
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.2,
            opacity: 1.0,
            rotation: 0.0,
            asset_path: None,
            shape: EditorGraphicShape::Circle,
            color: "#ff8800".into(),
            color2: "#111315".into(),
            text_color: "#ffffff".into(),
            text: String::new(),
            subtitle: String::new(),
            font_size: 44.0,
            background_opacity: 0.75,
            bold: true,
            fade_in_sec: 0.0,
            fade_out_sec: 0.0,
            animations: Vec::new(),
            anchor_path: Vec::new(),
        }
    }

    #[test]
    fn genera_svg_de_forma_con_tamano_en_pixeles() {
        let svg = graphic_svg(&shape_graphic(), 1920, 1080).unwrap().unwrap();
        assert!(svg.contains(r#"width="384" height="216""#));
        assert!(svg.contains("<ellipse"));
        assert!(svg.contains("#ff8800"));
    }

    #[test]
    fn lower_third_incluye_texto_y_fondo() {
        let mut graphic = shape_graphic();
        graphic.kind = EditorGraphicKind::LowerThird;
        graphic.text = "Ana <Pérez>".into();
        graphic.subtitle = "Creadora".into();
        let svg = graphic_svg(&graphic, 1920, 1080).unwrap().unwrap();
        assert!(svg.contains("Ana &lt;Pérez&gt;"));
        assert!(svg.contains("Creadora"));
        assert!(svg.contains("fill-opacity=\"0.750\""));
    }

    #[test]
    fn catalogo_de_stickers_tiene_svg() {
        assert!(builtin_stickers().len() >= 6);
        assert!(sticker_svg("star").unwrap().contains("<svg"));
        assert!(sticker_svg("no-existe").is_none());
    }
}

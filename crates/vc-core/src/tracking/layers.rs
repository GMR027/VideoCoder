//! Zonas con seguimiento tal como las guarda el proyecto del editor.

use super::geometry::{
    Homography, Point, Quad, ShapeKind, TrackSample, TrackShape, quad_at, quad_from_points,
    quad_points,
};
use super::model::TrackMode;
use serde::Deserialize;

/// Dónde va un título o gráfico anclado: instante de la timeline, centro en el
/// lienzo (0–1), escala y giro en grados, en el sentido del reloj.
pub type AnchorFrame = [f64; 5];

/// Posición en un instante, interpolada entre los puntos del recorrido.
pub fn anchor_at(path: &[AnchorFrame], time_sec: f64) -> Option<AnchorFrame> {
    let next = path.partition_point(|frame| frame[0] < time_sec);
    if next == 0 || next == path.len() {
        return path.get(next.min(path.len().saturating_sub(1))).copied();
    }
    let (a, b) = (path[next - 1], path[next]);
    let mix = (time_sec - a[0]) / (b[0] - a[0]).max(1e-9);
    Some([0, 1, 2, 3, 4].map(|k| a[k] + (b[k] - a[k]) * mix))
}

const FOREVER: f64 = 1e9;

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ContentKind {
    #[default]
    None,
    Blur,
    Pixelate,
    Solid,
    Image,
    Video,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ContentFit {
    Stretch,
    #[default]
    Cover,
    Contain,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ContentEnd {
    #[default]
    Loop,
    Freeze,
    Hide,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackerContent {
    #[serde(default)]
    pub kind: ContentKind,
    /// Aplica el efecto fuera de la zona en vez de dentro.
    #[serde(default)]
    pub invert: bool,
    #[serde(default)]
    pub strength: f64,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub asset_id: Option<String>,
    #[serde(default)]
    pub fit: ContentFit,
    #[serde(default)]
    pub content_start_sec: f64,
    /// Instante del clip en el que arranca el contenido.
    #[serde(default)]
    pub anchor_sec: f64,
    #[serde(default)]
    pub on_end: ContentEnd,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorTracker {
    pub id: String,
    #[serde(default = "enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub mode: TrackMode,
    pub shape: TrackShape,
    pub ref_quad: Quad,
    #[serde(default)]
    pub start_sec: f64,
    #[serde(default = "forever")]
    pub end_sec: f64,
    #[serde(default)]
    pub samples: Vec<TrackSample>,
    #[serde(default)]
    pub content: TrackerContent,
    #[serde(default)]
    pub feather: f64,
    #[serde(default = "opaque")]
    pub opacity: f64,
    #[serde(default)]
    pub expand: f64,
}

fn enabled() -> bool {
    true
}

fn forever() -> f64 {
    FOREVER
}

fn opaque() -> f64 {
    1.0
}

impl EditorTracker {
    /// Si hay que dibujar algo en algún momento del tramo.
    pub fn draws_between(&self, from_sec: f64, to_sec: f64) -> bool {
        let has_content = match self.content.kind {
            ContentKind::None => false,
            ContentKind::Image | ContentKind::Video => self.content.asset_id.is_some(),
            _ => true,
        };
        self.enabled
            && has_content
            && self.opacity > 0.001
            && self.start_sec < to_sec
            && self.end_sec > from_sec
    }

    pub fn active_at(&self, time_sec: f64) -> bool {
        time_sec >= self.start_sec - 1e-4 && time_sec <= self.end_sec + 1e-4
    }

    pub fn quad_at(&self, time_sec: f64) -> Quad {
        quad_at(&self.samples, time_sec).unwrap_or(self.ref_quad)
    }

    /// De la posición de referencia a la de un instante.
    pub fn motion_at(&self, time_sec: f64) -> Homography {
        Homography::quad_to_quad(&self.ref_quad, &self.quad_at(time_sec))
            .unwrap_or(Homography::IDENTITY)
    }

    /// Contorno de referencia con el margen aplicado.
    pub fn expanded_outline(&self) -> Vec<Point> {
        expand(&self.shape.outline(), self.expand)
    }

    /// Caja de referencia donde encaja la imagen o el video.
    pub fn content_quad(&self) -> Quad {
        let quad = match self.shape.kind {
            ShapeKind::Rect | ShapeKind::Ellipse => self.ref_quad,
            _ => bounds(&self.shape.outline()),
        };
        let points = expand(&quad_points(&quad), self.expand);
        quad_from_points([points[0], points[1], points[2], points[3]])
    }
}

fn bounds(points: &[Point]) -> Quad {
    let low = |axis: usize| points.iter().map(|p| p[axis]).fold(f64::MAX, f64::min);
    let high = |axis: usize| points.iter().map(|p| p[axis]).fold(f64::MIN, f64::max);
    let (left, top, right, bottom) = (low(0), low(1), high(0), high(1));
    [left, top, right, top, right, bottom, left, bottom]
}

/// Escala respecto al centro de la caja: `percent` crece por cada lado.
fn expand(points: &[Point], percent: f64) -> Vec<Point> {
    if points.is_empty() || percent.abs() < 0.01 || !percent.is_finite() {
        return points.to_vec();
    }
    let scale = (1.0 + percent / 50.0).max(0.02);
    let quad = bounds(points);
    let center = [(quad[0] + quad[4]) / 2.0, (quad[1] + quad[5]) / 2.0];
    points
        .iter()
        .map(|p| [0, 1].map(|axis| center[axis] + (p[axis] - center[axis]) * scale))
        .collect()
}

/// Reordena las esquinas para que el contenido se vea derecho aunque el clip
/// esté en espejo o girado.
pub fn upright_quad(quad: &Quad, flip_h: bool, flip_v: bool, rotation: i32) -> Quad {
    let points = quad_points(quad);
    let turns = (rotation.rem_euclid(360) / 90) as usize;
    quad_from_points([0usize, 1, 2, 3].map(|corner| {
        let mut source = (corner + 4 - turns) % 4;
        if flip_h {
            source = [1, 0, 3, 2][source];
        }
        if flip_v {
            source = [3, 2, 1, 0][source];
        }
        points[source]
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tracking::geometry::UNIT_QUAD;

    #[test]
    fn upright_quad_undoes_flips_and_turns() {
        let first = |flip_h, flip_v, rotation| {
            let quad = upright_quad(&UNIT_QUAD, flip_h, flip_v, rotation);
            [quad[0], quad[1]]
        };
        assert_eq!(first(false, false, 0), [0.0, 0.0]);
        assert_eq!(first(true, false, 0), [1.0, 0.0]);
        assert_eq!(first(false, true, 0), [0.0, 1.0]);
        // Girado 90° a la derecha, arriba a la izquierda queda lo de abajo.
        assert_eq!(first(false, false, 90), [0.0, 1.0]);
        assert_eq!(first(false, false, 180), [1.0, 1.0]);
        assert_eq!(first(false, false, 270), [1.0, 0.0]);
    }

    #[test]
    fn expand_grows_from_the_center() {
        let grown = expand(&[[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]], 50.0);
        assert!((grown[0][0] - 0.3).abs() < 1e-9 && (grown[2][1] - 0.7).abs() < 1e-9);
    }
}

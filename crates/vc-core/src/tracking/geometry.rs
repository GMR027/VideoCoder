//! Geometría del seguimiento: cuadriláteros, homografías y contornos.

use serde::{Deserialize, Serialize};

pub type Point = [f64; 2];
/// Esquinas sup. izq., sup. der., inf. der. e inf. izq. como `x, y` seguidos.
pub type Quad = [f64; 8];

pub fn quad_points(quad: &Quad) -> [Point; 4] {
    [
        [quad[0], quad[1]],
        [quad[2], quad[3]],
        [quad[4], quad[5]],
        [quad[6], quad[7]],
    ]
}

pub fn quad_from_points(points: [Point; 4]) -> Quad {
    let mut quad = [0.0; 8];
    for (index, point) in points.iter().enumerate() {
        quad[index * 2] = point[0];
        quad[index * 2 + 1] = point[1];
    }
    quad
}

pub const UNIT_QUAD: Quad = [0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Homography(pub [f64; 9]);

impl Homography {
    pub const IDENTITY: Self = Self([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]);

    pub fn apply(&self, point: Point) -> Point {
        let m = &self.0;
        let w = m[6] * point[0] + m[7] * point[1] + m[8];
        let w = if w.abs() < 1e-12 { 1e-12 } else { w };
        [
            (m[0] * point[0] + m[1] * point[1] + m[2]) / w,
            (m[3] * point[0] + m[4] * point[1] + m[5]) / w,
        ]
    }

    /// `self · other`: aplica primero `other`.
    pub fn then_after(&self, other: &Self) -> Self {
        let (a, b) = (&self.0, &other.0);
        let mut out = [0.0; 9];
        for row in 0..3 {
            for column in 0..3 {
                out[row * 3 + column] = (0..3).map(|k| a[row * 3 + k] * b[k * 3 + column]).sum();
            }
        }
        Self(out).normalized()
    }

    pub fn inverse(&self) -> Option<Self> {
        let m = &self.0;
        let c0 = m[4] * m[8] - m[5] * m[7];
        let c1 = m[5] * m[6] - m[3] * m[8];
        let c2 = m[3] * m[7] - m[4] * m[6];
        let det = m[0] * c0 + m[1] * c1 + m[2] * c2;
        if !det.is_finite() || det.abs() < 1e-14 {
            return None;
        }
        Some(
            Self([
                c0 / det,
                (m[2] * m[7] - m[1] * m[8]) / det,
                (m[1] * m[5] - m[2] * m[4]) / det,
                c1 / det,
                (m[0] * m[8] - m[2] * m[6]) / det,
                (m[2] * m[3] - m[0] * m[5]) / det,
                c2 / det,
                (m[1] * m[6] - m[0] * m[7]) / det,
                (m[0] * m[4] - m[1] * m[3]) / det,
            ])
            .normalized(),
        )
    }

    fn normalized(self) -> Self {
        let scale = self.0[8];
        if scale.abs() < 1e-12 {
            return self;
        }
        Self(self.0.map(|value| value / scale))
    }

    pub fn map_quad(&self, quad: &Quad) -> Quad {
        quad_from_points(quad_points(quad).map(|point| self.apply(point)))
    }

    /// Homografía por mínimos cuadrados (exacta con 4 parejas).
    pub fn fit(pairs: &[(Point, Point)]) -> Option<Self> {
        if pairs.len() < 4 {
            return None;
        }
        // Normalizar ambas nubes evita sistemas mal condicionados.
        let (from_center, from_scale) = normalization(pairs.iter().map(|pair| pair.0))?;
        let (to_center, to_scale) = normalization(pairs.iter().map(|pair| pair.1))?;
        let mut ata = [[0.0; 9]; 8];
        for (from, to) in pairs {
            let x = (from[0] - from_center[0]) * from_scale;
            let y = (from[1] - from_center[1]) * from_scale;
            let u = (to[0] - to_center[0]) * to_scale;
            let v = (to[1] - to_center[1]) * to_scale;
            for row in [
                [x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y, u],
                [0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y, v],
            ] {
                for i in 0..8 {
                    for j in 0..9 {
                        ata[i][j] += row[i] * row[j];
                    }
                }
            }
        }
        let h = solve(&mut ata)?;
        let inner = Self([h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1.0]);
        let before = Self([
            from_scale,
            0.0,
            -from_center[0] * from_scale,
            0.0,
            from_scale,
            -from_center[1] * from_scale,
            0.0,
            0.0,
            1.0,
        ]);
        let after = Self([
            1.0 / to_scale,
            0.0,
            to_center[0],
            0.0,
            1.0 / to_scale,
            to_center[1],
            0.0,
            0.0,
            1.0,
        ]);
        let result = after.then_after(&inner).then_after(&before);
        result
            .0
            .iter()
            .all(|value| value.is_finite())
            .then_some(result)
    }

    /// Similitud (traslación, escala uniforme y giro) por mínimos cuadrados.
    pub fn fit_similarity(pairs: &[(Point, Point)]) -> Option<Self> {
        if pairs.len() < 2 {
            return None;
        }
        let n = pairs.len() as f64;
        let mut from = [0.0; 2];
        let mut to = [0.0; 2];
        for pair in pairs {
            for axis in 0..2 {
                from[axis] += pair.0[axis] / n;
                to[axis] += pair.1[axis] / n;
            }
        }
        let (mut dot, mut cross, mut norm) = (0.0, 0.0, 0.0);
        for pair in pairs {
            let (x, y) = (pair.0[0] - from[0], pair.0[1] - from[1]);
            let (u, v) = (pair.1[0] - to[0], pair.1[1] - to[1]);
            dot += x * u + y * v;
            cross += x * v - y * u;
            norm += x * x + y * y;
        }
        if norm < 1e-9 {
            return None;
        }
        let (a, b) = (dot / norm, cross / norm);
        Some(Self([
            a,
            -b,
            to[0] - a * from[0] + b * from[1],
            b,
            a,
            to[1] - b * from[0] - a * from[1],
            0.0,
            0.0,
            1.0,
        ]))
    }

    pub fn quad_to_quad(from: &Quad, to: &Quad) -> Option<Self> {
        let (from, to) = (quad_points(from), quad_points(to));
        let pairs: Vec<(Point, Point)> = from.into_iter().zip(to).collect();
        Self::fit(&pairs)
    }
}

fn normalization(points: impl Iterator<Item = Point> + Clone) -> Option<(Point, f64)> {
    let count = points.clone().count() as f64;
    let mut center = [0.0; 2];
    for point in points.clone() {
        center[0] += point[0] / count;
        center[1] += point[1] / count;
    }
    let spread = points
        .map(|point| (point[0] - center[0]).hypot(point[1] - center[1]))
        .sum::<f64>()
        / count;
    (spread.is_finite() && spread > 1e-9).then(|| (center, std::f64::consts::SQRT_2 / spread))
}

fn solve(matrix: &mut [[f64; 9]; 8]) -> Option<[f64; 8]> {
    for column in 0..8 {
        let pivot = (column..8)
            .max_by(|&a, &b| matrix[a][column].abs().total_cmp(&matrix[b][column].abs()))?;
        if matrix[pivot][column].abs() < 1e-12 {
            return None;
        }
        matrix.swap(column, pivot);
        for row in 0..8 {
            if row == column {
                continue;
            }
            let factor = matrix[row][column] / matrix[column][column];
            for k in column..9 {
                matrix[row][k] -= factor * matrix[column][k];
            }
        }
    }
    let mut out = [0.0; 8];
    for (index, value) in out.iter_mut().enumerate() {
        *value = matrix[index][8] / matrix[index][index];
    }
    Some(out)
}

pub fn polygon_area(points: &[Point]) -> f64 {
    let mut area = 0.0;
    for (index, a) in points.iter().enumerate() {
        let b = points[(index + 1) % points.len()];
        area += a[0] * b[1] - b[0] * a[1];
    }
    area / 2.0
}

pub fn point_in_polygon(points: &[Point], x: f64, y: f64) -> bool {
    let mut inside = false;
    let mut previous = match points.last() {
        Some(point) => *point,
        None => return false,
    };
    for &current in points {
        if (current[1] > y) != (previous[1] > y)
            && x < (previous[0] - current[0]) * (y - current[1]) / (previous[1] - current[1])
                + current[0]
        {
            inside = !inside;
        }
        previous = current;
    }
    inside
}

/// Un cuadrilátero útil es convexo, con la orientación original y sin colapsar.
pub fn quad_is_sane(quad: &Quad) -> bool {
    if quad.iter().any(|value| !value.is_finite()) {
        return false;
    }
    let points = quad_points(quad);
    (0..4).all(|index| {
        let (a, b, c) = (
            points[index],
            points[(index + 1) % 4],
            points[(index + 2) % 4],
        );
        (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 0.0
    })
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ShapeKind {
    #[default]
    Rect,
    Ellipse,
    Polygon,
    Path,
}

/// Punto de una forma; los tiradores son desplazamientos y solo cuentan en `Path`.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShapePoint {
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub in_x: f64,
    #[serde(default)]
    pub in_y: f64,
    #[serde(default)]
    pub out_x: f64,
    #[serde(default)]
    pub out_y: f64,
}

/// En `Rect` y `Ellipse` los puntos son las 4 esquinas de su caja.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackShape {
    pub kind: ShapeKind,
    pub points: Vec<ShapePoint>,
}

const ELLIPSE_STEPS: usize = 48;
const CURVE_STEPS: usize = 12;

impl TrackShape {
    /// Contorno cerrado como polígono, en las mismas coordenadas que la forma.
    pub fn outline(&self) -> Vec<Point> {
        let corner = |index: usize| [self.points[index].x, self.points[index].y];
        match self.kind {
            ShapeKind::Ellipse if self.points.len() == 4 => {
                let quad = quad_from_points([corner(0), corner(1), corner(2), corner(3)]);
                let Some(map) = Homography::quad_to_quad(&UNIT_QUAD, &quad) else {
                    return Vec::new();
                };
                (0..ELLIPSE_STEPS)
                    .map(|step| {
                        let angle = step as f64 / ELLIPSE_STEPS as f64 * std::f64::consts::TAU;
                        map.apply([0.5 + 0.5 * angle.cos(), 0.5 + 0.5 * angle.sin()])
                    })
                    .collect()
            }
            ShapeKind::Path => {
                let mut out = Vec::new();
                for (index, a) in self.points.iter().enumerate() {
                    let b = &self.points[(index + 1) % self.points.len()];
                    out.push([a.x, a.y]);
                    if a.out_x == 0.0 && a.out_y == 0.0 && b.in_x == 0.0 && b.in_y == 0.0 {
                        continue;
                    }
                    let controls = [
                        [a.x, a.y],
                        [a.x + a.out_x, a.y + a.out_y],
                        [b.x + b.in_x, b.y + b.in_y],
                        [b.x, b.y],
                    ];
                    for step in 1..CURVE_STEPS {
                        let t = step as f64 / CURVE_STEPS as f64;
                        let s = 1.0 - t;
                        let weights = [s * s * s, 3.0 * s * s * t, 3.0 * s * t * t, t * t * t];
                        out.push([
                            (0..4).map(|k| weights[k] * controls[k][0]).sum(),
                            (0..4).map(|k| weights[k] * controls[k][1]).sum(),
                        ]);
                    }
                }
                out
            }
            _ => self.points.iter().map(|point| [point.x, point.y]).collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackSample {
    /// Segundos absolutos del archivo original.
    pub time_sec: f64,
    pub quad: Quad,
    #[serde(default)]
    pub confidence: f64,
    #[serde(default)]
    pub manual: bool,
}

/// Cuadrilátero interpolado; fuera del rango se mantiene el extremo.
pub fn quad_at(samples: &[TrackSample], time_sec: f64) -> Option<Quad> {
    let next = samples.partition_point(|sample| sample.time_sec <= time_sec);
    if next == 0 {
        return samples.first().map(|sample| sample.quad);
    }
    let previous = &samples[next - 1];
    let Some(following) = samples.get(next) else {
        return Some(previous.quad);
    };
    let span = following.time_sec - previous.time_sec;
    if span <= 1e-9 {
        return Some(previous.quad);
    }
    let t = (time_sec - previous.time_sec) / span;
    let mut quad = previous.quad;
    for (value, end) in quad.iter_mut().zip(following.quad) {
        *value += (end - *value) * t;
    }
    Some(quad)
}

/// Quita muestras que la interpolación reproduce con error menor que
/// `tolerance`. Conserva las manuales y al menos una cada medio segundo.
pub fn simplify_samples(samples: &[TrackSample], tolerance: f64) -> Vec<TrackSample> {
    let mut out: Vec<TrackSample> = Vec::new();
    let mut anchor = 0;
    while anchor < samples.len() {
        out.push(samples[anchor].clone());
        let mut end = anchor + 1;
        while end + 1 < samples.len() {
            let next = end + 1;
            let (a, b) = (&samples[anchor], &samples[next]);
            let fits = samples[next].time_sec - a.time_sec <= 0.5
                && samples[anchor + 1..next].iter().all(|sample| {
                    let t = (sample.time_sec - a.time_sec) / (b.time_sec - a.time_sec).max(1e-9);
                    // Los tramos dudosos se conservan para poder mostrarlos.
                    !sample.manual
                        && (sample.confidence < 0.5) == (a.confidence < 0.5)
                        && (0..8).all(|k| {
                            let value = a.quad[k] + (b.quad[k] - a.quad[k]) * t;
                            (value - sample.quad[k]).abs() <= tolerance
                        })
                });
            if !fits {
                break;
            }
            end = next;
        }
        anchor = end;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simplifying_keeps_the_path() {
        let samples: Vec<TrackSample> = (0..120)
            .map(|i| {
                let t = i as f64 / 30.0;
                TrackSample {
                    time_sec: t,
                    quad: UNIT_QUAD.map(|v| v * 0.1 + if t < 2.0 { t * 0.1 } else { 0.2 }),
                    confidence: 1.0,
                    manual: i == 7,
                }
            })
            .collect();
        let small = simplify_samples(&samples, 0.0002);
        assert!(small.len() < 20, "{}", small.len());
        assert!(small.iter().any(|sample| sample.manual));
        for sample in &samples {
            let quad = quad_at(&small, sample.time_sec).unwrap();
            assert!((quad[0] - sample.quad[0]).abs() <= 0.00021);
        }
    }

    #[test]
    fn homography_maps_corners_and_inverts() {
        let target = [0.1, 0.2, 0.9, 0.1, 0.8, 0.7, 0.2, 0.9];
        let h = Homography::quad_to_quad(&UNIT_QUAD, &target).unwrap();
        for (a, b) in h.map_quad(&UNIT_QUAD).iter().zip(target) {
            assert!((a - b).abs() < 1e-9);
        }
        let p = h.inverse().unwrap().apply(h.apply([0.3, 0.6]));
        assert!((p[0] - 0.3).abs() < 1e-9 && (p[1] - 0.6).abs() < 1e-9);
    }

    #[test]
    fn similarity_recovers_rotation_and_scale() {
        let (angle, scale) = (0.4f64, 1.3);
        let map = |p: Point| {
            [
                scale * (angle.cos() * p[0] - angle.sin() * p[1]) + 5.0,
                scale * (angle.sin() * p[0] + angle.cos() * p[1]) - 2.0,
            ]
        };
        let pairs: Vec<_> = [[0.0, 0.0], [10.0, 0.0], [3.0, 8.0]]
            .into_iter()
            .map(|p| (p, map(p)))
            .collect();
        let h = Homography::fit_similarity(&pairs).unwrap();
        let (got, want) = (h.apply([7.0, 7.0]), map([7.0, 7.0]));
        assert!((got[0] - want[0]).abs() < 1e-9 && (got[1] - want[1]).abs() < 1e-9);
    }

    #[test]
    fn samples_interpolate_and_hold_ends() {
        let sample = |time_sec: f64, offset: f64| TrackSample {
            time_sec,
            quad: UNIT_QUAD.map(|v| v + offset),
            confidence: 1.0,
            manual: false,
        };
        let samples = [sample(1.0, 0.0), sample(2.0, 1.0)];
        assert_eq!(quad_at(&samples, 0.0).unwrap()[0], 0.0);
        assert!((quad_at(&samples, 1.25).unwrap()[0] - 0.25).abs() < 1e-9);
        assert_eq!(quad_at(&samples, 9.0).unwrap()[0], 1.0);
        assert!(quad_at(&[], 1.0).is_none());
    }

    #[test]
    fn sane_quads_reject_flips() {
        assert!(quad_is_sane(&UNIT_QUAD));
        assert!(!quad_is_sane(&[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0]));
    }
}

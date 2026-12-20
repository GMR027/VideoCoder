//! Bucle de seguimiento: flujo entre fotogramas y ajuste contra la referencia.

use super::decode::{FrameSource, exact_fps};
use super::flow::{Gray, MIN_EIGEN, Pyramid, find_features, track_points};
use super::geometry::{
    Homography, Point, Quad, TrackSample, point_in_polygon, polygon_area, quad_is_sane,
};
use super::model::{TrackMode, fit_motion};
use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TrackStop {
    /// Llegó al final del tramo pedido.
    Completed,
    /// Dejó de reconocer la zona.
    Lost,
    /// La zona salió de cuadro.
    OutOfFrame,
    /// No hay detalle suficiente para empezar.
    LowTexture,
    Cancelled,
}

const PATCH_SIDE: f64 = 320.0;
const CELLS: usize = 6;
const PYRAMID_LEVELS: usize = 5;
/// Correlación mínima para dar una celda por reconocida.
const CELL_MATCH: f64 = 0.55;
/// Fracción de celdas reconocidas por debajo de la cual se da por perdida.
const MIN_MATCHED: f64 = 0.5;
/// Fotogramas dudosos seguidos que se toleran (desenfoque, destellos).
const GRACE_FRAMES: usize = 4;
const MIN_VISIBLE: f64 = 0.4;

/// Aspecto de la zona en un fotograma fiable, llevado a un recorte fijo.
struct Reference {
    pyramid: Pyramid,
    /// Recorte → fotograma inicial.
    patch_to_start: Homography,
    features: Vec<Point>,
    inside: Vec<bool>,
    /// Tamaño de la zona al capturarla, respecto al fotograma inicial.
    captured_scale: f64,
}

impl Reference {
    fn capture(frame: &Gray, outline: &[Point], motion: &Homography) -> Option<Self> {
        let polygon: Vec<Point> = outline.iter().map(|p| motion.apply(*p)).collect();
        let low = |axis: usize| polygon.iter().map(|p| p[axis]).fold(f64::MAX, f64::min);
        let high = |axis: usize| polygon.iter().map(|p| p[axis]).fold(f64::MIN, f64::max);
        let (x0, y0) = (low(0), low(1));
        let (w, h) = (high(0) - x0, high(1) - y0);
        if !(w.is_finite() && h.is_finite()) || w < 3.0 || h < 3.0 {
            return None;
        }
        let scale = (PATCH_SIDE / w.max(h)).clamp(0.05, 3.0);
        let width = ((w * scale).ceil() as usize + 1).max(12);
        let height = ((h * scale).ceil() as usize + 1).max(12);
        let patch_to_frame =
            Homography([1.0 / scale, 0.0, x0, 0.0, 1.0 / scale, y0, 0.0, 0.0, 1.0]);
        let frame_to_patch = patch_to_frame.inverse()?;
        let patch = frame.warped(width, height, &patch_to_frame);
        let local: Vec<Point> = polygon.iter().map(|p| frame_to_patch.apply(*p)).collect();
        // Al ampliar, los gradientes se reparten entre más píxeles.
        let min_score = (MIN_EIGEN / scale.max(1.0).powi(2) as f32).max(1.2);
        let features = find_features(&patch, &local, 13, min_score, |point| {
            frame.contains(patch_to_frame.apply(point))
        });
        let inside = (0..width * height)
            .map(|index| {
                point_in_polygon(&local, (index % width) as f64, (index / width) as f64)
            })
            .collect();
        Some(Self {
            pyramid: Pyramid::new(patch, 3),
            patch_to_start: motion.inverse()?.then_after(&patch_to_frame),
            features,
            inside,
            captured_scale: scale_of(motion, outline),
        })
    }
}

#[derive(Clone)]
struct Match {
    matched: f64,
    score: f64,
    good: [bool; CELLS * CELLS],
}

pub struct Tracker {
    mode: TrackMode,
    outline: Vec<Point>,
    reference: Reference,
    previous: Pyramid,
    /// Fotograma inicial → fotograma actual.
    motion: Homography,
    /// Último movimiento entre fotogramas, para predecir el siguiente.
    velocity: Homography,
    cells: [bool; CELLS * CELLS],
}

pub struct Step {
    pub motion: Homography,
    pub confidence: f64,
    pub visible: f64,
    pub reliable: bool,
}

impl Tracker {
    /// `outline` en píxeles del fotograma. `None` si la zona no tiene textura.
    pub fn new(frame: Gray, outline: Vec<Point>, mode: TrackMode) -> Option<Self> {
        if outline.len() < 3 || polygon_area(&outline).abs() < 16.0 {
            return None;
        }
        let frame = Pyramid::new(frame, PYRAMID_LEVELS);
        let reference = Reference::capture(frame.base(), &outline, &Homography::IDENTITY)?;
        if reference.features.len() < 6 {
            return None;
        }
        Some(Self {
            mode,
            outline,
            reference,
            previous: frame,
            motion: Homography::IDENTITY,
            velocity: Homography::IDENTITY,
            cells: [true; CELLS * CELLS],
        })
    }

    pub fn step(&mut self, frame: Gray) -> Step {
        let current = Pyramid::new(frame, PYRAMID_LEVELS);
        let polygon: Vec<Point> = self
            .outline
            .iter()
            .map(|point| self.motion.apply(*point))
            .collect();
        let visible = visible_fraction(&polygon, current.base());

        // 1. Movimiento respecto al fotograma anterior, con puntos de las
        //    celdas que siguen viéndose (no de lo que las tape).
        let start_to_patch = self.reference.patch_to_start.inverse();
        let current_to_patch = match (start_to_patch, self.motion.inverse()) {
            (Some(patch), Some(inverse)) => Some(patch.then_after(&inverse)),
            _ => None,
        };
        let (patch_w, patch_h) = (
            self.reference.pyramid.base().width,
            self.reference.pyramid.base().height,
        );
        let points = find_features(self.previous.base(), &polygon, 12, MIN_EIGEN, |point| {
            current_to_patch.is_none_or(|map| {
                cell_of(map.apply(point), patch_w, patch_h).is_none_or(|cell| self.cells[cell])
            })
        });
        let mut pairs = track_points(
            &self.previous,
            &current,
            &points,
            &Homography::IDENTITY,
            1.0,
        );
        if pairs.len() * 2 < points.len() {
            let predicted = track_points(&self.previous, &current, &points, &self.velocity, 1.0);
            if predicted.len() > pairs.len() {
                pairs = predicted;
            }
        }
        let size = polygon_area(&polygon).abs().sqrt();
        let tolerance = (size * 0.012).clamp(0.8, 2.5);

        // 2. Candidatos: flujo medido y, si falla, inercia o quedarse quieto.
        let mut best: Option<(Homography, Match)> = None;
        let consider = |best: &mut Option<(Homography, Match)>, start: Homography| {
            let refined = self.refine(&current, start);
            let found = self.compare(current.base(), &refined);
            if best
                .as_ref()
                .is_none_or(|(_, previous)| found.score > previous.score)
            {
                *best = Some((refined, found));
            }
        };
        if let Some(fit) = fit_motion(&pairs, self.mode, tolerance) {
            consider(&mut best, fit.motion.then_after(&self.motion));
        }
        if best.as_ref().is_none_or(|(_, m)| m.matched < 0.7) {
            consider(&mut best, self.velocity.then_after(&self.motion));
            consider(&mut best, self.motion);
        }
        let Some((motion, found)) = best else {
            return Step {
                motion: self.motion,
                confidence: 0.0,
                visible,
                reliable: false,
            };
        };

        let polygon: Vec<Point> = self.outline.iter().map(|p| motion.apply(*p)).collect();
        let visible = visible_fraction(&polygon, current.base());
        let area_ratio = polygon_area(&polygon).abs() / (size * size).max(1.0);
        let reliable = found.matched >= MIN_MATCHED && (0.4..2.5).contains(&area_ratio);
        if reliable {
            if let Some(inverse) = self.motion.inverse() {
                self.velocity = motion.then_after(&inverse);
            }
            self.motion = motion;
            self.cells = found.good;
            // El aspecto cambió de forma pareja (giro, luz, distancia): se toma
            // una referencia nueva. Si solo fallan unas celdas es que algo las
            // tapa, y entonces no conviene memorizarlo.
            let scale =
                scale_of(&motion, &self.outline) / self.reference.captured_scale.max(1e-6);
            let changed = found.score < 0.86 || !(0.6..1.7).contains(&scale);
            if changed
                && found.matched > 0.85
                && visible > 0.97
                && let Some(reference) =
                    Reference::capture(current.base(), &self.outline, &self.motion)
                && reference.features.len() >= 6
            {
                self.reference = reference;
                self.cells = [true; CELLS * CELLS];
            }
        }
        self.previous = current;
        Step {
            motion,
            confidence: (found.matched * found.score).clamp(0.0, 1.0),
            visible,
            reliable,
        }
    }

    /// Ajusta el movimiento comparando el recorte de referencia con el actual.
    /// Al medir siempre contra la referencia, el error no se acumula.
    fn refine(&self, current: &Pyramid, start: Homography) -> Homography {
        let reference = &self.reference;
        let base = reference.pyramid.base();
        let mut motion = start;
        for _ in 0..2 {
            let patch_to_current = motion.then_after(&reference.patch_to_start);
            let patch = Pyramid::new(
                current
                    .base()
                    .warped(base.width, base.height, &patch_to_current),
                3,
            );
            let points: Vec<Point> = reference
                .features
                .iter()
                .copied()
                .filter(|point| current.base().contains(patch_to_current.apply(*point)))
                .collect();
            let pairs: Vec<(Point, Point)> = track_points(
                &reference.pyramid,
                &patch,
                &points,
                &Homography::IDENTITY,
                0.7,
            )
            .into_iter()
            .map(|(from, to)| {
                (
                    reference.patch_to_start.apply(from),
                    patch_to_current.apply(to),
                )
            })
            .collect();
            // Con pocas parejas el flujo entre fotogramas es más de fiar.
            if pairs.len() < 8 || pairs.len() * 3 < points.len() {
                break;
            }
            let Some(fit) = fit_motion(&pairs, self.mode, 1.2) else {
                break;
            };
            if fit.inliers * 2 < pairs.len() {
                break;
            }
            let before = self.compare(current.base(), &motion).score;
            let after = self.compare(current.base(), &fit.motion).score;
            if after + 0.002 < before {
                break;
            }
            motion = fit.motion;
        }
        motion
    }

    fn compare(&self, current: &Gray, motion: &Homography) -> Match {
        let reference = &self.reference;
        let base = reference.pyramid.base();
        let patch_to_current = motion.then_after(&reference.patch_to_start);
        #[derive(Clone, Copy, Default)]
        struct Sums {
            n: f64,
            total: f64,
            a: f64,
            b: f64,
            aa: f64,
            bb: f64,
            ab: f64,
        }
        let mut sums = [Sums::default(); CELLS * CELLS];
        for y in (0..base.height).step_by(2) {
            for x in (0..base.width).step_by(2) {
                if !reference.inside[y * base.width + x] {
                    continue;
                }
                let cell = (y * CELLS / base.height) * CELLS + x * CELLS / base.width;
                let sum = &mut sums[cell];
                sum.total += 1.0;
                let point = patch_to_current.apply([x as f64, y as f64]);
                if !current.contains(point) {
                    continue;
                }
                let a = base.data[y * base.width + x] as f64;
                let b = current.sample(point[0] as f32, point[1] as f32) as f64;
                sum.n += 1.0;
                sum.a += a;
                sum.b += b;
                sum.aa += a * a;
                sum.bb += b * b;
                sum.ab += a * b;
            }
        }
        let mut result = Match {
            matched: 0.0,
            score: 0.0,
            good: [true; CELLS * CELLS],
        };
        let (mut weights, mut good) = (0.0, 0.0);
        for (index, sum) in sums.iter().enumerate() {
            if sum.n < 8.0 || sum.n < sum.total * 0.5 {
                continue;
            }
            let var_a = sum.aa / sum.n - (sum.a / sum.n).powi(2);
            let var_b = (sum.bb / sum.n - (sum.b / sum.n).powi(2)).max(0.0);
            // Una celda lisa no dice nada, ni a favor ni en contra.
            if var_a < 9.0 {
                continue;
            }
            let covariance = sum.ab / sum.n - sum.a * sum.b / (sum.n * sum.n);
            let ncc = covariance / (var_a * var_b.max(4.0)).sqrt();
            let weight = sum.n;
            weights += weight;
            result.score += weight * ncc.clamp(0.0, 1.0);
            result.good[index] = ncc >= CELL_MATCH;
            if result.good[index] {
                good += weight;
            }
        }
        if weights > 0.0 {
            result.score /= weights;
            result.matched = good / weights;
        }
        result
    }
}

fn scale_of(motion: &Homography, outline: &[Point]) -> f64 {
    let moved: Vec<Point> = outline.iter().map(|p| motion.apply(*p)).collect();
    (polygon_area(&moved) / polygon_area(outline)).abs().sqrt()
}

fn cell_of(point: Point, width: usize, height: usize) -> Option<usize> {
    let x = (point[0] / width as f64 * CELLS as f64).floor();
    let y = (point[1] / height as f64 * CELLS as f64).floor();
    let valid = |value: f64| (0.0..CELLS as f64).contains(&value);
    (valid(x) && valid(y)).then(|| y as usize * CELLS + x as usize)
}

fn visible_fraction(polygon: &[Point], image: &Gray) -> f64 {
    let low = |axis: usize| polygon.iter().map(|p| p[axis]).fold(f64::MAX, f64::min);
    let high = |axis: usize| polygon.iter().map(|p| p[axis]).fold(f64::MIN, f64::max);
    let (x0, y0, x1, y1) = (low(0), low(1), high(0), high(1));
    let (mut inside, mut visible) = (0.0, 0.0);
    const GRID: usize = 24;
    for row in 0..GRID {
        for column in 0..GRID {
            let x = x0 + (x1 - x0) * (column as f64 + 0.5) / GRID as f64;
            let y = y0 + (y1 - y0) * (row as f64 + 0.5) / GRID as f64;
            if point_in_polygon(polygon, x, y) {
                inside += 1.0;
                if image.contains([x, y]) {
                    visible += 1.0;
                }
            }
        }
    }
    if inside > 0.0 { visible / inside } else { 0.0 }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackRequest {
    pub path: String,
    /// Contorno de la zona en el fotograma inicial, en coordenadas 0–1.
    pub outline: Vec<Point>,
    /// Superficie que se arrastra con la zona, en las mismas coordenadas.
    pub quad: Quad,
    #[serde(default)]
    pub mode: TrackMode,
    pub from_sec: f64,
    /// Si es menor que `from_sec` se sigue hacia atrás.
    pub to_sec: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackOutcome {
    /// En orden cronológico.
    pub samples: Vec<TrackSample>,
    pub stop: TrackStop,
    /// Último instante fiable.
    pub stop_sec: f64,
}

/// Tamaño de análisis: más fino si la zona es pequeña.
fn analysis_size(width: u32, height: u32, outline: &[Point]) -> (usize, usize) {
    let span = |axis: usize, size: u32| {
        let high = outline.iter().map(|p| p[axis]).fold(f64::MIN, f64::max);
        let low = outline.iter().map(|p| p[axis]).fold(f64::MAX, f64::min);
        (high - low) * size as f64
    };
    let long = width.max(height) as f64;
    let zone = span(0, width).max(span(1, height)) / long;
    let target = if zone < 0.12 { 1920.0 } else { 960.0 };
    let scale = (target / long).min(1.0);
    let fit = |size: u32| ((size as f64 * scale / 2.0).round() as usize * 2).max(16);
    (fit(width), fit(height))
}

/// Sigue la zona fotograma a fotograma. `on_sample` recibe cada posición fiable
/// y el avance (0–1).
pub fn track_video(
    request: &TrackRequest,
    cancelled: &dyn Fn() -> bool,
    on_sample: &mut dyn FnMut(&TrackSample, f64),
) -> Result<TrackOutcome> {
    if request.outline.len() < 3
        || request.outline.iter().flatten().any(|v| !v.is_finite())
        || request.quad.iter().any(|v| !v.is_finite())
        || !request.from_sec.is_finite()
        || !request.to_sec.is_finite()
    {
        return Err(Error::Other("La zona de seguimiento no es válida.".to_string()));
    }
    let info = crate::probe::probe_media(&request.path)?;
    let ffmpeg = crate::util::ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let fps = exact_fps(if info.video.fps > 0.0 { info.video.fps } else { 30.0 });
    let (width, height) =
        analysis_size(info.display_width, info.display_height, &request.outline);
    let first = (request.from_sec.max(0.0) * fps).round() as i64;
    let last = (request.to_sec.max(0.0) * fps).round() as i64;
    let backward = last < first;
    let total = (last - first).abs().max(1) as f64;

    let to_pixels = Homography([
        width as f64,
        0.0,
        0.0,
        0.0,
        height as f64,
        0.0,
        0.0,
        0.0,
        1.0,
    ]);
    let to_unit = to_pixels
        .inverse()
        .ok_or_else(|| Error::Other("Tamaño de video inválido.".to_string()))?;
    let outline: Vec<Point> = request.outline.iter().map(|p| to_pixels.apply(*p)).collect();
    let start_quad = to_pixels.map_quad(&request.quad);

    let mut source = FrameSource::new(
        &ffmpeg,
        &request.path,
        fps,
        width,
        height,
        first,
        backward,
    );
    let Some((index, frame)) = source.next_frame()? else {
        return Err(Error::Other(
            "No se pudo leer el fotograma inicial del seguimiento.".to_string(),
        ));
    };
    let first_sec = index as f64 / fps;
    let sample = TrackSample {
        time_sec: first_sec,
        quad: request.quad,
        confidence: 1.0,
        manual: true,
    };
    on_sample(&sample, 0.0);
    let mut samples = vec![sample];
    let Some(mut tracker) = Tracker::new(frame, outline, request.mode) else {
        return Ok(TrackOutcome {
            samples,
            stop: TrackStop::LowTexture,
            stop_sec: first_sec,
        });
    };

    let mut doubtful = 0;
    let mut stop = TrackStop::Completed;
    loop {
        if cancelled() {
            stop = TrackStop::Cancelled;
            break;
        }
        let Some((index, frame)) = source.next_frame()? else {
            break;
        };
        if (backward && index < last) || (!backward && index > last) {
            break;
        }
        let step = tracker.step(frame);
        if step.visible < MIN_VISIBLE {
            stop = TrackStop::OutOfFrame;
            break;
        }
        let quad = step.motion.map_quad(&start_quad);
        if !step.reliable || !quad_is_sane(&quad) {
            doubtful += 1;
            if doubtful > GRACE_FRAMES {
                stop = TrackStop::Lost;
                break;
            }
            continue;
        }
        doubtful = 0;
        let sample = TrackSample {
            time_sec: index as f64 / fps,
            quad: to_unit.map_quad(&quad),
            confidence: step.confidence,
            manual: false,
        };
        on_sample(&sample, ((index - first).abs() as f64 / total).min(1.0));
        samples.push(sample);
    }
    if stop == TrackStop::Completed && doubtful > 0 {
        stop = TrackStop::Lost;
    }
    let stop_sec = samples.last().map_or(first_sec, |sample| sample.time_sec);
    if backward {
        samples.reverse();
    }
    Ok(TrackOutcome {
        samples,
        stop,
        stop_sec,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: usize = 480;
    const H: usize = 270;

    /// Textura suave y reproducible.
    fn texture(x: f64, y: f64, seed: f64) -> f64 {
        let wave = |fx: f64, fy: f64, p: f64| (x * fx + y * fy + p * seed).sin();
        (wave(0.31, 0.07, 1.0)
            + wave(-0.11, 0.37, 2.0)
            + wave(0.19, 0.23, 3.0)
            + wave(0.05, -0.17, 5.0)
            + wave(0.53, 0.41, 7.0))
            / 5.0
    }

    /// Objeto rectangular con textura, movido por `motion`, sobre otro fondo.
    fn scene(motion: &Homography, cover: Option<f64>) -> Gray {
        let back = motion.inverse().unwrap();
        let mut bytes = Vec::with_capacity(W * H);
        for y in 0..H {
            for x in 0..W {
                let (fx, fy) = (x as f64, y as f64);
                let p = back.apply([fx, fy]);
                let object = (150.0..270.0).contains(&p[0]) && (80.0..170.0).contains(&p[1]);
                let covered = cover.is_some_and(|edge| fx < edge);
                let value = if covered {
                    128.0 + 70.0 * texture(fx, fy, 9.0)
                } else if object {
                    128.0 + 110.0 * texture(p[0], p[1], 1.0)
                } else {
                    100.0 + 40.0 * texture(fx * 0.5, fy * 0.5, 4.0)
                };
                bytes.push(value.clamp(0.0, 255.0) as u8);
            }
        }
        Gray::from_bytes(W, H, &bytes)
    }

    const ZONE: [Point; 4] = [[160.0, 90.0], [260.0, 90.0], [260.0, 160.0], [160.0, 160.0]];

    fn similarity(angle: f64, scale: f64, dx: f64, dy: f64) -> Homography {
        let (cx, cy) = (210.0, 125.0);
        let (a, b) = (scale * angle.cos(), scale * angle.sin());
        Homography([
            a,
            -b,
            cx - a * cx + b * cy + dx,
            b,
            a,
            cy - b * cx - a * cy + dy,
            0.0,
            0.0,
            1.0,
        ])
    }

    fn worst_error(mode: TrackMode, frames: usize, motion: impl Fn(f64) -> Homography) -> f64 {
        let start = scene(&Homography::IDENTITY, None);
        let mut tracker = Tracker::new(start, ZONE.to_vec(), mode).unwrap();
        let mut worst = 0.0f64;
        for frame in 1..=frames {
            let truth = motion(frame as f64);
            let step = tracker.step(scene(&truth, None));
            assert!(step.reliable, "perdido en {frame}: {}", step.confidence);
            let error = ZONE
                .iter()
                .map(|p| {
                    let (a, b) = (truth.apply(*p), step.motion.apply(*p));
                    (a[0] - b[0]).hypot(a[1] - b[1])
                })
                .sum::<f64>()
                / 4.0;
            worst = worst.max(error);
        }
        worst
    }

    #[test]
    fn follows_translation_scale_and_rotation() {
        let error = worst_error(TrackMode::Object, 60, |t| {
            similarity(t * 0.01, 1.0 + t * 0.005, t * 2.0, (t * 0.2).sin() * 20.0)
        });
        assert!(error < 1.0, "error {error}");
    }

    #[test]
    fn follows_perspective() {
        let error = worst_error(TrackMode::Surface, 50, |t| {
            let k = t / 50.0;
            let to = [
                160.0 + 10.0 * k,
                90.0 + 12.0 * k,
                260.0 + 30.0 * k,
                90.0 - 8.0 * k,
                260.0 + 25.0 * k,
                160.0 + 14.0 * k,
                160.0 + 12.0 * k,
                160.0 - 6.0 * k,
            ];
            Homography::quad_to_quad(
                &super::super::geometry::quad_from_points(ZONE),
                &to,
            )
            .unwrap()
        });
        assert!(error < 1.0, "error {error}");
    }

    #[test]
    fn follows_fast_motion() {
        let error = worst_error(TrackMode::Object, 12, |t| similarity(0.0, 1.0, t * 14.0, 0.0));
        assert!(error < 1.0, "error {error}");
    }

    #[test]
    fn partial_cover_holds_and_full_cover_is_lost() {
        let start = scene(&Homography::IDENTITY, None);
        let mut tracker = Tracker::new(start, ZONE.to_vec(), TrackMode::Object).unwrap();
        let mut last_reliable = 0.0;
        let mut lost = 0;
        for frame in 1..=50 {
            let edge = 140.0 + frame as f64 * 3.0;
            let step = tracker.step(scene(&Homography::IDENTITY, Some(edge)));
            if step.reliable {
                last_reliable = edge;
                lost = 0;
                let moved = step.motion.apply(ZONE[0]);
                let drift = (moved[0] - 160.0).hypot(moved[1] - 90.0);
                assert!(drift < 1.5, "deriva {drift} con borde {edge}");
            } else {
                lost += 1;
            }
        }
        assert!(last_reliable > 180.0, "se perdió muy pronto: {last_reliable}");
        assert!(lost > GRACE_FRAMES, "no detectó la oclusión");
    }

    #[test]
    fn flat_zone_has_no_texture() {
        let flat = Gray::from_bytes(W, H, &vec![90; W * H]);
        assert!(Tracker::new(flat, ZONE.to_vec(), TrackMode::Object).is_none());
    }
}

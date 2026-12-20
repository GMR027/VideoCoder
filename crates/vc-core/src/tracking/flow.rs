//! Puntos con textura y flujo óptico Lucas-Kanade piramidal.

use super::geometry::{Homography, Point, point_in_polygon};

#[derive(Debug, Clone)]
pub struct Gray {
    pub width: usize,
    pub height: usize,
    pub data: Vec<f32>,
}

impl Gray {
    pub fn from_bytes(width: usize, height: usize, bytes: &[u8]) -> Self {
        Self {
            width,
            height,
            data: bytes.iter().map(|&value| value as f32).collect(),
        }
    }

    #[inline]
    pub fn at(&self, x: isize, y: isize) -> f32 {
        let x = x.clamp(0, self.width as isize - 1) as usize;
        let y = y.clamp(0, self.height as isize - 1) as usize;
        self.data[y * self.width + x]
    }

    #[inline]
    pub fn sample(&self, x: f32, y: f32) -> f32 {
        let (fx, fy) = (x.floor(), y.floor());
        let (ax, ay) = (x - fx, y - fy);
        let (ix, iy) = (fx as isize, fy as isize);
        let (a, b, c, d) = if ix >= 0
            && iy >= 0
            && ix + 1 < self.width as isize
            && iy + 1 < self.height as isize
        {
            let row = iy as usize * self.width + ix as usize;
            (
                self.data[row],
                self.data[row + 1],
                self.data[row + self.width],
                self.data[row + self.width + 1],
            )
        } else {
            (
                self.at(ix, iy),
                self.at(ix + 1, iy),
                self.at(ix, iy + 1),
                self.at(ix + 1, iy + 1),
            )
        };
        let top = a + (b - a) * ax;
        let bottom = c + (d - c) * ax;
        top + (bottom - top) * ay
    }

    pub fn contains(&self, point: Point) -> bool {
        point[0] >= 0.0
            && point[1] >= 0.0
            && point[0] <= (self.width - 1) as f64
            && point[1] <= (self.height - 1) as f64
    }

    fn half(&self) -> Self {
        let width = (self.width / 2).max(1);
        let height = (self.height / 2).max(1);
        let mut data = Vec::with_capacity(width * height);
        for y in 0..height as isize {
            for x in 0..width as isize {
                let (sx, sy) = (x * 2, y * 2);
                data.push(
                    (self.at(sx, sy)
                        + self.at(sx + 1, sy)
                        + self.at(sx, sy + 1)
                        + self.at(sx + 1, sy + 1))
                        / 4.0,
                );
            }
        }
        Self {
            width,
            height,
            data,
        }
    }

    /// Recoloca la imagen: cada píxel de salida lee en `map(x, y)`.
    pub fn warped(&self, width: usize, height: usize, map: &Homography) -> Self {
        let mut data = Vec::with_capacity(width * height);
        for y in 0..height {
            for x in 0..width {
                let point = map.apply([x as f64, y as f64]);
                data.push(self.sample(point[0] as f32, point[1] as f32));
            }
        }
        Self {
            width,
            height,
            data,
        }
    }
}

pub struct Pyramid {
    pub levels: Vec<Gray>,
}

impl Pyramid {
    pub fn new(image: Gray, max_levels: usize) -> Self {
        let mut levels = vec![image];
        while levels.len() < max_levels {
            let last = &levels[levels.len() - 1];
            if last.width.min(last.height) < 32 {
                break;
            }
            let next = last.half();
            levels.push(next);
        }
        Self { levels }
    }

    pub fn base(&self) -> &Gray {
        &self.levels[0]
    }
}

const FEATURE_WINDOW: isize = 3;
/// Textura mínima de un punto a escala original.
pub const MIN_EIGEN: f32 = 12.0;

/// Esquinas Shi-Tomasi dentro del polígono, repartidas en una cuadrícula para
/// que un detalle muy marcado no acapare todos los puntos.
pub fn find_features(
    image: &Gray,
    polygon: &[Point],
    per_side: usize,
    min_score: f32,
    accept: impl Fn(Point) -> bool,
) -> Vec<Point> {
    if polygon.len() < 3 {
        return Vec::new();
    }
    let bounds = |axis: usize, limit: usize| {
        let low = polygon.iter().map(|p| p[axis]).fold(f64::MAX, f64::min);
        let high = polygon.iter().map(|p| p[axis]).fold(f64::MIN, f64::max);
        (
            (low.floor() as isize).clamp(1, limit as isize - 2),
            (high.ceil() as isize).clamp(1, limit as isize - 2),
        )
    };
    if image.width < 8 || image.height < 8 {
        return Vec::new();
    }
    let (x0, x1) = bounds(0, image.width);
    let (y0, y1) = bounds(1, image.height);
    let cell = |length: isize| ((length as usize / per_side).max(4)) as isize;
    let (cell_w, cell_h) = (cell(x1 - x0 + 1), cell(y1 - y0 + 1));
    // En zonas grandes basta con mirar un píxel de cada dos o más.
    let stride = (cell_w.min(cell_h) / 10).clamp(1, 4) as usize;

    let mut candidates: Vec<(f32, Point)> = Vec::new();
    let mut cy = y0;
    while cy <= y1 {
        let mut cx = x0;
        while cx <= x1 {
            let mut best: Option<(f32, Point)> = None;
            for y in (cy..(cy + cell_h).min(y1 + 1)).step_by(stride) {
                for x in (cx..(cx + cell_w).min(x1 + 1)).step_by(stride) {
                    let point = [x as f64, y as f64];
                    if !point_in_polygon(polygon, point[0], point[1]) {
                        continue;
                    }
                    let score = min_eigen(image, x, y);
                    if score > min_score && best.is_none_or(|(value, _)| score > value) {
                        best = Some((score, point));
                    }
                }
            }
            if let Some(found) = best
                && accept(found.1)
            {
                candidates.push(found);
            }
            cx += cell_w;
        }
        cy += cell_h;
    }
    let strongest = candidates.iter().map(|c| c.0).fold(0.0, f32::max);
    candidates
        .into_iter()
        .filter(|candidate| candidate.0 >= strongest * 0.005)
        .map(|candidate| candidate.1)
        .collect()
}

fn min_eigen(image: &Gray, x: isize, y: isize) -> f32 {
    let (mut xx, mut xy, mut yy) = (0.0f32, 0.0f32, 0.0f32);
    for wy in -FEATURE_WINDOW..=FEATURE_WINDOW {
        for wx in -FEATURE_WINDOW..=FEATURE_WINDOW {
            let gx = (image.at(x + wx + 1, y + wy) - image.at(x + wx - 1, y + wy)) * 0.5;
            let gy = (image.at(x + wx, y + wy + 1) - image.at(x + wx, y + wy - 1)) * 0.5;
            xx += gx * gx;
            xy += gx * gy;
            yy += gy * gy;
        }
    }
    let count = ((2 * FEATURE_WINDOW + 1) * (2 * FEATURE_WINDOW + 1)) as f32;
    let (xx, xy, yy) = (xx / count, xy / count, yy / count);
    (xx + yy) * 0.5 - (((xx - yy) * 0.5).powi(2) + xy * xy).sqrt()
}

const LK_RADIUS: isize = 7;
const LK_SIDE: usize = 2 * LK_RADIUS as usize + 1;
const LK_SIZE: usize = LK_SIDE * LK_SIDE;
const LK_OUTER: usize = LK_SIDE + 2;
/// Hilos para seguir puntos; deja libre el resto para FFmpeg y la interfaz.
const THREADS: usize = 4;
const LK_ITERATIONS: usize = 15;

/// Sigue un punto de `from` a `to`, empezando en `guess`.
fn track_point(from: &Pyramid, to: &Pyramid, point: Point, guess: Point) -> Option<Point> {
    let levels = from.levels.len().min(to.levels.len());
    let top = levels - 1;
    // Centro de píxel: al reducir a la mitad, x → (x + 0,5) / 2 − 0,5.
    let down = |value: f64, level: usize| (value + 0.5) / (1 << level) as f64 - 0.5;
    let mut dx = (guess[0] - point[0]) as f32 / (1 << top) as f32;
    let mut dy = (guess[1] - point[1]) as f32 / (1 << top) as f32;
    for level in (0..levels).rev() {
        let (a, b) = (&from.levels[level], &to.levels[level]);
        let px = down(point[0], level) as f32;
        let py = down(point[1], level) as f32;
        // Ventana con un borde extra: los gradientes salen de ella sin volver
        // a interpolar la imagen.
        let mut window = [0f32; LK_OUTER * LK_OUTER];
        for (index, value) in window.iter_mut().enumerate() {
            *value = a.sample(
                px + (index % LK_OUTER) as f32 - (LK_RADIUS + 1) as f32,
                py + (index / LK_OUTER) as f32 - (LK_RADIUS + 1) as f32,
            );
        }
        let mut values = [0f32; LK_SIZE];
        let mut grads = [(0f32, 0f32); LK_SIZE];
        let (mut xx, mut xy, mut yy) = (0f32, 0f32, 0f32);
        for index in 0..LK_SIZE {
            let center =
                (index / LK_SIDE + 1) * LK_OUTER + index % LK_SIDE + 1;
            let gx = (window[center + 1] - window[center - 1]) * 0.5;
            let gy = (window[center + LK_OUTER] - window[center - LK_OUTER]) * 0.5;
            values[index] = window[center];
            grads[index] = (gx, gy);
            xx += gx * gx;
            xy += gx * gy;
            yy += gy * gy;
        }
        let det = xx * yy - xy * xy;
        if det > 1e-3 * LK_SIZE as f32 {
            for _ in 0..LK_ITERATIONS {
                let mut moved = [0f32; LK_SIZE];
                let mut mean = 0f32;
                let mut index = 0;
                for wy in -LK_RADIUS..=LK_RADIUS {
                    for wx in -LK_RADIUS..=LK_RADIUS {
                        let value =
                            values[index] - b.sample(px + wx as f32 + dx, py + wy as f32 + dy);
                        moved[index] = value;
                        mean += value;
                        index += 1;
                    }
                }
                // Restar la media absorbe cambios de exposición.
                mean /= LK_SIZE as f32;
                let (mut bx, mut by) = (0f32, 0f32);
                for (value, (gx, gy)) in moved.iter().zip(&grads) {
                    bx += (value - mean) * gx;
                    by += (value - mean) * gy;
                }
                let sx = (yy * bx - xy * by) / det;
                let sy = (xx * by - xy * bx) / det;
                dx += sx;
                dy += sy;
                if sx * sx + sy * sy < 1e-4 {
                    break;
                }
            }
        } else if level == 0 {
            return None;
        }
        if level > 0 {
            dx *= 2.0;
            dy *= 2.0;
        }
    }
    let result = [point[0] + dx as f64, point[1] + dy as f64];
    (result[0].is_finite() && result[1].is_finite() && to.base().contains(result))
        .then_some(result)
}

/// Parejas fiables: solo las que al volver caen donde empezaron.
pub fn track_points(
    from: &Pyramid,
    to: &Pyramid,
    points: &[Point],
    predict: &Homography,
    max_error: f64,
) -> Vec<(Point, Point)> {
    let follow = |chunk: &[Point]| -> Vec<(Point, Point)> {
        chunk
            .iter()
            .filter_map(|&point| {
                let found = track_point(from, to, point, predict.apply(point))?;
                let back = track_point(to, from, found, point)?;
                ((back[0] - point[0]).hypot(back[1] - point[1]) <= max_error)
                    .then_some((point, found))
            })
            .collect()
    };
    if points.len() < 24 {
        return follow(points);
    }
    // El orden se conserva, así que el resultado no depende de los hilos.
    std::thread::scope(|scope| {
        let workers: Vec<_> = points
            .chunks(points.len().div_ceil(THREADS))
            .map(|chunk| scope.spawn(|| follow(chunk)))
            .collect();
        workers
            .into_iter()
            .flat_map(|worker| worker.join().unwrap_or_default())
            .collect()
    })
}

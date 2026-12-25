use crate::error::{Error, Result};
use crate::vision::{Track, VisionFrame, VisionKind, link};
use crate::util::ffmpeg_bin;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

pub const REFRAME_FPS: f64 = 2.0;
pub const REFRAME_FRAME_WIDTH: usize = 160;
pub const REFRAME_FRAME_HEIGHT: usize = 90;
const FRAME_SIZE: usize = REFRAME_FRAME_WIDTH * REFRAME_FRAME_HEIGHT * 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReframeSample {
    /// Segundos relativos al inicio del rango analizado.
    pub time_sec: f64,
    /// Centro horizontal estimado del sujeto (0 = izquierda, 1 = derecha).
    pub center_x: f64,
    /// Centro vertical estimado del sujeto (0 = arriba, 1 = abajo).
    pub center_y: f64,
    pub confidence: f64,
    /// Primer punto de una toma nueva: el encuadre salta en vez de deslizarse.
    #[serde(default)]
    pub cut: bool,
}

/// Parte de la imagen que cabe en el encuadre, por eje (0–1].
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct ReframeView {
    pub x: f64,
    pub y: f64,
}

/// Cuántos puntos admite un clip (igual que los keyframes del Editor).
const MAX_POINTS: usize = 220;
/// El sujeto se mueve este tanto del encuadre antes de que la cámara reaccione.
const DEAD_ZONE: f64 = 0.12;
const SMOOTH_SEC: f64 = 0.5;
/// Error admitido al quitar puntos, en partes del encuadre.
const POINT_TOLERANCE: f64 = 0.01;
/// Ausencia del sujeto principal antes de pasar a otra persona.
const SWITCH_SEC: f64 = 1.0;
const PLAN_FPS: f64 = 10.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReframeAnalysis {
    pub duration_sec: f64,
    pub samples: Vec<ReframeSample>,
}

/// Extrae fotogramas pequeños a 2 fps para analizar el sujeto sin decodificar
/// el video a resolución completa.
pub fn build_reframe_args(path: &str, start_sec: f64, duration_sec: f64) -> Vec<String> {
    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into()];
    if start_sec.is_finite() && start_sec > 0.0 {
        args.extend(["-ss".into(), format!("{start_sec:.3}")]);
    }
    if duration_sec.is_finite() && duration_sec > 0.0 {
        args.extend(["-t".into(), format!("{duration_sec:.3}")]);
    }
    args.extend([
        "-i".into(),
        path.to_string(),
        "-an".into(),
        "-vf".into(),
        format!(
            "fps={REFRAME_FPS},scale={REFRAME_FRAME_WIDTH}:{REFRAME_FRAME_HEIGHT}:flags=fast_bilinear"
        ),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgb24".into(),
        "pipe:1".into(),
    ]);
    args
}

/// Posiciones del sujeto por piel, bordes y movimiento, toma a toma.
/// `cuts` y los tiempos devueltos son relativos a `start_sec`.
pub fn analyze_reframe(
    path: &str,
    start_sec: f64,
    duration_sec: f64,
    cuts: &[f64],
) -> Result<ReframeAnalysis> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let ffmpeg = ffmpeg_bin().ok_or(Error::FfmpegNotFound)?;
    let args = build_reframe_args(path, start_sec, duration_sec);
    let output = Command::new(ffmpeg)
        .args(&args)
        .output()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;
    if !output.status.success() {
        return Err(Error::EncodeFailed(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    let bytes = output.stdout;
    if bytes.len() < FRAME_SIZE {
        return Err(Error::Other(
            "No se pudieron extraer fotogramas para el auto-reframe.".to_string(),
        ));
    }
    let frames = bytes.len() / FRAME_SIZE;
    let actual_duration = if duration_sec.is_finite() && duration_sec > 0.0 {
        duration_sec
    } else {
        frames as f64 / REFRAME_FPS
    };
    let mut samples = Vec::new();
    for (from, to) in shots(cuts, actual_duration) {
        // Cada toma por separado: el suavizado no arrastra la anterior.
        let first = ((from * REFRAME_FPS).ceil() as usize).min(frames);
        let last = ((to * REFRAME_FPS).ceil() as usize).clamp(first, frames);
        samples.extend(
            analyze_rgb_frames(&bytes[first * FRAME_SIZE..last * FRAME_SIZE])
                .into_iter()
                .map(|sample| ReframeSample {
                    time_sec: sample.time_sec + first as f64 / REFRAME_FPS,
                    ..sample
                }),
        );
    }
    Ok(ReframeAnalysis {
        duration_sec: actual_duration,
        samples,
    })
}

/// Heurística local y sin modelos externos: prioriza tonos de piel y, si no
/// aparecen, usa energía de bordes y movimiento entre fotogramas.
pub fn analyze_rgb_frames(bytes: &[u8]) -> Vec<ReframeSample> {
    let width = REFRAME_FRAME_WIDTH;
    let height = REFRAME_FRAME_HEIGHT;
    let frame_pixels = width * height;
    let frame_count = bytes.len() / FRAME_SIZE;
    if frame_count == 0 {
        return Vec::new();
    }

    let mut previous_luma: Option<Vec<f32>> = None;
    let mut smoothed = (0.5, 0.5, 0.0);
    let mut samples = Vec::with_capacity(frame_count);

    for frame_index in 0..frame_count {
        let frame = &bytes[frame_index * FRAME_SIZE..(frame_index + 1) * FRAME_SIZE];
        let mut luma = vec![0f32; frame_pixels];
        let mut skin_columns = vec![0f32; width];
        let mut skin_rows = vec![0f32; height];
        let mut skin_total = 0.0f32;

        for y in 0..height {
            for x in 0..width {
                let offset = (y * width + x) * 3;
                let r = frame[offset] as f32;
                let g = frame[offset + 1] as f32;
                let b = frame[offset + 2] as f32;
                luma[y * width + x] = 0.299 * r + 0.587 * g + 0.114 * b;

                let max_channel = r.max(g).max(b);
                let min_channel = r.min(g).min(b);
                let sum = (r + g + b).max(1.0);
                let rgb_rule = r > 95.0
                    && g > 40.0
                    && b > 20.0
                    && (max_channel - min_channel) > 15.0
                    && (r - g).abs() > 15.0
                    && r > g
                    && r > b;
                let norm_rule = {
                    let rn = r / sum;
                    let gn = g / sum;
                    rn > 0.34 && rn < 0.58 && gn > 0.24 && gn < 0.42 && (rn - gn) > 0.04
                };
                if rgb_rule || norm_rule {
                    skin_columns[x] += 1.0;
                    skin_rows[y] += 1.0;
                    skin_total += 1.0;
                }
            }
        }

        let (raw_x, raw_y, confidence) = if skin_total >= 8.0 {
            let weighted_x: f32 = skin_columns
                .iter()
                .enumerate()
                .map(|(x, weight)| (x as f32 + 0.5) * weight)
                .sum();
            let weighted_y: f32 = skin_rows
                .iter()
                .enumerate()
                .map(|(y, weight)| (y as f32 + 0.5) * weight)
                .sum();
            (
                weighted_x / (skin_total * width as f32),
                weighted_y / (skin_total * height as f32),
                (skin_total / (frame_pixels as f32 * 0.03)).clamp(0.25, 1.0),
            )
        } else {
            let mut column_weights = vec![0f32; width];
            let mut row_weights = vec![0f32; height];
            for y in 0..height {
                for x in 0..width {
                    let index = y * width + x;
                    let value = luma[index];
                    let mut weight = 0f32;
                    if x + 1 < width {
                        weight += (value - luma[index + 1]).abs() / 255.0;
                    }
                    if y + 1 < height {
                        weight += (value - luma[index + width]).abs() / 255.0;
                    }
                    if let Some(previous) = &previous_luma {
                        weight += (value - previous[index]).abs() / 255.0 * 2.0;
                    }
                    column_weights[x] += weight;
                    row_weights[y] += weight;
                }
            }
            let total: f32 = column_weights.iter().sum();
            if total > 2.0 {
                let weighted_x: f32 = column_weights
                    .iter()
                    .enumerate()
                    .map(|(x, weight)| (x as f32 + 0.5) * weight)
                    .sum();
                let weighted_y: f32 = row_weights
                    .iter()
                    .enumerate()
                    .map(|(y, weight)| (y as f32 + 0.5) * weight)
                    .sum();
                let row_total: f32 = row_weights.iter().sum::<f32>().max(0.001);
                (
                    weighted_x / (total * width as f32),
                    weighted_y / (row_total * height as f32),
                    (total / (frame_pixels as f32 * 0.02)).clamp(0.05, 0.7),
                )
            } else {
                (0.5, 0.5, 0.0)
            }
        };

        let alpha = if confidence > 0.05 { 0.45 } else { 0.18 };
        smoothed.0 += (raw_x.clamp(0.0, 1.0) - smoothed.0) * alpha;
        smoothed.1 += (raw_y.clamp(0.0, 1.0) - smoothed.1) * alpha;
        smoothed.2 += (confidence - smoothed.2) * 0.4;
        samples.push(ReframeSample {
            time_sec: frame_index as f64 / REFRAME_FPS,
            center_x: smoothed.0.clamp(0.0, 1.0) as f64,
            center_y: smoothed.1.clamp(0.0, 1.0) as f64,
            confidence: smoothed.2.clamp(0.0, 1.0) as f64,
            cut: false,
        });
        previous_luma = Some(luma);
    }

    samples
}

/// Tomas `(inicio, fin)` que dejan los cortes.
fn shots(cuts: &[f64], duration_sec: f64) -> Vec<(f64, f64)> {
    let mut edges = vec![0.0];
    for cut in cuts {
        if *cut > edges[edges.len() - 1] + 0.05 && *cut < duration_sec - 0.05 {
            edges.push(*cut);
        }
    }
    edges.push(duration_sec);
    edges.windows(2).map(|pair| (pair[0], pair[1])).collect()
}

/// Posición de una cara en un instante, entre dos detecciones.
fn position(track: &Track, time_sec: f64) -> Option<(f64, f64)> {
    let next = track.hits.partition_point(|hit| hit.0 <= time_sec);
    if next == 0 {
        return None;
    }
    let (start, from) = track.hits[next - 1];
    let Some((end, to)) = track.hits.get(next) else {
        return (time_sec - start < 0.01).then(|| from.center());
    };
    let t = (time_sec - start) / (end - start).max(1e-6);
    let ((ax, ay), (bx, by)) = (from.center(), to.center());
    Some((ax + (bx - ax) * t, ay + (by - ay) * t))
}

/// Posición del sujeto en cada instante de una toma; `None` si no se ve.
fn follow_subject(tracks: &[Track], times: &[f64]) -> Vec<Option<(f64, f64)>> {
    // Manda quien más tiempo sale y más grande se ve en la toma.
    let weight = |track: &Track| -> f64 {
        track.hits.iter().map(|(_, area)| area.area().sqrt() * area.score).sum()
    };
    let mut order: Vec<&Track> = tracks.iter().collect();
    order.sort_by(|left, right| weight(right).total_cmp(&weight(left)));
    let Some(main) = order.first().copied() else {
        return vec![None; times.len()];
    };
    let (first, last) = (main.hits[0].0, main.hits[main.hits.len() - 1].0);
    let mut current: Option<usize> = None;
    times
        .iter()
        .map(|time| {
            if let Some(found) = position(main, *time) {
                current = None;
                return Some(found);
            }
            if *time > first - SWITCH_SEC && *time < last + SWITCH_SEC {
                return None;
            }
            if let Some(found) = current.and_then(|index| position(order[index], *time)) {
                return Some(found);
            }
            current = (1..order.len()).find(|index| position(order[*index], *time).is_some());
            current.and_then(|index| position(order[index], *time))
        })
        .collect()
}

/// Rellena los huecos: se mantiene la última posición conocida.
fn fill(values: &[Option<(f64, f64)>]) -> Vec<(f64, f64)> {
    let mut held = values.iter().flatten().next().copied().unwrap_or((0.5, 0.5));
    values
        .iter()
        .map(|value| {
            held = value.unwrap_or(held);
            held
        })
        .collect()
}

/// Mueve la cámara lo justo y sin brusquedades en un eje.
fn steady(values: &[f64], view: f64) -> Vec<f64> {
    if view >= 0.999 {
        return vec![0.5; values.len()];
    }
    let (low, high) = (view * 0.5, 1.0 - view * 0.5);
    let zone = view * DEAD_ZONE;
    let mut camera = values.first().copied().unwrap_or(0.5).clamp(low, high);
    let lazy: Vec<f64> = values
        .iter()
        .map(|value| {
            camera = camera.clamp(value - zone, value + zone).clamp(low, high);
            camera
        })
        .collect();
    let sigma = SMOOTH_SEC * PLAN_FPS;
    let reach = (sigma * 3.0).ceil() as usize;
    (0..lazy.len())
        .map(|index| {
            let (mut sum, mut weights) = (0.0, 0.0);
            let last = (index + reach).min(lazy.len() - 1);
            for (other, value) in lazy.iter().enumerate().take(last + 1).skip(index.saturating_sub(reach)) {
                let distance = (other as f64 - index as f64) / sigma;
                let weight = (-0.5 * distance * distance).exp();
                sum += value * weight;
                weights += weight;
            }
            sum / weights
        })
        .collect()
}

/// Punto que peor reproduce la línea recta entre dos puntos, y su error en
/// partes del encuadre.
fn worst_between(path: &[ReframeSample], start: usize, end: usize, view: ReframeView) -> (f64, usize) {
    let (a, b) = (&path[start], &path[end]);
    let mut worst = (0.0, start);
    for (index, point) in path.iter().enumerate().take(end).skip(start + 1) {
        let t = (point.time_sec - a.time_sec) / (b.time_sec - a.time_sec).max(1e-9);
        let x = a.center_x + (b.center_x - a.center_x) * t - point.center_x;
        let y = a.center_y + (b.center_y - a.center_y) * t - point.center_y;
        let error = (x.abs() / view.x.max(1e-3)).max(y.abs() / view.y.max(1e-3));
        if error > worst.0 {
            worst = (error, index);
        }
    }
    worst
}

/// Quita los puntos que una línea recta ya reproduce. Si no caben todos, se
/// quedan los que más importan.
fn reduce(paths: &[Vec<ReframeSample>], view: ReframeView) -> Vec<ReframeSample> {
    let mut keep: Vec<Vec<bool>> = paths.iter().map(|path| vec![false; path.len()]).collect();
    // (error, toma, inicio, punto, fin)
    let mut pending = Vec::new();
    let mut count = 0;
    for (shot, path) in paths.iter().enumerate() {
        let end = path.len() - 1;
        keep[shot][0] = true;
        keep[shot][end] = true;
        count += 2;
        let (error, middle) = worst_between(path, 0, end, view);
        pending.push((error, shot, 0, middle, end));
    }
    while count < MAX_POINTS {
        let Some(best) = (0..pending.len()).max_by(|a, b| pending[*a].0.total_cmp(&pending[*b].0))
        else {
            break;
        };
        let (error, shot, start, middle, end) = pending.swap_remove(best);
        if error <= POINT_TOLERANCE {
            break;
        }
        keep[shot][middle] = true;
        count += 1;
        for (from, to) in [(start, middle), (middle, end)] {
            let (error, index) = worst_between(&paths[shot], from, to, view);
            pending.push((error, shot, from, index, to));
        }
    }
    paths
        .iter()
        .zip(keep)
        .flat_map(|(path, keep)| path.iter().zip(keep).filter(|(_, keep)| *keep).map(|(p, _)| p.clone()))
        .collect()
}

/// `true` si alguna toma no tiene caras y hace falta `analyze_reframe`.
pub fn needs_fallback(faces: &[VisionFrame], start_sec: f64, cuts: &[f64], duration_sec: f64) -> bool {
    shots(cuts, duration_sec).into_iter().any(|(from, to)| {
        !faces.iter().any(|frame| {
            (from..to).contains(&(frame.time_sec - start_sec)) && !frame.boxes.is_empty()
        })
    })
}

/// Recorrido del encuadre. Las tomas con caras siguen a la persona principal;
/// las demás usan `fallback`. Todos los tiempos son relativos al tramo, salvo
/// los de `faces`, que son del archivo.
pub fn plan_reframe(
    faces: &[VisionFrame],
    start_sec: f64,
    fallback: &[ReframeSample],
    cuts: &[f64],
    duration_sec: f64,
    view: ReframeView,
) -> ReframeAnalysis {
    let mut paths: Vec<Vec<ReframeSample>> = Vec::new();
    for (from, to) in shots(cuts, duration_sec) {
        let steps = ((to - from) * PLAN_FPS).ceil().max(1.0) as usize;
        let times: Vec<f64> = (0..=steps)
            .map(|step| from + (to - from) * step as f64 / steps as f64)
            .collect();
        let inside: Vec<VisionFrame> = faces
            .iter()
            .filter(|frame| (from..to).contains(&(frame.time_sec - start_sec)))
            .map(|frame| VisionFrame {
                time_sec: frame.time_sec - start_sec,
                boxes: frame
                    .boxes
                    .iter()
                    .filter(|area| area.kind == VisionKind::Face)
                    .copied()
                    .collect(),
            })
            .collect();
        let tracks = link(&inside);
        let subject = if tracks.is_empty() {
            let known: Vec<&ReframeSample> = fallback
                .iter()
                .filter(|sample| (from..to).contains(&sample.time_sec))
                .collect();
            times
                .iter()
                .map(|time| {
                    let next = known.partition_point(|sample| sample.time_sec <= *time);
                    known
                        .get(next.saturating_sub(1))
                        .map(|sample| (sample.center_x, sample.center_y))
                })
                .collect()
        } else {
            follow_subject(&tracks, &times)
        };
        let subject = fill(&subject);
        let xs = steady(&subject.iter().map(|point| point.0).collect::<Vec<_>>(), view.x);
        let ys = steady(&subject.iter().map(|point| point.1).collect::<Vec<_>>(), view.y);
        paths.push(
            times
                .iter()
                .enumerate()
                .map(|(index, time)| ReframeSample {
                    time_sec: *time,
                    center_x: xs[index],
                    center_y: ys[index],
                    confidence: if tracks.is_empty() { 0.4 } else { 0.9 },
                    cut: index == 0 && !paths.is_empty(),
                })
                .collect(),
        );
    }
    ReframeAnalysis {
        duration_sec,
        samples: reduce(&paths, view),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame_with_block(block_center_x: usize, width: usize, height: usize) -> Vec<u8> {
        let mut frame = vec![30u8; width * height * 3];
        let block_w = 18;
        let block_h = 36;
        let start_x = block_center_x.saturating_sub(block_w / 2);
        let start_y = (height - block_h) / 2;
        for y in start_y..(start_y + block_h).min(height) {
            for x in start_x..(start_x + block_w).min(width) {
                let offset = (y * width + x) * 3;
                frame[offset] = 200;
                frame[offset + 1] = 140;
                frame[offset + 2] = 110;
            }
        }
        frame
    }

    #[test]
    fn args_extraen_fotogramas_pequenos() {
        let args = build_reframe_args("/tmp/video.mp4", 1.5, 4.0);
        assert!(args.windows(2).any(|pair| pair == ["-ss", "1.500"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "4.000"]));
        assert!(args.iter().any(|arg| arg.contains("fps=2")));
        assert!(args.iter().any(|arg| arg.contains("scale=160:90")));
        assert!(args.iter().any(|arg| arg == "rawvideo"));
        assert!(args.iter().any(|arg| arg == "rgb24"));
    }

    #[test]
    fn sigue_un_bloque_de_piel_en_movimiento() {
        let mut bytes = Vec::new();
        for center in [30usize, 50, 80, 110, 130] {
            bytes.extend_from_slice(&frame_with_block(
                center,
                REFRAME_FRAME_WIDTH,
                REFRAME_FRAME_HEIGHT,
            ));
        }
        let samples = analyze_rgb_frames(&bytes);
        assert_eq!(samples.len(), 5);
        assert!(samples.iter().all(|sample| sample.confidence > 0.2));
        let first = samples.first().unwrap().center_x;
        let last = samples.last().unwrap().center_x;
        assert!(last > first + 0.25, "first={first} last={last}");
        for sample in &samples {
            assert!((0.0..=1.0).contains(&sample.center_x));
        }
    }

    use crate::vision::VisionBox;

    const VIEW: ReframeView = ReframeView { x: 0.3164, y: 1.0 };

    fn face(x: f64, size: f64) -> VisionBox {
        VisionBox {
            kind: VisionKind::Face,
            x: x - size * 0.5,
            y: 0.3,
            w: size,
            h: size * 1.8,
            score: 0.9,
        }
    }

    fn frames(count: usize, boxes: impl Fn(f64) -> Vec<VisionBox>) -> Vec<VisionFrame> {
        (0..count)
            .map(|index| VisionFrame {
                time_sec: 20.0 + index as f64 / 4.0,
                boxes: boxes(index as f64 / 4.0),
            })
            .collect()
    }

    /// Centro horizontal en un instante, como lo interpola el Editor.
    fn at(analysis: &ReframeAnalysis, time: f64) -> f64 {
        let samples = &analysis.samples;
        let next = samples.partition_point(|sample| sample.time_sec <= time);
        let a = &samples[next.max(1) - 1];
        let Some(b) = samples.get(next).filter(|b| !b.cut) else {
            return a.center_x;
        };
        a.center_x + (b.center_x - a.center_x) * (time - a.time_sec) / (b.time_sec - a.time_sec)
    }

    #[test]
    fn mantiene_a_la_misma_persona_aunque_otra_crezca() {
        // La segunda persona es más grande solo a ratos: antes la cámara saltaba.
        let found = frames(40, |time| {
            let other = if (time as usize).is_multiple_of(2) { 0.12 } else { 0.07 };
            vec![face(0.25, 0.11), face(0.8, other)]
        });
        let plan = plan_reframe(&found, 20.0, &[], &[], 10.0, VIEW);
        assert!(plan.samples.iter().all(|sample| (sample.center_x - 0.25).abs() < 0.01));
        assert_eq!(plan.samples.len(), 2);
    }

    #[test]
    fn el_temblor_no_mueve_la_camara_y_el_paseo_si() {
        let shaky = frames(40, |time| vec![face(0.5 + 0.02 * (time * 9.0).sin(), 0.1)]);
        let plan = plan_reframe(&shaky, 20.0, &[], &[], 10.0, VIEW);
        assert_eq!(plan.samples.len(), 2);

        let walk = frames(40, |time| vec![face(0.2 + 0.06 * time, 0.1)]);
        let plan = plan_reframe(&walk, 20.0, &[], &[], 10.0, VIEW);
        for step in 0..=95 {
            let time = step as f64 / 10.0;
            let center = (0.2 + 0.06 * time).clamp(0.16, 0.84);
            // El sujeto nunca se sale del encuadre ni se acerca a su borde.
            assert!((at(&plan, time) - center).abs() < VIEW.x * 0.2, "{time}");
        }
        // Sin tirones: la velocidad cambia poco entre décimas de segundo.
        let speeds: Vec<f64> = (0..98)
            .map(|step| at(&plan, (step + 1) as f64 / 10.0) - at(&plan, step as f64 / 10.0))
            .collect();
        assert!(speeds.windows(2).all(|pair| (pair[1] - pair[0]).abs() < 0.004));
    }

    #[test]
    fn un_corte_salta_sin_barrido() {
        let found = frames(32, |time| vec![face(if time < 4.0 { 0.2 } else { 0.8 }, 0.1)]);
        let plan = plan_reframe(&found, 20.0, &[], &[4.0], 8.0, VIEW);
        assert!((at(&plan, 3.99) - 0.2).abs() < 0.01);
        assert!((at(&plan, 4.0) - 0.8).abs() < 0.01);
        assert_eq!(plan.samples.iter().filter(|sample| sample.cut).count(), 1);
    }

    #[test]
    fn una_toma_sin_caras_usa_la_heuristica() {
        let found = frames(32, |time| if time < 4.0 { vec![face(0.3, 0.1)] } else { vec![] });
        let fallback: Vec<ReframeSample> = (0..16)
            .map(|index| ReframeSample {
                time_sec: index as f64 / 2.0,
                center_x: 0.7,
                center_y: 0.5,
                confidence: 0.5,
                cut: false,
            })
            .collect();
        let plan = plan_reframe(&found, 20.0, &fallback, &[4.0], 8.0, VIEW);
        assert!((at(&plan, 1.0) - 0.3).abs() < 0.01);
        assert!((at(&plan, 6.0) - 0.7).abs() < 0.01);
    }

    #[test]
    fn un_clip_largo_no_pasa_del_maximo_de_puntos() {
        let found = frames(2400, |time| vec![face(0.5 + 0.3 * (time * 1.3).sin(), 0.1)]);
        let plan = plan_reframe(&found, 20.0, &[], &[], 600.0, VIEW);
        assert_eq!(plan.samples.len(), MAX_POINTS);
    }

    #[test]
    fn sin_sujeto_claro_cae_al_centro() {
        let dark_frame = vec![20u8; FRAME_SIZE];
        let bytes: Vec<u8> = (0..3).flat_map(|_| dark_frame.clone()).collect();
        let samples = analyze_rgb_frames(&bytes);
        assert_eq!(samples.len(), 3);
        let last = samples.last().unwrap();
        assert!((last.center_x - 0.5).abs() < 0.05);
        assert!((last.center_y - 0.5).abs() < 0.05);
    }
}

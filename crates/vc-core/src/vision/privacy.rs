//! De detecciones sueltas a zonas que cubren cada cara o matrícula.
//!
//! La detección falla a ratos (perfil, desenfoque, una mano delante). Entre dos
//! detecciones y en los extremos se usa el seguimiento propio; donde tampoco
//! llega, la zona se mantiene un momento y el tramo se marca como dudoso.

use super::{VisionBox, VisionFrame, VisionKind};
use crate::tracking::TrackSample;
use serde::Serialize;

/// Hueco máximo entre detecciones de la misma cara.
const MAX_GAP_SEC: f64 = 1.5;
/// Hasta dónde se sigue antes de la primera y después de la última detección.
const EXTEND_SEC: f64 = 1.0;
/// Margen extra en los extremos, sin seguimiento.
const HOLD_SEC: f64 = 0.3;
/// Con menos detecciones seguidas que `MIN_HITS`, alguna debe ser muy segura.
const MIN_HITS: usize = 3;
const SINGLE_SCORE: f64 = 0.8;
/// Confianza de los tramos sin detección: se ven como dudosos en la interfaz.
const TRACKED_CONFIDENCE: f64 = 0.6;
const GUESSED_CONFIDENCE: f64 = 0.3;
/// Cada seguimiento abre el video; más allá se interpola.
const MAX_FOLLOWS: usize = 80;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyZone {
    pub kind: VisionKind,
    pub start_sec: f64,
    pub end_sec: f64,
    pub samples: Vec<TrackSample>,
    /// Segundos sin detección ni seguimiento fiables: conviene revisarlos.
    pub doubtful_sec: f64,
}

/// Sigue una caja de un instante a otro y devuelve las posiciones en orden
/// cronológico (vacío si no pudo).
pub type Follow<'a> = dyn FnMut(&VisionBox, f64, f64) -> Vec<TrackSample> + 'a;

pub(crate) struct Track {
    pub kind: VisionKind,
    pub hits: Vec<(f64, VisionBox)>,
}

impl Track {
    /// Posición esperada si sigue moviéndose igual.
    fn predict(&self, time_sec: f64) -> VisionBox {
        let (last_time, last) = self.hits[self.hits.len() - 1];
        let Some((time, previous)) = self.hits.len().checked_sub(2).map(|i| self.hits[i]) else {
            return last;
        };
        // El movimiento se modera: un cambio brusco no lo aleja demasiado.
        let ahead = ((time_sec - last_time) / (last_time - time).max(1e-6)).min(2.0) * 0.7;
        VisionBox {
            x: last.x + (last.x - previous.x) * ahead,
            y: last.y + (last.y - previous.y) * ahead,
            ..last
        }
    }

    /// Parecido con una detección; `None` si no puede ser la misma.
    fn affinity(&self, time_sec: f64, candidate: &VisionBox) -> Option<f64> {
        let (last_time, last) = self.hits[self.hits.len() - 1];
        if self.kind != candidate.kind || time_sec - last_time > MAX_GAP_SEC {
            return None;
        }
        let ratio = (candidate.area() / last.area().max(1e-9)).sqrt();
        if !(0.5..=2.0).contains(&ratio) {
            return None;
        }
        let expected = self.predict(time_sec);
        let ((ex, ey), (cx, cy)) = (expected.center(), candidate.center());
        // Distancia medida en tamaños de cara, por eje: el fotograma no es
        // cuadrado y las coordenadas van de 0 a 1.
        let distance = ((cx - ex) / last.w.max(1e-6)).hypot((cy - ey) / last.h.max(1e-6));
        let score = expected.iou(candidate) - distance * 0.2;
        (distance <= 1.2).then_some(score)
    }
}

/// Une las detecciones de cada cara o matrícula a lo largo del tiempo.
pub(crate) fn link(frames: &[VisionFrame]) -> Vec<Track> {
    let mut tracks: Vec<Track> = Vec::new();
    for frame in frames {
        let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
        for (t, track) in tracks.iter().enumerate() {
            for (b, candidate) in frame.boxes.iter().enumerate() {
                if let Some(score) = track.affinity(frame.time_sec, candidate) {
                    pairs.push((score, t, b));
                }
            }
        }
        pairs.sort_by(|left, right| right.0.total_cmp(&left.0));
        let mut used_tracks = vec![false; tracks.len()];
        let mut used_boxes = vec![false; frame.boxes.len()];
        for (_, t, b) in pairs {
            if !used_tracks[t] && !used_boxes[b] {
                used_tracks[t] = true;
                used_boxes[b] = true;
                tracks[t].hits.push((frame.time_sec, frame.boxes[b]));
            }
        }
        for (candidate, used) in frame.boxes.iter().zip(used_boxes) {
            if !used {
                tracks.push(Track {
                    kind: candidate.kind,
                    hits: vec![(frame.time_sec, *candidate)],
                });
            }
        }
    }
    tracks.retain(|track| {
        track.hits.len() >= MIN_HITS || track.hits.iter().any(|(_, area)| area.score >= SINGLE_SCORE)
    });
    tracks
}

fn quad(area: &VisionBox) -> [f64; 8] {
    let (x0, y0, x1, y1) = (area.x, area.y, area.x + area.w, area.y + area.h);
    [x0, y0, x1, y0, x1, y1, x0, y1]
}

fn bounds(sample: &TrackSample, kind: VisionKind) -> VisionBox {
    let axis = |offset: usize| {
        let values = (0..4).map(|corner| sample.quad[corner * 2 + offset]);
        let low = values.clone().fold(f64::MAX, f64::min);
        (low, values.fold(f64::MIN, f64::max) - low)
    };
    let ((x, w), (y, h)) = (axis(0), axis(1));
    VisionBox {
        kind,
        x,
        y,
        w,
        h,
        score: sample.confidence,
    }
}

fn sample(time_sec: f64, quad: [f64; 8], confidence: f64) -> TrackSample {
    TrackSample {
        time_sec,
        quad,
        confidence,
        manual: false,
    }
}

/// Agrupa las detecciones de `from_sec..to_sec` en zonas continuas.
pub fn find_privacy_zones(
    frames: &[VisionFrame],
    from_sec: f64,
    to_sec: f64,
    fps: f64,
    follow: &mut Follow,
) -> Vec<PrivacyZone> {
    let interval = 1.0 / fps.max(0.1);
    let mut budget = MAX_FOLLOWS;
    let mut follow = |area: &VisionBox, from: f64, to: f64| -> Vec<TrackSample> {
        if budget == 0 || (to - from).abs() < interval * 0.5 {
            return Vec::new();
        }
        budget -= 1;
        follow(area, from, to)
    };
    let tracked = |item: &TrackSample| {
        sample(item.time_sec, item.quad, item.confidence.min(TRACKED_CONFIDENCE))
    };

    let mut zones: Vec<PrivacyZone> = Vec::new();
    for track in link(frames) {
        let mut samples: Vec<TrackSample> = Vec::new();
        let mut doubtful_sec = 0.0;

        let (first_time, first) = track.hits[0];
        let reach = (first_time - EXTEND_SEC).max(from_sec);
        let before = follow(&first, first_time, reach);
        samples.extend(before.iter().filter(|s| s.time_sec < first_time - 1e-6).map(tracked));
        samples.push(sample(first_time, quad(&first), 1.0));

        for pair in track.hits.windows(2) {
            let ((start, a), (end, b)) = (pair[0], pair[1]);
            if end - start > interval * 1.5 {
                let path = follow(&a, start, end);
                let arrives = path.last().is_some_and(|last| {
                    last.time_sec >= end - interval && bounds(last, track.kind).iou(&b) >= 0.35
                });
                if arrives {
                    samples.extend(
                        path.iter()
                            .filter(|s| s.time_sec > start + 1e-6 && s.time_sec < end - 1e-6)
                            .map(tracked),
                    );
                } else {
                    // Sin seguimiento: línea recta y una caja que cubre ambas.
                    let (x0, y0) = (a.x.min(b.x), a.y.min(b.y));
                    let cover = VisionBox {
                        x: x0,
                        y: y0,
                        w: (a.x + a.w).max(b.x + b.w) - x0,
                        h: (a.y + a.h).max(b.y + b.h) - y0,
                        ..a
                    };
                    samples.push(sample((start + end) * 0.5, quad(&cover), GUESSED_CONFIDENCE));
                    doubtful_sec += end - start;
                }
            }
            samples.push(sample(end, quad(&b), 1.0));
        }

        let (last_time, last) = track.hits[track.hits.len() - 1];
        let reach = (last_time + EXTEND_SEC).min(to_sec);
        let after = follow(&last, last_time, reach);
        samples.extend(after.iter().filter(|s| s.time_sec > last_time + 1e-6).map(tracked));

        let start_sec = (samples[0].time_sec - HOLD_SEC).max(from_sec);
        let end_sec = (samples[samples.len() - 1].time_sec + HOLD_SEC).min(to_sec);
        zones.push(PrivacyZone {
            kind: track.kind,
            start_sec,
            end_sec,
            samples,
            doubtful_sec,
        });
    }
    zones.sort_by(|left, right| left.start_sec.total_cmp(&right.start_sec));
    zones
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tracking::quad_at;

    fn face(x: f64, y: f64, score: f64) -> VisionBox {
        VisionBox {
            kind: VisionKind::Face,
            x,
            y,
            w: 0.1,
            h: 0.18,
            score,
        }
    }

    fn frames(count: usize, boxes: impl Fn(usize) -> Vec<VisionBox>) -> Vec<VisionFrame> {
        (0..count)
            .map(|index| VisionFrame {
                time_sec: 10.0 + index as f64 / 8.0,
                boxes: boxes(index),
            })
            .collect()
    }

    fn lost(_: &VisionBox, _: f64, _: f64) -> Vec<TrackSample> {
        Vec::new()
    }

    #[test]
    fn dos_personas_que_se_cruzan_son_dos_zonas() {
        let found = frames(33, |i| {
            let t = i as f64 / 32.0;
            vec![face(0.1 + 0.6 * t, 0.2, 0.9), face(0.7 - 0.6 * t, 0.45, 0.9)]
        });
        let zones = find_privacy_zones(&found, 10.0, 14.0, 8.0, &mut lost);
        assert_eq!(zones.len(), 2);
        for zone in zones {
            assert_eq!(zone.samples.len(), 33);
            let y = zone.samples[0].quad[1];
            assert!(zone.samples.iter().all(|s| (s.quad[1] - y).abs() < 1e-9));
        }
    }

    #[test]
    fn descarta_detecciones_aisladas_poco_seguras() {
        let found = frames(16, |i| match i {
            3 => vec![face(0.5, 0.5, 0.65)],
            12 => vec![face(0.1, 0.1, 0.9)],
            _ => vec![],
        });
        let zones = find_privacy_zones(&found, 10.0, 12.0, 8.0, &mut lost);
        assert_eq!(zones.len(), 1);
        // Con margen a ambos lados: la cara ya estaba antes de detectarse.
        assert!((zones[0].start_sec - 11.2).abs() < 1e-9);
        assert!((zones[0].end_sec - 11.8).abs() < 1e-9);
    }

    #[test]
    fn un_hueco_sin_seguimiento_se_cubre_y_se_avisa() {
        let found = frames(24, |i| {
            if (8..16).contains(&i) { vec![] } else { vec![face(0.2 + 0.005 * i as f64, 0.3, 0.9)] }
        });
        let zones = find_privacy_zones(&found, 10.0, 13.0, 8.0, &mut lost);
        assert_eq!(zones.len(), 1);
        assert!((zones[0].doubtful_sec - 1.125).abs() < 1e-9);
        assert!(zones[0].samples.iter().any(|s| s.confidence < 0.5));
        // En mitad del hueco la zona cubre las dos posiciones conocidas.
        let middle = quad_at(&zones[0].samples, 11.4375).unwrap();
        assert!(middle[0] <= 0.2351 && middle[2] >= 0.3799);
        assert_eq!((zones[0].start_sec, zones[0].end_sec), (10.0, 13.0));
    }

    #[test]
    fn el_seguimiento_rellena_huecos_y_extremos() {
        let found = frames(24, |i| {
            if [8, 9, 14, 15].contains(&i) { vec![face(0.4, 0.4, 0.9)] } else { vec![] }
        });
        let mut follow = |area: &VisionBox, from: f64, to: f64| {
            let mut path: Vec<_> = (0..=10)
                .map(|k| sample(from + (to - from) * k as f64 / 10.0, quad(area), 0.95))
                .collect();
            path.sort_by(|a, b| a.time_sec.total_cmp(&b.time_sec));
            path
        };
        let zones = find_privacy_zones(&found, 10.0, 13.0, 8.0, &mut follow);
        assert_eq!(zones.len(), 1);
        assert_eq!(zones[0].doubtful_sec, 0.0);
        // Primera detección en 11.0 y última en 11.875: un segundo más por lado.
        assert_eq!((zones[0].start_sec, zones[0].end_sec), (10.0, 13.0));
        assert!(zones[0].samples.windows(2).all(|p| p[0].time_sec < p[1].time_sec));
    }

    #[test]
    fn no_une_caras_de_tamano_o_lugar_distinto() {
        let found = frames(8, |i| {
            if i < 4 { vec![face(0.1, 0.1, 0.9)] } else { vec![face(0.8, 0.7, 0.9)] }
        });
        assert_eq!(find_privacy_zones(&found, 10.0, 11.0, 8.0, &mut lost).len(), 2);
    }
}

//! Ajuste robusto del movimiento a partir de parejas de puntos.

use super::geometry::{Homography, Point};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TrackMode {
    /// Posición, escala y giro.
    #[default]
    Object,
    /// Plano con perspectiva.
    Surface,
}

pub struct RobustFit {
    pub motion: Homography,
    pub inliers: usize,
}

const ROUNDS: usize = 160;
/// Con menos parejas la perspectiva se vuelve inestable y se usa similitud.
const MIN_SURFACE_POINTS: usize = 12;
pub const MIN_OBJECT_POINTS: usize = 4;

pub fn fit_motion(pairs: &[(Point, Point)], mode: TrackMode, tolerance: f64) -> Option<RobustFit> {
    if pairs.len() < MIN_OBJECT_POINTS {
        return None;
    }
    let surface = mode == TrackMode::Surface && pairs.len() >= MIN_SURFACE_POINTS;
    let sample_size = if surface { 4 } else { 2 };
    let fit = |chosen: &[(Point, Point)]| {
        if surface {
            Homography::fit(chosen)
        } else {
            Homography::fit_similarity(chosen)
        }
    };
    let inliers_of = |motion: &Homography, limit: f64| -> Vec<(Point, Point)> {
        pairs
            .iter()
            .copied()
            .filter(|(from, to)| {
                let moved = motion.apply(*from);
                (moved[0] - to[0]).hypot(moved[1] - to[1]) <= limit
            })
            .collect()
    };

    // Semilla fija: el mismo video da siempre el mismo resultado.
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut next = |limit: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % limit as u64) as usize
    };
    let mut best: Vec<(Point, Point)> = Vec::new();
    let mut chosen = Vec::with_capacity(sample_size);
    for _ in 0..ROUNDS {
        chosen.clear();
        let mut used = [usize::MAX; 4];
        while chosen.len() < sample_size {
            let index = next(pairs.len());
            if !used.contains(&index) {
                used[chosen.len()] = index;
                chosen.push(pairs[index]);
            }
        }
        let Some(motion) = fit(&chosen) else {
            continue;
        };
        let inliers = inliers_of(&motion, tolerance);
        if inliers.len() > best.len() {
            best = inliers;
            if best.len() == pairs.len() {
                break;
            }
        }
    }
    let minimum = if surface { 8 } else { MIN_OBJECT_POINTS };
    if best.len() < minimum {
        return None;
    }
    let mut motion = fit(&best)?;
    for _ in 0..2 {
        let refined = inliers_of(&motion, tolerance);
        if refined.len() < minimum {
            break;
        }
        motion = fit(&refined)?;
        best = refined;
    }
    Some(RobustFit {
        motion,
        inliers: best.len(),
    })
}

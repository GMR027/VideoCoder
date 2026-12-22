//! Animaciones de gráficos: presets y keyframes relativos a la posición base.
//!
//! La vista previa en TypeScript replica exactamente estas curvas; los tests
//! cubren los valores clave y la exportación usa este módulo para prerenderizar
//! capas RGBA.

use crate::graphics::{EditorGraphic, EditorGraphicKind};
use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum EditorGraphicAnimationKind {
    #[default]
    Preset,
    Keyframes,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorGraphicAnimationPreset {
    #[default]
    Pop,
    Bounce,
    Pulse,
    Wiggle,
    Float,
    Spin,
    Swing,
    SlideIn,
    SlideOut,
    Zoom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorGraphicEasing {
    Linear,
    EaseIn,
    EaseOut,
    #[default]
    EaseInOut,
    BackOut,
    BounceOut,
}

fn default_true() -> bool {
    true
}

fn default_strength() -> f64 {
    1.0
}

fn default_duration() -> f64 {
    1.2
}

fn default_scale() -> f64 {
    1.0
}

fn default_opacity() -> f64 {
    1.0
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorGraphicKeyframe {
    #[serde(default)]
    pub time_sec: f64,
    #[serde(default)]
    pub dx: f64,
    #[serde(default)]
    pub dy: f64,
    #[serde(default = "default_scale")]
    pub scale: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default)]
    pub easing: EditorGraphicEasing,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorGraphicAnimation {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub kind: EditorGraphicAnimationKind,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub preset: EditorGraphicAnimationPreset,
    #[serde(default)]
    pub start_sec: f64,
    #[serde(default = "default_duration")]
    pub duration_sec: f64,
    #[serde(default, rename = "loop")]
    pub looping: bool,
    #[serde(default = "default_strength")]
    pub strength: f64,
    #[serde(default)]
    pub keyframes: Vec<EditorGraphicKeyframe>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GraphicTransform {
    pub dx: f64,
    pub dy: f64,
    pub scale: f64,
    pub rotation: f64,
    pub opacity: f64,
}

impl Default for GraphicTransform {
    fn default() -> Self {
        Self {
            dx: 0.0,
            dy: 0.0,
            scale: 1.0,
            rotation: 0.0,
            opacity: 1.0,
        }
    }
}

pub fn has_enabled_animation(graphic: &EditorGraphic) -> bool {
    if graphic.kind == EditorGraphicKind::Progress {
        return false;
    }
    graphic.animations.iter().any(|animation| {
        animation.enabled
            && (animation.kind == EditorGraphicAnimationKind::Preset
                || !animation.keyframes.is_empty())
    })
}

fn clamp01(value: f64) -> f64 {
    value.clamp(0.0, 1.0)
}

fn ease_out_cubic(t: f64) -> f64 {
    1.0 - (1.0 - t).powi(3)
}

fn ease_in_cubic(t: f64) -> f64 {
    t * t * t
}

fn ease_in_out_cubic(t: f64) -> f64 {
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
    }
}

fn ease_out_back(t: f64) -> f64 {
    let c1 = 1.70158;
    let c3 = c1 + 1.0;
    1.0 + c3 * (t - 1.0).powi(3) + c1 * (t - 1.0).powi(2)
}

fn ease_out_bounce(t: f64) -> f64 {
    let n1 = 7.5625;
    let d1 = 2.75;
    if t < 1.0 / d1 {
        n1 * t * t
    } else if t < 2.0 / d1 {
        let x = t - 1.5 / d1;
        n1 * x * x + 0.75
    } else if t < 2.5 / d1 {
        let x = t - 2.25 / d1;
        n1 * x * x + 0.9375
    } else {
        let x = t - 2.625 / d1;
        n1 * x * x + 0.984375
    }
}

pub fn apply_easing(easing: EditorGraphicEasing, raw: f64) -> f64 {
    let t = clamp01(raw);
    match easing {
        EditorGraphicEasing::Linear => t,
        EditorGraphicEasing::EaseIn => ease_in_cubic(t),
        EditorGraphicEasing::EaseOut => ease_out_cubic(t),
        EditorGraphicEasing::EaseInOut => ease_in_out_cubic(t),
        EditorGraphicEasing::BackOut => ease_out_back(t),
        EditorGraphicEasing::BounceOut => ease_out_bounce(t),
    }
}

fn preset_transform(
    preset: EditorGraphicAnimationPreset,
    phase: f64,
    strength: f64,
) -> GraphicTransform {
    let p = clamp01(phase);
    let s = strength.clamp(0.0, 3.0);
    let mut result = GraphicTransform::default();
    let tau = std::f64::consts::TAU;
    match preset {
        EditorGraphicAnimationPreset::Pop => {
            let e = ease_out_back(p);
            result.scale = 0.25 + 0.75 * e;
            result.opacity = clamp01(p * 4.0);
        }
        EditorGraphicAnimationPreset::Bounce => {
            let e = ease_out_bounce(p);
            result.dy = -0.1 * s * (1.0 - e);
            result.scale = 0.72 + 0.28 * e;
            result.opacity = clamp01(p * 5.0);
        }
        EditorGraphicAnimationPreset::Pulse => {
            result.scale = 1.0 + 0.14 * s * (tau * p).sin();
        }
        EditorGraphicAnimationPreset::Wiggle => {
            let wave = (tau * 2.0 * p).sin();
            result.dx = 0.012 * s * wave;
            result.rotation = 6.0 * s * wave;
        }
        EditorGraphicAnimationPreset::Float => {
            let wave = (tau * p).sin();
            result.dy = -0.03 * s * wave;
            result.rotation = 2.5 * s * wave;
        }
        EditorGraphicAnimationPreset::Spin => {
            result.rotation = 360.0 * s * p;
        }
        EditorGraphicAnimationPreset::Swing => {
            result.rotation = 12.0 * s * (tau * p).sin();
        }
        EditorGraphicAnimationPreset::SlideIn => {
            let e = ease_out_cubic(p);
            result.dx = -0.35 * s * (1.0 - e);
            result.opacity = clamp01(p * 3.0);
        }
        EditorGraphicAnimationPreset::SlideOut => {
            let e = ease_in_cubic(p);
            result.dx = 0.4 * s * e;
            result.opacity = 1.0 - e;
        }
        EditorGraphicAnimationPreset::Zoom => {
            let e = ease_in_out_cubic(p);
            result.scale = 1.0 + 0.15 * s * e;
        }
    }
    result
}

fn compose(total: &mut GraphicTransform, part: GraphicTransform) {
    total.dx += part.dx;
    total.dy += part.dy;
    total.scale *= part.scale;
    total.rotation += part.rotation;
    total.opacity *= part.opacity;
}

fn evaluate_keyframes(keyframes: &[EditorGraphicKeyframe], local_time: f64) -> GraphicTransform {
    if keyframes.is_empty() {
        return GraphicTransform::default();
    }
    let mut sorted = keyframes.to_vec();
    sorted.sort_by(|left, right| left.time_sec.total_cmp(&right.time_sec));
    if local_time < sorted[0].time_sec {
        return GraphicTransform::default();
    }
    let last = sorted.last().copied().unwrap_or(sorted[0]);
    if local_time >= last.time_sec {
        return GraphicTransform {
            dx: last.dx,
            dy: last.dy,
            scale: last.scale,
            rotation: last.rotation,
            opacity: last.opacity,
        };
    }
    let mut left = sorted[0];
    let mut right = last;
    for pair in sorted.windows(2) {
        if local_time >= pair[0].time_sec && local_time <= pair[1].time_sec {
            left = pair[0];
            right = pair[1];
            break;
        }
    }
    let span = right.time_sec - left.time_sec;
    let raw = if span > 1e-6 {
        (local_time - left.time_sec) / span
    } else {
        1.0
    };
    let t = apply_easing(left.easing, raw);
    let lerp = |a: f64, b: f64| a + (b - a) * t;
    GraphicTransform {
        dx: lerp(left.dx, right.dx),
        dy: lerp(left.dy, right.dy),
        scale: lerp(left.scale, right.scale),
        rotation: lerp(left.rotation, right.rotation),
        opacity: lerp(left.opacity, right.opacity),
    }
}

fn evaluate_one(animation: &EditorGraphicAnimation, local_time: f64) -> Option<GraphicTransform> {
    if !animation.enabled {
        return None;
    }
    if animation.kind == EditorGraphicAnimationKind::Keyframes {
        return Some(evaluate_keyframes(&animation.keyframes, local_time));
    }
    if local_time < animation.start_sec {
        return None;
    }
    let elapsed = local_time - animation.start_sec;
    let duration = animation.duration_sec.max(0.05);
    let raw = elapsed / duration;
    let phase = if animation.looping {
        raw.rem_euclid(1.0)
    } else {
        raw.clamp(0.0, 1.0)
    };
    Some(preset_transform(animation.preset, phase, animation.strength))
}

/// Combinación de todas las animaciones en un instante absoluto de timeline.
pub fn evaluate_graphic_animations(graphic: &EditorGraphic, time_sec: f64) -> GraphicTransform {
    if graphic.kind == EditorGraphicKind::Progress || graphic.animations.is_empty() {
        return GraphicTransform::default();
    }
    let local_time = time_sec - graphic.start_sec;
    let mut total = GraphicTransform::default();
    for animation in &graphic.animations {
        if let Some(part) = evaluate_one(animation, local_time) {
            compose(&mut total, part);
        }
    }
    total.opacity = clamp01(total.opacity);
    total.scale = total.scale.max(0.001);
    total
}

/// Cota de escala para dimensionar la textura rasterizada de la capa.
pub fn max_animation_scale(graphic: &EditorGraphic) -> f64 {
    let mut max_scale = 1.0_f64;
    for animation in &graphic.animations {
        if !animation.enabled {
            continue;
        }
        match animation.kind {
            EditorGraphicAnimationKind::Preset => {
                for step in 0..=64 {
                    let phase = step as f64 / 64.0;
                    let transform =
                        preset_transform(animation.preset, phase, animation.strength);
                    max_scale = max_scale.max(transform.scale.abs());
                }
            }
            EditorGraphicAnimationKind::Keyframes => {
                for keyframe in &animation.keyframes {
                    max_scale = max_scale.max(keyframe.scale.abs());
                }
            }
        }
    }
    max_scale.clamp(1.0, 6.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identidad_sin_animaciones_y_en_grafico_progress() {
        let identity = GraphicTransform::default();
        assert_eq!(identity, GraphicTransform { dx: 0.0, dy: 0.0, scale: 1.0, rotation: 0.0, opacity: 1.0 });
        assert_eq!(apply_easing(EditorGraphicEasing::EaseInOut, 0.5), 0.5);
        assert!((apply_easing(EditorGraphicEasing::EaseOut, 0.5) - 0.875).abs() < 1e-9);
        assert!((apply_easing(EditorGraphicEasing::EaseIn, 0.5) - 0.125).abs() < 1e-9);
        assert!((ease_out_back(1.0) - 1.0).abs() < 1e-9);
        assert!((ease_out_bounce(1.0) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn preset_pop_y_slide_se_mueven_y_vuelven() {
        let pop = preset_transform(EditorGraphicAnimationPreset::Pop, 0.0, 1.0);
        assert!((pop.scale - 0.25).abs() < 1e-9);
        assert_eq!(pop.opacity, 0.0);
        let end = preset_transform(EditorGraphicAnimationPreset::Pop, 1.0, 1.0);
        assert!((end.scale - 1.0).abs() < 1e-9);
        assert!((end.opacity - 1.0).abs() < 1e-9);
        let slide = preset_transform(EditorGraphicAnimationPreset::SlideIn, 0.0, 1.0);
        assert!((slide.dx + 0.35).abs() < 1e-9);
        let slide_end = preset_transform(EditorGraphicAnimationPreset::SlideIn, 1.0, 1.0);
        assert!(slide_end.dx.abs() < 1e-9);
        let out_end = preset_transform(EditorGraphicAnimationPreset::SlideOut, 1.0, 1.0);
        assert!((out_end.dx - 0.4).abs() < 1e-9);
        assert_eq!(out_end.opacity, 0.0);
    }

    #[test]
    fn ciclo_de_preset_y_keyframes_interpolan() {
        let animation = EditorGraphicAnimation {
            id: "a".into(),
            name: "pulso".into(),
            kind: EditorGraphicAnimationKind::Preset,
            enabled: true,
            preset: EditorGraphicAnimationPreset::Pulse,
            start_sec: 1.0,
            duration_sec: 2.0,
            looping: true,
            strength: 1.0,
            keyframes: vec![],
        };
        let p = evaluate_one(&animation, 1.5).unwrap();
        assert!((p.scale - 1.14).abs() < 1e-9);
        let p2 = evaluate_one(&animation, 2.0).unwrap();
        assert!((p2.scale - 1.0).abs() < 1e-9);
        assert!(evaluate_one(&animation, 0.5).is_none());

        let kf = EditorGraphicAnimation {
            id: "k".into(),
            name: "kf".into(),
            kind: EditorGraphicAnimationKind::Keyframes,
            enabled: true,
            preset: EditorGraphicAnimationPreset::Pop,
            start_sec: 0.0,
            duration_sec: 1.0,
            looping: false,
            strength: 1.0,
            keyframes: vec![
                EditorGraphicKeyframe { time_sec: 0.0, dx: -0.5, dy: 0.0, scale: 1.0, rotation: 0.0, opacity: 0.0, easing: EditorGraphicEasing::Linear },
                EditorGraphicKeyframe { time_sec: 1.0, dx: 0.0, dy: 0.0, scale: 1.0, rotation: 90.0, opacity: 1.0, easing: EditorGraphicEasing::Linear },
            ],
        };
        let middle = evaluate_one(&kf, 0.5).unwrap();
        assert!((middle.dx + 0.25).abs() < 1e-9);
        assert!((middle.rotation - 45.0).abs() < 1e-9);
        assert!((middle.opacity - 0.5).abs() < 1e-9);
        assert!(evaluate_one(&kf, -0.1).is_some());
        assert_eq!(evaluate_one(&kf, -0.1).unwrap().dx, 0.0);
        assert_eq!(evaluate_one(&kf, 2.0).unwrap().dx, 0.0);
        assert_eq!(evaluate_one(&kf, 2.0).unwrap().rotation, 90.0);
    }
}

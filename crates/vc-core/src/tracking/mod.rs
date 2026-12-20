//! Motor de seguimiento: sigue una zona del video fotograma a fotograma.

mod decode;
mod flow;
pub mod geometry;
mod layers;
mod model;
mod render;
mod tracker;

pub use decode::{exact_fps, fps_ratio};
pub use geometry::{Quad, ShapeKind, ShapePoint, TrackSample, TrackShape, quad_at, simplify_samples};
pub use layers::{AnchorFrame, ContentKind, EditorTracker, TrackerContent};
pub use model::TrackMode;
pub use render::{AnchoredGraphicLayer, LayerEffect, LayerSource, TrackerLayer, render_anchored_graphic, render_clip_layers};
pub(crate) use render::layers_graph;
pub use tracker::{TrackOutcome, TrackRequest, TrackStop, track_video};

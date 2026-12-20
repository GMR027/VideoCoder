//! Motor de seguimiento: sigue una zona del video fotograma a fotograma.

mod decode;
mod flow;
pub mod geometry;
mod model;
mod tracker;

pub use decode::{exact_fps, fps_ratio};
pub use geometry::{Quad, ShapeKind, ShapePoint, TrackSample, TrackShape, quad_at, simplify_samples};
pub use model::TrackMode;
pub use tracker::{TrackOutcome, TrackRequest, TrackStop, track_video};

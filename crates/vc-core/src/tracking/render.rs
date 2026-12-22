//! Capas de exportación: máscaras animadas y contenido deformado, escritos en
//! archivos temporales sin pérdida que FFmpeg compone sobre el clip.

use super::decode::{exact_fps, fps_ratio};
use super::geometry::{Homography, Point, Quad, UNIT_QUAD, quad_from_points, quad_points};
use super::layers::{ContentEnd, ContentFit, ContentKind, EditorTracker, anchor_at, upright_quad};
use crate::editor::{EditorAsset, EditorAssetKind, EditorCanvas, EditorClip};
use crate::error::{Error, Result};
use crate::graphic_animation::{evaluate_graphic_animations, max_animation_scale};
use crate::graphics::{EditorGraphic, color_to_ffmpeg, graphic_pixel_box};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};

/// Lado mayor de las máscaras: más allá no se nota y cuesta mucho más.
const MASK_LONG_SIDE: f64 = 1920.0;
const CONTENT_LONG_SIDE: f64 = 3840.0;
/// Hilos para deformar; FFmpeg necesita el resto.
const THREADS: usize = 4;
/// Fracción de fotograma que la capa va por delante del video.
const LEAD: f64 = 0.25;

#[derive(Debug, Clone, PartialEq)]
pub enum LayerEffect {
    Blur {
        sigma: f64,
    },
    Pixelate {
        block: f64,
    },
    Solid {
        color: String,
    },
    /// El archivo ya trae la imagen con transparencia.
    Content,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TrackerLayer {
    pub path: PathBuf,
    pub effect: LayerEffect,
    pub width: u32,
    pub height: u32,
    /// Segundos que hay que retrasar el clip para que cada fotograma suyo caiga
    /// justo después del de la capa que le toca.
    pub shift_sec: f64,
}

/// Datos del video original, ya orientado.
#[derive(Debug, Clone, Copy)]
pub struct LayerSource {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
}

pub fn blur_sigma(strength: f64, width: u32, height: u32) -> f64 {
    (strength.clamp(1.0, 100.0) / 100.0 * 0.06 * width.min(height) as f64).max(0.5)
}

pub fn pixelate_block(strength: f64, width: u32, height: u32) -> f64 {
    (strength.clamp(1.0, 100.0) / 100.0 * 0.12 * width.min(height) as f64).max(2.0)
}

/// Desviación del borde suave, en píxeles de una imagen de `height` de alto.
pub fn feather_sigma(feather: f64, height: f64) -> f64 {
    feather.clamp(0.0, 100.0) / 100.0 * 0.05 * height
}

/// Filtros que componen las capas sobre `input` y dejan el resultado en
/// `[output]`. `inputs` son los índices de entrada de cada capa.
pub fn layers_graph(
    input: &str,
    output: &str,
    layers: &[TrackerLayer],
    inputs: &[usize],
    before: Option<&str>,
) -> String {
    let mut graph = String::new();
    let Some(first) = layers.first() else {
        return graph;
    };
    // Cada fotograma del clip queda un cuarto de fotograma después del de su
    // capa: `overlay` acierta tanto si toma el anterior como el más cercano, y
    // sobra margen para los milisegundos de Matroska. Al final se restauran.
    let shift = format!("round({:.6}/TB)", first.shift_sec);
    graph.push_str(&format!("{input}setpts=PTS+{shift}"));
    if let Some(filter) = before {
        graph.push(',');
        graph.push_str(filter);
    }
    let mut last = format!("{output}s");
    graph.push_str(&format!("[{last}]"));
    for (index, (layer, stream)) in layers.iter().zip(inputs).enumerate() {
        let next = format!("{output}n{index}");
        let (w, h) = (layer.width, layer.height);
        let tag = format!("{output}l{index}");
        let effect = match &layer.effect {
            LayerEffect::Content => {
                graph.push_str(&format!(
                    ";[{stream}:v]scale={w}:{h},format=rgba[{tag}];[{last}][{tag}]overlay=0:0:format=auto:shortest=1[{next}]"
                ));
                last = next;
                continue;
            }
            LayerEffect::Blur { sigma } => {
                let factor = if *sigma >= 8.0 { 4 } else { 1 };
                format!(
                    "scale={}:{}:flags=area,gblur=sigma={:.3}:steps=2,scale={w}:{h}:flags=bilinear",
                    (w / factor).max(2),
                    (h / factor).max(2),
                    sigma / factor as f64
                )
            }
            LayerEffect::Pixelate { block } => format!(
                "scale={}:{}:flags=area,scale={w}:{h}:flags=neighbor",
                pixel_cells(w, *block),
                pixel_cells(h, *block)
            ),
            LayerEffect::Solid { color } => {
                format!("drawbox=x=0:y=0:w=iw:h=ih:color=0x{color}:t=fill")
            }
        };
        graph.push_str(&format!(
            ";[{last}]split[{tag}a][{tag}b];[{tag}b]{effect},format=yuva444p[{tag}c];[{stream}:v]scale={w}:{h},format=gray[{tag}m];[{tag}c][{tag}m]alphamerge[{tag}d];[{tag}a][{tag}d]overlay=0:0:format=auto:shortest=1[{next}]"
        ));
        last = next;
    }
    graph.push_str(&format!(";[{last}]setpts=PTS-{shift}[{output}]"));
    graph
}

pub fn pixel_cells(size: u32, block: f64) -> u32 {
    ((size as f64 / block).round() as u32).max(2)
}

/// Escribe una capa por cada zona visible del clip. Los archivos los borra
/// quien llama, también si esto falla a medias.
pub fn render_clip_layers(
    ffmpeg: &str,
    clip: &EditorClip,
    assets: &[EditorAsset],
    source: LayerSource,
    path_for: &dyn Fn(usize) -> PathBuf,
    cancelled: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(f64),
) -> Result<Vec<TrackerLayer>> {
    let trackers: Vec<&EditorTracker> = clip
        .trackers
        .iter()
        .filter(|tracker| tracker.draws_between(clip.trim_start_sec, clip.trim_end_sec))
        .collect();
    let fps = exact_fps(if source.fps > 0.0 { source.fps } else { 30.0 });
    let span = (clip.trim_end_sec - clip.trim_start_sec).max(0.01);
    let frames = (span * fps).ceil() as usize + 2;
    // La capa empieza en el fotograma justo anterior al recorte. FFmpeg recibe
    // el recorte con milisegundos, así que se parte de ese mismo valor.
    let seek = (clip.trim_start_sec.max(0.0) * 1000.0).round() / 1000.0;
    let first = (seek * fps).floor();
    let shift_sec = seek - first / fps + LEAD / fps;
    let times: Vec<f64> = (0..frames).map(|n| (first + n as f64) / fps).collect();
    let mut layers = Vec::new();
    for (index, tracker) in trackers.iter().enumerate() {
        let path = path_for(index);
        let content = &tracker.content;
        let asset = content
            .asset_id
            .as_deref()
            .and_then(|id| assets.iter().find(|asset| asset.id == id));
        let effect = match content.kind {
            ContentKind::None => continue,
            ContentKind::Blur => LayerEffect::Blur {
                sigma: blur_sigma(content.strength, source.width, source.height),
            },
            ContentKind::Pixelate => LayerEffect::Pixelate {
                block: pixelate_block(content.strength, source.width, source.height),
            },
            ContentKind::Solid => LayerEffect::Solid {
                color: color_to_ffmpeg(&content.color, "#000000"),
            },
            ContentKind::Image | ContentKind::Video => LayerEffect::Content,
        };
        let mut report = |done: f64| {
            on_progress((index as f64 + done) / trackers.len() as f64);
        };
        if effect == LayerEffect::Content {
            let asset = asset.ok_or_else(|| {
                Error::Other("Una zona con seguimiento no encuentra su archivo.".to_string())
            })?;
            let (width, height) = fit_side(source, CONTENT_LONG_SIDE);
            let mut reader = ContentReader::new(ffmpeg, tracker, asset, clip, width, height, fps)?;
            let mut sink = LayerSink::open(ffmpeg, &path, "rgba", width, height, fps)?;
            let mut frame = vec![0u8; width * height * 4];
            let mut mask = MaskPainter::new(width, height);
            for (n, &time) in times.iter().enumerate() {
                if cancelled() {
                    return Err(Error::Other("Exportación cancelada.".to_string()));
                }
                frame.fill(0);
                if tracker.active_at(time)
                    && let Some(quad) = reader.prepare(time)?
                {
                    mask.paint(tracker, time);
                    warp_into(
                        &mut frame,
                        width,
                        height,
                        &reader.pixels,
                        reader.size,
                        &quad,
                        reader.uv,
                        &mask,
                        tracker.opacity,
                    );
                }
                sink.write(&frame)?;
                report(n as f64 / frames as f64);
            }
            sink.finish()?;
        } else {
            let (width, height) = fit_side(source, MASK_LONG_SIDE);
            let mut sink = LayerSink::open(ffmpeg, &path, "gray", width, height, fps)?;
            let mut mask = MaskPainter::new(width, height);
            let mut frame = vec![0u8; width * height];
            let level = tracker.opacity.clamp(0.0, 1.0) as f32 * 255.0;
            for (n, &time) in times.iter().enumerate() {
                if cancelled() {
                    return Err(Error::Other("Exportación cancelada.".to_string()));
                }
                if tracker.active_at(time) {
                    mask.paint(tracker, time);
                    for (out, value) in frame.iter_mut().zip(&mask.data) {
                        let value = if content.invert { 1.0 - value } else { *value };
                        *out = (value * level + 0.5) as u8;
                    }
                } else {
                    frame.fill(0);
                }
                sink.write(&frame)?;
                report(n as f64 / frames as f64);
            }
            sink.finish()?;
        }
        layers.push(TrackerLayer {
            path,
            effect,
            width: source.width,
            height: source.height,
            shift_sec,
        });
    }
    Ok(layers)
}

/// Gráfico anclado a una zona, dibujado sobre un lienzo transparente.
#[derive(Debug, Clone, PartialEq)]
pub struct AnchoredGraphicLayer {
    pub path: PathBuf,
    /// Instante de la timeline del primer fotograma, un cuarto de fotograma
    /// antes: así gana tanto si FFmpeg toma el anterior como el más cercano.
    pub start_sec: f64,
}

/// Dibuja un gráfico siguiendo su recorrido. `raster` es el SVG o la imagen.
#[allow(clippy::too_many_arguments)]
pub fn render_anchored_graphic(
    ffmpeg: &str,
    graphic: &EditorGraphic,
    raster: &Path,
    canvas: &EditorCanvas,
    total_sec: f64,
    path: PathBuf,
    cancelled: &dyn Fn() -> bool,
    on_progress: &mut dyn FnMut(f64),
) -> Result<Option<AnchoredGraphicLayer>> {
    let Some((start, end)) = graphic.clamp_times(total_sec) else {
        return Ok(None);
    };
    let fps = exact_fps(canvas.fps.clamp(1.0, 240.0));
    let (width, height) = (canvas.width as usize, canvas.height as usize);
    let (_, _, box_w, box_h) = graphic_pixel_box(graphic, canvas.width, canvas.height);
    let largest = graphic
        .anchor_path
        .iter()
        .map(|frame| frame[3])
        .fold(0.05, f64::max)
        .max(max_animation_scale(graphic))
        .min(4.0)
        .min(4096.0 / box_w.max(box_h) as f64);
    let size = [box_w, box_h].map(|side| ((side as f64 * largest).ceil() as usize).max(2));
    let extension = raster
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let animated = matches!(extension.as_str(), "gif" | "apng" | "webp");

    let mut command = Command::new(ffmpeg);
    command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    if animated {
        command.args(["-stream_loop", "-1"]);
    } else if extension == "svg" {
        // Un vector se dibuja ya al tamaño final, sin perder nitidez.
        command.args([
            "-width",
            &size[0].to_string(),
            "-height",
            &size[1].to_string(),
        ]);
    }
    command.arg("-i").arg(raster).args(["-an", "-map", "0:v:0"]);
    let mut filter = format!(
        "format=rgba,scale={0}:{1}:force_original_aspect_ratio=decrease,pad={0}:{1}:(ow-iw)/2:(oh-ih)/2:color=black@0",
        size[0], size[1]
    );
    if animated {
        filter.push_str(&format!(",fps={}", fps_ratio(fps)));
    } else {
        command.args(["-frames:v", "1"]);
    }
    let child = command
        .args([
            "-vf", &filter, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|source| Error::Process {
            tool: "ffmpeg".to_string(),
            source,
        })?;
    let mut source = RasterStream(child);
    let mut pixels = vec![0u8; size[0] * size[1] * 4];
    if !source.read(&mut pixels) {
        return Err(Error::Other(
            "No se pudo leer un gráfico anclado a una zona.".to_string(),
        ));
    }

    let first = (start * fps).floor();
    let frames = ((end - start) * fps).ceil() as usize + 2;
    let mut sink = LayerSink::open(ffmpeg, &path, "rgba", width, height, fps)?;
    let mut frame = vec![0u8; width * height * 4];
    let mut mask = MaskPainter::new(width, height);
    let mut next = vec![0u8; if animated { pixels.len() } else { 0 }];
    let has_anchor = !graphic.anchor_path.is_empty();
    let (base_x, base_y, base_w, base_h) = graphic.safe_box();
    for n in 0..frames {
        if cancelled() {
            return Err(Error::Other("Exportación cancelada.".to_string()));
        }
        frame.fill(0);
        let time = (first + n as f64) / fps;
        let animation = evaluate_graphic_animations(graphic, time);
        let state = if has_anchor {
            anchor_at(&graphic.anchor_path, time).map(|[_, x, y, scale, angle]| {
                (
                    x + animation.dx,
                    y + animation.dy,
                    scale * animation.scale,
                    angle + graphic.rotation + animation.rotation,
                )
            })
        } else {
            Some((
                base_x + base_w / 2.0 + animation.dx,
                base_y + base_h / 2.0 + animation.dy,
                animation.scale,
                graphic.rotation + animation.rotation,
            ))
        };
        if let Some((x, y, scale, angle)) = state {
            let opacity = animation.opacity.clamp(0.0, 1.0);
            if opacity > 0.001 {
                let (sin, cos) = angle.to_radians().sin_cos();
                let (half_w, half_h) =
                    (box_w as f64 * scale / 2.0, box_h as f64 * scale / 2.0);
                let corners = [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)].map(
                    |(u, v)| {
                        let (dx, dy) = (u * half_w, v * half_h);
                        [
                            x * width as f64 + dx * cos - dy * sin,
                            y * height as f64 + dx * sin + dy * cos,
                        ]
                    },
                );
                mask.fill(&corners, 0.0);
                warp_into(
                    &mut frame,
                    width,
                    height,
                    &pixels,
                    (size[0], size[1]),
                    &quad_from_points(corners),
                    (1.0, 1.0),
                    &mask,
                    opacity,
                );
            }
        }
        sink.write(&frame)?;
        if animated && source.read(&mut next) {
            std::mem::swap(&mut pixels, &mut next);
        }
        on_progress(n as f64 / frames as f64);
    }
    sink.finish()?;
    Ok(Some(AnchoredGraphicLayer {
        path,
        start_sec: (first - LEAD) / fps,
    }))
}

struct RasterStream(Child);

impl RasterStream {
    fn read(&mut self, pixels: &mut [u8]) -> bool {
        self.0
            .stdout
            .as_mut()
            .is_some_and(|stdout| stdout.read_exact(pixels).is_ok())
    }
}

impl Drop for RasterStream {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn fit_side(source: LayerSource, long_side: f64) -> (usize, usize) {
    let long = source.width.max(source.height).max(1) as f64;
    let scale = (long_side / long).min(1.0);
    let fit = |size: u32| ((size as f64 * scale).round() as usize).max(2);
    (fit(source.width), fit(source.height))
}

/// FFmpeg comprimiendo sin pérdida lo que se le envía.
pub(crate) struct LayerSink {
    child: Child,
}

impl LayerSink {
    pub(crate) fn open(
        ffmpeg: &str,
        path: &Path,
        format: &str,
        width: usize,
        height: usize,
        fps: f64,
    ) -> Result<Self> {
        let child = Command::new(ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y"])
            .args(["-f", "rawvideo", "-pix_fmt", format])
            .args(["-s", &format!("{width}x{height}"), "-r", &fps_ratio(fps)])
            .args(["-i", "pipe:0", "-c:v", "ffv1", "-level", "3", "-g", "1"])
            .args(["-slices", "16", "-threads", "8"])
            .args(["-pix_fmt", if format == "rgba" { "bgra" } else { format }])
            .args(["-f", "matroska"])
            .arg(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|source| Error::Process {
                tool: "ffmpeg".to_string(),
                source,
            })?;
        Ok(Self { child })
    }

    pub(crate) fn write(&mut self, frame: &[u8]) -> Result<()> {
        let written = match self.child.stdin.as_mut() {
            Some(stdin) => stdin.write_all(frame).is_ok(),
            None => false,
        };
        if written { Ok(()) } else { Err(self.failure()) }
    }

    pub(crate) fn finish(mut self) -> Result<()> {
        drop(self.child.stdin.take());
        let status = self.child.wait()?;
        if status.success() {
            Ok(())
        } else {
            Err(self.failure())
        }
    }

    fn failure(&mut self) -> Error {
        drop(self.child.stdin.take());
        let mut message = String::new();
        if let Some(stderr) = self.child.stderr.as_mut() {
            let _ = stderr.read_to_string(&mut message);
        }
        let message = message.trim();
        Error::EncodeFailed(if message.is_empty() {
            "no se pudo escribir una capa de seguimiento".to_string()
        } else {
            message.to_string()
        })
    }
}

impl Drop for LayerSink {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}

/// Dibuja la forma de una zona como cobertura 0–1 con borde suave.
struct MaskPainter {
    width: usize,
    height: usize,
    data: Vec<f32>,
    /// Zona que se pintó, para limpiar solo eso: x0, y0, x1, y1.
    dirty: (usize, usize, usize, usize),
    scratch: Vec<f32>,
}

const SUB_ROWS: usize = 4;

impl MaskPainter {
    fn new(width: usize, height: usize) -> Self {
        Self {
            width,
            height,
            data: vec![0.0; width * height],
            dirty: (0, 0, 0, 0),
            scratch: Vec::new(),
        }
    }

    fn paint(&mut self, tracker: &EditorTracker, time_sec: f64) {
        let motion = tracker.motion_at(time_sec);
        let outline: Vec<Point> = tracker
            .expanded_outline()
            .iter()
            .map(|point| {
                let p = motion.apply(*point);
                [p[0] * self.width as f64, p[1] * self.height as f64]
            })
            .collect();
        self.fill(&outline, feather_sigma(tracker.feather, self.height as f64));
    }

    fn fill(&mut self, outline: &[Point], sigma: f64) {
        let (x0, y0, x1, y1) = self.dirty;
        for y in y0..y1 {
            self.data[y * self.width + x0..y * self.width + x1].fill(0.0);
        }
        self.dirty = (0, 0, 0, 0);
        if outline.len() < 3 || outline.iter().flatten().any(|value| !value.is_finite()) {
            return;
        }
        let pad = (sigma * 3.0).ceil() + 1.0;
        let range = |axis: usize, limit: usize| {
            let low = outline.iter().map(|p| p[axis]).fold(f64::MAX, f64::min);
            let high = outline.iter().map(|p| p[axis]).fold(f64::MIN, f64::max);
            (
                (low - pad).floor().clamp(0.0, limit as f64) as usize,
                (high + pad).ceil().clamp(0.0, limit as f64) as usize,
            )
        };
        let (x0, x1) = range(0, self.width);
        let (y0, y1) = range(1, self.height);
        if x0 >= x1 || y0 >= y1 {
            return;
        }
        self.dirty = (x0, y0, x1, y1);

        let mut crossings: Vec<(f64, i32)> = Vec::new();
        for y in y0..y1 {
            let row = &mut self.data[y * self.width..(y + 1) * self.width];
            for sub in 0..SUB_ROWS {
                let line = y as f64 + (sub as f64 + 0.5) / SUB_ROWS as f64;
                crossings.clear();
                for (index, a) in outline.iter().enumerate() {
                    let b = outline[(index + 1) % outline.len()];
                    if (a[1] <= line) != (b[1] <= line) {
                        let x = a[0] + (line - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
                        crossings.push((x, if b[1] > a[1] { 1 } else { -1 }));
                    }
                }
                crossings.sort_by(|a, b| a.0.total_cmp(&b.0));
                let mut winding = 0;
                for pair in crossings.windows(2) {
                    winding += pair[0].1;
                    if winding == 0 {
                        continue;
                    }
                    let from = pair[0].0.clamp(0.0, self.width as f64);
                    let to = pair[1].0.clamp(0.0, self.width as f64);
                    let (first, last) = (from.floor() as usize, to.ceil() as usize);
                    for (x, value) in row.iter_mut().enumerate().take(last).skip(first) {
                        let covered = (to.min(x as f64 + 1.0) - from.max(x as f64)).max(0.0);
                        *value += (covered / SUB_ROWS as f64) as f32;
                    }
                }
            }
            for value in &mut row[x0..x1] {
                *value = value.min(1.0);
            }
        }
        if sigma > 0.3 {
            self.soften(sigma);
        }
    }

    /// Tres pasadas de media móvil equivalen a un desenfoque gaussiano.
    fn soften(&mut self, sigma: f64) {
        let (x0, y0, x1, y1) = self.dirty;
        let (w, h) = (x1 - x0, y1 - y0);
        let radius = (((4.0 * sigma * sigma + 1.0).sqrt() - 1.0) / 2.0)
            .round()
            .max(1.0) as usize;
        self.scratch.resize(w.max(h), 0.0);
        for _ in 0..3 {
            for y in y0..y1 {
                let start = y * self.width + x0;
                box_blur(&mut self.data, start, 1, w, radius, &mut self.scratch);
            }
            for x in x0..x1 {
                let start = y0 * self.width + x;
                box_blur(
                    &mut self.data,
                    start,
                    self.width,
                    h,
                    radius,
                    &mut self.scratch,
                );
            }
        }
    }
}

/// Media móvil; al llegar al borde se repite el último valor.
fn box_blur(
    data: &mut [f32],
    start: usize,
    stride: usize,
    count: usize,
    radius: usize,
    scratch: &mut [f32],
) {
    for (index, value) in scratch[..count].iter_mut().enumerate() {
        *value = data[start + index * stride];
    }
    let at = |index: isize| scratch[index.clamp(0, count as isize - 1) as usize] as f64;
    let radius = radius as isize;
    let size = (2 * radius + 1) as f64;
    let mut sum: f64 = (-radius..=radius).map(at).sum();
    for index in 0..count as isize {
        data[start + index as usize * stride] = (sum / size) as f32;
        sum += at(index + radius + 1) - at(index - radius);
    }
}

/// Recorte del contenido que se ve en la caja: centro fijo y escala por eje.
pub(crate) fn content_scale(fit: ContentFit, content: f64, zone: f64) -> (f64, f64) {
    match fit {
        ContentFit::Stretch => (1.0, 1.0),
        ContentFit::Cover if content > zone => (zone / content, 1.0),
        ContentFit::Cover => (1.0, content / zone),
        ContentFit::Contain if content > zone => (1.0, content / zone),
        ContentFit::Contain => (zone / content, 1.0),
    }
}

fn side_lengths(quad: &Quad, width: f64, height: f64) -> (f64, f64) {
    let p = quad_points(quad).map(|p| [p[0] * width, p[1] * height]);
    let side = |a: Point, b: Point| (a[0] - b[0]).hypot(a[1] - b[1]);
    (
        (side(p[0], p[1]) + side(p[3], p[2])) / 2.0,
        (side(p[0], p[3]) + side(p[1], p[2])) / 2.0,
    )
}

/// Fotogramas RGBA de la imagen o el video que se inserta en la zona.
struct ContentReader<'a> {
    ffmpeg: &'a str,
    tracker: &'a EditorTracker,
    asset: &'a EditorAsset,
    fps: f64,
    still: bool,
    duration: f64,
    base: Quad,
    size: (usize, usize),
    uv: (f64, f64),
    canvas: (f64, f64),
    pixels: Vec<u8>,
    loaded: Option<i64>,
    stream: Option<(Child, ChildStdout)>,
}

impl<'a> ContentReader<'a> {
    fn new(
        ffmpeg: &'a str,
        tracker: &'a EditorTracker,
        asset: &'a EditorAsset,
        clip: &EditorClip,
        width: usize,
        height: usize,
        fps: f64,
    ) -> Result<Self> {
        if asset.width == 0 || asset.height == 0 {
            return Err(Error::Other(format!(
                "No se conoce el tamaño de {}.",
                asset.path
            )));
        }
        let base = upright_quad(
            &tracker.content_quad(),
            clip.flip_h,
            clip.flip_v,
            clip.rotation,
        );
        let canvas = (width as f64, height as f64);
        let (zone_w, zone_h) = side_lengths(&base, canvas.0, canvas.1);
        let aspect = asset.width as f64 / asset.height as f64;
        let uv = content_scale(tracker.content.fit, aspect, zone_w / zone_h.max(1e-6));
        // Reducir de antemano hasta el mayor tamaño en pantalla evita dientes.
        let mut largest = (zone_w, zone_h);
        for sample in &tracker.samples {
            let quad = tracker.motion_at(sample.time_sec).map_quad(&base);
            let (w, h) = side_lengths(&quad, canvas.0, canvas.1);
            if w.is_finite() && h.is_finite() {
                largest = (largest.0.max(w), largest.1.max(h));
            }
        }
        let shrink = (largest.0 / uv.0 / asset.width as f64)
            .max(largest.1 / uv.1 / asset.height as f64)
            .clamp(0.01, 1.0);
        let size = (
            ((asset.width as f64 * shrink).round() as usize).max(2),
            ((asset.height as f64 * shrink).round() as usize).max(2),
        );
        let still = asset.kind == EditorAssetKind::Image && !asset.animated;
        Ok(Self {
            ffmpeg,
            tracker,
            asset,
            fps,
            still,
            duration: (asset.duration_sec - tracker.content.content_start_sec).max(1.0 / fps),
            base,
            size,
            uv,
            canvas,
            pixels: vec![0; size.0 * size.1 * 4],
            loaded: None,
            stream: None,
        })
    }

    /// Carga el fotograma de ese instante y devuelve dónde va, en píxeles.
    /// `None` si en ese momento no hay nada que mostrar.
    fn prepare(&mut self, time_sec: f64) -> Result<Option<Quad>> {
        let content = &self.tracker.content;
        let index = if self.still {
            0
        } else {
            let start = self.tracker.start_sec.max(content.anchor_sec);
            let elapsed = (time_sec - start).max(0.0);
            let count = (self.duration * self.fps).floor().max(1.0) as i64;
            let index = (elapsed * self.fps).round() as i64;
            match content.on_end {
                _ if index < count => index,
                ContentEnd::Loop => index % count,
                ContentEnd::Freeze => count - 1,
                ContentEnd::Hide => return Ok(None),
            }
        };
        if self.loaded != Some(index) {
            self.load(index)?;
        }
        let quad = self.tracker.motion_at(time_sec).map_quad(&self.base);
        let mut pixels = quad;
        for (k, value) in pixels.iter_mut().enumerate() {
            *value *= if k % 2 == 0 {
                self.canvas.0
            } else {
                self.canvas.1
            };
        }
        Ok(Some(pixels))
    }

    fn load(&mut self, index: i64) -> Result<()> {
        if self.stream.is_none() || self.loaded.is_none_or(|last| last + 1 != index) {
            self.open(index)?;
        }
        let read = match self.stream.as_mut() {
            Some((_, stdout)) => stdout.read_exact(&mut self.pixels).is_ok(),
            None => false,
        };
        // Si el archivo acaba un poco antes de lo anunciado se repite el último.
        if !read && self.loaded.is_none() {
            return Err(Error::Other(format!(
                "No se pudo leer {} para insertarlo en la zona.",
                self.asset.path
            )));
        }
        self.loaded = Some(index);
        Ok(())
    }

    fn open(&mut self, index: i64) -> Result<()> {
        self.close();
        let mut command = Command::new(self.ffmpeg);
        command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
        let start = self.tracker.content.content_start_sec + index as f64 / self.fps;
        if !self.still && start > 0.0 {
            command.args(["-ss", &format!("{:.6}", (start - 0.25 / self.fps).max(0.0))]);
        }
        let (width, height) = self.size;
        let mut filter = String::new();
        if !self.still {
            filter.push_str(&format!("fps={},", fps_ratio(self.fps)));
        }
        if self.asset.is_hdr {
            filter.push_str(crate::editor::TONEMAP_FILTER);
            filter.push(',');
        }
        filter.push_str(&format!("scale={width}:{height}:flags=area,format=rgba"));
        command.args(["-i", &self.asset.path, "-an", "-sn", "-map", "0:v:0"]);
        if self.still {
            command.args(["-frames:v", "1"]);
        }
        let mut child = command
            .args([
                "-vf", &filter, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|source| Error::Process {
                tool: "ffmpeg".to_string(),
                source,
            })?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| Error::Other("FFmpeg no entregó fotogramas.".to_string()))?;
        self.stream = Some((child, stdout));
        Ok(())
    }

    fn close(&mut self) {
        if let Some((mut child, stdout)) = self.stream.take() {
            drop(stdout);
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for ContentReader<'_> {
    fn drop(&mut self) {
        self.close();
    }
}

/// Deforma una imagen RGBA hasta `quad` y la recorta con la máscara.
#[allow(clippy::too_many_arguments)]
fn warp_into(
    frame: &mut [u8],
    width: usize,
    height: usize,
    pixels: &[u8],
    size: (usize, usize),
    quad: &Quad,
    uv: (f64, f64),
    mask: &MaskPainter,
    opacity: f64,
) {
    let Some(back) =
        Homography::quad_to_quad(&UNIT_QUAD, quad).and_then(|forward| forward.inverse())
    else {
        return;
    };
    let (x0, y0, x1, y1) = mask.dirty;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    debug_assert!(frame.len() == width * height * 4);
    let rows = &mut frame[y0 * width * 4..y1 * width * 4];
    let band = (y1 - y0).div_ceil(THREADS);
    std::thread::scope(|scope| {
        for (part, chunk) in rows.chunks_mut(band * width * 4).enumerate() {
            let back = &back;
            scope.spawn(move || {
                for (offset, row) in chunk.chunks_mut(width * 4).enumerate() {
                    let y = y0 + part * band + offset;
                    for x in x0..x1 {
                        let cover = mask.data[y * width + x] as f64 * opacity;
                        if cover <= 0.002 {
                            continue;
                        }
                        let at = back.apply([x as f64 + 0.5, y as f64 + 0.5]);
                        let u = (at[0] - 0.5) * uv.0 + 0.5;
                        let v = (at[1] - 0.5) * uv.1 + 0.5;
                        let color = sample_rgba(pixels, size, u, v);
                        let out = &mut row[x * 4..x * 4 + 4];
                        out[0] = color[0] as u8;
                        out[1] = color[1] as u8;
                        out[2] = color[2] as u8;
                        out[3] = (color[3] as f64 * cover + 0.5).min(255.0) as u8;
                    }
                }
            });
        }
    });
}

/// Bilineal con alfa premultiplicado; fuera de la imagen es transparente.
fn sample_rgba(pixels: &[u8], size: (usize, usize), u: f64, v: f64) -> [f32; 4] {
    let x = u * size.0 as f64 - 0.5;
    let y = v * size.1 as f64 - 0.5;
    let (fx, fy) = (x.floor(), y.floor());
    if fx < -1.0 || fy < -1.0 || fx >= size.0 as f64 || fy >= size.1 as f64 {
        return [0.0; 4];
    }
    let (ax, ay) = ((x - fx) as f32, (y - fy) as f32);
    let mut sum = [0f32; 4];
    for (dx, dy, weight) in [
        (0, 0, (1.0 - ax) * (1.0 - ay)),
        (1, 0, ax * (1.0 - ay)),
        (0, 1, (1.0 - ax) * ay),
        (1, 1, ax * ay),
    ] {
        let (px, py) = (fx as i64 + dx, fy as i64 + dy);
        if px < 0 || py < 0 || px >= size.0 as i64 || py >= size.1 as i64 {
            continue;
        }
        let index = (py as usize * size.0 + px as usize) * 4;
        let alpha = pixels[index + 3] as f32 * weight;
        for channel in 0..3 {
            sum[channel] += pixels[index + channel] as f32 * alpha;
        }
        sum[3] += alpha;
    }
    if sum[3] > 0.0 {
        for channel in 0..3 {
            sum[channel] /= sum[3];
        }
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn polygon_coverage_matches_its_area() {
        let mut mask = MaskPainter::new(100, 80);
        mask.fill(
            &[[10.5, 10.0], [50.5, 10.0], [50.5, 30.0], [10.5, 30.0]],
            0.0,
        );
        let total: f32 = mask.data.iter().sum();
        assert!((total - 800.0).abs() < 0.5, "{total}");
        assert!((mask.data[20 * 100 + 10] - 0.5).abs() < 0.01);
        // Al repintar no quedan restos, y el borde suave conserva el área.
        mask.fill(
            &[[60.0, 40.0], [80.0, 40.0], [80.0, 60.0], [60.0, 60.0]],
            3.0,
        );
        let total: f32 = mask.data.iter().sum();
        assert!((total - 400.0).abs() < 4.0, "{total}");
        assert_eq!(mask.data[20 * 100 + 20], 0.0);
    }

    #[test]
    fn warp_places_the_image_inside_the_quad() {
        let mut mask = MaskPainter::new(40, 40);
        mask.fill(
            &[[10.0, 10.0], [30.0, 10.0], [30.0, 30.0], [10.0, 30.0]],
            0.0,
        );
        // Izquierda roja y derecha azul.
        let pixels: Vec<u8> = (0..16)
            .flat_map(|i| {
                if i % 4 < 2 {
                    [255, 0, 0, 255]
                } else {
                    [0, 0, 255, 255]
                }
            })
            .collect();
        let mut frame = vec![0u8; 40 * 40 * 4];
        let quad = [10.0, 10.0, 30.0, 10.0, 30.0, 30.0, 10.0, 30.0];
        warp_into(
            &mut frame,
            40,
            40,
            &pixels,
            (4, 4),
            &quad,
            (1.0, 1.0),
            &mask,
            1.0,
        );
        let at = |x: usize, y: usize| &frame[(y * 40 + x) * 4..(y * 40 + x) * 4 + 4];
        assert_eq!(at(13, 20), [255, 0, 0, 255]);
        assert_eq!(at(27, 20), [0, 0, 255, 255]);
        assert_eq!(at(5, 20), [0, 0, 0, 0]);
    }

    #[test]
    fn cover_and_contain_keep_proportions() {
        assert_eq!(content_scale(ContentFit::Cover, 2.0, 1.0), (0.5, 1.0));
        assert_eq!(content_scale(ContentFit::Contain, 2.0, 1.0), (1.0, 2.0));
        assert_eq!(content_scale(ContentFit::Stretch, 2.0, 1.0), (1.0, 1.0));
    }
}

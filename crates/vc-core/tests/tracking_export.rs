//! Exporta de verdad un cuadrado blanco en movimiento tapado con una zona roja
//! y comprueba, fotograma a fotograma, que nunca asoma.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use vc_core::tracking::{AnchoredGraphicLayer, LayerSource, render_clip_layers};
use vc_core::{
    EditorExportQuality, EditorProject, TrackingLayers, build_editor_args_with_tracking,
};

const W: usize = 320;
const H: usize = 180;
const FRAMES: usize = 60;
const SIDE: usize = 40;

/// Se mueve 4 px por fotograma: un fotograma de desfase se nota.
fn position(frame: usize) -> (usize, usize) {
    (20 + frame * 4 % 200, 30 + (frame * 2) % 80)
}

struct Setup {
    directory: PathBuf,
    ffmpeg: String,
    video: PathBuf,
}

impl Setup {
    fn new(name: &str) -> Option<Self> {
        let ffmpeg = vc_core::util::ffmpeg_bin()?.to_string_lossy().to_string();
        let directory =
            std::env::temp_dir().join(format!("vc-tracking-test-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let video = directory.join("in.mkv");
        let mut child = Command::new(&ffmpeg)
            .args([
                "-loglevel",
                "error",
                "-y",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "gray",
            ])
            .args(["-s", &format!("{W}x{H}"), "-r", "30000/1001", "-i", "-"])
            .args(["-c:v", "ffv1", "-pix_fmt", "yuv420p"])
            .arg(&video)
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        for frame in 0..FRAMES {
            let (px, py) = position(frame);
            let bytes: Vec<u8> = (0..W * H)
                .map(|i| {
                    let (x, y) = (i % W, i / W);
                    let inside = (px..px + SIDE).contains(&x) && (py..py + SIDE).contains(&y);
                    if inside { 235 } else { 16 }
                })
                .collect();
            stdin.write_all(&bytes).unwrap();
        }
        drop(stdin);
        assert!(child.wait().unwrap().success());
        Some(Self {
            directory,
            ffmpeg,
            video,
        })
    }

    fn samples(&self) -> serde_json::Value {
        (0..FRAMES)
            .map(|frame| {
                let (x, y) = position(frame);
                let (l, t) = (x as f64 / W as f64, y as f64 / H as f64);
                let (r, b) = (l + SIDE as f64 / W as f64, t + SIDE as f64 / H as f64);
                serde_json::json!({
                    "timeSec": frame as f64 * 1001.0 / 30000.0,
                    "quad": [l, t, r, t, r, b, l, b],
                    "confidence": 1.0,
                })
            })
            .collect()
    }

    fn tracker(&self, content: serde_json::Value) -> serde_json::Value {
        let samples = self.samples();
        let quad = samples[0]["quad"].clone();
        let at = |k: usize| quad[k].as_f64().unwrap();
        serde_json::json!({
            "id": "t",
            "shape": { "kind": "rect", "points": (0..4)
                .map(|k| serde_json::json!({ "x": at(k * 2), "y": at(k * 2 + 1) }))
                .collect::<Vec<_>>() },
            "refQuad": quad,
            "samples": samples,
            "content": content,
            "expand": 4.0,
        })
    }

    /// Exporta con los cambios dados en el clip y devuelve los fotogramas RGB.
    fn export(&self, clip_patch: serde_json::Value, tracker: serde_json::Value) -> Vec<Vec<u8>> {
        self.export_with(clip_patch, tracker, serde_json::json!([]), HashMap::new())
    }

    fn export_with(
        &self,
        clip_patch: serde_json::Value,
        tracker: serde_json::Value,
        graphics: serde_json::Value,
        graphic_layers: HashMap<String, AnchoredGraphicLayer>,
    ) -> Vec<Vec<u8>> {
        let mut clip = serde_json::json!({
            "id": "c", "assetId": "a", "trackId": "V1", "startSec": 0.0,
            "trimStartSec": 0.0, "trimEndSec": 1.9, "fit": "fit",
            "transform": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0, "opacity": 1.0 },
            "trackers": [tracker],
        });
        for (key, value) in clip_patch.as_object().unwrap() {
            clip[key] = value.clone();
        }
        let project: EditorProject = serde_json::from_value(serde_json::json!({
            "canvas": { "width": W, "height": H, "fps": 29.97 },
            "videoTracks": [
                { "id": "V1", "name": "V1" }, { "id": "V2", "name": "V2" }
            ],
            "clips": [clip],
            "graphics": graphics,
            "assets": [
                { "id": "a", "kind": "video", "path": self.video, "width": W, "height": H,
                  "durationSec": 2.0 },
                { "id": "img", "kind": "image", "path": self.directory.join("img.png"),
                  "width": 64, "height": 64 },
            ],
        }))
        .unwrap();
        let layers = render_clip_layers(
            &self.ffmpeg,
            &project.clips[0],
            &project.assets,
            LayerSource {
                width: W as u32,
                height: H as u32,
                fps: 30000.0 / 1001.0,
            },
            &|index| self.directory.join(format!("layer{index}.mkv")),
            &|| false,
            &mut |_| {},
        )
        .unwrap();
        let output = self.directory.join("out.mp4");
        let args = build_editor_args_with_tracking(
            &project,
            EditorExportQuality::High,
            None,
            Default::default(),
            Default::default(),
            None,
            "libx264",
            Default::default(),
            &HashMap::new(),
            &TrackingLayers {
                clips: HashMap::from([("c".to_string(), layers)]),
                graphics: graphic_layers,
            },
            &output,
        )
        .unwrap();
        run(&self.ffmpeg, &args);
        decode(&self.ffmpeg, &output)
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

fn run(ffmpeg: &str, args: &[String]) {
    let result = Command::new(ffmpeg).args(args).output().unwrap();
    assert!(
        result.status.success(),
        "{}\n{}",
        args.join(" "),
        String::from_utf8_lossy(&result.stderr)
    );
}

fn decode(ffmpeg: &str, path: &Path) -> Vec<Vec<u8>> {
    let result = Command::new(ffmpeg)
        .args(["-loglevel", "error", "-i"])
        .arg(path)
        .args(["-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
        .output()
        .unwrap();
    result
        .stdout
        .chunks_exact(W * H * 3)
        .map(<[u8]>::to_vec)
        .collect()
}

fn count(frame: &[u8], matches: impl Fn(&[u8]) -> bool) -> usize {
    frame.chunks_exact(3).filter(|p| matches(p)).count()
}

fn white(p: &[u8]) -> bool {
    p[0] > 150 && p[1] > 150 && p[2] > 150
}

fn red(p: &[u8]) -> bool {
    p[0] > 150 && p[1] < 90 && p[2] < 90
}

fn solid() -> serde_json::Value {
    serde_json::json!({ "kind": "solid", "color": "#ff0000" })
}

fn assert_covered(name: &str, patch: serde_json::Value, scale: f64) {
    let Some(setup) = Setup::new(name) else {
        return;
    };
    let frames = setup.export(patch.clone(), setup.tracker(solid()));
    assert!(
        frames.len() > 20,
        "{name}: solo {} fotogramas",
        frames.len()
    );
    let mut hidden = setup.tracker(solid());
    hidden["enabled"] = false.into();
    let plain = setup.export(patch, hidden);
    assert_eq!(frames.len(), plain.len(), "{name}: cambia la duración");
    let expected = (SIDE * SIDE) as f64 * 1.08 * 1.08 * scale;
    for (index, frame) in frames.iter().enumerate() {
        let shown = count(frame, white);
        assert!(shown <= 6, "{name}: asoman {shown} px en {index}");
        if plain
            .get(index)
            .is_none_or(|frame| count(frame, white) == 0)
        {
            println!("{name}: {index} sin imagen también sin seguimiento");
            continue;
        }
        let covered = count(frame, red) as f64;
        if std::env::var("VC_DEBUG").is_ok() {
            println!(
                "{name} {index}: blanco {} rojo {covered}",
                count(frame, white)
            );
        }
        assert!(
            (covered - expected).abs() < expected * 0.2,
            "{name}: zona de {covered} px en {index}, se esperaban {expected}"
        );
    }
}

#[test]
fn covers_the_whole_clip() {
    assert_covered("base", serde_json::json!({}), 1.0);
}

#[test]
fn covers_when_the_trim_falls_between_frames() {
    assert_covered("trim", serde_json::json!({ "trimStartSec": 0.45 }), 1.0);
    assert_covered("trim2", serde_json::json!({ "trimStartSec": 0.352 }), 1.0);
}

#[test]
fn covers_in_slow_motion() {
    assert_covered("slow", serde_json::json!({ "speed": 0.5 }), 1.0);
}

#[test]
fn covers_with_a_speed_ramp() {
    assert_covered(
        "ramp",
        serde_json::json!({ "speedKeyframes": [
            { "progress": 0.0, "speed": 0.5 }, { "progress": 1.0, "speed": 2.0 }
        ] }),
        1.0,
    );
}

#[test]
fn covers_mirrored_and_as_picture_in_picture() {
    assert_covered("flip", serde_json::json!({ "flipH": true }), 1.0);
    assert_covered(
        "pip",
        serde_json::json!({
            "trackId": "V2",
            "transform": { "x": 0.2, "y": 0.2, "width": 0.5, "height": 0.5, "opacity": 1.0 }
        }),
        0.25,
    );
}

/// Como graba un celular: el archivo guarda la imagen girada y una marca que
/// la endereza. Las coordenadas son las de la imagen ya derecha.
#[test]
fn covers_a_phone_video_with_rotation_metadata() {
    let Some(mut setup) = Setup::new("phone") else {
        return;
    };
    let turned = setup.directory.join("turned.mp4");
    let phone = setup.directory.join("phone.mp4");
    let text = |path: &Path| path.to_string_lossy().to_string();
    let args = |list: &[&str]| list.iter().map(|v| v.to_string()).collect::<Vec<_>>();
    run(
        &setup.ffmpeg,
        &args(&[
            "-loglevel",
            "error",
            "-y",
            "-i",
            &text(&setup.video),
            "-vf",
            "transpose=1",
            "-c:v",
            "libx264",
            "-crf",
            "1",
            "-preset",
            "ultrafast",
            &text(&turned),
        ]),
    );
    run(
        &setup.ffmpeg,
        &args(&[
            "-loglevel",
            "error",
            "-y",
            "-display_rotation",
            "90",
            "-i",
            &text(&turned),
            "-c",
            "copy",
            &text(&phone),
        ]),
    );
    let info = vc_core::probe_media(&text(&phone)).unwrap();
    assert_eq!(
        (info.display_width, info.display_height),
        (W as u32, H as u32)
    );
    setup.video = phone;
    let frames = setup.export(serde_json::json!({}), setup.tracker(solid()));
    for (index, frame) in frames.iter().enumerate() {
        assert!(count(frame, white) <= 6, "asoma en {index}");
        assert!(count(frame, red) > 1500, "sin zona en {index}");
    }
}

/// Un gráfico con el recorrido del cuadrado debe taparlo siempre.
#[test]
fn anchored_graphic_follows_its_path() {
    let Some(setup) = Setup::new("anchor") else {
        return;
    };
    let fps = 30000.0 / 1001.0;
    let path: Vec<[f64; 5]> = (0..FRAMES)
        .map(|frame| {
            let (x, y) = position(frame);
            let center = |at: usize, side: usize| (at as f64 + SIDE as f64 / 2.0) / side as f64;
            [frame as f64 / fps, center(x, W), center(y, H), 1.0, 0.0]
        })
        .collect();
    let (w, h) = (SIDE as f64 * 1.2 / W as f64, SIDE as f64 * 1.2 / H as f64);
    let graphic: vc_core::EditorGraphic = serde_json::from_value(serde_json::json!({
        "id": "g", "kind": "shape", "shape": "rect", "color": "#ff0000",
        "startSec": 0.0, "endSec": 1.9, "x": path[0][1] - w / 2.0, "y": path[0][2] - h / 2.0,
        "width": w, "height": h, "anchorPath": path,
    }))
    .unwrap();
    let svg = setup.directory.join("g.svg");
    std::fs::write(
        &svg,
        vc_core::graphic_svg(&graphic, W as u32, H as u32)
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    let canvas: vc_core::editor::EditorCanvas =
        serde_json::from_value(serde_json::json!({ "width": W, "height": H, "fps": 29.97 }))
            .unwrap();
    let layer = vc_core::tracking::render_anchored_graphic(
        &setup.ffmpeg,
        &graphic,
        &svg,
        &canvas,
        1.9,
        setup.directory.join("g.mkv"),
        &|| false,
        &mut |_| {},
    )
    .unwrap()
    .unwrap();
    let mut hidden = setup.tracker(solid());
    hidden["enabled"] = false.into();
    let frames = setup.export_with(
        serde_json::json!({}),
        hidden,
        serde_json::json!([serde_json::to_value(&path)
            .map(|path| serde_json::json!({
                "id": "g", "kind": "shape", "shape": "rect", "color": "#ff0000",
                "startSec": 0.0, "endSec": 1.9, "x": 0.0, "y": 0.0, "width": w, "height": h,
                "anchorPath": path,
            }))
            .unwrap()]),
        HashMap::from([("g".to_string(), layer)]),
    );
    assert!(frames.len() > 50);
    for (index, frame) in frames.iter().enumerate() {
        assert!(count(frame, white) <= 6, "asoma en {index}");
        assert!(count(frame, red) > 1500, "sin gráfico en {index}");
    }
}

#[test]
fn inverted_zone_hides_the_rest() {
    let Some(setup) = Setup::new("invert") else {
        return;
    };
    let mut content = solid();
    content["invert"] = true.into();
    for frame in setup.export(serde_json::json!({}), setup.tracker(content)) {
        assert!(count(&frame, white) > 1200);
        assert!(count(&frame, red) > W * H * 9 / 10);
    }
}

#[test]
fn blur_and_pixelate_dissolve_the_square() {
    for kind in ["blur", "pixelate"] {
        let Some(setup) = Setup::new(kind) else {
            return;
        };
        let mut tracker = setup.tracker(serde_json::json!({ "kind": kind, "strength": 100.0 }));
        tracker["expand"] = 25.0.into();
        let mut hidden = tracker.clone();
        hidden["enabled"] = false.into();
        let plain = setup.export(serde_json::json!({}), hidden);
        for (index, frame) in setup
            .export(serde_json::json!({}), tracker)
            .iter()
            .enumerate()
        {
            let changed = frame
                .iter()
                .zip(&plain[index])
                .filter(|(a, b)| a.abs_diff(**b) > 40)
                .count()
                / 3;
            assert!(
                changed > 500,
                "{kind}: solo cambian {changed} px en {index}"
            );
            let far = frame[..W * 3].iter().filter(|value| **value > 40).count();
            assert!(
                far < W,
                "{kind}: se altera el resto de la imagen en {index}"
            );
        }
    }
}

#[test]
fn image_follows_the_zone() {
    let Some(setup) = Setup::new("image") else {
        return;
    };
    run(
        &setup.ffmpeg,
        &[
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=red:s=32x64,pad=64:64:0:0:blue,format=rgba",
            "-frames:v",
            "1",
        ]
        .map(String::from)
        .into_iter()
        .chain([setup
            .directory
            .join("img.png")
            .to_string_lossy()
            .to_string()])
        .collect::<Vec<_>>(),
    );
    let content = serde_json::json!({ "kind": "image", "assetId": "img" });
    for flip in [false, true] {
        let frames = setup.export(
            serde_json::json!({ "flipH": flip }),
            setup.tracker(content.clone()),
        );
        for (index, frame) in frames.iter().enumerate() {
            assert!(count(frame, white) <= 6, "asoma en {index}");
            // Aunque el clip esté en espejo, la imagen se ve derecha.
            let center = |matches: fn(&[u8]) -> bool| {
                let xs: Vec<usize> = frame
                    .chunks_exact(3)
                    .enumerate()
                    .filter(|(_, p)| matches(p))
                    .map(|(i, _)| i % W)
                    .collect();
                assert!(xs.len() > 500);
                xs.iter().sum::<usize>() / xs.len()
            };
            let blue = center(|p| p[2] > 150 && p[0] < 90);
            assert!(
                center(red) < blue,
                "imagen invertida en {index} (espejo {flip})"
            );
        }
    }
}

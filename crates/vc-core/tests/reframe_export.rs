//! Exporta un paneo de auto-reframe y comprueba posición, corte y nitidez.

use std::path::Path;
use std::process::Command;
use vc_core::{EditorExportQuality, EditorProject, build_editor_args};

const W: usize = 180;
const H: usize = 320;
const FPS: f64 = 25.0;

fn run(ffmpeg: &Path, args: &[String]) -> Vec<u8> {
    let output = Command::new(ffmpeg).args(args).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    output.stdout
}

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

/// Fotogramas en gris de la exportación con esos puntos `(tiempo, x)`.
fn export(ffmpeg: &Path, dir: &Path, name: &str, points: &[(f64, f64)], opacity: f64) -> Vec<Vec<u8>> {
    // 1280×720 en 9:16: la imagen encajada se amplía (16/9)² para llenar.
    let scale = (16.0f64 / 9.0).powi(2);
    let last = points.len() - 1;
    let keyframes: Vec<_> = points
        .iter()
        .enumerate()
        .map(|(index, (time, x))| {
            serde_json::json!({
                "timeSec": time, "x": x, "y": 0.5 - scale / 2.0, "width": scale, "height": scale,
                "opacity": if index == last { opacity } else { 1.0 },
            })
        })
        .collect();
    let project: EditorProject = serde_json::from_value(serde_json::json!({
        "canvas": { "width": W, "height": H, "fps": FPS },
        "videoTracks": [{ "id": "V1", "name": "V1" }],
        "clips": [{
            "id": "c", "assetId": "a", "trackId": "V1", "startSec": 0.0, "trimStartSec": 0.0,
            "trimEndSec": 2.0, "fit": "fit", "transformKeyframes": keyframes,
            "transform": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0, "opacity": 1.0 },
        }],
        "assets": [{ "id": "a", "kind": "video", "path": dir.join("in.mkv"),
            "width": 1280, "height": 720, "durationSec": 2.0 }],
    }))
    .unwrap();
    let output = dir.join(name);
    run(ffmpeg, &build_editor_args(&project, EditorExportQuality::High, &output).unwrap());
    let raw = run(
        ffmpeg,
        &args(&["-v", "error", "-i", &output.to_string_lossy(), "-f", "rawvideo", "-pix_fmt", "gray", "-"]),
    );
    raw.chunks_exact(W * H).map(<[u8]>::to_vec).collect()
}

/// Centro horizontal de la barra blanca (0–1) y salto máximo de brillo.
fn bar(frame: &[u8]) -> (f64, i32) {
    let row = &frame[W * (H / 2)..W * (H / 2 + 1)];
    let (mut sum, mut weight, mut edge) = (0.0, 0.0, 0);
    for (x, value) in row.iter().enumerate() {
        if *value > 128 {
            sum += x as f64 + 0.5;
            weight += 1.0;
        }
        if x > 0 {
            edge = edge.max((*value as i32 - row[x - 1] as i32).abs());
        }
    }
    (if weight > 0.0 { sum / weight / W as f64 } else { -1.0 }, edge)
}

#[test]
fn el_paneo_coloca_salta_y_no_pierde_nitidez() {
    let Some(ffmpeg) = vc_core::util::ffmpeg_bin() else {
        return;
    };
    let dir = std::env::temp_dir().join(format!("vc-reframe-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // Barra blanca fija en 0,4–0,45 del ancho: su centro es 0,425.
    run(
        &ffmpeg,
        &args(&[
            "-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=1280x720:r=25:d=2",
            "-vf", "drawbox=x=512:y=0:w=64:h=720:color=white:t=fill", "-c:v", "ffv1",
            &dir.join("in.mkv").to_string_lossy(),
        ]),
    );
    let scale = (16.0f64 / 9.0).powi(2);
    // `x` que deja el punto `center` de la imagen en el centro del lienzo.
    let centered = |center: f64| 0.5 - center * scale;
    let points = [
        (0.0, centered(0.35)),
        (0.998, centered(0.5)),
        (1.0 - 0.02, centered(0.5)),
        (0.982, centered(0.425)),
        (2.0, centered(0.425)),
    ];
    let mut points = points.to_vec();
    points.remove(1);
    let sharp = export(&ffmpeg, &dir, "nuevo.mp4", &points, 1.0);
    // Una opacidad animada obliga a usar el camino general.
    let general = export(&ffmpeg, &dir, "general.mp4", &points, 0.99);
    assert!(sharp.len() >= 49 && general.len() >= 49);
    for index in 0..49 {
        let time = index as f64 / FPS;
        let center = if time < 0.981 { 0.35 + 0.15 * time / 0.98 } else { 0.425 };
        let expected = 0.5 + (0.425 - center) * scale;
        let (found, _) = bar(&sharp[index]);
        assert!((found - expected).abs() < 0.012, "{index}: {found} {expected}");
        let (other, _) = bar(&general[index]);
        assert!((found - other).abs() < 0.02, "{index}: {found} {other}");
    }
    assert!(bar(&sharp[40]).1 > bar(&general[40]).1 * 3 / 2, "{:?} {:?}", bar(&sharp[40]), bar(&general[40]));
    let _ = std::fs::remove_dir_all(&dir);
}

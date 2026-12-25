//! Visión local con el runtime instalado. Sin él, o sin FFmpeg, no comprueba nada.

use std::path::{Path, PathBuf};
use std::process::Command;
use vc_core::{VisionRequest, probe_media, vision};

fn ready() -> bool {
    vc_core::tools::vision_runtime_installed() && vc_core::util::ffmpeg_bin().is_some()
}

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("vc-vision-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn ffmpeg(args: &[&str], output: &Path) {
    let ok = Command::new(vc_core::util::ffmpeg_bin().unwrap())
        .args(["-v", "error", "-y"])
        .args(args)
        .arg(output)
        .status()
        .unwrap()
        .success();
    assert!(ok, "{args:?}");
}

#[test]
fn analiza_un_vertical_sin_deformarlo_y_se_cancela() {
    if !ready() {
        return;
    }
    let dir = folder("vertical");
    let video = dir.join("v.mp4");
    ffmpeg(&["-f", "lavfi", "-i", "testsrc2=s=360x640:r=30:d=3", "-pix_fmt", "yuv420p"], &video);
    let path = video.to_string_lossy().to_string();
    let info = probe_media(&video).unwrap();
    let copy = dir.join("copia.mkv");
    let request = VisionRequest {
        path: &path,
        start_sec: 0.5,
        duration_sec: 2.0,
        fps: 8.0,
        long_side: 960,
        plates: false,
        proxy: Some(&copy),
    };
    let mut last = 0.0;
    let frames = vision::detect(&request, &info, &|| false, &mut |value| last = value).unwrap();
    assert_eq!(frames.len(), 16);
    assert!((frames[4].time_sec - 1.0).abs() < 1e-9);
    assert_eq!(last, 1.0);
    let proxy = probe_media(&copy).unwrap();
    assert!((proxy.duration_sec - 2.0).abs() < 0.08, "{}", proxy.duration_sec);
    assert!((proxy.video.fps - 30.0).abs() < 0.01);
    let stopped = vision::detect(&request, &info, &|| true, &mut |_| {});
    assert!(matches!(stopped, Err(vc_core::Error::Cancelled)));
    let _ = std::fs::remove_dir_all(&dir);
}

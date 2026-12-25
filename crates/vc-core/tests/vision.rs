//! Visión local con el runtime instalado. Sin él, o sin FFmpeg, no comprueba nada.

use std::path::{Path, PathBuf};
use std::process::Command;
use vc_core::vision::{EnhanceRequest, enhance_faces};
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

#[test]
fn realzar_conserva_duracion_audio_y_color() {
    if !ready() {
        return;
    }
    let dir = folder("realce");
    for (name, pixel, codec, color) in [
        ("sdr.mkv", "yuv420p", "libx264", "bt709"),
        ("hdr.mkv", "yuv420p10le", "libx265", "bt2020nc"),
    ] {
        let source = dir.join(name);
        // FLAC en MKV: copiarlo a MP4 fallaba.
        ffmpeg(
            &[
                "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30000/1001:d=3",
                "-f", "lavfi", "-i", "sine=440:d=3",
                "-vf", &format!("scale=out_color_matrix={}:out_range=tv,format={pixel}", if color == "bt709" { "bt709" } else { "bt2020" }),
                "-c:v", codec, "-crf", "10", "-preset", "ultrafast",
                "-colorspace", color,
                "-color_primaries", if color == "bt709" { "bt709" } else { "bt2020" },
                "-color_trc", if color == "bt709" { "bt709" } else { "arib-std-b67" },
                "-color_range", "tv", "-c:a", "flac",
            ],
            &source,
        );
        let info = probe_media(&source).unwrap();
        let output = dir.join(format!("{name}.mp4"));
        let path = source.to_string_lossy().to_string();
        let request = EnhanceRequest { path: &path, start_sec: 1.0, duration_sec: 1.5, strength: 0.55 };
        enhance_faces(&request, &info, &output, &|| false, &mut |_| {}).unwrap();
        let made = probe_media(&output).unwrap();
        assert!((made.duration_sec - 1.5).abs() < 0.08, "{}", made.duration_sec);
        assert_eq!((made.display_width, made.display_height), (1280, 720));
        assert_eq!(made.video.pix_fmt, pixel);
        assert_eq!(made.video.color_space.as_deref(), Some(color));
        assert_eq!(made.video.color_transfer, info.video.color_transfer);
        assert!(made.audio.is_some());

        // Sin caras no debe cambiar nada: mismo fotograma, mismos colores. Tiempos
        // enteros: MKV y MP4 los redondean distinto y emparejarían mal.
        let log = Command::new(vc_core::util::ffmpeg_bin().unwrap())
            .args(["-hide_banner", "-ss", "1.0", "-t", "1.5", "-i"])
            .arg(&source)
            .arg("-i")
            .arg(&output)
            .args(["-lavfi", "[0:v]settb=1/1000,setpts=N*30[a];[1:v]settb=1/1000,setpts=N*30[b];[a][b]psnr", "-f", "null", "-"])
            .output()
            .unwrap();
        let log = String::from_utf8_lossy(&log.stderr).to_string();
        let average: f64 = log
            .split("average:")
            .nth(1)
            .and_then(|rest| rest.split_whitespace().next())
            .and_then(|value| value.parse().ok())
            .unwrap_or_else(|| panic!("{log}"));
        assert!(average > 38.0, "{name}: {average}");
        let stopped = enhance_faces(&request, &info, &output, &|| true, &mut |_| {});
        assert!(matches!(stopped, Err(vc_core::Error::Cancelled)));
        assert!(!output.exists());
    }
    let _ = std::fs::remove_dir_all(&dir);
}

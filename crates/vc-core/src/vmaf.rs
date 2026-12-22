use crate::error::{Error, Result};
use crate::planner::{EncodePlan, LIMITED_RANGE_FILTER, TONEMAP_FILTER};
use crate::util::{even, filter_path};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VmafMetrics {
    pub score: f64,
    pub min_score: f64,
    pub max_score: f64,
    pub frames: u64,
}

/// Construye el comando que compara la salida con una referencia sin pérdidas
/// procesada con el mismo encuadre y tonemapping que usó la exportación.
pub fn build_vmaf_args(plan: &EncodePlan, log_path: &Path) -> Result<Vec<String>> {
    if plan.hdr {
        return Err(Error::Other(
            "VMAF no está disponible para exportaciones HDR en esta fase.".to_string(),
        ));
    }
    if !plan.duration_sec.is_finite() || plan.duration_sec <= 0.0 {
        return Err(Error::InvalidDuration(plan.duration_sec));
    }

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostats".into(),
        "-y".into(),
    ];

    args.extend(["-i".into(), plan.output.clone()]);

    if let Some(start_sec) = plan.trim_start_sec
        && start_sec > 0.0
    {
        args.extend(["-ss".into(), format!("{start_sec:.3}")]);
    }
    args.extend([
        "-t".into(),
        format!("{:.3}", plan.duration_sec),
        "-i".into(),
        plan.input.clone(),
    ]);

    let reference = reference_chain(plan);
    let graph = format!(
        "[0:v]setpts=PTS-STARTPTS,format=yuv420p[dist];[1:v]{reference}[ref];[dist][ref]libvmaf=log_path={}:log_fmt=json:n_threads=0:shortest=1[vmaf]",
        filter_path(log_path)
    );
    args.extend([
        "-filter_complex".into(),
        graph,
        "-map".into(),
        "[vmaf]".into(),
        "-an".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]);

    Ok(args)
}

/// Construye el comando que compara un video publicado en una plataforma
/// (distorsionado) contra el máster exportado (referencia). Normaliza el
/// archivo descargado a la resolución/FPS del máster y muestrea fotogramas
/// para acortar el análisis.
pub fn build_upload_compare_args(
    distorted: &Path,
    reference: &Path,
    duration_sec: f64,
    width: u32,
    height: u32,
    fps_arg: &str,
    log_path: &Path,
) -> Result<Vec<String>> {
    if !duration_sec.is_finite() || duration_sec <= 0.0 {
        return Err(Error::InvalidDuration(duration_sec));
    }
    let fps = fps_arg.trim();
    let fps = if fps.is_empty() { "30" } else { fps };
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostats".into(),
        "-y".into(),
        "-i".into(),
        distorted.to_string_lossy().to_string(),
        "-i".into(),
        reference.to_string_lossy().to_string(),
    ];
    let graph = format!(
        "[0:v]fps={fps},scale={width}:{height}:flags=lanczos,setsar=1,setpts=PTS-STARTPTS,format=yuv420p[dist];\
         [1:v]fps={fps},setpts=PTS-STARTPTS,format=yuv420p[ref];\
         [dist][ref]libvmaf=log_path={}:log_fmt=json:n_threads=0:n_subsample=5:shortest=1[vmaf]",
        filter_path(log_path)
    );
    args.extend([
        "-filter_complex".into(),
        graph,
        "-map".into(),
        "[vmaf]".into(),
        "-an".into(),
        "-t".into(),
        format!("{duration_sec:.3}"),
        "-progress".into(),
        "pipe:1".into(),
        "-f".into(),
        "null".into(),
        "-".into(),
    ]);
    Ok(args)
}

fn reference_chain(plan: &EncodePlan) -> String {
    let mut chain = format!("fps={},setpts=PTS-STARTPTS,", plan.fps_arg);

    if plan.blur {
        let bg_width = even((plan.width / 4).max(2));
        let bg_height = even((plan.height / 4).max(2));
        if plan.tonemap {
            chain.push_str(TONEMAP_FILTER);
            chain.push(',');
        } else if plan.source_full_range {
            chain.push_str(LIMITED_RANGE_FILTER);
            chain.push(',');
        }
        chain.push_str(&format!(
            "setsar=1,split=2[bg][fg];[bg]scale={bg_width}:{bg_height}:force_original_aspect_ratio=increase:flags=bicubic,crop={bg_width}:{bg_height},gblur=sigma=14,scale={width}:{height}:flags=lanczos,setsar=1[bgblur];[fg]scale={width}:{height}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fgfit];[bgblur][fgfit]overlay=(W-w)/2:(H-h)/2:format=auto,format=yuv420p",
            width = plan.width,
            height = plan.height
        ));
    } else {
        if !plan.filters.is_empty() {
            chain.push_str(&plan.filters.join(","));
            chain.push(',');
        }
        chain.push_str("format=yuv420p");
    }

    chain
}

/// Extrae la puntuación media, mínima y máxima del log JSON de libvmaf.
pub fn parse_vmaf_log(raw: &str) -> Result<VmafMetrics> {
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|error| Error::Other(format!("Log de VMAF inválido: {error}")))?;
    let metrics = value
        .pointer("/pooled_metrics/vmaf")
        .ok_or_else(|| Error::Other("El log de VMAF no contiene la métrica vmaf.".to_string()))?;

    let read = |name: &str| -> Result<f64> {
        metrics
            .get(name)
            .and_then(serde_json::Value::as_f64)
            .filter(|value| value.is_finite())
            .ok_or_else(|| Error::Other(format!("El log de VMAF no contiene vmaf.{name}.")))
    };

    let frames = value
        .get("frames")
        .and_then(serde_json::Value::as_array)
        .map(|frames| frames.len() as u64)
        .unwrap_or(0);

    Ok(VmafMetrics {
        score: read("mean")?,
        min_score: read("min")?,
        max_score: read("max")?,
        frames,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hardware::EncoderKind;

    fn plan() -> EncodePlan {
        EncodePlan {
            input: "/tmp/origen.mp4".into(),
            output: "/tmp/salida.mp4".into(),
            preset_id: "tiktok".into(),
            preset_label: "TikTok".into(),
            platform: "tiktok".into(),
            duration_sec: 4.0,
            trim_sec: Some(4.0),
            trim_start_sec: Some(1.0),
            trim_end_sec: Some(5.0),
            trim_warning: None,
            width: 1080,
            height: 1920,
            fps: 30.0,
            fps_arg: "30".into(),
            codec: "h264".into(),
            profile: "high".into(),
            level: "4.2".into(),
            encoder: "libx264".into(),
            encoder_kind: EncoderKind::Software,
            crf: 18,
            maxrate_kbps: None,
            bufsize_kbps: None,
            gop: 60,
            scene_cut: false,
            speed: crate::quality::SpeedMode::Fast,
            pix_fmt: "yuv420p".into(),
            filters: vec![
                "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920"
                    .into(),
                "format=yuv420p".into(),
            ],
            filter_complex: None,
            vaapi: None,
            source_filter: None,
            source_full_range: false,
            pre_filter: None,
            blur: false,
            tonemap: false,
            source_hdr: false,
            hdr: false,
            hdr_format: None,
            color_primaries: "bt709".into(),
            color_transfer: "bt709".into(),
            colorspace: "bt709".into(),
            color_range: "tv".into(),
            color_tags: true,
            x265_params: None,
            audio: None,
            audio_input: None,
            audio_filter: None,
            container: "mp4".into(),
            faststart: true,
            estimated_size_bytes: 0,
            warnings: vec![],
            watermark: None,
            quality_search: None,
            quality_rate: false,
        }
    }

    #[test]
    fn vmaf_args_use_trim_and_same_reference_framing() {
        let args = build_vmaf_args(&plan(), Path::new("/tmp/vc-vmaf.json")).unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-ss", "1.000"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "4.000"]));
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("[0:v]setpts=PTS-STARTPTS,format=yuv420p[dist]"));
        assert!(graph.contains(
            "[1:v]fps=30,setpts=PTS-STARTPTS,scale=1080:1920:force_original_aspect_ratio=increase"
        ));
        assert!(graph.contains("libvmaf=log_path='/tmp/vc-vmaf.json'"));
        assert!(graph.contains("shortest=1"));
    }

    #[test]
    fn vmaf_blur_reference_rebuilds_the_background() {
        let mut plan = plan();
        plan.blur = true;
        plan.filters.clear();
        let args = build_vmaf_args(&plan, Path::new("/tmp/vc-vmaf.json")).unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("split=2[bg][fg]"));
        assert!(graph.contains("gblur=sigma=14"));
        assert!(graph.contains("overlay=(W-w)/2:(H-h)/2"));
    }

    #[test]
    fn parses_pooled_vmaf_metrics() {
        let raw = r#"{
            "version": "test",
            "frames": [{"frameNum": 0}, {"frameNum": 1}],
            "pooled_metrics": {
                "vmaf": {"min": 71.5, "max": 98.2, "mean": 93.42}
            }
        }"#;
        let metrics = parse_vmaf_log(raw).unwrap();
        assert_eq!(
            metrics,
            VmafMetrics {
                score: 93.42,
                min_score: 71.5,
                max_score: 98.2,
                frames: 2,
            }
        );
    }

    #[test]
    fn comparacion_post_subida_normaliza_el_descargado() {
        let args = build_upload_compare_args(
            Path::new("/tmp/descargado.webm"),
            Path::new("/tmp/master.mp4"),
            12.5,
            1080,
            1920,
            "30000/1001",
            Path::new("/tmp/vc-vmaf.json"),
        )
        .unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-i", "/tmp/descargado.webm"]));
        assert!(args.windows(2).any(|pair| pair == ["-t", "12.500"]));
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("fps=30000/1001,scale=1080:1920:flags=lanczos"));
        assert!(graph.contains("n_subsample=5"));
        assert!(graph.contains("shortest=1"));
        assert!(build_upload_compare_args(
            Path::new("/tmp/a.mp4"),
            Path::new("/tmp/b.mp4"),
            0.0,
            1920,
            1080,
            "30",
            Path::new("/tmp/log.json"),
        )
        .is_err());
    }

    #[test]
    fn hdr_exports_are_rejected() {
        let mut plan = plan();
        plan.hdr = true;
        assert!(build_vmaf_args(&plan, Path::new("/tmp/vc-vmaf.json")).is_err());
    }
}

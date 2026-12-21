use crate::hardware::vaapi_device;
use crate::util::{ffmpeg_bin, ffmpeg_candidates};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;
use wait_timeout::ChildExt;

/// Motor de aceleración usado para generar los proxies de la vista previa.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PreviewAccelKind {
    Nvidia,
    Vaapi,
    Amf,
    Qsv,
    Software,
}

impl PreviewAccelKind {
    pub fn is_hardware(self) -> bool {
        self != PreviewAccelKind::Software
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewAccelInfo {
    pub kind: PreviewAccelKind,
    pub label: String,
    pub encoder: String,
    pub decoder: String,
    pub hardware: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewAcceleration {
    pub preferred: PreviewAccelInfo,
    pub available: Vec<PreviewAccelInfo>,
}

/// Variante concreta de pipeline FFmpeg para un proxy de vista previa.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreviewPipelineKind {
    /// Decodificación NVDEC + escalado CUDA + codificación NVENC (NVIDIA).
    NvidiaCuda,
    /// Decodificación CPU + codificación NVENC (respaldo NVIDIA).
    NvidiaNvenc,
    /// Decodificación, escalado y codificación VA-API (AMD/Intel en Linux).
    AmdVaapi,
    /// Decodificación CPU + subida y codificación VA-API.
    AmdVaapiUpload,
    /// Codificación AMF (AMD).
    AmdAmf,
    /// Decodificación y codificación QSV (Intel).
    QsvDecode,
    /// Decodificación CPU + subida y codificación QSV.
    QsvUpload,
    /// libx264 por software.
    Software,
}

#[derive(Debug, Clone)]
pub struct PreviewBackend {
    pub ffmpeg: PathBuf,
    pub pipeline: PreviewPipelineKind,
    pub device: Option<String>,
    pub kind: PreviewAccelKind,
    pub label: String,
    pub encoder: String,
    pub decoder: String,
    pub hardware: bool,
}

impl PreviewBackend {
    pub fn info(&self) -> PreviewAccelInfo {
        PreviewAccelInfo {
            kind: self.kind,
            label: self.label.clone(),
            encoder: self.encoder.clone(),
            decoder: self.decoder.clone(),
            hardware: self.hardware,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PreviewProxySpec<'a> {
    pub path: &'a str,
    pub start_sec: f64,
    pub duration_sec: Option<f64>,
    pub height: u32,
    pub source_height: u32,
    pub has_audio: bool,
    pub is_hdr: bool,
}

pub fn preview_proxy_height(requested_height: u32, source_height: u32) -> u32 {
    let source_height = source_height.max(1);
    (requested_height.min(source_height) / 2 * 2).max(2)
}

pub fn software_preview_backend() -> PreviewBackend {
    static SOFTWARE: OnceLock<PreviewBackend> = OnceLock::new();
    SOFTWARE
        .get_or_init(|| {
            let mut ffmpeg = ffmpeg_bin();
            if let Some(candidate) = ffmpeg_candidates()
                .into_iter()
                .find(|binary| ffmpeg_features(binary).encoders.contains("libx264"))
            {
                ffmpeg = Some(candidate);
            }
            PreviewBackend {
                ffmpeg: ffmpeg.unwrap_or_else(|| PathBuf::from("ffmpeg")),
                pipeline: PreviewPipelineKind::Software,
                device: None,
                kind: PreviewAccelKind::Software,
                label: "Software (libx264)".to_string(),
                encoder: "libx264".to_string(),
                decoder: "CPU".to_string(),
                hardware: false,
            }
        })
        .clone()
}

/// Sondea los motores disponibles y devuelve los backends en orden de uso.
///
/// El último elemento siempre es el respaldo por software. Si se encuentra un
/// motor por hardware funcional se añaden también sus variantes de respaldo
/// (por ejemplo VA-API con decodificación GPU y VA-API con subida desde CPU)
/// para cubrir códecs que el decodificador hardware no soporte.
pub fn detect_preview_backends(allow_hardware: bool) -> Vec<PreviewBackend> {
    let mut backends = Vec::new();
    if allow_hardware && let Some(sample) = create_probe_sample() {
        for group in probe_order() {
            if let Some(found) = detect_group(group, &sample) {
                backends.extend(found);
                break;
            }
        }
        let _ = std::fs::remove_file(&sample);
    }
    backends.push(software_preview_backend());
    backends
}

/// Genera un clip H.264 mínimo para probar de verdad cada pipeline (decodificación
/// incluida) antes de usarlo en la vista previa.
fn create_probe_sample() -> Option<PathBuf> {
    let ffmpeg = software_preview_backend().ffmpeg;
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let sample = std::env::temp_dir().join(format!(
        "vc-preview-probe-{}-{unique}.mp4",
        std::process::id()
    ));
    let output = Command::new(&ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=24:duration=0.34",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
        ])
        .arg(&sample)
        .output();
    match output {
        Ok(result) if result.status.success() && sample.is_file() => Some(sample),
        _ => {
            let _ = std::fs::remove_file(&sample);
            None
        }
    }
}

pub fn preview_acceleration_summary(backends: &[PreviewBackend]) -> PreviewAcceleration {
    let preferred = backends
        .iter()
        .find(|backend| backend.hardware)
        .or_else(|| backends.first())
        .map(PreviewBackend::info)
        .unwrap_or_else(|| software_preview_backend().info());
    let mut available = Vec::new();
    let mut seen_kinds = Vec::new();
    for backend in backends {
        let info = backend.info();
        if !seen_kinds.contains(&info.kind) {
            seen_kinds.push(info.kind);
            available.push(info);
        }
    }
    if available.is_empty() {
        available.push(preferred.clone());
    }
    PreviewAcceleration {
        preferred,
        available,
    }
}

/// Construye los argumentos de FFmpeg para generar un proxy de vista previa.
///
/// Los proxies usan GOP corto (~0.5 s), sin B-frames y con `faststart` para
/// que el scrubbing y los saltos en la timeline respondan en tiempo real.
pub fn build_preview_proxy_args(
    spec: &PreviewProxySpec<'_>,
    backend: &PreviewBackend,
    output: &str,
) -> Vec<String> {
    let height = preview_proxy_height(spec.height, spec.source_height);
    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-y".to_string(),
    ];

    match backend.pipeline {
        PreviewPipelineKind::NvidiaCuda => {
            args.extend([
                "-hwaccel".into(),
                "cuda".into(),
                "-hwaccel_output_format".into(),
                "cuda".into(),
            ]);
            push_timing(&mut args, spec);
            args.extend(["-i".into(), spec.path.to_string()]);
            args.extend(["-vf".into(), format!("scale_cuda=w=-2:h={height}")]);
        }
        PreviewPipelineKind::NvidiaNvenc => {
            push_timing(&mut args, spec);
            args.extend(["-i".into(), spec.path.to_string()]);
            let filter = if spec.is_hdr {
                format!(
                    "{},scale=-2:{height}:flags=bicubic,format=nv12",
                    tonemap_base()
                )
            } else {
                format!("scale=-2:{height}:flags=bicubic,format=nv12")
            };
            args.extend(["-vf".into(), filter]);
        }
        PreviewPipelineKind::AmdVaapi => {
            let device = backend.device.as_deref().unwrap_or("/dev/dri/renderD128");
            args.extend([
                "-vaapi_device".into(),
                device.to_string(),
                "-hwaccel".into(),
                "vaapi".into(),
                "-hwaccel_output_format".into(),
                "vaapi".into(),
            ]);
            push_timing(&mut args, spec);
            args.extend(["-i".into(), spec.path.to_string()]);
            // `format=nv12` fuerza 8 bits en la superficie VA-API: las fuentes
            // AV1/HEVC de 10 bits decodifican en GPU a P010 y `h264_vaapi` no
            // acepta ese formato, lo que hacía caer el proxy a decodificación CPU.
            args.extend([
                "-vf".into(),
                format!("scale_vaapi=w=-2:h={height}:format=nv12"),
            ]);
        }
        PreviewPipelineKind::AmdVaapiUpload => {
            let device = backend.device.as_deref().unwrap_or("/dev/dri/renderD128");
            args.extend(["-vaapi_device".into(), device.to_string()]);
            push_timing(&mut args, spec);
            args.extend(["-i".into(), spec.path.to_string()]);
            let filter = if spec.is_hdr {
                format!(
                    "{},format=nv12,hwupload,scale_vaapi=w=-2:h={height}",
                    tonemap_base()
                )
            } else {
                format!("format=nv12,hwupload,scale_vaapi=w=-2:h={height}")
            };
            args.extend(["-vf".into(), filter]);
        }
        PreviewPipelineKind::AmdAmf => {
            push_timing(&mut args, spec);
            args.extend(["-i".into(), spec.path.to_string()]);
            let filter = if spec.is_hdr {
                format!("{},format=nv12", tonemap_base())
            } else {
                format!("scale=-2:{height}:flags=bicubic,format=nv12")
            };
            args.extend(["-vf".into(), filter]);
        }
        PreviewPipelineKind::QsvDecode => {
            args.extend([
                "-init_hw_device".into(),
                "qsv=hw".into(),
                "-filter_hw_device".into(),
                "hw".into(),
                "-hwaccel".into(),
                "qsv".into(),
                "-hwaccel_output_format".into(),
                "qsv".into(),
            ]);
            push_timing(&mut args, spec);
            args.extend(["-i".into(), spec.path.to_string()]);
            args.extend(["-vf".into(), format!("scale_qsv=w=-2:h={height}")]);
        }
        PreviewPipelineKind::QsvUpload => {
            args.extend([
                "-init_hw_device".into(),
                "qsv=hw".into(),
                "-filter_hw_device".into(),
                "hw".into(),
            ]);
            push_timing(&mut args, spec);
            args.extend(["-i".into(), spec.path.to_string()]);
            let filter = if spec.is_hdr {
                format!(
                    "{},format=nv12,hwupload,scale_qsv=w=-2:h={height}",
                    tonemap_base()
                )
            } else {
                format!("format=nv12,hwupload,scale_qsv=w=-2:h={height}")
            };
            args.extend(["-vf".into(), filter]);
        }
        PreviewPipelineKind::Software => {
            push_timing(&mut args, spec);
            args.extend(["-i".into(), spec.path.to_string()]);
            let filter = if spec.is_hdr {
                tonemap_filter(height)
            } else {
                format!("scale=-2:{height}:flags=bicubic,format=yuv420p")
            };
            args.extend(["-vf".into(), filter]);
        }
    }

    // Conserva la cadencia original (24/25/30/50/60) hasta 60 fps: forzar 30
    // convertía el material de 60 fps en una vista previa a saltos.
    args.extend(["-fpsmax".into(), "60".into()]);
    push_encoder_args(&mut args, backend.pipeline, height);

    if spec.has_audio {
        args.extend([
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "64k".into(),
            "-ac".into(),
            "2".into(),
        ]);
    } else {
        args.push("-an".into());
    }
    args.extend(["-movflags".into(), "+faststart".into(), output.to_string()]);
    args
}

fn push_timing(args: &mut Vec<String>, spec: &PreviewProxySpec<'_>) {
    if spec.start_sec > 0.0 {
        args.push("-ss".into());
        args.push(format!("{:.3}", spec.start_sec));
    }
    if let Some(duration) = spec.duration_sec {
        args.push("-t".into());
        args.push(format!("{:.3}", duration.max(0.01)));
    }
}

fn tonemap_base() -> String {
    "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p".to_string()
}

fn tonemap_filter(height: u32) -> String {
    format!("{},scale=-2:{height}:flags=bicubic", tonemap_base())
}

fn push_encoder_args(args: &mut Vec<String>, pipeline: PreviewPipelineKind, height: u32) {
    match pipeline {
        PreviewPipelineKind::NvidiaCuda | PreviewPipelineKind::NvidiaNvenc => {
            args.extend([
                "-c:v".into(),
                "h264_nvenc".into(),
                "-preset".into(),
                "p1".into(),
                "-tune".into(),
                "ll".into(),
                "-zerolatency".into(),
                "1".into(),
                "-rc".into(),
                "vbr".into(),
                "-cq".into(),
                "26".into(),
                "-b:v".into(),
                "0".into(),
                "-bf".into(),
                "0".into(),
                "-g".into(),
                "15".into(),
            ]);
        }
        PreviewPipelineKind::AmdVaapi | PreviewPipelineKind::AmdVaapiUpload => {
            args.extend([
                "-c:v".into(),
                "h264_vaapi".into(),
                "-qp".into(),
                "26".into(),
                "-g".into(),
                "15".into(),
                "-bf".into(),
                "0".into(),
            ]);
        }
        PreviewPipelineKind::AmdAmf => {
            let kbps = ((height as u64 * height as u64 * 14) / 1000).max(1200);
            let maxrate = kbps * 5 / 4;
            let bufsize = kbps * 2;
            args.extend([
                "-c:v".into(),
                "h264_amf".into(),
                "-quality".into(),
                "speed".into(),
                "-rc".into(),
                "vbr_peak".into(),
                "-b:v".into(),
                format!("{kbps}k"),
                "-maxrate".into(),
                format!("{maxrate}k"),
                "-bufsize".into(),
                format!("{bufsize}k"),
                "-bf".into(),
                "0".into(),
                "-g".into(),
                "15".into(),
            ]);
        }
        PreviewPipelineKind::QsvDecode | PreviewPipelineKind::QsvUpload => {
            args.extend([
                "-c:v".into(),
                "h264_qsv".into(),
                "-preset".into(),
                "veryfast".into(),
                "-global_quality".into(),
                "26".into(),
                "-g".into(),
                "15".into(),
                "-bf".into(),
                "0".into(),
            ]);
        }
        PreviewPipelineKind::Software => {
            args.extend([
                "-c:v".into(),
                "libx264".into(),
                "-preset".into(),
                "ultrafast".into(),
                "-crf".into(),
                "26".into(),
                "-g".into(),
                "15".into(),
                "-keyint_min".into(),
                "15".into(),
                "-sc_threshold".into(),
                "0".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Vendor {
    Nvidia,
    Amd,
    Intel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProbeGroup {
    Nvidia,
    Vaapi,
    Amf,
    Qsv,
}

fn probe_order() -> Vec<ProbeGroup> {
    let vendors = linux_gpu_vendors();
    if vendors.is_empty() {
        return vec![
            ProbeGroup::Nvidia,
            ProbeGroup::Vaapi,
            ProbeGroup::Amf,
            ProbeGroup::Qsv,
        ];
    }
    let has = |vendor: Vendor| vendors.contains(&vendor);
    let mut order = Vec::new();
    if has(Vendor::Nvidia) {
        order.push(ProbeGroup::Nvidia);
    }
    if has(Vendor::Amd) {
        if cfg!(target_os = "linux") {
            order.push(ProbeGroup::Vaapi);
            order.push(ProbeGroup::Amf);
        } else {
            order.push(ProbeGroup::Amf);
            order.push(ProbeGroup::Vaapi);
        }
    }
    if has(Vendor::Intel) {
        order.push(ProbeGroup::Qsv);
        order.push(ProbeGroup::Vaapi);
    }
    for group in [
        ProbeGroup::Vaapi,
        ProbeGroup::Amf,
        ProbeGroup::Nvidia,
        ProbeGroup::Qsv,
    ] {
        if !order.contains(&group) {
            order.push(group);
        }
    }
    order
}

fn linux_gpu_vendors() -> Vec<Vendor> {
    let mut vendors = Vec::new();
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else {
        return vendors;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("card") || name.contains('-') {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(entry.path().join("device/vendor")) else {
            continue;
        };
        let Some(vendor) = parse_vendor(&raw) else {
            continue;
        };
        if !vendors.contains(&vendor) {
            vendors.push(vendor);
        }
    }
    vendors
}

fn parse_vendor(raw: &str) -> Option<Vendor> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "0x10de" => Some(Vendor::Nvidia),
        "0x1002" => Some(Vendor::Amd),
        "0x8086" => Some(Vendor::Intel),
        _ => None,
    }
}

fn vaapi_label(device: &str) -> String {
    let raw = std::fs::read_to_string(
        Path::new("/sys/class/drm")
            .join(device.rsplit('/').next().unwrap_or("renderD128"))
            .join("device/vendor"),
    )
    .unwrap_or_default();
    match parse_vendor(&raw) {
        Some(Vendor::Amd) => "AMD VA-API".to_string(),
        Some(Vendor::Intel) => "Intel VA-API".to_string(),
        Some(Vendor::Nvidia) => "NVIDIA VA-API".to_string(),
        None => "VA-API (GPU)".to_string(),
    }
}

fn variant_requirements(
    pipeline: PreviewPipelineKind,
) -> (
    Option<&'static str>,
    Option<&'static str>,
    Option<&'static str>,
    Option<&'static str>,
) {
    // (encoder, filter, hwaccel, decoder)
    match pipeline {
        PreviewPipelineKind::NvidiaCuda => (
            Some("h264_nvenc"),
            Some("scale_cuda"),
            Some("cuda"),
            Some("h264_cuvid"),
        ),
        PreviewPipelineKind::NvidiaNvenc => (Some("h264_nvenc"), None, None, None),
        PreviewPipelineKind::AmdVaapi => {
            (Some("h264_vaapi"), Some("scale_vaapi"), Some("vaapi"), None)
        }
        PreviewPipelineKind::AmdVaapiUpload => {
            (Some("h264_vaapi"), Some("scale_vaapi"), None, None)
        }
        PreviewPipelineKind::AmdAmf => (Some("h264_amf"), None, None, None),
        PreviewPipelineKind::QsvDecode => (Some("h264_qsv"), Some("scale_qsv"), Some("qsv"), None),
        PreviewPipelineKind::QsvUpload => (Some("h264_qsv"), Some("scale_qsv"), None, None),
        PreviewPipelineKind::Software => (Some("libx264"), None, None, None),
    }
}

fn features_match(features: &FfmpegFeatures, pipeline: PreviewPipelineKind) -> bool {
    if pipeline == PreviewPipelineKind::NvidiaCuda
        && (!features.filters.contains("hwupload_cuda") || !features.filters.contains("scale_cuda"))
    {
        return false;
    }
    let (encoder, filter, hwaccel, decoder) = variant_requirements(pipeline);
    let encoder_ok = encoder.is_none_or(|name| features.encoders.contains(name));
    let filter_ok = filter.is_none_or(|name| features.filters.contains(name));
    let hwaccel_ok = hwaccel.is_none_or(|name| features.hwaccels.contains(name));
    let decoder_ok = decoder.is_none_or(|name| features.decoders.contains(name));
    encoder_ok && filter_ok && hwaccel_ok && decoder_ok
}

fn probe_variant(
    binary: &Path,
    pipeline: PreviewPipelineKind,
    device: Option<&str>,
    sample: &Path,
) -> bool {
    let backend = make_backend_for_pipeline(binary, pipeline, device.map(str::to_string));
    let spec = PreviewProxySpec {
        path: sample.to_str().unwrap_or_default(),
        start_sec: 0.0,
        duration_sec: None,
        height: 240,
        source_height: 360,
        has_audio: false,
        is_hdr: false,
    };
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let output = std::env::temp_dir().join(format!(
        "vc-preview-probe-out-{}-{}-{unique}.mp4",
        std::process::id(),
        pipeline as u8
    ));
    let output_arg = output.to_string_lossy().to_string();
    let args = build_preview_proxy_args(&spec, &backend, &output_arg);
    let mut command = Command::new(binary);
    command
        .args(&args)
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let ok = match command.spawn() {
        Ok(mut child) => match child.wait_timeout(Duration::from_secs(12)) {
            Ok(Some(status)) => {
                status.success()
                    && std::fs::metadata(&output)
                        .map(|meta| meta.len() > 512)
                        .unwrap_or(false)
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                false
            }
            Err(_) => false,
        },
        Err(_) => false,
    };
    let _ = std::fs::remove_file(&output);
    ok
}

fn detect_group(group: ProbeGroup, sample: &Path) -> Option<Vec<PreviewBackend>> {
    let binaries = ffmpeg_candidates();
    let (variants, device): (Vec<PreviewPipelineKind>, Option<String>) = match group {
        ProbeGroup::Nvidia => (
            vec![
                PreviewPipelineKind::NvidiaCuda,
                PreviewPipelineKind::NvidiaNvenc,
            ],
            None,
        ),
        ProbeGroup::Vaapi => {
            #[cfg(target_os = "linux")]
            let device = vaapi_device()?;
            #[cfg(not(target_os = "linux"))]
            let device = "/dev/dri/renderD128".to_string();
            (
                vec![
                    PreviewPipelineKind::AmdVaapi,
                    PreviewPipelineKind::AmdVaapiUpload,
                ],
                Some(device),
            )
        }
        ProbeGroup::Amf => (vec![PreviewPipelineKind::AmdAmf], None),
        ProbeGroup::Qsv => (
            vec![
                PreviewPipelineKind::QsvDecode,
                PreviewPipelineKind::QsvUpload,
            ],
            None,
        ),
    };

    let mut found = Vec::new();
    for pipeline in variants {
        for binary in &binaries {
            let features = ffmpeg_features(binary);
            if !features_match(&features, pipeline) {
                continue;
            }
            if probe_variant(binary, pipeline, device.as_deref(), sample) {
                found.push(make_backend_for_pipeline(binary, pipeline, device.clone()));
                break;
            }
        }
    }
    // Si solo funciona la variante de subida (por ejemplo VA-API con
    // decodificación CPU), se usa como plan principal.
    if found.is_empty() { None } else { Some(found) }
}

fn make_backend_for_pipeline(
    ffmpeg: &Path,
    pipeline: PreviewPipelineKind,
    device: Option<String>,
) -> PreviewBackend {
    let (kind, encoder, decoder, fallback_label) = match pipeline {
        PreviewPipelineKind::NvidiaCuda => (
            PreviewAccelKind::Nvidia,
            "h264_nvenc",
            "NVIDIA NVDEC (CUDA)",
            "NVIDIA NVDEC + NVENC".to_string(),
        ),
        PreviewPipelineKind::NvidiaNvenc => (
            PreviewAccelKind::Nvidia,
            "h264_nvenc",
            "CPU",
            "NVIDIA NVENC".to_string(),
        ),
        PreviewPipelineKind::AmdVaapi => (
            PreviewAccelKind::Vaapi,
            "h264_vaapi",
            "VA-API",
            "VA-API (GPU)".to_string(),
        ),
        PreviewPipelineKind::AmdVaapiUpload => (
            PreviewAccelKind::Vaapi,
            "h264_vaapi",
            "VA-API (subida CPU)",
            "VA-API (GPU)".to_string(),
        ),
        PreviewPipelineKind::AmdAmf => (
            PreviewAccelKind::Amf,
            "h264_amf",
            "CPU",
            "AMD AMF".to_string(),
        ),
        PreviewPipelineKind::QsvDecode => (
            PreviewAccelKind::Qsv,
            "h264_qsv",
            "QSV",
            "Intel QSV".to_string(),
        ),
        PreviewPipelineKind::QsvUpload => (
            PreviewAccelKind::Qsv,
            "h264_qsv",
            "QSV (subida CPU)",
            "Intel QSV".to_string(),
        ),
        PreviewPipelineKind::Software => (
            PreviewAccelKind::Software,
            "libx264",
            "CPU",
            "Software (libx264)".to_string(),
        ),
    };
    let label = if matches!(
        pipeline,
        PreviewPipelineKind::AmdVaapi | PreviewPipelineKind::AmdVaapiUpload
    ) {
        device.as_deref().map(vaapi_label).unwrap_or(fallback_label)
    } else {
        fallback_label
    };
    PreviewBackend {
        ffmpeg: ffmpeg.to_path_buf(),
        pipeline,
        device,
        kind,
        label,
        encoder: encoder.to_string(),
        decoder: decoder.to_string(),
        hardware: kind.is_hardware(),
    }
}

#[derive(Debug, Default)]
struct FfmpegFeatures {
    encoders: HashSet<String>,
    decoders: HashSet<String>,
    filters: HashSet<String>,
    hwaccels: HashSet<String>,
}

fn ffmpeg_features(binary: &Path) -> FfmpegFeatures {
    let mut features = FfmpegFeatures::default();
    if let Ok(output) = Command::new(binary)
        .args(["-hide_banner", "-encoders"])
        .output()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let mut parts = line.split_whitespace();
            let Some(flags) = parts.next() else {
                continue;
            };
            if !flags.starts_with('V') {
                continue;
            }
            if let Some(name) = parts.next() {
                features.encoders.insert(name.to_string());
            }
        }
    }
    if let Ok(output) = Command::new(binary)
        .args(["-hide_banner", "-decoders"])
        .output()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let mut parts = line.split_whitespace();
            let Some(flags) = parts.next() else {
                continue;
            };
            if !flags.starts_with('V') {
                continue;
            }
            if let Some(name) = parts.next() {
                features.decoders.insert(name.to_string());
            }
        }
    }
    if let Ok(output) = Command::new(binary)
        .args(["-hide_banner", "-filters"])
        .output()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let mut parts = line.split_whitespace();
            let _flags = parts.next();
            if let Some(name) = parts.next() {
                features.filters.insert(name.to_string());
            }
        }
    }
    if let Ok(output) = Command::new(binary)
        .args(["-hide_banner", "-hwaccels"])
        .output()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let name = line.trim();
            if !name.is_empty() && !name.ends_with(':') {
                features.hwaccels.insert(name.to_string());
            }
        }
    }
    features
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(height: u32) -> PreviewProxySpec<'static> {
        PreviewProxySpec {
            path: "/tmp/entrada.mp4",
            start_sec: 1.5,
            duration_sec: Some(4.0),
            height,
            source_height: 2160,
            has_audio: true,
            is_hdr: false,
        }
    }

    fn backend(pipeline: PreviewPipelineKind, device: Option<&str>) -> PreviewBackend {
        let (kind, label, decoder, encoder) = match pipeline {
            PreviewPipelineKind::NvidiaCuda => (
                PreviewAccelKind::Nvidia,
                "NVIDIA NVDEC + NVENC",
                "NVIDIA NVDEC (CUDA)",
                "h264_nvenc",
            ),
            PreviewPipelineKind::NvidiaNvenc => (
                PreviewAccelKind::Nvidia,
                "NVIDIA NVENC",
                "CPU",
                "h264_nvenc",
            ),
            PreviewPipelineKind::AmdVaapi => (
                PreviewAccelKind::Vaapi,
                "AMD VA-API",
                "VA-API",
                "h264_vaapi",
            ),
            PreviewPipelineKind::AmdVaapiUpload => (
                PreviewAccelKind::Vaapi,
                "AMD VA-API",
                "VA-API (subida CPU)",
                "h264_vaapi",
            ),
            PreviewPipelineKind::AmdAmf => (PreviewAccelKind::Amf, "AMD AMF", "CPU", "h264_amf"),
            PreviewPipelineKind::QsvDecode => {
                (PreviewAccelKind::Qsv, "Intel QSV", "QSV", "h264_qsv")
            }
            PreviewPipelineKind::QsvUpload => (
                PreviewAccelKind::Qsv,
                "Intel QSV",
                "QSV (subida CPU)",
                "h264_qsv",
            ),
            PreviewPipelineKind::Software => (
                PreviewAccelKind::Software,
                "Software (libx264)",
                "CPU",
                "libx264",
            ),
        };
        PreviewBackend {
            ffmpeg: PathBuf::from("ffmpeg"),
            pipeline,
            device: device.map(str::to_string),
            kind,
            label: label.to_string(),
            encoder: encoder.to_string(),
            decoder: decoder.to_string(),
            hardware: kind.is_hardware(),
        }
    }

    fn contains_pair(args: &[String], first: &str, second: &str) -> bool {
        args.windows(2)
            .any(|pair| pair[0] == first && pair[1] == second)
    }

    #[test]
    fn height_no_escala_hacia_arriba() {
        assert_eq!(preview_proxy_height(1080, 720), 720);
        assert_eq!(preview_proxy_height(720, 1080), 720);
        assert_eq!(preview_proxy_height(720, 2160), 720);
    }

    #[test]
    fn nvidia_usa_cuda_nvenc_y_gop_corto() {
        let args = build_preview_proxy_args(
            &spec(720),
            &backend(PreviewPipelineKind::NvidiaCuda, None),
            "/tmp/salida.mp4",
        );
        assert!(contains_pair(&args, "-hwaccel", "cuda"));
        assert!(contains_pair(&args, "-hwaccel_output_format", "cuda"));
        assert!(contains_pair(&args, "-c:v", "h264_nvenc"));
        assert!(args.iter().any(|arg| arg == "scale_cuda=w=-2:h=720"));
        assert!(contains_pair(&args, "-g", "15"));
        assert!(contains_pair(&args, "-movflags", "+faststart"));
    }

    #[test]
    fn amd_vaapi_usa_dispositivo_y_escala_gpu() {
        let args = build_preview_proxy_args(
            &spec(1080),
            &backend(PreviewPipelineKind::AmdVaapi, Some("/dev/dri/renderD128")),
            "/tmp/salida.mp4",
        );
        assert!(contains_pair(&args, "-vaapi_device", "/dev/dri/renderD128"));
        assert!(contains_pair(&args, "-hwaccel", "vaapi"));
        assert!(contains_pair(&args, "-c:v", "h264_vaapi"));
        assert!(args.iter().any(|arg| arg == "scale_vaapi=w=-2:h=1080:format=nv12"));
    }

    #[test]
    fn amf_y_qsv_construyen_pipelines_validos() {
        let amf = build_preview_proxy_args(
            &spec(720),
            &backend(PreviewPipelineKind::AmdAmf, None),
            "/tmp/amf.mp4",
        );
        assert!(contains_pair(&amf, "-c:v", "h264_amf"));
        let qsv = build_preview_proxy_args(
            &spec(720),
            &backend(PreviewPipelineKind::QsvDecode, None),
            "/tmp/qsv.mp4",
        );
        assert!(contains_pair(&qsv, "-c:v", "h264_qsv"));
        assert!(contains_pair(&qsv, "-hwaccel_output_format", "qsv"));
    }

    #[test]
    fn software_aplica_tonemap_solo_en_hdr() {
        let mut hdr = spec(720);
        hdr.is_hdr = true;
        let args = build_preview_proxy_args(
            &hdr,
            &backend(PreviewPipelineKind::Software, None),
            "/tmp/hdr.mp4",
        );
        let filter = args
            .windows(2)
            .find(|pair| pair[0] == "-vf")
            .map(|pair| pair[1].clone())
            .unwrap_or_default();
        assert!(filter.contains("tonemap"));
        assert!(filter.contains("scale=-2:720"));
    }
}

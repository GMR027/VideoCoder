use std::path::PathBuf;
use vc_core::{
    AudioInfo, EncoderCatalog, EncoderInfo, EncoderKind, EncoderPreference, FillMode, HdrInfo,
    MediaInfo, Orientation, PlanOptions, QualityMode, SpeedMode, TrimRange, VideoInfo, plan_encode,
    preset_by_id,
};

fn hdr10_info() -> HdrInfo {
    HdrInfo {
        format: "hdr10".to_string(),
        transfer: "smpte2084".to_string(),
        primaries: "bt2020".to_string(),
        matrix: "bt2020nc".to_string(),
        mastering_display: Some(
            "G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)".to_string(),
        ),
        max_cll: Some(1000),
        max_fall: Some(400),
        dovi_profile: None,
        hdr10plus: false,
    }
}

fn media(
    width: u32,
    height: u32,
    duration_sec: f64,
    fps: f64,
    hdr: bool,
    audio: bool,
) -> MediaInfo {
    MediaInfo {
        path: "/tmp/input.mp4".to_string(),
        format_name: "mov,mp4,m4a,3gp,3g2,mj2".to_string(),
        duration_sec,
        size_bytes: 10_000_000,
        bit_rate: 20_000_000,
        video: VideoInfo {
            codec: "h264".to_string(),
            width,
            height,
            fps,
            fps_rational: format!("{fps:.0}/1"),
            bit_rate: 19_000_000,
            pix_fmt: if hdr {
                "yuv420p10le".to_string()
            } else {
                "yuv420p".to_string()
            },
            color_space: Some(if hdr {
                "bt2020nc".to_string()
            } else {
                "bt709".to_string()
            }),
            color_transfer: Some(if hdr {
                "smpte2084".to_string()
            } else {
                "bt709".to_string()
            }),
            color_primaries: Some(if hdr {
                "bt2020".to_string()
            } else {
                "bt709".to_string()
            }),
            color_range: Some("tv".to_string()),
            profile: Some(if hdr {
                "Main 10".to_string()
            } else {
                "High".to_string()
            }),
            level: Some(41),
            nb_frames: Some((duration_sec * fps) as u64),
        },
        audio: audio.then(|| AudioInfo {
            codec: "aac".to_string(),
            sample_rate: 48_000,
            channels: 2,
            bit_rate: 192_000,
        }),
        is_hdr: hdr,
        hdr: hdr.then(hdr10_info),
        is_vfr: false,
        rotation: 0,
        display_width: width,
        display_height: height,
        source_note: None,
    }
}

fn catalog(hardware: bool, software: bool) -> EncoderCatalog {
    let mut encoders = Vec::new();

    if hardware {
        encoders.push(EncoderInfo {
            name: "h264_vaapi".to_string(),
            kind: EncoderKind::Vaapi,
            codec: "h264".to_string(),
            available: true,
            tested: true,
            note: "listo".to_string(),
        });
        encoders.push(EncoderInfo {
            name: "hevc_vaapi".to_string(),
            kind: EncoderKind::Vaapi,
            codec: "hevc".to_string(),
            available: true,
            tested: true,
            note: "listo".to_string(),
        });
    }

    if software {
        encoders.push(EncoderInfo {
            name: "libsvtav1".to_string(),
            kind: EncoderKind::Software,
            codec: "av1".to_string(),
            available: true,
            tested: true,
            note: "listo".to_string(),
        });
        encoders.push(EncoderInfo {
            name: "libx264".to_string(),
            kind: EncoderKind::Software,
            codec: "h264".to_string(),
            available: true,
            tested: true,
            note: "listo".to_string(),
        });
        encoders.push(EncoderInfo {
            name: "libx265".to_string(),
            kind: EncoderKind::Software,
            codec: "hevc".to_string(),
            available: true,
            tested: true,
            note: "listo".to_string(),
        });
    }

    EncoderCatalog {
        ffmpeg_path: "/usr/bin/ffmpeg".to_string(),
        ffmpeg_version: "test".to_string(),
        has_tonemap: true,
        has_vidstab: true,
        has_deshake: true,
        encoders,
    }
}

fn options(fill: FillMode) -> PlanOptions {
    PlanOptions {
        quality: QualityMode::Max,
        fill,
        orientation: None,
        trim: None,
        crop_focus: vc_core::CropFocus::default(),
        encoder_preference: EncoderPreference::Auto,
        encoder_override: None,
        output: PathBuf::from("/tmp/output.mp4"),
        speed: SpeedMode::Fast,
        enhance: vc_core::quality::EnhanceOptions::off(),
        source_profile: None,
        gpu_omit_cpu_filters: false,
    }
}

#[test]
fn reels_fill_recorta_a_vertical() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("instagram-reels").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fill),
        &catalog(true, true),
    )
    .unwrap();

    assert_eq!((plan.width, plan.height), (1080, 1920));
    assert_eq!(plan.encoder, "h264_vaapi");
    assert_eq!(plan.encoder_kind, EncoderKind::Vaapi);
    assert!(plan.filters.iter().any(|filter| filter.contains("crop=")));
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("recortará"))
    );
    assert!(plan.estimated_size_bytes > 0);
}

#[test]
fn reels_fit_anade_bordes() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("instagram-reels").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(true, true),
    )
    .unwrap();

    assert_eq!((plan.width, plan.height), (1080, 1920));
    assert!(plan.filters.iter().any(|filter| filter.contains("pad=")));
}

#[test]
fn youtube_4k_escala_las_fuentes_1080p() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("youtube-4k").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(true, true),
    )
    .unwrap();

    // YouTube da VP9/AV1 y más bitrate a las subidas 4K: se escala.
    assert_eq!((plan.width, plan.height), (3840, 2160));
    assert_eq!(plan.maxrate_kbps, Some(68_000));
    assert!(plan.filters.iter().any(|filter| filter.starts_with("scale=3840:2160")));
}

#[test]
fn youtube_1080p_pasa_a_4k_con_fuentes_grandes() {
    // Vertical 4K de cámara de acción (Insta360): Shorts en 2160×3840.
    let input = media(2160, 3840, 18.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Fit);
    opts.orientation = Some(Orientation::Vertical);
    let plan = plan_encode(&input, &preset, &opts, &catalog(false, true)).unwrap();
    assert_eq!(plan.preset_id, "youtube-4k");
    assert_eq!((plan.width, plan.height), (2160, 3840));
    assert!(plan.warnings.iter().any(|warning| warning.contains("YouTube 4K")));

    // 1080p se queda en 1080p.
    let input = media(1920, 1080, 18.0, 30.0, false, true);
    let plan = plan_encode(&input, &preset, &options(FillMode::Fit), &catalog(false, true)).unwrap();
    assert_eq!(plan.preset_id, "youtube-1080p");
}

#[test]
fn modo_calidad_usa_software_aunque_haya_gpu() {
    let input = media(3840, 2160, 18.0, 30.0, false, true);
    let preset = preset_by_id("instagram-reels").unwrap();
    let mut opts = options(FillMode::Fill);
    opts.speed = SpeedMode::Quality;
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();
    assert_eq!(plan.encoder, "libx264");
    // Subir a red: CPU, pero con el preset rápido (la plataforma recomprime).
    assert_eq!(plan.speed, SpeedMode::Fast);
    assert!(plan.scene_cut);

    // Pedir hardware explícitamente sigue funcionando.
    opts.encoder_preference = EncoderPreference::Hardware;
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();
    assert_eq!(plan.encoder, "h264_vaapi");
}

#[test]
fn tiktok_largo_ajusta_el_bitrate_al_limite_de_tamano() {
    let input = media(1080, 1920, 600.0, 30.0, false, true);
    let preset = preset_by_id("tiktok").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fill),
        &catalog(true, true),
    )
    .unwrap();

    let maxrate = plan.maxrate_kbps.unwrap();
    assert!(maxrate < 4_000, "maxrate inesperado: {maxrate}");
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("no superar"))
    );
}

#[test]
fn calidad_equilibrada_baja_el_techo_en_hardware() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Fit);
    opts.quality = QualityMode::Balanced;
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();

    assert_eq!(plan.maxrate_kbps, Some(15_600));
    assert_eq!(plan.crf, 19);
}

#[test]
fn calidad_ultra_sube_bitrate_y_baja_crf() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Fit);
    opts.quality = QualityMode::Ultra;
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();

    assert_eq!(plan.maxrate_kbps, Some(30_000));
    assert_eq!(plan.bufsize_kbps, Some(60_000));
    assert_eq!(plan.crf, 14);
}

#[test]
fn whatsapp_estado_es_vertical_y_avisa_del_limite_de_90s() {
    let input = media(1920, 1080, 120.0, 30.0, false, true);
    let preset = preset_by_id("whatsapp-status").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fill),
        &catalog(true, true),
    )
    .unwrap();

    assert_eq!((plan.width, plan.height), (1080, 1920));
    assert_eq!(plan.maxrate_kbps, Some(8_000));
    assert_eq!(plan.fps, 30.0);
    assert_eq!(plan.duration_sec, 90.0);
    assert_eq!(plan.trim_sec, Some(90.0));
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("recortará"))
    );
}

#[test]
fn recorte_manual_usa_inicio_y_duracion() {
    let input = media(1920, 1080, 20.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Fit);
    opts.trim = Some(TrimRange {
        start_sec: 5.0,
        end_sec: 12.0,
    });
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();

    assert_eq!(plan.trim_start_sec, Some(5.0));
    assert_eq!(plan.trim_end_sec, Some(12.0));
    assert_eq!(plan.trim_sec, Some(7.0));
    assert_eq!(plan.duration_sec, 7.0);
    assert!(plan.trim_warning.unwrap().contains("0:05"));
}

#[test]
fn recorte_whatsapp_se_limita_a_90s() {
    let input = media(1080, 1920, 200.0, 30.0, false, true);
    let preset = preset_by_id("whatsapp-status").unwrap();
    let mut opts = options(FillMode::Blur);
    opts.trim = Some(TrimRange {
        start_sec: 30.0,
        end_sec: 150.0,
    });
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();

    assert_eq!(plan.trim_start_sec, Some(30.0));
    assert_eq!(plan.trim_end_sec, Some(120.0));
    assert_eq!(plan.trim_sec, Some(90.0));
    assert!(plan.trim_warning.unwrap().contains("limitó"));
}

#[test]
fn recorte_fuera_de_rango_se_ajusta_al_video() {
    let input = media(1920, 1080, 20.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Fit);
    opts.trim = Some(TrimRange {
        start_sec: 15.0,
        end_sec: 100.0,
    });
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();

    assert_eq!(plan.trim_start_sec, Some(15.0));
    assert_eq!(plan.trim_end_sec, Some(20.0));
    assert_eq!(plan.trim_sec, Some(5.0));
}

#[test]
fn vertical_a_horizontal_usa_fondo_difuminado() {
    let input = media(1080, 1920, 60.0, 30.0, false, true);
    let preset = preset_by_id("instagram-reels").unwrap();
    let mut opts = options(FillMode::Auto);
    opts.orientation = Some(Orientation::Horizontal);
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();

    assert_eq!((plan.width, plan.height), (1920, 1080));
    assert!(plan.blur);
    let graph = plan.filter_complex.as_deref().unwrap();
    assert!(graph.contains("gblur=sigma="));
    assert!(graph.contains("overlay="));
    assert!(plan.filters.is_empty());
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("difuminada"))
    );
}

#[test]
fn horizontal_a_vertical_usa_shorts_y_vaapi() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Blur);
    opts.orientation = Some(Orientation::Vertical);
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, false)).unwrap();

    assert_eq!((plan.width, plan.height), (1080, 1920));
    assert!(plan.blur);
    assert!(
        plan.filter_complex
            .as_deref()
            .unwrap()
            .contains("format=nv12,hwupload")
    );
}

#[test]
fn whatsapp_permite_horizontal_y_mantiene_el_limite_de_90s() {
    let input = media(1920, 1080, 120.0, 30.0, false, true);
    let preset = preset_by_id("whatsapp-status").unwrap();
    let mut opts = options(FillMode::Blur);
    opts.orientation = Some(Orientation::Horizontal);
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();

    assert_eq!((plan.width, plan.height), (1920, 1080));
    assert_eq!(plan.trim_sec, Some(90.0));
    assert!(!plan.blur);
}

#[test]
fn hdr_social_se_convierte_a_sdr() {
    let input = media(1920, 1080, 30.0, 30.0, true, true);
    let preset = preset_by_id("instagram-reels").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(true, true),
    )
    .unwrap();

    assert!(!plan.hdr);
    assert!(plan.tonemap);
    assert!(plan.filters.iter().any(|filter| filter.contains("tonemap")));
    assert!(plan.warnings.iter().any(|warning| warning.contains("HDR")));
}

#[test]
fn youtube_conserva_hdr10_con_libx265() {
    let input = media(1920, 1080, 30.0, 30.0, true, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(false, true),
    )
    .unwrap();

    assert!(plan.hdr);
    assert!(!plan.tonemap);
    assert_eq!(plan.codec, "hevc");
    assert_eq!(plan.profile, "main10");
    assert_eq!(plan.pix_fmt, "yuv420p10le");
    assert_eq!(plan.encoder, "libx265");
    assert_eq!(plan.color_primaries, "bt2020");
    assert_eq!(plan.color_transfer, "smpte2084");
    assert_eq!(plan.colorspace, "bt2020nc");
    assert!(plan.color_tags);
    assert!(
        plan.x265_params
            .as_deref()
            .unwrap_or_default()
            .contains("master-display=G(13250,34500)")
    );
    assert!(
        plan.filters
            .iter()
            .any(|filter| filter.contains("format=yuv420p10le"))
    );
}

#[test]
fn youtube_conserva_hlg_sin_hdr_opt() {
    let mut input = media(1920, 1080, 30.0, 30.0, true, true);
    if let Some(hdr) = input.hdr.as_mut() {
        hdr.format = "hlg".to_string();
        hdr.transfer = "arib-std-b67".to_string();
        hdr.mastering_display = None;
        hdr.max_cll = None;
        hdr.max_fall = None;
    }

    let preset = preset_by_id("youtube-1080p").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(false, true),
    )
    .unwrap();

    assert!(plan.hdr);
    assert_eq!(plan.color_transfer, "arib-std-b67");
    let params = plan.x265_params.unwrap_or_default();
    assert!(!params.contains("hdr-opt"));
    assert!(params.contains("transfer=arib-std-b67"));
}

#[test]
fn dolby_vision_perfil_5_se_convierte_a_sdr() {
    let mut input = media(1920, 1080, 30.0, 30.0, true, true);
    if let Some(hdr) = input.hdr.as_mut() {
        hdr.format = "dolbyVision".to_string();
        hdr.dovi_profile = Some(5);
    }

    let preset = preset_by_id("youtube-1080p").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(false, true),
    )
    .unwrap();

    assert!(!plan.hdr);
    assert!(plan.tonemap);
    assert_eq!(plan.codec, "h264");
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("Dolby Vision"))
    );
}

#[test]
fn sin_encoder_hevc_el_hdr_cae_a_sdr() {
    let input = media(1920, 1080, 30.0, 30.0, true, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut catalog = catalog(false, true);
    catalog.encoders.retain(|encoder| encoder.codec == "h264");

    let plan = plan_encode(&input, &preset, &options(FillMode::Fit), &catalog).unwrap();

    assert!(!plan.hdr);
    assert!(plan.tonemap);
    assert_eq!(plan.codec, "h264");
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("HDR 10-bit"))
    );
}

#[test]
fn hardware_preference_cae_a_software() {
    let input = media(1920, 1080, 30.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Fit);
    opts.encoder_preference = EncoderPreference::Hardware;
    let plan = plan_encode(&input, &preset, &opts, &catalog(false, true)).unwrap();

    assert_eq!(plan.encoder, "libx264");
    assert_eq!(plan.encoder_kind, EncoderKind::Software);
    assert!(
        plan.warnings
            .iter()
            .any(|warning| warning.contains("software"))
    );
}

#[test]
fn archivo_usa_hevc_y_resolucion_original() {
    let input = media(1920, 1080, 30.0, 30.0, false, true);
    let preset = preset_by_id("archive-hevc").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(false, true),
    )
    .unwrap();

    assert_eq!((plan.width, plan.height), (1920, 1080));
    assert_eq!(plan.codec, "hevc");
    assert_eq!(plan.encoder, "libx265");
    assert!(
        plan.filters
            .iter()
            .any(|filter| filter.contains("format=yuv420p"))
    );
}

#[test]
fn archivo_prefiere_software_salvo_que_se_pida_hardware() {
    let input = media(3840, 2160, 30.0, 30.0, false, true);
    let hevc = preset_by_id("archive-hevc").unwrap();
    let mut options = options(FillMode::Fit);
    options.encoder_preference = EncoderPreference::Auto;
    let plan = plan_encode(&input, &hevc, &options, &catalog(true, true)).unwrap();
    assert_eq!(plan.encoder, "libx265");
    assert_eq!(plan.pix_fmt, "yuv420p10le");
    assert!(plan.scene_cut);

    options.encoder_preference = EncoderPreference::Hardware;
    let plan = plan_encode(&input, &hevc, &options, &catalog(true, true)).unwrap();
    assert_eq!(plan.encoder, "hevc_vaapi");
    assert_eq!(plan.maxrate_kbps, None);

    // En modo rápido, los másters para redes usan la GPU en automático.
    options.encoder_preference = EncoderPreference::Auto;
    let social = preset_by_id("youtube-1080p").unwrap();
    let plan = plan_encode(&input, &social, &options, &catalog(true, true)).unwrap();
    assert_eq!(plan.encoder, "h264_vaapi");
    assert!(plan.maxrate_kbps.is_some());

    let av1 = preset_by_id("archive-av1").unwrap();
    let plan = plan_encode(&input, &av1, &options, &catalog(true, true)).unwrap();
    assert_eq!(plan.encoder, "libsvtav1");
    assert_eq!((plan.width, plan.height), (3840, 2160));
}

#[test]
fn vaapi_pipeline_en_gpu_conserva_u_omite_filtros_cpu() {
    let input = media(1920, 1080, 30.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Blur);
    opts.enhance = vc_core::quality::EnhanceOptions {
        denoise: vc_core::quality::EnhanceLevel::Light,
        sharpen: vc_core::quality::EnhanceLevel::Auto,
        deband: true,
        auto_color: true,
        upscale_ai: false,
        fps_target: None,
    };
    opts.source_profile = Some(vc_core::quality::SourceProfile {
        noise_sigma: Some(0.5),
        stats: Some(vc_core::SignalStats {
            frames: 8,
            yavg: 90.0,
            ymin: 20.0,
            ymax: 200.0,
            uavg: 130.0,
            vavg: 120.0,
            satavg: 70.0,
        }),
    });

    let plan = plan_encode(&input, &preset, &opts, &catalog(true, false)).unwrap();
    assert_eq!(plan.encoder, "h264_vaapi");
    let pipeline = plan.vaapi.as_ref().expect("pipeline VAAPI en camino simple");
    assert_eq!((pipeline.width, pipeline.height), (1920, 1080));
    assert!(
        pipeline
            .before_scale
            .iter()
            .any(|filter| filter.starts_with("hqdn3d"))
    );
    assert!(pipeline.after_scale.iter().any(|filter| filter.starts_with("eq=")));
    assert!(pipeline.after_scale.iter().any(|filter| filter.starts_with("cas=")));
    assert!(pipeline.after_scale.iter().any(|filter| filter.starts_with("deband")));

    // El interruptor de máxima velocidad omite los filtros CPU solo en GPU.
    opts.gpu_omit_cpu_filters = true;
    let ligero = plan_encode(&input, &preset, &opts, &catalog(true, false)).unwrap();
    assert_eq!(ligero.encoder, "h264_vaapi");
    let pipeline = ligero.vaapi.as_ref().unwrap();
    assert!(pipeline.before_scale.is_empty());
    assert!(pipeline.after_scale.is_empty());
    assert!(
        !ligero
            .filters
            .iter()
            .any(|filter| filter.starts_with("eq=") || filter.starts_with("cas=") || filter.starts_with("deband"))
    );

    opts.encoder_preference = EncoderPreference::Software;
    let software = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();
    assert_eq!(software.encoder, "libx264");
    assert!(software.vaapi.is_none());
    assert!(software.filters.iter().any(|filter| filter.starts_with("cas=")));
}

#[test]
fn vaapi_no_se_usa_con_pad_o_crop() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("instagram-reels").unwrap();
    let mut opts = options(FillMode::Fill);
    opts.orientation = Some(Orientation::Vertical);
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, false)).unwrap();
    assert_eq!(plan.encoder, "h264_vaapi");
    assert!(plan.vaapi.is_none());
}

#[test]
fn rango_completo_se_convierte_a_limitado() {
    let mut input = media(1280, 720, 30.0, 30.0, false, true);
    input.video.pix_fmt = "yuvj420p".to_string();
    input.video.color_range = Some("pc".to_string());
    let preset = preset_by_id("youtube-1080p").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(false, true),
    )
    .unwrap();
    // Escalado y rango en una sola pasada.
    assert!(plan.filters.iter().any(|filter| filter.starts_with("scale=1920:1080")
        && filter.contains(":in_range=pc:out_range=tv")));

    let vertical = preset_by_id("tiktok").unwrap();
    let plan = plan_encode(
        &input,
        &vertical,
        &options(FillMode::Blur),
        &catalog(false, true),
    )
    .unwrap();
    assert!(plan.filter_complex.unwrap().starts_with("[0:v]scale=out_range=tv"));
}

#[test]
fn fuente_menor_que_el_destino_se_escala_al_destino() {
    let input = media(1280, 720, 30.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fit),
        &catalog(false, true),
    )
    .unwrap();

    // Las redes castigan los videos por debajo de 1080p: se escala.
    assert_eq!((plan.width, plan.height), (1920, 1080));
    assert!(plan.filters.iter().any(|filter| filter.starts_with("scale=1920:1080")));
}

#[test]
fn recorte_centrado_conserva_el_filtro_de_siempre() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("instagram-reels").unwrap();
    let plan = plan_encode(
        &input,
        &preset,
        &options(FillMode::Fill),
        &catalog(true, true),
    )
    .unwrap();
    assert!(
        plan.filters
            .iter()
            .any(|filter| filter.ends_with(",crop=1080:1920")),
        "filtros: {:?}",
        plan.filters
    );
}

#[test]
fn recorte_horizontal_a_vertical_usa_la_seccion_elegida() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("instagram-reels").unwrap();

    let mut opts = options(FillMode::Fill);
    opts.crop_focus = vc_core::CropFocus { x: 0.0, y: 0.5 };
    let izquierda = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();
    assert!(
        izquierda
            .filters
            .iter()
            .any(|filter| filter.contains("crop=1080:1920:(iw-1080)*0.0000:(ih-1920)*0.5000")),
        "filtros: {:?}",
        izquierda.filters
    );
    assert!(izquierda.vaapi.is_none());

    opts.crop_focus = vc_core::CropFocus { x: 1.0, y: 0.5 };
    let derecha = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();
    assert!(
        derecha
            .filters
            .iter()
            .any(|filter| filter.contains("crop=1080:1920:(iw-1080)*1.0000:(ih-1920)*0.5000")),
        "filtros: {:?}",
        derecha.filters
    );
}

#[test]
fn recorte_vertical_a_horizontal_usa_el_eje_vertical() {
    let input = media(1080, 1920, 60.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let mut opts = options(FillMode::Fill);
    opts.crop_focus = vc_core::CropFocus { x: 0.5, y: 0.0 };
    let plan = plan_encode(&input, &preset, &opts, &catalog(false, true)).unwrap();
    assert_eq!((plan.width, plan.height), (1920, 1080));
    assert!(
        plan.filters
            .iter()
            .any(|filter| filter.contains("crop=1920:1080:(iw-1920)*0.5000:(ih-1080)*0.0000")),
        "filtros: {:?}",
        plan.filters
    );
}

#[test]
fn foco_de_recorte_fuera_de_rango_se_limita() {
    let input = media(1920, 1080, 60.0, 30.0, false, true);
    let preset = preset_by_id("instagram-reels").unwrap();
    let mut opts = options(FillMode::Fill);
    opts.crop_focus = vc_core::CropFocus { x: -3.0, y: 9.0 };
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();
    assert!(
        plan.filters
            .iter()
            .any(|filter| filter.contains("crop=1080:1920:(iw-1080)*0.0000:(ih-1920)*1.0000")),
        "filtros: {:?}",
        plan.filters
    );

    // Un valor no finito vuelve al centro en lugar de producir NaN.
    opts.crop_focus = vc_core::CropFocus {
        x: f64::NAN,
        y: f64::INFINITY,
    };
    let plan = plan_encode(&input, &preset, &opts, &catalog(true, true)).unwrap();
    assert!(
        plan.filters
            .iter()
            .any(|filter| filter.ends_with(",crop=1080:1920")),
        "filtros: {:?}",
        plan.filters
    );
}

#[test]
fn youtube_1080p_sugiere_1440p_sin_cambiarlo() {
    let input = media(1920, 1080, 18.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1080p").unwrap();
    let plan = plan_encode(&input, &preset, &options(FillMode::Fit), &catalog(false, true)).unwrap();
    // El usuario decide: se avisa, pero el destino no cambia.
    assert_eq!(plan.preset_id, "youtube-1080p");
    assert!(plan.warnings.iter().any(|w| w.contains("Sugerencia") && w.contains("YouTube 1440p")));

    // Con fuentes de 1440p o más ya se pasa a 4K: sin sugerencia.
    let input = media(3840, 2160, 18.0, 30.0, false, true);
    let plan = plan_encode(&input, &preset, &options(FillMode::Fit), &catalog(false, true)).unwrap();
    assert!(!plan.warnings.iter().any(|w| w.contains("Sugerencia")));

    // 1440p reescala una fuente 1080p.
    let input = media(1920, 1080, 18.0, 30.0, false, true);
    let preset = preset_by_id("youtube-1440p").unwrap();
    let plan = plan_encode(&input, &preset, &options(FillMode::Fit), &catalog(false, true)).unwrap();
    assert_eq!((plan.width, plan.height), (2560, 1440));
}

#[test]
fn subir_a_red_usa_preset_rapido_y_sin_busqueda() {
    let input = media(1920, 1080, 18.0, 30.0, false, true);
    let social = preset_by_id("instagram-reels").unwrap();
    let mut opts = options(FillMode::Fit);
    opts.speed = SpeedMode::Quality;
    let plan = plan_encode(&input, &social, &opts, &catalog(false, true)).unwrap();
    assert_eq!(plan.speed, SpeedMode::Fast);
    assert!(vc_core::search_supported(&plan).is_err());

    // Monstruo tampoco gasta tiempo en redes (medido: +0.05 VMAF, 2.4× más
    // lento) y lo explica.
    opts.speed = SpeedMode::Monster;
    let plan = plan_encode(&input, &social, &opts, &catalog(false, true)).unwrap();
    assert_eq!(plan.speed, SpeedMode::Fast);
    assert!(plan.warnings.iter().any(|w| w.contains("Monstruo")));
    let archive = preset_by_id("archive-hevc").unwrap();
    let plan = plan_encode(&input, &archive, &opts, &catalog(false, true)).unwrap();
    assert_eq!(plan.speed, SpeedMode::Monster);

    // Archivo sigue con preset lento y búsqueda.
    opts.speed = SpeedMode::Quality;
    let archive = preset_by_id("archive-av1").unwrap();
    let plan = plan_encode(&input, &archive, &opts, &catalog(false, true)).unwrap();
    assert_eq!(plan.speed, SpeedMode::Quality);
    assert!(vc_core::search_supported(&plan).is_ok());
}

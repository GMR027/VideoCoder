use crate::error::{Error, Result};
use crate::planner::{EncodePlan, VaapiPipeline};

fn prepend_pre_filter_to_graph(graph: &str, pre_filter: &str, after_tonemap: bool) -> String {
    let pre_filter = pre_filter.trim();
    if pre_filter.is_empty() {
        return graph.to_string();
    }
    if after_tonemap
        && let Some(position) = graph.find(",setsar=1")
    {
        return format!(
            "{},{pre_filter}{}",
            &graph[..position],
            &graph[position..]
        );
    }
    if let Some(rest) = graph.strip_prefix("[0:v]") {
        if rest.starts_with(',') {
            format!("[0:v]{pre_filter}{rest}")
        } else {
            format!("[0:v]{pre_filter},{rest}")
        }
    } else {
        graph.to_string()
    }
}

fn vaapi_pipeline_usable(plan: &EncodePlan) -> Option<&VaapiPipeline> {
    let pipeline = plan.vaapi.as_ref()?;
    let pre_filter = plan
        .pre_filter
        .as_deref()
        .map(str::trim)
        .is_some_and(|value| !value.is_empty());
    let source_filter = plan
        .source_filter
        .as_deref()
        .map(str::trim)
        .is_some_and(|value| !value.is_empty());
    (plan.encoder.ends_with("_vaapi")
        && !plan.blur
        && plan.filter_complex.is_none()
        && plan.watermark.is_none()
        && !pre_filter
        && !source_filter
        && !plan.tonemap
        && !plan.hdr
        && !plan.pix_fmt.contains("10"))
    .then_some(pipeline)
}

fn push_vaapi_cpu_filters(parts: &mut Vec<String>, filters: &[String]) {
    if filters.is_empty() {
        return;
    }
    parts.push("hwdownload".into());
    parts.push("format=nv12".into());
    parts.extend(filters.iter().cloned());
    parts.push("format=nv12".into());
    parts.push("hwupload".into());
}

fn build_vaapi_filters(pipeline: &VaapiPipeline) -> String {
    let mut parts = Vec::new();
    push_vaapi_cpu_filters(&mut parts, &pipeline.before_scale);
    let mut scale = format!(
        "scale_vaapi=w={}:h={}:format=nv12",
        pipeline.width, pipeline.height
    );
    if pipeline.convert_range {
        scale.push_str(":out_range=tv");
    }
    parts.push(scale);
    if pipeline.after_scale.is_empty() {
        // `scale_vaapi` conectado directo al encoder se queda sin superficies al
        // vaciarse (FFmpeg 6.1 + radeonsi): "Cannot allocate memory" y se
        // pierden los últimos ~12 fotogramas. Bajar y volver a subir lo evita y
        // a 1080p casi no cuesta.
        parts.extend(["hwdownload", "format=nv12", "hwupload"].map(String::from));
    } else {
        push_vaapi_cpu_filters(&mut parts, &pipeline.after_scale);
    }
    parts.join(",")
}

pub fn build_ffmpeg_args(plan: &EncodePlan) -> Result<Vec<String>> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];

    let is_vaapi = plan.encoder.ends_with("_vaapi");
    let vaapi_device = if is_vaapi {
        Some(crate::hardware::vaapi_device().ok_or_else(|| {
            Error::EncoderUnavailable("VA-API necesita /dev/dri/renderD*".to_string())
        })?)
    } else {
        None
    };
    let vaapi_pipeline = if is_vaapi {
        vaapi_pipeline_usable(plan)
    } else {
        None
    };
    if let Some(device) = &vaapi_device {
        if vaapi_pipeline.is_some() {
            // Decodifica en GPU y deja los fotogramas como superficies VA-API.
            args.extend([
                "-vaapi_device".into(),
                device.clone(),
                "-hwaccel".into(),
                "vaapi".into(),
                "-hwaccel_output_format".into(),
                "vaapi".into(),
                "-hwaccel_device".into(),
                device.clone(),
            ]);
        } else {
            // Sin `-hwaccel_output_format` FFmpeg descarga los fotogramas y, si la GPU
            // no admite el códec de la fuente, decodifica por CPU.
            args.extend([
                "-hwaccel".into(),
                "vaapi".into(),
                "-hwaccel_device".into(),
                device.clone(),
            ]);
        }
    }

    if let Some(start_sec) = plan.trim_start_sec
        && start_sec > 0.0
    {
        args.extend(["-ss".into(), format!("{start_sec:.3}")]);
    }

    // Con el pipeline VAAPI nuevo el recorte va como opción de entrada: con
    // `-t` de salida, FFmpeg 6.1 falla al vaciar `scale_vaapi` con out_range
    // ("Cannot allocate memory") y el trabajo caería al respaldo software.
    if vaapi_pipeline.is_some()
        && let Some(trim_sec) = plan.trim_sec
    {
        args.extend(["-t".into(), format!("{trim_sec:.3}")]);
    }

    args.extend(["-i".into(), plan.input.clone()]);

    if let Some(watermark) = &plan.watermark {
        args.extend([
            "-loop".into(),
            "1".into(),
            "-framerate".into(),
            "30".into(),
            "-i".into(),
            watermark.path.clone(),
        ]);
    }

    let audio_input_index = plan.audio_input.as_ref().map(|path| {
        let index = if plan.watermark.is_some() { 2 } else { 1 };
        if vaapi_pipeline.is_some()
            && let Some(trim_sec) = plan.trim_sec
        {
            args.extend(["-t".into(), format!("{trim_sec:.3}")]);
        }
        args.extend(["-i".into(), path.clone()]);
        index
    });

    if vaapi_pipeline.is_none()
        && let Some(trim_sec) = plan.trim_sec
    {
        args.extend(["-t".into(), format!("{trim_sec:.3}")]);
    }

    let pre_filter = plan
        .pre_filter
        .as_deref()
        .map(str::trim)
        .filter(|filter| !filter.is_empty());
    let mut filter_parts = plan.filters.clone();
    if let Some(pre_filter) = pre_filter {
        // `vidstabtransform` solo trabaja en 8 bits; en fuentes HDR el
        // tonemapping debe convertir antes de estabilizar para no perder color.
        if plan.tonemap && !filter_parts.is_empty() {
            filter_parts.insert(1, pre_filter.to_string());
        } else {
            filter_parts.insert(0, pre_filter.to_string());
        }
    }
    let source_filter = plan
        .source_filter
        .as_deref()
        .map(str::trim)
        .filter(|filter| !filter.is_empty());
    if let Some(source_filter) = source_filter {
        filter_parts.insert(0, source_filter.to_string());
    }
    let mut filters = filter_parts.join(",");
    let watermark_present = plan.watermark.is_some();

    if let Some(pipeline) = vaapi_pipeline {
        filters = build_vaapi_filters(pipeline);
    } else if let Some(device) = &vaapi_device {
        args.extend(["-vaapi_device".into(), device.clone()]);
        if plan.filter_complex.is_none() && !watermark_present {
            let hw_format = if plan.pix_fmt.contains("10") {
                "p010"
            } else {
                "nv12"
            };
            if !filters.is_empty() {
                filters.push(',');
            }
            filters.push_str(&format!("format={hw_format},hwupload"));
        }
    }

    let mut graph = plan.filter_complex.clone();
    if let (Some(graph_value), Some(pre_filter)) = (graph.as_mut(), pre_filter) {
        *graph_value = prepend_pre_filter_to_graph(graph_value, pre_filter, plan.tonemap);
    }
    if let (Some(graph_value), Some(source_filter)) = (graph.as_mut(), source_filter) {
        *graph_value = prepend_pre_filter_to_graph(graph_value, source_filter, false);
    }
    let mut map_label = "[vout]".to_string();
    if let Some(watermark) = &plan.watermark {
        let wm_chain = watermark.filter_chain(1, "wm");
        let x = watermark.overlay_x();
        let y = watermark.overlay_y();
        if let Some(existing) = graph.take() {
            graph = Some(format!(
                "{existing};{wm_chain};[vout][wm]overlay={x}:{y}:format=auto:shortest=1[vout_wm]"
            ));
        } else {
            let base = if filters.is_empty() {
                "null".to_string()
            } else {
                filters.clone()
            };
            graph = Some(format!(
                "[0:v]{base}[base];{wm_chain};[base][wm]overlay={x}:{y}:format=auto:shortest=1[vout_wm]"
            ));
            filters.clear();
        }
        map_label = "[vout_wm]".to_string();
    }

    if let Some(graph) = &graph {
        args.extend([
            "-filter_complex".into(),
            graph.clone(),
            "-map".into(),
            map_label,
        ]);
        if plan.audio.is_some() {
            let audio_map = match audio_input_index {
                Some(index) => format!("{index}:a:0"),
                None => "0:a?".to_string(),
            };
            args.extend(["-map".into(), audio_map]);
        }
    } else if !filters.is_empty() {
        args.extend(["-vf".into(), filters]);
    }

    if graph.is_none()
        && let Some(index) = audio_input_index
        && plan.audio.is_some()
    {
        args.extend([
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            format!("{index}:a:0"),
        ]);
    }

    args.extend([
        "-fps_mode".into(),
        "cfr".into(),
        "-r".into(),
        plan.fps_arg.clone(),
    ]);

    let profile = if plan.codec == "hevc" && plan.pix_fmt.contains("10") {
        "main10".to_string()
    } else {
        plan.profile.clone()
    };

    match plan.encoder.as_str() {
        "libx264" => {
            args.extend([
                "-c:v".into(),
                "libx264".into(),
                "-preset".into(),
                plan.speed.x264_preset().into(),
                "-crf".into(),
                plan.crf.to_string(),
                "-profile:v".into(),
                profile,
                "-level".into(),
                plan.level.clone(),
                "-pix_fmt".into(),
                plan.pix_fmt.clone(),
                "-g".into(),
                plan.gop.to_string(),
            ]);
            if !plan.scene_cut {
                args.extend([
                    "-keyint_min".into(),
                    plan.gop.to_string(),
                    "-sc_threshold".into(),
                    "0".into(),
                ]);
            }
            // AQ por varianza con sesgo a zonas oscuras (cielos, sombras) y
            // psicovisual: conserva textura en vez de emborronarla.
            args.extend([
                "-x264-params".into(),
                X264_PSY_PARAMS.into(),
            ]);
            push_rate(&mut args, plan.maxrate_kbps, plan.bufsize_kbps);
        }
        "libx265" => {
            let mut params = if plan.scene_cut {
                format!("keyint={}:open-gop=0:aq-mode=3", plan.gop)
            } else {
                format!(
                    "keyint={}:min-keyint={}:scenecut=0:open-gop=0:aq-mode=3",
                    plan.gop, plan.gop
                )
            };
            if let Some(extra) = &plan.x265_params
                && !extra.is_empty()
            {
                params.push(':');
                params.push_str(extra);
            }

            args.extend([
                "-c:v".into(),
                "libx265".into(),
                "-preset".into(),
                plan.speed.x265_preset().into(),
                "-crf".into(),
                plan.crf.to_string(),
                "-profile:v".into(),
                profile,
                "-pix_fmt".into(),
                plan.pix_fmt.clone(),
                "-x265-params".into(),
                params,
            ]);
            push_rate(&mut args, plan.maxrate_kbps, plan.bufsize_kbps);
        }
        // Referencia sin comprimir para la búsqueda por VMAF: cada prueba y
        // cada medición la leen sin decodificar (FFV1 4K costaba ~4 s de
        // 10 hilos por lectura).
        "y4m" => {
            args.extend([
                "-c:v".into(),
                "rawvideo".into(),
                "-f".into(),
                "yuv4mpegpipe".into(),
                "-strict".into(),
                "-1".into(),
                "-pix_fmt".into(),
                plan.pix_fmt.clone(),
            ]);
        }
        // Referencia sin pérdidas para medir calidad (búsqueda por VMAF).
        "ffv1" => {
            args.extend([
                "-c:v".into(),
                "ffv1".into(),
                "-level".into(),
                "3".into(),
                "-slices".into(),
                "24".into(),
                "-threads".into(),
                "0".into(),
                "-pix_fmt".into(),
                plan.pix_fmt.clone(),
            ]);
        }
        encoder if plan.codec == "av1" => {
            push_av1_args(
                &mut args,
                encoder,
                plan.crf,
                plan.gop,
                &plan.pix_fmt,
                plan.speed.svtav1_preset(),
            );
            if plan.encoder == "libsvtav1" {
                push_rate(&mut args, plan.maxrate_kbps, plan.bufsize_kbps);
            }
        }
        encoder if encoder.ends_with("_nvenc") => {
            let cq = (plan.crf as i16 + 3).clamp(0, 51);
            args.extend([
                "-c:v".into(),
                plan.encoder.clone(),
                "-preset".into(),
                "p6".into(),
                "-tune".into(),
                "hq".into(),
                "-rc".into(),
                "vbr".into(),
                "-cq".into(),
                cq.to_string(),
                "-b:v".into(),
                "0".into(),
                "-profile:v".into(),
                profile,
                "-level".into(),
                plan.level.clone(),
                "-g".into(),
                plan.gop.to_string(),
                "-pix_fmt".into(),
                plan.pix_fmt.clone(),
            ]);
            push_rate(&mut args, plan.maxrate_kbps, plan.bufsize_kbps);
        }
        encoder if encoder.ends_with("_qsv") => {
            args.extend([
                "-c:v".into(),
                plan.encoder.clone(),
                "-preset".into(),
                "veryslow".into(),
            ]);
            if let Some(maxrate) = plan.maxrate_kbps {
                args.extend([
                    "-b:v".into(),
                    format!("{maxrate}k"),
                    "-maxrate".into(),
                    format!("{maxrate}k"),
                ]);
                if let Some(bufsize) = plan.bufsize_kbps {
                    args.extend(["-bufsize".into(), format!("{bufsize}k")]);
                }
            } else {
                let quality = (plan.crf as i16 + 3).clamp(0, 51);
                args.extend(["-global_quality".into(), quality.to_string()]);
            }
            args.extend([
                "-profile:v".into(),
                profile,
                "-g".into(),
                plan.gop.to_string(),
                "-pix_fmt".into(),
                plan.pix_fmt.clone(),
            ]);
        }
        encoder if encoder.ends_with("_vaapi") => {
            args.extend([
                "-c:v".into(),
                plan.encoder.clone(),
                "-profile:v".into(),
                profile,
                "-g".into(),
                plan.gop.to_string(),
            ]);
            if plan.hdr {
                args.extend(["-sei".into(), "hdr".into()]);
            }
            let qp = (plan.crf as i16 + 3).clamp(0, 51);
            if let Some(maxrate) = plan.maxrate_kbps {
                // Con CRF medido por VMAF, calidad constante con techo (QVBR);
                // sin medir, se mantiene el VBR al techo de siempre.
                if plan.quality_rate {
                    args.extend([
                        "-rc_mode".into(),
                        "QVBR".into(),
                        "-global_quality".into(),
                        qp.to_string(),
                    ]);
                } else {
                    args.extend(["-rc_mode".into(), "VBR".into()]);
                }
                args.extend([
                    "-b:v".into(),
                    format!("{maxrate}k"),
                    "-maxrate".into(),
                    format!("{maxrate}k"),
                ]);
                if let Some(bufsize) = plan.bufsize_kbps {
                    args.extend(["-bufsize".into(), format!("{bufsize}k")]);
                }
            } else {
                args.extend(["-qp".into(), qp.to_string()]);
            }
        }
        encoder if encoder.ends_with("_amf") => {
            args.extend([
                "-c:v".into(),
                plan.encoder.clone(),
                "-quality".into(),
                "quality".into(),
                "-profile:v".into(),
                profile,
                "-g".into(),
                plan.gop.to_string(),
            ]);
            if let Some(maxrate) = plan.maxrate_kbps {
                args.extend([
                    "-rc".into(),
                    "vbr_peak".into(),
                    "-b:v".into(),
                    format!("{maxrate}k"),
                    "-maxrate".into(),
                    format!("{maxrate}k"),
                ]);
                if let Some(bufsize) = plan.bufsize_kbps {
                    args.extend(["-bufsize".into(), format!("{bufsize}k")]);
                }
            } else {
                let qp = (plan.crf as i16 + 3).clamp(0, 51);
                args.extend([
                    "-rc".into(),
                    "cqp".into(),
                    "-qp_i".into(),
                    qp.to_string(),
                    "-qp_p".into(),
                    qp.to_string(),
                ]);
            }
        }
        other => {
            return Err(Error::EncoderUnavailable(other.to_string()));
        }
    }

    if plan.encoder == "hevc_vaapi"
        && let Some(filter) = crate::hardware::hevc_vaapi_crop_filter(plan.width, plan.height)
    {
        args.extend(["-bsf:v".into(), filter]);
    }

    if plan.codec == "hevc" && plan.encoder != "ffv1" && plan.encoder != "y4m" {
        args.extend(["-tag:v".into(), "hvc1".into()]);
    }

    if let Some(audio) = &plan.audio {
        if let Some(filter) = plan.audio_filter.as_ref().filter(|value| !value.is_empty()) {
            args.extend(["-af".into(), filter.clone()]);
        }
        args.extend([
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            format!("{}k", audio.bitrate_kbps),
            "-ar".into(),
            audio.sample_rate.to_string(),
            "-ac".into(),
            audio.channels.to_string(),
        ]);
    } else {
        args.push("-an".into());
    }

    args.extend(["-map_metadata".into(), "-1".into()]);

    if plan.color_tags {
        args.extend([
            "-color_primaries".into(),
            plan.color_primaries.clone(),
            "-color_trc".into(),
            plan.color_transfer.clone(),
            "-colorspace".into(),
            plan.colorspace.clone(),
            "-color_range".into(),
            plan.color_range.clone(),
        ]);
    }

    if plan.faststart {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }

    args.extend(["-progress".into(), "pipe:1".into(), "-nostats".into()]);
    args.push(plan.output.clone());

    Ok(args)
}

/// Argumentos de calidad constante para AV1; solo `libsvtav1` está probado en
/// equipos reales, el resto sigue la documentación de FFmpeg. `crf` usa la escala 0–63 de SVT-AV1
/// y se traduce a la de cada encoder por hardware.
pub(crate) fn push_av1_args(
    args: &mut Vec<String>,
    encoder: &str,
    crf: u8,
    gop: u32,
    pix_fmt: &str,
    svt_preset: &str,
) {
    let qindex = (crf as u32 * 4).min(255).to_string();
    args.extend(["-c:v".into(), encoder.into(), "-g".into(), gop.to_string()]);
    let options: Vec<String> = if encoder.ends_with("_nvenc") {
        ["-preset", "p6", "-tune", "hq", "-rc", "vbr", "-b:v", "0", "-cq"]
            .map(String::from)
            .into_iter()
            .chain([crf.to_string()])
            .collect()
    } else if encoder.ends_with("_qsv") {
        let quality = (crf as u32 * 51 / 63).max(1);
        vec![
            "-preset".into(),
            "veryslow".into(),
            "-global_quality".into(),
            quality.to_string(),
        ]
    } else if encoder.ends_with("_vaapi") {
        vec![
            "-rc_mode".into(),
            "CQP".into(),
            "-global_quality".into(),
            qindex,
        ]
    } else if encoder.ends_with("_amf") {
        vec![
            "-quality".into(),
            "quality".into(),
            "-rc".into(),
            "cqp".into(),
            "-qp_i".into(),
            qindex.clone(),
            "-qp_p".into(),
            qindex,
        ]
    } else {
        vec![
            "-preset".into(),
            svt_preset.into(),
            "-crf".into(),
            crf.to_string(),
            // Matrices de cuantización: más detalle fino al mismo tamaño.
            "-svtav1-params".into(),
            "enable-qm=1:qm-min=0".into(),
        ]
    };
    args.extend(options);
    if !encoder.ends_with("_vaapi") {
        let hardware = encoder != "libsvtav1";
        let pix_fmt = if hardware && pix_fmt.contains("10") {
            "p010le"
        } else {
            pix_fmt
        };
        args.extend(["-pix_fmt".into(), pix_fmt.into()]);
    }
}

/// Parámetros psicovisuales de x264 medidos con VMAF en el laboratorio.
pub(crate) const X264_PSY_PARAMS: &str = "aq-mode=3:psy-rd=1.0,0.15:rc-lookahead=60";

fn push_rate(args: &mut Vec<String>, maxrate: Option<u32>, bufsize: Option<u32>) {
    if let Some(maxrate) = maxrate {
        args.extend(["-maxrate".into(), format!("{maxrate}k")]);
    }
    if let Some(bufsize) = bufsize {
        args.extend(["-bufsize".into(), format!("{bufsize}k")]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hardware::EncoderKind;
    use crate::planner::{AudioPlan, EncodePlan, VaapiPipeline};
    use crate::watermark::{WatermarkOverlay, WatermarkPosition};

    fn plan() -> EncodePlan {
        EncodePlan {
            input: "/tmp/origen.mp4".into(),
            output: "/tmp/salida.mp4".into(),
            preset_id: "youtube-1080p".into(),
            preset_label: "YouTube 1080p".into(),
            platform: "youtube".into(),
            duration_sec: 10.0,
            trim_sec: None,
            trim_start_sec: None,
            trim_end_sec: None,
            trim_warning: None,
            width: 1920,
            height: 1080,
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
            filters: vec![],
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
            audio: Some(AudioPlan {
                bitrate_kbps: 192,
                sample_rate: 48000,
                channels: 2,
            }),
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

    fn vaapi_test_plan(pipeline: VaapiPipeline) -> EncodePlan {
        let mut plan = plan();
        plan.encoder = "h264_vaapi".into();
        plan.encoder_kind = EncoderKind::Vaapi;
        plan.vaapi = Some(pipeline);
        plan
    }

    #[test]
    fn vaapi_pipeline_simple_decodifica_y_escala_en_gpu() {
        if crate::hardware::vaapi_device().is_none() {
            return;
        }
        let plan = vaapi_test_plan(VaapiPipeline {
            width: 1920,
            height: 1080,
            convert_range: false,
            before_scale: vec![],
            after_scale: vec![],
        });
        let args = build_ffmpeg_args(&plan).unwrap();
        let input = args.iter().position(|arg| arg == "-i").unwrap();
        for flag in [
            "-vaapi_device",
            "-hwaccel",
            "-hwaccel_output_format",
            "-hwaccel_device",
        ] {
            let position = args
                .iter()
                .position(|arg| arg == flag)
                .unwrap_or_else(|| panic!("falta {flag}"));
            assert!(position < input, "{flag} debe ir antes de -i");
        }
        assert!(
            args.windows(2)
                .any(|pair| pair == ["-hwaccel_output_format", "vaapi"])
        );
        let vf = args
            .iter()
            .position(|arg| arg == "-vf")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert_eq!(
            vf,
            "scale_vaapi=w=1920:h=1080:format=nv12,hwdownload,format=nv12,hwupload"
        );
        assert!(args.windows(2).any(|pair| pair == ["-c:v", "h264_vaapi"]));
    }

    #[test]
    fn vaapi_pipeline_con_filtros_cpu_hace_roundtrip() {
        if crate::hardware::vaapi_device().is_none() {
            return;
        }
        let plan = vaapi_test_plan(VaapiPipeline {
            width: 1920,
            height: 1080,
            convert_range: true,
            before_scale: vec!["hqdn3d=1.5:1.2:2.5:2".into()],
            after_scale: vec![
                "eq=contrast=1.000:brightness=0.033:saturation=1.130".into(),
                "cas=strength=0.30".into(),
                "deband=1thr=0.012:2thr=0.012:3thr=0.012:range=12:blur=1".into(),
            ],
        });
        let args = build_ffmpeg_args(&plan).unwrap();
        let vf = args
            .iter()
            .position(|arg| arg == "-vf")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert_eq!(
            vf,
            "hwdownload,format=nv12,hqdn3d=1.5:1.2:2.5:2,format=nv12,hwupload,\
scale_vaapi=w=1920:h=1080:format=nv12:out_range=tv,\
hwdownload,format=nv12,eq=contrast=1.000:brightness=0.033:saturation=1.130,\
cas=strength=0.30,deband=1thr=0.012:2thr=0.012:3thr=0.012:range=12:blur=1,\
format=nv12,hwupload"
        );
    }

    #[test]
    fn vaapi_pipeline_limita_la_entrada_si_hay_recorte() {
        if crate::hardware::vaapi_device().is_none() {
            return;
        }
        let mut plan = vaapi_test_plan(VaapiPipeline {
            width: 1920,
            height: 1080,
            convert_range: true,
            before_scale: vec![],
            after_scale: vec![],
        });
        plan.trim_start_sec = Some(1.5);
        plan.trim_sec = Some(4.0);
        let args = build_ffmpeg_args(&plan).unwrap();
        let input = args.iter().position(|arg| arg == "-i").unwrap();
        let ss = args.iter().position(|arg| arg == "-ss").unwrap();
        let t = args.iter().position(|arg| arg == "-t").unwrap();
        assert!(ss < t && t < input, "esperaba -ss y -t antes de -i");
        assert_eq!(args[t + 1], "4.000");
        assert_eq!(
            args.iter().filter(|arg| *arg == "-t").count(),
            1,
            "el -t de salida no debe duplicarse"
        );
    }

    #[test]
    fn vaapi_con_watermark_vuelve_a_la_ruta_anterior() {
        if crate::hardware::vaapi_device().is_none() {
            return;
        }
        let mut plan = vaapi_test_plan(VaapiPipeline {
            width: 1920,
            height: 1080,
            convert_range: false,
            before_scale: vec![],
            after_scale: vec![],
        });
        plan.watermark = Some(WatermarkOverlay {
            path: "/tmp/logo.png".into(),
            width: 100,
            margin: 10,
            opacity: 0.8,
            position: WatermarkPosition::TopRight,
        });
        let args = build_ffmpeg_args(&plan).unwrap();
        assert!(
            !args
                .iter()
                .any(|arg| arg == "-hwaccel_output_format")
        );
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.contains("overlay="));
        assert!(!graph.contains("scale_vaapi"));
        assert!(
            !args.iter().any(|arg| arg == "-vf")
                || !args
                    .windows(2)
                    .any(|pair| pair[0] == "-vf" && pair[1].contains("scale_vaapi"))
        );
    }

    #[test]
    fn audio_input_se_mapea_como_segundo_input() {
        let mut plan = plan();
        plan.audio_input = Some("/tmp/nivelado.wav".into());
        plan.audio_filter = Some("volume=1.000dB,alimiter=limit=0.841:level=false".into());
        let args = build_ffmpeg_args(&plan).unwrap();
        assert!(
            args.windows(2)
                .any(|pair| pair == ["-i", "/tmp/nivelado.wav"])
        );
        assert!(args.windows(2).any(|pair| pair == ["-map", "0:v:0"]));
        assert!(args.windows(2).any(|pair| pair == ["-map", "1:a:0"]));
        assert!(
            args.windows(2)
                .any(|pair| pair == ["-af", "volume=1.000dB,alimiter=limit=0.841:level=false"])
        );
    }

    #[test]
    fn audio_input_con_marca_de_agua_usa_el_tercer_input() {
        let mut plan = plan();
        plan.audio_input = Some("/tmp/nivelado.wav".into());
        plan.audio_filter = Some("volume=1.000dB,alimiter=limit=0.841:level=false".into());
        plan.watermark = Some(WatermarkOverlay {
            path: "/tmp/logo.png".into(),
            width: 100,
            margin: 10,
            opacity: 0.8,
            position: WatermarkPosition::TopRight,
        });
        let args = build_ffmpeg_args(&plan).unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-map", "2:a:0"]));
        assert!(args.windows(2).any(|pair| pair == ["-map", "[vout_wm]"]));
    }

    #[test]
    fn pre_filter_va_al_inicio_de_vf_y_de_los_grafos() {
        let mut plan = plan();
        plan.filters = vec!["scale=1280:720".into(), "format=yuv420p".into()];
        plan.pre_filter = Some("vidstabtransform=input='/tmp/c1.trf':smoothing=15".into());
        let args = build_ffmpeg_args(&plan).unwrap();
        let vf = args
            .iter()
            .position(|arg| arg == "-vf")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert_eq!(
            vf,
            "vidstabtransform=input='/tmp/c1.trf':smoothing=15,scale=1280:720,format=yuv420p"
        );

        let mut blur = plan.clone();
        blur.filters.clear();
        blur.filter_complex = Some(
            "[0:v]setsar=1,split=2[bg][fg];[bg]scale=320:180[bgblur];[bgblur][fg]overlay=(W-w)/2:(H-h)/2[vout]"
                .into(),
        );
        let args = build_ffmpeg_args(&blur).unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.starts_with(
            "[0:v]vidstabtransform=input='/tmp/c1.trf':smoothing=15,setsar=1,split=2[bg][fg]"
        ));

        let mut with_watermark = plan.clone();
        with_watermark.watermark = Some(WatermarkOverlay {
            path: "/tmp/logo.png".into(),
            width: 100,
            margin: 10,
            opacity: 0.8,
            position: WatermarkPosition::TopRight,
        });
        let args = build_ffmpeg_args(&with_watermark).unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.starts_with(
            "[0:v]vidstabtransform=input='/tmp/c1.trf':smoothing=15,scale=1280:720,format=yuv420p[base];"
        ));

        // El encoder por hardware y el fallback no cambian por estabilizar.
        let mut hardware = plan.clone();
        hardware.encoder = "h264_nvenc".into();
        hardware.encoder_kind = EncoderKind::Nvenc;
        let args = build_ffmpeg_args(&hardware).unwrap();
        assert!(args.windows(2).any(|pair| pair == ["-c:v", "h264_nvenc"]));
        let vf = args
            .iter()
            .position(|arg| arg == "-vf")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(vf.starts_with("vidstabtransform="));
    }

    #[test]
    fn av1_usa_calidad_constante_y_10_bits() {
        let mut plan = plan();
        plan.codec = "av1".into();
        plan.encoder = "libsvtav1".into();
        plan.crf = 35;
        plan.pix_fmt = "yuv420p10le".into();
        let args = build_ffmpeg_args(&plan).unwrap();
        for pair in [
            ["-c:v", "libsvtav1"],
            ["-crf", "35"],
            ["-preset", "8"],
            ["-pix_fmt", "yuv420p10le"],
        ] {
            assert!(args.windows(2).any(|item| item == pair), "{pair:?}");
        }
        assert!(!args.iter().any(|arg| arg == "-profile:v" || arg == "-tag:v"));

        plan.encoder = "av1_nvenc".into();
        let args = build_ffmpeg_args(&plan).unwrap();
        assert!(args.windows(2).any(|item| item == ["-cq", "35"]));
        assert!(args.windows(2).any(|item| item == ["-pix_fmt", "p010le"]));
    }

    #[test]
    fn source_filter_va_siempre_el_primero() {
        let value = |args: &[String], flag: &str| {
            let index = args.iter().position(|arg| arg == flag).unwrap();
            args[index + 1].clone()
        };
        let mut plan = plan();
        plan.tonemap = true;
        plan.filters = vec!["TONEMAP".into(), "format=yuv420p".into()];
        plan.pre_filter = Some("vidstabtransform=input='/tmp/c1.trf'".into());
        plan.source_filter = Some("fps=30,scale=1920:1080".into());
        let expected = "fps=30,scale=1920:1080,TONEMAP,vidstabtransform=input='/tmp/c1.trf'";
        assert_eq!(
            value(&build_ffmpeg_args(&plan).unwrap(), "-vf"),
            format!("{expected},format=yuv420p")
        );

        let mut blur = plan.clone();
        blur.filters.clear();
        blur.filter_complex = Some("[0:v]TONEMAP,setsar=1,split=2[bg][fg];[bg][fg]overlay[vout]".into());
        assert!(
            value(&build_ffmpeg_args(&blur).unwrap(), "-filter_complex")
                .starts_with(&format!("[0:v]{expected},setsar=1,split=2"))
        );

        plan.watermark = Some(WatermarkOverlay {
            path: "/tmp/logo.png".into(),
            width: 100,
            margin: 10,
            opacity: 0.8,
            position: WatermarkPosition::TopRight,
        });
        assert!(
            value(&build_ffmpeg_args(&plan).unwrap(), "-filter_complex")
                .starts_with(&format!("[0:v]{expected},format=yuv420p[base]"))
        );
    }

    #[test]
    fn pre_filter_va_despues_del_tonemap_en_hdr() {
        const TONEMAP: &str = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";
        let mut plan = plan();
        plan.tonemap = true;
        plan.filters = vec![TONEMAP.into(), "scale=1280:720".into(), "format=yuv420p".into()];
        plan.pre_filter = Some("vidstabtransform=input='/tmp/c1.trf':smoothing=15".into());
        let args = build_ffmpeg_args(&plan).unwrap();
        let vf = args
            .iter()
            .position(|arg| arg == "-vf")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert_eq!(
            vf,
            format!("{TONEMAP},vidstabtransform=input='/tmp/c1.trf':smoothing=15,scale=1280:720,format=yuv420p")
        );

        let mut blur = plan.clone();
        blur.filters.clear();
        blur.filter_complex = Some(format!(
            "[0:v]{TONEMAP},setsar=1,split=2[bg][fg];[bg][fg]overlay[vout]"
        ));
        let args = build_ffmpeg_args(&blur).unwrap();
        let graph = args
            .iter()
            .position(|arg| arg == "-filter_complex")
            .map(|index| args[index + 1].clone())
            .unwrap();
        assert!(graph.starts_with(&format!(
            "[0:v]{TONEMAP},vidstabtransform=input='/tmp/c1.trf':smoothing=15,setsar=1,split=2[bg][fg]"
        )));
    }
}

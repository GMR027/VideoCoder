use crate::error::{Error, Result};
use crate::hardware::{EncoderCatalog, EncoderKind, EncoderPreference};
use crate::presets::{Preset, PresetKind, preset_by_id};
use crate::quality::{
    EnhanceChain, EnhanceOptions, SourceProfile, SpeedMode, enhancement_chain,
};
use crate::probe::{HdrInfo, MediaInfo};
use crate::stabilize::StabilizationGeometry;
use crate::util::{even, format_duration};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QualityMode {
    Ultra,
    Max,
    Balanced,
}

impl QualityMode {
    pub fn crf_offset(self) -> i16 {
        match self {
            Self::Ultra => -2,
            Self::Max => 0,
            Self::Balanced => 3,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FillMode {
    Auto,
    Fit,
    Fill,
    Blur,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Orientation {
    Horizontal,
    Vertical,
}

impl Orientation {
    pub fn from_dimensions(width: u32, height: u32) -> Self {
        if width >= height {
            Self::Horizontal
        } else {
            Self::Vertical
        }
    }
}

/// Punto de la fuente que queda en el centro del encuadre al recortar para
/// llenar el formato destino. `0.0` es el borde izquierdo/superior y `1.0` el
/// derecho/inferior; `0.5` mantiene el recorte centrado.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CropFocus {
    #[serde(default = "default_crop_focus")]
    pub x: f64,
    #[serde(default = "default_crop_focus")]
    pub y: f64,
}

fn default_crop_focus() -> f64 {
    0.5
}

impl Default for CropFocus {
    fn default() -> Self {
        Self { x: 0.5, y: 0.5 }
    }
}

impl CropFocus {
    pub fn clamped(self) -> Self {
        let clamp = |value: f64| {
            if value.is_finite() {
                value.clamp(0.0, 1.0)
            } else {
                0.5
            }
        };
        Self {
            x: clamp(self.x),
            y: clamp(self.y),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanOptions {
    pub quality: QualityMode,
    pub fill: FillMode,
    #[serde(default)]
    pub orientation: Option<Orientation>,
    #[serde(default)]
    pub trim: Option<TrimRange>,
    /// Sección del encuadre que se conserva al recortar (`FillMode::Fill`).
    #[serde(default)]
    pub crop_focus: CropFocus,
    pub encoder_preference: EncoderPreference,
    pub encoder_override: Option<String>,
    pub output: PathBuf,
    /// Velocidad frente a calidad por bit. Por defecto, calidad.
    #[serde(default)]
    pub speed: SpeedMode,
    /// Mejoras de imagen (limpieza, nitidez, deband, color).
    #[serde(default)]
    pub enhance: EnhanceOptions,
    /// Análisis de la fuente para las mejoras automáticas.
    #[serde(default)]
    pub source_profile: Option<SourceProfile>,
    /// En exportaciones por GPU omite los filtros de mejora que solo pueden
    /// correr en CPU (color automático, CAS, deband, reducción de ruido).
    #[serde(default)]
    pub gpu_omit_cpu_filters: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimRange {
    pub start_sec: f64,
    pub end_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioPlan {
    pub bitrate_kbps: u32,
    pub sample_rate: u32,
    pub channels: u32,
}

/// Pipeline VA-API para el camino simple en 8 bits: la GPU decodifica, escala
/// y convierte el rango; los filtros de mejora sin equivalente VAAPI fiable se
/// aplican en CPU entre `hwdownload` y `hwupload` (salvo que se omitan).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaapiPipeline {
    pub width: u32,
    pub height: u32,
    /// Convierte rango completo de la fuente a limitado en la GPU.
    #[serde(default)]
    pub convert_range: bool,
    /// Filtros CPU que van antes del escalado.
    #[serde(default)]
    pub before_scale: Vec<String>,
    /// Filtros CPU que van después del escalado.
    #[serde(default)]
    pub after_scale: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodePlan {
    pub input: String,
    pub output: String,
    pub preset_id: String,
    pub preset_label: String,
    pub platform: String,
    pub duration_sec: f64,
    pub trim_sec: Option<f64>,
    pub trim_start_sec: Option<f64>,
    pub trim_end_sec: Option<f64>,
    pub trim_warning: Option<String>,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub fps_arg: String,
    pub codec: String,
    pub profile: String,
    pub level: String,
    pub encoder: String,
    pub encoder_kind: EncoderKind,
    pub crf: u8,
    pub maxrate_kbps: Option<u32>,
    pub bufsize_kbps: Option<u32>,
    pub gop: u32,
    /// Permite fotogramas clave en los cambios de escena (Archivo).
    #[serde(default)]
    pub scene_cut: bool,
    /// Velocidad del encoder por software (preset de x264/x265/SVT-AV1).
    #[serde(default)]
    pub speed: SpeedMode,
    pub pix_fmt: String,
    pub filters: Vec<String>,
    #[serde(default)]
    pub filter_complex: Option<String>,
    /// Decodificación, escalado y rango en GPU con VA-API (camino simple).
    #[serde(default)]
    pub vaapi: Option<VaapiPipeline>,
    /// Reducción de fps y tamaño que va la primera de la cadena, incluso antes
    /// del tonemapping. Solo se usa al estabilizar.
    #[serde(default)]
    pub source_filter: Option<String>,
    /// La fuente SDR usa rango completo (`yuvj420p`/`pc`).
    #[serde(default)]
    pub source_full_range: bool,
    /// Filtro que debe ejecutarse antes que `filters`/`filter_complex`
    /// (por ejemplo `vidstabtransform` o `deshake`).
    #[serde(default)]
    pub pre_filter: Option<String>,
    pub blur: bool,
    pub tonemap: bool,
    pub source_hdr: bool,
    pub hdr: bool,
    pub hdr_format: Option<String>,
    pub color_primaries: String,
    pub color_transfer: String,
    pub colorspace: String,
    pub color_range: String,
    pub color_tags: bool,
    pub x265_params: Option<String>,
    pub audio: Option<AudioPlan>,
    /// WAV ya nivelado que sustituye al audio de la fuente.
    #[serde(default)]
    pub audio_input: Option<String>,
    /// Cadena de audio final (ganancia lineal + limitador).
    #[serde(default)]
    pub audio_filter: Option<String>,
    pub container: String,
    pub faststart: bool,
    pub estimated_size_bytes: u64,
    pub warnings: Vec<String>,
    #[serde(default)]
    pub watermark: Option<crate::watermark::WatermarkOverlay>,
    /// Resultado de la búsqueda de calidad por VMAF, si se hizo.
    #[serde(default)]
    pub quality_search: Option<crate::quality::QualitySearchResult>,
    /// El CRF viene de una búsqueda por VMAF: los encoders por hardware usan
    /// calidad constante con techo en vez de VBR al techo.
    #[serde(default)]
    pub quality_rate: bool,
}

pub fn plan_encode(
    info: &MediaInfo,
    preset: &Preset,
    options: &PlanOptions,
    catalog: &EncoderCatalog,
) -> Result<EncodePlan> {
    if info.duration_sec <= 0.0 {
        return Err(Error::InvalidDuration(info.duration_sec));
    }

    let mut warnings = Vec::new();

    let upgraded = upgraded_preset(info, preset, options.orientation, &mut warnings);
    let preset = upgraded.as_ref().unwrap_or(preset);
    if preset.kind == PresetKind::Social && options.speed == SpeedMode::Monster {
        warnings.push(
            "En «Subir a red» el modo Monstruo usa el preset rápido: la plataforma vuelve a comprimir y el lento no se nota después de subir (+0.05 VMAF, 2.4× más tiempo). Monstruo sigue aplicando en Archivo final."
                .to_string(),
        );
    }

    let (trim_start, trim_end, trim_sec, trim_warning) = resolve_trim(
        info.duration_sec,
        preset.limits.max_duration_sec.map(|value| value as f64),
        preset.limits.trim_to_limit,
        options.trim,
    );
    let effective_duration = trim_sec.unwrap_or(info.duration_sec);

    let (target_width, target_height, _orientation) =
        resolve_target_dimensions(info, preset, options.orientation);
    let dimensions = compute_dimensions(
        info,
        preset,
        target_width,
        target_height,
        options.fill,
        options.crop_focus,
        &mut warnings,
    );
    let (width, height) = (dimensions.width, dimensions.height);
    let (fps, fps_arg) = compute_fps(info, preset, options.enhance.fps_target, &mut warnings);
    let gop = ((preset.video.gop_seconds * fps).round() as u32).max(1);

    let source_full_range = info.is_full_range_sdr();
    let mut hdr_path = false;
    let mut hdr_format: Option<String> = None;
    let mut codec = preset.video.codec.clone();
    let mut profile = preset.video.profile.clone();
    let mut level = preset.video.level.clone();
    let mut crf = if preset.video.codec == "av1" {
        // AV1 usa una escala de 0 a 63, no de 0 a 51.
        let offset = (options.quality.crf_offset() as f64 * 63.0 / 51.0).round() as i16;
        (preset.video.crf as i16 + offset).clamp(1, 63) as u8
    } else {
        (preset.video.crf as i16 + options.quality.crf_offset()).clamp(0, 51) as u8
    };
    let mut pix_fmt = if preset.kind == PresetKind::Archive {
        preset.video.pix_fmt.clone()
    } else {
        "yuv420p".to_string()
    };
    let mut maxrate_mbps = preset.video.maxrate_mbps;
    let mut bufsize_mbps = preset.video.bufsize_mbps;
    let mut color_primaries = "bt709".to_string();
    let mut color_transfer = "bt709".to_string();
    let mut colorspace = "bt709".to_string();
    let mut color_range = "tv".to_string();
    let mut color_tags = true;
    let mut x265_params: Option<String> = None;
    let mut tonemap = false;
    let mut encoder_choice: Option<(String, EncoderKind)> = None;

    if let (Some(hdr), Some(hdr_preset)) = (info.hdr.as_ref(), preset.hdr.as_ref()) {
        if hdr_supported(hdr) {
            match choose_hdr_encoder(
                &hdr_preset.codec,
                options,
                catalog,
                hdr_preset.prefer_software,
                hdr,
                &mut warnings,
            ) {
                Ok(choice) => {
                    hdr_path = true;
                    hdr_format = Some(hdr.format.clone());
                    codec = hdr_preset.codec.clone();
                    profile = hdr_preset.profile.clone();
                    level = hdr_preset.level.clone();
                    crf = (hdr_preset.crf as i16 + options.quality.crf_offset()).clamp(0, 51) as u8;
                    pix_fmt = hdr_preset.pix_fmt.clone();
                    maxrate_mbps = Some(hdr_preset.maxrate_mbps);
                    bufsize_mbps = Some(hdr_preset.bufsize_mbps);
                    color_primaries = "bt2020".to_string();
                    color_transfer = hdr.transfer.clone();
                    colorspace = "bt2020nc".to_string();
                    color_range = "tv".to_string();
                    color_tags = true;
                    x265_params = build_x265_hdr_params(hdr);
                    encoder_choice = Some(choice);

                    if hdr.format == "dolbyVision" {
                        warnings.push(
                            "Dolby Vision se conserva como capa base HDR (sin metadata dinámica); YouTube no acepta Dolby Vision."
                                .to_string(),
                        );
                    }
                    if hdr.format == "hdr10" && hdr.mastering_display.is_none() {
                        warnings.push(
                            "La fuente no incluye mastering display; se conservará HDR10 sin esa metadata."
                                .to_string(),
                        );
                    }
                }
                Err(error) => {
                    warnings.push(format!(
                        "No hay un encoder HDR 10-bit disponible ({error}); se convertirá a SDR BT.709."
                    ));
                }
            }
        } else {
            warnings.push(
                "Este HDR (Dolby Vision perfil 5 o transferencia no compatible) no se puede conservar; se convertirá a SDR BT.709."
                    .to_string(),
            );
        }
    }

    if !hdr_path && info.is_hdr {
        if catalog.has_tonemap {
            tonemap = true;
            color_primaries = "bt709".to_string();
            color_transfer = "bt709".to_string();
            colorspace = "bt709".to_string();
            color_range = "tv".to_string();
            color_tags = true;
            warnings.push(
                "La fuente es HDR; se convertirá a SDR BT.709 para evitar colores lavados."
                    .to_string(),
            );
        } else {
            color_tags = false;
            warnings.push(
                "La fuente es HDR y este FFmpeg no incluye tonemap; el color puede quedar incorrecto."
                    .to_string(),
            );
        }
    }

    let (maxrate_kbps, bufsize_kbps) = compute_bitrate(
        info,
        preset,
        effective_duration,
        width,
        height,
        maxrate_mbps,
        bufsize_mbps,
        &mut warnings,
    );
    let (maxrate_kbps, bufsize_kbps) =
        apply_quality_to_bitrate(maxrate_kbps, bufsize_kbps, options.quality, preset.kind);

    let (encoder, encoder_kind) = match encoder_choice {
        Some(choice) => choice,
        None => choose_encoder(&codec, preset.kind, options, catalog, &mut warnings)?,
    };
    // Con un techo, los encoders por hardware gastan siempre ese bitrate. En
    // Archivo se codifica a calidad constante para no inflar el tamaño.
    let (maxrate_kbps, bufsize_kbps) =
        if preset.kind == PresetKind::Archive && encoder_kind != EncoderKind::Software {
            (None, None)
        } else {
            (maxrate_kbps, bufsize_kbps)
        };

    let mut filters = Vec::new();
    let mut filter_complex = None;
    let mut blur = false;
    let plain_scale = vaapi_plain_scale(dimensions.filter.as_deref());

    // Mejoras de imagen: cuánto se escala decide dónde va cada filtro.
    let scale_factor = (width as f64 / info.display_width.max(1) as f64)
        .min(height as f64 / info.display_height.max(1) as f64);
    // En GPU el usuario puede pedir máxima velocidad: se omiten los filtros
    // que solo pueden correr en CPU. El plan de respaldo por software los
    // vuelve a incluir porque allí el encoder no es VAAPI.
    let omit_cpu_for_gpu = options.gpu_omit_cpu_filters && encoder_kind == EncoderKind::Vaapi;
    let enhance = if omit_cpu_for_gpu {
        EnhanceChain::default()
    } else {
        enhancement_chain(
            &options.enhance,
            options.source_profile.as_ref().unwrap_or(&SourceProfile::default()),
            scale_factor,
            pix_fmt.contains("10"),
        )
    };

    if dimensions.blur {
        blur = true;
        filter_complex = Some(build_blur_filter_complex(
            if tonemap {
                Some(TONEMAP_FILTER)
            } else {
                source_full_range.then_some(LIMITED_RANGE_FILTER)
            },
            width,
            height,
            &pix_fmt,
            &encoder,
            &enhance,
        ));
    } else {
        if tonemap {
            filters.push(TONEMAP_FILTER.to_string());
        }
        filters.extend(enhance.before_scale.iter().cloned());

        // Los FFmpeg recientes conservan el rango completo si no se pide el
        // cambio. Si hay escalado, el cambio de rango va en la misma pasada
        // para redondear una sola vez (evita bandas en cielos y degradados).
        match dimensions.filter {
            Some(filter) if source_full_range && !tonemap => {
                filters.push(merge_range_into_scale(&filter));
            }
            Some(filter) => {
                filters.push(filter);
                if source_full_range && !tonemap {
                    filters.push("scale=out_range=tv".to_string());
                }
            }
            None => {
                if source_full_range && !tonemap {
                    filters.push("scale=out_range=tv".to_string());
                }
            }
        }
        filters.extend(enhance.after_scale.iter().cloned());
        filters.push(format!("format={pix_fmt}"));
    }

    // VA-API puede decodificar, escalar y convertir el rango en la GPU en el
    // camino simple. El watermark, el blur, el tonemapping HDR y la
    // estabilización (que se añade después al plan) siguen por la ruta de
    // siempre; `encoder.rs` lo comprueba antes de usar este pipeline.
    let vaapi = if encoder_kind == EncoderKind::Vaapi
        && !blur
        && filter_complex.is_none()
        && !tonemap
        && !hdr_path
        && !info.is_hdr
        && !pix_fmt.contains("10")
        && plain_scale
        && vaapi_codec_supported(&info.video.codec)
    {
        Some(VaapiPipeline {
            width,
            height,
            convert_range: source_full_range && !tonemap,
            before_scale: enhance.before_scale.clone(),
            after_scale: enhance.after_scale.clone(),
        })
    } else {
        None
    };

    let audio = info.audio.as_ref().map(|_| AudioPlan {
        bitrate_kbps: preset.audio.bitrate_kbps,
        sample_rate: preset.audio.sample_rate,
        channels: preset.audio.channels,
    });

    let avg_video_kbps = if let Some(maxrate) = maxrate_kbps {
        maxrate as f64 * 0.72
    } else {
        let source_kbps = info.bit_rate as f64 / 1000.0;
        if source_kbps > 0.0 {
            source_kbps * 0.55
        } else {
            6000.0
        }
    };
    let audio_kbps = audio
        .as_ref()
        .map(|audio| audio.bitrate_kbps as f64)
        .unwrap_or(0.0);
    let estimated_size_bytes =
        ((avg_video_kbps + audio_kbps) * 1000.0 / 8.0 * effective_duration) as u64;

    Ok(EncodePlan {
        input: info.path.clone(),
        output: options.output.to_string_lossy().to_string(),
        preset_id: preset.id.clone(),
        preset_label: preset.label.clone(),
        platform: preset.platform.clone(),
        duration_sec: effective_duration,
        trim_sec,
        trim_start_sec: trim_sec.map(|_| trim_start),
        trim_end_sec: trim_sec.map(|_| trim_end),
        trim_warning,
        width,
        height,
        fps,
        fps_arg,
        codec,
        profile,
        level,
        encoder,
        encoder_kind,
        crf,
        maxrate_kbps,
        bufsize_kbps,
        gop,
        // Fotogramas clave en los cambios de escena: mejor calidad por bit y
        // las plataformas lo aceptan; el GOP máximo sigue fijo.
        scene_cut: true,
        speed: encode_speed(preset.kind, options.speed),
        pix_fmt,
        filters,
        filter_complex,
        vaapi,
        source_filter: None,
        source_full_range,
        pre_filter: None,
        blur,
        tonemap,
        source_hdr: info.is_hdr,
        hdr: hdr_path,
        hdr_format,
        color_primaries,
        color_transfer,
        colorspace,
        color_range,
        color_tags,
        x265_params,
        audio,
        audio_input: None,
        audio_filter: None,
        container: preset.container.clone(),
        faststart: preset.faststart,
        estimated_size_bytes,
        warnings,
        watermark: None,
        quality_search: None,
        quality_rate: false,
    })
}

/// Geometría de estabilización para un plan ya resuelto.
pub fn plan_stabilization_geometry(
    info: &MediaInfo,
    plan: &EncodePlan,
    options: &PlanOptions,
) -> StabilizationGeometry {
    let horizontal = plan.width as f64 / info.display_width.max(1) as f64;
    let vertical = plan.height as f64 / info.display_height.max(1) as f64;
    let mut scale = if options.fill == FillMode::Fill {
        horizontal.max(vertical)
    } else {
        horizontal.min(vertical)
    };
    // El zoom que oculta los bordes amplía un poco la imagen.
    if options.quality == QualityMode::Ultra {
        scale *= 1.25;
    }
    StabilizationGeometry::new(
        info.display_width,
        info.display_height,
        info.video.fps,
        scale,
        Some((plan.fps, &plan.fps_arg)),
    )
    .with_full_range(plan.source_full_range)
}

fn hdr_supported(hdr: &HdrInfo) -> bool {
    if hdr.dovi_profile == Some(5) {
        return false;
    }
    matches!(hdr.transfer.as_str(), "smpte2084" | "arib-std-b67")
}

fn build_x265_hdr_params(hdr: &HdrInfo) -> Option<String> {
    let transfer = match hdr.transfer.as_str() {
        "smpte2084" => "smpte2084",
        "arib-std-b67" => "arib-std-b67",
        _ => return None,
    };

    let mut params =
        format!("repeat-headers=1:colorprim=bt2020:transfer={transfer}:colormatrix=bt2020nc");
    if transfer == "smpte2084" {
        params = format!("hdr-opt=1:{params}");
    }

    if let Some(mastering) = &hdr.mastering_display {
        params.push_str(&format!(":master-display={mastering}"));
    }
    if let (Some(max_cll), Some(max_fall)) = (hdr.max_cll, hdr.max_fall) {
        params.push_str(&format!(":max-cll={max_cll},{max_fall}"));
    }

    Some(params)
}

pub(crate) const TONEMAP_FILTER: &str = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";
/// Escalado de máxima precisión de swscale: Lanczos con redondeo exacto y
/// croma interpolado a resolución completa (menos bordes de color y bandas).
pub(crate) const SCALE_FLAGS: &str = "lanczos+accurate_rnd+full_chroma_int+full_chroma_inp";

/// `true` si el filtro de dimensiones es un `scale=` simple (sin pad/crop):
/// `scale_vaapi` lo puede hacer en la GPU. Fit/Fill y el blur usan pad, crop u
/// overlays que no tienen equivalente VAAPI fiable.
fn vaapi_plain_scale(filter: Option<&str>) -> bool {
    let Some(filter) = filter else {
        return true;
    };
    filter.starts_with("scale=")
        && !filter.contains("force_original_aspect_ratio")
        && !filter.contains(",crop=")
        && !filter.contains(",pad=")
}

/// Códecs que la decodificación VA-API suele admitir en GPU.
fn vaapi_codec_supported(codec: &str) -> bool {
    matches!(
        codec.to_ascii_lowercase().as_str(),
        "h264" | "hevc" | "av1" | "vp9"
    )
}

/// Añade la conversión de rango completo a limitado al primer `scale=` del
/// filtro, para hacer escalado y rango en una sola pasada.
fn merge_range_into_scale(filter: &str) -> String {
    let Some(start) = filter.find("scale=") else {
        return format!("{filter},scale=out_range=tv");
    };
    let end = filter[start..]
        .find(',')
        .map(|offset| start + offset)
        .unwrap_or(filter.len());
    format!(
        "{}:in_range=pc:out_range=tv{}",
        &filter[..end],
        &filter[end..]
    )
}

/// Preset del encoder por software. En «Subir a red» siempre el rápido: la
/// plataforma vuelve a comprimir y un máster más lento no se nota después.
/// Medido: x264 slower y medium quedan en el mismo VMAF tras la recompresión
/// de Instagram; en YouTube, subir 4K o 1080p dio 38.2 frente a 37.8; y el
/// preset de Monstruo (veryslow) solo ganaba 0.05–0.3 VMAF antes de subir
/// tardando 2.4× más. Archivo final mantiene el preset elegido.
pub fn encode_speed(kind: PresetKind, speed: SpeedMode) -> SpeedMode {
    match kind {
        PresetKind::Social => SpeedMode::Fast,
        PresetKind::Archive => speed,
    }
}

/// Cambia a un preset superior de la misma plataforma cuando la fuente lo
/// merece (YouTube 1080p → 4K con fuentes de 1440p o más: YouTube da VP9/AV1
/// y más bitrate a las subidas 4K aunque se vean en 1080p).
fn upgraded_preset(
    info: &MediaInfo,
    preset: &Preset,
    _orientation: Option<Orientation>,
    warnings: &mut Vec<String>,
) -> Option<Preset> {
    let short_side = info.display_width.min(info.display_height);
    if let Some(suggest) = preset.suggest.as_ref()
        && short_side >= suggest.min_short_side
        && preset
            .upgrade_to
            .as_ref()
            .is_none_or(|upgrade| short_side < upgrade.min_short_side)
        && let Ok(target) = preset_by_id(&suggest.preset_id)
    {
        warnings.push(format!(
            "Sugerencia: elige «{}». {}",
            target.label, suggest.reason
        ));
    }
    let upgrade = preset.upgrade_to.as_ref()?;
    if short_side < upgrade.min_short_side {
        return None;
    }
    let target = preset_by_id(&upgrade.preset_id).ok()?;
    warnings.push(format!(
        "La fuente es de {}×{}; se exportará como {} para que la plataforma conserve más calidad.",
        info.display_width, info.display_height, target.label
    ));
    Some(target)
}

pub(crate) const LIMITED_RANGE_FILTER: &str = "scale=out_range=tv,format=yuv420p";
const MIN_TRIM_SEC: f64 = 0.5;

fn resolve_trim(
    source_duration: f64,
    max_duration: Option<f64>,
    trim_to_limit: bool,
    requested: Option<TrimRange>,
) -> (f64, f64, Option<f64>, Option<String>) {
    if source_duration <= 0.0 {
        return (0.0, 0.0, None, None);
    }

    let mut start = requested.map(|range| range.start_sec).unwrap_or(0.0);
    let mut end = requested
        .map(|range| range.end_sec)
        .unwrap_or(source_duration);
    let requested_start = start;
    let requested_end = end;

    start = start.clamp(0.0, (source_duration - MIN_TRIM_SEC).max(0.0));
    end = end.clamp(0.0, source_duration);

    let mut warning = None;
    if requested.is_some()
        && ((start - requested_start).abs() > 0.001 || (end - requested_end).abs() > 0.001)
    {
        warning = Some("El rango se ajustó a los límites del video.".to_string());
    }

    if let Some(max_duration) = max_duration
        && trim_to_limit
        && max_duration > 0.0
    {
        if requested.is_none() && source_duration > max_duration {
            start = 0.0;
            end = max_duration;
            warning = Some(format!(
                "Se recortará a {} para cumplir el límite de este formato.",
                format_duration(max_duration)
            ));
        } else if requested.is_some() && end - start > max_duration + 0.001 {
            if start + max_duration <= source_duration {
                end = start + max_duration;
            } else {
                end = source_duration;
                start = (end - max_duration).max(0.0);
            }
            warning = Some(format!(
                "El recorte se limitó a {} para cumplir el límite de este formato.",
                format_duration(max_duration)
            ));
        }
    }

    if end - start < MIN_TRIM_SEC {
        end = (start + MIN_TRIM_SEC).min(source_duration);
        if end - start < MIN_TRIM_SEC {
            start = (end - MIN_TRIM_SEC).max(0.0);
        }
        if requested.is_some() && warning.is_none() {
            warning =
                Some("El rango era demasiado corto; se ajustó a la duración mínima.".to_string());
        }
    }

    let trimmed = start > 0.001 || end < source_duration - 0.001;
    let trim_sec = trimmed.then_some(end - start);

    if trimmed && warning.is_none() {
        warning = Some(format!(
            "Se recortará del {} al {} ({}).",
            format_duration(start),
            format_duration(end),
            format_duration(end - start)
        ));
    }

    (start, end, trim_sec, warning)
}

struct DimensionResult {
    width: u32,
    height: u32,
    filter: Option<String>,
    blur: bool,
}

fn resolve_target_dimensions(
    info: &MediaInfo,
    preset: &Preset,
    requested: Option<Orientation>,
) -> (Option<u32>, Option<u32>, Orientation) {
    let source_orientation = Orientation::from_dimensions(info.display_width, info.display_height);

    let (Some(width), Some(height)) = (preset.video.width, preset.video.height) else {
        return (None, None, source_orientation);
    };

    let native = Orientation::from_dimensions(width, height);
    let orientation = requested.unwrap_or(native);

    if orientation == native {
        (Some(width), Some(height), orientation)
    } else {
        (Some(height), Some(width), orientation)
    }
}

fn fill_crop_filter(target_width: u32, target_height: u32, crop_focus: CropFocus) -> String {
    let focus = crop_focus.clamped();
    if (focus.x - 0.5).abs() < 1e-6 && (focus.y - 0.5).abs() < 1e-6 {
        return format!("crop={target_width}:{target_height}");
    }
    // `iw`/`ih` son las dimensiones ya escaladas para cubrir el destino. El
    // sobrante se reparte según el foco elegido (0 = izquierda/arriba,
    // 1 = derecha/abajo), igual que en la vista previa de la app.
    format!(
        "crop={target_width}:{target_height}:(iw-{target_width})*{:.4}:(ih-{target_height})*{:.4}",
        focus.x, focus.y
    )
}

fn compute_dimensions(
    info: &MediaInfo,
    preset: &Preset,
    target_width: Option<u32>,
    target_height: Option<u32>,
    fill_mode: FillMode,
    crop_focus: CropFocus,
    warnings: &mut Vec<String>,
) -> DimensionResult {
    let source_width = info.display_width;
    let source_height = info.display_height;

    let (Some(target_width), Some(target_height)) = (target_width, target_height) else {
        let width = even(source_width);
        let height = even(source_height);
        let filter = if width != source_width || height != source_height {
            Some(format!("scale={width}:{height}:flags={SCALE_FLAGS}"))
        } else {
            None
        };
        return DimensionResult {
            width,
            height,
            filter,
            blur: false,
        };
    };

    let target_width = even(target_width);
    let target_height = even(target_height);
    let same_aspect =
        source_width as u64 * target_height as u64 == source_height as u64 * target_width as u64;

    if source_width <= target_width
        && source_height <= target_height
        && !preset.allow_upscale
        && same_aspect
    {
        let width = even(source_width);
        let height = even(source_height);
        let filter = if width != source_width || height != source_height {
            Some(format!("scale={width}:{height}:flags={SCALE_FLAGS}"))
        } else {
            None
        };
        if (source_width, source_height) != (target_width, target_height) {
            warnings.push(
                "La fuente es más pequeña que el destino; se mantiene su resolución nativa."
                    .to_string(),
            );
        }
        return DimensionResult {
            width,
            height,
            filter,
            blur: false,
        };
    }

    if source_width == target_width && source_height == target_height {
        return DimensionResult {
            width: target_width,
            height: target_height,
            filter: None,
            blur: false,
        };
    }

    let fill = if fill_mode == FillMode::Auto {
        FillMode::Blur
    } else {
        fill_mode
    };

    if same_aspect {
        return DimensionResult {
            width: target_width,
            height: target_height,
            filter: Some(format!(
                "scale={target_width}:{target_height}:flags={SCALE_FLAGS}"
            )),
            blur: false,
        };
    }

    match fill {
        FillMode::Blur => {
            warnings.push(format!(
                "Se rellenará el fondo con una copia difuminada para ajustar a {target_width}×{target_height}."
            ));
            DimensionResult {
                width: target_width,
                height: target_height,
                filter: None,
                blur: true,
            }
        }
        FillMode::Fill => {
            warnings.push(format!(
                "Se recortará el encuadre para llenar {target_width}×{target_height}."
            ));
            DimensionResult {
                width: target_width,
                height: target_height,
                filter: Some(format!(
                    "scale={target_width}:{target_height}:force_original_aspect_ratio=increase:flags={SCALE_FLAGS},{}",
                    fill_crop_filter(target_width, target_height, crop_focus)
                )),
                blur: false,
            }
        }
        FillMode::Fit | FillMode::Auto => {
            warnings.push(format!(
                "Se añadirán bordes para encajar el video en {target_width}×{target_height}."
            ));
            DimensionResult {
                width: target_width,
                height: target_height,
                filter: Some(format!(
                    "scale={target_width}:{target_height}:force_original_aspect_ratio=decrease:flags={SCALE_FLAGS},pad={target_width}:{target_height}:(ow-iw)/2:(oh-ih)/2:color=black"
                )),
                blur: false,
            }
        }
    }
}

fn build_blur_filter_complex(
    tonemap: Option<&str>,
    target_width: u32,
    target_height: u32,
    pix_fmt: &str,
    encoder: &str,
    enhance: &crate::quality::EnhanceChain,
) -> String {
    let bg_width = even((target_width / 4).max(2));
    let bg_height = even((target_height / 4).max(2));
    let mut head = String::from("[0:v]");
    if let Some(filter) = tonemap {
        head.push_str(filter);
        head.push(',');
    }
    for filter in &enhance.before_scale {
        head.push_str(filter);
        head.push(',');
    }
    head.push_str("setsar=1,split=2[bg][fg];");
    let fg_extra: String = enhance
        .after_scale
        .iter()
        .map(|filter| format!(",{filter}"))
        .collect();

    let format_tail = if encoder.ends_with("_vaapi") {
        let hw_format = if pix_fmt.contains("10") {
            "p010"
        } else {
            "nv12"
        };
        format!("format={hw_format},hwupload")
    } else {
        format!("format={pix_fmt}")
    };

    format!(
        "{head}[bg]scale={bg_width}:{bg_height}:force_original_aspect_ratio=increase:flags=bicubic,crop={bg_width}:{bg_height},gblur=sigma=14,scale={target_width}:{target_height}:flags={SCALE_FLAGS},setsar=1[bgblur];[fg]scale={target_width}:{target_height}:force_original_aspect_ratio=decrease:flags={SCALE_FLAGS}{fg_extra},setsar=1[fgfit];[bgblur][fgfit]overlay=(W-w)/2:(H-h)/2:format=auto,{format_tail}[vout]"
    )
}

fn compute_fps(
    info: &MediaInfo,
    preset: &Preset,
    fps_target: Option<u32>,
    warnings: &mut Vec<String>,
) -> (f64, String) {
    if preset.kind == PresetKind::Archive {
        if info.is_vfr {
            warnings.push(
                "La fuente tiene frame rate variable; se convertirá a 30 fps constante."
                    .to_string(),
            );
            return (30.0, "30".to_string());
        }
        let arg = if info.video.fps_rational.is_empty() || info.video.fps_rational == "0/0" {
            format!("{:.3}", info.video.fps)
        } else {
            info.video.fps_rational.clone()
        };
        return (info.video.fps, arg);
    }

    let source_fps = info.video.fps;
    let mut max_fps = preset.video.fps_max;
    // Interpolación pedida por encima del máximo de la plataforma: se respeta
    // y se avisa (la plataforma lo reducirá al publicar).
    if let Some(target) = fps_target
        && target as f64 > max_fps + 0.01
        && source_fps > max_fps + 0.01
    {
        warnings.push(format!(
            "{} admite hasta {max_fps:.0} fps; el video de {source_fps:.0} fps se exportará así, pero la plataforma lo reducirá al publicarlo.",
            preset.label
        ));
        max_fps = source_fps;
    }

    if info.is_vfr {
        warnings.push(
            "La fuente tiene frame rate variable; se convertirá a 30 fps constante.".to_string(),
        );
        return (30.0, "30".to_string());
    }

    if source_fps > max_fps + 0.01 {
        let arg = if (max_fps - 30.0).abs() < 0.1 {
            "30".to_string()
        } else if (max_fps - 60.0).abs() < 0.1 {
            "60".to_string()
        } else {
            format!("{max_fps:.3}")
        };
        let fps = arg.parse::<f64>().unwrap_or(max_fps);
        warnings.push(format!(
            "La fuente es de {source_fps:.2} fps; se limitará a {fps:.2} fps."
        ));
        return (fps, arg);
    }

    if source_fps < 24.0 {
        warnings.push(format!(
            "La fuente es de {source_fps:.2} fps; las plataformas recomiendan 24–30 fps como mínimo."
        ));
    }

    let arg = if info.video.fps_rational.is_empty() || info.video.fps_rational == "0/0" {
        format!("{source_fps:.3}")
    } else {
        info.video.fps_rational.clone()
    };
    (source_fps, arg)
}

fn apply_quality_to_bitrate(
    maxrate: Option<u32>,
    bufsize: Option<u32>,
    quality: QualityMode,
    kind: PresetKind,
) -> (Option<u32>, Option<u32>) {
    if kind != PresetKind::Social || quality == QualityMode::Max {
        return (maxrate, bufsize);
    }

    let factor = match quality {
        QualityMode::Ultra => 1.5,
        QualityMode::Balanced => 0.78,
        QualityMode::Max => 1.0,
    };

    match maxrate {
        Some(value) => {
            let scaled = ((value as f64 * factor).round() as u32).max(2500);
            (Some(scaled), Some(scaled * 2))
        }
        None => (maxrate, bufsize),
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_bitrate(
    info: &MediaInfo,
    preset: &Preset,
    duration_sec: f64,
    width: u32,
    height: u32,
    maxrate_mbps: Option<f64>,
    bufsize_mbps: Option<f64>,
    warnings: &mut Vec<String>,
) -> (Option<u32>, Option<u32>) {
    let mut maxrate = maxrate_mbps.map(|mbps| (mbps * 1000.0).round() as u32);
    let mut bufsize = bufsize_mbps.map(|mbps| (mbps * 1000.0).round() as u32);

    if preset.kind == PresetKind::Social
        && let (Some(target_width), Some(target_height)) = (preset.video.width, preset.video.height)
    {
        let target_pixels = target_width as f64 * target_height as f64;
        let output_pixels = width as f64 * height as f64;
        if target_pixels > 0.0
            && output_pixels < target_pixels
            && let Some(current) = maxrate
        {
            let scaled =
                ((current as f64 * output_pixels / target_pixels).round() as u32).max(3000);
            if scaled < current {
                maxrate = Some(scaled);
                bufsize = Some(scaled * 2);
                warnings.push(format!(
                    "El bitrate se ajustó a {scaled} kbps por la resolución de salida."
                ));
            }
        }
    }

    if let Some(limit_mb) = preset.limits.max_file_size_mb
        && duration_sec > 0.0
    {
        let total_kbps = (limit_mb as f64 * 1024.0 * 1024.0 * 8.0) / duration_sec / 1000.0;
        let audio_kbps = if info.audio.is_some() {
            preset.audio.bitrate_kbps as f64
        } else {
            0.0
        };
        let budget = total_kbps * 0.95 - audio_kbps;

        if budget <= 0.0 {
            warnings.push(
                    "El límite de tamaño de la plataforma es demasiado pequeño para este video; reduce la duración o la resolución."
                        .to_string(),
                );
        } else if let Some(current) = maxrate
            && (budget as u32) < current
        {
            maxrate = Some(budget.floor() as u32);
            bufsize = Some((budget * 2.0).floor() as u32);
            warnings.push(format!(
                "El bitrate se ajustó a {} kbps para no superar {} MB.",
                maxrate.unwrap_or(0),
                limit_mb
            ));
        }
    }

    if let Some(max_duration) = preset.limits.max_duration_sec
        && duration_sec > max_duration as f64
    {
        warnings.push(format!(
            "La plataforma recomienda hasta {} para este formato; el video dura {}.",
            format_duration(max_duration as f64),
            format_duration(duration_sec)
        ));
    }

    (maxrate, bufsize)
}

fn choose_encoder(
    codec: &str,
    kind: PresetKind,
    options: &PlanOptions,
    catalog: &EncoderCatalog,
    warnings: &mut Vec<String>,
) -> Result<(String, EncoderKind)> {
    if let Some(name) = &options.encoder_override {
        let Some(encoder) = catalog
            .encoders
            .iter()
            .find(|encoder| encoder.name == *name && encoder.available)
        else {
            return Err(Error::EncoderUnavailable(name.clone()));
        };
        if encoder.codec != codec {
            return Err(Error::EncoderUnavailable(format!(
                "{name} no codifica {codec}"
            )));
        }
        return Ok((encoder.name.clone(), encoder.kind));
    }

    // En automático manda el software salvo en modo rápido: x264/x265/SVT-AV1
    // dan la misma calidad con mucho menos bitrate que VA-API/AMF/QSV.
    // Archivo promete tamaño, no velocidad: siempre software en automático.
    if (kind == PresetKind::Archive || options.speed.prefers_software())
        && options.encoder_preference == EncoderPreference::Auto
        && let Some(encoder) = catalog.software_for(codec)
    {
        return Ok((encoder.name.clone(), encoder.kind));
    }

    if let Some(encoder) = catalog.choose(codec, options.encoder_preference) {
        if options.encoder_preference == EncoderPreference::Hardware
            && encoder.kind == EncoderKind::Software
        {
            warnings.push(
                "No hay encoder por hardware disponible; se usará software (más lento)."
                    .to_string(),
            );
        }
        return Ok((encoder.name.clone(), encoder.kind));
    }

    if options.encoder_preference == EncoderPreference::Hardware
        && let Some(encoder) = catalog.choose(codec, EncoderPreference::Software)
    {
        warnings.push(
            "No hay encoder por hardware disponible; se usará software (más lento).".to_string(),
        );
        return Ok((encoder.name.clone(), encoder.kind));
    }

    Err(Error::NoEncoder(codec.to_string()))
}

fn choose_hdr_encoder(
    codec: &str,
    options: &PlanOptions,
    catalog: &EncoderCatalog,
    prefer_software: bool,
    hdr: &HdrInfo,
    warnings: &mut Vec<String>,
) -> Result<(String, EncoderKind)> {
    if let Some(name) = &options.encoder_override {
        let Some(encoder) = catalog
            .encoders
            .iter()
            .find(|encoder| encoder.name == *name && encoder.available)
        else {
            return Err(Error::EncoderUnavailable(name.clone()));
        };
        if encoder.codec != codec {
            return Err(Error::EncoderUnavailable(format!(
                "{name} no codifica {codec}"
            )));
        }
        if encoder.kind != EncoderKind::Software
            && encoder.kind != EncoderKind::Vaapi
            && hdr.format == "hdr10"
        {
            warnings.push(
                "El encoder HDR por hardware puede no incluir la metadata de mastering display."
                    .to_string(),
            );
        }
        return Ok((encoder.name.clone(), encoder.kind));
    }

    if prefer_software && let Some(encoder) = catalog.software_for(codec) {
        return Ok((encoder.name.clone(), encoder.kind));
    }

    if let Some(encoder) = catalog.choose(codec, options.encoder_preference) {
        if encoder.kind != EncoderKind::Software
            && encoder.kind != EncoderKind::Vaapi
            && hdr.format == "hdr10"
        {
            warnings.push(
                "El encoder HDR por hardware puede no incluir la metadata de mastering display."
                    .to_string(),
            );
        }
        return Ok((encoder.name.clone(), encoder.kind));
    }

    if options.encoder_preference == EncoderPreference::Hardware
        && let Some(encoder) = catalog.choose(codec, EncoderPreference::Software)
    {
        warnings.push(
            "No hay encoder HDR por hardware disponible; se usará software (más lento)."
                .to_string(),
        );
        return Ok((encoder.name.clone(), encoder.kind));
    }

    Err(Error::NoEncoder(codec.to_string()))
}

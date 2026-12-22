use anyhow::{Context, Result, anyhow, bail};
use clap::{Parser, Subcommand, ValueEnum};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;
use vc_core::tracking::{TrackMode, TrackRequest, track_video};
use vc_core::util::{format_bytes, format_duration};
use vc_core::{
    StabilizationPreset, StabilizationSettings, build_vidstab_detect_args,
    build_vidstab_transform_filter, plan_stabilization_geometry, scale_trf,
    EncodePlan, EncoderCatalog, EncoderKind, EncoderPreference, FillMode, MediaInfo, Orientation,
    PlanOptions, Preset, PresetKind, QualityMode, SpeedMode, TrimRange, VoiceLevelPreset, analyze_voice_level,
    build_ffmpeg_args, build_level_audio_args, build_mastering_filter, detect_encoders,
    final_gain_db, level_audio_temp_path, leveling_filter, load_builtin_presets,
    measure_loudness_range, plan_encode, probe_media, resolve_preset,
};

#[derive(Parser)]
#[command(
    name = "vc",
    version,
    about = "Prepara videos para que se vean bien en redes sociales"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Analiza un video con ffprobe.
    Probe {
        input: PathBuf,
        #[arg(long)]
        json: bool,
    },
    /// Sigue una zona rectangular y muestra su recorrido.
    Track {
        input: PathBuf,
        /// Zona inicial en fracciones del cuadro: x,y,ancho,alto.
        #[arg(long, value_delimiter = ',', required = true)]
        zone: Vec<f64>,
        #[arg(long, default_value_t = 0.0)]
        from: f64,
        /// Si es menor que --from, sigue hacia atrás.
        #[arg(long)]
        to: f64,
        /// Sigue un plano con perspectiva en vez de un objeto.
        #[arg(long)]
        surface: bool,
        #[arg(long)]
        json: bool,
    },
    /// Detecta encoders por hardware y software.
    Encoders {
        #[arg(long)]
        json: bool,
    },
    /// Herramientas de IA local (Real-ESRGAN, RIFE).
    Ai {
        #[command(subcommand)]
        action: AiAction,
    },
    /// Lista los presets incluidos.
    Presets {
        #[arg(long)]
        json: bool,
    },
    /// Muestra el plan de codificación sin ejecutarlo.
    Plan {
        input: PathBuf,
        #[arg(long)]
        preset: String,
        #[arg(long, value_enum, default_value = "max")]
        quality: QualityArg,
        #[arg(long, value_enum, default_value = "auto")]
        fill: FillArg,
        #[arg(long, value_enum, default_value = "auto")]
        orientation: OrientationArg,
        #[arg(long)]
        trim_start: Option<f64>,
        #[arg(long)]
        trim_end: Option<f64>,
        #[arg(long)]
        encoder: Option<String>,
        #[arg(long)]
        out: Option<PathBuf>,
        #[arg(long)]
        json: bool,
        #[command(flatten)]
        engine: EngineArgs,
    },
    /// Codifica un video con el preset indicado.
    Encode {
        input: PathBuf,
        #[arg(long)]
        preset: String,
        #[arg(long)]
        out: PathBuf,
        #[arg(long, value_enum, default_value = "max")]
        quality: QualityArg,
        #[arg(long, value_enum, default_value = "auto")]
        fill: FillArg,
        #[arg(long, value_enum, default_value = "auto")]
        orientation: OrientationArg,
        #[arg(long)]
        trim_start: Option<f64>,
        #[arg(long)]
        trim_end: Option<f64>,
        #[arg(long)]
        encoder: Option<String>,
        #[arg(long, value_enum, default_value = "off")]
        voice_level: VoiceLevelArg,
        /// Estabiliza la imagen antes de codificar.
        #[arg(long, value_enum)]
        stabilize: Option<StabilizeArg>,
        #[command(flatten)]
        engine: EngineArgs,
    },
    /// Analiza la variación de voz de un archivo.
    VoiceAnalyze {
        input: PathBuf,
        #[arg(long)]
        trim_start: Option<f64>,
        #[arg(long)]
        trim_end: Option<f64>,
        #[arg(long)]
        json: bool,
    },
}

#[derive(Clone, Copy, Debug, ValueEnum)]
enum StabilizeArg {
    Soft,
    Balanced,
    Strong,
    Action,
    Tripod,
}

impl From<StabilizeArg> for StabilizationPreset {
    fn from(value: StabilizeArg) -> Self {
        match value {
            StabilizeArg::Soft => Self::Soft,
            StabilizeArg::Balanced => Self::Balanced,
            StabilizeArg::Strong => Self::Strong,
            StabilizeArg::Action => Self::Action,
            StabilizeArg::Tripod => Self::Tripod,
        }
    }
}

/// Opciones del motor de calidad.
#[derive(clap::Args, Clone, Copy, Debug)]
struct EngineArgs {
    /// Velocidad frente a calidad por bit.
    #[arg(long, value_enum, default_value = "quality")]
    speed: SpeedArg,
    /// Desactiva la búsqueda de calidad por VMAF.
    #[arg(long)]
    no_vmaf_search: bool,
    /// Desactiva las mejoras de imagen (limpieza, nitidez, deband).
    #[arg(long)]
    no_enhance: bool,
    /// Corrección suave de exposición, contraste y saturación.
    #[arg(long)]
    auto_color: bool,
    /// Superresolución con IA (Real-ESRGAN) si la fuente es menor que el destino.
    #[arg(long)]
    ai_upscale: bool,
    /// Interpola con IA (RIFE) hasta estos fps (60 o 120).
    #[arg(long)]
    fps: Option<u32>,
}

#[derive(Subcommand, Clone, Copy, Debug)]
enum AiAction {
    /// Muestra qué herramientas están instaladas.
    Status,
    /// Descarga e instala una herramienta (verificada con SHA-256).
    Install {
        #[arg(value_enum)]
        tool: AiToolArg,
    },
}

#[derive(Clone, Copy, Debug, ValueEnum)]
enum AiToolArg {
    /// Real-ESRGAN.
    Upscale,
    /// RIFE.
    Interpolate,
    /// Aceleración NVIDIA (TensorRT/CUDA, ~3 GB).
    Nvidia,
}

fn cmd_ai(action: AiAction) -> Result<()> {
    use vc_core::quality::ai;
    match action {
        AiAction::Status => {
            for status in ai::ai_status() {
                println!(
                    "{}: {}",
                    status.label,
                    match &status.path {
                        Some(path) => format!("instalado ({path})"),
                        None => format!("no instalado ({:.0} MB de descarga)", status.download_mb),
                    }
                );
            }
            println!("GPU: {:?}", ai::detect_gpu_vendor());
            Ok(())
        }
        AiAction::Install { tool } => {
            let tool = match tool {
                AiToolArg::Upscale => ai::AiTool::Upscale,
                AiToolArg::Interpolate => ai::AiTool::Interpolate,
                AiToolArg::Nvidia => ai::AiTool::Nvidia,
            };
            let mut run = |step: &ai::InstallStep| -> vc_core::Result<()> {
                println!("{}", step.message);
                let status = std::process::Command::new(step.program)
                    .args(&step.args)
                    .status()
                    .map_err(|error| vc_core::Error::Other(error.to_string()))?;
                if status.success() {
                    Ok(())
                } else {
                    Err(vc_core::Error::Other(format!("{} falló", step.program)))
                }
            };
            let path = ai::install_package(tool, &mut run)?;
            println!("Instalado: {}", path.display());
            Ok(())
        }
    }
}

/// Pasada de IA: si hace falta, crea el video intermedio y devuelve el plan
/// rehecho sobre él (con su `MediaInfo`).
fn ai_prepass_cli(
    plan: EncodePlan,
    info: MediaInfo,
    preset: &Preset,
    options: &PlanOptions,
    catalog: &EncoderCatalog,
) -> Result<(EncodePlan, MediaInfo, PlanOptions, Option<PathBuf>)> {
    use vc_core::quality::ai;
    let Some(prepass) = ai::plan_prepass(
        &info,
        Some(plan.width.min(plan.height)),
        options.enhance.upscale_ai,
        options.enhance.fps_target,
    ) else {
        return Ok((plan, info, options.clone(), None));
    };
    let work_dir = std::env::temp_dir().join(format!("vc-ia-{}", std::process::id()));
    eprintln!("{}", prepass.describe());
    let mut run = |tool: ai::PrepassTool, args: &[String]| -> vc_core::Result<()> {
        let program = match tool {
            ai::PrepassTool::Ffmpeg => PathBuf::from(&catalog.ffmpeg_path),
            ai::PrepassTool::Upscale => ai::binary_path(ai::AiTool::Upscale)
                .ok_or_else(|| vc_core::Error::Other("Real-ESRGAN no está instalado".into()))?,
            ai::PrepassTool::Interpolate => ai::binary_path(ai::AiTool::Interpolate)
                .ok_or_else(|| vc_core::Error::Other("RIFE no está instalado".into()))?,
        };
        let output = std::process::Command::new(&program)
            .args(args)
            .output()
            .map_err(|error| vc_core::Error::Other(error.to_string()))?;
        if output.status.success() {
            Ok(())
        } else {
            Err(vc_core::Error::Other(
                String::from_utf8_lossy(&output.stderr).trim().to_string(),
            ))
        }
    };
    let mut progress = |fraction: f64, message: String| {
        eprintln!("{:>5.1}% {message}", fraction * 100.0);
    };
    let start = plan.trim_start_sec.unwrap_or(0.0);
    // NVIDIA con el backend TensorRT/CUDA instalado: en memoria, sin PNG.
    let nvidia = if ai::nvidia::ready() {
        let cancelled = std::sync::atomic::AtomicBool::new(false);
        match ai::nvidia::run_prepass(
            &prepass,
            &info,
            start,
            plan.duration_sec,
            &work_dir,
            Path::new(&catalog.ffmpeg_path),
            &cancelled,
            &mut |_| {},
            &mut progress,
        ) {
            Ok(path) => Some(path),
            Err(error) => {
                eprintln!("IA NVIDIA falló ({error}); se intenta con Vulkan.");
                None
            }
        }
    } else {
        None
    };
    let result = match nvidia {
        Some(path) => Ok(path),
        None => ai::run_prepass(
            &prepass,
            &info,
            start,
            plan.duration_sec,
            &work_dir,
            ai::detect_gpu_vendor(),
            &mut run,
            &mut progress,
        ),
    };
    let intermediate = match result {
        Ok(path) => path,
        Err(error) => {
            let _ = std::fs::remove_dir_all(&work_dir);
            eprintln!("IA omitida: {error}");
            return Ok((plan, info, options.clone(), None));
        }
    };
    let new_info = probe_media(&intermediate)?;
    let mut new_options = options.clone();
    new_options.trim = None;
    let mut new_plan = plan_encode(&new_info, preset, &new_options, catalog)?;
    new_plan.warnings.insert(0, prepass.describe());
    Ok((new_plan, new_info, new_options, Some(work_dir)))
}

impl EngineArgs {
    fn enhance(&self) -> vc_core::quality::EnhanceOptions {
        let mut options = if self.no_enhance {
            vc_core::quality::EnhanceOptions::off()
        } else {
            vc_core::quality::EnhanceOptions {
                auto_color: self.auto_color,
                ..Default::default()
            }
        };
        // La IA se pide aparte: `--no-enhance` solo apaga limpieza/nitidez/color.
        options.upscale_ai = self.ai_upscale;
        options.fps_target = self.fps;
        options
    }
}

fn cli_source_profile(
    info: &MediaInfo,
    catalog: &EncoderCatalog,
    enhance: &vc_core::quality::EnhanceOptions,
) -> vc_core::quality::SourceProfile {
    let profile = vc_core::quality::analyze_source(
        Path::new(&catalog.ffmpeg_path),
        &info.path,
        info.display_width,
        info.display_height,
        0.0,
        info.duration_sec,
        enhance,
    );
    if let Some(sigma) = profile.noise_sigma {
        eprintln!("Ruido de la fuente: σ {sigma:.2}");
    }
    profile
}

#[derive(Clone, Copy, Debug, ValueEnum)]
enum SpeedArg {
    /// Encoder por GPU si existe.
    Fast,
    /// Encoder por CPU con presets lentos.
    Quality,
    /// Presets más lentos y objetivo de calidad más alto.
    Monster,
}

impl From<SpeedArg> for SpeedMode {
    fn from(value: SpeedArg) -> Self {
        match value {
            SpeedArg::Fast => Self::Fast,
            SpeedArg::Quality => Self::Quality,
            SpeedArg::Monster => Self::Monster,
        }
    }
}

/// Cambia un proxy de cámara (LRV/LRF) por su original y lo avisa.
fn resolve_input(input: &std::path::Path) -> PathBuf {
    let resolution = vc_core::resolve_master(input);
    if let Some(note) = vc_core::quality::resolution_note(&resolution, None) {
        eprintln!("Aviso: {note}");
    }
    resolution.master
}

#[derive(Clone, Copy, Debug, ValueEnum)]
enum QualityArg {
    Ultra,
    Max,
    Balanced,
}

impl From<QualityArg> for QualityMode {
    fn from(value: QualityArg) -> Self {
        match value {
            QualityArg::Ultra => Self::Ultra,
            QualityArg::Max => Self::Max,
            QualityArg::Balanced => Self::Balanced,
        }
    }
}

#[derive(Clone, Copy, Debug, ValueEnum)]
enum FillArg {
    Auto,
    Fit,
    Fill,
    Blur,
}

impl From<FillArg> for FillMode {
    fn from(value: FillArg) -> Self {
        match value {
            FillArg::Auto => Self::Auto,
            FillArg::Fit => Self::Fit,
            FillArg::Fill => Self::Fill,
            FillArg::Blur => Self::Blur,
        }
    }
}

#[derive(Clone, Copy, Debug, ValueEnum)]
enum OrientationArg {
    Auto,
    Horizontal,
    Vertical,
}

#[derive(Clone, Copy, Debug, ValueEnum)]
enum VoiceLevelArg {
    Off,
    Normalize,
    Soft,
    Balanced,
    Strong,
    Music,
    Auto,
}

impl From<VoiceLevelArg> for VoiceLevelPreset {
    fn from(value: VoiceLevelArg) -> Self {
        match value {
            VoiceLevelArg::Off => Self::Off,
            VoiceLevelArg::Normalize => Self::Normalize,
            VoiceLevelArg::Soft => Self::Soft,
            VoiceLevelArg::Balanced => Self::Balanced,
            VoiceLevelArg::Strong => Self::Strong,
            VoiceLevelArg::Music => Self::Music,
            VoiceLevelArg::Auto => Self::Auto,
        }
    }
}

fn cli_orientation(
    info: &MediaInfo,
    _preset: &Preset,
    requested: OrientationArg,
) -> Option<Orientation> {
    Some(match requested {
        OrientationArg::Auto => {
            Orientation::from_dimensions(info.display_width, info.display_height)
        }
        OrientationArg::Horizontal => Orientation::Horizontal,
        OrientationArg::Vertical => Orientation::Vertical,
    })
}

fn cli_trim(start: Option<f64>, end: Option<f64>) -> Result<Option<TrimRange>> {
    match (start, end) {
        (None, None) => Ok(None),
        (Some(start), Some(end)) if end > start => Ok(Some(TrimRange {
            start_sec: start,
            end_sec: end,
        })),
        _ => bail!("--trim-start y --trim-end deben indicarse juntos y end > start"),
    }
}

fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.command {
        Commands::Probe { input, json } => cmd_probe(input, json),
        Commands::Track {
            input,
            zone,
            from,
            to,
            surface,
            json,
        } => cmd_track(input, &zone, from, to, surface, json),
        Commands::Encoders { json } => cmd_encoders(json),
        Commands::Presets { json } => cmd_presets(json),
        Commands::Ai { action } => cmd_ai(action),
        Commands::Plan {
            input,
            preset,
            quality,
            fill,
            orientation,
            trim_start,
            trim_end,
            encoder,
            out,
            json,
            engine,
        } => cmd_plan(
            input,
            preset,
            quality,
            fill,
            orientation,
            trim_start,
            trim_end,
            encoder,
            out,
            json,
            engine,
        ),
        Commands::Encode {
            input,
            preset,
            out,
            quality,
            fill,
            orientation,
            trim_start,
            trim_end,
            encoder,
            voice_level,
            stabilize,
            engine,
        } => cmd_encode(
            input,
            preset,
            out,
            quality,
            fill,
            orientation,
            trim_start,
            trim_end,
            encoder,
            voice_level,
            stabilize,
            engine,
        ),
        Commands::VoiceAnalyze {
            input,
            trim_start,
            trim_end,
            json,
        } => cmd_voice_analyze(input, trim_start, trim_end, json),
    }
}

fn cmd_probe(input: PathBuf, json: bool) -> Result<()> {
    let info = probe_media(&input)?;
    if json {
        println!("{}", serde_json::to_string_pretty(&info)?);
    } else {
        print_media(&info);
    }
    Ok(())
}

fn print_media(info: &MediaInfo) {
    println!("Archivo:     {}", info.path);
    println!("Formato:     {}", info.format_name);
    println!("Duración:    {}", format_duration(info.duration_sec));
    println!("Tamaño:      {}", format_bytes(info.size_bytes));
    println!(
        "Resolución:  {}×{} (mostrada {}×{})",
        info.video.width, info.video.height, info.display_width, info.display_height
    );
    println!(
        "FPS:         {:.3} ({}) {}",
        info.video.fps,
        info.video.fps_rational,
        if info.is_vfr { "VFR" } else { "CFR" }
    );
    println!(
        "Video:       {} / {} / perfil {:?}",
        info.video.codec, info.video.pix_fmt, info.video.profile
    );
    println!(
        "Color:       {:?} / {:?} / {:?}",
        info.video.color_space, info.video.color_transfer, info.video.color_primaries
    );
    println!(
        "HDR:         {}",
        match &info.hdr {
            Some(hdr) => format!("sí ({})", hdr.format),
            None => "no".to_string(),
        }
    );
    println!("Rotación:    {}", info.rotation);
    match &info.audio {
        Some(audio) => println!(
            "Audio:       {} / {} Hz / {} canales",
            audio.codec, audio.sample_rate, audio.channels
        ),
        None => println!("Audio:       sin audio"),
    }
}

fn cmd_track(
    input: PathBuf,
    zone: &[f64],
    from_sec: f64,
    to_sec: f64,
    surface: bool,
    json: bool,
) -> Result<()> {
    let &[x, y, w, h] = zone else {
        bail!("--zone necesita cuatro valores: x,y,ancho,alto");
    };
    let request = TrackRequest {
        path: input.to_string_lossy().to_string(),
        outline: vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
        quad: [x, y, x + w, y, x + w, y + h, x, y + h],
        mode: if surface {
            TrackMode::Surface
        } else {
            TrackMode::Object
        },
        from_sec,
        to_sec,
    };
    let started = Instant::now();
    let outcome = track_video(&request, &|| false, &mut |_, _| {})?;
    if json {
        println!("{}", serde_json::to_string(&outcome)?);
        return Ok(());
    }
    for sample in &outcome.samples {
        let quad = sample.quad.map(|value| format!("{value:.4}")).join(" ");
        println!("{:8.3}s  {:.2}  {quad}", sample.time_sec, sample.confidence);
    }
    let elapsed = started.elapsed().as_secs_f64();
    println!(
        "{:?} en {:.3}s · {} fotogramas en {elapsed:.1}s ({:.0} fps)",
        outcome.stop,
        outcome.stop_sec,
        outcome.samples.len(),
        outcome.samples.len() as f64 / elapsed.max(0.001)
    );
    Ok(())
}

fn cmd_encoders(json: bool) -> Result<()> {
    let catalog = detect_encoders()?;
    if json {
        println!("{}", serde_json::to_string_pretty(&catalog)?);
        return Ok(());
    }

    println!("FFmpeg:  {}", catalog.ffmpeg_version);
    println!("Tonemap: {}", if catalog.has_tonemap { "sí" } else { "no" });
    println!();
    println!(
        "{:<14} {:<8} {:<7} {:<10} NOTA",
        "ENCODER", "TIPO", "CÓDEC", "ESTADO"
    );
    for encoder in &catalog.encoders {
        println!(
            "{:<14} {:<8} {:<7} {:<10} {}",
            encoder.name,
            kind_label(encoder.kind),
            encoder.codec,
            if encoder.available {
                "disponible"
            } else {
                "no"
            },
            encoder.note
        );
    }
    Ok(())
}

fn cmd_presets(json: bool) -> Result<()> {
    let presets = load_builtin_presets()?;
    if json {
        println!("{}", serde_json::to_string_pretty(&presets)?);
        return Ok(());
    }

    for preset in presets {
        println!(
            "{:<18} {:<18} {:<8} {}",
            preset.id,
            preset.label,
            match preset.kind {
                PresetKind::Social => "social",
                PresetKind::Archive => "archivo",
            },
            preset.description
        );
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn cmd_plan(
    input: PathBuf,
    preset_id: String,
    quality: QualityArg,
    fill: FillArg,
    orientation: OrientationArg,
    trim_start: Option<f64>,
    trim_end: Option<f64>,
    encoder: Option<String>,
    out: Option<PathBuf>,
    json: bool,
    engine: EngineArgs,
) -> Result<()> {
    let input = resolve_input(&input);
    let output = out.unwrap_or_else(|| default_output(&input, &preset_id));
    let plan = build_plan(
        &input,
        &preset_id,
        quality,
        fill,
        orientation,
        trim_start,
        trim_end,
        encoder,
        output,
        engine,
    )?;
    if json {
        println!("{}", serde_json::to_string_pretty(&plan)?);
    } else {
        print_plan(&plan);
    }
    Ok(())
}

fn prepare_voice_cli(
    plan: &mut EncodePlan,
    preset: &Preset,
    requested: VoiceLevelPreset,
    catalog: &EncoderCatalog,
) -> Result<Option<PathBuf>> {
    if !requested.is_active() || plan.audio.is_none() {
        return Ok(None);
    }

    let start = plan.trim_start_sec.unwrap_or(0.0);
    let duration = plan.duration_sec;
    let analysis = if requested.is_leveling() {
        Some(analyze_voice_level(&plan.input, start, duration)?)
    } else {
        None
    };
    let resolved = resolve_preset(requested, analysis.as_ref());
    if resolved == VoiceLevelPreset::Off {
        return Ok(None);
    }

    if resolved == VoiceLevelPreset::Normalize {
        let Some(target) = preset.audio.target_lufs else {
            return Ok(None);
        };
        let loudness = measure_loudness_range(&plan.input, start, duration)?;
        if loudness.integrated_lufs <= -69.0 {
            return Ok(None);
        }
        let gain = final_gain_db(&loudness, target, -1.0);
        plan.audio_filter = Some(build_mastering_filter(gain, -1.0));
        println!(
            "Voz: solo normalización · {:.1} LUFS · objetivo {:.1} LUFS",
            loudness.integrated_lufs, target
        );
        return Ok(None);
    }

    let level_filter = leveling_filter(analysis.as_ref(), resolved)
        .context("el preset de nivelación no generó filtros")?;
    let temp = level_audio_temp_path(&format!("cli-{}", std::process::id()));
    let _ = std::fs::remove_file(&temp);
    let args = build_level_audio_args(&plan.input, start, duration, &level_filter, &temp);
    let output = Command::new(&catalog.ffmpeg_path)
        .args(&args)
        .output()
        .context("no se pudo ejecutar FFmpeg para nivelar el audio")?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        bail!(
            "{}",
            if message.is_empty() {
                "FFmpeg no pudo nivelar el audio".to_string()
            } else {
                message
            }
        );
    }

    let loudness = measure_loudness_range(temp.to_string_lossy().as_ref(), 0.0, 0.0)?;
    let gain = preset
        .audio
        .target_lufs
        .map(|target| final_gain_db(&loudness, target, -1.0))
        .unwrap_or(0.0);
    plan.audio_input = Some(temp.to_string_lossy().to_string());
    plan.audio_filter = Some(build_mastering_filter(gain, -1.0));

    if let Some(analysis) = analysis {
        println!(
            "Voz: {:.1} LU → {} · objetivo {}",
            analysis.variation_lu,
            resolved.label(),
            preset
                .audio
                .target_lufs
                .map(|target| format!("{target:.1} LUFS"))
                .unwrap_or_else(|| "sin normalización".to_string())
        );
    }
    Ok(Some(temp))
}

fn cleanup_prepared(path: Option<&Path>) {
    if let Some(path) = path {
        let _ = std::fs::remove_file(path);
    }
}

#[allow(clippy::too_many_arguments)]
fn cmd_encode(
    input: PathBuf,
    preset_id: String,
    out: PathBuf,
    quality: QualityArg,
    fill: FillArg,
    orientation: OrientationArg,
    trim_start: Option<f64>,
    trim_end: Option<f64>,
    encoder: Option<String>,
    voice_level: VoiceLevelArg,
    stabilize: Option<StabilizeArg>,
    engine: EngineArgs,
) -> Result<()> {
    let input = resolve_input(&input);
    let info = probe_media(&input)?;
    let preset = vc_core::preset_by_id(&preset_id)?;
    let catalog = detect_encoders()?;
    let options = PlanOptions {
        quality: quality.into(),
        fill: fill.into(),
        orientation: cli_orientation(&info, &preset, orientation),
        trim: cli_trim(trim_start, trim_end)?,
        crop_focus: vc_core::CropFocus::default(),
        encoder_preference: EncoderPreference::Auto,
        encoder_override: encoder,
        output: out.clone(),
        speed: engine.speed.into(),
        enhance: engine.enhance(),
        source_profile: Some(cli_source_profile(&info, &catalog, &engine.enhance())),
        gpu_omit_cpu_filters: false,
    };
    let plan = plan_encode(&info, &preset, &options, &catalog)?;
    let (mut plan, info, options, ai_dir) = ai_prepass_cli(plan, info, &preset, &options, &catalog)?;
    let prepared = prepare_voice_cli(&mut plan, &preset, voice_level.into(), &catalog)?;

    let trf = match stabilize {
        Some(preset) => prepare_stabilization_cli(&mut plan, &info, &options, preset, &catalog)?,
        None => None,
    };

    if !engine.no_vmaf_search {
        quality_search_cli(&mut plan, &preset, options.quality, &catalog);
    }

    println!(
        "{}: {}×{} @ {:.2} fps, {}, CRF {}, maxrate {} kbps",
        plan.preset_label,
        plan.width,
        plan.height,
        plan.fps,
        plan.encoder,
        plan.crf,
        plan.maxrate_kbps
            .map(|value| value.to_string())
            .unwrap_or_else(|| "sin techo".to_string())
    );
    if let Some(warning) = &plan.trim_warning {
        eprintln!("aviso: {warning}");
    }
    for warning in &plan.warnings {
        eprintln!("aviso: {warning}");
    }

    let started = Instant::now();
    let result = encode_with_fallback(&plan, &info, &preset, &options, &catalog);
    cleanup_prepared(prepared.as_deref());
    cleanup_prepared(trf.as_deref());
    if let Some(dir) = ai_dir {
        let _ = std::fs::remove_dir_all(dir);
    }
    result?;
    println!(
        "Listo: {} (codificación {:.1} s)",
        out.display(),
        started.elapsed().as_secs_f64()
    );
    Ok(())
}

/// Carpeta de caché de resultados de la búsqueda de calidad.
fn search_cache_dir() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache")))?;
    Some(base.join("vc").join("calidad"))
}

/// Busca el CRF por VMAF. Si no se puede, sigue con el CRF del preset.
/// Devuelve si el CRF elegido cumple el objetivo (`None` si no se buscó).
fn quality_search_cli(
    plan: &mut EncodePlan,
    preset: &Preset,
    quality: QualityMode,
    catalog: &EncoderCatalog,
) -> Option<bool> {
    if let Err(reason) = vc_core::search_supported(plan) {
        eprintln!("Búsqueda de calidad omitida: {reason}.");
        return None;
    }
    let Some(vmaf_ffmpeg) = vc_core::util::ffmpeg_with_filter("libvmaf") else {
        eprintln!("Búsqueda de calidad omitida: ningún FFmpeg incluye libvmaf.");
        return None;
    };
    let work_dir = std::env::temp_dir().join(format!("vc-calidad-{}", std::process::id()));
    let started = Instant::now();
    let encode_ffmpeg = vc_core::util::software_ffmpeg(&plan.encoder)
        .unwrap_or_else(|| PathBuf::from(&catalog.ffmpeg_path));
    let mut run = |tool: vc_core::SearchTool, args: &[String]| -> vc_core::Result<()> {
        let binary = match tool {
            vc_core::SearchTool::Encode => encode_ffmpeg.as_path(),
            vc_core::SearchTool::Vmaf => vmaf_ffmpeg.as_path(),
        };
        let step = Instant::now();
        let output = std::process::Command::new(binary)
            .args(args)
            .output()
            .map_err(|error| vc_core::Error::Other(error.to_string()))?;
        if std::env::var_os("VC_TRACE").is_some() {
            eprintln!("  [{:?} {:.1} s] {}", tool, step.elapsed().as_secs_f64(), args.join(" "));
        }
        if output.status.success() {
            Ok(())
        } else {
            Err(vc_core::Error::Other(
                String::from_utf8_lossy(&output.stderr).trim().to_string(),
            ))
        }
    };
    let mut note = |message: String| eprintln!("{message}");
    let cache = if std::env::var_os("VC_NO_SEARCH_CACHE").is_some() {
        None
    } else {
        search_cache_dir()
    };
    let result = vc_core::run_quality_search_cached(
        plan,
        preset.kind,
        quality,
        &work_dir,
        cache.as_deref(),
        &mut run,
        &mut note,
    );
    let _ = std::fs::remove_dir_all(&work_dir);
    match result {
        Ok(result) => {
            for trial in &result.trials {
                eprintln!(
                    "  CRF {:>2}: VMAF {:.2} (p5 {:.2}) {:.1} Mbps",
                    trial.crf,
                    trial.score.mean,
                    trial.score.p5,
                    trial.score.kbps / 1000.0
                );
            }
            eprintln!("({:.1} s)", started.elapsed().as_secs_f64());
            let meets = result.meets_target();
            vc_core::apply_quality_search(plan, result);
            Some(meets)
        }
        Err(error) => {
            eprintln!("Búsqueda de calidad omitida: {error}");
            None
        }
    }
}

fn encode_with_fallback(
    plan: &EncodePlan,
    info: &MediaInfo,
    preset: &Preset,
    options: &PlanOptions,
    catalog: &EncoderCatalog,
) -> Result<()> {
    if run_plan(plan, catalog)? {
        return Ok(());
    }
    if plan.encoder_kind == EncoderKind::Software {
        bail!("FFmpeg falló con el encoder de software");
    }
    eprintln!("El encoder por hardware falló; reintentando con software...");
    let mut fallback = fallback_plan(info, preset, options, catalog, plan)?;
    fallback.audio_input = plan.audio_input.clone();
    fallback.audio_filter = plan.audio_filter.clone();
    fallback.source_filter = plan.source_filter.clone();
    fallback.pre_filter = plan.pre_filter.clone();
    if !run_plan(&fallback, catalog)? {
        bail!("FFmpeg falló también con el encoder de software");
    }
    Ok(())
}

/// Analiza la vibración y deja el plan listo para estabilizar. Devuelve el
/// `.trf` temporal.
fn prepare_stabilization_cli(
    plan: &mut EncodePlan,
    info: &MediaInfo,
    options: &PlanOptions,
    preset: StabilizeArg,
    catalog: &EncoderCatalog,
) -> Result<Option<PathBuf>> {
    if plan.hdr {
        bail!("la estabilización no está disponible para exportaciones HDR");
    }
    if !catalog.has_vidstab {
        bail!("este FFmpeg no incluye vidstab");
    }
    let settings = StabilizationSettings {
        preset: preset.into(),
        ..Default::default()
    };
    let geometry = plan_stabilization_geometry(info, plan, options);
    let trf = std::env::temp_dir().join(format!("vc-cli-{}.trf", std::process::id()));
    let started = Instant::now();
    let detect = |device: Option<&str>| -> Result<bool> {
        let args = build_vidstab_detect_args(
            &plan.input,
            &geometry,
            device,
            plan.trim_start_sec.unwrap_or(0.0),
            plan.duration_sec,
            &trf,
        );
        Ok(Command::new(&catalog.ffmpeg_path)
            .args(&args)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?
            .success())
    };
    let device = vc_core::hardware::vaapi_device();
    let analyzed = (device.is_some() && detect(device.as_deref())?) || detect(None)?;
    if !analyzed {
        cleanup_prepared(Some(&trf));
        bail!("FFmpeg no pudo analizar la vibración");
    }
    if geometry.transform != geometry.analysis {
        let scaled = scale_trf(&std::fs::read(&trf)?, geometry.trf_scale())
            .context("el análisis de estabilización tiene un formato desconocido")?;
        std::fs::write(&trf, scaled)?;
    }
    println!(
        "Estabilización: análisis {}×{} en {:.1} s · transformación {}×{} · fps {}",
        geometry.analysis.0,
        geometry.analysis.1,
        started.elapsed().as_secs_f64(),
        geometry.transform.0,
        geometry.transform.1,
        geometry.fps_arg.as_deref().unwrap_or("originales")
    );
    plan.source_filter = geometry.source_filter();
    plan.pre_filter = Some(build_vidstab_transform_filter(&trf, &settings, &geometry));
    Ok(Some(trf))
}

fn cmd_voice_analyze(
    input: PathBuf,
    trim_start: Option<f64>,
    trim_end: Option<f64>,
    json: bool,
) -> Result<()> {
    let info = vc_core::probe_audio(&input)?;
    let start = trim_start.unwrap_or(0.0).max(0.0);
    let duration = match trim_end {
        Some(end) if end > start => end - start,
        _ => (info.duration_sec - start).max(0.0),
    };
    let analysis = analyze_voice_level(&input.to_string_lossy(), start, duration)?;
    if json {
        println!("{}", serde_json::to_string_pretty(&analysis)?);
    } else {
        println!("Archivo:       {}", input.display());
        println!(
            "Duración:      {}",
            format_duration(if duration > 0.0 {
                duration
            } else {
                info.duration_sec
            })
        );
        println!(
            "Loudness:      {:.1} LUFS · LRA {:.1} LU · pico {:.1} dBTP",
            analysis.integrated_lufs, analysis.lra_lu, analysis.true_peak_dbtp
        );
        println!(
            "Voz:           {:.1}% · ruido {:.1} dBFS · SNR {:.1} dB",
            analysis.speech_ratio * 100.0,
            analysis.noise_floor_dbfs,
            analysis.snr_db()
        );
        println!(
            "Dispersión:    p10 {:.1} · p50 {:.1} · p90 {:.1} · variación {:.1} LU",
            analysis.p10_lufs, analysis.p50_lufs, analysis.p90_lufs, analysis.variation_lu
        );
        println!("Clipping:      {} muestras", analysis.clipped_samples);
        println!("Recomendado:   {}", analysis.suggested_preset.label());
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn build_plan(
    input: &Path,
    preset_id: &str,
    quality: QualityArg,
    fill: FillArg,
    orientation: OrientationArg,
    trim_start: Option<f64>,
    trim_end: Option<f64>,
    encoder: Option<String>,
    output: PathBuf,
    engine: EngineArgs,
) -> Result<EncodePlan> {
    let info = probe_media(input)?;
    let preset = vc_core::preset_by_id(preset_id)?;
    let catalog = detect_encoders()?;
    let options = PlanOptions {
        quality: quality.into(),
        fill: fill.into(),
        orientation: cli_orientation(&info, &preset, orientation),
        trim: cli_trim(trim_start, trim_end)?,
        crop_focus: vc_core::CropFocus::default(),
        encoder_preference: EncoderPreference::Auto,
        encoder_override: encoder,
        output,
        speed: engine.speed.into(),
        enhance: engine.enhance(),
        source_profile: Some(cli_source_profile(&info, &catalog, &engine.enhance())),
        gpu_omit_cpu_filters: false,
    };
    Ok(plan_encode(&info, &preset, &options, &catalog)?)
}

fn print_plan(plan: &EncodePlan) {
    println!("Preset:      {} ({})", plan.preset_label, plan.preset_id);
    println!("Destino:     {}", plan.platform);
    println!("Salida:      {}", plan.output);
    if let (Some(start), Some(end)) = (plan.trim_start_sec, plan.trim_end_sec) {
        println!(
            "Recorte:     {} – {}",
            format_duration(start),
            format_duration(end)
        );
    }
    println!("Resolución:  {}×{}", plan.width, plan.height);
    println!(
        "Encuadre:    {}",
        if plan.blur {
            "fondo difuminado"
        } else {
            "directo"
        }
    );
    println!("FPS:         {:.3} ({})", plan.fps, plan.fps_arg);
    println!(
        "Códec:       {} / {} ({})",
        plan.codec,
        plan.encoder,
        kind_label(plan.encoder_kind)
    );
    println!(
        "HDR:         {}",
        if plan.hdr {
            format!(
                "{} · {} · {}",
                plan.hdr_format.as_deref().unwrap_or("hdr"),
                plan.color_transfer,
                plan.pix_fmt
            )
        } else if plan.tonemap {
            "HDR → SDR BT.709".to_string()
        } else {
            "no".to_string()
        }
    );
    println!(
        "Calidad:     CRF {} / maxrate {}",
        plan.crf,
        plan.maxrate_kbps
            .map(|value| format!("{value} kbps"))
            .unwrap_or_else(|| "sin techo".to_string())
    );
    println!("GOP:         {}", plan.gop);
    println!(
        "Filtros:     {}",
        if plan.filters.is_empty() {
            "ninguno".to_string()
        } else {
            plan.filters.join(" | ")
        }
    );
    println!(
        "Audio:       {}",
        plan.audio
            .as_ref()
            .map(|audio| format!(
                "AAC {} kbps / {} Hz / {} canales",
                audio.bitrate_kbps, audio.sample_rate, audio.channels
            ))
            .unwrap_or_else(|| "sin audio".to_string())
    );
    println!("Estimado:    {}", format_bytes(plan.estimated_size_bytes));
    if !plan.warnings.is_empty() {
        println!();
        for warning in &plan.warnings {
            println!("Aviso: {warning}");
        }
    }
}

fn run_plan(plan: &EncodePlan, catalog: &EncoderCatalog) -> Result<bool> {
    let partial = partial_path(&plan.output);
    let mut partial_plan = plan.clone();
    partial_plan.output = partial.clone();

    if let Some(parent) = Path::new(&plan.output).parent() {
        std::fs::create_dir_all(parent).ok();
    }
    let _ = std::fs::remove_file(&partial);

    let args = build_ffmpeg_args(&partial_plan)?;
    // Por software, el FFmpeg con las bibliotecas más nuevas (SVT-AV1 4.x es
    // mucho más rápido que el del sistema).
    let ffmpeg = vc_core::util::software_ffmpeg(&plan.encoder)
        .unwrap_or_else(|| PathBuf::from(&catalog.ffmpeg_path));
    let mut child = Command::new(&ffmpeg)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("no se pudo lanzar {}", ffmpeg.display()))?;

    let stderr = child.stderr.take().context("ffmpeg no expuso stderr")?;
    let tail = Arc::new(Mutex::new(Vec::<String>::new()));
    let tail_clone = tail.clone();
    let stderr_thread = thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let mut lines = tail_clone.lock().unwrap();
            if lines.len() >= 60 {
                lines.remove(0);
            }
            lines.push(line);
        }
    });

    let stdout = child.stdout.take().context("ffmpeg no expuso stdout")?;
    let mut parser = vc_core::ProgressParser::new(plan.duration_sec);
    let mut last_emit = Instant::now();
    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
        let progress = parser.feed(&line).clone();
        if line.starts_with("progress=") && last_emit.elapsed().as_millis() >= 250 {
            print!(
                "\r{:>5.1}%  {:.2}x  {}",
                progress.percent.unwrap_or(0.0),
                progress.speed.unwrap_or(0.0),
                progress
                    .out_time_sec
                    .map(format_duration)
                    .unwrap_or_else(|| "0:00".to_string())
            );
            let _ = std::io::stdout().flush();
            last_emit = Instant::now();
        }
    }

    let status = child.wait()?;
    let _ = stderr_thread.join();
    println!();

    if status.success() {
        if let Some(parent) = Path::new(&plan.output).parent() {
            std::fs::create_dir_all(parent).ok();
        }
        std::fs::rename(&partial, &plan.output)
            .with_context(|| format!("no se pudo mover {partial} a {}", plan.output))?;
        Ok(true)
    } else {
        let _ = std::fs::remove_file(&partial);
        let lines = tail.lock().unwrap().clone();
        if !lines.is_empty() {
            eprintln!("{}", lines.join("\n"));
        }
        Ok(false)
    }
}

fn fallback_plan(
    info: &MediaInfo,
    preset: &Preset,
    options: &PlanOptions,
    catalog: &EncoderCatalog,
    current: &EncodePlan,
) -> Result<EncodePlan> {
    let software = catalog
        .software_for(&current.codec)
        .ok_or_else(|| anyhow!("no hay encoder software para {}", preset.video.codec))?;
    let mut fallback_options = options.clone();
    fallback_options.encoder_preference = EncoderPreference::Software;
    fallback_options.encoder_override = Some(software.name.clone());
    fallback_options.output = PathBuf::from(&current.output);
    Ok(plan_encode(info, preset, &fallback_options, catalog)?)
}

fn partial_path(output: &str) -> String {
    let path = Path::new(output);
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let extension = path.extension().unwrap_or_default().to_string_lossy();
    if extension.is_empty() {
        path.with_file_name(format!("{stem}.part.mp4"))
            .to_string_lossy()
            .to_string()
    } else {
        path.with_file_name(format!("{stem}.part.{extension}"))
            .to_string_lossy()
            .to_string()
    }
}

fn default_output(input: &Path, preset_id: &str) -> PathBuf {
    let stem = input.file_stem().unwrap_or_default().to_string_lossy();
    input.with_file_name(format!("{stem}-{preset_id}.mp4"))
}

fn kind_label(kind: EncoderKind) -> &'static str {
    match kind {
        EncoderKind::Nvenc => "NVENC",
        EncoderKind::Qsv => "QSV",
        EncoderKind::Amf => "AMF",
        EncoderKind::Vaapi => "VAAPI",
        EncoderKind::Software => "SW",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_enhance_no_apaga_la_ia() {
        let args = EngineArgs {
            speed: SpeedArg::Quality,
            no_vmaf_search: true,
            no_enhance: true,
            auto_color: true,
            ai_upscale: true,
            fps: Some(60),
        };
        let enhance = args.enhance();
        assert!(enhance.upscale_ai);
        assert_eq!(enhance.fps_target, Some(60));
        assert_eq!(enhance.denoise, vc_core::quality::EnhanceLevel::Off);
        assert_eq!(enhance.sharpen, vc_core::quality::EnhanceLevel::Off);
        assert!(!enhance.deband);
        assert!(!enhance.auto_color);
    }
}

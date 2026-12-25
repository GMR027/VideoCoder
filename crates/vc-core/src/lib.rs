pub mod audio;
pub mod color;
pub mod editor;
pub mod encoder;
pub mod error;
pub mod fonts;
pub mod graphic_animation;
pub mod graphics;
pub mod hardware;
pub mod planner;
pub mod presets;
pub mod preview;
pub mod probe;
pub mod progress;
pub mod quality;
pub mod reframe;
pub mod scene;
pub mod stabilize;
pub mod stems;
pub mod studio;
pub mod telegram;
pub mod tools;
pub mod tracking;
pub mod upload_check;
pub mod util;
pub mod vision;
pub mod vmaf;
pub mod voice_leveler;
pub mod watermark;

pub use audio::{
    AudioFx, AudioLoudness, AudioSilenceRange, WaveformData, build_audio_preview_args,
    build_silence_detect_args, compute_waveform_peaks, detect_audio_silences, measure_loudness,
    measure_loudness_range, parse_ebur128_summary, parse_silence_ranges, rnnoise_only_filter,
    sidechain_compress_filter,
};
pub use color::{
    AutoColorSuggestion, SignalStats, analyze_auto_color, build_signalstats_args,
    parse_signalstats, suggest_from_stats,
};
pub use editor::{
    EDITOR_SCHEMA_VERSION, EditorAdditionalAudioTrack, EditorAssetKind, EditorAudioExportOptions,
    EditorAudioTrackRole, EditorChapter, EditorChromaKey, EditorColor, EditorDucking,
    EditorExportAudioCodec, EditorExportContainer, EditorExportFill, EditorExportQuality,
    EditorExportTarget, EditorExportVideoCodec, EditorOutputFormat, EditorProject,
    EditorSubtitleCue, EditorSubtitleTrack, EditorTonemap, EditorTonemapAlgorithm,
    build_srt_text, cleanup_editor_mux_files, editor_mux_dir,
    build_editor_args_with_engine_and_audio_tracks,
    build_editor_args,
    build_editor_args_with_all_options, build_editor_args_with_audio_options,
    build_editor_args_with_encoder, build_editor_args_with_encoder_and_format,
    ClipStabilization, clip_stabilization_geometry,
    build_editor_args_with_encoder_format_and_stabilization,
    build_editor_args_with_render_options, build_editor_args_with_target,
    TrackingLayers, build_editor_args_with_tracking, build_editor_args_with_engine, build_editor_trial_args, editor_default_crf, EditorEngine,
    build_editor_audio_premix_args, editor_duration, editor_project_for_rendered_video, editor_titles_fonts_dir, editor_titles_path,
    validate_editor_files, validate_editor_project,
};
pub use fonts::font_family_name;
pub use encoder::build_ffmpeg_args;
pub use error::{Error, Result};
pub use graphics::{
    BuiltinSticker, EditorGraphic, EditorGraphicKind, EditorGraphicShape, builtin_stickers,
    graphic_svg, sticker_svg,
};
pub use graphic_animation::{
    EditorGraphicAnimation, EditorGraphicAnimationKind, EditorGraphicAnimationPreset,
    EditorGraphicEasing, EditorGraphicKeyframe, GraphicTransform, evaluate_graphic_animations,
    has_enabled_animation, max_animation_scale,
};
pub use hardware::{EncoderCatalog, EncoderInfo, EncoderKind, EncoderPreference, detect_encoders};
pub use planner::{
    AudioPlan, CropFocus, EncodePlan, FillMode, Orientation, PlanOptions, QualityMode, TrimRange,
    plan_encode, plan_stabilization_geometry,
};
pub use presets::{
    AudioPreset, HdrPreset, Limits, Preset, PresetKind, PresetUpgrade, VideoPreset, load_builtin_presets,
    preset_by_id, social_presets,
};
pub use preview::{
    PreviewAccelInfo, PreviewAccelKind, PreviewAcceleration, PreviewBackend, PreviewPipelineKind,
    PreviewProxySpec, build_preview_proxy_args, detect_preview_backends,
    preview_acceleration_summary, preview_proxy_height, software_preview_backend,
};
pub use probe::{
    AudioFileInfo, AudioInfo, HdrInfo, MediaInfo, VideoInfo, probe_audio, probe_media,
};
pub use progress::{EncodeProgress, ProgressParser};
pub use quality::{
    QualitySearchResult, SearchTool, SourceResolution, SpeedMode, apply_quality_search,
    resolve_master, run_quality_search, run_quality_search_cached,
    search_supported,
};
pub use reframe::{
    REFRAME_FPS, ReframeAnalysis, ReframeView, ReframeSample, analyze_reframe, needs_fallback as reframe_needs_fallback, plan_reframe,
    build_reframe_args as build_reframe_extract_args,
};
pub use scene::{
    SceneAnalysis, SceneCut, DEFAULT_MIN_SHOT_SEC, DEFAULT_SCENE_THRESHOLD,
    build_scdet_args, detect_scenes, filter_scene_cuts, finalize_scene_analysis,
    normalize_min_shot, normalize_threshold, parse_scdet_output,
};
pub use tools::{
    Tool, ToolPackage, ToolStatus, install_package as install_tool_package,
    rnnoise_model_path, status as tools_status, ytdlp_path,
};
pub use upload_check::{
    DownloadSelection, PlatformVideoInfo, build_ytdlp_download_args, build_ytdlp_metadata_args,
    parse_ytdlp_metadata, parse_ytdlp_metadata_for_height, validate_publish_url,
};
pub use vision::{
    PrivacyZone, VisionBox, VisionFrame, VisionKind, VisionRequest, find_privacy_zones,
};
pub use stabilize::{
    ResolvedStabilization, STABILIZATION_CACHE_VERSION, StabilizationAnalysis,
    StabilizationCrop, StabilizationEngine, StabilizationGeometry, scale_trf, StabilizationInterpolation, StabilizationPreset,
    StabilizationSettings, analyze_trf_ascii, analyze_trf_bytes, build_deshake_filter,
    build_vidstab_detect_args,
    build_vidstab_transform_filter, resolve_stabilization_engine, suggest_stabilization_preset,
    vidstab_detect_filter,
};
pub use stems::{
    StemKind, build_stem_args as build_stem_separation_args, separate_stems,
    };
pub use studio::{
    STUDIO_SCHEMA_VERSION, StudioAsset, StudioClip, StudioDucking, StudioExportFormat,
    StudioExportOptions, StudioMaster, StudioProject, StudioTrack, StudioTrackRole,
    build_studio_clip_loudness_args, build_studio_export_args, build_studio_premix_args,
    build_studio_preview_args, build_studio_track_preview_args, measure_studio_clip_loudness,
    normalize_sample_rate as normalize_studio_sample_rate, studio_clip_duration, studio_duration,
    studio_single_track_project, validate_studio_files, validate_studio_project,
};
pub use util::{ffmpeg_with_encoder, ffmpeg_with_filter};
pub use vmaf::{VmafMetrics, build_upload_compare_args, build_vmaf_args, parse_vmaf_log};
pub use voice_leveler::{
    VoiceLevelAnalysis, VoiceLevelParams, VoiceLevelPreset, analyze_voice_level,
    build_level_audio_args, build_mastering_filter, final_gain_db, level_audio_temp_path,
    leveling_filter, resolve_preset,
};
pub use watermark::{WatermarkOverlay, WatermarkPosition, WatermarkSettings};

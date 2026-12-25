export type EncoderPreference = "auto" | "hardware" | "software";
/** Velocidad frente a calidad por bit del motor de calidad. */
export type SpeedMode = "fast" | "quality" | "monster";
export type EnhanceLevel = "off" | "auto" | "light" | "strong";
/** Mejoras de imagen que aplica el motor de calidad al exportar. */
export interface EnhanceOptions {
  denoise: EnhanceLevel;
  sharpen: EnhanceLevel;
  deband: boolean;
  autoColor: boolean;
  /** Superresolución con IA (Real-ESRGAN). */
  upscaleAi?: boolean;
  /** Interpolación con IA (RIFE) hasta estos fps. */
  fpsTarget?: number | null;
}

export type AiTool = "upscale" | "interpolate" | "nvidia";

export interface AiToolStatus {
  tool: AiTool;
  label: string;
  installed: boolean;
  path: string | null;
  downloadMb: number;
  /** Espacio de lo que instaló VC; 0 si no hay nada que desinstalar. */
  diskMb: number;
}

export type Tool =
  | "rnnoiseModel"
  | "ytDlp"
  | "visionRuntime"
  | "plateCascade";

export interface ToolStatus {
  tool: Tool;
  label: string;
  description: string;
  license: string;
  version: string;
  installed: boolean;
  path: string | null;
  downloadMb: number;
  /** Espacio de lo que instaló VC; 0 si no hay nada que desinstalar. */
  diskMb: number;
  /** Hay una versión anterior instalada. */
  outdated: boolean;
}

export interface ToolsProgress {
  tool: Tool | AiTool;
  message: string;
  /** 0–1, o nulo si el paso no tiene avance medible. */
  progress: number | null;
}

export interface SceneCut {
  timeSec: number;
  score: number;
}

export interface SceneAnalysis {
  durationSec: number;
  startSec: number;
  threshold: number;
  minShotSec: number;
  cuts: SceneCut[];
}

export interface ScenesProgress {
  jobId: string;
  progress: EncodeProgress;
}

export interface PlatformVideoInfo {
  site: string;
  title: string;
  webpageUrl: string;
  videoId: string | null;
  formatId: string;
  ext: string;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  filesizeBytes: number | null;
  durationSec: number | null;
  videoBitrateKbps: number | null;
  audioBitrateKbps: number | null;
  videoOnly: boolean;
}

export interface UploadValidationProgress {
  jobId: string;
  stage: "metadata" | "download" | "analyze";
  percent: number | null;
  message: string;
}

export interface UploadValidationResult {
  score: number;
  minScore: number;
  maxScore: number;
  frames: number;
  elapsedSec: number;
  analyzedDurationSec: number;
  referenceWidth: number;
  referenceHeight: number;
  referenceFps: number;
  referenceDurationSec: number;
  platform: PlatformVideoInfo;
  downloadedBytes: number;
  note: string | null;
}
export type QualityMode = "ultra" | "max" | "balanced";
export type QualityChoice = QualityMode | "archive";
export type ArchiveCodec = "av1" | "hevc";
export type FillMode = "auto" | "fit" | "fill" | "blur";
export type Orientation = "horizontal" | "vertical";

/** Foco normalizado (0..1) del recorte: 0.5/0.5 es el centro. */
export interface CropFocus {
  x: number;
  y: number;
}

export type VoiceLevelPreset =
  | "off"
  | "normalize"
  | "soft"
  | "balanced"
  | "strong"
  | "music"
  | "auto";

export interface VoiceLevelAnalysis {
  integratedLufs: number;
  truePeakDbtp: number;
  lraLu: number;
  speechRatio: number;
  noiseFloorDbfs: number;
  p10Lufs: number;
  p50Lufs: number;
  p90Lufs: number;
  variationLu: number;
  clippedSamples: number;
  suggestedPreset: VoiceLevelPreset;
}

export type StabilizationPreset =
  | "off"
  | "soft"
  | "balanced"
  | "strong"
  | "action"
  | "tripod";

export type StabilizationCrop = "keep" | "black";

export type StabilizationInterpolation =
  | "none"
  | "linear"
  | "bilinear"
  | "bicubic";

export interface StabilizationSettings {
  preset: StabilizationPreset;
  smoothing?: number | null;
  zoom?: number | null;
  crop?: StabilizationCrop | null;
  maxShift?: number | null;
  maxAngle?: number | null;
  interpolation?: StabilizationInterpolation | null;
  tripod?: boolean | null;
}

export interface StabilizationAnalysis {
  engine: "vidstab" | "deshake";
  durationSec: number;
  framesAnalyzed: number;
  meanMotionPx: number;
  peakMotionPx: number;
  jitterPx: number;
  shakeScore: number;
  suggestedPreset: StabilizationPreset;
}

export interface TrimRange {
  startSec: number;
  endSec: number;
}

export interface MediaInfo {
  path: string;
  formatName: string;
  durationSec: number;
  sizeBytes: number;
  bitRate: number;
  video: VideoInfo;
  audio: AudioInfo | null;
  isHdr: boolean;
  hdr: HdrInfo | null;
  isVfr: boolean;
  rotation: number;
  displayWidth: number;
  displayHeight: number;
  /** Aviso si el archivo abierto era un proxy de cámara (LRV/LRF). */
  sourceNote?: string | null;
}

export interface HdrInfo {
  format: string;
  transfer: string;
  primaries: string;
  matrix: string;
  masteringDisplay: string | null;
  maxCll: number | null;
  maxFall: number | null;
  doviProfile: number | null;
}

export interface VideoInfo {
  codec: string;
  width: number;
  height: number;
  fps: number;
  fpsRational: string;
  bitRate: number;
  pixFmt: string;
  colorSpace: string | null;
  colorTransfer: string | null;
  colorPrimaries: string | null;
  colorRange: string | null;
  profile: string | null;
  level: number | null;
  nbFrames: number | null;
}

export interface AudioInfo {
  codec: string;
  sampleRate: number;
  channels: number;
  bitRate: number;
}

export type PresetKind = "social" | "archive";

export interface Preset {
  id: string;
  platform: string;
  label: string;
  description: string;
  kind: PresetKind;
  container: string;
  video: {
    codec: string;
    profile: string;
    level: string;
    width: number | null;
    height: number | null;
    fpsMax: number;
    crf: number;
    maxrateMbps: number | null;
    bufsizeMbps: number | null;
    gopSeconds: number;
    pixFmt: string;
  };
  audio: {
    codec: string;
    bitrateKbps: number;
    sampleRate: number;
    channels: number;
    targetLufs?: number | null;
  };
  limits: {
    maxFileSizeMb: number | null;
    maxDurationSec: number | null;
    trimToLimit?: boolean;
  };
  faststart: boolean;
  defaultFill: boolean;
  allowHdr: boolean;
  allowUpscale: boolean;
  hdr: HdrPreset | null;
}

export interface HdrPreset {
  codec: string;
  profile: string;
  level: string;
  pixFmt: string;
  crf: number;
  maxrateMbps: number;
  bufsizeMbps: number;
  preferSoftware: boolean;
}

export type EncoderKind = "nvenc" | "qsv" | "amf" | "vaapi" | "software";

export interface EncoderInfo {
  name: string;
  kind: EncoderKind;
  codec: string;
  available: boolean;
  tested: boolean;
  note: string;
}

export interface EncoderCatalog {
  ffmpegPath: string;
  ffmpegVersion: string;
  hasTonemap: boolean;
  hasVidstab: boolean;
  hasDeshake: boolean;
  encoders: EncoderInfo[];
}

export interface AudioPlan {
  bitrateKbps: number;
  sampleRate: number;
  channels: number;
}

export interface EncodePlan {
  input: string;
  output: string;
  presetId: string;
  presetLabel: string;
  platform: string;
  durationSec: number;
  trimSec: number | null;
  trimStartSec: number | null;
  trimEndSec: number | null;
  trimWarning: string | null;
  width: number;
  height: number;
  fps: number;
  fpsArg: string;
  codec: string;
  profile: string;
  level: string;
  encoder: string;
  encoderKind: EncoderKind;
  crf: number;
  maxrateKbps: number | null;
  bufsizeKbps: number | null;
  gop: number;
  pixFmt: string;
  filters: string[];
  filterComplex: string | null;
  preFilter?: string | null;
  blur: boolean;
  tonemap: boolean;
  sourceHdr: boolean;
  hdr: boolean;
  hdrFormat: string | null;
  colorPrimaries: string;
  colorTransfer: string;
  colorspace: string;
  colorRange: string;
  colorTags: boolean;
  x265Params: string | null;
  audio: AudioPlan | null;
  container: string;
  faststart: boolean;
  estimatedSizeBytes: number;
  warnings: string[];
}

export interface WatermarkSettings {
  enabled: boolean;
  path: string | null;
  position: "topLeft" | "topRight" | "bottomLeft" | "bottomRight" | "center";
  sizePercent: number;
  marginPercent: number;
  opacity: number;
}

export interface Settings {
  outputDir: string;
  encoderPreference: EncoderPreference;
  speed: SpeedMode;
  /** Busca el CRF de cada video por VMAF antes de exportar. */
  qualitySearch: boolean;
  /** En exportaciones por GPU omite los filtros de mejora que solo corren en CPU. */
  gpuOmitCpuFilters?: boolean;
  enhance: EnhanceOptions;
  watermark: WatermarkSettings;
  voiceLeveling: VoiceLevelPreset;
  /** Limpia ruido del micrófono con RNNoise en el Preparador. */
  voiceDenoise?: boolean;
  stabilization: StabilizationSettings;
}

export interface EncodeProgress {
  jobId: string;
  frame: number | null;
  fps: number | null;
  bitrateKbps: number | null;
  totalSize: number | null;
  outTimeSec: number | null;
  speed: number | null;
  percent: number | null;
  done: boolean;
}

export interface DonePayload {
  jobId: string;
  outputPath: string;
  sizeBytes: number;
  elapsedSec: number;
}

export interface VmafResult {
  score: number;
  minScore: number;
  maxScore: number;
  frames: number;
  elapsedSec: number;
}

export interface EncodeErrorPayload {
  jobId: string;
  message: string;
}

export interface EncodeNotePayload {
  jobId: string;
  message: string;
}

export type BatchJobStatus =
  | "pending"
  | "encoding"
  | "done"
  | "error"
  | "cancelled";

export interface BatchJob {
  id: string;
  presetId: string;
  label: string;
  platform: string;
  orientation: Orientation;
  inputPath?: string;
  fill?: FillMode;
  cropFocus?: CropFocus | null;
  isHdr?: boolean;
  trim?: TrimRange | null;
  stabilization?: StabilizationSettings;
  status: BatchJobStatus;
  progress: EncodeProgress | null;
  outputPath?: string;
  sizeBytes?: number;
  elapsedSec?: number;
  error?: string;
  note?: string;
}

export type QueueStatus =
  | "pending"
  | "encoding"
  | "done"
  | "error"
  | "cancelled"
  | "interrupted";

export interface QueueItem {
  id: string;
  inputPath: string;
  inputName: string;
  presetId: string;
  presetLabel: string;
  platform: string;
  quality: QualityMode;
  fill: FillMode;
  cropFocus?: CropFocus | null;
  orientation?: Orientation;
  trim?: TrimRange | null;
  voiceLeveling?: VoiceLevelPreset;
  voiceDenoise?: boolean;
  voiceAnalysis?: VoiceLevelAnalysis | null;
  stabilization?: StabilizationSettings;
  stabilizationAnalysis?: StabilizationAnalysis | null;
  status: QueueStatus;
  progress: EncodeProgress | null;
  outputPath?: string;
  sizeBytes?: number;
  elapsedSec?: number;
  error?: string;
  note?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  isHdr?: boolean;
  hdrFormat?: string;
  createdAt: number;
  updatedAt: number;
}

export interface QueueState {
  version: 1;
  items: QueueItem[];
  paused: boolean;
  updatedAt: number;
}

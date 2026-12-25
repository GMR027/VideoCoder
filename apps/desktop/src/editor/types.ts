import type {
  MediaInfo,
  StabilizationSettings,
  VoiceLevelPreset,
} from "../types";
import type { StudioHandoffPayload } from "../studio/types";

export type EditorFit = "fit" | "fill" | "blur";

export type EditorTransitionType =
  | "fade"
  | "fadeblack"
  | "fadewhite"
  | "slide-left"
  | "slide-right"
  | "slide-up"
  | "slide-down"
  | "wipe-left"
  | "wipe-right"
  | "wipe-up"
  | "wipe-down"
  | "circle"
  | "zoom";

export interface EditorTransition {
  type: EditorTransitionType;
  durationSec: number;
}

export interface EditorCanvas {
  width: number;
  height: number;
  fps: number;
  auto: boolean;
}

export type EditorAssetKind = "video" | "audio" | "image";

export interface EditorAsset {
  id: string;
  kind: EditorAssetKind;
  path: string;
  animated?: boolean;
  name: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  isHdr: boolean;
  videoCodec?: string | null;
  audioCodec?: string | null;
  sampleRate?: number | null;
  channels?: number | null;
  hasAlpha?: boolean;
}

export interface EditorVolumeKeyframe {
  timeSec: number;
  volume: number;
}

export interface EditorSpeedKeyframe {
  progress: number;
  speed: number;
}

export type EditorAudioEqPreset = "flat" | "voice" | "warm" | "bright";

export interface EditorAudioFx {
  highpassHz: number;
  denoiseDb: number;
  /** Reducción de ruido con RNNoise (requiere modelo y filtro arnndn). */
  denoiseNeural?: boolean;
  compressor: boolean;
  eqPreset: EditorAudioEqPreset;
  voiceLeveling: VoiceLevelPreset;
  deesser: boolean;
  /** Umbral de la puerta de ruido en dBFS. 0 = apagada. */
  gateThresholdDb: number;
}

export type EditorAudioTrackRole = "neutral" | "voz" | "musica" | "efectos";

export interface EditorDucking {
  enabled: boolean;
  reductionDb: number;
  attackMs: number;
  releaseMs: number;
  sensitivity: number;
}

export interface AudioLoudness {
  integratedLufs: number;
  truePeakDbtp: number;
  lraLu: number;
  thresholdLufs?: number | null;
}

export interface WaveformData {
  durationSec: number;
  peaksLeft: number[];
  peaksRight: number[];
}

export interface ReframeSample {
  timeSec: number;
  centerX: number;
  centerY: number;
  confidence: number;
  /** Primer punto de una toma nueva: salta en vez de deslizarse. */
  cut: boolean;
}

export interface ReframeAnalysis {
  durationSec: number;
  samples: ReframeSample[];
  facesFound: boolean;
  visionInstalled: boolean;
}

export interface EditorTransform {
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
}

export interface EditorTransformKeyframe {
  timeSec: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
}

export interface EditorCrop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface EditorColor {
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  sharpness: number;
}

export interface EditorChromaKey {
  enabled: boolean;
  /** Quita un fondo estático sin croma (backgroundkey). */
  auto?: boolean;
  color: string;
  similarity: number;
  blend: number;
  spill: number;
}

export type EditorGraphicKind = "sticker" | "shape" | "lowerThird" | "progress";

export type EditorGraphicShape = "rect" | "circle" | "line";

export type EditorGraphicAnimationPreset =
  | "pop"
  | "bounce"
  | "pulse"
  | "wiggle"
  | "float"
  | "spin"
  | "swing"
  | "slideIn"
  | "slideOut"
  | "zoom";

export type EditorGraphicEasing =
  | "linear"
  | "easeIn"
  | "easeOut"
  | "easeInOut"
  | "backOut"
  | "bounceOut";

export interface EditorGraphicTransform {
  /** Desplazamiento horizontal en fracción del ancho del lienzo. */
  dx: number;
  /** Desplazamiento vertical en fracción del alto del lienzo. */
  dy: number;
  scale: number;
  rotation: number;
  opacity: number;
}

export interface EditorGraphicKeyframe extends EditorGraphicTransform {
  /** Segundos relativos al inicio del gráfico. */
  timeSec: number;
  easing: EditorGraphicEasing;
}

export interface EditorGraphicAnimation {
  id: string;
  name?: string;
  kind: "preset" | "keyframes";
  enabled: boolean;
  preset?: EditorGraphicAnimationPreset;
  /** Retardo relativo al inicio del gráfico (solo presets). */
  startSec: number;
  /** Duración total o de un ciclo (solo presets). */
  durationSec: number;
  loop: boolean;
  strength: number;
  /** Tiempos relativos al inicio del gráfico (solo keyframes). */
  keyframes: EditorGraphicKeyframe[];
}

export interface EditorGraphic {
  id: string;
  kind: EditorGraphicKind;
  startSec: number;
  endSec: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  rotation: number;
  assetPath: string | null;
  shape: EditorGraphicShape;
  color: string;
  color2: string;
  textColor: string;
  text: string;
  subtitle: string;
  fontSize: number;
  backgroundOpacity: number;
  bold: boolean;
  fadeInSec: number;
  fadeOutSec: number;
  anchor?: EditorAnchor | null;
  animations?: EditorGraphicAnimation[];
  /** Solo en la copia que se exporta. */
  anchorPath?: number[][];
}

export interface BuiltinSticker {
  id: string;
  name: string;
  path: string;
}

export type WatermarkPosition =
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight"
  | "center";

export interface WatermarkSettings {
  enabled: boolean;
  path: string | null;
  position: WatermarkPosition;
  sizePercent: number;
  marginPercent: number;
  opacity: number;
}

export interface EditorColorLook {
  id: string;
  name: string;
  color: EditorColor;
  lutPath: string | null;
  lutIntensity: number;
}

export type EditorTonemapAlgorithm =
  | "hable"
  | "mobius"
  | "reinhard"
  | "clip"
  | "placebo";

export interface EditorTonemap {
  algorithm: EditorTonemapAlgorithm;
  desat: number;
  peak: number;
}

export interface AutoColorSuggestion {
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  sharpness: number;
}

export type TrackerMode = "object" | "surface";
export type TrackerShapeKind = "rect" | "ellipse" | "polygon" | "path";

/** Los tiradores son desplazamientos y solo cuentan en trazos curvos. */
export interface TrackerPoint {
  x: number;
  y: number;
  inX: number;
  inY: number;
  outX: number;
  outY: number;
}

export interface TrackerShape {
  kind: TrackerShapeKind;
  /** En rectángulos y elipses, las 4 esquinas de la caja. */
  points: TrackerPoint[];
}

/** Esquinas sup. izq., sup. der., inf. der. e inf. izq.: x, y seguidos. */
export type TrackerQuad = number[];

export interface TrackerSample {
  timeSec: number;
  quad: TrackerQuad;
  confidence: number;
  manual: boolean;
}

export type TrackerContentKind =
  | "none"
  | "blur"
  | "pixelate"
  | "solid"
  | "image"
  | "video";

export interface TrackerContent {
  kind: TrackerContentKind;
  invert: boolean;
  strength: number;
  color: string;
  assetId: string | null;
  fit: "stretch" | "cover" | "contain";
  contentStartSec: number;
  /** Instante del archivo del clip en el que arranca el contenido. */
  anchorSec: number;
  onEnd: "loop" | "freeze" | "hide";
}

/**
 * Zona que sigue al video. Coordenadas 0–1 del fotograma original y tiempos
 * absolutos del archivo, para que recortes, velocidad y encuadre no la afecten.
 */
export interface EditorTracker {
  id: string;
  name: string;
  enabled: boolean;
  mode: TrackerMode;
  shape: TrackerShape;
  refQuad: TrackerQuad;
  startSec: number;
  endSec: number;
  samples: TrackerSample[];
  content: TrackerContent;
  feather: number;
  opacity: number;
  expand: number;
}

export type TrackStop =
  | "completed"
  | "lost"
  | "outOfFrame"
  | "lowTexture"
  | "cancelled";

export interface TrackOutcome {
  samples: TrackerSample[];
  stop: TrackStop;
  stopSec: number;
}

export interface EditorClip {
  id: string;
  assetId: string;
  trackId: string;
  startSec: number;
  trimStartSec: number;
  trimEndSec: number;
  fit: EditorFit;
  transform: EditorTransform;
  transitionIn?: EditorTransition | null;
  muted: boolean;
  volume: number;
  videoFadeInSec: number;
  videoFadeOutSec: number;
  audioFadeInSec: number;
  audioFadeOutSec: number;
  volumeKeyframes: EditorVolumeKeyframe[];
  audioFx: EditorAudioFx;
  speed: number;
  speedKeyframes: EditorSpeedKeyframe[];
  transformKeyframes: EditorTransformKeyframe[];
  crop: EditorCrop;
  flipH: boolean;
  flipV: boolean;
  rotation: 0 | 90 | 180 | 270;
  color: EditorColor;
  chromaKey: EditorChromaKey;
  lutPath: string | null;
  lutIntensity: number;
  stabilization: StabilizationSettings;
  trackers: EditorTracker[];
}

export interface EditorVideoTrack {
  id: string;
  name: string;
  hidden: boolean;
  muted: boolean;
  locked: boolean;
  opacity: number;
}

export interface EditorAudioTrack {
  id: string;
  name: string;
  volume: number;
  muted: boolean;
  role: EditorAudioTrackRole;
  ducking: EditorDucking;
}

export interface EditorAudioClip {
  id: string;
  assetId: string;
  trackId: string;
  startSec: number;
  trimStartSec: number;
  trimEndSec: number;
  volume: number;
  fadeInSec: number;
  fadeOutSec: number;
  volumeKeyframes: EditorVolumeKeyframe[];
  audioFx: EditorAudioFx;
  speed: number;
}

/** Une un título o gráfico a una zona con seguimiento. */
export interface EditorAnchor {
  trackerId: string;
  followScale: boolean;
  followRotation: boolean;
  /** Zona en el lienzo al anclar: centro, tamaño y giro. */
  refX: number;
  refY: number;
  refSize: number;
  refAngle: number;
}

export interface EditorTitleClip {
  id: string;
  trackId: string;
  startSec: number;
  endSec: number;
  text: string;
  x: number;
  y: number;
  fontSize: number;
  color: string;
  background: string | null;
  backgroundOpacity: number;
  fontFamily: string;
  fontPath: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  fadeInSec: number;
  fadeOutSec: number;
  anchor?: EditorAnchor | null;
  /** Solo en la copia que se exporta. */
  anchorPath?: number[][];
}

/** Zona propuesta para tapar una cara o una matrícula. */
export interface PrivacyZone {
  kind: "face" | "plate";
  startSec: number;
  endSec: number;
  samples: TrackerSample[];
  /** Segundos sin detección ni seguimiento fiables. */
  doubtfulSec: number;
}

export interface EditorChapter {
  id: string;
  startSec: number;
  title: string;
}

export interface EditorSubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface EditorSubtitleTrack {
  id: string;
  name: string;
  /** Código de idioma para la pista (spa, eng, und…). */
  language: string;
  /** Pista predeterminada del reproductor. */
  default: boolean;
  /** Pista forzada (solo diálogos puntuales). */
  forced: boolean;
  cues: EditorSubtitleCue[];
}

export interface EditorProject {
  version: 2;
  name: string;
  canvas: EditorCanvas;
  videoTracks: EditorVideoTrack[];
  clips: EditorClip[];
  assets: EditorAsset[];
  audioTracks: EditorAudioTrack[];
  audioClips: EditorAudioClip[];
  titles: EditorTitleClip[];
  graphics: EditorGraphic[];
  colorLooks: EditorColorLook[];
  chapters: EditorChapter[];
  subtitles: EditorSubtitleTrack[];
  updatedAt: number;
}

export interface EditorViewHandle {
  addPaths: (paths: string[]) => void;
  addStudioAudio: (payload: StudioHandoffPayload) => void;
}

export type EditorSaveState = "idle" | "saving" | "saved" | "error";

export type EditorExportQuality = "ultra" | "high" | "balanced";

export type EditorExportFill = "fit" | "fill";
export type EditorExportContainer = "mp4" | "mkv" | "webm";
export type EditorExportVideoCodec = "h264" | "hevc" | "vp9" | "av1";
export type EditorExportAudioCodec = "aac" | "opus" | "flac";

export interface EditorOutputFormat {
  container: EditorExportContainer;
  videoCodec: EditorExportVideoCodec;
  audioCodec: EditorExportAudioCodec;
  audioBitrateKbps: number | null;
  /** Solo HEVC y AV1; siempre por software. */
  tenBit: boolean;
}

export interface ImportedMedia {
  path: string;
  media: MediaInfo;
  thumbnail: string | null;
}

export interface AudioFileInfo {
  path: string;
  durationSec: number;
  codec: string;
  sampleRate: number;
  channels: number;
}

export type PreviewAccelKind =
  | "nvidia"
  | "vaapi"
  | "amf"
  | "qsv"
  | "software";

export interface PreviewAccelInfo {
  kind: PreviewAccelKind;
  label: string;
  encoder: string;
  decoder: string;
  hardware: boolean;
}

export interface PreviewAcceleration {
  preferred: PreviewAccelInfo;
  available: PreviewAccelInfo[];
}

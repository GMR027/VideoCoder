import type { AudioLoudness, EditorAudioFx, WaveformData } from "../editor/types";

/** Efectos por clip: misma forma que el motor de audio del Editor. */
export type StudioAudioFx = EditorAudioFx;

export type StudioAssetSource = "audio" | "video";

export interface StudioAsset {
  id: string;
  path: string;
  name: string;
  /** Origen del archivo: en Estudio los videos solo aportan su audio. */
  source: StudioAssetSource;
  durationSec: number;
  codec: string;
  sampleRate: number;
  channels: number;
}

export type StudioTrackRole = "neutral" | "voz" | "musica" | "efectos";

export interface StudioDucking {
  enabled: boolean;
  reductionDb: number;
  attackMs: number;
  releaseMs: number;
  sensitivity: number;
}

export interface StudioTrack {
  id: string;
  name: string;
  volume: number;
  muted: boolean;
  solo: boolean;
  role: StudioTrackRole;
  ducking: StudioDucking;
}

export interface AudioSilenceRange {
  startSec: number;
  endSec: number;
}

export interface StudioAudioInput {
  id: string;
  label: string;
  isDefault: boolean;
}

export interface StudioRecordingStart {
  id: string;
  path: string;
  startedAtMs: number;
  sampleRate: number;
  channels: number;
}

export interface StudioClip {
  id: string;
  assetId: string;
  trackId: string;
  startSec: number;
  trimStartSec: number;
  trimEndSec: number;
  volume: number;
  fadeInSec: number;
  fadeOutSec: number;
  speed: number;
  muted: boolean;
  fx: StudioAudioFx;
}

export interface StudioMaster {
  normalizeLoudness: boolean;
  targetLufs: number;
  truePeakDbtp: number;
}

export interface StudioProject {
  version: 2;
  name: string;
  sampleRate: number;
  tracks: StudioTrack[];
  clips: StudioClip[];
  assets: StudioAsset[];
  master: StudioMaster;
  updatedAt: number;
}

export type StudioSaveState = "idle" | "saving" | "saved" | "error";

export type StudioExportFormat = "wav" | "mp3" | "m4a" | "flac" | "ogg";

export interface StudioExportRequest {
  format: StudioExportFormat;
  bitrateKbps: number | null;
  normalizeLoudness: boolean;
  targetLufs: number;
  truePeakDbtp: number;
}

export type StudioExportStatus =
  | "idle"
  | "running"
  | "done"
  | "error"
  | "cancelled";

export interface StudioExportState {
  status: StudioExportStatus;
  jobId?: string;
  progress?: number | null;
  outputPath?: string;
  sizeBytes?: number;
  elapsedSec?: number;
  error?: string;
}

export type StudioHandoffMode = "combined" | "separate";

export interface StudioHandoffFile {
  name: string;
  path: string;
  muted: boolean;
}

export interface StudioHandoffPayload {
  mode: StudioHandoffMode;
  projectName: string;
  files: StudioHandoffFile[];
}

export interface StudioViewHandle {
  addPaths: (paths: string[]) => void;
}

export type { AudioLoudness, WaveformData };

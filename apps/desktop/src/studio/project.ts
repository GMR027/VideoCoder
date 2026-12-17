import type { AudioFileInfo } from "../editor/types";
import { defaultAudioFx } from "../editor/project";
import { fileName } from "../lib/format";
import type { VoiceLevelPreset } from "../types";
import type {
  StudioAsset,
  StudioAudioFx,
  StudioClip,
  StudioMaster,
  StudioProject,
  StudioTrack,
} from "./types";

export const STUDIO_MIN_CLIP_SEC = 0.05;
export const STUDIO_MIN_SPEED = 0.25;
export const STUDIO_MAX_SPEED = 4;
export const STUDIO_MAX_VOLUME = 2;
export const STUDIO_SAMPLE_RATES = [44100, 48000] as const;
export const STUDIO_MIN_LOUDNESS = -30;
export const STUDIO_MAX_LOUDNESS = -5;
export const STUDIO_MIN_TRUE_PEAK = -9;
export const STUDIO_MAX_TRUE_PEAK = 0;

const MIN_SOURCE_SPAN = 0.05;

const VOICE_PRESETS: VoiceLevelPreset[] = [
  "off",
  "normalize",
  "soft",
  "balanced",
  "strong",
  "music",
  "auto",
];

const AUDIO_EXTENSIONS = new Set([
  "mp3",
  "wav",
  "m4a",
  "aac",
  "ogg",
  "opus",
  "flac",
  "aiff",
  "aif",
  "alac",
]);

const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "mov",
  "mkv",
  "webm",
  "avi",
  "m4v",
  "ts",
  "mts",
  "m2ts",
]);

export function isAudioFilePath(path: string): boolean {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return AUDIO_EXTENSIONS.has(extension);
}

export function isVideoFilePath(path: string): boolean {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return VIDEO_EXTENSIONS.has(extension);
}

/** Archivos que Estudio puede importar: audio o video (solo se usa su audio). */
export function isStudioMediaPath(path: string): boolean {
  return isAudioFilePath(path) || isVideoFilePath(path);
}

export function studioUid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampSpeed(value: number): number {
  return clampNumber(
    Number.isFinite(value) ? value : 1,
    STUDIO_MIN_SPEED,
    STUDIO_MAX_SPEED,
  );
}

export function clampVolume(value: number): number {
  return clampNumber(
    Number.isFinite(value) ? value : 1,
    0,
    STUDIO_MAX_VOLUME,
  );
}

export function defaultStudioMaster(): StudioMaster {
  return {
    normalizeLoudness: true,
    targetLufs: -14,
    truePeakDbtp: -1,
  };
}

export function normalizeStudioMaster(raw: unknown): StudioMaster {
  const fallback = defaultStudioMaster();
  if (!raw || typeof raw !== "object") {
    return fallback;
  }
  const source = raw as Partial<StudioMaster>;
  return {
    normalizeLoudness:
      typeof source.normalizeLoudness === "boolean"
        ? source.normalizeLoudness
        : fallback.normalizeLoudness,
    targetLufs: clampNumber(
      numberOr(source.targetLufs, fallback.targetLufs),
      STUDIO_MIN_LOUDNESS,
      STUDIO_MAX_LOUDNESS,
    ),
    truePeakDbtp: clampNumber(
      numberOr(source.truePeakDbtp, fallback.truePeakDbtp),
      STUDIO_MIN_TRUE_PEAK,
      STUDIO_MAX_TRUE_PEAK,
    ),
  };
}

export function normalizeStudioFx(raw: unknown): StudioAudioFx {
  const base = defaultAudioFx();
  if (!raw || typeof raw !== "object") {
    return base;
  }
  const source = raw as Partial<StudioAudioFx>;
  const eqPreset =
    source.eqPreset === "voice" ||
    source.eqPreset === "warm" ||
    source.eqPreset === "bright"
      ? source.eqPreset
      : "flat";
  const voiceLeveling = VOICE_PRESETS.includes(
    source.voiceLeveling as VoiceLevelPreset,
  )
    ? (source.voiceLeveling as VoiceLevelPreset)
    : "off";
  return {
    highpassHz: clampNumber(numberOr(source.highpassHz, 0), 0, 1000),
    denoiseDb: clampNumber(numberOr(source.denoiseDb, 0), 0, 40),
    compressor: Boolean(source.compressor),
    eqPreset,
    voiceLeveling,
  };
}

export function defaultStudioTrack(name = "Pista 1"): StudioTrack {
  return {
    id: studioUid("track"),
    name,
    volume: 1,
    muted: false,
    solo: false,
  };
}

export function createDefaultStudioProject(): StudioProject {
  return {
    version: 1,
    name: "Proyecto de audio",
    sampleRate: 48000,
    tracks: [defaultStudioTrack("Pista 1")],
    clips: [],
    assets: [],
    master: defaultStudioMaster(),
    updatedAt: Date.now(),
  };
}

export function studioAssetFromFile(info: AudioFileInfo): StudioAsset {
  return {
    id: studioUid("audio"),
    path: info.path,
    name: fileName(info.path),
    source: isVideoFilePath(info.path) ? "video" : "audio",
    durationSec: Math.max(0, info.durationSec),
    codec: info.codec,
    sampleRate: info.sampleRate,
    channels: info.channels,
  };
}

export function clipSourceSpan(clip: StudioClip): number {
  return Math.max(0, clip.trimEndSec - clip.trimStartSec);
}

export function studioClipDuration(clip: StudioClip): number {
  return clipSourceSpan(clip) / clampSpeed(clip.speed);
}

export function studioClipEnd(clip: StudioClip): number {
  return Math.max(0, clip.startSec) + studioClipDuration(clip);
}

export function studioDuration(project: StudioProject): number {
  return project.clips.reduce(
    (longest, clip) => Math.max(longest, studioClipEnd(clip)),
    0,
  );
}

export function findStudioAsset(
  project: StudioProject,
  assetId: string,
): StudioAsset | null {
  return project.assets.find((asset) => asset.id === assetId) ?? null;
}

export function findStudioClip(
  project: StudioProject,
  clipId: string,
): StudioClip | null {
  return project.clips.find((clip) => clip.id === clipId) ?? null;
}

export function findStudioTrack(
  project: StudioProject,
  trackId: string,
): StudioTrack | null {
  return project.tracks.find((track) => track.id === trackId) ?? null;
}

export function assetUsageCount(project: StudioProject, assetId: string): number {
  return project.clips.filter((clip) => clip.assetId === assetId).length;
}

export function normalizeStudioClip(
  clip: StudioClip,
  asset?: StudioAsset | null,
): StudioClip {
  const speed = clampSpeed(clip.speed);
  const assetDuration =
    asset && asset.durationSec > 0 ? asset.durationSec : 0;
  let trimStart = Math.max(0, numberOr(clip.trimStartSec, 0));
  let trimEnd = numberOr(clip.trimEndSec, 0);
  if (assetDuration > 0) {
    trimStart = Math.min(trimStart, Math.max(0, assetDuration - MIN_SOURCE_SPAN));
    trimEnd = Math.min(trimEnd, assetDuration);
  }
  if (trimEnd < trimStart + MIN_SOURCE_SPAN) {
    trimEnd = trimStart + MIN_SOURCE_SPAN;
  }
  const duration = (trimEnd - trimStart) / speed;
  return {
    ...clip,
    startSec: Math.max(0, numberOr(clip.startSec, 0)),
    trimStartSec: trimStart,
    trimEndSec: trimEnd,
    volume: clampVolume(clip.volume),
    fadeInSec: clampNumber(numberOr(clip.fadeInSec, 0), 0, duration),
    fadeOutSec: clampNumber(
      numberOr(clip.fadeOutSec, 0),
      0,
      Math.max(0, duration - clampNumber(numberOr(clip.fadeInSec, 0), 0, duration)),
    ),
    speed,
    muted: Boolean(clip.muted),
    fx: normalizeStudioFx(clip.fx),
  };
}

export function normalizeStudioProject(raw: unknown): StudioProject {
  const fallback = createDefaultStudioProject();
  if (!raw || typeof raw !== "object") {
    return fallback;
  }
  const source = raw as Partial<StudioProject>;

  const assets: StudioAsset[] = Array.isArray(source.assets)
    ? source.assets
        .filter(
          (asset): asset is StudioAsset =>
            Boolean(asset && typeof asset === "object" && asset.id && asset.path),
        )
        .map((asset) => ({
          id: String(asset.id),
          path: String(asset.path),
          name:
            typeof asset.name === "string" && asset.name
              ? asset.name
              : fileName(String(asset.path)),
          source:
            asset.source === "video" || asset.source === "audio"
              ? asset.source
              : isVideoFilePath(String(asset.path))
                ? "video"
                : "audio",
          durationSec: Math.max(0, numberOr(asset.durationSec, 0)),
          codec: typeof asset.codec === "string" ? asset.codec : "",
          sampleRate: numberOr(asset.sampleRate, 0),
          channels: numberOr(asset.channels, 0),
        }))
    : [];

  const rawTracks: StudioTrack[] = Array.isArray(source.tracks)
    ? source.tracks
        .filter(
          (track): track is StudioTrack =>
            Boolean(track && typeof track === "object" && track.id),
        )
        .map((track, index) => ({
          id: String(track.id),
          name:
            typeof track.name === "string" && track.name.trim()
              ? track.name
              : `Pista ${index + 1}`,
          volume: clampVolume(numberOr(track.volume, 1)),
          muted: Boolean(track.muted),
          solo: Boolean(track.solo),
        }))
    : [];
  const tracks =
    rawTracks.length > 0 ? rawTracks : [defaultStudioTrack("Pista 1")];

  const trackIds = new Set(tracks.map((track) => track.id));
  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
  const clips: StudioClip[] = Array.isArray(source.clips)
    ? source.clips
        .filter(
          (clip): clip is StudioClip =>
            Boolean(
              clip &&
                typeof clip === "object" &&
                clip.id &&
                clip.assetId &&
                clip.trackId &&
                assetMap.has(clip.assetId) &&
                trackIds.has(clip.trackId),
            ),
        )
        .map((clip) =>
          normalizeStudioClip(
            {
              id: String(clip.id),
              assetId: String(clip.assetId),
              trackId: String(clip.trackId),
              startSec: numberOr(clip.startSec, 0),
              trimStartSec: numberOr(clip.trimStartSec, 0),
              trimEndSec: numberOr(
                clip.trimEndSec,
                assetMap.get(clip.assetId)?.durationSec ?? 0,
              ),
              volume: numberOr(clip.volume, 1),
              fadeInSec: numberOr(clip.fadeInSec, 0),
              fadeOutSec: numberOr(clip.fadeOutSec, 0),
              speed: numberOr(clip.speed, 1),
              muted: Boolean(clip.muted),
              fx: clip.fx,
            },
            assetMap.get(clip.assetId),
          ),
        )
    : [];

  const sampleRate =
    source.sampleRate === 44100 || source.sampleRate === 48000
      ? source.sampleRate
      : 48000;

  return {
    version: 1,
    name:
      typeof source.name === "string" && source.name.trim()
        ? source.name
        : fallback.name,
    sampleRate,
    tracks,
    clips,
    assets,
    master: normalizeStudioMaster(source.master),
    updatedAt: numberOr(source.updatedAt, Date.now()),
  };
}

export function makeStudioClip(
  asset: StudioAsset,
  trackId: string,
  startSec: number,
): StudioClip {
  return {
    id: studioUid("clip"),
    assetId: asset.id,
    trackId,
    startSec: Math.max(0, startSec),
    trimStartSec: 0,
    trimEndSec: Math.max(MIN_SOURCE_SPAN, asset.durationSec),
    volume: 1,
    fadeInSec: 0,
    fadeOutSec: 0,
    speed: 1,
    muted: false,
    fx: defaultAudioFx(),
  };
}

export function appendStartForTrack(
  project: StudioProject,
  trackId: string,
): number {
  let end = 0;
  for (const clip of project.clips) {
    if (clip.trackId === trackId) {
      end = Math.max(end, studioClipEnd(clip));
    }
  }
  return end;
}

export function startForTrack(
  project: StudioProject,
  trackId: string,
  atSec: number,
  durationSec: number,
): number {
  const start = Math.max(0, atSec);
  const end = start + Math.max(STUDIO_MIN_CLIP_SEC, durationSec);
  const overlaps = project.clips.some(
    (clip) =>
      clip.trackId === trackId &&
      start < studioClipEnd(clip) - 0.001 &&
      end > clip.startSec + 0.001,
  );
  return overlaps ? appendStartForTrack(project, trackId) : start;
}

export function splitStudioClip(
  project: StudioProject,
  clipId: string,
  timeSec: number,
): { project: StudioProject; secondId: string | null } {
  const clip = findStudioClip(project, clipId);
  if (!clip) {
    return { project, secondId: null };
  }
  const speed = clampSpeed(clip.speed);
  const sourceAtCursor =
    clip.trimStartSec + (timeSec - clip.startSec) * speed;
  const minSpan = Math.max(MIN_SOURCE_SPAN, STUDIO_MIN_CLIP_SEC * speed);
  if (
    sourceAtCursor <= clip.trimStartSec + minSpan ||
    sourceAtCursor >= clip.trimEndSec - minSpan
  ) {
    return { project, secondId: null };
  }
  const left: StudioClip = { ...clip, trimEndSec: sourceAtCursor };
  const right: StudioClip = {
    ...clip,
    id: studioUid("clip"),
    trimStartSec: sourceAtCursor,
    startSec:
      clip.startSec + (sourceAtCursor - clip.trimStartSec) / speed,
    fadeInSec: 0,
  };
  return {
    project: {
      ...project,
      clips: project.clips.flatMap((entry) =>
        entry.id === clipId ? [left, right] : [entry],
      ),
    },
    secondId: right.id,
  };
}

export function nextStudioTrackName(project: StudioProject): string {
  let highest = 0;
  for (const track of project.tracks) {
    const match = /^Pista\s+(\d+)$/i.exec(track.name.trim());
    if (match) {
      highest = Math.max(highest, Number(match[1]));
    }
  }
  return `Pista ${Math.max(highest + 1, project.tracks.length + 1)}`;
}

export function makeStudioTrack(project: StudioProject): StudioTrack {
  return {
    id: studioUid("track"),
    name: nextStudioTrackName(project),
    volume: 1,
    muted: false,
    solo: false,
  };
}

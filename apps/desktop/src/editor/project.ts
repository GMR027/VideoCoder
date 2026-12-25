import { parseAnchor } from "./anchor";
import { parseGraphicAnimations } from "./graphicAnimation";
import type { MediaInfo } from "../types";
import { fileName, newJobId } from "../lib/format";
import {
  defaultStabilization,
  normalizeStabilization,
} from "../lib/stabilization";
import type {
  AudioFileInfo,
  EditorAsset,
  EditorAudioClip,
  EditorAudioEqPreset,
  EditorAudioFx,
  EditorAudioTrack,
  EditorAudioTrackRole,
  EditorChapter,
  EditorChromaKey,
  EditorClip,
  EditorColor,
  EditorColorLook,
  EditorCrop,
  EditorGraphic,
  EditorGraphicKind,
  EditorGraphicShape,
  EditorDucking,
  EditorFit,
  EditorProject,
  EditorSpeedKeyframe,
  ReframeAnalysis,
  EditorSubtitleCue,
  EditorSubtitleTrack,
  EditorTitleClip,
  EditorTransform,
  EditorTransformKeyframe,
  EditorTransition,
  EditorTransitionType,
  EditorVideoTrack,
  EditorVolumeKeyframe,
} from "./types";

import {
  apply as applyMatrix,
  invert as invertMatrix,
  normalizeTrackers,
  sourceToCanvas,
} from "./tracking";

export const PROJECT_SCHEMA_VERSION = 2 as const;
export const PROJECT_PADDING_SEC = 0.25;
export const MIN_TIMELINE_SEC = 12;
export const MIN_CLIP_SEC = 0.5;
export const MIN_TRANSITION_SEC = 0.2;
export const MAX_TRANSITION_SEC = 10;
export const MIN_CLIP_SPEED = 0.25;
export const MAX_CLIP_SPEED = 4;
export const DEFAULT_CLIP_SPEED = 1;
export const SPEED_RAMP_STEPS = 24;
export const DEFAULT_IMAGE_DURATION_SEC = 5;
export const MAX_IMAGE_CLIP_SEC = 3600;
export const TITLE_TRACK_ID = "T1";
export const MIN_TITLE_SEC = 0.2;

export const TRANSITION_OPTIONS: Array<{
  value: EditorTransitionType;
  label: string;
  description: string;
}> = [
  {
    value: "fade",
    label: "Fundido",
    description: "El clip nuevo aparece fundido sobre el anterior.",
  },
  {
    value: "fadeblack",
    label: "Fundido a negro",
    description: "El anterior se apaga, el nuevo entra desde negro.",
  },
  {
    value: "slide-left",
    label: "Deslizar izquierda",
    description: "El clip nuevo entra desde la derecha.",
  },
  {
    value: "slide-right",
    label: "Deslizar derecha",
    description: "El clip nuevo entra desde la izquierda.",
  },
  {
    value: "slide-up",
    label: "Deslizar arriba",
    description: "El clip nuevo entra desde abajo.",
  },
  {
    value: "slide-down",
    label: "Deslizar abajo",
    description: "El clip nuevo entra desde arriba.",
  },
  {
    value: "fadewhite",
    label: "Fundido a blanco",
    description: "El corte pasa por un destello blanco.",
  },
  {
    value: "wipe-left",
    label: "Barrido izquierda",
    description: "El clip nuevo aparece de izquierda a derecha.",
  },
  {
    value: "wipe-right",
    label: "Barrido derecha",
    description: "El clip nuevo aparece de derecha a izquierda.",
  },
  {
    value: "wipe-up",
    label: "Barrido arriba",
    description: "El clip nuevo aparece de abajo hacia arriba.",
  },
  {
    value: "wipe-down",
    label: "Barrido abajo",
    description: "El clip nuevo aparece de arriba hacia abajo.",
  },
  {
    value: "circle",
    label: "Círculo",
    description: "El clip nuevo se abre en círculo desde el centro.",
  },
  {
    value: "zoom",
    label: "Zoom suave",
    description: "El clip nuevo entra con un acercamiento y fundido.",
  },
];

export function defaultAudioFx(): EditorAudioFx {
  return {
    highpassHz: 0,
    denoiseDb: 0,
    denoiseNeural: false,
    compressor: false,
    eqPreset: "flat",
    voiceLeveling: "off",
    deesser: false,
    gateThresholdDb: 0,
  };
}

export function audioFxPreset(kind: "none" | "voice" | "ambient"): EditorAudioFx {
  if (kind === "voice") {
    return {
      highpassHz: 90,
      denoiseDb: 12,
      denoiseNeural: false,
      compressor: true,
      eqPreset: "voice",
      voiceLeveling: "off",
      deesser: true,
      gateThresholdDb: 0,
    };
  }
  if (kind === "ambient") {
    return {
      highpassHz: 60,
      denoiseDb: 6,
      denoiseNeural: false,
      compressor: false,
      eqPreset: "flat",
      voiceLeveling: "off",
      deesser: false,
      gateThresholdDb: 0,
    };
  }
  return defaultAudioFx();
}

export function isAudioFxActive(fx: EditorAudioFx | null | undefined): boolean {
  if (!fx) {
    return false;
  }
  return (
    fx.highpassHz > 0.001 ||
    fx.denoiseDb > 0.001 ||
    Boolean(fx.denoiseNeural) ||
    fx.compressor ||
    fx.eqPreset !== "flat" ||
    (fx.voiceLeveling ?? "off") !== "off" ||
    fx.deesser ||
    fx.gateThresholdDb < -1
  );
}

export function defaultDucking(): EditorDucking {
  return {
    enabled: false,
    reductionDb: 12,
    attackMs: 20,
    releaseMs: 350,
    sensitivity: 0.5,
  };
}

export function defaultAudioTrackRole(): EditorAudioTrackRole {
  return "neutral";
}

export function defaultColor(): EditorColor {
  return {
    brightness: 0,
    contrast: 0,
    saturation: 100,
    temperature: 0,
    tint: 0,
    sharpness: 0,
  };
}

export function normalizeColor(value: unknown): EditorColor {
  const fallback = defaultColor();
  if (!value || typeof value !== "object") {
    return fallback;
  }
  const source = value as Record<string, unknown>;
  return {
    brightness: clamp(numberOr(source.brightness, 0), -100, 100),
    contrast: clamp(numberOr(source.contrast, 0), -100, 100),
    saturation: clamp(numberOr(source.saturation, 100), 0, 200),
    temperature: clamp(numberOr(source.temperature, 0), -100, 100),
    tint: clamp(numberOr(source.tint, 0), -100, 100),
    sharpness: clamp(numberOr(source.sharpness, 0), 0, 100),
  };
}

export function isColorActive(color: EditorColor | null | undefined): boolean {
  if (!color) {
    return false;
  }
  return (
    Math.abs(color.brightness) > 0.001 ||
    Math.abs(color.contrast) > 0.001 ||
    Math.abs(color.saturation - 100) > 0.001 ||
    Math.abs(color.temperature) > 0.001 ||
    Math.abs(color.tint) > 0.001 ||
    Math.abs(color.sharpness) > 0.001
  );
}

export const BUILTIN_COLOR_LOOKS: Array<{
  id: string;
  name: string;
  color: EditorColor;
}> = [
  {
    id: "cine",
    name: "Cine",
    color: {
      brightness: -2,
      contrast: 12,
      saturation: 92,
      temperature: 6,
      tint: 2,
      sharpness: 8,
    },
  },
  {
    id: "vivido",
    name: "Vívido",
    color: {
      brightness: 2,
      contrast: 8,
      saturation: 130,
      temperature: 4,
      tint: 0,
      sharpness: 15,
    },
  },
  {
    id: "calido",
    name: "Cálido",
    color: {
      brightness: 3,
      contrast: 4,
      saturation: 106,
      temperature: 28,
      tint: 4,
      sharpness: 0,
    },
  },
  {
    id: "frio",
    name: "Frío",
    color: {
      brightness: 0,
      contrast: 5,
      saturation: 96,
      temperature: -28,
      tint: -4,
      sharpness: 0,
    },
  },
  {
    id: "bn",
    name: "Blanco y negro",
    color: {
      brightness: 0,
      contrast: 14,
      saturation: 0,
      temperature: 0,
      tint: 0,
      sharpness: 10,
    },
  },
  {
    id: "suave",
    name: "Suave",
    color: {
      brightness: 3,
      contrast: -8,
      saturation: 94,
      temperature: 3,
      tint: 0,
      sharpness: 0,
    },
  },
  {
    id: "dramatico",
    name: "Dramático",
    color: {
      brightness: -5,
      contrast: 26,
      saturation: 88,
      temperature: -4,
      tint: 0,
      sharpness: 16,
    },
  },
  {
    id: "vintage",
    name: "Vintage",
    color: {
      brightness: 4,
      contrast: -4,
      saturation: 72,
      temperature: 30,
      tint: 10,
      sharpness: 0,
    },
  },
  {
    id: "neon",
    name: "Neón",
    color: {
      brightness: 2,
      contrast: 18,
      saturation: 158,
      temperature: -16,
      tint: 26,
      sharpness: 22,
    },
  },
  {
    id: "atardecer",
    name: "Atardecer",
    color: {
      brightness: 5,
      contrast: 8,
      saturation: 122,
      temperature: 38,
      tint: 14,
      sharpness: 4,
    },
  },
  {
    id: "oceano",
    name: "Océano",
    color: {
      brightness: -1,
      contrast: 12,
      saturation: 112,
      temperature: -34,
      tint: -10,
      sharpness: 10,
    },
  },
];

function parseColorLooks(value: unknown): EditorColorLook[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const looks: EditorColorLook[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    if (typeof source.name !== "string" || !source.name.trim()) {
      continue;
    }
    looks.push({
      id: typeof source.id === "string" && source.id ? source.id : uid("look"),
      name: source.name.trim().slice(0, 40),
      color: normalizeColor(source.color),
      lutPath:
        typeof source.lutPath === "string" && source.lutPath.trim()
          ? source.lutPath
          : null,
      lutIntensity: clamp(numberOr(source.lutIntensity, 100), 0, 100),
    });
  }
  return looks.slice(0, 30);
}

export function defaultChromaKey(): EditorChromaKey {
  return {
    enabled: false,
    auto: false,
    color: "#00ff00",
    similarity: 0.25,
    blend: 0.15,
    spill: 0,
  };
}

export function normalizeChromaKey(value: unknown): EditorChromaKey {
  const fallback = defaultChromaKey();
  if (!value || typeof value !== "object") {
    return fallback;
  }
  const source = value as Record<string, unknown>;
  const rawColor = typeof source.color === "string" ? source.color.trim() : "";
  const color = /^#[0-9a-f]{6}$/i.test(rawColor)
    ? rawColor
    : rawColor.length === 7 && rawColor.startsWith("#")
      ? rawColor
      : fallback.color;
  return {
    enabled: Boolean(source.enabled),
    auto: Boolean(source.auto),
    color,
    similarity: clamp(numberOr(source.similarity, fallback.similarity), 0.01, 1),
    blend: clamp(numberOr(source.blend, fallback.blend), 0, 1),
    spill: clamp(numberOr(source.spill, fallback.spill), 0, 1),
  };
}

const GRAPHIC_COLOR_RE = /^#[0-9a-f]{6}$/i;

function graphicColor(value: unknown, fallback: string): string {
  return typeof value === "string" && GRAPHIC_COLOR_RE.test(value)
    ? value
    : fallback;
}

function graphicDefaultsForKind(
  kind: EditorGraphicKind,
  startSec: number,
): EditorGraphic {
  const start = Math.max(0, startSec);
  const base: EditorGraphic = {
    id: uid("graphic"),
    kind,
    startSec: start,
    endSec: start + 3,
    x: 0.08,
    y: 0.72,
    width: 0.24,
    height: 0.1,
    opacity: 1,
    rotation: 0,
    assetPath: null,
    shape: "rect",
    color: "#d8d3c8",
    color2: "#111315",
    textColor: "#ffffff",
    text: "",
    subtitle: "",
    fontSize: 44,
    backgroundOpacity: 0.75,
    bold: true,
    fadeInSec: 0.2,
    fadeOutSec: 0.2,
  };
  if (kind === "sticker") {
    Object.assign(base, {
      x: 0.74,
      y: 0.08,
      width: 0.2,
      height: 0.22,
      color: "#ffd24a",
      fadeInSec: 0.15,
      fadeOutSec: 0.15,
    });
  } else if (kind === "shape") {
    Object.assign(base, {
      x: 0.08,
      y: 0.78,
      width: 0.24,
      height: 0.08,
      color: "#d8d3c8",
    });
  } else if (kind === "lowerThird") {
    Object.assign(base, {
      x: 0.06,
      y: 0.72,
      width: 0.5,
      height: 0.19,
      color: "#d8d3c8",
      color2: "#111315",
      text: "Nombre Apellido",
      subtitle: "Cargo o descripción",
      fontSize: 42,
      backgroundOpacity: 0.78,
    });
  } else if (kind === "progress") {
    Object.assign(base, {
      x: 0.1,
      y: 0.9,
      width: 0.8,
      height: 0.018,
      color: "#8ee6c8",
      color2: "#ffffff",
      backgroundOpacity: 0.35,
      fadeInSec: 0,
      fadeOutSec: 0,
    });
  }
  return base;
}

export function defaultGraphic(
  kind: EditorGraphicKind,
  startSec: number,
  extras: Partial<EditorGraphic> = {},
): EditorGraphic {
  const base = graphicDefaultsForKind(kind, startSec);
  return normalizeGraphic({ ...base, ...extras }, 3600)!;
}

export function normalizeGraphic(
  value: unknown,
  durationSec: number,
): EditorGraphic | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const source = value as Record<string, unknown>;
  const kind: EditorGraphicKind =
    source.kind === "sticker" ||
    source.kind === "shape" ||
    source.kind === "lowerThird" ||
    source.kind === "progress"
      ? source.kind
      : "sticker";
  const shape: EditorGraphicShape =
    source.shape === "circle" || source.shape === "line" || source.shape === "rect"
      ? source.shape
      : "rect";
  const total = Math.max(0.1, durationSec);
  const start = clamp(numberOr(source.startSec, 0), 0, total);
  const end = clamp(numberOr(source.endSec, start + 3), start + 0.05, Math.max(total, start + 0.05));
  const fallback = graphicDefaultsForKind(kind, start);
  return {
    id:
      typeof source.id === "string" && source.id
        ? source.id
        : uid("graphic"),
    kind,
    startSec: start,
    endSec: end,
    x: clamp(numberOr(source.x, fallback.x), -1, 2),
    y: clamp(numberOr(source.y, fallback.y), -1, 2),
    width: clamp(numberOr(source.width, fallback.width), 0.005, 2),
    height: clamp(numberOr(source.height, fallback.height), 0.005, 2),
    opacity: clamp(numberOr(source.opacity, 1), 0, 1),
    rotation: clamp(numberOr(source.rotation, 0), -180, 180),
    assetPath:
      typeof source.assetPath === "string" && source.assetPath.trim()
        ? source.assetPath
        : null,
    shape,
    color: graphicColor(source.color, fallback.color),
    color2: graphicColor(source.color2, fallback.color2),
    textColor: graphicColor(source.textColor, fallback.textColor),
    text: typeof source.text === "string" ? source.text.slice(0, 160) : fallback.text,
    subtitle:
      typeof source.subtitle === "string"
        ? source.subtitle.slice(0, 160)
        : fallback.subtitle,
    fontSize: clamp(numberOr(source.fontSize, fallback.fontSize), 8, 200),
    backgroundOpacity: clamp(
      numberOr(source.backgroundOpacity, fallback.backgroundOpacity),
      0,
      1,
    ),
    bold: source.bold !== false,
    fadeInSec: clamp(numberOr(source.fadeInSec, fallback.fadeInSec), 0, end - start),
    fadeOutSec: clamp(numberOr(source.fadeOutSec, fallback.fadeOutSec), 0, end - start),
    anchor: parseAnchor(source.anchor),
    animations: parseGraphicAnimations(source.animations),
  };
}

export function parseGraphics(value: unknown): EditorGraphic[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const graphics: EditorGraphic[] = [];
  for (const entry of value) {
    const parsed = normalizeGraphic(entry, 3600);
    if (parsed) {
      graphics.push(parsed);
    }
  }
  return graphics;
}

export function isGraphicActive(
  graphic: EditorGraphic,
  time: number,
): boolean {
  return time >= graphic.startSec && time < graphic.endSec;
}

export function graphicFadeFactor(
  graphic: EditorGraphic,
  time: number,
): number {
  const duration = Math.max(0.01, graphic.endSec - graphic.startSec);
  const elapsed = Math.max(0, time - graphic.startSec);
  return fadeFactorAt(
    elapsed,
    duration,
    graphic.fadeInSec,
    graphic.fadeOutSec,
  );
}

export function graphicProgress(graphic: EditorGraphic, time: number): number {
  const duration = Math.max(0.01, graphic.endSec - graphic.startSec);
  return clamp((time - graphic.startSec) / duration, 0, 1);
}

export function graphicDisplayName(graphic: EditorGraphic): string {
  if (graphic.kind === "sticker") {
    const name = graphic.assetPath?.split("/").pop();
    return name ? name.replace(/\.(svg|png|webp|jpe?g)$/i, "") : "Sticker";
  }
  if (graphic.kind === "lowerThird") {
    return graphic.text.trim() || "Título inferior";
  }
  if (graphic.kind === "shape") {
    return graphic.shape === "circle"
      ? "Círculo"
      : graphic.shape === "line"
        ? "Línea"
        : "Rectángulo";
  }
  return "Barra de progreso";
}

export function defaultCrop(): EditorCrop {
  return { left: 0, top: 0, right: 0, bottom: 0 };
}

export function normalizeCrop(value: unknown): EditorCrop {
  if (!value || typeof value !== "object") {
    return defaultCrop();
  }
  const source = value as Record<string, unknown>;
  const clean = (input: unknown) => clamp(numberOr(input, 0), 0, 0.45);
  let left = clean(source.left);
  let top = clean(source.top);
  let right = clean(source.right);
  let bottom = clean(source.bottom);
  if (left + right > 0.85) {
    const scale = 0.85 / (left + right);
    left *= scale;
    right *= scale;
  }
  if (top + bottom > 0.85) {
    const scale = 0.85 / (top + bottom);
    top *= scale;
    bottom *= scale;
  }
  return { left, top, right, bottom };
}

export function normalizeRotation(
  value: unknown,
): 0 | 90 | 180 | 270 {
  const raw = numberOr(value, 0);
  const normalized = ((Math.round(raw / 90) * 90) % 360 + 360) % 360;
  if (normalized === 90) return 90;
  if (normalized === 180) return 180;
  if (normalized === 270) return 270;
  return 0;
}

/** Igual que en la exportación (`editor.rs`). */
const MAX_TRANSFORM_KEYFRAMES = 240;

export function normalizeTransformKeyframes(
  value: unknown,
  duration: number,
): EditorTransformKeyframe[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const total = Math.max(0.01, duration);
  const byTime = new Map<number, EditorTransformKeyframe>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    const timeSec = clamp(numberOr(source.timeSec, 0), 0, total);
    const key = Math.round(timeSec * 1000) / 1000;
    byTime.set(key, {
      timeSec: key,
      x: clamp(numberOr(source.x, 0), -10, 10),
      y: clamp(numberOr(source.y, 0), -10, 10),
      width: clamp(numberOr(source.width, 1), 0.02, 10),
      height: clamp(numberOr(source.height, 1), 0.02, 10),
      opacity: clamp(numberOr(source.opacity, 1), 0, 1),
    });
  }
  return [...byTime.values()]
    .sort((left, right) => left.timeSec - right.timeSec)
    .slice(0, MAX_TRANSFORM_KEYFRAMES);
}

export function transformAtClipTime(
  clip: EditorClip,
  elapsedSec: number,
): EditorTransform {
  const keyframes = clip.transformKeyframes ?? [];
  if (keyframes.length === 0) {
    return { ...clip.transform };
  }
  const points = [...keyframes].sort(
    (left, right) => left.timeSec - right.timeSec,
  );
  const duration = Math.max(0.01, clipDuration(clip));
  const time = Math.max(0, Math.min(duration, elapsedSec));
  const toTransform = (point: EditorTransformKeyframe): EditorTransform => ({
    x: point.x,
    y: point.y,
    width: point.width,
    height: point.height,
    opacity: point.opacity,
  });
  if (time <= points[0].timeSec) {
    return toTransform(points[0]);
  }
  const last = points[points.length - 1];
  if (time >= last.timeSec) {
    return toTransform(last);
  }
  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index];
    const right = points[index + 1];
    if (time <= right.timeSec) {
      const span = Math.max(0.0001, right.timeSec - left.timeSec);
      const mix = (time - left.timeSec) / span;
      return {
        x: left.x + (right.x - left.x) * mix,
        y: left.y + (right.y - left.y) * mix,
        width: left.width + (right.width - left.width) * mix,
        height: left.height + (right.height - left.height) * mix,
        opacity: clamp(
          left.opacity + (right.opacity - left.opacity) * mix,
          0,
          1,
        ),
      };
    }
  }
  return toTransform(last);
}

export function upsertTransformKeyframe(
  keyframes: EditorTransformKeyframe[],
  timeSec: number,
  transform: EditorTransform,
  thresholdSec = 0.12,
): EditorTransformKeyframe[] {
  const points = [...keyframes].sort(
    (left, right) => left.timeSec - right.timeSec,
  );
  const time = Math.max(0, timeSec);
  let nearestIndex = -1;
  let nearestDistance = thresholdSec;
  for (let index = 0; index < points.length; index += 1) {
    const distance = Math.abs(points[index].timeSec - time);
    if (distance <= nearestDistance) {
      nearestDistance = distance;
      nearestIndex = index;
    }
  }
  const keyframeTime =
    nearestIndex >= 0 ? points[nearestIndex].timeSec : Math.round(time * 1000) / 1000;
  const next: EditorTransformKeyframe = {
    timeSec: keyframeTime,
    x: clamp(transform.x, -10, 10),
    y: clamp(transform.y, -10, 10),
    width: clamp(transform.width, 0.02, 10),
    height: clamp(transform.height, 0.02, 10),
    opacity: clamp(transform.opacity, 0, 1),
  };
  const filtered = points.filter(
    (point, index) => index !== nearestIndex && Math.abs(point.timeSec - keyframeTime) > 0.01,
  );
  return [...filtered, next].sort((left, right) => left.timeSec - right.timeSec);
}

export function sliceTransformKeyframes(
  keyframes: EditorTransformKeyframe[],
  leftCutSec: number,
  rightCutSec: number,
  originalDurationSec: number,
  newDurationSec: number,
): EditorTransformKeyframe[] {
  if (!keyframes || keyframes.length === 0) {
    return [];
  }
  const total = Math.max(0.01, originalDurationSec);
  const left = Math.max(0, Math.min(total, leftCutSec));
  const right = Math.max(left, Math.min(total, total - rightCutSec));
  const newDuration = Math.max(0.01, newDurationSec);
  const sample = (time: number): EditorTransform => {
    const points = [...keyframes].sort(
      (a, b) => a.timeSec - b.timeSec,
    );
    if (time <= points[0].timeSec) {
      const point = points[0];
      return {
        x: point.x, y: point.y, width: point.width, height: point.height, opacity: point.opacity,
      };
    }
    const last = points[points.length - 1];
    if (time >= last.timeSec) {
      return { x: last.x, y: last.y, width: last.width, height: last.height, opacity: last.opacity };
    }
    for (let index = 0; index < points.length - 1; index += 1) {
      const a = points[index];
      const b = points[index + 1];
      if (time <= b.timeSec) {
        const span = Math.max(0.0001, b.timeSec - a.timeSec);
        const mix = (time - a.timeSec) / span;
        return {
          x: a.x + (b.x - a.x) * mix,
          y: a.y + (b.y - a.y) * mix,
          width: a.width + (b.width - a.width) * mix,
          height: a.height + (b.height - a.height) * mix,
          opacity: clamp(a.opacity + (b.opacity - a.opacity) * mix, 0, 1),
        };
      }
    }
    return { x: last.x, y: last.y, width: last.width, height: last.height, opacity: last.opacity };
  };
  const start = sample(left);
  const end = sample(right);
  const middle = keyframes
    .filter(
      (point) => point.timeSec > left + 0.0005 && point.timeSec < right - 0.0005,
    )
    .map((point) => ({
      ...point,
      timeSec: point.timeSec - left,
    }));
  return normalizeTransformKeyframes(
    [
      { timeSec: 0, ...start },
      ...middle,
      { timeSec: newDuration, ...end },
    ],
    newDuration,
  );
}

export type KenBurnsPreset =
  | "zoom-in"
  | "zoom-out"
  | "pan-left"
  | "pan-right"
  | "zoom-pan";

export function makeKenBurnsKeyframes(
  base: EditorTransform,
  durationSec: number,
  preset: KenBurnsPreset,
): EditorTransformKeyframe[] {
  const duration = Math.max(0.1, durationSec);
  const width = clamp(base.width, 0.02, 8);
  const height = clamp(base.height, 0.02, 8);
  const centerX = base.x + width / 2;
  const centerY = base.y + height / 2;
  const zoomedWidth = Math.min(10, width * 1.2);
  const zoomedHeight = Math.min(10, height * 1.2);
  const centered = (w: number, h: number): EditorTransform => ({
    x: centerX - w / 2,
    y: centerY - h / 2,
    width: w,
    height: h,
    opacity: base.opacity,
  });
  const baseFrame: EditorTransformKeyframe = {
    timeSec: 0,
    x: base.x,
    y: base.y,
    width: base.width,
    height: base.height,
    opacity: base.opacity,
  };
  const frameAt = (
    timeSec: number,
    transform: EditorTransform,
  ): EditorTransformKeyframe => ({
    timeSec,
    ...transform,
  });
  if (preset === "zoom-in") {
    return [
      baseFrame,
      frameAt(duration, centered(zoomedWidth, zoomedHeight)),
    ];
  }
  if (preset === "zoom-out") {
    return [
      frameAt(0, centered(zoomedWidth, zoomedHeight)),
      frameAt(duration, base),
    ];
  }
  const zoomedCentered = centered(zoomedWidth, zoomedHeight);
  const slackX = Math.max(0, zoomedWidth - width);
  const slackY = Math.max(0, zoomedHeight - height);
  if (preset === "pan-left" || preset === "pan-right") {
    const leftX = base.x;
    const rightX = Math.min(leftX, base.x - slackX);
    const startX = preset === "pan-right" ? leftX : rightX;
    const endX = preset === "pan-right" ? rightX : leftX;
    return [
      frameAt(0, { ...zoomedCentered, x: startX, y: base.y - slackY / 2 }),
      frameAt(duration, { ...zoomedCentered, x: endX, y: base.y - slackY / 2 }),
    ];
  }
  const endWidth = Math.min(10, width * 1.28);
  const endHeight = Math.min(10, height * 1.28);
  return [
    frameAt(0, { ...zoomedCentered, x: base.x, y: base.y - slackY / 2 }),
    frameAt(duration, {
      x: centerX - endWidth / 2 - slackX * 0.35,
      y: centerY - endHeight / 2,
      width: endWidth,
      height: endHeight,
      opacity: base.opacity,
    }),
  ];
}

/** Lienzo que ocuparía el clip encajado y zoom que hace falta para llenarlo. */
function reframeLayout(
  clip: EditorClip,
  asset: EditorAsset,
  canvas: EditorProject["canvas"],
) {
  const matrix = sourceToCanvas(
    { ...clip, crop: clip.crop ?? defaultCrop(), fit: "fit" },
    asset,
    canvas,
    { x: 0, y: 0, width: 1, height: 1, opacity: 1 },
    true,
  );
  const crop = clip.crop ?? defaultCrop();
  const [ax, ay] = applyMatrix(matrix, [crop.left, crop.top]);
  const [bx, by] = applyMatrix(matrix, [1 - crop.right, 1 - crop.bottom]);
  const box = {
    left: Math.min(ax, bx),
    right: Math.max(ax, bx),
    top: Math.min(ay, by),
    bottom: Math.max(ay, by),
  };
  const scale = clamp(
    Math.max(1 / (box.right - box.left), 1 / (box.bottom - box.top)),
    1,
    10,
  );
  return { matrix, box, scale };
}

/** Parte de la imagen original que cabe en el lienzo, por eje. */
export function reframeView(
  clip: EditorClip,
  asset: EditorAsset,
  canvas: EditorProject["canvas"],
): { x: number; y: number } | null {
  if (canvas.width <= 0 || asset.width <= 0 || asset.height <= 0) {
    return null;
  }
  const { matrix, scale } = reframeLayout(clip, asset, canvas);
  const inverse = invertMatrix(matrix);
  if (!inverse) {
    return null;
  }
  return {
    x: Math.min(1, (Math.abs(inverse[0]) + Math.abs(inverse[1])) / scale),
    y: Math.min(1, (Math.abs(inverse[3]) + Math.abs(inverse[4])) / scale),
  };
}

export function autoReframeForBaseClip(
  clip: EditorClip,
  asset: EditorAsset,
  canvas: EditorProject["canvas"],
  analysis: ReframeAnalysis,
): {
  fit: EditorFit;
  transform: EditorTransform;
  transformKeyframes: EditorTransformKeyframe[];
} | null {
  const { samples } = analysis;
  if (samples.length === 0) {
    return null;
  }
  const { matrix, box, scale } = reframeLayout(clip, asset, canvas);
  const duration = Math.max(0.1, clipDuration(clip));
  const elapsedAt = (timeSec: number) =>
    Math.min(
      duration,
      clip.speedKeyframes.length > 0
        ? sourceOffsetToTimelineElapsed(clip, timeSec)
        : timeSec / clampSpeed(clip.speed),
    );
  const keyframes = samples.map((sample, index): EditorTransformKeyframe => {
    const [x, y] = applyMatrix(matrix, [sample.centerX, sample.centerY]);
    // Justo antes de un corte se mantiene el encuadre de la toma que acaba.
    const next = samples[index + 1];
    return {
      timeSec: next?.cut
        ? Math.max(0, elapsedAt(next.timeSec) - 0.002)
        : elapsedAt(sample.timeSec),
      // Centrado en el sujeto sin dejar ver el fondo del lienzo.
      x: clamp(0.5 - x * scale, 1 - box.right * scale, -box.left * scale),
      y: clamp(0.5 - y * scale, 1 - box.bottom * scale, -box.top * scale),
      width: scale,
      height: scale,
      opacity: 1,
    };
  });
  return {
    fit: "fit",
    transform: {
      x: 0.5 - scale / 2,
      y: 0.5 - scale / 2,
      width: scale,
      height: scale,
      opacity: 1,
    },
    transformKeyframes: normalizeTransformKeyframes(keyframes, duration),
  };
}

export function clampVolume(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function clampFadePair(
  fadeInSec: number,
  fadeOutSec: number,
  duration: number,
): { fadeInSec: number; fadeOutSec: number } {
  const total = Math.max(0, duration);
  let fadeIn = Math.max(
    0,
    Math.min(total, Number.isFinite(fadeInSec) ? fadeInSec : 0),
  );
  let fadeOut = Math.max(
    0,
    Math.min(total, Number.isFinite(fadeOutSec) ? fadeOutSec : 0),
  );
  if (fadeIn + fadeOut > total && fadeIn + fadeOut > 0.0001) {
    const scale = total / (fadeIn + fadeOut);
    fadeIn *= scale;
    fadeOut *= scale;
  }
  return { fadeInSec: fadeIn, fadeOutSec: fadeOut };
}

export function clampSpeed(value: number): number {
  const speed = Number.isFinite(value) ? value : DEFAULT_CLIP_SPEED;
  return Math.max(MIN_CLIP_SPEED, Math.min(MAX_CLIP_SPEED, speed));
}

export function normalizeSpeedKeyframes(
  value: unknown,
): EditorSpeedKeyframe[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const byProgress = new Map<number, EditorSpeedKeyframe>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    const progress = Math.max(
      0,
      Math.min(1, numberOr(source.progress, 0)),
    );
    const key = Math.round(progress * 1000) / 1000;
    byProgress.set(key, {
      progress: key,
      speed: clampSpeed(numberOr(source.speed, DEFAULT_CLIP_SPEED)),
    });
  }
  return [...byProgress.values()]
    .sort((left, right) => left.progress - right.progress)
    .slice(0, 32);
}

export function speedCurveAt(
  keyframes: EditorSpeedKeyframe[],
  baseSpeed: number,
  progress: number,
): number {
  if (keyframes.length === 0) {
    return clampSpeed(baseSpeed);
  }
  const points = [...keyframes].sort(
    (left, right) => left.progress - right.progress,
  );
  const value = Math.max(0, Math.min(1, progress));
  if (value <= points[0].progress) {
    return clampSpeed(points[0].speed);
  }
  const last = points[points.length - 1];
  if (value >= last.progress) {
    return clampSpeed(last.speed);
  }
  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index];
    const right = points[index + 1];
    if (value <= right.progress) {
      const span = Math.max(0.0001, right.progress - left.progress);
      const mix = (value - left.progress) / span;
      return clampSpeed(left.speed + (right.speed - left.speed) * mix);
    }
  }
  return clampSpeed(last.speed);
}

export const SPEED_RAMP_PRESETS: Array<{
  id: string;
  label: string;
  keyframes: EditorSpeedKeyframe[];
}> = [
  {
    id: "fast-slow",
    label: "Rápido → lento",
    keyframes: [
      { progress: 0, speed: 2 },
      { progress: 1, speed: 0.5 },
    ],
  },
  {
    id: "slow-fast",
    label: "Lento → rápido",
    keyframes: [
      { progress: 0, speed: 0.5 },
      { progress: 1, speed: 2 },
    ],
  },
  {
    id: "fast-slow-fast",
    label: "Rápido → lento → rápido",
    keyframes: [
      { progress: 0, speed: 2 },
      { progress: 0.5, speed: 0.5 },
      { progress: 1, speed: 2 },
    ],
  },
  {
    id: "slow-fast-slow",
    label: "Lento → rápido → lento",
    keyframes: [
      { progress: 0, speed: 0.5 },
      { progress: 0.5, speed: 2 },
      { progress: 1, speed: 0.5 },
    ],
  },
];

export function sliceSpeedKeyframes(
  keyframes: EditorSpeedKeyframe[],
  startProgress: number,
  endProgress: number,
  baseSpeed: number,
): EditorSpeedKeyframe[] {
  if (keyframes.length === 0 || endProgress - startProgress < 0.0005) {
    return [];
  }
  const start = Math.max(0, Math.min(1, startProgress));
  const end = Math.max(start, Math.min(1, endProgress));
  const span = Math.max(0.0001, end - start);
  const points: EditorSpeedKeyframe[] = [
    { progress: 0, speed: speedCurveAt(keyframes, baseSpeed, start) },
    ...keyframes
      .filter(
        (point) =>
          point.progress > start + 0.0005 && point.progress < end - 0.0005,
      )
      .map((point) => ({
        progress: (point.progress - start) / span,
        speed: clampSpeed(point.speed),
      })),
    { progress: 1, speed: speedCurveAt(keyframes, baseSpeed, end) },
  ];
  return normalizeSpeedKeyframes(points);
}

export function normalizeClipTiming(clip: EditorClip): EditorClip {
  const speed = clampSpeed(clip.speed);
  const speedKeyframes = normalizeSpeedKeyframes(clip.speedKeyframes);
  const timed: EditorClip = {
    ...clip,
    speed,
    speedKeyframes,
    crop: normalizeCrop(clip.crop),
    flipH: Boolean(clip.flipH),
    flipV: Boolean(clip.flipV),
    rotation: normalizeRotation(clip.rotation),
    transformKeyframes: Array.isArray(clip.transformKeyframes)
      ? clip.transformKeyframes
      : [],
    color: normalizeColor(clip.color),
    chromaKey: normalizeChromaKey(clip.chromaKey),
    lutPath:
      typeof clip.lutPath === "string" && clip.lutPath.trim()
        ? clip.lutPath
        : null,
    lutIntensity: clamp(numberOr(clip.lutIntensity, 100), 0, 100),
    stabilization: normalizeStabilization(
      clip.stabilization ?? defaultStabilization(),
    ),
    trackers: Array.isArray(clip.trackers) ? clip.trackers : [],
  };
  const duration = Math.max(0.01, clipDuration(timed));
  const videoFades = clampFadePair(
    timed.videoFadeInSec,
    timed.videoFadeOutSec,
    duration,
  );
  const audioFades = clampFadePair(
    timed.audioFadeInSec,
    timed.audioFadeOutSec,
    duration,
  );
  return {
    ...timed,
    transformKeyframes: normalizeTransformKeyframes(
      timed.transformKeyframes,
      duration,
    ),
    videoFadeInSec: videoFades.fadeInSec,
    videoFadeOutSec: videoFades.fadeOutSec,
    audioFadeInSec: audioFades.fadeInSec,
    audioFadeOutSec: audioFades.fadeOutSec,
    volumeKeyframes: normalizeVolumeKeyframes(
      timed.volumeKeyframes,
      duration,
    ),
  };
}

export function normalizeAudioClipTiming(
  clip: EditorAudioClip,
): EditorAudioClip {
  const timed: EditorAudioClip = { ...clip, speed: clampSpeed(clip.speed) };
  const duration = Math.max(0.01, audioClipDuration(timed));
  const fades = clampFadePair(timed.fadeInSec, timed.fadeOutSec, duration);
  return {
    ...timed,
    fadeInSec: fades.fadeInSec,
    fadeOutSec: fades.fadeOutSec,
    volumeKeyframes: normalizeVolumeKeyframes(
      timed.volumeKeyframes,
      duration,
    ),
  };
}

export function fadeFactorAt(
  elapsed: number,
  duration: number,
  fadeInSec: number,
  fadeOutSec: number,
): number {
  const total = Math.max(0.0001, duration);
  const time = Math.max(0, Math.min(total, elapsed));
  const fadeIn =
    fadeInSec > 0.001 ? Math.max(0, Math.min(1, time / fadeInSec)) : 1;
  const fadeOut =
    fadeOutSec > 0.001
      ? Math.max(0, Math.min(1, (total - time) / fadeOutSec))
      : 1;
  return Math.min(fadeIn, fadeOut);
}

export function keyframeVolumeAt(
  keyframes: EditorVolumeKeyframe[] | null | undefined,
  elapsed: number,
  duration: number,
): number {
  if (!keyframes || keyframes.length === 0) {
    return 1;
  }
  const sorted = [...keyframes].sort((left, right) => left.timeSec - right.timeSec);
  const time = Math.max(0, Math.min(duration, elapsed));
  if (time <= sorted[0].timeSec) {
    return clampVolume(sorted[0].volume);
  }
  const last = sorted[sorted.length - 1];
  if (time >= last.timeSec) {
    return clampVolume(last.volume);
  }
  for (let index = 0; index < sorted.length - 1; index += 1) {
    const left = sorted[index];
    const right = sorted[index + 1];
    if (time <= right.timeSec) {
      const span = Math.max(0.0001, right.timeSec - left.timeSec);
      const mix = (time - left.timeSec) / span;
      return clampVolume(left.volume + (right.volume - left.volume) * mix);
    }
  }
  return clampVolume(last.volume);
}

export function imageFadeFactor(
  clip: EditorClip,
  elapsed: number,
  duration: number,
): number {
  return fadeFactorAt(
    elapsed,
    duration,
    clip.videoFadeInSec,
    clip.videoFadeOutSec,
  );
}

export function videoClipAudioGainAt(
  clip: EditorClip,
  elapsed: number,
  duration: number,
): number {
  return (
    clampVolume(clip.volume) *
    fadeFactorAt(elapsed, duration, clip.audioFadeInSec, clip.audioFadeOutSec) *
    keyframeVolumeAt(clip.volumeKeyframes, elapsed, duration)
  );
}

export function audioClipGainAt(
  clip: EditorAudioClip,
  trackVolume: number,
  elapsed: number,
  duration: number,
): number {
  return (
    clampVolume(clip.volume) *
    clampVolume(trackVolume) *
    fadeFactorAt(elapsed, duration, clip.fadeInSec, clip.fadeOutSec) *
    keyframeVolumeAt(clip.volumeKeyframes, elapsed, duration)
  );
}

export function normalizeVolumeKeyframes(
  value: unknown,
  duration: number,
): EditorVolumeKeyframe[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const total = Math.max(0.01, duration);
  const byTime = new Map<number, EditorVolumeKeyframe>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    const timeSec = Math.max(
      0,
      Math.min(total, numberOr(source.timeSec, 0)),
    );
    const key = Math.round(timeSec * 1000) / 1000;
    byTime.set(key, {
      timeSec: key,
      volume: clampVolume(numberOr(source.volume, 1)),
    });
  }
  return [...byTime.values()]
    .sort((left, right) => left.timeSec - right.timeSec)
    .slice(0, 64);
}

export function transitionLabel(
  type: EditorTransitionType | null | undefined,
): string {
  return (
    TRANSITION_OPTIONS.find((option) => option.value === type)?.label ??
    "Sin transición"
  );
}

export function uid(prefix: string): string {
  return `${prefix}-${newJobId()}`;
}

export const DEFAULT_PROJECT_NAME = "Proyecto sin título";

export function createDefaultProject(): EditorProject {
  return {
    version: PROJECT_SCHEMA_VERSION,
    name: DEFAULT_PROJECT_NAME,
    canvas: { width: 1920, height: 1080, fps: 30, auto: true },
    videoTracks: [
      {
        id: "V1",
        name: "V1",
        hidden: false,
        muted: false,
        locked: false,
        opacity: 1,
      },
      {
        id: "V2",
        name: "V2",
        hidden: false,
        muted: false,
        locked: false,
        opacity: 1,
      },
    ],
    clips: [],
    assets: [],
    audioTracks: [
      {
        id: "A1",
        name: "A1",
        volume: 1,
        muted: false,
        role: defaultAudioTrackRole(),
        ducking: defaultDucking(),
      },
      {
        id: "A2",
        name: "A2",
        volume: 1,
        muted: false,
        role: defaultAudioTrackRole(),
        ducking: defaultDucking(),
      },
    ] satisfies EditorAudioTrack[],
    audioClips: [],
    titles: [],
    graphics: [],
    colorLooks: [],
    chapters: [],
    subtitles: [],
    updatedAt: Date.now(),
  };
}

export function assetFromMedia(media: MediaInfo): EditorAsset {
  return {
    id: uid("asset"),
    kind: "video",
    path: media.path,
    name: fileName(media.path),
    durationSec: media.durationSec,
    width: media.displayWidth || media.video.width,
    height: media.displayHeight || media.video.height,
    fps: media.video.fps || 30,
    hasAudio: Boolean(media.audio),
    isHdr: media.isHdr,
    animated: false,
    videoCodec: media.video.codec,
  };
}

export function imageAssetFromMedia(media: MediaInfo): EditorAsset {
  const pixFmt = media.video.pixFmt.toLowerCase();
  const extension = media.path.split(".").pop()?.toLowerCase() ?? "";
  const codec = (media.video.codec || "").toLowerCase();
  const isAnimated =
    extension === "gif" ||
    extension === "apng" ||
    codec === "gif" ||
    codec === "apng" ||
    codec === "webp_anim" ||
    (extension === "webp" && (media.video.nbFrames ?? 0) > 1);
  const hasAlpha =
    isAnimated ||
    /(^|[^a-z])(rgba|bgra|argb|abgr|yuva|ya\d|gbrap)/.test(pixFmt) ||
    pixFmt === "pal8" ||
    extension === "png" ||
    extension === "webp" ||
    extension === "gif" ||
    extension === "apng";

  return {
    id: uid(isAnimated ? "anim" : "image"),
    kind: "image",
    path: media.path,
    name: fileName(media.path),
    durationSec: isAnimated
      ? media.durationSec > 0
        ? Math.max(0.5, media.durationSec)
        : DEFAULT_IMAGE_DURATION_SEC
      : DEFAULT_IMAGE_DURATION_SEC,
    width: media.displayWidth || media.video.width,
    height: media.displayHeight || media.video.height,
    fps: isAnimated ? (media.video.fps > 0 ? media.video.fps : 12) : 0,
    hasAudio: false,
    isHdr: false,
    animated: isAnimated,
    videoCodec: media.video.codec,
    hasAlpha,
  };
}

export function audioAssetFromFile(info: AudioFileInfo): EditorAsset {
  return {
    id: uid("audio"),
    kind: "audio",
    path: info.path,
    name: fileName(info.path),
    durationSec: info.durationSec,
    width: 0,
    height: 0,
    fps: 0,
    hasAudio: true,
    isHdr: false,
    animated: false,
    audioCodec: info.codec,
    sampleRate: info.sampleRate,
    channels: info.channels,
  };
}

export function clipSourceSpan(clip: EditorClip): number {
  return Math.max(0, clip.trimEndSec - clip.trimStartSec);
}

export function clipDuration(clip: EditorClip): number {
  const sourceSpan = clipSourceSpan(clip);
  if (sourceSpan <= 0) {
    return 0;
  }
  const keyframes = clip.speedKeyframes;
  if (!keyframes || keyframes.length === 0) {
    return sourceSpan / clampSpeed(clip.speed);
  }
  const stepSource = sourceSpan / SPEED_RAMP_STEPS;
  let total = 0;
  for (let step = 0; step < SPEED_RAMP_STEPS; step += 1) {
    const progress = (step + 0.5) / SPEED_RAMP_STEPS;
    const speed = speedCurveAt(keyframes, clip.speed, progress);
    total += stepSource / speed;
  }
  return total;
}

export function clipEffectiveSpeed(clip: EditorClip): number {
  const sourceSpan = clipSourceSpan(clip);
  const duration = clipDuration(clip);
  return duration > 0.0001 ? sourceSpan / duration : clampSpeed(clip.speed);
}

/** Avance en segundos de fuente para un tiempo transcurrido en la timeline. */
export function sourceOffsetForClipElapsed(
  clip: EditorClip,
  elapsedSec: number,
): number {
  const sourceSpan = clipSourceSpan(clip);
  const elapsed = Math.max(0, elapsedSec);
  const keyframes = clip.speedKeyframes;
  if (!keyframes || keyframes.length === 0) {
    return elapsed * clampSpeed(clip.speed);
  }
  const stepSource = sourceSpan / SPEED_RAMP_STEPS;
  let remaining = elapsed;
  for (let step = 0; step < SPEED_RAMP_STEPS; step += 1) {
    const progress = (step + 0.5) / SPEED_RAMP_STEPS;
    const speed = speedCurveAt(keyframes, clip.speed, progress);
    const segmentTimeline = stepSource / speed;
    if (remaining <= segmentTimeline || step === SPEED_RAMP_STEPS - 1) {
      const fraction =
        segmentTimeline > 0.0001
          ? Math.max(0, Math.min(1, remaining / segmentTimeline))
          : 0;
      return Math.min(sourceSpan, (step + fraction) * stepSource);
    }
    remaining -= segmentTimeline;
  }
  return sourceSpan;
}

export function sourceOffsetToTimelineElapsed(
  clip: EditorClip,
  sourceOffsetSec: number,
): number {
  const sourceSpan = clipSourceSpan(clip);
  if (sourceSpan <= 0) {
    return 0;
  }
  const target = Math.max(0, Math.min(sourceSpan, sourceOffsetSec));
  const keyframes = clip.speedKeyframes;
  if (!keyframes || keyframes.length === 0) {
    return target / clampSpeed(clip.speed);
  }
  const stepSource = sourceSpan / SPEED_RAMP_STEPS;
  let total = 0;
  for (let step = 0; step < SPEED_RAMP_STEPS; step += 1) {
    const progress = (step + 0.5) / SPEED_RAMP_STEPS;
    const speed = speedCurveAt(keyframes, clip.speed, progress);
    const segmentSourceStart = step * stepSource;
    const segmentSourceEnd = (step + 1) * stepSource;
    if (target >= segmentSourceEnd) {
      total += stepSource / speed;
    } else {
      const partial = Math.max(0, target - segmentSourceStart);
      total += partial / speed;
      break;
    }
  }
  return total;
}

export function clipInstantSpeedAtElapsed(
  clip: EditorClip,
  elapsedSec: number,
): number {
  const keyframes = clip.speedKeyframes;
  if (!keyframes || keyframes.length === 0) {
    return clampSpeed(clip.speed);
  }
  const sourceSpan = clipSourceSpan(clip);
  const offset = sourceOffsetForClipElapsed(clip, elapsedSec);
  const progress = sourceSpan > 0.0001 ? offset / sourceSpan : 0;
  return speedCurveAt(keyframes, clip.speed, progress);
}

export function clipEnd(clip: EditorClip): number {
  return clip.startSec + clipDuration(clip);
}

export function clipLocalTime(clip: EditorClip, timelineTime: number): number {
  return (
    clip.trimStartSec +
    sourceOffsetForClipElapsed(clip, timelineTime - clip.startSec)
  );
}

export function isClipActive(clip: EditorClip, timelineTime: number): boolean {
  return timelineTime >= clip.startSec && timelineTime < clipEnd(clip);
}

export function previousClipOnTrack(
  project: EditorProject,
  clip: EditorClip,
): EditorClip | null {
  const trackClips = project.clips
    .filter((item) => item.trackId === clip.trackId)
    .sort((left, right) => left.startSec - right.startSec);
  const index = trackClips.findIndex((item) => item.id === clip.id);
  return index > 0 ? trackClips[index - 1] : null;
}

export function nextClipOnTrack(
  project: EditorProject,
  clip: EditorClip,
): EditorClip | null {
  const trackClips = project.clips
    .filter((item) => item.trackId === clip.trackId)
    .sort((left, right) => left.startSec - right.startSec);
  const index = trackClips.findIndex((item) => item.id === clip.id);
  return index >= 0 && index + 1 < trackClips.length
    ? trackClips[index + 1]
    : null;
}

export function transitionDuration(
  project: EditorProject,
  clip: EditorClip,
): number {
  if (!clip.transitionIn) {
    return 0;
  }
  const previous = previousClipOnTrack(project, clip);
  if (!previous) {
    return 0;
  }
  const overlap = clipEnd(previous) - clip.startSec;
  return Math.max(
    0,
    Math.min(
      clip.transitionIn.durationSec,
      overlap,
      clipDuration(previous),
      clipDuration(clip),
    ),
  );
}

export function transitionProgress(
  project: EditorProject,
  clip: EditorClip,
  timelineTime: number,
): number {
  const duration = transitionDuration(project, clip);
  if (duration <= 0) {
    return 1;
  }
  return Math.min(
    1,
    Math.max(0, (timelineTime - clip.startSec) / duration),
  );
}

export function projectDuration(project: EditorProject): number {
  let end = 0;
  for (const clip of project.clips) {
    end = Math.max(end, clipEnd(clip));
  }
  for (const clip of project.audioClips) {
    end = Math.max(end, audioClipEnd(clip));
  }
  for (const title of project.titles) {
    end = Math.max(end, title.endSec);
  }
  for (const graphic of project.graphics ?? []) {
    end = Math.max(end, graphic.endSec);
  }
  return end;
}

export function projectDurationExcludingClip(
  project: EditorProject,
  clipId: string,
): number {
  let end = 0;
  for (const clip of project.clips) {
    if (clip.id !== clipId) {
      end = Math.max(end, clipEnd(clip));
    }
  }
  for (const clip of project.audioClips) {
    end = Math.max(end, audioClipEnd(clip));
  }
  for (const title of project.titles) {
    end = Math.max(end, title.endSec);
  }
  for (const graphic of project.graphics ?? []) {
    end = Math.max(end, graphic.endSec);
  }
  return end;
}

export function timelineWidthSec(project: EditorProject): number {
  return Math.max(projectDuration(project) + 4, MIN_TIMELINE_SEC);
}

function trimVolumeKeyframes(
  keyframes: EditorVolumeKeyframe[],
  leftCutSec: number,
  rightCutSec: number,
  originalDurationSec: number,
  newDurationSec: number,
): EditorVolumeKeyframe[] {
  if (keyframes.length === 0) {
    return [];
  }
  const total = Math.max(0.01, originalDurationSec);
  const left = Math.max(0, Math.min(total, leftCutSec));
  const right = Math.max(left, Math.min(total, total - rightCutSec));
  const newDuration = Math.max(0.01, newDurationSec);
  const startValue = keyframeVolumeAt(keyframes, left, total);
  const endValue = keyframeVolumeAt(keyframes, right, total);
  const middle = keyframes
    .filter(
      (keyframe) =>
        keyframe.timeSec > left + 0.0005 &&
        keyframe.timeSec < right - 0.0005,
    )
    .map((keyframe) => ({
      timeSec: keyframe.timeSec - left,
      volume: keyframe.volume,
    }));
  return normalizeVolumeKeyframes(
    [
      { timeSec: 0, volume: startValue },
      ...middle,
      { timeSec: newDuration, volume: endValue },
    ],
    newDuration,
  );
}

export function splitVideoClip(
  project: EditorProject,
  clipId: string,
  timeSec: number,
): { project: EditorProject; newClipId: string } | null {
  const clip = findClip(project, clipId);
  if (!clip) {
    return null;
  }
  const asset = findAsset(project, clip.assetId);
  const duration = clipDuration(clip);
  const offset = timeSec - clip.startSec;
  if (
    offset < MIN_CLIP_SEC - 0.0001 ||
    duration - offset < MIN_CLIP_SEC - 0.0001
  ) {
    return null;
  }
  const isImage = asset?.kind === "image";
  const sourceSpan = clipSourceSpan(clip);
  const sourceOffset = isImage
    ? offset
    : Math.min(sourceSpan, sourceOffsetForClipElapsed(clip, offset));
  const pCut = sourceSpan > 0.0001 ? sourceOffset / sourceSpan : 0;
  const leftCurve = isImage
    ? []
    : sliceSpeedKeyframes(clip.speedKeyframes, 0, pCut, clip.speed);
  const rightCurve = isImage
    ? []
    : sliceSpeedKeyframes(clip.speedKeyframes, pCut, 1, clip.speed);
  const leftKeyframes = trimVolumeKeyframes(
    clip.volumeKeyframes,
    0,
    duration - offset,
    duration,
    offset,
  );
  const rightKeyframes = trimVolumeKeyframes(
    clip.volumeKeyframes,
    offset,
    0,
    duration,
    duration - offset,
  );
  const leftTransforms = sliceTransformKeyframes(
    clip.transformKeyframes ?? [],
    0,
    duration - offset,
    duration,
    offset,
  );
  const rightTransforms = sliceTransformKeyframes(
    clip.transformKeyframes ?? [],
    offset,
    0,
    duration,
    duration - offset,
  );
  const leftClip = normalizeClipTiming({
    ...clip,
    trimEndSec: isImage ? offset : clip.trimStartSec + sourceOffset,
    speedKeyframes: leftCurve,
    transformKeyframes: leftTransforms,
    videoFadeOutSec: 0,
    audioFadeOutSec: 0,
    volumeKeyframes: leftKeyframes,
  });
  const newClipId = uid("clip");
  const rightClip = normalizeClipTiming({
    ...clip,
    id: newClipId,
    startSec: clip.startSec + clipDuration(leftClip),
    trimStartSec: isImage ? 0 : clip.trimStartSec + sourceOffset,
    trimEndSec: isImage ? duration - offset : clip.trimEndSec,
    speedKeyframes: rightCurve,
    transformKeyframes: rightTransforms,
    transitionIn: null,
    videoFadeInSec: 0,
    audioFadeInSec: 0,
    volumeKeyframes: rightKeyframes,
  });
  const clips: EditorClip[] = [];
  for (const item of project.clips) {
    if (item.id === clip.id) {
      clips.push(leftClip, rightClip);
    } else {
      clips.push(item);
    }
  }
  return { project: { ...project, clips }, newClipId };
}

export function insertFreezeFrameClip(
  project: EditorProject,
  sourceClip: EditorClip,
  atTimeSec: number,
  frame: { path: string; name: string; width: number; height: number },
  durationSec: number,
): { project: EditorProject; newClipId: string; assetId: string } | null {
  const clipStart = sourceClip.startSec;
  const clipEndSec = clipEnd(sourceClip);
  if (
    atTimeSec < clipStart - 0.0005 ||
    atTimeSec > clipEndSec + 0.0005
  ) {
    return null;
  }
  const freezeDuration = Math.max(
    MIN_CLIP_SEC,
    Math.min(MAX_IMAGE_CLIP_SEC, Number.isFinite(durationSec) ? durationSec : 2),
  );
  let nextProject = project;
  let insertionTime = Math.max(clipStart, Math.min(clipEndSec, atTimeSec));
  let rightClipId: string | null = null;
  const inside =
    insertionTime > clipStart + 0.0005 &&
    insertionTime < clipEndSec - 0.0005;
  if (inside) {
    const split = splitVideoClip(project, sourceClip.id, insertionTime);
    if (!split) {
      return null;
    }
    nextProject = split.project;
    rightClipId = split.newClipId;
    const rightClip = findClip(nextProject, split.newClipId);
    if (rightClip) {
      insertionTime = rightClip.startSec;
    }
  }

  const assetId = uid("image");
  const newClipId = uid("clip");
  const asset: EditorAsset = {
    id: assetId,
    kind: "image",
    path: frame.path,
    name: frame.name,
    durationSec: freezeDuration,
    width: frame.width,
    height: frame.height,
    fps: 0,
    hasAudio: false,
    isHdr: false,
    animated: false,
    videoCodec: "png",
    hasAlpha: false,
  };
  const freezeClip: EditorClip = normalizeClipTiming({
    id: newClipId,
    assetId,
    trackId: sourceClip.trackId,
    startSec: insertionTime,
    trimStartSec: 0,
    trimEndSec: freezeDuration,
    fit: sourceClip.fit,
    transform: { ...sourceClip.transform },
    transitionIn: null,
    muted: true,
    volume: 1,
    videoFadeInSec: 0,
    videoFadeOutSec: 0,
    audioFadeInSec: 0,
    audioFadeOutSec: 0,
    volumeKeyframes: [],
    audioFx: defaultAudioFx(),
    speed: 1,
    speedKeyframes: [],
    transformKeyframes: [],
    crop: defaultCrop(),
    flipH: false,
    flipV: false,
    rotation: 0,
    color: defaultColor(),
    chromaKey: defaultChromaKey(),
    lutPath: null,
    lutIntensity: 100,
    stabilization: defaultStabilization(),
    trackers: [],
  });

  const threshold = insertionTime - 0.0005;
  const clips = nextProject.clips
    .map((clip) => {
      if (clip.id === rightClipId || clip.startSec >= threshold) {
        return { ...clip, startSec: clip.startSec + freezeDuration };
      }
      return clip;
    })
    .concat(freezeClip)
    .sort((left, right) => left.startSec - right.startSec);

  const audioClips = nextProject.audioClips.map((clip) =>
    clip.startSec >= threshold
      ? { ...clip, startSec: clip.startSec + freezeDuration }
      : clip,
  );
  const titles = nextProject.titles.map((title) =>
    title.startSec >= threshold
      ? {
          ...title,
          startSec: title.startSec + freezeDuration,
          endSec: title.endSec + freezeDuration,
        }
      : title,
  );
  const graphics = (nextProject.graphics ?? []).map((graphic) =>
    graphic.startSec >= threshold
      ? {
          ...graphic,
          startSec: graphic.startSec + freezeDuration,
          endSec: graphic.endSec + freezeDuration,
        }
      : graphic,
  );

  return {
    project: {
      ...nextProject,
      assets: [...nextProject.assets, asset],
      clips,
      audioClips,
      titles,
      graphics,
    },
    newClipId,
    assetId,
  };
}

export function splitAudioClip(
  project: EditorProject,
  clipId: string,
  timeSec: number,
): { project: EditorProject; newClipId: string } | null {
  const clip = findAudioClip(project, clipId);
  if (!clip) {
    return null;
  }
  const duration = audioClipDuration(clip);
  const offset = timeSec - clip.startSec;
  if (
    offset < MIN_CLIP_SEC - 0.0001 ||
    duration - offset < MIN_CLIP_SEC - 0.0001
  ) {
    return null;
  }
  const leftKeyframes = trimVolumeKeyframes(
    clip.volumeKeyframes,
    0,
    duration - offset,
    duration,
    offset,
  );
  const rightKeyframes = trimVolumeKeyframes(
    clip.volumeKeyframes,
    offset,
    0,
    duration,
    duration - offset,
  );
  const sourceOffset = offset * clampSpeed(clip.speed);
  const leftClip = normalizeAudioClipTiming({
    ...clip,
    trimEndSec: clip.trimStartSec + sourceOffset,
    fadeOutSec: 0,
    volumeKeyframes: leftKeyframes,
  });
  const newClipId = uid("aclip");
  const rightClip = normalizeAudioClipTiming({
    ...clip,
    id: newClipId,
    startSec: timeSec,
    trimStartSec: clip.trimStartSec + sourceOffset,
    fadeInSec: 0,
    volumeKeyframes: rightKeyframes,
  });
  const audioClips: EditorAudioClip[] = [];
  for (const item of project.audioClips) {
    if (item.id === clip.id) {
      audioClips.push(leftClip, rightClip);
    } else {
      audioClips.push(item);
    }
  }
  return { project: { ...project, audioClips }, newClipId };
}

export function sliceProjectRange(
  project: EditorProject,
  startSec: number,
  endSec: number,
): EditorProject {
  const fullDuration = projectDuration(project);
  const start = Math.max(0, Math.min(startSec, fullDuration));
  const end = Math.max(start, Math.min(endSec, fullDuration));
  if (
    end - start < 0.05 ||
    (start <= 0.0005 && end >= fullDuration - 0.0005)
  ) {
    return project;
  }

  const clips = project.clips
    .map((clip): EditorClip | null => {
      const clipStart = clip.startSec;
      const clipEndSec = clipEnd(clip);
      const from = Math.max(clipStart, start);
      const to = Math.min(clipEndSec, end);
      if (to - from < 0.05) {
        return null;
      }
      const leftCut = from - clipStart;
      const rightCut = clipEndSec - to;
      const asset = findAsset(project, clip.assetId);
      const isImage = asset?.kind === "image";
      const originalDuration = clipDuration(clip);
      const originalSourceSpan = clipSourceSpan(clip);
      const leftSource = isImage ? 0 : sourceOffsetForClipElapsed(clip, leftCut);
      const rightSourceOffset = isImage
        ? 0
        : sourceOffsetForClipElapsed(clip, originalDuration - rightCut);
      const pStart =
        originalSourceSpan > 0.0001 ? leftSource / originalSourceSpan : 0;
      const pEnd =
        originalSourceSpan > 0.0001
          ? rightSourceOffset / originalSourceSpan
          : 1;
      const slicedCurve = isImage
        ? []
        : sliceSpeedKeyframes(clip.speedKeyframes, pStart, pEnd, clip.speed);
      const slicedTransforms = sliceTransformKeyframes(
        clip.transformKeyframes ?? [],
        leftCut,
        rightCut,
        originalDuration,
        to - from,
      );
      return normalizeClipTiming({
        ...clip,
        startSec: from - start,
        trimStartSec: isImage ? 0 : clip.trimStartSec + leftSource,
        trimEndSec: isImage
          ? to - from
          : clip.trimStartSec + rightSourceOffset,
        speedKeyframes: slicedCurve,
        transformKeyframes: slicedTransforms,
        transitionIn:
          leftCut > 0.0005 ? null : (clip.transitionIn ?? null),
        videoFadeInSec: Math.max(0, clip.videoFadeInSec - leftCut),
        videoFadeOutSec: Math.max(0, clip.videoFadeOutSec - rightCut),
        audioFadeInSec: Math.max(0, clip.audioFadeInSec - leftCut),
        audioFadeOutSec: Math.max(0, clip.audioFadeOutSec - rightCut),
        volumeKeyframes: trimVolumeKeyframes(
          clip.volumeKeyframes,
          leftCut,
          rightCut,
          originalDuration,
          to - from,
        ),
      });
    })
    .filter((clip): clip is EditorClip => clip !== null);

  const firstByTrack = new Map<string, { id: string; start: number }>();
  for (const clip of clips) {
    const current = firstByTrack.get(clip.trackId);
    if (!current || clip.startSec < current.start) {
      firstByTrack.set(clip.trackId, {
        id: clip.id,
        start: clip.startSec,
      });
    }
  }
  const normalizedClips = clips.map((clip) => {
    const first = firstByTrack.get(clip.trackId);
    return first?.id === clip.id && clip.transitionIn
      ? { ...clip, transitionIn: null }
      : clip;
  });

  const audioClips = project.audioClips
    .map((clip): EditorAudioClip | null => {
      const clipStart = clip.startSec;
      const clipEndSec = audioClipEnd(clip);
      const from = Math.max(clipStart, start);
      const to = Math.min(clipEndSec, end);
      if (to - from < 0.05) {
        return null;
      }
      const leftCut = from - clipStart;
      const rightCut = clipEndSec - to;
      const originalDuration = audioClipDuration(clip);
      const speed = clampSpeed(clip.speed);
      return normalizeAudioClipTiming({
        ...clip,
        startSec: from - start,
        trimStartSec: clip.trimStartSec + leftCut * speed,
        trimEndSec: clip.trimEndSec - rightCut * speed,
        fadeInSec: Math.max(0, clip.fadeInSec - leftCut),
        fadeOutSec: Math.max(0, clip.fadeOutSec - rightCut),
        volumeKeyframes: trimVolumeKeyframes(
          clip.volumeKeyframes,
          leftCut,
          rightCut,
          originalDuration,
          to - from,
        ),
      });
    })
    .filter((clip): clip is EditorAudioClip => clip !== null);

  const titles = project.titles
    .map((title): EditorTitleClip | null => {
      const from = Math.max(title.startSec, start);
      const to = Math.min(title.endSec, end);
      if (to - from < 0.05) {
        return null;
      }
      const leftCut = from - title.startSec;
      const rightCut = title.endSec - to;
      return {
        ...title,
        startSec: from - start,
        endSec: to - start,
        fadeInSec: Math.max(0, title.fadeInSec - leftCut),
        fadeOutSec: Math.max(0, title.fadeOutSec - rightCut),
      };
    })
    .filter((title): title is EditorTitleClip => title !== null);

  const graphics = (project.graphics ?? [])
    .map((graphic): EditorGraphic | null => {
      const from = Math.max(graphic.startSec, start);
      const to = Math.min(graphic.endSec, end);
      if (to - from < 0.05) {
        return null;
      }
      const leftCut = from - graphic.startSec;
      const rightCut = graphic.endSec - to;
      return {
        ...graphic,
        startSec: from - start,
        endSec: to - start,
        fadeInSec: Math.max(0, graphic.fadeInSec - leftCut),
        fadeOutSec: Math.max(0, graphic.fadeOutSec - rightCut),
      };
    })
    .filter((graphic): graphic is EditorGraphic => graphic !== null);

  const chapters: EditorChapter[] = project.chapters
    .filter((chapter) => chapter.startSec >= start && chapter.startSec < end)
    .map((chapter) => ({
      ...chapter,
      startSec: Math.max(0, chapter.startSec - start),
    }))
    .sort((left, right) => left.startSec - right.startSec);

  const subtitles = project.subtitles
    .map((track) => ({
      ...track,
      cues: track.cues
        .map((cue) => {
          const from = Math.max(cue.startSec, start);
          const to = Math.min(cue.endSec, end);
          if (to - from < 0.05) {
            return null;
          }
          return {
            ...cue,
            startSec: from - start,
            endSec: to - start,
          };
        })
        .filter((cue): cue is EditorSubtitleCue => cue !== null),
    }))
    .filter((track) => track.cues.length > 0);

  return {
    ...project,
    clips: normalizedClips,
    audioClips,
    titles,
    graphics,
    chapters,
    subtitles,
  };
}

export function rippleDeleteVideoClip(
  project: EditorProject,
  clipId: string,
): EditorProject | null {
  const clip = findClip(project, clipId);
  if (!clip) {
    return null;
  }
  const removedDuration = clipDuration(clip);
  const later = project.clips
    .filter(
      (item) =>
        item.id !== clipId &&
        item.trackId === clip.trackId &&
        item.startSec > clip.startSec + 0.0005,
    )
    .sort((left, right) => left.startSec - right.startSec);
  const nextClip = later[0];
  return {
    ...project,
    clips: project.clips
      .filter((item) => item.id !== clipId)
      .map((item) => {
        if (
          item.trackId !== clip.trackId ||
          item.startSec <= clip.startSec + 0.0005
        ) {
          return item;
        }
        return normalizeClipTiming({
          ...item,
          startSec: Math.max(0, item.startSec - removedDuration),
          transitionIn:
            item.id === nextClip?.id ? null : (item.transitionIn ?? null),
        });
      }),
  };
}

export function rippleDeleteAudioClip(
  project: EditorProject,
  clipId: string,
): EditorProject | null {
  const clip = findAudioClip(project, clipId);
  if (!clip) {
    return null;
  }
  const removedDuration = audioClipDuration(clip);
  return {
    ...project,
    audioClips: project.audioClips
      .filter((item) => item.id !== clipId)
      .map((item) => {
        if (
          item.trackId !== clip.trackId ||
          item.startSec <= clip.startSec + 0.0005
        ) {
          return item;
        }
        return normalizeAudioClipTiming({
          ...item,
          startSec: Math.max(0, item.startSec - removedDuration),
        });
      }),
  };
}

export function rippleDeleteTitle(
  project: EditorProject,
  titleId: string,
): EditorProject | null {
  const title = findTitle(project, titleId);
  if (!title) {
    return null;
  }
  const removedDuration = titleDuration(title);
  return {
    ...project,
    titles: project.titles
      .filter((item) => item.id !== titleId)
      .map((item) => {
        if (item.startSec <= title.startSec + 0.0005) {
          return item;
        }
        return {
          ...item,
          startSec: Math.max(0, item.startSec - removedDuration),
          endSec: Math.max(0, item.endSec - removedDuration),
        };
      }),
  };
}

export function findAsset(
  project: EditorProject,
  assetId: string,
): EditorAsset | null {
  return project.assets.find((asset) => asset.id === assetId) ?? null;
}

export function findClip(
  project: EditorProject,
  clipId: string,
): EditorClip | null {
  return project.clips.find((clip) => clip.id === clipId) ?? null;
}

export function clipAsset(
  project: EditorProject,
  clip: EditorClip,
): EditorAsset | null {
  return findAsset(project, clip.assetId);
}

export function audioClipDuration(clip: EditorAudioClip): number {
  return (
    Math.max(0, clip.trimEndSec - clip.trimStartSec) /
    clampSpeed(clip.speed)
  );
}

export function audioClipEnd(clip: EditorAudioClip): number {
  return clip.startSec + audioClipDuration(clip);
}

export function audioClipLocalTime(
  clip: EditorAudioClip,
  timelineTime: number,
): number {
  return (
    clip.trimStartSec +
    Math.max(0, timelineTime - clip.startSec) * clampSpeed(clip.speed)
  );
}

export function isAudioClipActive(
  clip: EditorAudioClip,
  timelineTime: number,
): boolean {
  return timelineTime >= clip.startSec && timelineTime < audioClipEnd(clip);
}

export function findAudioClip(
  project: EditorProject,
  clipId: string,
): EditorAudioClip | null {
  return project.audioClips.find((clip) => clip.id === clipId) ?? null;
}

export function appendStartForAudioTrack(
  project: EditorProject,
  trackId: string,
): number {
  const clips = project.audioClips.filter((clip) => clip.trackId === trackId);
  if (clips.length === 0) {
    return 0;
  }
  return Math.max(...clips.map(audioClipEnd)) + PROJECT_PADDING_SEC;
}

export function audioStartForAudioTrack(
  project: EditorProject,
  trackId: string,
  atSec: number,
  durationSec: number,
): number {
  const start = Math.max(0, atSec);
  const end = start + Math.max(MIN_CLIP_SEC, durationSec);
  const overlaps = project.audioClips.some(
    (clip) =>
      clip.trackId === trackId &&
      start < audioClipEnd(clip) &&
      end > clip.startSec,
  );
  return overlaps ? appendStartForAudioTrack(project, trackId) : start;
}

export function makeAudioClip(
  asset: EditorAsset,
  trackId: string,
  startSec: number,
): EditorAudioClip {
  return {
    id: uid("aclip"),
    assetId: asset.id,
    trackId,
    startSec: Math.max(0, startSec),
    trimStartSec: 0,
    trimEndSec: asset.durationSec,
    volume: 1,
    fadeInSec: 0,
    fadeOutSec: 0,
    volumeKeyframes: [],
    audioFx: defaultAudioFx(),
    speed: 1,
  };
}

export function nextAudioTrackName(project: EditorProject): string {
  let highest = 0;
  for (const track of project.audioTracks) {
    const match = /^A(\d+)$/.exec(track.name);
    if (match) {
      highest = Math.max(highest, Number(match[1]));
    }
  }
  return `A${highest + 1}`;
}

export function makeTitle(startSec: number): EditorTitleClip {
  const start = Math.max(0, startSec);
  return {
    id: uid("title"),
    trackId: TITLE_TRACK_ID,
    startSec: start,
    endSec: start + 3,
    text: "Título",
    x: 0.5,
    y: 0.82,
    fontSize: 64,
    color: "#ffffff",
    background: "#000000",
    backgroundOpacity: 0.55,
    fontFamily: "Inter",
    fontPath: null,
    bold: true,
    italic: false,
    underline: false,
    fadeInSec: 0.2,
    fadeOutSec: 0.2,
  };
}

export function findTitle(
  project: EditorProject,
  titleId: string,
): EditorTitleClip | null {
  return project.titles.find((title) => title.id === titleId) ?? null;
}

export function titleDuration(title: EditorTitleClip): number {
  return Math.max(0, title.endSec - title.startSec);
}

export function scaleTitlesForCanvas(
  titles: EditorTitleClip[],
  previousHeight: number,
  nextHeight: number,
): EditorTitleClip[] {
  if (
    previousHeight <= 0 ||
    nextHeight <= 0 ||
    Math.abs(previousHeight - nextHeight) < 0.001
  ) {
    return titles;
  }
  const ratio = nextHeight / previousHeight;
  return titles.map((title) => ({
    ...title,
    fontSize: Math.max(
      4,
      Math.round(title.fontSize * ratio * 100) / 100,
    ),
  }));
}

export function isTitleActive(
  title: EditorTitleClip,
  timelineTime: number,
): boolean {
  return timelineTime >= title.startSec && timelineTime < title.endSec;
}

export function titleOpacity(
  title: EditorTitleClip,
  timelineTime: number,
): number {
  const duration = titleDuration(title);
  if (duration <= 0) {
    return 0;
  }
  const elapsed = Math.max(0, timelineTime - title.startSec);
  const fadeIn =
    title.fadeInSec > 0.001
      ? Math.min(1, elapsed / title.fadeInSec)
      : 1;
  const fadeOut =
    title.fadeOutSec > 0.001
      ? Math.min(1, (duration - elapsed) / title.fadeOutSec)
      : 1;
  return Math.max(0, Math.min(1, fadeIn, fadeOut));
}

export function trackIndex(
  project: EditorProject,
  trackId: string,
): number {
  return project.videoTracks.findIndex((track) => track.id === trackId);
}

export function isBaseTrack(project: EditorProject, trackId: string): boolean {
  return project.videoTracks[0]?.id === trackId;
}

export function fullTransform(): EditorTransform {
  return { x: 0, y: 0, width: 1, height: 1, opacity: 1 };
}

export function pipTransform(): EditorTransform {
  return { x: 0.55, y: 0.55, width: 0.4, height: 0.4, opacity: 1 };
}

export function defaultTransform(
  project: EditorProject,
  trackId: string,
): EditorTransform {
  return isBaseTrack(project, trackId) ? fullTransform() : pipTransform();
}

export function makeClip(
  project: EditorProject,
  asset: EditorAsset,
  trackId: string,
  startSec: number,
): EditorClip {
  return {
    id: uid("clip"),
    assetId: asset.id,
    trackId,
    startSec: Math.max(0, startSec),
    trimStartSec: 0,
    trimEndSec: asset.durationSec,
    fit: "fit",
    transform: defaultTransform(project, trackId),
    transitionIn: null,
    muted: false,
    volume: 1,
    videoFadeInSec: 0,
    videoFadeOutSec: 0,
    audioFadeInSec: 0,
    audioFadeOutSec: 0,
    volumeKeyframes: [],
    audioFx: defaultAudioFx(),
    speed: 1,
    speedKeyframes: [],
    transformKeyframes: [],
    crop: defaultCrop(),
    flipH: false,
    flipV: false,
    rotation: 0,
    color: defaultColor(),
    chromaKey: defaultChromaKey(),
    lutPath: null,
    lutIntensity: 100,
    stabilization: defaultStabilization(),
    trackers: [],
  };
}

export function appendStartForTrack(
  project: EditorProject,
  trackId: string,
): number {
  const clips = project.clips.filter((clip) => clip.trackId === trackId);
  if (clips.length === 0) {
    return 0;
  }
  return Math.max(...clips.map(clipEnd)) + PROJECT_PADDING_SEC;
}

export function imageStartForTrack(
  project: EditorProject,
  trackId: string,
  atSec: number,
  durationSec: number,
): number {
  const start = Math.max(0, atSec);
  const end = start + Math.max(MIN_CLIP_SEC, durationSec);
  const overlaps = project.clips.some(
    (clip) =>
      clip.trackId === trackId &&
      start < clipEnd(clip) &&
      end > clip.startSec,
  );
  return overlaps ? appendStartForTrack(project, trackId) : start;
}

function even(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

export function canvasSizeForAsset(
  width: number,
  height: number,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: 1920, height: 1080 };
  }
  const horizontal = width >= height;
  const maxWidth = horizontal ? 3840 : 2160;
  const maxHeight = horizontal ? 2160 : 3840;
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: even(width * scale),
    height: even(height * scale),
  };
}

export function autoCanvasForAsset(
  asset: EditorAsset,
  fallbackFps: number,
): EditorProject["canvas"] {
  const size = canvasSizeForAsset(asset.width, asset.height);
  const sourceFps =
    asset.kind === "video" && Number.isFinite(asset.fps) && asset.fps > 0
      ? asset.fps
      : fallbackFps;
  return {
    ...size,
    fps: Math.max(
      1,
      Math.min(60, Math.round(sourceFps * 1000) / 1000),
    ),
    auto: true,
  };
}

export function ensureCanvasForFirstClip(
  project: EditorProject,
  asset: EditorAsset,
  trackId: string,
): EditorProject["canvas"] {
  const baseTrackId = project.videoTracks[0]?.id;
  if (
    !project.canvas.auto ||
    !baseTrackId ||
    trackId !== baseTrackId ||
    project.clips.some((clip) => clip.trackId === baseTrackId)
  ) {
    return project.canvas;
  }
  if (asset.width <= 0 || asset.height <= 0) {
    return project.canvas;
  }
  return autoCanvasForAsset(asset, project.canvas.fps);
}

export function nextVideoTrackName(project: EditorProject): string {
  let highest = 0;
  for (const track of project.videoTracks) {
    for (const value of [track.id, track.name]) {
      const match = /^V(\d+)$/.exec(value);
      if (match) {
        highest = Math.max(highest, Number(match[1]));
      }
    }
  }
  return `V${highest + 1}`;
}

export function trackIsLocked(
  project: EditorProject,
  trackId: string,
): boolean {
  return project.videoTracks.some(
    (track) => track.id === trackId && track.locked,
  );
}

export function assetMaxClipDuration(asset: EditorAsset): number {
  return asset.kind === "image"
    ? MAX_IMAGE_CLIP_SEC
    : Math.max(0, asset.durationSec);
}

export function snapTime(
  value: number,
  candidates: number[],
  pxPerSec: number,
  thresholdPx = 8,
): number {
  const threshold = thresholdPx / Math.max(1, pxPerSec);
  let best = value;
  let bestDistance = threshold;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate - value);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return Math.max(0, best);
}

export function normalizeProject(raw: unknown): EditorProject {
  const fallback = createDefaultProject();
  if (!raw || typeof raw !== "object") {
    return fallback;
  }

  const source = raw as Record<string, unknown>;
  const canvasSource =
    source.canvas && typeof source.canvas === "object"
      ? (source.canvas as Record<string, unknown>)
      : {};

  const canvasWidth = numberOr(canvasSource.width, fallback.canvas.width);
  const canvasHeight = numberOr(canvasSource.height, fallback.canvas.height);
  const canvasFps = numberOr(canvasSource.fps, fallback.canvas.fps);

  const videoTracks = parseVideoTracks(source.videoTracks, fallback.videoTracks);
  const assets = parseAssets(source.assets);
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));
  const clips = parseClips(source.clips, videoTracks, assetById);
  const audioTracks = parseAudioTracks(source.audioTracks, fallback.audioTracks);
  const audioClips = parseAudioClips(
    source.audioClips,
    audioTracks,
    assetById,
  );
  const titles = parseTitles(source.titles);
  const graphics = parseGraphics(source.graphics);
  const colorLooks = parseColorLooks(source.colorLooks);
  const chapters = parseChapters(source.chapters);
  const subtitles = parseSubtitles(source.subtitles);

  // Migración de esquemas anteriores: los campos nuevos (audio, retiming,
  // capítulos, subtítulos) se rellenan con valores por defecto al normalizar,
  // de modo que los proyectos antiguos abren igual.
  return {
    version: PROJECT_SCHEMA_VERSION,
    name: typeof source.name === "string" ? source.name : fallback.name,
    canvas: {
      width: Math.max(2, Math.round(canvasWidth)),
      height: Math.max(2, Math.round(canvasHeight)),
      fps: clamp(numberOr(canvasFps, 30), 1, 240),
      auto: canvasSource.auto !== false,
    },
    videoTracks,
    clips,
    assets,
    audioTracks,
    audioClips,
    titles,
    graphics,
    colorLooks,
    chapters,
    subtitles,
    updatedAt: numberOr(source.updatedAt, Date.now()),
  };
}

function parseChapters(value: unknown): EditorChapter[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry && typeof entry === "object"),
    )
    .map((entry, index) => {
      const title =
        typeof entry.title === "string" ? entry.title.trim() : "";
      return {
        id:
          typeof entry.id === "string" && entry.id
            ? entry.id
            : `chapter-${index}`,
        startSec: Math.max(0, numberOr(entry.startSec, 0)),
        title: title || `Capítulo ${index + 1}`,
      };
    })
    .sort((left, right) => left.startSec - right.startSec);
}

function parseSubtitleCues(value: unknown): EditorSubtitleCue[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry && typeof entry === "object"),
    )
    .map((entry) => ({
      startSec: Math.max(0, numberOr(entry.startSec, 0)),
      endSec: Math.max(0, numberOr(entry.endSec, 0)),
      text: typeof entry.text === "string" ? entry.text : "",
    }))
    .filter(
      (cue) =>
        Number.isFinite(cue.startSec) &&
        Number.isFinite(cue.endSec) &&
        cue.endSec - cue.startSec > 0.01 &&
        cue.text.trim().length > 0,
    )
    .sort((left, right) => left.startSec - right.startSec);
}

function parseSubtitles(value: unknown): EditorSubtitleTrack[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry && typeof entry === "object"),
    )
    .map((entry, index) => ({
      id:
        typeof entry.id === "string" && entry.id
          ? entry.id
          : `subtitle-${index}`,
      name:
        typeof entry.name === "string" && entry.name.trim()
          ? entry.name.trim()
          : `Subtítulos ${index + 1}`,
      language:
        typeof entry.language === "string" && entry.language.trim()
          ? entry.language.trim()
          : "und",
      default: Boolean(entry.default),
      forced: Boolean(entry.forced),
      cues: parseSubtitleCues(entry.cues),
    }))
    .filter((track) => track.cues.length > 0);
}

function parseVideoTracks(
  value: unknown,
  fallback: EditorVideoTrack[],
): EditorVideoTrack[] {
  if (!Array.isArray(value)) {
    return fallback;
  }
  const tracks = value
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object"))
    .map((entry, index) => ({
      id:
        typeof entry.id === "string" && entry.id
          ? entry.id
          : `V${index + 1}`,
      name:
        typeof entry.name === "string" && entry.name
          ? entry.name
          : `V${index + 1}`,
      hidden: Boolean(entry.hidden),
      muted: Boolean(entry.muted),
      locked: Boolean(entry.locked),
      opacity: clamp(numberOr(entry.opacity, 1), 0, 1),
    }));
  return tracks.length > 0 ? tracks : fallback;
}

function parseAudioTracks(
  value: unknown,
  fallback: EditorAudioTrack[],
): EditorAudioTrack[] {
  if (!Array.isArray(value)) {
    return fallback;
  }
  const tracks = value
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object"))
    .map((entry, index) => ({
      id:
        typeof entry.id === "string" && entry.id
          ? entry.id
          : `A${index + 1}`,
      name:
        typeof entry.name === "string" && entry.name
          ? entry.name
          : `A${index + 1}`,
      volume: clamp(numberOr(entry.volume, 1), 0, 2),
      muted: Boolean(entry.muted),
      role: parseAudioTrackRole(entry.role),
      ducking: parseDucking(entry.ducking),
    }));
  return tracks.length > 0 ? tracks : fallback;
}

function parseAudioTrackRole(value: unknown): EditorAudioTrackRole {
  return value === "voz" ||
    value === "musica" ||
    value === "efectos" ||
    value === "neutral"
    ? value
    : defaultAudioTrackRole();
}

function parseDucking(value: unknown): EditorDucking {
  const fallback = defaultDucking();
  if (!value || typeof value !== "object") {
    return fallback;
  }
  const source = value as Record<string, unknown>;
  return {
    enabled: Boolean(source.enabled),
    reductionDb: clamp(numberOr(source.reductionDb, fallback.reductionDb), 0, 24),
    attackMs: clamp(numberOr(source.attackMs, fallback.attackMs), 1, 2000),
    releaseMs: clamp(numberOr(source.releaseMs, fallback.releaseMs), 10, 9000),
    sensitivity: clamp(
      numberOr(source.sensitivity, fallback.sensitivity),
      0,
      1,
    ),
  };
}

function parseAudioFx(value: unknown): EditorAudioFx {
  const fallback = defaultAudioFx();
  if (!value || typeof value !== "object") {
    return fallback;
  }
  const source = value as Record<string, unknown>;
  const eq = source.eqPreset;
  const eqPreset: EditorAudioEqPreset =
    eq === "voice" || eq === "warm" || eq === "bright" || eq === "flat"
      ? eq
      : "flat";
  const leveling = source.voiceLeveling;
  const voiceLeveling: EditorAudioFx["voiceLeveling"] =
    leveling === "normalize" ||
    leveling === "soft" ||
    leveling === "balanced" ||
    leveling === "strong" ||
    leveling === "music" ||
    leveling === "auto"
      ? leveling
      : "off";
  return {
    highpassHz: clamp(numberOr(source.highpassHz, 0), 0, 1000),
    denoiseDb: clamp(numberOr(source.denoiseDb, 0), 0, 40),
    denoiseNeural: Boolean(source.denoiseNeural),
    compressor: Boolean(source.compressor),
    eqPreset,
    voiceLeveling,
    deesser: Boolean(source.deesser),
    gateThresholdDb: normalizeGateThreshold(source.gateThresholdDb),
  };
}

function normalizeGateThreshold(value: unknown): number {
  const raw = numberOr(value, 0);
  if (raw >= -1) {
    return 0;
  }
  return clamp(raw, -60, -15);
}

function parseAssets(value: unknown): EditorAsset[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const assets: EditorAsset[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    if (typeof source.path !== "string" || !source.path) {
      continue;
    }
    const id =
      typeof source.id === "string" && source.id ? source.id : uid("asset");
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const kind =
      source.kind === "audio"
        ? "audio"
        : source.kind === "image"
          ? "image"
          : "video";
    assets.push({
      id,
      kind,
      path: source.path,
      name:
        typeof source.name === "string" && source.name
          ? source.name
          : fileName(source.path),
      durationSec: Math.max(0, numberOr(source.durationSec, 0)),
      width: Math.max(0, Math.round(numberOr(source.width, 0))),
      height: Math.max(0, Math.round(numberOr(source.height, 0))),
      fps:
        kind === "audio" || kind === "image"
          ? 0
          : Math.max(1, numberOr(source.fps, 30)),
      hasAudio: kind === "audio" || Boolean(source.hasAudio),
      isHdr: Boolean(source.isHdr),
      animated: Boolean(source.animated),
      hasAlpha: Boolean(source.hasAlpha),
      videoCodec:
        typeof source.videoCodec === "string"
          ? source.videoCodec
          : null,
      audioCodec:
        typeof source.audioCodec === "string" ? source.audioCodec : null,
      sampleRate:
        typeof source.sampleRate === "number" ? source.sampleRate : null,
      channels:
        typeof source.channels === "number" ? source.channels : null,
    });
  }
  return assets;
}

function parseClips(
  value: unknown,
  tracks: EditorVideoTrack[],
  assets: Map<string, EditorAsset>,
): EditorClip[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const trackIds = new Set(tracks.map((track) => track.id));
  const clips: EditorClip[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    if (typeof source.assetId !== "string" || !assets.has(source.assetId)) {
      continue;
    }
    const asset = assets.get(source.assetId)!;
    if (asset.kind === "audio") {
      continue;
    }
    const trackId =
      typeof source.trackId === "string" && trackIds.has(source.trackId)
        ? source.trackId
        : tracks[0].id;
    const isImageAsset = asset.kind === "image";
    const trimStart = Math.max(0, numberOr(source.trimStartSec, 0));
    const trimEnd = Math.max(
      trimStart + 0.05,
      numberOr(source.trimEndSec, asset.durationSec || trimStart + 0.05),
    );
    clips.push(normalizeClipTiming({
      id:
        typeof source.id === "string" && source.id
          ? source.id
          : uid("clip"),
      assetId: source.assetId,
      trackId,
      startSec: Math.max(0, numberOr(source.startSec, 0)),
      trimStartSec: trimStart,
      trimEndSec: trimEnd,
      fit:
        source.fit === "fill" || source.fit === "blur" || source.fit === "fit"
          ? source.fit
          : "fit",
      transform: parseTransform(source.transform, trackId === tracks[0]?.id),
      transitionIn: parseTransition(source.transitionIn),
      muted: Boolean(source.muted),
      volume: clamp(numberOr(source.volume, 1), 0, 2),
      videoFadeInSec: clamp(
        numberOr(source.videoFadeInSec, 0),
        0,
        trimEnd - trimStart,
      ),
      videoFadeOutSec: clamp(
        numberOr(source.videoFadeOutSec, 0),
        0,
        trimEnd - trimStart,
      ),
      audioFadeInSec: clamp(
        numberOr(source.audioFadeInSec, 0),
        0,
        trimEnd - trimStart,
      ),
      audioFadeOutSec: clamp(
        numberOr(source.audioFadeOutSec, 0),
        0,
        trimEnd - trimStart,
      ),
      volumeKeyframes: normalizeVolumeKeyframes(
        source.volumeKeyframes,
        trimEnd - trimStart,
      ),
      audioFx: parseAudioFx(source.audioFx),
      speed: isImageAsset
        ? 1
        : clampSpeed(numberOr(source.speed, DEFAULT_CLIP_SPEED)),
      speedKeyframes: isImageAsset
        ? []
        : normalizeSpeedKeyframes(source.speedKeyframes),
      transformKeyframes: normalizeTransformKeyframes(
        source.transformKeyframes,
        trimEnd - trimStart,
      ),
      crop: normalizeCrop(source.crop),
      flipH: Boolean(source.flipH),
      flipV: Boolean(source.flipV),
      rotation: normalizeRotation(source.rotation),
      color: normalizeColor(source.color),
      chromaKey: normalizeChromaKey(source.chromaKey),
      lutPath:
        typeof source.lutPath === "string" && source.lutPath.trim()
          ? source.lutPath
          : null,
      lutIntensity: clamp(numberOr(source.lutIntensity, 100), 0, 100),
      stabilization: normalizeStabilization(
        source.stabilization ?? defaultStabilization(),
      ),
      trackers: normalizeTrackers(source.trackers),
    }));
  }
  return clips;
}

function parseAudioClips(
  value: unknown,
  tracks: EditorAudioTrack[],
  assets: Map<string, EditorAsset>,
): EditorAudioClip[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const trackIds = new Set(tracks.map((track) => track.id));
  const clips: EditorAudioClip[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    if (typeof source.assetId !== "string") {
      continue;
    }
    const asset = assets.get(source.assetId);
    if (!asset || asset.kind !== "audio") {
      continue;
    }
    const trackId =
      typeof source.trackId === "string" && trackIds.has(source.trackId)
        ? source.trackId
        : tracks[0].id;
    const trimStart = Math.max(0, numberOr(source.trimStartSec, 0));
    const maxEnd =
      asset.durationSec > 0 ? asset.durationSec : trimStart + 0.05;
    const trimEnd = Math.max(
      trimStart + 0.05,
      Math.min(numberOr(source.trimEndSec, maxEnd), maxEnd),
    );
    const duration = trimEnd - trimStart;
    clips.push(normalizeAudioClipTiming({
      id:
        typeof source.id === "string" && source.id
          ? source.id
          : uid("aclip"),
      assetId: source.assetId,
      trackId,
      startSec: Math.max(0, numberOr(source.startSec, 0)),
      trimStartSec: trimStart,
      trimEndSec: trimEnd,
      volume: clamp(numberOr(source.volume, 1), 0, 2),
      fadeInSec: clamp(numberOr(source.fadeInSec, 0), 0, duration),
      fadeOutSec: clamp(numberOr(source.fadeOutSec, 0), 0, duration),
      volumeKeyframes: normalizeVolumeKeyframes(
        source.volumeKeyframes,
        duration,
      ),
      audioFx: parseAudioFx(source.audioFx),
      speed: clampSpeed(numberOr(source.speed, DEFAULT_CLIP_SPEED)),
    }));
  }
  return clips;
}

function parseTransition(value: unknown): EditorTransition | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const source = value as Record<string, unknown>;
  const type = source.type;
  if (
    type !== "fade" &&
    type !== "fadeblack" &&
    type !== "fadewhite" &&
    type !== "slide-left" &&
    type !== "slide-right" &&
    type !== "slide-up" &&
    type !== "slide-down" &&
    type !== "wipe-left" &&
    type !== "wipe-right" &&
    type !== "wipe-up" &&
    type !== "wipe-down" &&
    type !== "circle" &&
    type !== "zoom"
  ) {
    return null;
  }
  return {
    type,
    durationSec: clamp(
      numberOr(source.durationSec, 0.5),
      MIN_TRANSITION_SEC,
      MAX_TRANSITION_SEC,
    ),
  };
}

function parseTitles(value: unknown): EditorTitleClip[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const titles: EditorTitleClip[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const source = entry as Record<string, unknown>;
    if (typeof source.text !== "string") {
      continue;
    }
    const startSec = Math.max(0, numberOr(source.startSec, 0));
    const endSec = Math.max(
      startSec + MIN_TITLE_SEC,
      numberOr(source.endSec, startSec + 3),
    );
    const duration = endSec - startSec;
    titles.push({
      id:
        typeof source.id === "string" && source.id
          ? source.id
          : uid("title"),
      trackId: TITLE_TRACK_ID,
      startSec,
      endSec,
      text: source.text,
      x: clamp(numberOr(source.x, 0.5), 0, 1),
      y: clamp(numberOr(source.y, 0.82), 0, 1),
      fontSize: clamp(numberOr(source.fontSize, 64), 12, 300),
      color: colorOr(source.color, "#ffffff"),
      background:
        typeof source.background === "string"
          ? colorOr(source.background, "#000000")
          : null,
      backgroundOpacity: clamp(numberOr(source.backgroundOpacity, 0.55), 0, 1),
      fontFamily:
        typeof source.fontFamily === "string" && source.fontFamily
          ? source.fontFamily
          : "Inter",
      fontPath:
        typeof source.fontPath === "string" && source.fontPath.trim()
          ? source.fontPath
          : null,
      bold: source.bold !== false,
      italic: Boolean(source.italic),
      underline: Boolean(source.underline),
      fadeInSec: clamp(numberOr(source.fadeInSec, 0.2), 0, duration),
      fadeOutSec: clamp(numberOr(source.fadeOutSec, 0.2), 0, duration),
      anchor: parseAnchor(source.anchor),
    });
  }
  return titles;
}

function colorOr(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? value
    : fallback;
}

function parseTransform(  value: unknown,
  base: boolean,
): EditorTransform {
  if (!value || typeof value !== "object") {
    return base ? fullTransform() : pipTransform();
  }
  const source = value as Record<string, unknown>;
  return {
    x: clamp(numberOr(source.x, 0.55), -1, 2),
    y: clamp(numberOr(source.y, 0.55), -1, 2),
    width: clamp(numberOr(source.width, 0.4), 0.02, 4),
    height: clamp(numberOr(source.height, 0.4), 0.02, 4),
    opacity: clamp(numberOr(source.opacity, 1), 0, 1),
  };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

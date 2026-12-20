import {
  assetMaxClipDuration,
  audioClipDuration,
  audioClipEnd,
  clampSpeed,
  clipDuration,
  clipEffectiveSpeed,
  clipEnd,
  findAsset,
  isBaseTrack,
  MIN_CLIP_SEC,
  MIN_CLIP_SPEED,
  normalizeAudioClipTiming,
  normalizeClipTiming,
  pipTransform,
  trackIsLocked,
} from "./project";
import type { EditorAudioClip, EditorClip, EditorProject } from "./types";

export type ClipEdge = "start" | "end";

const EPSILON = 0.001;

/*
 * Todas las funciones parten del proyecto tal como estaba al empezar el
 * arrastre: así los clips desplazados vuelven a su sitio si el usuario
 * retrocede, y no se pierden keyframes ni fundidos por el camino.
 */

/**
 * Arrastra un borde de un clip de video o imagen. Encoger recorta; alargar
 * ralentiza la reproducción o, con `restore`, recupera material recortado.
 * Los clips siguientes se desplazan si el clip necesita su espacio.
 */
export function resizeVideoClip(
  base: EditorProject,
  clipId: string,
  side: ClipEdge,
  edgeSec: number,
  restore: boolean,
): EditorClip[] {
  const clip = base.clips.find((item) => item.id === clipId);
  const asset = clip ? findAsset(base, clip.assetId) : null;
  if (!clip || !asset) {
    return base.clips;
  }
  const ordered = trackClips(base.clips, clip.trackId);
  const index = ordered.indexOf(clip);
  const end = clipEnd(clip);
  let edge = edgeSec;
  if (side === "start") {
    const previous = ordered[index - 1];
    const limit = previous
      ? clipEnd(previous) - originalOverlap(previous, clip)
      : 0;
    edge = Math.max(0, limit, edge);
  }
  const wanted = side === "start" ? end - edge : edge - clip.startSec;

  let resized: EditorClip;
  if (asset.kind === "image") {
    const length = Math.min(
      assetMaxClipDuration(asset) - clip.trimStartSec,
      Math.max(MIN_CLIP_SEC, wanted),
    );
    resized = { ...clip, trimEndSec: clip.trimStartSec + length };
  } else {
    const timing = resizeTiming(
      clip,
      clipDuration(clip),
      clipEffectiveSpeed(clip),
      assetMaxClipDuration(asset),
      side,
      wanted,
      restore,
      clip.speedKeyframes.map((point) => point.speed),
    );
    const { stretch } = timing;
    resized = {
      ...clip,
      trimStartSec: timing.trimStartSec,
      trimEndSec: timing.trimEndSec,
    };
    if (stretch > 1) {
      resized = {
        ...resized,
        speed: clampSpeed(clip.speed / stretch),
        speedKeyframes: clip.speedKeyframes.map((point) => ({
          ...point,
          speed: point.speed / stretch,
        })),
        transformKeyframes: scaleTimes(clip.transformKeyframes, stretch),
        volumeKeyframes: scaleTimes(clip.volumeKeyframes, stretch),
      };
    }
  }
  if (side === "start") {
    resized = {
      ...resized,
      startSec: Math.max(0, end - clipDuration(resized)),
    };
  }
  resized = normalizeClipTiming(resized);

  const starts = new Map<string, number>();
  pushForward(resized, clip, ordered.slice(index + 1), ordered, starts);
  return base.clips.map((item) =>
    item.id === clipId ? resized : withStart(item, starts),
  );
}

/** Igual que `resizeVideoClip`; los audios sí pueden superponerse. */
export function resizeAudioClip(
  base: EditorProject,
  clipId: string,
  side: ClipEdge,
  edgeSec: number,
  restore: boolean,
): EditorAudioClip | null {
  const clip = base.audioClips.find((item) => item.id === clipId);
  const asset = clip ? findAsset(base, clip.assetId) : null;
  if (!clip || !asset) {
    return null;
  }
  const end = audioClipEnd(clip);
  const edge = Math.max(0, edgeSec);
  const timing = resizeTiming(
    clip,
    audioClipDuration(clip),
    clampSpeed(clip.speed),
    assetMaxClipDuration(asset),
    side,
    side === "start" ? end - edge : edge - clip.startSec,
    restore,
    [],
  );
  const resized: EditorAudioClip = {
    ...clip,
    trimStartSec: timing.trimStartSec,
    trimEndSec: timing.trimEndSec,
    speed: clampSpeed(clip.speed / timing.stretch),
    volumeKeyframes: scaleTimes(clip.volumeKeyframes, timing.stretch),
  };
  if (side === "start") {
    resized.startSec = Math.max(0, end - audioClipDuration(resized));
  }
  return normalizeAudioClipTiming(resized);
}

/**
 * Coloca un clip en `startSec` y reacomoda los demás de esa pista. En un
 * espacio libre no se mueve nada más; si cae sobre otro clip, se inserta antes
 * o después de él. Las transiciones entre clips contiguos se conservan.
 */
export function moveVideoClip(
  base: EditorProject,
  clipId: string,
  targetTrackId: string,
  startSec: number,
): EditorClip[] {
  const clip = base.clips.find((item) => item.id === clipId);
  if (!clip) {
    return base.clips;
  }
  const trackId = trackIsLocked(base, targetTrackId)
    ? clip.trackId
    : targetTrackId;
  const sameTrack = trackId === clip.trackId;
  const ordered = trackClips(base.clips, trackId);
  const others = ordered.filter((item) => item.id !== clipId);
  const originalIndex = ordered.indexOf(clip);
  const length = clipDuration(clip);
  const wanted = Math.max(0, startSec);
  const starts = new Map<string, number>();
  let placed = wanted;

  const collides = others.some((item) => {
    const overlap =
      Math.min(wanted + length, clipEnd(item)) -
      Math.max(wanted, item.startSec);
    const allowed =
      item.startSec <= wanted
        ? pairOverlap(ordered, item, clip)
        : pairOverlap(ordered, clip, item);
    return overlap > allowed + EPSILON;
  });

  if (collides) {
    const wasAfter = (item: EditorClip) =>
      sameTrack && ordered.indexOf(item) > originalIndex;
    const before: EditorClip[] = [];
    const after: EditorClip[] = [];
    for (const item of others) {
      const center = item.startSec + clipDuration(item) / 2;
      // Se cruza un clip cuando el borde que avanza pasa por su centro.
      const leading = wasAfter(item) ? wanted + length : wanted;
      (center <= leading ? before : after).push(item);
    }
    const previous = before[before.length - 1];
    const next = after[0];
    const hopped = before.filter(wasAfter);
    const reorders =
      hopped.length > 0 && wanted < clipEnd(previous) - EPSILON;
    if (reorders) {
      const shift = Math.min(length, hopped[0].startSec - clip.startSec);
      for (const item of hopped) {
        starts.set(item.id, item.startSec - shift);
      }
    }
    const previousEnd = previous
      ? (starts.get(previous.id) ?? previous.startSec) +
        clipDuration(previous) -
        pairOverlap(ordered, previous, clip)
      : 0;
    placed = reorders
      ? previousEnd
      : Math.max(
          previousEnd,
          next ? Math.min(wanted, next.startSec) : wanted,
        );
    pushForward({ ...clip, startSec: placed }, clip, after, ordered, starts);
  }

  let transform = clip.transform;
  if (
    !sameTrack &&
    !isBaseTrack(base, trackId) &&
    transform.width >= 0.98 &&
    transform.height >= 0.98
  ) {
    transform = pipTransform();
  }
  return base.clips.map((item) =>
    item.id === clipId
      ? { ...item, startSec: placed, trackId, transform }
      : withStart(item, starts),
  );
}

/** Ajusta el inicio para que cualquiera de los dos bordes se imante. */
export function snapRange(
  startSec: number,
  lengthSec: number,
  candidates: number[],
  pxPerSec: number,
  thresholdPx = 8,
): number {
  let best = startSec;
  let bestDistance = thresholdPx / Math.max(1, pxPerSec);
  for (const candidate of candidates) {
    for (const start of [candidate, candidate - lengthSec]) {
      const distance = Math.abs(start - startSec);
      if (start >= 0 && distance < bestDistance) {
        best = start;
        bestDistance = distance;
      }
    }
  }
  return Math.max(0, best);
}

function resizeTiming(
  clip: { trimStartSec: number; trimEndSec: number; speed: number },
  length: number,
  effectiveSpeed: number,
  sourceLength: number,
  side: ClipEdge,
  wanted: number,
  restore: boolean,
  rampSpeeds: number[],
): { trimStartSec: number; trimEndSec: number; stretch: number } {
  const speed = Math.max(EPSILON, effectiveSpeed);
  const next = Math.max(Math.min(MIN_CLIP_SEC, length), wanted);
  if (next > length && !restore) {
    const slowest = Math.min(
      ...(rampSpeeds.length > 0 ? rampSpeeds : [clampSpeed(clip.speed)]),
    );
    const stretch = Math.max(
      1,
      Math.min(next / Math.max(EPSILON, length), slowest / MIN_CLIP_SPEED),
    );
    return {
      trimStartSec: clip.trimStartSec,
      trimEndSec: clip.trimEndSec,
      stretch,
    };
  }
  const span = next * speed;
  return side === "start"
    ? {
        trimStartSec: Math.max(0, clip.trimEndSec - span),
        trimEndSec: clip.trimEndSec,
        stretch: 1,
      }
    : {
        trimStartSec: clip.trimStartSec,
        trimEndSec: Math.min(
          Math.max(sourceLength, clip.trimEndSec),
          clip.trimStartSec + span,
        ),
        stretch: 1,
      };
}

function scaleTimes<T extends { timeSec: number }>(
  points: T[],
  factor: number,
): T[] {
  return (points ?? []).map((point) => ({
    ...point,
    timeSec: point.timeSec * factor,
  }));
}

function trackClips(clips: EditorClip[], trackId: string): EditorClip[] {
  return clips
    .filter((item) => item.trackId === trackId)
    .sort((left, right) => left.startSec - right.startSec);
}

function originalOverlap(left: EditorClip, right: EditorClip): number {
  return Math.max(0, clipEnd(left) - right.startSec);
}

/** Superposición permitida: la que ya tenían dos clips contiguos. */
function pairOverlap(
  ordered: EditorClip[],
  left: EditorClip,
  right: EditorClip,
): number {
  const index = ordered.indexOf(left);
  return index >= 0 && ordered[index + 1] === right
    ? originalOverlap(left, right)
    : 0;
}

/** Empuja hacia delante solo los clips que hagan falta. */
function pushForward(
  moved: EditorClip,
  original: EditorClip,
  following: EditorClip[],
  ordered: EditorClip[],
  starts: Map<string, number>,
) {
  let left = original;
  let cursor = clipEnd(moved);
  for (const item of following) {
    const start = Math.max(
      item.startSec,
      cursor - pairOverlap(ordered, left, item),
    );
    if (start > item.startSec + EPSILON) {
      starts.set(item.id, start);
    }
    cursor = start + clipDuration(item);
    left = item;
  }
}

function withStart(
  clip: EditorClip,
  starts: Map<string, number>,
): EditorClip {
  const startSec = starts.get(clip.id);
  return startSec === undefined ? clip : { ...clip, startSec };
}

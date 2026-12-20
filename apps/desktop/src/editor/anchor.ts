import {
  clipDuration,
  clipEnd,
  findAsset,
  sourceOffsetForClipElapsed,
  transformAtClipTime,
} from "./project";
import {
  apply,
  mapQuad,
  multiply,
  quadPoints,
  sourceToCanvas,
  trackerMotionAt,
} from "./tracking";
import type { Point } from "./tracking";
import type {
  EditorAnchor,
  EditorClip,
  EditorGraphic,
  EditorProject,
  EditorTitleClip,
  EditorTracker,
} from "./types";

/*
 * Títulos y gráficos anclados a una zona. Su posición guardada es la que
 * tenían al anclarlos; el ancla recuerda dónde estaba la zona en ese momento
 * y de ahí sale cuánto hay que moverlos en cada instante.
 */

type ZoneState = {
  /** Centro en el lienzo, 0–1. */
  x: number;
  y: number;
  /** Tamaño respecto al alto del lienzo. */
  size: number;
  /** Grados, en el sentido del reloj. */
  angle: number;
};

export type AnchorPose = {
  x: number;
  y: number;
  scale: number;
  angle: number;
};

export type AnchorTarget = {
  clip: EditorClip;
  tracker: EditorTracker;
  /** La estabilización mueve la imagen y el ancla no lo sabría. */
  stabilized: boolean;
};

export function anchorTargets(project: EditorProject): AnchorTarget[] {
  const seen = new Set<string>();
  return project.clips.flatMap((clip) =>
    clip.trackers.flatMap((tracker) => {
      // Al dividir un clip las dos mitades llevan la misma zona.
      if (seen.has(tracker.id)) {
        return [];
      }
      seen.add(tracker.id);
      return [{ clip, tracker, stabilized: clip.stabilization.preset !== "off" }];
    }),
  );
}

function zoneStateAt(
  project: EditorProject,
  trackerId: string,
  time: number,
  snapToFrames: boolean,
): ZoneState | null {
  let clip: EditorClip | null = null;
  let tracker: EditorTracker | null = null;
  let distance = Infinity;
  for (const item of project.clips) {
    const found = item.trackers.find((entry) => entry.id === trackerId);
    const away =
      time < item.startSec
        ? item.startSec - time
        : Math.max(0, time - clipEnd(item) + 1e-6);
    if (found && away < distance) {
      clip = item;
      tracker = found;
      distance = away;
    }
  }
  const asset = clip ? findAsset(project, clip.assetId) : null;
  if (!clip || !tracker || !asset) {
    return null;
  }
  const elapsed = Math.max(
    0,
    Math.min(clipDuration(clip), time - clip.startSec),
  );
  const offset = sourceOffsetForClipElapsed(clip, elapsed);
  let sourceTime = clip.trimStartSec + offset;
  if (snapToFrames && asset.fps > 0) {
    // El fotograma que la exportación enseña en ese instante.
    const first = Math.ceil(clip.trimStartSec * asset.fps - 0.01);
    sourceTime = (first + Math.floor(offset * asset.fps + 0.01)) / asset.fps;
  }
  const { width, height } = project.canvas;
  const toCanvas = multiply(
    sourceToCanvas(
      clip,
      asset,
      project.canvas,
      transformAtClipTime(clip, elapsed),
      project.videoTracks[0]?.id === clip.trackId,
    ),
    trackerMotionAt(tracker, sourceTime),
  );
  const corners = quadPoints(mapQuad(toCanvas, tracker.refQuad)).map(
    ([x, y]): Point => [x * width, y * height],
  );
  const reference = quadPoints(tracker.refQuad);
  const mean = (axis: 0 | 1) =>
    reference.reduce((sum, point) => sum + point[axis], 0) / 4;
  const [x, y] = apply(toCanvas, [mean(0), mean(1)]);
  const area = corners.reduce((sum, [ax, ay], index) => {
    const [bx, by] = corners[(index + 1) % 4];
    return sum + (ax * by - bx * ay) / 2;
  }, 0);
  const [a, b, c, d] = corners;
  const angle =
    (Math.atan2(b[1] + c[1] - a[1] - d[1], b[0] + c[0] - a[0] - d[0]) * 180) /
    Math.PI;
  const size = Math.sqrt(Math.abs(area)) / height;
  return [x, y, size, angle].every(Number.isFinite) && size > 0
    ? { x, y, size, angle }
    : null;
}

export function makeAnchor(
  project: EditorProject,
  trackerId: string,
  time: number,
): EditorAnchor | null {
  const zone = zoneStateAt(project, trackerId, time, false);
  return zone
    ? {
        trackerId,
        followScale: true,
        followRotation: true,
        refX: zone.x,
        refY: zone.y,
        refSize: zone.size,
        refAngle: zone.angle,
      }
    : null;
}

/** Dónde queda un punto anclado, o null si no hay ancla o falta su zona. */
export function anchorPoseAt(
  project: EditorProject,
  anchor: EditorAnchor | null | undefined,
  x: number,
  y: number,
  time: number,
  snapToFrames = false,
): AnchorPose | null {
  const zone = anchor
    ? zoneStateAt(project, anchor.trackerId, time, snapToFrames)
    : null;
  if (!anchor || !zone) {
    return null;
  }
  const { width, height } = project.canvas;
  const scale = anchor.followScale
    ? Math.max(0.05, Math.min(20, zone.size / anchor.refSize))
    : 1;
  const turn = anchor.followRotation ? zone.angle - anchor.refAngle : 0;
  const angle = turn - 360 * Math.round(turn / 360);
  const cos = Math.cos((angle * Math.PI) / 180) * scale;
  const sin = Math.sin((angle * Math.PI) / 180) * scale;
  const dx = (x - anchor.refX) * width;
  const dy = (y - anchor.refY) * height;
  return {
    x: zone.x + (dx * cos - dy * sin) / width,
    y: zone.y + (dx * sin + dy * cos) / height,
    scale,
    angle,
  };
}

/** Deshace escala y giro de un arrastre hecho sobre la vista previa. */
export function unanchorDelta(
  pose: AnchorPose | null,
  deltaX: number,
  deltaY: number,
): [number, number] {
  if (!pose) {
    return [deltaX, deltaY];
  }
  const cos = Math.cos((pose.angle * Math.PI) / 180) / pose.scale;
  const sin = Math.sin((pose.angle * Math.PI) / 180) / pose.scale;
  return [deltaX * cos + deltaY * sin, -deltaX * sin + deltaY * cos];
}

export function titlePose(
  project: EditorProject,
  title: EditorTitleClip,
  time: number,
  snapToFrames = false,
): AnchorPose | null {
  return anchorPoseAt(
    project,
    title.anchor,
    title.x,
    title.y,
    time,
    snapToFrames,
  );
}

/** Pose del centro de la caja del gráfico. */
export function graphicPose(
  project: EditorProject,
  graphic: EditorGraphic,
  time: number,
  snapToFrames = false,
): AnchorPose | null {
  return graphic.kind === "progress"
    ? null
    : anchorPoseAt(
        project,
        graphic.anchor,
        graphic.x + graphic.width / 2,
        graphic.y + graphic.height / 2,
        time,
        snapToFrames,
      );
}

/**
 * Añade a títulos y gráficos anclados su recorrido fotograma a fotograma, que
 * es lo que usa la exportación: así coincide con la vista previa.
 */
export function withAnchorPaths(project: EditorProject): EditorProject {
  const fps = Math.max(1, project.canvas.fps);
  const path = (
    startSec: number,
    endSec: number,
    pose: (time: number) => AnchorPose | null,
  ): number[][] | undefined => {
    const frames: number[][] = [];
    let turns = 0;
    const last = Math.ceil(endSec * fps - 0.01);
    for (let n = Math.floor(startSec * fps + 0.01); n <= last; n += 1) {
      const at = pose(n / fps);
      if (!at) {
        return undefined;
      }
      // Sin saltos de 360°: la exportación interpola entre fotogramas.
      const before = frames[frames.length - 1]?.[4] ?? at.angle;
      turns = Math.round((before - at.angle) / 360) * 360;
      frames.push([n / fps, at.x, at.y, at.scale, at.angle + turns]);
    }
    return frames;
  };
  return {
    ...project,
    titles: project.titles.map((title) =>
      title.anchor
        ? {
            ...title,
            anchorPath: path(title.startSec, title.endSec, (time) =>
              titlePose(project, title, time, true),
            ),
          }
        : title,
    ),
    graphics: (project.graphics ?? []).map((graphic) =>
      graphic.anchor
        ? {
            ...graphic,
            anchorPath: path(graphic.startSec, graphic.endSec, (time) =>
              graphicPose(project, graphic, time, true),
            ),
          }
        : graphic,
    ),
  };
}

export function parseAnchor(value: unknown): EditorAnchor | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const source = value as Record<string, unknown>;
  const numbers = [
    source.refX,
    source.refY,
    source.refSize,
    source.refAngle,
  ].map(Number);
  if (
    typeof source.trackerId !== "string" ||
    !source.trackerId ||
    !numbers.every(Number.isFinite) ||
    numbers[2] <= 0
  ) {
    return null;
  }
  return {
    trackerId: source.trackerId,
    followScale: source.followScale !== false,
    followRotation: source.followRotation !== false,
    refX: numbers[0],
    refY: numbers[1],
    refSize: numbers[2],
    refAngle: numbers[3],
  };
}

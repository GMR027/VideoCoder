import { sourceOffsetForClipElapsed } from "./project";
import {
  apply,
  expandPoints,
  invert,
  isTrackerActive,
  mapQuad,
  multiply,
  quadPoints,
  quadToQuad,
  trackerContentQuad,
  trackerMotionAt,
  shapeOutline,
  UNIT_QUAD,
} from "./tracking";
import type { Matrix, Point } from "./tracking";
import type {
  EditorAsset,
  EditorClip,
  EditorTracker,
  TrackerContent,
} from "./types";

/*
 * Dibuja las zonas con seguimiento sobre el fotograma original, antes de
 * recortar o encuadrar, igual que la exportación (tracking/render.rs).
 */

export type Drawable = {
  source: CanvasImageSource;
  width: number;
  height: number;
};

/** Lienzos reutilizables de un clip. */
export type TrackerScratch = {
  frame: HTMLCanvasElement;
  layer: HTMLCanvasElement;
  mask: HTMLCanvasElement;
  small: HTMLCanvasElement;
};

const MAX_SIDE = 1280;
/** Divisiones de la malla con la que se imita la perspectiva. */
const MESH = 10;

export function makeTrackerScratch(): TrackerScratch {
  const canvas = () => document.createElement("canvas");
  return { frame: canvas(), layer: canvas(), mask: canvas(), small: canvas() };
}

function trackerDraws(tracker: EditorTracker, timeSec: number): boolean {
  const { kind, assetId } = tracker.content;
  return (
    isTrackerActive(tracker, timeSec) &&
    tracker.opacity > 0.001 &&
    kind !== "none" &&
    ((kind !== "image" && kind !== "video") || assetId !== null)
  );
}

/** Instante del contenido insertado, o null si en ese momento no se muestra. */
export function contentTimeAt(
  tracker: EditorTracker,
  sourceTime: number,
  assetDuration: number,
): number | null {
  const { content } = tracker;
  const length = Math.max(0.04, assetDuration - content.contentStartSec);
  const start = Math.max(tracker.startSec, content.anchorSec);
  const elapsed = Math.max(0, sourceTime - start);
  if (elapsed < length) {
    return content.contentStartSec + elapsed;
  }
  if (content.onEnd === "hide") {
    return null;
  }
  return (
    content.contentStartSec +
    (content.onEnd === "loop" ? elapsed % length : length - 0.04)
  );
}

/** Si el contenido ya terminó y se queda en su último fotograma. */
export function isContentFrozen(
  tracker: EditorTracker,
  sourceTime: number,
  assetDuration: number,
): boolean {
  const { content } = tracker;
  const start = Math.max(tracker.startSec, content.anchorSec);
  return (
    content.onEnd === "freeze" &&
    sourceTime - start >= Math.max(0.04, assetDuration - content.contentStartSec)
  );
}

/** Instante del archivo que está mostrando el clip. */
export function shownSourceTime(
  clip: EditorClip,
  elapsed: number,
  video: HTMLVideoElement | undefined,
  /** Segundo del original en el que empieza el archivo que se reproduce. */
  mediaStartSec: number,
): number {
  if (video && video.readyState >= 2) {
    // El elemento puede ir algo desfasado del cabezal: manda lo que se ve.
    return mediaStartSec + video.currentTime;
  }
  return clip.trimStartSec + sourceOffsetForClipElapsed(clip, elapsed);
}

function resize(canvas: HTMLCanvasElement, width: number, height: number) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (canvas.width !== w) {
    canvas.width = w;
  }
  if (canvas.height !== h) {
    canvas.height = h;
  }
  const context = canvas.getContext("2d");
  if (context) {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.imageSmoothingEnabled = true;
    context.clearRect(0, 0, w, h);
  }
  return context;
}

export function drawTrackers(
  clip: EditorClip,
  base: Drawable,
  timeSec: number,
  scratch: TrackerScratch,
  mediaFor: (tracker: EditorTracker) => Drawable | null,
): Drawable {
  const active = clip.trackers.filter((item) => trackerDraws(item, timeSec));
  if (active.length === 0) {
    return base;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(base.width, base.height));
  const width = Math.max(2, Math.round(base.width * scale));
  const height = Math.max(2, Math.round(base.height * scale));
  const frame = resize(scratch.frame, width, height);
  if (!frame) {
    return base;
  }
  frame.drawImage(base.source, 0, 0, width, height);

  for (const tracker of active) {
    const { content } = tracker;
    const media =
      content.kind === "image" || content.kind === "video"
        ? mediaFor(tracker)
        : null;
    if ((content.kind === "image" || content.kind === "video") && !media) {
      continue;
    }
    const layer = resize(scratch.layer, width, height);
    if (!layer) {
      continue;
    }
    const motion = trackerMotionAt(tracker, timeSec);
    const toPixels: Matrix = multiply(
      [width, 0, 0, 0, height, 0, 0, 0, 1],
      motion,
    );
    if (media) {
      drawWarped(
        layer,
        media,
        mapQuad(toPixels, uprightQuad(trackerContentQuad(tracker), clip)),
        content.fit,
        zoneAspect(uprightQuad(trackerContentQuad(tracker), clip), base),
      );
    } else if (content.kind === "solid") {
      layer.fillStyle = content.color;
      layer.fillRect(0, 0, width, height);
    } else {
      drawEffect(layer, scratch, content, width, height);
    }

    const outline = expandPoints(
      shapeOutline(tracker.shape),
      tracker.expand,
    ).map((point) => apply(toPixels, point));
    const invertZone = content.invert && !media;
    const feather = (tracker.feather / 100) * 0.05 * height;
    // El borde suave se calcula en pequeño y se amplía: es igual de suave.
    const soft = feather > 0.3 ? Math.max(1, feather / LOW_SIGMA) : 1;
    const maskWidth = Math.max(2, Math.round(width / soft));
    const maskHeight = Math.max(2, Math.round(height / soft));
    const mask = resize(scratch.mask, maskWidth, maskHeight);
    if (!mask || outline.length < 3) {
      continue;
    }
    mask.scale(maskWidth / width, maskHeight / height);
    mask.fillStyle = "#fff";
    if (invertZone) {
      mask.fillRect(0, 0, width, height);
      mask.globalCompositeOperation = "destination-out";
    }
    mask.beginPath();
    outline.forEach((point, index) =>
      index === 0 ? mask.moveTo(...point) : mask.lineTo(...point),
    );
    mask.closePath();
    mask.fill();
    if (feather > 0.3) {
      softenCanvas(mask, maskWidth, maskHeight, feather / soft, true);
    }
    layer.globalCompositeOperation = "destination-in";
    layer.drawImage(scratch.mask, 0, 0, width, height);

    frame.globalAlpha = tracker.opacity;
    frame.drawImage(scratch.layer, 0, 0);
    frame.globalAlpha = 1;
  }
  return { source: scratch.frame, width, height };
}

/** Desenfoca o pixela todo el fotograma; después se recorta a la zona. */
function drawEffect(
  layer: CanvasRenderingContext2D,
  scratch: TrackerScratch,
  content: TrackerContent,
  width: number,
  height: number,
) {
  const amount = (Math.max(1, content.strength) / 100) * Math.min(width, height);
  if (content.kind === "pixelate") {
    const block = Math.max(1, amount * 0.12);
    const columns = Math.max(2, Math.round(width / block));
    const rows = Math.max(2, Math.round(height / block));
    shrink(scratch, columns, rows);
    layer.imageSmoothingEnabled = false;
    layer.drawImage(scratch.small, 0, 0, columns, rows, 0, 0, width, height);
    layer.imageSmoothingEnabled = true;
    return;
  }
  const sigma = Math.max(0.5, amount * 0.06);
  const factor = Math.max(2, sigma / LOW_SIGMA);
  const w = Math.max(2, Math.round(width / factor));
  const h = Math.max(2, Math.round(height / factor));
  const small = shrink(scratch, w, h);
  if (small) {
    softenCanvas(small, w, h, sigma / factor, false);
  }
  layer.drawImage(scratch.small, 0, 0, w, h, 0, 0, width, height);
}

/**
 * Promedia el fotograma hasta `width`×`height`. Pasa primero a un múltiplo
 * exacto y luego va por mitades, para que cada celda promedie solo lo suyo.
 */
function shrink(scratch: TrackerScratch, width: number, height: number) {
  let source: HTMLCanvasElement = scratch.frame;
  const halvings = (from: number, to: number) =>
    Math.max(0, Math.floor(Math.log2(from / to)));
  let stepsX = halvings(source.width, width);
  let stepsY = halvings(source.height, height);
  let context: CanvasRenderingContext2D | null = null;
  let left = Math.max(stepsX, stepsY);
  for (; left >= 0; left -= 1) {
    stepsX = Math.min(stepsX, left);
    stepsY = Math.min(stepsY, left);
    // Se alternan de modo que el último paso caiga siempre en `small`.
    const target = left % 2 === 0 ? scratch.small : scratch.mask;
    context = resize(target, width * 2 ** stepsX, height * 2 ** stepsY);
    context?.drawImage(source, 0, 0, target.width, target.height);
    source = target;
  }
  return context;
}

/** Desviación a la que se desenfoca en pequeño: media móvil de radio 2. */
const LOW_SIGMA = 2.449;

/**
 * Tres medias móviles por eje, casi una gaussiana. WebKitGTK no tiene
 * `ctx.filter`, así que se hace a mano sobre una imagen ya reducida.
 */
function softenCanvas(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  sigma: number,
  alphaOnly: boolean,
) {
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  const radius = Math.max(
    1,
    Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2),
  );
  const line = new Float32Array(Math.max(width, height));
  const values = new Float32Array(width * height);
  for (const channel of alphaOnly ? [3] : [0, 1, 2]) {
    for (let index = 0; index < values.length; index += 1) {
      values[index] = data[index * 4 + channel];
    }
    for (let pass = 0; pass < 3; pass += 1) {
      for (let y = 0; y < height; y += 1) {
        boxBlur(values, y * width, 1, width, radius, line);
      }
      for (let x = 0; x < width; x += 1) {
        boxBlur(values, x, width, height, radius, line);
      }
    }
    for (let index = 0; index < values.length; index += 1) {
      data[index * 4 + channel] = values[index];
    }
  }
  if (alphaOnly) {
    for (let index = 0; index < data.length; index += 4) {
      data[index] = data[index + 1] = data[index + 2] = 255;
    }
  }
  context.putImageData(image, 0, 0);
}

function boxBlur(
  values: Float32Array,
  start: number,
  stride: number,
  count: number,
  radius: number,
  line: Float32Array,
) {
  for (let index = 0; index < count; index += 1) {
    line[index] = values[start + index * stride];
  }
  const last = count - 1;
  let sum = line[0] * (radius + 1);
  for (let index = 1; index <= radius; index += 1) {
    sum += line[Math.min(last, index)];
  }
  const size = 2 * radius + 1;
  for (let index = 0; index < count; index += 1) {
    values[start + index * stride] = sum / size;
    sum +=
      line[Math.min(last, index + radius + 1)] -
      line[Math.max(0, index - radius)];
  }
}

/** Esquinas en el orden en que se ven, aunque el clip esté girado. */
function uprightQuad(
  quad: number[],
  clip: Pick<EditorClip, "flipH" | "flipV" | "rotation">,
): number[] {
  const points = quadPoints(quad);
  const turns = clip.rotation / 90;
  return [0, 1, 2, 3].flatMap((corner) => {
    let source = (corner + 4 - turns) % 4;
    if (clip.flipH) {
      source = [1, 0, 3, 2][source];
    }
    if (clip.flipV) {
      source = [3, 2, 1, 0][source];
    }
    return points[source];
  });
}

function zoneAspect(quad: number[], base: Drawable): number {
  const p = quadPoints(quad).map(
    ([x, y]): Point => [x * base.width, y * base.height],
  );
  const side = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  return (
    (side(p[0], p[1]) + side(p[3], p[2])) /
    Math.max(1e-6, side(p[0], p[3]) + side(p[1], p[2]))
  );
}

function drawWarped(
  context: CanvasRenderingContext2D,
  media: Drawable,
  quad: number[],
  fit: TrackerContent["fit"],
  zone: number,
) {
  const forward = quadToQuad(UNIT_QUAD, quad);
  if (!forward || !invert(forward)) {
    return;
  }
  const aspect = media.width / Math.max(1, media.height);
  const wide = aspect > zone;
  let scaleU = 1;
  let scaleV = 1;
  if (fit !== "stretch" && wide === (fit === "cover")) {
    scaleU = zone / aspect;
  } else if (fit !== "stretch") {
    scaleV = aspect / zone;
  }
  // Parte de la caja que ocupa el contenido y parte del contenido que se ve.
  const span = (scale: number) =>
    scale >= 1
      ? { from: 0.5 - 0.5 / scale, size: 1 / scale, at: 0, part: 1 }
      : { from: 0, size: 1, at: 0.5 - 0.5 * scale, part: scale };
  const u = span(scaleU);
  const v = span(scaleV);
  const map: Matrix = multiply(forward, [
    u.size,
    0,
    u.from,
    0,
    v.size,
    v.from,
    0,
    0,
    1,
  ]);
  const sx = u.at * media.width;
  const sy = v.at * media.height;
  const sw = u.part * media.width;
  const sh = v.part * media.height;
  const flat =
    Math.abs(map[6] / map[8]) < 1e-4 && Math.abs(map[7] / map[8]) < 1e-4;
  const steps = flat ? 1 : MESH;
  const cell = (column: number, row: number) => {
    const at = (x: number, y: number) =>
      apply(map, [(column + x) / steps, (row + y) / steps]);
    const a = at(0, 0);
    const b = at(1, 0);
    const c = at(1, 1);
    const d = at(0, 1);
    const triangle = (p: Point, q: Point, r: Point, upper: boolean) => {
      // Afín que lleva la celda de la imagen al triángulo.
      const right: Point = upper
        ? [q[0] - p[0], q[1] - p[1]]
        : [q[0] - r[0], q[1] - r[1]];
      const down: Point = upper
        ? [r[0] - q[0], r[1] - q[1]]
        : [r[0] - p[0], r[1] - p[1]];
      context.save();
      if (!flat) {
        // Un poco más grande que su sitio: evita rendijas entre triángulos.
        const center: Point = [
          (p[0] + q[0] + r[0]) / 3,
          (p[1] + q[1] + r[1]) / 3,
        ];
        context.beginPath();
        [p, q, r].forEach((point, index) => {
          const dx = point[0] - center[0];
          const dy = point[1] - center[1];
          const grow = 1 + 0.8 / Math.max(1, Math.hypot(dx, dy));
          const x = center[0] + dx * grow;
          const y = center[1] + dy * grow;
          if (index === 0) {
            context.moveTo(x, y);
          } else {
            context.lineTo(x, y);
          }
        });
        context.closePath();
        context.clip();
      }
      context.transform(right[0], right[1], down[0], down[1], p[0], p[1]);
      // Una muestra extra alrededor da con qué rellenar el borde ampliado.
      const extra = flat ? 0 : 0.06;
      const x0 = Math.max(0, (column - extra) / steps);
      const y0 = Math.max(0, (row - extra) / steps);
      const x1 = Math.min(1, (column + 1 + extra) / steps);
      const y1 = Math.min(1, (row + 1 + extra) / steps);
      context.drawImage(
        media.source,
        sx + x0 * sw,
        sy + y0 * sh,
        (x1 - x0) * sw,
        (y1 - y0) * sh,
        x0 * steps - column,
        y0 * steps - row,
        (x1 - x0) * steps,
        (y1 - y0) * steps,
      );
      context.restore();
    };
    triangle(a, b, c, true);
    if (!flat) {
      triangle(a, c, d, false);
    }
  };
  for (let row = 0; row < steps; row += 1) {
    for (let column = 0; column < steps; column += 1) {
      cell(column, row);
    }
  }
}

export type TrackerVideo = {
  key: string;
  clip: EditorClip;
  tracker: EditorTracker;
  asset: EditorAsset;
};

export function trackerMediaKey(clipId: string, trackerId: string): string {
  return `${clipId}:${trackerId}`;
}

/** Videos insertados que hacen falta para estos clips. */
export function trackerVideos(
  clips: EditorClip[],
  assets: EditorAsset[],
): TrackerVideo[] {
  return clips.flatMap((clip) =>
    clip.trackers.flatMap((tracker): TrackerVideo[] => {
      const asset =
        tracker.enabled && tracker.content.kind === "video"
          ? assets.find((item) => item.id === tracker.content.assetId)
          : undefined;
      return asset
        ? [{ key: trackerMediaKey(clip.id, tracker.id), clip, tracker, asset }]
        : [];
    }),
  );
}

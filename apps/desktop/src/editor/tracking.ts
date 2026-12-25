import type {
  EditorAsset,
  EditorCanvas,
  EditorClip,
  EditorTracker,
  EditorTransform,
  TrackerContent,
  TrackerMode,
  TrackerPoint,
  TrackerQuad,
  TrackerSample,
  TrackerShape,
  TrackerShapeKind,
  TrackOutcome,
} from "./types";

/*
 * Geometría del seguimiento. Debe dar lo mismo que
 * crates/vc-core/src/tracking/geometry.rs: la vista previa usa este archivo y
 * la exportación usa aquel.
 */

export type Point = [number, number];
/** Matriz 3×3 por filas. */
export type Matrix = number[];

export const IDENTITY: Matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const UNIT_QUAD: TrackerQuad = [0, 0, 1, 0, 1, 1, 0, 1];
const ELLIPSE_STEPS = 48;
const CURVE_STEPS = 12;
/** Media duración de un fotograma a 60 fps: dos muestras así son la misma. */
const SAME_TIME = 0.008;
const FOREVER = 1e9;

export function multiply(a: Matrix, b: Matrix): Matrix {
  const out: number[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      out.push(
        a[row * 3] * b[column] +
          a[row * 3 + 1] * b[column + 3] +
          a[row * 3 + 2] * b[column + 6],
      );
    }
  }
  return out;
}

export function invert(m: Matrix): Matrix | null {
  const c0 = m[4] * m[8] - m[5] * m[7];
  const c1 = m[5] * m[6] - m[3] * m[8];
  const c2 = m[3] * m[7] - m[4] * m[6];
  const det = m[0] * c0 + m[1] * c1 + m[2] * c2;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-14) {
    return null;
  }
  return [
    c0,
    m[2] * m[7] - m[1] * m[8],
    m[1] * m[5] - m[2] * m[4],
    c1,
    m[0] * m[8] - m[2] * m[6],
    m[2] * m[3] - m[0] * m[5],
    c2,
    m[1] * m[6] - m[0] * m[7],
    m[0] * m[4] - m[1] * m[3],
  ].map((value) => value / det);
}

export function apply(m: Matrix, point: Point): Point {
  const w = m[6] * point[0] + m[7] * point[1] + m[8] || 1e-12;
  return [
    (m[0] * point[0] + m[1] * point[1] + m[2]) / w,
    (m[3] * point[0] + m[4] * point[1] + m[5]) / w,
  ];
}

export function quadPoints(quad: TrackerQuad): Point[] {
  return [0, 2, 4, 6].map((index) => [quad[index], quad[index + 1]]);
}

export function mapQuad(m: Matrix, quad: TrackerQuad): TrackerQuad {
  return quadPoints(quad).flatMap((point) => apply(m, point));
}

/** Matriz que lleva el cuadrado unidad a un cuadrilátero. */
function unitToQuad(quad: TrackerQuad): Matrix | null {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = quad;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-14) {
    return null;
  }
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return [
    x1 - x0 + g * x1,
    x3 - x0 + h * x3,
    x0,
    y1 - y0 + g * y1,
    y3 - y0 + h * y3,
    y0,
    g,
    h,
    1,
  ];
}

export function quadToQuad(from: TrackerQuad, to: TrackerQuad): Matrix | null {
  const a = unitToQuad(from);
  const b = unitToQuad(to);
  const back = a && invert(a);
  return back && b ? multiply(b, back) : null;
}

/** Convexo, con la orientación original y sin colapsar. */
export function quadIsSane(quad: TrackerQuad): boolean {
  const points = quadPoints(quad);
  return points.every((a, index) => {
    const b = points[(index + 1) % 4];
    const c = points[(index + 2) % 4];
    return (
      (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 1e-9
    );
  });
}

export function boundsQuad(points: Point[]): TrackerQuad {
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const [left, right] = [Math.min(...xs), Math.max(...xs)];
  const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
  return [left, top, right, top, right, bottom, left, bottom];
}

export function shapeOutline(shape: TrackerShape): Point[] {
  const { points } = shape;
  if (shape.kind === "ellipse" && points.length === 4) {
    const map = unitToQuad(points.flatMap((point) => [point.x, point.y]));
    if (!map) {
      return [];
    }
    return Array.from({ length: ELLIPSE_STEPS }, (_, step) => {
      const angle = (step / ELLIPSE_STEPS) * Math.PI * 2;
      return apply(map, [
        0.5 + 0.5 * Math.cos(angle),
        0.5 + 0.5 * Math.sin(angle),
      ]);
    });
  }
  if (shape.kind !== "path") {
    return points.map((point) => [point.x, point.y]);
  }
  const out: Point[] = [];
  points.forEach((a, index) => {
    const b = points[(index + 1) % points.length];
    out.push([a.x, a.y]);
    if (!a.outX && !a.outY && !b.inX && !b.inY) {
      return;
    }
    const controls: Point[] = [
      [a.x, a.y],
      [a.x + a.outX, a.y + a.outY],
      [b.x + b.inX, b.y + b.inY],
      [b.x, b.y],
    ];
    for (let step = 1; step < CURVE_STEPS; step += 1) {
      const t = step / CURVE_STEPS;
      const s = 1 - t;
      const weights = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
      out.push([
        weights.reduce((sum, w, k) => sum + w * controls[k][0], 0),
        weights.reduce((sum, w, k) => sum + w * controls[k][1], 0),
      ]);
    }
  });
  return out;
}

export function quadAt(
  samples: TrackerSample[],
  timeSec: number,
): TrackerQuad | null {
  if (samples.length === 0) {
    return null;
  }
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (samples[middle].timeSec <= timeSec) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  if (low === 0) {
    return samples[0].quad;
  }
  const previous = samples[low - 1];
  const next = samples[low];
  if (!next || next.timeSec - previous.timeSec <= 1e-9) {
    return previous.quad;
  }
  const t =
    (timeSec - previous.timeSec) / (next.timeSec - previous.timeSec);
  return previous.quad.map((value, k) => value + (next.quad[k] - value) * t);
}

export function trackerQuadAt(
  tracker: EditorTracker,
  timeSec: number,
): TrackerQuad {
  return quadAt(tracker.samples, timeSec) ?? tracker.refQuad;
}

/** De la posición de referencia a la de un instante. */
export function trackerMotionAt(
  tracker: EditorTracker,
  timeSec: number,
): Matrix {
  return (
    quadToQuad(tracker.refQuad, trackerQuadAt(tracker, timeSec)) ?? IDENTITY
  );
}

export function trackerOutlineAt(
  tracker: EditorTracker,
  timeSec: number,
): Point[] {
  const motion = trackerMotionAt(tracker, timeSec);
  return shapeOutline(tracker.shape).map((point) => apply(motion, point));
}

/** Escala respecto al centro de la caja: `percent` crece por cada lado. */
export function expandPoints(points: Point[], percent: number): Point[] {
  if (points.length === 0 || Math.abs(percent) < 0.01) {
    return points;
  }
  const scale = Math.max(0.02, 1 + percent / 50);
  const box = boundsQuad(points);
  const x = (box[0] + box[4]) / 2;
  const y = (box[1] + box[5]) / 2;
  return points.map((point) => [
    x + (point[0] - x) * scale,
    y + (point[1] - y) * scale,
  ]);
}

/** Caja de referencia donde encaja la imagen o el video. */
export function trackerContentQuad(tracker: EditorTracker): TrackerQuad {
  const { kind } = tracker.shape;
  const quad =
    kind === "rect" || kind === "ellipse"
      ? tracker.refQuad
      : boundsQuad(shapeOutline(tracker.shape));
  return expandPoints(quadPoints(quad), tracker.expand).flat();
}

export function isTrackerActive(
  tracker: EditorTracker,
  timeSec: number,
): boolean {
  return (
    tracker.enabled &&
    timeSec >= tracker.startSec - 1e-4 &&
    timeSec <= tracker.endSec + 1e-4
  );
}

export function plainPoint(x: number, y: number): TrackerPoint {
  return { x, y, inX: 0, inY: 0, outX: 0, outY: 0 };
}

export function defaultTrackerContent(): TrackerContent {
  return {
    kind: "pixelate",
    invert: false,
    strength: 50,
    color: "#000000",
    assetId: null,
    fit: "cover",
    contentStartSec: 0,
    anchorSec: 0,
    onEnd: "loop",
  };
}

export function makeTracker(
  id: string,
  name: string,
  shape: TrackerShape,
): EditorTracker {
  const boxed = shape.kind === "rect" || shape.kind === "ellipse";
  return {
    id,
    name,
    enabled: true,
    mode: "object",
    shape,
    refQuad: boxed
      ? shape.points.flatMap((point) => [point.x, point.y])
      : boundsQuad(shapeOutline(shape)),
    startSec: 0,
    endSec: FOREVER,
    samples: [],
    content: defaultTrackerContent(),
    feather: 0,
    opacity: 1,
    expand: 0,
  };
}

function mapPoint(m: Matrix, point: TrackerPoint): TrackerPoint {
  const [x, y] = apply(m, [point.x, point.y]);
  const into = apply(m, [point.x + point.inX, point.y + point.inY]);
  const out = apply(m, [point.x + point.outX, point.y + point.outY]);
  return {
    x,
    y,
    inX: into[0] - x,
    inY: into[1] - y,
    outX: out[0] - x,
    outY: out[1] - y,
  };
}

/**
 * Lleva la zona a `quad` en un instante. Sin seguimiento ni claves se mueve
 * la forma entera. Si no, se guarda una clave en ese fotograma y la
 * corrección se reparte en rampa sobre el seguimiento automático hasta la
 * clave anterior y la siguiente: el recorrido se desplaza suavemente en vez de
 * saltar en un solo fotograma, y en los huecos sin seguimiento la zona se
 * anima de una clave a la otra.
 */
export function placeTracker(
  tracker: EditorTracker,
  timeSec: number,
  quad: TrackerQuad,
): EditorTracker {
  if (!quadIsSane(quad)) {
    return tracker;
  }
  if (tracker.samples.length === 0) {
    return moveShape(tracker, quad);
  }
  const current = trackerQuadAt(tracker, timeSec);
  const delta = quad.map((value, k) => value - current[k]);
  const others = tracker.samples.filter(
    (sample) => Math.abs(sample.timeSec - timeSec) > SAME_TIME,
  );
  const previous = neighbourKey(others, timeSec, "backward");
  const next = neighbourKey(others, timeSec, "forward");
  const samples = others.map((sample) => {
    if (sample.manual) {
      return sample;
    }
    const weight =
      sample.timeSec < timeSec
        ? previous
          ? (sample.timeSec - previous.timeSec) / (timeSec - previous.timeSec)
          : 1
        : next
          ? (next.timeSec - sample.timeSec) / (next.timeSec - timeSec)
          : 1;
    if (weight <= 0) {
      return sample;
    }
    const shifted = sample.quad.map(
      (value, k) => value + delta[k] * Math.min(1, weight),
    );
    return quadIsSane(shifted) ? { ...sample, quad: shifted } : sample;
  });
  samples.push({ timeSec, quad, confidence: 1, manual: true });
  samples.sort((a, b) => a.timeSec - b.timeSec);
  return { ...tracker, samples };
}

function moveShape(tracker: EditorTracker, quad: TrackerQuad): EditorTracker {
  const motion = quadToQuad(tracker.refQuad, quad);
  return motion
    ? {
        ...tracker,
        refQuad: quad,
        shape: {
          ...tracker.shape,
          points: tracker.shape.points.map((point) => mapPoint(motion, point)),
        },
      }
    : tracker;
}

/** Primera clave estrictamente antes o después de un instante. */
export function neighbourKey(
  samples: TrackerSample[],
  timeSec: number,
  direction: "forward" | "backward",
): TrackerSample | null {
  if (direction === "forward") {
    return (
      samples.find(
        (sample) => sample.manual && sample.timeSec > timeSec + SAME_TIME,
      ) ?? null
    );
  }
  for (let index = samples.length - 1; index >= 0; index -= 1) {
    const sample = samples[index];
    if (sample.manual && sample.timeSec < timeSec - SAME_TIME) {
      return sample;
    }
  }
  return null;
}

/** Clave en este instante, con `tolerance` de margen (medio fotograma). */
export function keyAt(
  tracker: EditorTracker,
  timeSec: number,
  tolerance = SAME_TIME,
): TrackerSample | null {
  return (
    tracker.samples.find(
      (sample) =>
        sample.manual && Math.abs(sample.timeSec - timeSec) <= tolerance,
    ) ?? null
  );
}

/** Fija la posición actual como clave, sin moverla. */
export function addKey(tracker: EditorTracker, timeSec: number): EditorTracker {
  const quad = trackerQuadAt(tracker, timeSec);
  const samples = tracker.samples.filter(
    (sample) => Math.abs(sample.timeSec - timeSec) > SAME_TIME,
  );
  samples.push({ timeSec, quad, confidence: 1, manual: true });
  samples.sort((a, b) => a.timeSec - b.timeSec);
  return { ...tracker, samples };
}

/**
 * Quita la clave de este instante. Si era lo único que había, la zona se
 * queda fija donde estaba esa clave.
 */
export function removeKey(
  tracker: EditorTracker,
  timeSec: number,
  tolerance = SAME_TIME,
): EditorTracker {
  const key = keyAt(tracker, timeSec, tolerance);
  if (!key) {
    return tracker;
  }
  const samples = tracker.samples.filter((sample) => sample !== key);
  if (samples.length === 0) {
    return moveShape({ ...tracker, samples }, key.quad);
  }
  return { ...tracker, samples };
}

/** Cambia los puntos de la forma, dados en la posición de un instante. */
export function editTrackerShape(
  tracker: EditorTracker,
  timeSec: number,
  points: TrackerPoint[],
): EditorTracker {
  const back = invert(trackerMotionAt(tracker, timeSec));
  if (!back) {
    return tracker;
  }
  const shape = {
    ...tracker.shape,
    points: points.map((point) => mapPoint(back, point)),
  };
  return {
    ...tracker,
    shape,
    // Con seguimiento, la caja de referencia ancla las muestras: no se toca.
    refQuad:
      tracker.samples.length === 0
        ? boundsQuad(shapeOutline(shape))
        : tracker.refQuad,
  };
}

export function trackerPointsAt(
  tracker: EditorTracker,
  timeSec: number,
): TrackerPoint[] {
  const motion = trackerMotionAt(tracker, timeSec);
  return tracker.shape.points.map((point) => mapPoint(motion, point));
}

/**
 * Sustituye lo que había por delante (o por detrás) del punto de partida,
 * hasta la clave siguiente si la hay. Si el seguimiento llega a esa clave, el
 * tramo se corrige en rampa para terminar justo en ella. Si se detuvo antes,
 * su último punto queda como clave: es el borde del tramo seguido.
 */
export function mergeTracking(
  tracker: EditorTracker,
  outcome: TrackOutcome,
  fromSec: number,
  direction: "forward" | "backward",
): EditorTracker {
  if (outcome.samples.length === 0 || outcome.stop === "lowTexture") {
    return tracker;
  }
  const forward = direction === "forward";
  const start = forward
    ? outcome.samples[0].timeSec
    : outcome.samples[outcome.samples.length - 1].timeSec;
  const limit = Math.abs(start - fromSec) < 0.1 ? start : fromSec;
  const key = neighbourKey(tracker.samples, limit, direction);
  let fresh = outcome.samples.map((sample) => ({ ...sample }));
  const endIndex = forward ? fresh.length - 1 : 0;
  const end = fresh[endIndex];

  if (
    key &&
    outcome.stop === "completed" &&
    Math.abs(end.timeSec - key.timeSec) < 0.1
  ) {
    const delta = key.quad.map((value, k) => value - end.quad[k]);
    const span = end.timeSec - limit;
    fresh = fresh.map((sample) => {
      const weight =
        Math.abs(span) > 1e-6 ? (sample.timeSec - limit) / span : 1;
      if (weight <= 0) {
        return sample;
      }
      return {
        ...sample,
        quad: sample.quad.map(
          (value, k) => value + delta[k] * Math.min(1, weight),
        ),
      };
    });
  } else if (outcome.stop !== "completed" && fresh.length > 1) {
    fresh[endIndex] = { ...end, manual: true };
  }
  if (key) {
    fresh = fresh.filter((sample) =>
      forward
        ? sample.timeSec < key.timeSec - SAME_TIME
        : sample.timeSec > key.timeSec + SAME_TIME,
    );
  }

  const kept = tracker.samples.filter((sample) =>
    forward
      ? sample.timeSec < limit - SAME_TIME ||
        (key !== null && sample.timeSec >= key.timeSec - SAME_TIME)
      : sample.timeSec > limit + SAME_TIME ||
        (key !== null && sample.timeSec <= key.timeSec + SAME_TIME),
  );
  return {
    ...tracker,
    samples: [...kept, ...fresh].sort((a, b) => a.timeSec - b.timeSec),
  };
}

const SHAPE_KINDS: TrackerShapeKind[] = ["rect", "ellipse", "polygon", "path"];
const CONTENT_KINDS: TrackerContent["kind"][] = [
  "none",
  "blur",
  "pixelate",
  "solid",
  "image",
  "video",
];

function num(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function oneOf<T>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

function validQuad(value: unknown): value is TrackerQuad {
  return (
    Array.isArray(value) &&
    value.length === 8 &&
    value.every((item) => typeof item === "number" && Number.isFinite(item))
  );
}

export function normalizeTrackers(value: unknown): EditorTracker[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((raw): EditorTracker[] => {
    if (!raw || typeof raw !== "object") {
      return [];
    }
    const source = raw as Record<string, unknown>;
    const shapeSource = (source.shape ?? {}) as Record<string, unknown>;
    const kind = oneOf(shapeSource.kind, SHAPE_KINDS, "rect");
    const points = (
      Array.isArray(shapeSource.points) ? shapeSource.points : []
    ).map((item): TrackerPoint => {
      const point = (item ?? {}) as Record<string, unknown>;
      const value = (key: string) => num(point[key], 0, -20, 20);
      return {
        x: value("x"),
        y: value("y"),
        inX: value("inX"),
        inY: value("inY"),
        outX: value("outX"),
        outY: value("outY"),
      };
    });
    const boxed = kind === "rect" || kind === "ellipse";
    if (
      typeof source.id !== "string" ||
      !validQuad(source.refQuad) ||
      (boxed ? points.length !== 4 : points.length < 3)
    ) {
      return [];
    }
    const content = (source.content ?? {}) as Record<string, unknown>;
    const fallback = defaultTrackerContent();
    return [
      {
        id: source.id,
        name: typeof source.name === "string" ? source.name : "Seguimiento",
        enabled: source.enabled !== false,
        mode: oneOf<TrackerMode>(source.mode, ["object", "surface"], "object"),
        shape: { kind, points },
        refQuad: source.refQuad,
        startSec: num(source.startSec, 0, 0, FOREVER),
        endSec: num(source.endSec, FOREVER, 0, FOREVER),
        samples: (Array.isArray(source.samples) ? source.samples : [])
          .filter(
            (sample) =>
              sample &&
              validQuad(sample.quad) &&
              Number.isFinite(sample.timeSec),
          )
          .map((sample) => ({
            timeSec: sample.timeSec,
            quad: sample.quad,
            confidence: num(sample.confidence, 1, 0, 1),
            manual: sample.manual === true,
          }))
          .sort((a, b) => a.timeSec - b.timeSec),
        content: {
          kind: oneOf(content.kind, CONTENT_KINDS, fallback.kind),
          invert: content.invert === true,
          strength: num(content.strength, fallback.strength, 1, 100),
          color:
            typeof content.color === "string" &&
            /^#[0-9a-f]{6}$/i.test(content.color)
              ? content.color
              : fallback.color,
          assetId:
            typeof content.assetId === "string" ? content.assetId : null,
          fit: oneOf(
            content.fit,
            ["stretch", "cover", "contain"] as const,
            fallback.fit,
          ),
          contentStartSec: num(content.contentStartSec, 0, 0, FOREVER),
          anchorSec: num(content.anchorSec, 0, 0, FOREVER),
          onEnd: oneOf(
            content.onEnd,
            ["loop", "freeze", "hide"] as const,
            fallback.onEnd,
          ),
        },
        feather: num(source.feather, 0, 0, 100),
        opacity: num(source.opacity, 1, 0, 1),
        expand: num(source.expand, 0, -50, 100),
      },
    ];
  });
}

/** Pasa un clip a otro archivo cuyo tiempo va desplazado `delta` segundos. */
export function shiftClipSource(
  clip: EditorClip,
  delta: number,
  durationSec: number,
): EditorClip {
  const trimStartSec = Math.max(0, clip.trimStartSec + delta);
  return {
    ...clip,
    trimStartSec,
    trimEndSec: Math.min(durationSec, clip.trimEndSec + delta),
    trackers: clip.trackers.map((tracker) => ({
      ...tracker,
      startSec: Math.max(0, tracker.startSec + delta),
      endSec: tracker.endSec + delta,
      samples: tracker.samples.map((sample) => ({
        ...sample,
        timeSec: sample.timeSec + delta,
      })),
      content: {
        ...tracker.content,
        anchorSec: tracker.content.anchorSec + delta,
      },
    })),
  };
}

/**
 * Del fotograma original (0–1) al lienzo (0–1), siguiendo el mismo orden que
 * la vista previa y la exportación: recorte, espejo, giro, encaje y
 * transformación.
 */
export function sourceToCanvas(
  clip: Pick<EditorClip, "crop" | "flipH" | "flipV" | "rotation" | "fit">,
  asset: Pick<EditorAsset, "width" | "height">,
  canvas: Pick<EditorCanvas, "width" | "height">,
  transform: EditorTransform,
  base: boolean,
): Matrix {
  const { crop } = clip;
  const keepX = Math.max(1e-4, 1 - crop.left - crop.right);
  const keepY = Math.max(1e-4, 1 - crop.top - crop.bottom);
  let m: Matrix = [
    1 / keepX,
    0,
    -crop.left / keepX,
    0,
    1 / keepY,
    -crop.top / keepY,
    0,
    0,
    1,
  ];
  if (clip.flipH) {
    m = multiply([-1, 0, 1, 0, 1, 0, 0, 0, 1], m);
  }
  if (clip.flipV) {
    m = multiply([1, 0, 0, 0, -1, 1, 0, 0, 1], m);
  }
  if (clip.rotation === 90) {
    m = multiply([0, -1, 1, 1, 0, 0, 0, 0, 1], m);
  } else if (clip.rotation === 180) {
    m = multiply([-1, 0, 1, 0, -1, 1, 0, 0, 1], m);
  } else if (clip.rotation === 270) {
    m = multiply([0, 1, 0, -1, 0, 1, 0, 0, 1], m);
  }
  const turned = clip.rotation === 90 || clip.rotation === 270;
  const width = Math.max(1, asset.width * keepX);
  const height = Math.max(1, asset.height * keepY);
  const aspect = turned ? height / width : width / height;
  // En la pista base la caja es el lienzo y la transformación va después.
  const box = base ? { x: 0, y: 0, width: 1, height: 1 } : transform;
  const boxAspect =
    (box.width * canvas.width) / Math.max(1e-6, box.height * canvas.height);
  const cover = base && clip.fit === "fill";
  const wide = aspect > boxAspect;
  const scaleX = wide === cover ? aspect / boxAspect : 1;
  const scaleY = wide === cover ? 1 : boxAspect / aspect;
  const w = box.width * scaleX;
  const h = box.height * scaleY;
  m = multiply(
    [
      w,
      0,
      box.x + (box.width - w) / 2,
      0,
      h,
      box.y + (box.height - h) / 2,
      0,
      0,
      1,
    ],
    m,
  );
  return base
    ? multiply(
        [
          transform.width,
          0,
          transform.x,
          0,
          transform.height,
          transform.y,
          0,
          0,
          1,
        ],
        m,
      )
    : m;
}

/** Reduce un trazo a mano alzada y lo convierte en curvas suaves. */
export function smoothStroke(raw: Point[], tolerance: number): TrackerPoint[] {
  const keep = simplifyClosed(raw, tolerance);
  return keep.map((point, index) => {
    const previous = keep[(index + keep.length - 1) % keep.length];
    const next = keep[(index + 1) % keep.length];
    const dx = next[0] - previous[0];
    const dy = next[1] - previous[1];
    const length = Math.hypot(dx, dy) || 1;
    const before = Math.hypot(point[0] - previous[0], point[1] - previous[1]);
    const after = Math.hypot(next[0] - point[0], next[1] - point[1]);
    return {
      x: point[0],
      y: point[1],
      inX: (-dx / length) * before * 0.33,
      inY: (-dy / length) * before * 0.33,
      outX: (dx / length) * after * 0.33,
      outY: (dy / length) * after * 0.33,
    };
  });
}

function simplifyClosed(raw: Point[], tolerance: number): Point[] {
  if (raw.length <= 4) {
    return raw;
  }
  // Partir por el punto más lejano evita degenerar al cerrar el trazo.
  let far = 0;
  raw.forEach((point, index) => {
    if (distance(point, raw[0]) > distance(raw[far], raw[0])) {
      far = index;
    }
  });
  const first = simplifyLine(raw.slice(0, far + 1), tolerance);
  const second = simplifyLine([...raw.slice(far), raw[0]], tolerance);
  return [...first.slice(0, -1), ...second.slice(0, -1)];
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function simplifyLine(points: Point[], tolerance: number): Point[] {
  if (points.length < 3) {
    return points;
  }
  const a = points[0];
  const b = points[points.length - 1];
  const length = distance(a, b);
  let worst = 0;
  let at = 0;
  for (let index = 1; index < points.length - 1; index += 1) {
    const p = points[index];
    const gap =
      length < 1e-9
        ? distance(p, a)
        : Math.abs(
            (b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1]),
          ) / length;
    if (gap > worst) {
      worst = gap;
      at = index;
    }
  }
  return worst <= tolerance
    ? [a, b]
    : [
        ...simplifyLine(points.slice(0, at + 1), tolerance).slice(0, -1),
        ...simplifyLine(points.slice(at), tolerance),
      ];
}

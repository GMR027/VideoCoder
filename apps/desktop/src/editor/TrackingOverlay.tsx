import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  apply,
  boundsQuad,
  editTrackerShape,
  invert,
  mapQuad,
  placeTracker,
  plainPoint,
  quadIsSane,
  quadPoints,
  smoothStroke,
  trackerOutlineAt,
  trackerPointsAt,
  trackerQuadAt,
} from "./tracking";
import type { Matrix, Point } from "./tracking";
import type {
  EditorTracker,
  TrackerPoint,
  TrackerQuad,
  TrackerShape,
  TrackerShapeKind,
} from "./types";

export type TrackerEditMode = "position" | "shape";

type Props = {
  width: number;
  height: number;
  /** Del fotograma original (0–1) a píxeles del escenario. */
  toStage: Matrix;
  timeSec: number;
  tracker: EditorTracker | null;
  drawing: TrackerShapeKind | null;
  editMode: TrackerEditMode;
  busy: boolean;
  onDraw: (shape: TrackerShape) => void;
  onCancelDraw: () => void;
  onSnapshot: () => void;
  onChange: (tracker: EditorTracker) => void;
};

const HANDLE = 6;
const CLOSE_DISTANCE = 12;
const MIN_SIZE = 8;

function toPath(points: Point[], closed = true): string {
  return points.length === 0
    ? ""
    : `M${points.map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join("L")}${
        closed ? "Z" : ""
      }`;
}

export function TrackingOverlay({
  width,
  height,
  toStage,
  timeSec,
  tracker,
  drawing,
  editMode,
  busy,
  onDraw,
  onCancelDraw,
  onSnapshot,
  onChange,
}: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [draft, setDraft] = useState<Point[]>([]);
  const [hover, setHover] = useState<Point | null>(null);
  const [activePoint, setActivePoint] = useState<number | null>(null);
  const toSource = invert(toStage);

  useEffect(() => {
    setDraft([]);
    setHover(null);
  }, [drawing]);
  useEffect(() => setActivePoint(null), [tracker?.id, editMode]);

  const locate = (event: { clientX: number; clientY: number }): Point => {
    const box = svgRef.current?.getBoundingClientRect();
    return box
      ? [
          ((event.clientX - box.left) / Math.max(1, box.width)) * width,
          ((event.clientY - box.top) / Math.max(1, box.height)) * height,
        ]
      : [0, 0];
  };

  const finishPolygon = (points: Point[]) => {
    if (toSource && points.length >= 3) {
      onDraw({
        kind: "polygon",
        points: points.map((point) => plainPoint(...apply(toSource, point))),
      });
    }
  };

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const finishRef = useRef(finishPolygon);
  finishRef.current = finishPolygon;
  const cancelRef = useRef(onCancelDraw);
  cancelRef.current = onCancelDraw;
  useEffect(() => {
    if (!drawing) {
      return;
    }
    // En captura: Supr o Espacio no deben llegar a los atajos del editor.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        cancelRef.current();
      } else if (event.key === "Enter" && drawing === "polygon") {
        finishRef.current(draftRef.current);
      } else if (event.key === "Backspace" && drawing === "polygon") {
        setDraft((points) => points.slice(0, -1));
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drawing]);

  /** Sigue el puntero hasta soltar; guarda historial solo si hubo cambio. */
  const drag = (
    event: ReactPointerEvent,
    onMove: (point: Point, start: Point) => void,
    onEnd?: (point: Point) => void,
    record = true,
  ) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const start = locate(event);
    let moved = false;
    const move = (next: PointerEvent) => {
      const point = locate(next);
      if (!moved) {
        if (Math.hypot(point[0] - start[0], point[1] - start[1]) < 2) {
          return;
        }
        moved = true;
        if (record) {
          onSnapshot();
        }
      }
      onMove(point, start);
    };
    const up = (last: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      onEnd?.(locate(last));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  if (!toSource) {
    return null;
  }

  if (drawing) {
    const boxed = drawing === "rect" || drawing === "ellipse";
    const boxOf = (a: Point, b: Point): Point[] =>
      quadPoints(boundsQuad([a, b]));
    const begin = (event: ReactPointerEvent) => {
      if (boxed) {
        drag(
          event,
          (point, start) => setDraft([start, point]),
          (end) => {
            const start = draftRef.current[0];
            setDraft([]);
            if (
              !start ||
              Math.abs(end[0] - start[0]) < MIN_SIZE ||
              Math.abs(end[1] - start[1]) < MIN_SIZE
            ) {
              return;
            }
            // La caja se ordena en el fotograma original, que puede verse
            // girado o en espejo.
            const quad = boundsQuad(
              [start, end].map((point) => apply(toSource, point)),
            );
            onDraw({
              kind: drawing,
              points: quadPoints(quad).map((point) => plainPoint(...point)),
            });
          },
          false,
        );
      } else if (drawing === "path") {
        const stroke: Point[] = [locate(event)];
        drag(
          event,
          (point) => {
            stroke.push(point);
            setDraft([...stroke]);
          },
          () => {
            setDraft([]);
            const quad = boundsQuad(stroke);
            if (
              stroke.length < 8 ||
              quad[4] - quad[0] < MIN_SIZE ||
              quad[5] - quad[1] < MIN_SIZE
            ) {
              return;
            }
            const points = smoothStroke(stroke, 3).map((point) => {
              const at = apply(toSource, [point.x, point.y]);
              const into = apply(toSource, [
                point.x + point.inX,
                point.y + point.inY,
              ]);
              const out = apply(toSource, [
                point.x + point.outX,
                point.y + point.outY,
              ]);
              return {
                x: at[0],
                y: at[1],
                inX: into[0] - at[0],
                inY: into[1] - at[1],
                outX: out[0] - at[0],
                outY: out[1] - at[1],
              };
            });
            if (points.length >= 3) {
              onDraw({ kind: "path", points });
            }
          },
          false,
        );
      } else if (event.button === 0) {
        event.preventDefault();
        event.stopPropagation();
        const point = locate(event);
        const first = draft[0];
        if (
          first &&
          draft.length >= 3 &&
          Math.hypot(point[0] - first[0], point[1] - first[1]) < CLOSE_DISTANCE
        ) {
          finishPolygon(draft);
        } else {
          setDraft([...draft, point]);
        }
      }
    };
    const preview =
      boxed && draft.length === 2
        ? boxOf(draft[0], draft[1])
        : drawing === "polygon" && hover && draft.length > 0
          ? [...draft, hover]
          : draft;
    const corner = preview[0];
    const opposite = preview[2];
    return (
      <svg
        ref={svgRef}
        className="tracking-overlay is-drawing"
        viewBox={`0 0 ${width} ${height}`}
        onPointerDown={begin}
        onPointerMove={(event) => setHover(locate(event))}
        onDoubleClick={() => {
          if (drawing === "polygon") {
            // El doble clic ya añadió un punto repetido.
            finishPolygon(draft.length > 3 ? draft.slice(0, -1) : draft);
          }
        }}
      >
        {drawing === "ellipse" && corner && opposite ? (
          <ellipse
            className="tracking-shape"
            cx={(corner[0] + opposite[0]) / 2}
            cy={(corner[1] + opposite[1]) / 2}
            rx={Math.abs(opposite[0] - corner[0]) / 2}
            ry={Math.abs(opposite[1] - corner[1]) / 2}
          />
        ) : (
          <path className="tracking-shape" d={toPath(preview, boxed)} />
        )}
        {drawing === "polygon" &&
          draft.map((point, index) => (
            <circle
              key={index}
              className={`tracking-handle ${index === 0 ? "is-first" : ""}`}
              cx={point[0]}
              cy={point[1]}
              r={HANDLE - 1}
            />
          ))}
      </svg>
    );
  }

  if (!tracker) {
    return null;
  }

  const outline = trackerOutlineAt(tracker, timeSec).map((point) =>
    apply(toStage, point),
  );
  const quad = mapQuad(toStage, trackerQuadAt(tracker, timeSec));
  const corners = quadPoints(quad);
  const boxed =
    tracker.shape.kind === "rect" || tracker.shape.kind === "ellipse";
  const shapeEditing = !boxed && editMode === "shape";
  const manual = tracker.samples.some(
    (sample) => sample.manual && Math.abs(sample.timeSec - timeSec) < 0.02,
  );

  const place = (next: TrackerQuad) => {
    const source = mapQuad(toSource, next);
    if (quadIsSane(source)) {
      onChange(placeTracker(tracker, timeSec, source));
    }
  };

  const beginMove = (event: ReactPointerEvent) =>
    drag(event, (point, start) => {
      const dx = point[0] - start[0];
      const dy = point[1] - start[1];
      place(quad.map((value, k) => value + (k % 2 === 0 ? dx : dy)));
    });

  const beginCorner = (event: ReactPointerEvent, index: number) =>
    drag(event, (point) => {
      if (tracker.mode === "surface") {
        place(
          corners.flatMap((corner, k) => (k === index ? point : corner)),
        );
        return;
      }
      // Objeto: escalar desde la esquina opuesta, sobre los ejes de la caja.
      const origin = corners[(index + 2) % 4];
      const a = corners[(index + 1) % 4];
      const b = corners[(index + 3) % 4];
      const u: Point = [a[0] - origin[0], a[1] - origin[1]];
      const v: Point = [b[0] - origin[0], b[1] - origin[1]];
      const det = u[0] * v[1] - u[1] * v[0];
      if (Math.abs(det) < 1e-6) {
        return;
      }
      const d: Point = [point[0] - origin[0], point[1] - origin[1]];
      const alongU = Math.max(
        MIN_SIZE / Math.hypot(...u),
        (d[0] * v[1] - d[1] * v[0]) / det,
      );
      const alongV = Math.max(
        MIN_SIZE / Math.hypot(...v),
        (u[0] * d[1] - u[1] * d[0]) / det,
      );
      const next = [...corners];
      next[(index + 1) % 4] = [
        origin[0] + u[0] * alongU,
        origin[1] + u[1] * alongU,
      ];
      next[(index + 3) % 4] = [
        origin[0] + v[0] * alongV,
        origin[1] + v[1] * alongV,
      ];
      next[index] = [
        origin[0] + u[0] * alongU + v[0] * alongV,
        origin[1] + u[1] * alongU + v[1] * alongV,
      ];
      place(next.flat());
    });

  const center: Point = [
    corners.reduce((sum, p) => sum + p[0] / 4, 0),
    corners.reduce((sum, p) => sum + p[1] / 4, 0),
  ];
  const topMiddle = [...corners]
    .map((corner, index): Point => {
      const next = corners[(index + 1) % 4];
      return [(corner[0] + next[0]) / 2, (corner[1] + next[1]) / 2];
    })
    .sort((a, b) => a[1] - b[1])[0];
  const reach = Math.hypot(topMiddle[0] - center[0], topMiddle[1] - center[1]);
  const spin: Point = [
    topMiddle[0] + ((topMiddle[0] - center[0]) / (reach || 1)) * 22,
    topMiddle[1] + ((topMiddle[1] - center[1]) / (reach || 1)) * 22,
  ];
  const beginSpin = (event: ReactPointerEvent) =>
    drag(event, (point, start) => {
      const angle =
        Math.atan2(point[1] - center[1], point[0] - center[0]) -
        Math.atan2(start[1] - center[1], start[0] - center[0]);
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      place(
        corners.flatMap((corner) => {
          const [x, y] = [corner[0] - center[0], corner[1] - center[1]];
          return [
            center[0] + x * cos - y * sin,
            center[1] + x * sin + y * cos,
          ];
        }),
      );
    });

  const points = shapeEditing ? trackerPointsAt(tracker, timeSec) : [];
  const setPoints = (next: TrackerPoint[]) =>
    onChange(editTrackerShape(tracker, timeSec, next));
  const beginPoint = (event: ReactPointerEvent, index: number) => {
    if (event.altKey && points.length > 3) {
      event.preventDefault();
      event.stopPropagation();
      onSnapshot();
      setPoints(points.filter((_, k) => k !== index));
      setActivePoint(null);
      return;
    }
    setActivePoint(index);
    drag(event, (point) => {
      const [x, y] = apply(toSource, point);
      setPoints(
        points.map((item, k) => (k === index ? { ...item, x, y } : item)),
      );
    });
  };
  const beginTangent = (
    event: ReactPointerEvent,
    index: number,
    side: "in" | "out",
  ) =>
    drag(event, (point) => {
      const [x, y] = apply(toSource, point);
      setPoints(
        points.map((item, k) => {
          if (k !== index) {
            return item;
          }
          const [dx, dy] = [x - item.x, y - item.y];
          return side === "in"
            ? { ...item, inX: dx, inY: dy }
            : { ...item, outX: dx, outY: dy };
        }),
      );
    });
  const insertPoint = (event: ReactPointerEvent, index: number, at: Point) => {
    event.preventDefault();
    event.stopPropagation();
    onSnapshot();
    const next = [...points];
    next.splice(index + 1, 0, plainPoint(...apply(toSource, at)));
    setPoints(next);
    setActivePoint(index + 1);
  };

  const active = activePoint !== null ? points[activePoint] : undefined;

  return (
    <svg
      ref={svgRef}
      className={`tracking-overlay ${busy ? "is-busy" : ""} ${
        manual ? "is-manual" : ""
      }`}
      viewBox={`0 0 ${width} ${height}`}
    >
      <path
        className="tracking-shape is-movable"
        d={toPath(outline)}
        onPointerDown={beginMove}
      />
      {!busy && !shapeEditing && (
        <>
          {!boxed && <path className="tracking-box" d={toPath(corners)} />}
          <line
            className="tracking-stem"
            x1={topMiddle[0]}
            y1={topMiddle[1]}
            x2={spin[0]}
            y2={spin[1]}
          />
          <circle
            className="tracking-handle is-spin"
            cx={spin[0]}
            cy={spin[1]}
            r={HANDLE - 1}
            onPointerDown={beginSpin}
          />
          {corners.map((corner, index) => (
            <rect
              key={index}
              className="tracking-handle"
              x={corner[0] - HANDLE}
              y={corner[1] - HANDLE}
              width={HANDLE * 2}
              height={HANDLE * 2}
              onPointerDown={(event) => beginCorner(event, index)}
            />
          ))}
        </>
      )}
      {!busy && shapeEditing && (
        <>
          {points.map((point, index) => {
            const next = points[(index + 1) % points.length];
            const a = apply(toStage, [point.x, point.y]);
            const b = apply(toStage, [next.x, next.y]);
            const middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            return (
              <circle
                key={`m${index}`}
                className="tracking-handle is-insert"
                cx={middle[0]}
                cy={middle[1]}
                r={3.5}
                onPointerDown={(event) => insertPoint(event, index, middle)}
              >
                <title>Añadir punto</title>
              </circle>
            );
          })}
          {tracker.shape.kind === "path" &&
            active &&
            activePoint !== null &&
            (["in", "out"] as const).map((side) => {
              const at = apply(toStage, [active.x, active.y]);
              const tip = apply(
                toStage,
                side === "in"
                  ? [active.x + active.inX, active.y + active.inY]
                  : [active.x + active.outX, active.y + active.outY],
              );
              return (
                <g key={side}>
                  <line
                    className="tracking-stem"
                    x1={at[0]}
                    y1={at[1]}
                    x2={tip[0]}
                    y2={tip[1]}
                  />
                  <circle
                    className="tracking-handle is-tangent"
                    cx={tip[0]}
                    cy={tip[1]}
                    r={4}
                    onPointerDown={(event) =>
                      beginTangent(event, activePoint, side)
                    }
                  />
                </g>
              );
            })}
          {points.map((point, index) => {
            const at = apply(toStage, [point.x, point.y]);
            return (
              <circle
                key={index}
                className={`tracking-handle ${
                  activePoint === index ? "is-first" : ""
                }`}
                cx={at[0]}
                cy={at[1]}
                r={HANDLE - 1}
                onPointerDown={(event) => beginPoint(event, index)}
              >
                <title>Arrastra para mover · Alt + clic para borrar</title>
              </circle>
            );
          })}
        </>
      )}
    </svg>
  );
}

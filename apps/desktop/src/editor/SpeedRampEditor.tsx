import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { EditorSpeedKeyframe } from "./types";
import {
  clampSpeed,
  MAX_CLIP_SPEED,
  MIN_CLIP_SPEED,
  normalizeSpeedKeyframes,
  speedCurveAt,
} from "./project";
import { IconPlus, IconTrash } from "../components/Icons";

type Props = {
  keyframes: EditorSpeedKeyframe[];
  baseSpeed: number;
  cursorProgress: number | null;
  onChange: (keyframes: EditorSpeedKeyframe[]) => void;
  onChangeLive: (keyframes: EditorSpeedKeyframe[]) => void;
  onSnapshot: () => void;
};

type DragState = {
  index: number;
  startX: number;
  startY: number;
  original: EditorSpeedKeyframe;
  minProgress: number;
  maxProgress: number;
  moved: boolean;
  snapshotDone: boolean;
};

const LOG_MIN = Math.log2(MIN_CLIP_SPEED);
const LOG_MAX = Math.log2(MAX_CLIP_SPEED);
const LOG_SPAN = LOG_MAX - LOG_MIN;

function speedToNorm(speed: number): number {
  const value = Math.log2(clampSpeed(speed));
  return Math.max(0, Math.min(1, (value - LOG_MIN) / LOG_SPAN));
}

function normToSpeed(norm: number): number {
  const value = Math.max(0, Math.min(1, norm));
  const speed = 2 ** (LOG_MIN + value * LOG_SPAN);
  return Math.round(clampSpeed(speed) * 100) / 100;
}

export function SpeedRampEditor({
  keyframes,
  baseSpeed,
  cursorProgress,
  onChange,
  onChangeLive,
  onSnapshot,
}: Props) {
  const graphRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const points = [...keyframes].sort(
    (left, right) => left.progress - right.progress,
  );

  const linePoints = (() => {
    if (points.length === 0) {
      const y = (1 - speedToNorm(baseSpeed)) * 100;
      return `0,${y.toFixed(2)} 100,${y.toFixed(2)}`;
    }
    const entries = [
      { x: 0, y: speedToNorm(points[0].speed) },
      ...points.map((point) => ({
        x: point.progress * 100,
        y: speedToNorm(point.speed),
      })),
      { x: 100, y: speedToNorm(points[points.length - 1].speed) },
    ];
    return entries
      .map(
        (entry) =>
          `${entry.x.toFixed(2)},${((1 - entry.y) * 100).toFixed(2)}`,
      )
      .join(" ");
  })();

  const commit = (next: EditorSpeedKeyframe[], live: boolean) => {
    const normalized = normalizeSpeedKeyframes(next);
    if (live) {
      onChangeLive(normalized);
    } else {
      onChange(normalized);
    }
  };

  const beginDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const point = points[index];
    if (!point) {
      return;
    }
    dragRef.current = {
      index,
      startX: event.clientX,
      startY: event.clientY,
      original: point,
      minProgress: index > 0 ? points[index - 1].progress + 0.01 : 0,
      maxProgress:
        index < points.length - 1
          ? points[index + 1].progress - 0.01
          : 1,
      moved: false,
      snapshotDone: false,
    };

    const move = (moveEvent: PointerEvent) => {
      const drag = dragRef.current;
      const graph = graphRef.current;
      if (!drag || !graph) {
        return;
      }
      const deltaX = moveEvent.clientX - drag.startX;
      const deltaY = moveEvent.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.abs(deltaX) < 2 && Math.abs(deltaY) < 2) {
          return;
        }
        drag.moved = true;
        if (!drag.snapshotDone) {
          drag.snapshotDone = true;
          onSnapshot();
        }
      }
      const rect = graph.getBoundingClientRect();
      const progress = Math.max(
        drag.minProgress,
        Math.min(
          drag.maxProgress,
          drag.original.progress +
            deltaX / Math.max(1, rect.width),
        ),
      );
      const speed = normToSpeed(
        speedToNorm(drag.original.speed) -
          deltaY / Math.max(1, rect.height),
      );
      commit(
        points.map((entry, entryIndex) =>
          entryIndex === drag.index ? { progress, speed } : entry,
        ),
        true,
      );
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      dragRef.current = null;
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const addAt = (progress: number, speed?: number) => {
    const clamped = Math.max(0, Math.min(1, progress));
    const nextSpeed =
      speed ?? Math.round(speedCurveAt(points, baseSpeed, clamped) * 100) / 100;
    commit(
      [
        ...points.filter(
          (point) => Math.abs(point.progress - clamped) > 0.01,
        ),
        { progress: clamped, speed: nextSpeed },
      ],
      false,
    );
  };

  const addFromGraph = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.target !== event.currentTarget) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const progress = Math.max(
      0,
      Math.min(
        1,
        (event.clientX - rect.left) / Math.max(1, rect.width),
      ),
    );
    const norm = 1 - (event.clientY - rect.top) / Math.max(1, rect.height);
    addAt(progress, normToSpeed(norm));
  };

  return (
    <div className="volume-editor speed-ramp-editor">
      <div
        className={`volume-graph speed-graph ${
          points.length === 0 ? "is-empty" : ""
        }`}
        ref={graphRef}
        onPointerDown={addFromGraph}
        title="Arrastra los puntos para cambiar progreso y velocidad. Haz clic en el fondo para añadir uno."
      >
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line x1="0" y1={100 - speedToNorm(2) * 100} x2="100" y2={100 - speedToNorm(2) * 100} className="volume-grid" />
          <line x1="0" y1={100 - speedToNorm(1) * 100} x2="100" y2={100 - speedToNorm(1) * 100} className="volume-grid" />
          <line x1="0" y1={100 - speedToNorm(0.5) * 100} x2="100" y2={100 - speedToNorm(0.5) * 100} className="volume-grid" />
          <polyline points={linePoints} className="volume-line speed-line" />
        </svg>
        {points.map((point, index) => (
          <button
            type="button"
            key={`${point.progress}-${index}`}
            className="volume-point speed-point"
            style={{
              left: `${point.progress * 100}%`,
              top: `${(1 - speedToNorm(point.speed)) * 100}%`,
            }}
            title={`${Math.round(point.progress * 100)}% del clip · ${point.speed.toFixed(2)}×`}
            aria-label={`Velocidad ${point.speed.toFixed(2)}× al ${Math.round(
              point.progress * 100,
            )}% del clip`}
            onPointerDown={(event) => beginDrag(event, index)}
            onDoubleClick={(event) => {
              event.stopPropagation();
              commit(
                points.filter((_, entryIndex) => entryIndex !== index),
                false,
              );
            }}
          />
        ))}
      </div>
      <div className="volume-editor-actions">
        <button
          type="button"
          className="secondary-button compact"
          onClick={() =>
            addAt(cursorProgress != null ? cursorProgress : 0.5)
          }
          title={
            cursorProgress != null
              ? "Añadir punto en la posición del cursor"
              : "Añadir punto en el centro del clip"
          }
        >
          <IconPlus size={13} />{" "}
          {cursorProgress != null ? "Punto en el cursor" : "Punto medio"}
        </button>
        <span className="volume-editor-hint">
          {points.length === 0
            ? `Velocidad constante ${baseSpeed.toFixed(2)}×. Añade puntos para una rampa.`
            : `${points.length} ${
                points.length === 1 ? "punto" : "puntos"
              } · doble clic para quitar`}
        </span>
      </div>
      {points.length > 0 && (
        <div className="volume-point-list">
          {points.map((point, index) => (
            <span
              className="volume-point-chip"
              key={`chip-${point.progress}-${index}`}
            >
              {Math.round(point.progress * 100)}% ·{" "}
              {point.speed.toFixed(2)}×
              <button
                type="button"
                onClick={() =>
                  commit(
                    points.filter(
                      (_, entryIndex) => entryIndex !== index,
                    ),
                    false,
                  )
                }
                title="Quitar punto"
                aria-label="Quitar punto de velocidad"
              >
                <IconTrash size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

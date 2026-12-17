import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { EditorVolumeKeyframe } from "./types";
import {
  clampVolume,
  keyframeVolumeAt,
} from "./project";
import { formatTimecode } from "../lib/format";
import { IconPlus, IconTrash } from "../components/Icons";

type Props = {
  duration: number;
  clipStart: number;
  currentTime: number;
  keyframes: EditorVolumeKeyframe[];
  onChange: (keyframes: EditorVolumeKeyframe[]) => void;
  onChangeLive: (keyframes: EditorVolumeKeyframe[]) => void;
  onSnapshot: () => void;
};

type DragState = {
  index: number;
  startX: number;
  startY: number;
  original: EditorVolumeKeyframe;
  minTime: number;
  maxTime: number;
  moved: boolean;
  snapshotDone: boolean;
};

export function VolumeKeyframeEditor({
  duration,
  clipStart,
  currentTime,
  keyframes,
  onChange,
  onChangeLive,
  onSnapshot,
}: Props) {
  const graphRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const points = [...keyframes].sort(
    (left, right) => left.timeSec - right.timeSec,
  );
  const total = Math.max(0.01, duration);

  const linePoints = (() => {
    if (points.length === 0) {
      return "0,0 100,0";
    }
    const entries = [
      { x: 0, y: points[0].volume },
      ...points.map((point) => ({
        x: (point.timeSec / total) * 100,
        y: point.volume,
      })),
      { x: 100, y: points[points.length - 1].volume },
    ];
    return entries
      .map((entry) => `${entry.x.toFixed(2)},${((1 - entry.y) * 100).toFixed(2)}`)
      .join(" ");
  })();

  const commit = (
    next: EditorVolumeKeyframe[],
    live: boolean,
  ) => {
    const sorted = [...next]
      .map((point) => ({
        timeSec: Math.max(0, Math.min(total, point.timeSec)),
        volume: clampVolume(point.volume),
      }))
      .sort((left, right) => left.timeSec - right.timeSec);
    if (live) {
      onChangeLive(sorted);
    } else {
      onChange(sorted);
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
      minTime: index > 0 ? points[index - 1].timeSec + 0.01 : 0,
      maxTime:
        index < points.length - 1
          ? points[index + 1].timeSec - 0.01
          : total,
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
      const timeSec = Math.max(
        drag.minTime,
        Math.min(
          drag.maxTime,
          drag.original.timeSec +
            (deltaX / Math.max(1, rect.width)) * total,
        ),
      );
      const volume = clampVolume(
        drag.original.volume -
          deltaY / Math.max(1, rect.height),
      );
      const next = points.map((entry, entryIndex) =>
        entryIndex === drag.index ? { timeSec, volume } : entry,
      );
      commit(next, true);
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      dragRef.current = null;
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const addAtTime = (timeSec: number, volume?: number) => {
    const time = Math.max(0, Math.min(total, timeSec));
    const nextVolume =
      volume ??
      (points.length > 0
        ? keyframeVolumeAt(points, time, total)
        : 1);
    commit(
      [
        ...points.filter(
          (point) => Math.abs(point.timeSec - time) > 0.01,
        ),
        { timeSec: time, volume: nextVolume },
      ],
      false,
    );
  };

  const addAtPlayhead = () => {
    if (currentTime < clipStart - 0.001) {
      return;
    }
    const elapsed = currentTime - clipStart;
    if (elapsed > total + 0.001) {
      return;
    }
    addAtTime(elapsed);
  };

  const addFromGraph = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.target !== event.currentTarget) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const timeSec =
      ((event.clientX - rect.left) / Math.max(1, rect.width)) * total;
    const volume = clampVolume(
      1 - (event.clientY - rect.top) / Math.max(1, rect.height),
    );
    addAtTime(timeSec, volume);
  };

  const inside =
    currentTime >= clipStart - 0.001 &&
    currentTime <= clipStart + total + 0.001;

  return (
    <div className="volume-editor">
      <div
        className={`volume-graph ${points.length === 0 ? "is-empty" : ""}`}
        ref={graphRef}
        onPointerDown={addFromGraph}
        title="Arrastra los puntos para cambiar tiempo y volumen. Haz clic en el fondo para añadir uno."
      >
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line x1="0" y1="50" x2="100" y2="50" className="volume-grid" />
          <line x1="0" y1="25" x2="100" y2="25" className="volume-grid" />
          <line x1="0" y1="75" x2="100" y2="75" className="volume-grid" />
          <polyline points={linePoints} className="volume-line" />
        </svg>
        {points.map((point, index) => (
          <button
            type="button"
            key={`${point.timeSec}-${index}`}
            className="volume-point"
            style={{
              left: `${(point.timeSec / total) * 100}%`,
              top: `${(1 - point.volume) * 100}%`,
            }}
            title={`${formatTimecode(point.timeSec, 2)} · ${Math.round(
              point.volume * 100,
            )}%`}
            aria-label={`Punto de volumen en ${formatTimecode(
              point.timeSec,
              2,
            )}, ${Math.round(point.volume * 100)}%`}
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
          onClick={addAtPlayhead}
          disabled={!inside}
        >
          <IconPlus size={13} /> Punto en el cursor
        </button>
        <span className="volume-editor-hint">
          {points.length === 0
            ? "Volumen constante. Añade puntos para crear una curva."
            : `${points.length} ${
                points.length === 1 ? "punto" : "puntos"
              } · doble clic para quitar`}
        </span>
      </div>
      {points.length > 0 && (
        <div className="volume-point-list">
          {points.map((point, index) => (
            <span className="volume-point-chip" key={`chip-${point.timeSec}-${index}`}>
              {formatTimecode(point.timeSec, 2)} ·{" "}
              {Math.round(point.volume * 100)}%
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
                aria-label="Quitar punto de volumen"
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

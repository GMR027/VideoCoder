import { useState, type MouseEvent } from "react";
import {
  IconCheck,
  IconEye,
  IconEyeOff,
  IconTrash,
  IconWarning,
} from "../components/Icons";
import { formatTimecode } from "../lib/format";
import { TrackerContentControls } from "./TrackerContentControls";
import { addKey, keyAt, neighbourKey, removeKey } from "./tracking";
import type { TrackerEditMode } from "./TrackingOverlay";
import type {
  EditorAsset,
  EditorClip,
  EditorTracker,
  TrackerShapeKind,
  TrackStop,
} from "./types";

export type TrackDirection = "forward" | "backward" | "both";

export type TrackingJob = {
  jobId: string;
  trackerId: string;
  progress: number;
};

export type TrackingIssue = {
  trackerId: string;
  stop: TrackStop;
  direction: "forward" | "backward";
  stopSec: number;
};

/** Todo lo que la pestaña necesita del editor. */
export type TrackingControls = {
  selectedId: string | null;
  drawing: TrackerShapeKind | null;
  editMode: TrackerEditMode;
  job: TrackingJob | null;
  issue: TrackingIssue | null;
  onSelect: (trackerId: string | null) => void;
  onDraw: (kind: TrackerShapeKind | null) => void;
  onEditMode: (mode: TrackerEditMode) => void;
  onChange: (tracker: EditorTracker, live?: boolean) => void;
  onSnapshot: () => void;
  onRemove: (trackerId: string) => void;
  onTrack: (direction: TrackDirection) => void;
  onCancel: () => void;
  onFinishHere: () => void;
  onDismissIssue: () => void;
  onSeekSource: (sourceSec: number) => void;
  onPickFile: (kind: "image" | "video") => Promise<void>;
};

type Props = {
  clip: EditorClip;
  assets: EditorAsset[];
  sourceTime: number;
  playheadInside: boolean;
  controls: TrackingControls;
  onAutoDetect?: () => Promise<void> | void;
};

export const TRACKER_SHAPES: Array<{
  kind: TrackerShapeKind;
  label: string;
  hint: string;
}> = [
  { kind: "rect", label: "Rectángulo", hint: "Arrastra sobre el video" },
  { kind: "ellipse", label: "Elipse", hint: "Arrastra sobre el video" },
  {
    kind: "polygon",
    label: "Polígono",
    hint: "Haz clic en cada punto; Enter o clic en el primero para cerrar",
  },
  { kind: "path", label: "Trazo libre", hint: "Dibuja el contorno sin soltar" },
];

/** Saltos del cabezal para colocar la zona cada tantos fotogramas. */
const FRAME_STEPS = [1, 2, 5, 10, 15, 30];

const ISSUE_TEXT: Partial<Record<TrackStop, string>> = {
  lost: "Se perdió la zona: algo la tapa o cambió demasiado.",
  outOfFrame: "La zona salió de cuadro.",
  lowTexture:
    "La zona es demasiado lisa para seguirla. Inclúyele bordes o detalles.",
};

export function TrackingPanel({
  clip,
  assets,
  sourceTime,
  playheadInside,
  controls,
  onAutoDetect,
}: Props) {
  const [autoBusy, setAutoBusy] = useState(false);
  const tracker =
    clip.trackers.find((item) => item.id === controls.selectedId) ?? null;
  const job = controls.job;
  const working = job !== null && job.trackerId === tracker?.id;
  const issue =
    tracker && controls.issue?.trackerId === tracker.id
      ? controls.issue
      : null;
  const freeform =
    tracker?.shape.kind === "polygon" || tracker?.shape.kind === "path";
  const fps = Math.max(
    1,
    assets.find((asset) => asset.id === clip.assetId)?.fps || 30,
  );
  const [frameStep, setFrameStep] = useState(5);
  const drawHint = TRACKER_SHAPES.find(
    (shape) => shape.kind === controls.drawing,
  )?.hint;

  return (
    <div className="tracking-panel">
      <div className="inspector-section">
        <div className="inspector-section-title">Nueva zona</div>
        <div className="tracking-shapes">
          {TRACKER_SHAPES.map((shape) => (
            <button
              key={shape.kind}
              type="button"
              className={`secondary-button compact ${
                controls.drawing === shape.kind ? "is-active" : ""
              }`}
              aria-pressed={controls.drawing === shape.kind}
              disabled={!playheadInside || job !== null}
              onClick={() =>
                controls.onDraw(
                  controls.drawing === shape.kind ? null : shape.kind,
                )
              }
            >
              {shape.label}
            </button>
          ))}
        </div>
        <p className="field-note">
          {!playheadInside
            ? "Pon el cabezal dentro del clip para dibujar."
            : controls.drawing
              ? `${drawHint}. Esc para cancelar.`
              : "Elige una forma y márcala sobre lo que quieres seguir."}
        </p>
        {onAutoDetect && (
          <button
            type="button"
            className="secondary-button compact tracking-auto-detect"
            disabled={autoBusy || job !== null}
            onClick={async () => {
              setAutoBusy(true);
              try {
                await onAutoDetect();
              } finally {
                setAutoBusy(false);
              }
            }}
            title="Detecta caras y matrículas con la visión local y crea zonas de desenfoque"
          >
            {autoBusy ? "Detectando…" : "Detectar caras y matrículas"}
          </button>
        )}
      </div>

      {clip.trackers.length > 0 && (
        <div className="inspector-section">
          <div className="inspector-section-title">Zonas del clip</div>
          <ul className="tracking-list">
            {clip.trackers.map((item) => (
              <li
                key={item.id}
                className={item.id === tracker?.id ? "is-active" : ""}
              >
                <button
                  type="button"
                  className="tracking-list-name"
                  onClick={() => controls.onSelect(item.id)}
                >
                  <strong>{item.name}</strong>
                  <span>{trackerStatus(item)}</span>
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={item.enabled ? "Ocultar zona" : "Mostrar zona"}
                  onClick={() =>
                    controls.onChange({ ...item, enabled: !item.enabled })
                  }
                >
                  {item.enabled ? (
                    <IconEye size={13} />
                  ) : (
                    <IconEyeOff size={13} />
                  )}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Eliminar ${item.name}`}
                  disabled={job?.trackerId === item.id}
                  onClick={() => controls.onRemove(item.id)}
                >
                  <IconTrash size={13} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {tracker && (
        <div className="inspector-section">
          <div className="inspector-section-title">Seguimiento</div>
          <label className="field-row">
            <span>Nombre</span>
            <input
              type="text"
              className="tracking-name"
              key={tracker.id}
              defaultValue={tracker.name}
              onBlur={(event) => {
                const name = event.target.value.trim();
                if (name && name !== tracker.name) {
                  controls.onChange({ ...tracker, name });
                }
              }}
            />
          </label>
          <div className="tracking-segments" role="group" aria-label="Modo">
            {(
              [
                ["object", "Objeto", "Caras, placas, personas"],
                ["surface", "Superficie", "Pantallas y carteles, con perspectiva"],
              ] as const
            ).map(([mode, label, title]) => (
              <button
                key={mode}
                type="button"
                title={title}
                aria-pressed={tracker.mode === mode}
                className={tracker.mode === mode ? "is-active" : ""}
                disabled={working}
                onClick={() => controls.onChange({ ...tracker, mode })}
              >
                {label}
              </button>
            ))}
          </div>
          {freeform && (
            <div className="tracking-segments" role="group" aria-label="Editar">
              {(
                [
                  ["position", "Mover y escalar"],
                  ["shape", "Editar puntos"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={controls.editMode === mode}
                  className={controls.editMode === mode ? "is-active" : ""}
                  onClick={() => controls.onEditMode(mode)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {working && job ? (
            <div className="tracking-progress">
              <progress value={job.progress} max={1} />
              <button
                type="button"
                className="secondary-button compact"
                onClick={controls.onCancel}
              >
                Detener
              </button>
            </div>
          ) : (
            <div className="tracking-actions">
              <button
                type="button"
                className="secondary-button compact"
                disabled={!playheadInside || job !== null}
                onClick={() => controls.onTrack("backward")}
                title="Seguir hacia atrás desde el cabezal"
              >
                ◀ Atrás
              </button>
              <button
                type="button"
                className="primary-button compact"
                disabled={!playheadInside || job !== null}
                onClick={() => controls.onTrack("both")}
                title="Seguir en ambos sentidos desde el cabezal"
              >
                Todo el clip
              </button>
              <button
                type="button"
                className="secondary-button compact"
                disabled={!playheadInside || job !== null}
                onClick={() => controls.onTrack("forward")}
                title="Seguir hacia adelante desde el cabezal"
              >
                Adelante ▶
              </button>
            </div>
          )}

          {issue && !working && (
            <div className="tracking-issue" role="status">
              <div>
                <IconWarning size={14} />
                <span>{ISSUE_TEXT[issue.stop]}</span>
              </div>
              {issue.stop !== "lowTexture" && (
                <>
                  <p>
                    Recoloca la zona sobre el video y continúa, o termina aquí.
                  </p>
                  <div className="inspector-button-row">
                    <button
                      type="button"
                      className="primary-button compact"
                      disabled={!playheadInside}
                      onClick={() => controls.onTrack(issue.direction)}
                    >
                      Continuar desde aquí
                    </button>
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={controls.onFinishHere}
                    >
                      <IconCheck size={12} /> Terminar aquí
                    </button>
                  </div>
                </>
              )}
              {issue.stop === "lowTexture" && (
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={controls.onDismissIssue}
                >
                  Entendido
                </button>
              )}
            </div>
          )}

          <ConfidenceStrip
            tracker={tracker}
            from={clip.trimStartSec}
            to={clip.trimEndSec}
            current={sourceTime}
            onSeek={controls.onSeekSource}
          />

          <KeyControls
            tracker={tracker}
            sourceTime={sourceTime}
            from={clip.trimStartSec}
            to={clip.trimEndSec}
            fps={fps}
            frameStep={frameStep}
            disabled={!playheadInside || working}
            onFrameStep={setFrameStep}
            onChange={controls.onChange}
            onSeek={controls.onSeekSource}
          />

          <div className="tracking-range">
            <button
              type="button"
              className="secondary-button compact"
              disabled={!playheadInside || sourceTime >= tracker.endSec}
              onClick={() =>
                controls.onChange({ ...tracker, startSec: sourceTime })
              }
            >
              Empieza aquí
            </button>
            <button
              type="button"
              className="secondary-button compact"
              disabled={!playheadInside || sourceTime <= tracker.startSec}
              onClick={() =>
                controls.onChange({ ...tracker, endSec: sourceTime })
              }
            >
              Termina aquí
            </button>
            <button
              type="button"
              className="secondary-button compact"
              disabled={
                tracker.startSec <= clip.trimStartSec &&
                tracker.endSec >= clip.trimEndSec
              }
              onClick={() =>
                controls.onChange({ ...tracker, startSec: 0, endSec: 1e9 })
              }
            >
              Todo
            </button>
          </div>
          {tracker.samples.length > 0 && (
            <button
              type="button"
              className="secondary-button compact"
              disabled={working}
              onClick={() => controls.onChange(withoutTracking(tracker))}
            >
              Borrar seguimiento
            </button>
          )}
        </div>
      )}

      {tracker && (
        <TrackerContentControls
          tracker={tracker}
          assets={assets}
          anchorSec={Math.max(tracker.startSec, clip.trimStartSec)}
          onChange={controls.onChange}
          onSnapshot={controls.onSnapshot}
          onPickFile={controls.onPickFile}
        />
      )}
    </div>
  );
}

function trackerStatus(tracker: EditorTracker): string {
  const { samples } = tracker;
  if (samples.length === 0) {
    return "Fija";
  }
  const keys = samples.filter((sample) => sample.manual).length;
  if (keys === samples.length) {
    return keys === 1 ? "1 clave" : `Animada · ${keys} claves`;
  }
  return keys > 1 ? `Con seguimiento · ${keys} claves` : "Con seguimiento";
}

/**
 * Claves a mano: mover la zona en un fotograma crea una; entre dos claves la
 * zona se anima sola. Los saltos de N fotogramas sirven para colocarla a
 * intervalos regulares.
 */
function KeyControls({
  tracker,
  sourceTime,
  from,
  to,
  fps,
  frameStep,
  disabled,
  onFrameStep,
  onChange,
  onSeek,
}: {
  tracker: EditorTracker;
  sourceTime: number;
  from: number;
  to: number;
  fps: number;
  frameStep: number;
  disabled: boolean;
  onFrameStep: (step: number) => void;
  onChange: (tracker: EditorTracker) => void;
  onSeek: (sourceSec: number) => void;
}) {
  const halfFrame = 0.5 / fps;
  const current = keyAt(tracker, sourceTime, halfFrame);
  const inRange = (time: number) => time >= from - 1e-4 && time <= to + 1e-4;
  const previous = neighbourKey(
    tracker.samples,
    sourceTime - halfFrame,
    "backward",
  );
  const next = neighbourKey(tracker.samples, sourceTime + halfFrame, "forward");
  const keys = tracker.samples.filter(
    (sample) => sample.manual && inRange(sample.timeSec),
  ).length;
  const frame = Math.round(sourceTime * fps);
  const stepTo = (frames: number) =>
    onSeek(
      Math.max(from, Math.min(to - 1 / fps, (frame + frames) / fps)),
    );

  return (
    <div className="tracking-keys">
      <div className="tracking-keys-head">
        <span>Fotogramas clave</span>
        <span>{keys > 0 ? `${keys} en el clip` : "Ninguno"}</span>
      </div>
      <div className="tracking-range">
        <button
          type="button"
          className="secondary-button compact"
          disabled={disabled || !previous || !inRange(previous.timeSec)}
          onClick={() => previous && onSeek(previous.timeSec)}
          title="Ir a la clave anterior"
        >
          ◀ Clave
        </button>
        <button
          type="button"
          className={`${current ? "secondary-button" : "primary-button"} compact`}
          disabled={disabled}
          onClick={() =>
            onChange(
              current
                ? removeKey(tracker, sourceTime, halfFrame)
                : addKey(tracker, sourceTime),
            )
          }
          title={
            current
              ? "Quitar la clave de este fotograma"
              : "Fijar aquí la posición actual de la zona"
          }
        >
          {current ? "Quitar clave" : "Añadir clave"}
        </button>
        <button
          type="button"
          className="secondary-button compact"
          disabled={disabled || !next || !inRange(next.timeSec)}
          onClick={() => next && onSeek(next.timeSec)}
          title="Ir a la clave siguiente"
        >
          Clave ▶
        </button>
      </div>
      <div className="tracking-range">
        <button
          type="button"
          className="secondary-button compact"
          disabled={disabled}
          onClick={() => stepTo(-frameStep)}
          title={`Retroceder ${frameStep} fotograma${frameStep === 1 ? "" : "s"}`}
        >
          − {frameStep}
        </button>
        <select
          className="tracking-step"
          value={frameStep}
          aria-label="Fotogramas por salto"
          onChange={(event) => onFrameStep(Number(event.target.value))}
        >
          {FRAME_STEPS.map((step) => (
            <option key={step} value={step}>
              {step === 1 ? "1 fotograma" : `${step} fotogramas`}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="secondary-button compact"
          disabled={disabled}
          onClick={() => stepTo(frameStep)}
          title={`Avanzar ${frameStep} fotograma${frameStep === 1 ? "" : "s"}`}
        >
          + {frameStep}
        </button>
      </div>
      <p className="field-note">
        {tracker.samples.length === 0
          ? "Pulsa «Añadir clave» para animar la zona a mano: luego muévela en otro fotograma y se animará entre las dos posiciones."
          : "Mueve o escala la zona sobre el video para crear una clave. Entre dos claves la zona se anima sola; «Adelante» desde una clave sigue el objeto hasta la siguiente."}
      </p>
    </div>
  );
}

/** La zona vuelve a quedarse fija donde se dibujó. */
function withoutTracking(tracker: EditorTracker): EditorTracker {
  return { ...tracker, samples: [] };
}

function ConfidenceStrip({
  tracker,
  from,
  to,
  current,
  onSeek,
}: {
  tracker: EditorTracker;
  from: number;
  to: number;
  current: number;
  onSeek: (sourceSec: number) => void;
}) {
  const span = Math.max(0.01, to - from);
  const at = (time: number) =>
    Math.max(0, Math.min(100, ((time - from) / span) * 100));
  const seek = (event: MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onSeek(from + ((event.clientX - box.left) / Math.max(1, box.width)) * span);
  };
  const { samples } = tracker;
  return (
    <div className="tracking-strip-block">
      <div
        className="tracking-strip"
        onClick={seek}
        title="Confianza del seguimiento: haz clic para ir a ese punto"
      >
        {samples.slice(1).map((sample, index) => {
          const previous = samples[index];
          if (sample.timeSec < from || previous.timeSec > to) {
            return null;
          }
          const left = at(previous.timeSec);
          const level = Math.min(previous.confidence, sample.confidence);
          return (
            <span
              key={sample.timeSec}
              className={
                level > 0.7 ? "is-good" : level > 0.5 ? "is-fair" : "is-poor"
              }
              style={{
                left: `${left}%`,
                width: `${at(sample.timeSec) - left + 0.2}%`,
              }}
            />
          );
        })}
        {samples
          .filter(
            (sample) =>
              sample.manual && sample.timeSec >= from && sample.timeSec <= to,
          )
          .map((sample) => (
            <i
              key={`k${sample.timeSec}`}
              style={{ left: `${at(sample.timeSec)}%` }}
            />
          ))}
        <b
          className="tracking-strip-off"
          style={{ left: 0, width: `${at(tracker.startSec)}%` }}
        />
        <b
          className="tracking-strip-off"
          style={{ left: `${at(tracker.endSec)}%`, right: 0 }}
        />
        <em style={{ left: `${at(current)}%` }} />
      </div>
      <span className="field-note">
        {samples.length > 0
          ? `Seguido de ${formatTimecode(
              Math.max(0, samples[0].timeSec - from),
              1,
            )} a ${formatTimecode(
              Math.max(0, samples[samples.length - 1].timeSec - from),
              1,
            )} del clip`
          : "Sin analizar: la zona se queda fija."}
      </span>
    </div>
  );
}

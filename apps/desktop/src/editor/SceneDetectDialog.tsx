import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  SceneAnalysis,
  SceneCut,
  ScenesProgress,
} from "../types";
import { formatTimecode, newJobId } from "../lib/format";
import {
  IconFilm,
  IconLoader,
  IconScissors,
  IconWarning,
  IconX,
} from "../components/Icons";

export type SceneDetectTarget = {
  clipId: string;
  clipName: string;
  inputPath: string;
  /** Inicio del tramo visible del clip dentro del archivo fuente. */
  sourceStartSec: number;
  /** Duración del tramo visible en segundos de fuente. */
  sourceDurationSec: number;
};

type Props = {
  target: SceneDetectTarget;
  onApply: (cuts: SceneCut[]) => void;
  onClose: () => void;
};

const THRESHOLD_OPTIONS = [
  {
    value: 16,
    label: "Suave",
    description: "Solo cortes muy claros (menos escenas).",
  },
  {
    value: 10,
    label: "Normal",
    description: "Equilibrio entre cortes y cambios de plano.",
  },
  {
    value: 5,
    label: "Alta",
    description: "Detecta cambios más sutiles (más escenas).",
  },
] as const;

const DEFAULT_THRESHOLD = 10;
const DEFAULT_MIN_SHOT = 1.0;

export function SceneDetectDialog({ target, onApply, onClose }: Props) {
  const [threshold, setThreshold] = useState<number>(DEFAULT_THRESHOLD);
  const [minShot, setMinShot] = useState<number>(DEFAULT_MIN_SHOT);
  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState<ScenesProgress["progress"] | null>(
    null,
  );
  const [analysis, setAnalysis] = useState<SceneAnalysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    let unlisten: (() => void) | undefined;
    void listen<ScenesProgress>("scenes-progress", (event) => {
      if (event.payload.jobId === jobIdRef.current) {
        setProgress(event.payload.progress);
      }
    }).then((stop) => {
      if (!mountedRef.current) {
        stop();
      } else {
        unlisten = stop;
      }
    });
    return () => {
      mountedRef.current = false;
      unlisten?.();
    };
  }, []);

  const cancelCurrent = useCallback(() => {
    const jobId = jobIdRef.current;
    if (!jobId) {
      return;
    }
    jobIdRef.current = null;
    void invoke("cancel_encode", { jobId }).catch(() => {
      // El análisis ya pudo terminar.
    });
  }, []);

  useEffect(() => () => cancelCurrent(), [cancelCurrent]);

  const analyze = useCallback(
    async (nextThreshold: number, nextMinShot: number) => {
      cancelCurrent();
      const jobId = newJobId();
      jobIdRef.current = jobId;
      setAnalyzing(true);
      setProgress(null);
      setAnalysis(null);
      setError(null);
      try {
        const result = await invoke<SceneAnalysis>("analyze_scenes", {
          jobId,
          input: target.inputPath,
          startSec: target.sourceStartSec,
          durationSec: target.sourceDurationSec,
          threshold: nextThreshold,
          minShotSec: nextMinShot,
        });
        if (jobIdRef.current === jobId) {
          setAnalysis(result);
        }
      } catch (reason) {
        if (jobIdRef.current === jobId) {
          setError(String(reason));
        }
      } finally {
        if (jobIdRef.current === jobId) {
          jobIdRef.current = null;
          if (mountedRef.current) {
            setAnalyzing(false);
          }
        }
      }
    },
    [cancelCurrent, target.inputPath, target.sourceDurationSec, target.sourceStartSec],
  );

  useEffect(() => {
    void analyze(DEFAULT_THRESHOLD, DEFAULT_MIN_SHOT);
  }, [analyze]);

  const close = () => {
    cancelCurrent();
    onClose();
  };

  const cuts = analysis?.cuts ?? [];
  const percent = Math.max(
    0,
    Math.min(100, progress?.percent ?? 0),
  );

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          close();
        }
      }}
    >
      <div
        className="modal scene-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Detectar escenas"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconFilm size={18} />
            </span>
            <div>
              <div className="modal-title">Detectar escenas</div>
              <div className="modal-subtitle" title={target.inputPath}>
                {target.clipName}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            title="Cerrar"
            aria-label="Cerrar"
          >
            <IconX size={16} />
          </button>
        </div>

        <div className="field">
          <div className="field-label">Sensibilidad</div>
          <div className="scene-threshold-options">
            {THRESHOLD_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`scene-option ${
                  threshold === option.value ? "is-selected" : ""
                }`}
                onClick={() => setThreshold(option.value)}
                disabled={analyzing}
                title={option.description}
              >
                <strong>{option.label}</strong>
                <span>{option.description}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="field scene-fields-row">
          <label className="field-row">
            <span>Duración mínima de toma</span>
            <span className="field-with-unit">
              <input
                type="number"
                min={0.2}
                max={10}
                step={0.1}
                value={minShot}
                disabled={analyzing}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  setMinShot(
                    Number.isFinite(value)
                      ? Math.max(0.2, Math.min(10, value))
                      : DEFAULT_MIN_SHOT,
                  );
                }}
              />
              <em>s</em>
            </span>
          </label>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void analyze(threshold, minShot)}
            disabled={
              analyzing || Math.abs(threshold - (analysis?.threshold ?? -1)) < 0.01 &&
              Math.abs(minShot - (analysis?.minShotSec ?? -1)) < 0.01
            }
          >
            {analyzing ? (
              <>
                <IconLoader size={13} className="spin" /> Analizando…
              </>
            ) : (
              "Volver a analizar"
            )}
          </button>
        </div>

        {analyzing && (
          <div className="scene-progress">
            <div className="scene-progress-head">
              <span>Buscando cambios de plano…</span>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => {
                  cancelCurrent();
                  setAnalyzing(false);
                }}
              >
                Cancelar
              </button>
            </div>
            <div className="progress-bar">
              <div
                className={`progress-fill ${
                  progress ? "" : "is-indeterminate"
                }`}
                style={{ width: progress ? `${percent}%` : "34%" }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="scene-error">
            <IconWarning size={14} /> {error}
          </div>
        )}

        {analysis && !analyzing && (
          <>
            {cuts.length === 0 ? (
              <div className="scene-empty">
                No se detectaron cortes con estos ajustes. Baja la sensibilidad
                (el umbral) o reduce la duración mínima de toma.
              </div>
            ) : (
              <>
                <div className="scene-summary">
                  {cuts.length} {cuts.length === 1 ? "corte" : "cortes"} ·{" "}
                  {cuts.length + 1} escenas
                </div>
                <div className="scene-strip" aria-hidden="true">
                  <span className="scene-strip-fill" />
                  {cuts.map((cut) => (
                    <span
                      key={cut.timeSec}
                      className="scene-strip-cut"
                      style={{
                        left: `${Math.max(
                          0,
                          Math.min(
                            100,
                            ((cut.timeSec - target.sourceStartSec) /
                              Math.max(0.01, target.sourceDurationSec)) *
                              100,
                          ),
                        )}%`,
                      }}
                    />
                  ))}
                </div>
                <div className="scene-cut-list">
                  {cuts.map((cut, index) => (
                    <div className="scene-cut-row" key={cut.timeSec}>
                      <span className="scene-cut-index">
                        {index + 1}
                      </span>
                      <span className="scene-cut-time">
                        {formatTimecode(
                          cut.timeSec - target.sourceStartSec,
                          1,
                        )}
                      </span>
                      <span className="scene-cut-score">
                        cambio {cut.score.toFixed(1)}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        <div className="field-note scene-hint">
          Solo se divide el clip seleccionado. Los cortes muy cercanos a los
          bordes o a otro corte se descartan según la duración mínima. Se puede
          deshacer con Ctrl+Z.
        </div>

        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={close}>
            Cancelar
          </button>
          <button
            type="button"
            className="primary-button small"
            disabled={analyzing || cuts.length === 0}
            onClick={() => {
              onApply(cuts);
              onClose();
            }}
          >
            <IconScissors size={14} />{" "}
            {cuts.length > 0
              ? `Dividir en ${cuts.length + 1} escenas`
              : "Dividir"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

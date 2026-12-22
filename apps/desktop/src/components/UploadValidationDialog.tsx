import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  UploadValidationProgress,
  UploadValidationResult,
} from "../types";
import { fileName, formatBitrate, formatBytes, formatFps } from "../lib/format";
import { newJobId } from "../lib/format";
import {
  IconCheckCircle,
  IconLoader,
  IconUpload,
  IconWarning,
  IconX,
} from "./Icons";

type Props = {
  masterPath: string;
  presetLabel?: string | null;
  onClose: () => void;
};

function toneForScore(score: number): "excellent" | "good" | "ok" | "low" {
  if (score >= 95) {
    return "excellent";
  }
  if (score >= 85) {
    return "good";
  }
  if (score >= 70) {
    return "ok";
  }
  return "low";
}

function labelForScore(score: number): string {
  if (score >= 95) {
    return "Excelente";
  }
  if (score >= 85) {
    return "Muy buena";
  }
  if (score >= 70) {
    return "Buena";
  }
  if (score >= 60) {
    return "Aceptable";
  }
  return "Baja";
}

function stageLabel(stage: UploadValidationProgress["stage"]): string {
  switch (stage) {
    case "metadata":
      return "Consultando el video publicado";
    case "download":
      return "Descargando la versión publicada";
    case "analyze":
      return "Comparando calidad con VMAF";
  }
}

export function UploadValidationDialog({
  masterPath,
  presetLabel = null,
  onClose,
}: Props) {
  const [url, setUrl] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<UploadValidationProgress | null>(
    null,
  );
  const [result, setResult] = useState<UploadValidationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    let unlisten: (() => void) | undefined;
    void listen<UploadValidationProgress>(
      "upload-validation-progress",
      (event) => {
        if (event.payload.jobId === jobIdRef.current) {
          setProgress(event.payload);
        }
      },
    ).then((stop) => {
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
      // El trabajo ya pudo terminar.
    });
  }, []);

  useEffect(() => () => cancelCurrent(), [cancelCurrent]);

  const close = () => {
    cancelCurrent();
    setRunning(false);
    onClose();
  };

  const start = async () => {
    const trimmed = url.trim();
    if (!trimmed) {
      setError("Pega la URL del video publicado.");
      return;
    }
    if (!/^https?:\/\//i.test(trimmed)) {
      setError("La URL debe empezar por http:// o https://.");
      return;
    }
    cancelCurrent();
    const jobId = newJobId();
    jobIdRef.current = jobId;
    setRunning(true);
    setProgress(null);
    setResult(null);
    setError(null);
    try {
      const next = await invoke<UploadValidationResult>("validate_upload", {
        jobId,
        masterPath,
        url: trimmed,
      });
      if (jobIdRef.current === jobId && mountedRef.current) {
        setResult(next);
      }
    } catch (reason) {
      if (jobIdRef.current === jobId && mountedRef.current) {
        setError(String(reason));
      }
    } finally {
      if (jobIdRef.current === jobId) {
        jobIdRef.current = null;
        if (mountedRef.current) {
          setRunning(false);
        }
      }
    }
  };

  const percent =
    progress?.percent != null
      ? Math.max(0, Math.min(100, progress.percent))
      : null;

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
        className="modal upload-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Validar tras publicar"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconUpload size={18} />
            </span>
            <div>
              <div className="modal-title">Validar tras publicar</div>
              <div className="modal-subtitle" title={masterPath}>
                {presetLabel ? `${presetLabel} · ` : ""}
                {fileName(masterPath)}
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

        <div className="upload-intro">
          Pega el enlace del video que ya subiste. La app descarga la versión
          que sirve la plataforma (solo el video, sin reproducir ni subir nada)
          y la compara con tu máster exportado.
        </div>

        <div className="field upload-url-field">
          <div className="field-label">Enlace del video publicado</div>
          <div className="field-row">
            <input
              className="text-input"
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://www.youtube.com/watch?v=…"
              disabled={running}
              autoFocus
              onKeyDown={(event) => {
                if (event.key === "Enter" && !running) {
                  void start();
                }
              }}
            />
            <button
              type="button"
              className="primary-button small"
              onClick={() => void start()}
              disabled={running || url.trim().length === 0}
            >
              {running ? (
                <>
                  <IconLoader size={13} className="spin" /> Validando…
                </>
              ) : (
                "Validar"
              )}
            </button>
          </div>
          <div className="field-note">
            Usa solo videos propios y respeta las condiciones de la plataforma.
            Algunas plataformas o videos privados pueden pedir inicio de sesión
            y no estarán disponibles.
          </div>
        </div>

        {running && (
          <div className="upload-progress">
            <div className="upload-progress-head">
              <span>
                {stageLabel(progress?.stage ?? "metadata")}
                {percent != null ? ` · ${Math.round(percent)}%` : "…"}
              </span>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => {
                  cancelCurrent();
                  setRunning(false);
                }}
              >
                Cancelar
              </button>
            </div>
            <div className="progress-bar">
              <div
                className={`progress-fill ${
                  percent == null ? "is-indeterminate" : ""
                }`}
                style={{ width: percent != null ? `${percent}%` : "34%" }}
              />
            </div>
            {progress?.message && (
              <div className="upload-progress-message">
                {progress.message}
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="upload-error">
            <IconWarning size={14} />
            <span>{error}</span>
          </div>
        )}

        {result && !running && (
          <div className="upload-result">
            <div className="upload-score-row">
              <div>
                <div className="upload-result-title">
                  <IconCheckCircle size={16} /> Calidad servida por la
                  plataforma
                </div>
                <div className="upload-result-sub">
                  VMAF contra tu máster · {result.analyzedDurationSec.toFixed(1)} s
                  analizados · {result.frames} fotogramas ·{" "}
                  {result.elapsedSec.toFixed(0)} s
                </div>
              </div>
              <div className="upload-score-block">
                <span className={`vmaf-score is-${toneForScore(result.score)}`}>
                  {result.score.toFixed(1)}
                </span>
                <span className={`upload-score-label is-${toneForScore(result.score)}`}>
                  {labelForScore(result.score)}
                </span>
              </div>
            </div>

            <div className="upload-detail-grid">
              <div>
                <span>Plataforma</span>
                <strong>{result.platform.site}</strong>
              </div>
              <div>
                <span>Formato servido</span>
                <strong>
                  {result.platform.width && result.platform.height
                    ? `${result.platform.width}×${result.platform.height}`
                    : "sin datos"}
                  {result.platform.fps
                    ? ` · ${formatFps(result.platform.fps)}`
                    : ""}
                </strong>
              </div>
              <div>
                <span>Códec de video</span>
                <strong>
                  {result.platform.videoCodec ?? "—"} ·{" "}
                  {formatBitrate(result.platform.videoBitrateKbps)}
                </strong>
              </div>
              <div>
                <span>Audio</span>
                <strong>
                  {result.platform.audioCodec ?? "sin audio"} ·{" "}
                  {formatBitrate(result.platform.audioBitrateKbps)}
                </strong>
              </div>
              <div>
                <span>Archivo descargado</span>
                <strong>{formatBytes(result.downloadedBytes)}</strong>
              </div>
              <div>
                <span>Tu máster</span>
                <strong>
                  {result.referenceWidth}×{result.referenceHeight} ·{" "}
                  {formatFps(result.referenceFps)}
                </strong>
              </div>
            </div>

            {result.platform.title && (
              <div className="upload-platform-title" title={result.platform.title}>
                «{result.platform.title}»
              </div>
            )}
            {result.note && (
              <div className="upload-note">
                <IconWarning size={13} /> {result.note}
              </div>
            )}
            <div className="field-note upload-method-note">
              La plataforma volvió a codificar el archivo. 95–100 es
              visualmente indistinguible; 85–95 muy buena; 70–85 buena;
              60–70 aceptable; menos de 60 baja. Se analiza una muestra de
              fotogramas para acortar la espera.
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={close}>
            Cerrar
          </button>
          {result && !running && (
            <button
              type="button"
              className="primary-button small"
              onClick={() => void start()}
            >
              Validar de nuevo
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

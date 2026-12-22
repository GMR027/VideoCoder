import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  CropFocus,
  EncodeProgress,
  FillMode,
  Orientation,
  TrimRange,
  VmafResult,
} from "../types";
import { newJobId } from "../lib/format";
import {
  IconLoader,
  IconSpark,
  IconWarning,
  IconX,
} from "./Icons";

export type VmafRequest = {
  input: string;
  output: string;
  presetId: string;
  fill: FillMode;
  orientation?: Orientation;
  trim?: TrimRange | null;
  cropFocus?: CropFocus | null;
};

type Props = {
  request: VmafRequest;
  compact?: boolean;
  disabledReason?: string | null;
};

type Status = "idle" | "analyzing" | "done" | "error";

export function VmafPanel({
  request,
  compact = false,
  disabledReason = null,
}: Props) {
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<VmafResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<EncodeProgress | null>(null);
  const jobIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void listen<EncodeProgress>("vmaf-progress", (event) => {
      if (event.payload.jobId === jobIdRef.current) {
        setProgress(event.payload);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
      }
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    setStatus("idle");
    setResult(null);
    setError(null);
    setProgress(null);
  }, [
    request.input,
    request.output,
    request.presetId,
    request.cropFocus?.x,
    request.cropFocus?.y,
  ]);

  useEffect(
    () => () => {
      const jobId = jobIdRef.current;
      if (jobId) {
        void invoke("cancel_encode", { jobId }).catch(() => {
          // El análisis pudo terminar antes de desmontar.
        });
      }
    },
    [],
  );

  const analyze = async () => {
    if (disabledReason || status === "analyzing") {
      return;
    }

    setStatus("analyzing");
    setError(null);
    setResult(null);
    setProgress(null);
    cancelledRef.current = false;
    const jobId = newJobId();
    jobIdRef.current = jobId;

    try {
      const next = await invoke<VmafResult>("analyze_vmaf", {
        jobId,
        input: request.input,
        output: request.output,
        presetId: request.presetId,
        fill: request.fill,
        orientation: request.orientation ?? null,
        trim: request.trim ?? null,
        cropFocus: request.cropFocus ?? null,
      });
      if (!cancelledRef.current) {
        setResult(next);
        setStatus("done");
      }
    } catch (reason) {
      if (!cancelledRef.current) {
        setError(String(reason));
        setStatus("error");
      } else {
        setStatus("idle");
      }
    } finally {
      jobIdRef.current = null;
      setProgress(null);
    }
  };

  const cancel = () => {
    const jobId = jobIdRef.current;
    if (!jobId) {
      return;
    }
    cancelledRef.current = true;
    void invoke("cancel_encode", { jobId }).catch(() => {
      // El proceso ya pudo haber terminado.
    });
  };

  const percent = Math.min(100, Math.max(0, progress?.percent ?? 0));

  if (compact) {
    if (disabledReason) {
      return (
        <span className="vmaf-compact is-disabled" title={disabledReason}>
          VMAF
        </span>
      );
    }
    if (status === "analyzing") {
      return (
        <button
          type="button"
          className="vmaf-compact is-loading"
          onClick={cancel}
          title="Cancelar análisis VMAF"
        >
          <IconLoader size={12} className="spin" />
          {progress ? `${Math.round(percent)}%` : "…"}
        </button>
      );
    }
    if (status === "done" && result) {
      return (
        <button
          type="button"
          className={`vmaf-compact is-${toneForScore(result.score)}`}
          onClick={() => void analyze()}
          title={`VMAF ${result.score.toFixed(1)} · mín. ${result.minScore.toFixed(
            1,
          )} · máx. ${result.maxScore.toFixed(1)} · ${result.frames} frames. Pulsa para repetir.`}
        >
          VMAF {result.score.toFixed(1)}
        </button>
      );
    }
    if (status === "error") {
      return (
        <button
          type="button"
          className="vmaf-compact is-error"
          onClick={() => void analyze()}
          title={error ?? "No se pudo calcular VMAF. Pulsa para reintentar."}
        >
          <IconWarning size={12} /> VMAF
        </button>
      );
    }
    return (
      <button
        type="button"
        className="vmaf-compact"
        onClick={() => void analyze()}
        title="Calcular VMAF comparando con el original"
      >
        VMAF
      </button>
    );
  }

  return (
    <section className="vmaf-panel">
      <div className="vmaf-head">
        <div>
          <span className="vmaf-title">Calidad frente al original</span>
          <span className="vmaf-sub">
            VMAF compara el MP4 con la fuente. 100 es visualmente idéntico.
          </span>
        </div>
        {status === "done" && result && (
          <span className={`vmaf-score is-${toneForScore(result.score)}`}>
            {result.score.toFixed(1)}
          </span>
        )}
      </div>

      {disabledReason ? (
        <div className="vmaf-note">
          <IconWarning size={14} />
          <span>{disabledReason}</span>
        </div>
      ) : status === "analyzing" ? (
        <>
          <div className="vmaf-progress-row">
            <span>
              Analizando calidad{progress ? ` · ${Math.round(percent)}%` : "…"}
            </span>
            <button type="button" className="vmaf-cancel" onClick={cancel}>
              <IconX size={13} /> Cancelar
            </button>
          </div>
          <div
            className={`progress-bar vmaf-progress ${
              progress ? "" : "is-indeterminate"
            }`}
          >
            <div
              className="progress-fill"
              style={{ width: progress ? `${percent}%` : "34%" }}
            />
          </div>
        </>
      ) : status === "done" && result ? (
        <div className="vmaf-result">
          <div className="vmaf-result-top">
            <span className={`vmaf-rating is-${toneForScore(result.score)}`}>
              {labelForScore(result.score)}
            </span>
            <span className="vmaf-detail">
              mín. {result.minScore.toFixed(1)} · máx.{" "}
              {result.maxScore.toFixed(1)} · {result.frames} frames
            </span>
          </div>
          <div className="vmaf-meter" aria-hidden="true">
            <span style={{ width: `${Math.min(100, result.score)}%` }} />
          </div>
          <button
            type="button"
            className="vmaf-again"
            onClick={() => void analyze()}
          >
            Volver a analizar
          </button>
        </div>
      ) : status === "error" ? (
        <div className="vmaf-error">
          <IconWarning size={14} />
          <span>{error}</span>
          <button type="button" onClick={() => void analyze()}>
            Reintentar
          </button>
        </div>
      ) : (
        <div className="vmaf-idle">
          <button
            type="button"
            className="secondary-button vmaf-start"
            onClick={() => void analyze()}
          >
            <IconSpark size={14} /> Calcular VMAF
          </button>
          <span className="vmaf-note-text">
            Puede tardar en videos largos; solo analiza el video, no el audio.
          </span>
        </div>
      )}
    </section>
  );
}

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

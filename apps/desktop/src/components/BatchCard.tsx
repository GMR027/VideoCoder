import { useState } from "react";
import type { BatchJob } from "../types";
import { formatBytes, formatDuration, platformColor } from "../lib/format";
import { isStabilizationActive } from "../lib/stabilization";
import {
  IconCheck,
  IconFolder,
  IconLoader,
  IconScissors,
  IconSpark,
  IconUpload,
  IconWarning,
  IconX,
} from "./Icons";
import { UploadValidationDialog } from "./UploadValidationDialog";
import { VmafPanel } from "./VmafPanel";

type Props = {
  jobs: BatchJob[];
  running: boolean;
  onCancel: () => void;
  onOpenFolder: () => void;
  onEdit: (path: string) => void;
  onAnother: () => void;
};

export function BatchCard({
  jobs,
  running,
  onCancel,
  onOpenFolder,
  onEdit,
  onAnother,
}: Props) {
  const [uploadTarget, setUploadTarget] = useState<{
    path: string;
    label: string;
  } | null>(null);
  const done = jobs.filter((job) => job.status === "done").length;
  const errors = jobs.filter((job) => job.status === "error").length;
  const cancelled = jobs.filter((job) => job.status === "cancelled").length;
  const total = jobs.length;
  const percent = total > 0 ? (done / total) * 100 : 0;

  return (
    <section className="panel batch-card">
      <div className="batch-head">
        <div>
          <div className="plan-title">
            {running ? "Preparando lote" : "Lote terminado"}
          </div>
          <div className="batch-sub">
            {done} de {total} listos
            {errors > 0 ? ` · ${errors} con error` : ""}
            {cancelled > 0 ? ` · ${cancelled} cancelados` : ""}
          </div>
        </div>
        <span className="encoder-badge">
          {done}/{total}
        </span>
      </div>

      <div className="progress-bar batch-overall">
        <div className="progress-fill" style={{ width: `${percent}%` }} />
      </div>

      <div className="batch-list">
        {jobs.map((job) => (
          <div className={`batch-item is-${job.status}`} key={job.id}>
            <span
              className="batch-dot"
              style={{ background: platformColor(job.platform) }}
            />
            <div className="batch-item-main">
              <div className="batch-item-top">
                <span className="batch-item-label">{job.label}</span>
                <span className="batch-item-format">
                  {job.orientation === "vertical" ? "9:16" : "16:9"}
                </span>
                {job.trim && (
                  <span className="batch-item-trim">
                    {formatDuration(job.trim.endSec - job.trim.startSec)}
                  </span>
                )}
                <span className="batch-item-status">
                  {statusLabel(job.status)}
                </span>
              </div>

              {job.status === "encoding" && (
                <div className="batch-progress">
                  <div
                    className={`batch-progress-fill ${
                      job.progress ? "" : "is-indeterminate"
                    }`}
                    style={{
                      width: job.progress
                        ? `${Math.min(
                            100,
                            Math.max(0, job.progress.percent ?? 0),
                          )}%`
                        : "34%",
                    }}
                  />
                </div>
              )}

              {job.status === "done" && (
                <div className="batch-item-meta">
                  {formatBytes(job.sizeBytes ?? 0)}
                  {job.elapsedSec != null
                    ? ` · ${job.elapsedSec.toFixed(1)} s`
                    : ""}
                  {job.inputPath && job.outputPath && (
                    <VmafPanel
                      compact
                      disabledReason={
                        running
                          ? "Espera a que termine el lote."
                          : job.isHdr
                            ? "VMAF no está disponible para exportaciones HDR en esta fase."
                            : isStabilizationActive(job.stabilization)
                              ? "VMAF compara con el original sin estabilizar; no se muestra con estabilización en esta fase."
                              : null
                      }
                      request={{
                        input: job.inputPath,
                        output: job.outputPath,
                        presetId: job.presetId,
                        fill: job.fill ?? "blur",
                        orientation: job.orientation,
                        trim: job.trim ?? null,
                        cropFocus: job.cropFocus ?? null,
                      }}
                    />
                  )}
                  {job.outputPath &&
                    !job.isHdr &&
                    ["youtube", "instagram", "tiktok", "facebook"].includes(
                      job.platform,
                    ) && (
                      <button
                        type="button"
                        className="secondary-button compact batch-validate"
                        onClick={() =>
                          setUploadTarget({
                            path: job.outputPath!,
                            label: job.label,
                          })
                        }
                        title="Descargar la versión publicada y compararla con este máster"
                      >
                        <IconUpload size={12} /> Validar
                      </button>
                    )}
                </div>
              )}

              {job.status === "error" && (
                <div className="batch-item-error">{job.error}</div>
              )}

              {job.note && <div className="batch-item-note">{job.note}</div>}
            </div>

            <span className="batch-status-icon">
              {statusIcon(job.status)}
            </span>
            {job.status === "done" && job.outputPath && (
              <button
                type="button"
                className="icon-button mini batch-edit"
                onClick={() => onEdit(job.outputPath!)}
                title="Editar en Editor"
                aria-label="Editar en Editor"
              >
                <IconScissors size={13} />
              </button>
            )}
          </div>
        ))}
      </div>

      {running ? (
        <button type="button" className="cancel-button" onClick={onCancel}>
          <IconX size={15} /> Cancelar lote
        </button>
      ) : (
        <div className="button-row">
          <button
            type="button"
            className="primary-button small"
            onClick={onOpenFolder}
          >
            <IconFolder size={16} /> Abrir carpeta
          </button>
          <button type="button" className="secondary-button" onClick={onAnother}>
            <IconSpark size={15} /> Preparar de nuevo
          </button>
        </div>
      )}

      {uploadTarget && (
        <UploadValidationDialog
          masterPath={uploadTarget.path}
          presetLabel={uploadTarget.label}
          onClose={() => setUploadTarget(null)}
        />
      )}
    </section>
  );
}

function statusLabel(status: BatchJob["status"]): string {
  switch (status) {
    case "pending":
      return "En espera";
    case "encoding":
      return "Codificando";
    case "done":
      return "Listo";
    case "error":
      return "Error";
    case "cancelled":
      return "Cancelado";
  }
}

function statusIcon(status: BatchJob["status"]) {
  switch (status) {
    case "encoding":
      return <IconLoader size={14} className="spin" />;
    case "done":
      return <IconCheck size={14} />;
    case "error":
      return <IconWarning size={14} />;
    case "cancelled":
      return <IconX size={14} />;
    default:
      return <span className="batch-pending-dot" />;
  }
}

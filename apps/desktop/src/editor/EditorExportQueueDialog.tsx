import type { EditorExportQueueItem } from "./useEditorExportQueue";
import { formatBytes, formatDuration, formatTimecode } from "../lib/format";
import { outputFormatLabel } from "./exportFormat";
import {
  IconCheckCircle,
  IconFolder,
  IconLoader,
  IconPause,
  IconPlay,
  IconRefresh,
  IconTrash,
  IconWarning,
  IconX,
} from "../components/Icons";

type Props = {
  open: boolean;
  items: EditorExportQueueItem[];
  paused: boolean;
  active: boolean;
  running: boolean;
  appBusy: boolean;
  onClose: () => void;
  onPause: () => void;
  onResume: () => void;
  onCancelCurrent: () => void;
  onCancelAll: () => void;
  onRetryItem: (id: string) => void;
  onRetryFailed: () => void;
  onRemoveItem: (id: string) => void;
  onClearFinished: () => void;
  onOpenFolder: (path: string) => void;
  onPreview: (path: string) => void;
};

const QUALITY_LABELS: Record<EditorExportQueueItem["quality"], string> = {
  ultra: "Nitidez máxima",
  high: "Alta",
  balanced: "Equilibrada",
};

const STATUS_LABELS: Record<EditorExportQueueItem["status"], string> = {
  pending: "Pendiente",
  rendering: "Exportando",
  done: "Completada",
  error: "Error",
  cancelled: "Cancelada",
  interrupted: "Interrumpida",
};

export function EditorExportQueueDialog({
  open,
  items,
  paused,
  active,
  running,
  appBusy,
  onClose,
  onPause,
  onResume,
  onCancelCurrent,
  onCancelAll,
  onRetryItem,
  onRetryFailed,
  onRemoveItem,
  onClearFinished,
  onOpenFolder,
  onPreview,
}: Props) {
  if (!open) {
    return null;
  }

  const pending = items.filter(
    (item) =>
      item.status === "pending" ||
      item.status === "rendering" ||
      item.status === "interrupted",
  ).length;
  const done = items.filter((item) => item.status === "done").length;
  const failed = items.filter((item) => item.status === "error").length;
  const finished = items.filter(
    (item) => item.status === "done" || item.status === "cancelled",
  ).length;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="modal editor-export-queue-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Cola de exportación"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconPlay size={18} />
            </span>
            <div>
              <span className="modal-title">Cola de exportación</span>
              <span className="editor-queue-subtitle">
                {items.length === 0
                  ? "Sin trabajos"
                  : `${pending} pendiente${pending === 1 ? "" : "s"} · ${done} completada${done === 1 ? "" : "s"}${failed > 0 ? ` · ${failed} con error` : ""}`}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar cola de exportación"
          >
            <IconX size={17} />
          </button>
        </div>

        {appBusy && (
          <div className="editor-export-note">
            <IconWarning size={14} />
            <span>
              Hay otra codificación en curso. La cola empezará cuando termine.
            </span>
          </div>
        )}

        <div className="editor-queue-toolbar">
          {active && !paused ? (
            <button
              type="button"
              className="secondary-button compact"
              onClick={onPause}
            >
              <IconPause size={13} /> Pausar
            </button>
          ) : (
            <button
              type="button"
              className="secondary-button compact"
              disabled={pending === 0 || appBusy}
              onClick={onResume}
            >
              <IconPlay size={13} /> Reanudar
            </button>
          )}
          {running && (
            <button
              type="button"
              className="secondary-button compact"
              onClick={onCancelCurrent}
            >
              <IconX size={13} /> Cancelar actual
            </button>
          )}
          <button
            type="button"
            className="secondary-button compact"
            disabled={pending === 0 && !running}
            onClick={onCancelAll}
          >
            Cancelar todo
          </button>
          {failed > 0 && (
            <button
              type="button"
              className="secondary-button compact"
              onClick={onRetryFailed}
            >
              <IconRefresh size={13} /> Reintentar fallidas
            </button>
          )}
          {finished > 0 && (
            <button
              type="button"
              className="secondary-button compact"
              onClick={onClearFinished}
            >
              <IconTrash size={13} /> Limpiar terminadas
            </button>
          )}
        </div>

        <div className="editor-queue-list">
          {items.length === 0 ? (
            <div className="editor-queue-empty">
              <IconPlay size={22} />
              <strong>La cola está vacía</strong>
              <span>
                Configura una exportación desde el Editor y pulsa “Añadir a la
                cola”. Se procesarán una detrás de otra.
              </span>
            </div>
          ) : (
            items.map((item) => {
              const rendering = item.status === "rendering";
              const completed = item.status === "done";
              const retryable =
                item.status === "error" ||
                item.status === "interrupted" ||
                item.status === "cancelled";
              const percent = Math.min(
                100,
                Math.max(0, item.progress?.percent ?? 0),
              );
              return (
                <article
                  className={`editor-queue-item is-${item.status}`}
                  key={item.id}
                >
                  <div className="editor-queue-item-head">
                    <div>
                      <strong>{item.projectName}</strong>
                      <span>
                        {item.targetLabel} · {outputFormatLabel(item)} ·{" "}
                        {QUALITY_LABELS[item.quality]} ·{" "}
                        {formatTimecode(item.durationSec, 1)}
                      </span>
                    </div>
                    <span className={`editor-queue-status is-${item.status}`}>
                      {item.status === "done" && <IconCheckCircle size={12} />}
                      {item.status === "error" && <IconWarning size={12} />}
                      {rendering && <IconLoader size={12} className="spin" />}
                      {STATUS_LABELS[item.status]}
                    </span>
                  </div>

                  {rendering && (
                    <div className="editor-queue-progress">
                      <div
                        className={`progress-bar ${
                          item.progress ? "" : "is-indeterminate"
                        }`}
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(percent)}
                      >
                        <div
                          className="progress-fill"
                          style={{
                            width: item.progress ? `${percent}%` : "34%",
                          }}
                        />
                      </div>
                      <span>
                        {item.progress
                          ? `${percent.toFixed(0)}% · ${item.progress.speed?.toFixed(2) ?? "—"}×`
                          : "Preparando…"}
                      </span>
                    </div>
                  )}

                  {item.error && (
                    <div className="editor-queue-error">
                      <IconWarning size={13} />
                      <span>{item.error}</span>
                    </div>
                  )}
                  {item.note && !item.error && (
                    <div className="editor-queue-note">{item.note}</div>
                  )}

                  {completed && item.outputPath && (
                    <div className="editor-queue-result">
                      <span>
                        {formatBytes(item.sizeBytes ?? 0)} ·{" "}
                        {formatDuration(item.elapsedSec ?? 0)}
                      </span>
                      <div>
                        <button
                          type="button"
                          className="secondary-button compact"
                          onClick={() => onPreview(item.outputPath!)}
                        >
                          <IconPlay size={12} /> Ver
                        </button>
                        <button
                          type="button"
                          className="secondary-button compact"
                          onClick={() => onOpenFolder(item.outputPath!)}
                        >
                          <IconFolder size={12} /> Carpeta
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="editor-queue-actions">
                    {retryable && (
                      <button
                        type="button"
                        className="secondary-button compact"
                        onClick={() => onRetryItem(item.id)}
                      >
                        <IconRefresh size={12} /> Reintentar
                      </button>
                    )}
                    {!rendering && (
                      <button
                        type="button"
                        className="secondary-button compact is-danger"
                        onClick={() => onRemoveItem(item.id)}
                      >
                        <IconTrash size={12} /> Quitar
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>

        <div className="modal-foot">
          Las exportaciones se procesan una a una. La cola se guarda en tu
          equipo y se recupera al volver a abrir la app.
        </div>
      </div>
    </div>
  );
}

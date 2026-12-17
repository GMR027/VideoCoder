import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  IconCheckCircle,
  IconLoader,
  IconMusic,
  IconWarning,
  IconX,
} from "../components/Icons";
import {
  formatBytes,
  formatTimecode,
  fileName,
} from "../lib/format";
import {
  STUDIO_MAX_LOUDNESS,
  STUDIO_MIN_LOUDNESS,
  STUDIO_MAX_TRUE_PEAK,
  STUDIO_MIN_TRUE_PEAK,
  studioDuration,
} from "./project";
import type {
  StudioExportFormat,
  StudioExportRequest,
  StudioExportState,
  StudioProject,
} from "./types";

type Props = {
  project: StudioProject;
  outputDir: string;
  appBusy: boolean;
  exportState: StudioExportState;
  onStart: (request: StudioExportRequest) => void;
  onCancel: () => void;
  onClose: () => void;
  onOpenPath: (path: string) => void;
};

const FORMATS: {
  id: StudioExportFormat;
  label: string;
  detail: string;
  lossy: boolean;
}[] = [
  { id: "wav", label: "WAV", detail: "PCM 16 bits · sin pérdida", lossy: false },
  { id: "mp3", label: "MP3", detail: "Universal · con pérdida", lossy: true },
  { id: "m4a", label: "M4A", detail: "AAC · ideal para redes", lossy: true },
  { id: "flac", label: "FLAC", detail: "Sin pérdida comprimido", lossy: false },
  { id: "ogg", label: "OGG", detail: "Opus · alta eficiencia", lossy: true },
];

const BITRATES = [128, 160, 192, 256, 320];

function estimateBytes(
  format: StudioExportFormat,
  bitrateKbps: number,
  sampleRate: number,
  durationSec: number,
): number {
  if (format === "wav") {
    return sampleRate * 4 * durationSec;
  }
  if (format === "flac") {
    return sampleRate * 4 * durationSec * 0.62;
  }
  return (bitrateKbps * 1000 * durationSec) / 8;
}

export function StudioExportDialog({
  project,
  outputDir,
  appBusy,
  exportState,
  onStart,
  onCancel,
  onClose,
  onOpenPath,
}: Props) {
  const [format, setFormat] = useState<StudioExportFormat>("wav");
  const [bitrateKbps, setBitrateKbps] = useState(192);
  const [normalizeLoudness, setNormalizeLoudness] = useState(
    project.master.normalizeLoudness,
  );
  const [targetLufs, setTargetLufs] = useState(project.master.targetLufs);
  const [truePeakDbtp, setTruePeakDbtp] = useState(project.master.truePeakDbtp);

  const duration = useMemo(() => studioDuration(project), [project]);
  const running = exportState.status === "running";
  const activeFormat = FORMATS.find((entry) => entry.id === format) ?? FORMATS[0];
  const canStart = !appBusy && duration > 0;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !running) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, running]);

  const request: StudioExportRequest = {
    format,
    bitrateKbps: activeFormat.lossy ? bitrateKbps : null,
    normalizeLoudness,
    targetLufs,
    truePeakDbtp,
  };

  const percent =
    exportState.progress != null
      ? Math.max(0, Math.min(100, exportState.progress))
      : null;

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={() => {
        if (!running) {
          onClose();
        }
      }}
    >
      <div
        className="modal studio-export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-export-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <div className="modal-icon">
              <IconMusic size={16} />
            </div>
            <div>
              <div className="modal-title" id="studio-export-title">
                Exportar audio
              </div>
              <div className="studio-export-subtitle">
                {project.name} · {formatTimecode(duration, 1)}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button mini"
            onClick={onClose}
            disabled={running}
            aria-label="Cerrar"
          >
            <IconX size={14} />
          </button>
        </div>

        {running ? (
          <div className="studio-export-progress">
            <div className="studio-export-progress-head">
              <span>
                <IconLoader size={14} className="spin" /> Renderizando mezcla…
              </span>
              <strong>{percent != null ? `${Math.round(percent)} %` : "…"}</strong>
            </div>
            <div className="progress-bar">
              <div
                className={`progress-fill ${percent == null ? "is-indeterminate" : ""}`}
                style={
                  percent != null
                    ? { width: `${Math.max(2, percent)}%` }
                    : undefined
                }
              />
            </div>
            <div className="studio-export-progress-note">
              Formato {activeFormat.label}
              {activeFormat.lossy ? ` · ${bitrateKbps} kbps` : ""}
              {normalizeLoudness
                ? ` · normalizado a ${targetLufs.toFixed(1)} LUFS`
                : ""}
              . Puedes cancelar sin perder el proyecto.
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button compact"
                onClick={onCancel}
              >
                Cancelar exportación
              </button>
            </div>
          </div>
        ) : exportState.status === "done" && exportState.outputPath ? (
          <div className="studio-export-result is-done">
            <div className="studio-export-result-icon">
              <IconCheckCircle size={26} />
            </div>
            <strong>Audio exportado</strong>
            <div className="studio-export-result-path">
              {exportState.outputPath}
            </div>
            <div className="studio-export-result-meta">
              {fileName(exportState.outputPath)}
              {exportState.sizeBytes != null
                ? ` · ${formatBytes(exportState.sizeBytes)}`
                : ""}
              {exportState.elapsedSec != null
                ? ` · ${exportState.elapsedSec.toFixed(1)} s`
                : ""}
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => onOpenPath(exportState.outputPath!)}
              >
                Abrir archivo
              </button>
              <button
                type="button"
                className="primary-button small"
                onClick={onClose}
              >
                Cerrar
              </button>
            </div>
          </div>
        ) : exportState.status === "error" || exportState.status === "cancelled" ? (
          <div className="studio-export-result is-error">
            <div className="studio-export-result-icon">
              <IconWarning size={26} />
            </div>
            <strong>
              {exportState.status === "cancelled"
                ? "Exportación cancelada"
                : "No se pudo exportar"}
            </strong>
            {exportState.error && (
              <div className="studio-export-result-error">
                {exportState.error}
              </div>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button compact"
                onClick={onClose}
              >
                Cerrar
              </button>
              <button
                type="button"
                className="primary-button small"
                onClick={() => onStart(request)}
                disabled={!canStart}
              >
                Reintentar
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="studio-export-section">
              <div className="studio-export-label">Formato</div>
              <div className="studio-format-grid">
                {FORMATS.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className={`studio-format-option ${
                      format === entry.id ? "is-active" : ""
                    }`}
                    onClick={() => setFormat(entry.id)}
                  >
                    <strong>{entry.label}</strong>
                    <span>{entry.detail}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="studio-export-row">
              {activeFormat.lossy && (
                <label className="studio-field">
                  <span className="studio-field-label">Bitrate</span>
                  <select
                    className="studio-select"
                    value={bitrateKbps}
                    onChange={(event) =>
                      setBitrateKbps(Number(event.target.value))
                    }
                  >
                    {BITRATES.map((value) => (
                      <option key={value} value={value}>
                        {value} kbps
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="studio-field">
                <span className="studio-field-label">Salida</span>
                <span className="studio-export-output">
                  {project.sampleRate / 1000} kHz · estéreo · ~
                  {formatBytes(
                    estimateBytes(
                      format,
                      bitrateKbps,
                      project.sampleRate,
                      duration,
                    ),
                  )}
                </span>
              </div>
            </div>

            <div className="studio-export-section">
              <label className="studio-check">
                <input
                  type="checkbox"
                  checked={normalizeLoudness}
                  onChange={(event) =>
                    setNormalizeLoudness(event.target.checked)
                  }
                />
                <span>Normalizar loudness (dos pasadas)</span>
              </label>
              <div className="studio-export-master-grid">
                <label className="studio-field">
                  <span className="studio-field-label">Objetivo (LUFS)</span>
                  <input
                    className="studio-number"
                    type="number"
                    min={STUDIO_MIN_LOUDNESS}
                    max={STUDIO_MAX_LOUDNESS}
                    step={0.5}
                    value={targetLufs}
                    disabled={!normalizeLoudness}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      if (Number.isFinite(value)) {
                        setTargetLufs(
                          Math.min(
                            STUDIO_MAX_LOUDNESS,
                            Math.max(STUDIO_MIN_LOUDNESS, value),
                          ),
                        );
                      }
                    }}
                  />
                </label>
                <label className="studio-field">
                  <span className="studio-field-label">Pico real (dBTP)</span>
                  <input
                    className="studio-number"
                    type="number"
                    min={STUDIO_MIN_TRUE_PEAK}
                    max={STUDIO_MAX_TRUE_PEAK}
                    step={0.1}
                    value={truePeakDbtp}
                    disabled={!normalizeLoudness}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      if (Number.isFinite(value)) {
                        setTruePeakDbtp(
                          Math.min(
                            STUDIO_MAX_TRUE_PEAK,
                            Math.max(STUDIO_MIN_TRUE_PEAK, value),
                          ),
                        );
                      }
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="studio-export-destination">
              <span>Destino</span>
              <strong title={outputDir}>{outputDir || "Carpeta de salida"}</strong>
              <em>
                {project.name}-estudio.{format}
              </em>
            </div>

            {appBusy && (
              <div className="studio-export-warning">
                Hay otra codificación en curso. Espera a que termine para
                exportar.
              </div>
            )}

            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button compact"
                onClick={onClose}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="primary-button small"
                onClick={() => onStart(request)}
                disabled={!canStart}
              >
                Exportar {activeFormat.label}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

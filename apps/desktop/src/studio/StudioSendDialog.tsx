import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  IconArrowRight,
  IconLayers,
  IconLoader,
  IconMusic,
  IconWarning,
  IconX,
} from "../components/Icons";
import { formatTimecode } from "../lib/format";
import { studioDuration } from "./project";
import type { StudioHandoffMode, StudioProject } from "./types";

type Props = {
  project: StudioProject;
  sending: boolean;
  error: string | null;
  onSend: (mode: StudioHandoffMode) => void;
  onClose: () => void;
};

export function StudioSendDialog({
  project,
  sending,
  error,
  onSend,
  onClose,
}: Props) {
  const [mode, setMode] = useState<StudioHandoffMode>("combined");
  const duration = useMemo(() => studioDuration(project), [project]);
  const trackCount = useMemo(
    () =>
      project.tracks.filter((track) =>
        project.clips.some(
          (clip) =>
            clip.trackId === track.id &&
            !clip.muted &&
            clip.volume > 0 &&
            track.volume > 0 &&
            clip.trimEndSec - clip.trimStartSec > 0.05,
        ),
      ).length,
    [project.clips, project.tracks],
  );
  const hasAudio = trackCount > 0;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !sending) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, sending]);

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={() => {
        if (!sending) {
          onClose();
        }
      }}
    >
      <div
        className="modal studio-export-modal studio-send-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-send-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <div className="modal-icon">
              <IconArrowRight size={16} />
            </div>
            <div>
              <div className="modal-title" id="studio-send-title">
                Enviar al Editor
              </div>
              <div className="studio-export-subtitle">
                {project.name} · {formatTimecode(duration, 1)} · {trackCount}{" "}
                {trackCount === 1 ? "pista con audio" : "pistas con audio"}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button mini"
            onClick={onClose}
            disabled={sending}
            aria-label="Cerrar"
          >
            <IconX size={14} />
          </button>
        </div>

        <div className="studio-send-intro">
          Se renderiza el audio del Estudio en WAV con los recortes, fundidos,
          efectos y volumen aplicados, y se añade al proyecto del Editor. Las
          pistas existentes del Editor no se modifican.
        </div>

        <div className="studio-send-options" role="radiogroup" aria-label="Formato de envío">
          <button
            type="button"
            role="radio"
            aria-checked={mode === "combined"}
            className={`studio-send-option ${mode === "combined" ? "is-active" : ""}`}
            onClick={() => setMode("combined")}
            disabled={sending}
          >
            <span className="studio-send-option-icon">
              <IconMusic size={16} />
            </span>
            <span className="studio-send-option-body">
              <strong>Pista combinada</strong>
              <span>
                Una sola pista de audio con la mezcla completa, respetando el
                volumen y el estado de silencio/solo de las pistas de Estudio.
              </span>
              <em>1 pista nueva · 1 clip de audio</em>
            </span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={mode === "separate"}
            className={`studio-send-option ${mode === "separate" ? "is-active" : ""}`}
            onClick={() => setMode("separate")}
            disabled={sending}
          >
            <span className="studio-send-option-icon">
              <IconLayers size={16} />
            </span>
            <span className="studio-send-option-body">
              <strong>Pistas separadas</strong>
              <span>
                Una pista de audio por cada pista de Estudio, alineadas desde el
                inicio para seguir mezclando en el Editor. El silencio/solo se
                conserva como pistas silenciadas.
              </span>
              <em>
                {trackCount} {trackCount === 1 ? "pista nueva" : "pistas nuevas"}{" "}
                · 1 clip de audio por pista
              </em>
            </span>
          </button>
        </div>

        {error && (
          <div className="studio-send-error">
            <IconWarning size={13} /> {error}
          </div>
        )}
        {!hasAudio && (
          <div className="studio-send-error">
            <IconWarning size={13} /> No hay pistas con clips audibles para
            enviar.
          </div>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="secondary-button compact"
            onClick={onClose}
            disabled={sending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="primary-button small"
            onClick={() => onSend(mode)}
            disabled={sending || !hasAudio}
          >
            {sending ? (
              <>
                <IconLoader size={13} className="spin" /> Renderizando audio…
              </>
            ) : (
              <>
                <IconArrowRight size={13} /> Enviar al Editor
              </>
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

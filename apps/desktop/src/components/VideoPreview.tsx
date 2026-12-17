import { useEffect, useState } from "react";
import { mediaUrl } from "../lib/media";
import { IconFolder, IconPlay, IconWarning, IconX } from "./Icons";

type Props = {
  path: string;
  title: string;
  poster?: string;
  onClose: () => void;
  onOpenExternal: () => void;
};

export function VideoPreview({
  path,
  title,
  poster,
  onClose,
  onOpenExternal,
}: Props) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="player-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="player" role="dialog" aria-modal="true" aria-label={title}>
        <div className="player-head">
          <div className="player-title-group">
            <span className="player-icon">
              <IconPlay size={15} />
            </span>
            <div className="player-title-text">
              <div className="player-title">{title}</div>
              <div className="player-path" title={path}>
                {path}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar reproductor"
          >
            <IconX size={17} />
          </button>
        </div>

        {failed ? (
          <div className="player-error">
            <IconWarning size={22} />
            <div>
              <strong>No se pudo reproducir dentro de la app.</strong>
              <div>
                El códec o el contenedor no son compatibles con el reproductor
                integrado. Usa el reproductor del sistema.
              </div>
            </div>
          </div>
        ) : (
          <video
            className="player-video"
            src={mediaUrl(path)}
            poster={poster}
            controls
            autoPlay
            onError={() => setFailed(true)}
          />
        )}

        <div className="player-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={onOpenExternal}
          >
            <IconFolder size={15} /> Abrir en el reproductor del sistema
          </button>
        </div>
      </div>
    </div>
  );
}

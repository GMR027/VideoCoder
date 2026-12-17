import type { EditorVideoTrack } from "./types";
import { IconLayers, IconWarning, IconX } from "../components/Icons";

type Props = {
  track: EditorVideoTrack;
  clipCount: number;
  onConfirm: () => void;
  onClose: () => void;
};

export function EditorRemoveLayerDialog({
  track,
  clipCount,
  onConfirm,
  onClose,
}: Props) {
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
        className="modal editor-remove-asset-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Eliminar capa"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconLayers size={17} />
            </span>
            <span className="modal-title">Eliminar capa</span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar"
          >
            <IconX size={17} />
          </button>
        </div>

        <p className="editor-remove-asset-text">
          La capa <strong>{track.name}</strong> se quitará del proyecto.
        </p>

        {clipCount > 0 ? (
          <div className="editor-remove-asset-warning">
            <IconWarning size={14} />
            <span>
              Contiene {clipCount === 1 ? "1 clip" : `${clipCount} clips`}. Se{" "}
              {clipCount === 1 ? "eliminará también" : "eliminarán también"} de
              la timeline.
            </span>
          </div>
        ) : (
          <p className="editor-remove-asset-hint">
            La capa no contiene clips.
          </p>
        )}

        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="secondary-button is-danger"
            onClick={onConfirm}
          >
            Eliminar capa
          </button>
        </div>
      </div>
    </div>
  );
}

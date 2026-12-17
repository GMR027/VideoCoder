import type { EditorAsset } from "./types";
import { IconTrash, IconWarning, IconX } from "../components/Icons";

type Props = {
  asset: EditorAsset;
  usageCount: number;
  onConfirm: () => void;
  onClose: () => void;
};

export function EditorRemoveAssetDialog({
  asset,
  usageCount,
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
        aria-label="Quitar de la biblioteca"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconTrash size={17} />
            </span>
            <span className="modal-title">Quitar de la biblioteca</span>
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
          <strong>{asset.name}</strong> dejará de aparecer en la biblioteca. El
          archivo original no se borra del disco.
        </p>

        {usageCount > 0 ? (
          <div className="editor-remove-asset-warning">
            <IconWarning size={14} />
            <span>
              Está en uso en la timeline. También se{" "}
              {usageCount === 1
                ? "quitará 1 clip"
                : `quitarán ${usageCount} clips`}
              .
            </span>
          </div>
        ) : (
          <p className="editor-remove-asset-hint">
            No está en uso en la timeline.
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
            Quitar de la biblioteca
          </button>
        </div>
      </div>
    </div>
  );
}

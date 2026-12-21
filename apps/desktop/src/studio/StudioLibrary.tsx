import { useState } from "react";
import { createPortal } from "react-dom";
import type { StudioAsset, WaveformData } from "./types";
import { formatBytes, formatTimecode } from "../lib/format";
import { IconFolder, IconMusic, IconPause, IconPlay, IconPlus, IconScissors, IconTrash, IconUpload, IconVideo, IconX } from "../components/Icons";
import {
  LIBRARY_DEFAULT_FOLDER,
  isInsideLibrary,
  libraryFolderLabel,
} from "../library/library";
import { useLibrary } from "../library/useLibrary";

type Props = {
  assets: StudioAsset[];
  usageCounts: Record<string, number>;
  waveforms: Record<string, WaveformData>;
  missing: Set<string>;
  importing: boolean;
  auditionId: string | null;
  onPickFiles: () => void;
  onPickFolder: () => void;
  onAddToTrack: (assetId: string) => void;
  onTrimAsset: (assetId: string) => void;
  onToggleAudition: (assetId: string) => void;
  onRemoveAsset: (assetId: string) => void;
  libraryRoot: string | null;
  onAddLibraryPath: (path: string) => void;
  onSaveToLibrary: (path: string) => void;
};

function channelLabel(channels: number): string {
  if (channels === 1) {
    return "mono";
  }
  if (channels === 2) {
    return "estéreo";
  }
  return channels > 0 ? `${channels} can.` : "";
}

export function StudioLibrary({
  assets,
  usageCounts,
  waveforms,
  missing,
  importing,
  auditionId,
  onPickFiles,
  onPickFolder,
  onAddToTrack,
  onTrimAsset,
  onToggleAudition,
  onRemoveAsset,
  libraryRoot,
  onAddLibraryPath,
  onSaveToLibrary,
}: Props) {
  const [confirmAsset, setConfirmAsset] = useState<StudioAsset | null>(null);
  const [source, setSource] = useState<"project" | "permanent">("project");
  const { items: libraryItems } = useLibrary(source === "permanent");
  const permanentAssets = libraryItems.filter(
    (item) => item.kind === "audio" || item.kind === "video",
  );

  const requestRemove = (asset: StudioAsset) => {
    const uses = usageCounts[asset.id] ?? 0;
    if (uses > 0) {
      setConfirmAsset(asset);
      return;
    }
    onRemoveAsset(asset.id);
  };

  return (
    <section className="editor-panel studio-library">
      <div className="editor-panel-head">
        <div>
          <h2>Biblioteca</h2>
          <span className="editor-head-hint">
            {source === "permanent"
              ? `${permanentAssets.length} ${
                  permanentAssets.length === 1 ? "recurso" : "recursos"
                }`
              : `${assets.length} ${assets.length === 1 ? "audio" : "audios"}`}
          </span>
        </div>
        <span className="track-chip track-chip-audio">Audio</span>
      </div>

      <div
        className="library-source-tabs"
        role="tablist"
        aria-label="Origen de los recursos"
      >
        <button
          type="button"
          className={source === "project" ? "is-active" : ""}
          onClick={() => setSource("project")}
        >
          Proyecto
        </button>
        <button
          type="button"
          className={source === "permanent" ? "is-active" : ""}
          onClick={() => setSource("permanent")}
        >
          Permanente
        </button>
      </div>

      {source === "project" ? (
        <div className="studio-library-actions">
          <button
            type="button"
            className="secondary-button compact"
            onClick={onPickFiles}
            disabled={importing}
            title="Importar audios o videos (de los videos solo se usa el audio)"
          >
            <IconUpload size={13} /> Importar
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={onPickFolder}
            disabled={importing}
            title="Importar todos los audios y videos de una carpeta"
          >
            <IconFolder size={13} /> Carpeta
          </button>
        </div>
      ) : (
        <div className="studio-library-permanent-hint">
          Recursos guardados en la carpeta Biblioteca de VC. Pulsa + para
          añadirlos al proyecto y a la pista activa.
        </div>
      )}

      <div className="studio-library-list">
        {source === "permanent" ? (
          permanentAssets.length === 0 ? (
            <div className="editor-library-empty">
              <strong>Sin recursos permanentes</strong>
              <span>
                Añade audios o videos desde la pestaña Biblioteca de la app o
                guarda aquí un recurso del proyecto con el botón de guardar.
              </span>
            </div>
          ) : (
            permanentAssets.map((item) => {
              const isVideo = item.kind === "video";
              return (
                <article
                  key={item.path}
                  className="studio-asset"
                  title={item.path}
                >
                  <div className="studio-asset-main">
                    <div className="studio-asset-info">
                      <div className="studio-asset-name">
                        {isVideo ? (
                          <IconVideo size={12} />
                        ) : (
                          <IconMusic size={12} />
                        )}{" "}
                        {item.name}
                      </div>
                      <div className="studio-asset-meta">
                        {isVideo ? "Video · solo audio" : "Audio"} ·{" "}
                        {formatBytes(item.sizeBytes)}
                        {item.folder !== LIBRARY_DEFAULT_FOLDER[item.kind]
                          ? ` · ${libraryFolderLabel(item.folder)}`
                          : ""}
                      </div>
                    </div>
                    <div className="studio-asset-actions">
                      <button
                        type="button"
                        className="icon-button mini"
                        onClick={() => onAddLibraryPath(item.path)}
                        title="Añadir a la pista activa en el cursor"
                        aria-label={`Añadir ${item.name} a la pista`}
                      >
                        <IconPlus size={14} />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          )
        ) : assets.length === 0 ? (
          <div className="editor-library-empty">
            <strong>Sin audios todavía</strong>
            <span>
              Importa audios o videos y arrástralos aquí. De los videos solo
              se carga su audio en la pista.
            </span>
          </div>
        ) : (
          assets.map((asset) => {
            const uses = usageCounts[asset.id] ?? 0;
            const isMissing = missing.has(asset.id);
            const isAuditioning = auditionId === asset.id;
            const isVideo = asset.source === "video";
            const meta = [
              isVideo ? "Video · solo audio" : "",
              formatTimecode(asset.durationSec, 0),
              asset.codec,
              asset.sampleRate > 0
                ? `${(asset.sampleRate / 1000).toFixed(1)} kHz`
                : "",
              channelLabel(asset.channels),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <article
                key={asset.id}
                className={`studio-asset ${isAuditioning ? "is-playing" : ""} ${
                  isMissing ? "is-missing" : ""
                }`}
              >
                <div className="studio-asset-main">
                  <button
                    type="button"
                    className="icon-button mini studio-asset-play"
                    onClick={() => onToggleAudition(asset.id)}
                    disabled={isMissing}
                    title={isAuditioning ? "Detener escucha" : "Escuchar"}
                    aria-label={
                      isAuditioning ? "Detener escucha" : "Escuchar audio"
                    }
                  >
                    {isAuditioning ? (
                      <IconPause size={13} />
                    ) : (
                      <IconPlay size={13} />
                    )}
                  </button>
                  <div className="studio-asset-info" title={asset.path}>
                    <div className="studio-asset-name">
                      {isVideo ? (
                        <IconVideo size={12} />
                      ) : (
                        <IconMusic size={12} />
                      )}{" "}
                      {asset.name}
                    </div>
                    <div className="studio-asset-meta">
                      {isMissing ? "Archivo no encontrado" : meta}
                    </div>
                    {waveforms[asset.id] && (
                      <div className="studio-asset-spark">
                        <svg
                          viewBox="0 0 100 20"
                          preserveAspectRatio="none"
                          aria-hidden="true"
                        >
                          <path
                            d={sparkPath(waveforms[asset.id])}
                          />
                        </svg>
                      </div>
                    )}
                  </div>
                  <div className="studio-asset-actions">
                    <button
                      type="button"
                      className="icon-button mini studio-asset-trim"
                      onClick={() => onTrimAsset(asset.id)}
                      disabled={isMissing || asset.durationSec < 0.5}
                      title="Recortar y añadir a una pista"
                      aria-label={`Recortar ${asset.name} y añadir a una pista`}
                    >
                      <IconScissors size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-button mini"
                      onClick={() => onAddToTrack(asset.id)}
                      disabled={isMissing}
                      title="Añadir a la pista activa en el cursor"
                      aria-label="Añadir a la pista"
                    >
                      <IconPlus size={14} />
                    </button>
                    {!isInsideLibrary(asset.path, libraryRoot) && (
                      <button
                        type="button"
                        className="icon-button mini"
                        onClick={() => onSaveToLibrary(asset.path)}
                        title="Guardar copia en la biblioteca permanente"
                        aria-label={`Guardar ${asset.name} en la biblioteca permanente`}
                      >
                        <IconUpload size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button mini"
                      onClick={() => requestRemove(asset)}
                      title="Quitar de la biblioteca"
                      aria-label="Quitar de la biblioteca"
                    >
                      <IconTrash size={13} />
                    </button>
                  </div>
                </div>
                {uses > 0 && (
                  <div className="studio-asset-usage">
                    {uses} {uses === 1 ? "clip en pista" : "clips en pista"}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      <div className="studio-library-foot">
        {source === "permanent"
          ? "Recursos permanentes de VC. Pulsa + para añadirlos al proyecto y a la pista activa. De los videos solo se usa su audio."
          : "Arrastra audios o videos a la ventana para importarlos y añadirlos a la pista activa. Usa las tijeras para recortar y elegir pista. De los videos solo se usa su audio."}
      </div>

      {confirmAsset &&
        createPortal(
          <div
            className="modal-backdrop"
            role="presentation"
            onClick={() => setConfirmAsset(null)}
          >
            <div
              className="modal studio-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="studio-remove-asset-title"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="modal-head">
                <div className="modal-title-row">
                  <div className="modal-icon">
                    <IconTrash size={16} />
                  </div>
                  <div
                    className="modal-title"
                    id="studio-remove-asset-title"
                  >
                    Quitar audio
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-button mini"
                  onClick={() => setConfirmAsset(null)}
                  aria-label="Cerrar"
                >
                  <IconX size={14} />
                </button>
              </div>
              <p className="studio-modal-text">
                <strong>{confirmAsset.name}</strong> se usa en{" "}
                {usageCounts[confirmAsset.id] ?? 0}{" "}
                {(usageCounts[confirmAsset.id] ?? 0) === 1
                  ? "clip"
                  : "clips"}
                . Se quitará de la biblioteca y de la pista. Esta acción se
                puede deshacer con Ctrl+Z.
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={() => setConfirmAsset(null)}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  className="primary-button small studio-danger-button"
                  onClick={() => {
                    onRemoveAsset(confirmAsset.id);
                    setConfirmAsset(null);
                  }}
                >
                  Quitar audio
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}

function sparkPath(waveform: WaveformData): string {
  const peaks = waveform.peaksLeft.length
    ? waveform.peaksLeft
    : waveform.peaksRight;
  const count = Math.min(80, peaks.length);
  if (count === 0) {
    return "";
  }
  const top: string[] = [];
  const bottom: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const sourceIndex = Math.floor((index / count) * peaks.length);
    const peak = Math.max(
      peaks[sourceIndex] ?? 0,
      waveform.peaksRight[sourceIndex] ?? 0,
    );
    const height = Math.min(1, Math.pow(Math.max(0, peak), 0.7)) * 9;
    const x = (index / (count - 1 || 1)) * 100;
    top.push(`${x.toFixed(1)},${(10 - height).toFixed(1)}`);
    bottom.push(`${x.toFixed(1)},${(10 + height).toFixed(1)}`);
  }
  bottom.reverse();
  return `M ${top.join(" L ")} L ${bottom.join(" L ")} Z`;
}

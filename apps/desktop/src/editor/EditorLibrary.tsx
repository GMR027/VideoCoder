import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  BuiltinSticker,
  EditorAsset,
  EditorAssetKind,
  EditorGraphicKind,
  EditorProject,
} from "./types";
import {
  IconFilm,
  IconFolder,
  IconImage,
  IconLoader,
  IconMusic,
  IconPlus,
  IconScissors,
  IconTrash,
  IconVideo,
  IconSpark,
  IconWarning,
} from "../components/Icons";
import { formatTimecode } from "../lib/format";
import { MIN_CLIP_SEC } from "./project";
import { EditorLayers } from "./EditorLayers";

type Props = {
  project: EditorProject;
  assets: EditorAsset[];
  thumbnails: Record<string, string>;
  missing: Set<string>;
  usageCounts: Record<string, number>;
  importing: boolean;
  activeTrackId: string;
  onPickFiles: (kind: EditorAssetKind) => void;
  onPickFolder: (kind: EditorAssetKind) => void;
  onAddAsset: (assetId: string) => void;
  onTrimAsset: (assetId: string) => void;
  onRemoveAsset: (assetId: string) => void;
  onSelectTrack: (trackId: string) => void;
  onAddTrack: () => void;
  onRemoveTrack: (trackId: string) => void;
  onRenameTrack: (trackId: string, name: string) => void;
  onToggleTrackHidden: (trackId: string) => void;
  onToggleTrackLocked: (trackId: string) => void;
  onSetTrackOpacity: (trackId: string, opacity: number) => void;
  onOpacityStart: () => void;
  onMoveTrack: (trackId: string, direction: "up" | "down") => void;
  stickers: BuiltinSticker[];
  onAddGraphic: (
    kind: EditorGraphicKind,
    extras?: Record<string, unknown>,
  ) => void;
  advanced: boolean;
};

type PanelMode = "library" | "layers";

export function EditorLibrary({
  project,
  assets,
  thumbnails,
  missing,
  usageCounts,
  importing,
  activeTrackId,
  onPickFiles,
  onPickFolder,
  onAddAsset,
  onTrimAsset,
  onRemoveAsset,
  onSelectTrack,
  onAddTrack,
  onRemoveTrack,
  onRenameTrack,
  onToggleTrackHidden,
  onToggleTrackLocked,
  onSetTrackOpacity,
  onOpacityStart,
  onMoveTrack,
  stickers,
  onAddGraphic,
  advanced,
}: Props) {
  const [mode, setMode] = useState<PanelMode>("library");
  const [kind, setKind] = useState<EditorAssetKind | "graphics">("video");
  useEffect(() => {
    if (!advanced && kind === "graphics") {
      setKind("video");
    }
  }, [advanced, kind]);
  const visibleAssets =
    kind === "graphics" ? [] : assets.filter((asset) => asset.kind === kind);
  const isAudio = kind === "audio";
  const isImage = kind === "image";
  const isGraphics = kind === "graphics";
  const kindLabel = isAudio ? "audio" : isImage ? "imagen" : "video";
  const libraryCount = isGraphics
    ? `${(project.graphics ?? []).length} ${
        (project.graphics ?? []).length === 1 ? "gráfico" : "gráficos"
      }`
    : `${visibleAssets.length} ${
        visibleAssets.length === 1
          ? kindLabel
          : isAudio
            ? "audios"
            : isImage
              ? "imágenes"
              : "videos"
      }`;

  const pickCustomSticker = async () => {
    const selected = await open({
      multiple: false,
      title: "Elegir sticker o imagen con transparencia",
      filters: [
        { name: "Sticker", extensions: ["png", "webp", "svg", "gif", "apng", "jpg", "jpeg"] },
      ],
    });
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (typeof path === "string" && path) {
      onAddGraphic("sticker", { assetPath: path });
    }
  };

  return (
    <section className="editor-panel editor-library">
      <div className="editor-panel-head">
        <div className="editor-side-tabs">
          <button
            type="button"
            className={mode === "library" ? "is-active" : ""}
            onClick={() => setMode("library")}
          >
            Biblioteca
          </button>
          <button
            type="button"
            className={mode === "layers" ? "is-active" : ""}
            onClick={() => setMode("layers")}
          >
            Capas
          </button>
        </div>
        <span className="editor-head-hint">
          {mode === "library"
            ? libraryCount
            : `${project.videoTracks.length} capas`}
        </span>
      </div>

      {mode === "layers" ? (
        <EditorLayers
          project={project}
          activeTrackId={activeTrackId}
          thumbnails={thumbnails}
          onSelectTrack={onSelectTrack}
          onAddTrack={onAddTrack}
          onRemoveTrack={onRemoveTrack}
          onRenameTrack={onRenameTrack}
          onToggleTrackHidden={onToggleTrackHidden}
          onToggleTrackLocked={onToggleTrackLocked}
          onSetTrackOpacity={onSetTrackOpacity}
          onOpacityStart={onOpacityStart}
          onMoveTrack={onMoveTrack}
        />
      ) : (
        <>
          <div className="editor-library-tabs">
            <button
              type="button"
              className={kind === "video" ? "is-active" : ""}
              onClick={() => setKind("video")}
            >
              Videos
            </button>
            <button
              type="button"
              className={kind === "image" ? "is-active" : ""}
              onClick={() => setKind("image")}
            >
              Imágenes
            </button>
            <button
              type="button"
              className={kind === "audio" ? "is-active" : ""}
              onClick={() => setKind("audio")}
            >
              Audio
            </button>
            {advanced && (
              <button
                type="button"
                className={kind === "graphics" ? "is-active" : ""}
                onClick={() => setKind("graphics")}
              >
                Gráficos
              </button>
            )}
          </div>

          {isGraphics ? (
            <div className="editor-graphics-library">
              <div className="editor-library-actions">
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={() => void pickCustomSticker()}
                >
                  <IconImage size={14} /> Sticker propio…
                </button>
              </div>

              <div className="graphics-library-section">
                <span className="graphics-library-title">Stickers</span>
                <div className="sticker-grid">
                  {stickers.map((sticker) => (
                    <button
                      key={sticker.id}
                      type="button"
                      className="sticker-tile"
                      title={sticker.name}
                      onClick={() =>
                        onAddGraphic("sticker", { assetPath: sticker.path })
                      }
                    >
                      <img
                        src={convertFileSrc(sticker.path)}
                        alt={sticker.name}
                        draggable={false}
                      />
                      <span>{sticker.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="graphics-library-section">
                <span className="graphics-library-title">Formas</span>
                <div className="graphics-template-list">
                  <button
                    type="button"
                    className="graphics-template-button"
                    onClick={() => onAddGraphic("shape", { shape: "rect" })}
                  >
                    <span className="graphic-template-icon is-rect" />
                    Rectángulo
                  </button>
                  <button
                    type="button"
                    className="graphics-template-button"
                    onClick={() => onAddGraphic("shape", { shape: "circle" })}
                  >
                    <span className="graphic-template-icon is-circle" />
                    Círculo
                  </button>
                  <button
                    type="button"
                    className="graphics-template-button"
                    onClick={() =>
                      onAddGraphic("shape", {
                        shape: "line",
                        width: 0.32,
                        height: 0.02,
                      })
                    }
                  >
                    <span className="graphic-template-icon is-line" />
                    Línea
                  </button>
                  <button
                    type="button"
                    className="graphics-template-button"
                    onClick={() => onAddGraphic("progress")}
                  >
                    <span className="graphic-template-icon is-progress" />
                    Barra de progreso
                  </button>
                </div>
              </div>

              <div className="graphics-library-section">
                <span className="graphics-library-title">Plantillas</span>
                <div className="graphics-template-list">
                  <button
                    type="button"
                    className="graphics-template-button is-wide"
                    onClick={() => onAddGraphic("lowerThird")}
                  >
                    <IconSpark size={13} />
                    Título inferior (lower third)
                  </button>
                </div>
                <div className="field-note">
                  Los gráficos se añaden en el cursor y se pueden mover,
                  redimensionar y animar en el Inspector.
                </div>
              </div>
            </div>
          ) : (
          <>
          <div className="editor-library-actions">
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => onPickFiles(kind)}
              disabled={importing}
            >
              {importing ? (
                <IconLoader size={14} className="spin" />
              ) : isAudio ? (
                <IconMusic size={14} />
              ) : isImage ? (
                <IconImage size={14} />
              ) : (
                <IconVideo size={14} />
              )}
              Añadir {kindLabel}
            </button>
            <button
              type="button"
              className="icon-button mini"
              onClick={() => onPickFolder(kind)}
              disabled={importing}
              title={`Añadir ${
                isAudio ? "todos los audios" : isImage ? "todas las imágenes" : "todos los videos"
              } de una carpeta`}
            >
              <IconFolder size={15} />
            </button>
          </div>

          <div className="editor-library-list">
            {visibleAssets.length === 0 ? (
              <div className="editor-library-empty">
                {isAudio ? (
                  <IconMusic size={26} />
                ) : isImage ? (
                  <IconImage size={26} />
                ) : (
                  <IconFilm size={26} />
                )}
                <strong>
                  {isAudio
                    ? "Sin audio todavía"
                    : isImage
                      ? "Sin imágenes todavía"
                      : "Sin videos todavía"}
                </strong>
                <span>
                  {isAudio
                    ? "Añade música, voz o efectos en MP3, WAV, M4A, OGG, OPUS o FLAC."
                    : isImage
                      ? "Añade logotipos o fotos en JPG, PNG o WebP. Se colocan en la capa activa."
                      : "Añade un máster recién preparado o cualquier video de tu equipo."}
                </span>
              </div>
            ) : (
              visibleAssets.map((asset) => {
                const thumb = thumbnails[asset.id];
                const isMissing = missing.has(asset.id);
                const used = usageCounts[asset.id] ?? 0;
                return (
                  <article
                    className={`asset-card ${isMissing ? "is-missing" : ""} ${
                      isAudio ? "is-audio" : ""
                    } ${isImage ? "is-image" : ""}`}
                    key={asset.id}
                    onDoubleClick={() => onAddAsset(asset.id)}
                    title={asset.path}
                  >
                    <div className="asset-thumb">
                      {isAudio ? (
                        <IconMusic size={18} />
                      ) : thumb ? (
                        <img src={thumb} alt="" />
                      ) : isImage ? (
                        <IconImage size={18} />
                      ) : (
                        <IconVideo size={18} />
                      )}
                    </div>
                    <div className="asset-main">
                      <div className="asset-name">{asset.name}</div>
                      <div className="asset-meta">
                        {isImage
                          ? `${asset.width}×${asset.height}${
                              asset.hasAlpha ? " · transparencia" : ""
                            }`
                          : `${formatTimecode(asset.durationSec, 0)}${
                              isAudio
                                ? asset.audioCodec
                                  ? ` · ${asset.audioCodec}`
                                  : ""
                                : ` · ${asset.width}×${asset.height}`
                            }`}
                        {used > 0 ? ` · ${used} en timeline` : ""}
                      </div>
                      {isMissing && (
                        <div className="asset-warning">
                          <IconWarning size={11} /> Archivo no encontrado
                        </div>
                      )}
                    </div>
                    {!isImage && (
                      <button
                        type="button"
                        className="icon-button mini asset-trim"
                        onClick={(event) => {
                          event.stopPropagation();
                          onTrimAsset(asset.id);
                        }}
                        disabled={isMissing || asset.durationSec < MIN_CLIP_SEC}
                        title="Recortar y añadir a una pista"
                        aria-label={`Recortar ${asset.name} y añadir a una pista`}
                      >
                        <IconScissors size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button mini asset-add"
                      onClick={(event) => {
                        event.stopPropagation();
                        onAddAsset(asset.id);
                      }}
                      disabled={isMissing}
                      title="Añadir al timeline"
                    >
                      <IconPlus size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-button mini asset-remove"
                      onClick={(event) => {
                        event.stopPropagation();
                        onRemoveAsset(asset.id);
                      }}
                      title="Quitar de la biblioteca"
                      aria-label={`Quitar ${asset.name} de la biblioteca`}
                    >
                      <IconTrash size={13} />
                    </button>
                  </article>
                );
              })
            )}
          </div>

          <div className="editor-library-foot">
            {isAudio
              ? "Se coloca en la pista de audio activa, al final. Usa las tijeras para recortar y elegir pista."
              : isImage
                ? "Se coloca en la capa activa, en el cursor, con 5 s."
                : "Doble clic para añadir · + al final · tijeras para recortar y elegir pista"}
          </div>
          </>
          )}
        </>
      )}
    </section>
  );
}

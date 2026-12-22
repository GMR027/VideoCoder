import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  BuiltinSticker,
  EditorAsset,
  EditorAssetKind,
  EditorGraphicKind,
  EditorProject,
} from "./types";
import {
  IconCheck,
  IconChevronDown,
  IconEdit,
  IconFilm,
  IconFolder,
  IconImage,
  IconLoader,
  IconMusic,
  IconPlus,
  IconScissors,
  IconTrash,
  IconUpload,
  IconVideo,
  IconSpark,
  IconWarning,
  IconX,
} from "../components/Icons";
import { formatBytes, formatTimecode } from "../lib/format";
import { MIN_CLIP_SEC } from "./project";
import { EditorLayers } from "./EditorLayers";
import { TelegramStickerDialog } from "./TelegramStickerDialog";
import {
  StickerGroupDialog,
  type StickerGroupInfo,
} from "./StickerGroupDialog";
import {
  LIBRARY_DEFAULT_FOLDER,
  isInsideLibrary,
  isSvgLibraryItem,
  libraryFolderLabel,
  libraryKindLabel,
  type LibraryItem,
} from "../library/library";
import { useLibrary } from "../library/useLibrary";

type StickerGroup = {
  folder: string;
  name: string;
  title: string;
  coverPath: string | null;
  kind: "telegram" | "custom";
  items: LibraryItem[];
};

function stickerGroupFolder(item: LibraryItem): string | null {
  const parts = item.folder.split("/");
  if (
    parts[0] !== "imagenes" ||
    (parts[1] !== "Telegram" && parts[1] !== "Stickers")
  ) {
    return null;
  }
  return parts.length >= 3 ? parts.slice(0, 3).join("/") : `imagenes/${parts[1]}`;
}

function stickerGroupKind(folder: string): "telegram" | "custom" {
  return folder.startsWith("imagenes/Telegram/") ? "telegram" : "custom";
}

function stickerGroupFallbackName(folder: string): string {
  return folder.split("/").pop() || "Grupo";
}

function StickerTile({
  path,
  name,
  onAdd,
}: {
  path: string;
  name: string;
  onAdd: (path: string) => void;
}) {
  return (
    <button
      type="button"
      className="sticker-tile"
      title={name}
      onClick={() => onAdd(path)}
    >
      <img src={convertFileSrc(path)} alt={name} draggable={false} />
      <span>{name}</span>
    </button>
  );
}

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
  libraryRoot: string | null;
  onAddLibraryPath: (path: string) => void;
  onSaveToLibrary: (path: string) => void;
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
  libraryRoot,
  onAddLibraryPath,
  onSaveToLibrary,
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
  const [source, setSource] = useState<"project" | "permanent">("project");
  const [libraryThumbs, setLibraryThumbs] = useState<Record<string, string>>(
    {},
  );
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [convertingSticker, setConvertingSticker] = useState(false);
  const [stickerError, setStickerError] = useState<string | null>(null);
  const [stickerQuery, setStickerQuery] = useState("");
  const [expandedTelegramGroups, setExpandedTelegramGroups] = useState<
    Set<string>
  >(new Set());
  const [groupMeta, setGroupMeta] = useState<Record<string, StickerGroupInfo>>(
    {},
  );
  const [groupDialog, setGroupDialog] = useState<
    { mode: "create" } | { mode: "edit"; group: StickerGroup } | null
  >(null);
  const libraryThumbAttemptedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!advanced && kind === "graphics") {
      setKind("video");
    }
  }, [advanced, kind]);
  const isGraphics = kind === "graphics";
  const libraryActive = source === "permanent" || isGraphics;
  const { items: libraryItems } = useLibrary(libraryActive);
  const kindForLibrary = isGraphics ? null : kind;
  const permanentAssets = kindForLibrary
    ? libraryItems.filter(
        (item) =>
          item.kind === kindForLibrary &&
          !(kindForLibrary === "image" && isSvgLibraryItem(item)),
      )
    : [];
  const permanentImages = libraryItems.filter(
    (item) => item.kind === "image",
  );
  const refreshGroups = async () => {
    try {
      const list = await invoke<StickerGroupInfo[]>("sticker_groups_list");
      setGroupMeta(
        Object.fromEntries(list.map((group) => [group.folder, group])),
      );
    } catch {
      // Si falla la lectura de metadatos se usan los nombres de carpeta.
    }
  };
  useEffect(() => {
    if (!isGraphics) {
      return;
    }
    void refreshGroups();
    // Se actualiza cuando la biblioteca cambia (importar, renombrar, añadir…).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGraphics, libraryItems]);
  const stickerGroups = (() => {
    const groups = new Map<string, StickerGroup>();
    for (const meta of Object.values(groupMeta)) {
      groups.set(meta.folder, {
        folder: meta.folder,
        name: meta.name,
        title: meta.title || meta.name,
        coverPath: meta.coverPath,
        kind: meta.kind,
        items: [],
      });
    }
    for (const item of permanentImages) {
      const folder = stickerGroupFolder(item);
      if (!folder) {
        continue;
      }
      const meta = groupMeta[folder];
      const fallbackName = stickerGroupFallbackName(folder);
      const group = groups.get(folder) ?? {
        folder,
        name: meta?.name ?? fallbackName,
        title: meta?.title || fallbackName,
        coverPath: meta?.coverPath ?? null,
        kind: meta?.kind ?? stickerGroupKind(folder),
        items: [],
      };
      group.items.push(item);
      groups.set(folder, group);
    }
    return Array.from(groups.values()).sort((left, right) =>
      left.title.localeCompare(right.title, "es", { sensitivity: "base" }),
    );
  })();
  const otherPermanentImages = permanentImages.filter(
    (item) => !stickerGroupFolder(item),
  );
  const normalizedStickerQuery = stickerQuery.trim().toLowerCase();
  const stickerMatches = (text: string) =>
    text.toLowerCase().includes(normalizedStickerQuery);
  const visibleBuiltinStickers = normalizedStickerQuery
    ? stickers.filter((sticker) => stickerMatches(sticker.name))
    : stickers;
  const visibleTelegramGroups = stickerGroups
    .map((group) => {
      if (
        !normalizedStickerQuery ||
        stickerMatches(group.title) ||
        stickerMatches(group.name)
      ) {
        return group;
      }
      const matchingItems = group.items.filter(
        (item) =>
          stickerMatches(item.name) ||
          stickerMatches(libraryFolderLabel(item.folder)),
      );
      return matchingItems.length > 0 ? { ...group, items: matchingItems } : null;
    })
    .filter((group): group is StickerGroup => group !== null);
  const visiblePermanentImages = normalizedStickerQuery
    ? otherPermanentImages.filter((item) => stickerMatches(item.name))
    : otherPermanentImages;
  const noStickerResults =
    Boolean(normalizedStickerQuery) &&
    visibleBuiltinStickers.length === 0 &&
    visibleTelegramGroups.length === 0 &&
    visiblePermanentImages.length === 0;
  const toggleTelegramGroup = (folder: string) => {
    setExpandedTelegramGroups((current) => {
      const next = new Set(current);
      if (next.has(folder)) {
        next.delete(folder);
      } else {
        next.add(folder);
      }
      return next;
    });
  };
  const expandAllTelegramGroups = () => {
    setExpandedTelegramGroups(
      new Set(stickerGroups.map((group) => group.folder)),
    );
  };
  const collapseAllTelegramGroups = () => {
    setExpandedTelegramGroups(new Set());
  };
  useEffect(() => {
    if (!libraryActive) {
      return;
    }
    const pending = libraryItems.filter(
      (item) =>
        item.kind === "video" &&
        !libraryThumbs[item.path] &&
        !libraryThumbAttemptedRef.current.has(item.path),
    );
    if (pending.length === 0) {
      return;
    }
    let cancelled = false;
    void (async () => {
      for (const item of pending) {
        if (cancelled) {
          return;
        }
        try {
          const thumb = await invoke<string>("generate_thumbnail", {
            path: item.path,
          });
          if (cancelled) {
            return;
          }
          setLibraryThumbs((current) => ({
            ...current,
            [item.path]: thumb,
          }));
        } catch {
          // Sin miniatura: se muestra el icono de video.
        }
        if (cancelled) {
          return;
        }
        libraryThumbAttemptedRef.current.add(item.path);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Solo depende de la lista para no cancelar el worker al recibir una miniatura.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryActive, libraryItems]);
  const visibleAssets =
    kind === "graphics" ? [] : assets.filter((asset) => asset.kind === kind);
  const isAudio = kind === "audio";
  const isImage = kind === "image";
  const kindLabel = isAudio ? "audio" : isImage ? "imagen" : "video";
  const libraryCount =
    !isGraphics && source === "permanent"
      ? `${permanentAssets.length} ${
          permanentAssets.length === 1 ? "recurso" : "recursos"
        }`
      : isGraphics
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
    if (convertingSticker) {
      return;
    }
    const selected = await open({
      multiple: false,
      title: "Elegir sticker o imagen con transparencia",
      filters: [
        {
          name: "Sticker (imagen, TGS, WebM)",
          extensions: [
            "png",
            "webp",
            "svg",
            "gif",
            "apng",
            "jpg",
            "jpeg",
            "tgs",
            "webm",
          ],
        },
      ],
    });
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (typeof path === "string" && path) {
      setStickerError(null);
      if (/\.(tgs|webm)$/i.test(path)) {
        setConvertingSticker(true);
        try {
          const converted = await invoke<string>("sticker_convert_file", {
            path,
          });
          onAddGraphic("sticker", { assetPath: converted });
        } catch (reason) {
          setStickerError(String(reason));
        } finally {
          setConvertingSticker(false);
        }
      } else {
        onAddGraphic("sticker", { assetPath: path });
      }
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

          {!isGraphics && (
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
          )}

          {isGraphics ? (
            <div className="editor-graphics-library">
              <div className="editor-library-actions">
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={() => void pickCustomSticker()}
                  disabled={convertingSticker}
                >
                  {convertingSticker ? (
                    <IconLoader size={14} className="spin" />
                  ) : (
                    <IconImage size={14} />
                  )}{" "}
                  {convertingSticker ? "Convirtiendo…" : "Sticker propio…"}
                </button>
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={() => setTelegramOpen(true)}
                  title="Importar stickers y emojis personalizados de Telegram"
                >
                  <IconSpark size={14} /> Telegram…
                </button>
              </div>
              {stickerError && (
                <div className="telegram-error">
                  <IconWarning size={13} />
                  <span>{stickerError}</span>
                </div>
              )}

              <div className="graphics-search">
                <input
                  className="text-input"
                  type="search"
                  placeholder="Buscar stickers o packs…"
                  value={stickerQuery}
                  onChange={(event) => setStickerQuery(event.target.value)}
                  aria-label="Buscar stickers o grupos"
                />
                {stickerQuery && (
                  <button
                    type="button"
                    className="icon-button mini"
                    onClick={() => setStickerQuery("")}
                    aria-label="Limpiar búsqueda de stickers"
                    title="Limpiar búsqueda"
                  >
                    <IconX size={13} />
                  </button>
                )}
              </div>

              {visibleBuiltinStickers.length > 0 && (
                <div className="graphics-library-section">
                  <span className="graphics-library-title">Stickers</span>
                  <div className="sticker-grid">
                    {visibleBuiltinStickers.map((sticker) => (
                      <StickerTile
                        key={sticker.id}
                        path={sticker.path}
                        name={sticker.name}
                        onAdd={(path) =>
                          onAddGraphic("sticker", { assetPath: path })
                        }
                      />
                    ))}
                  </div>
                </div>
              )}

              {(!normalizedStickerQuery || visibleTelegramGroups.length > 0) && (
                <div className="graphics-library-section">
                  <div className="graphics-library-title-row">
                    <span className="graphics-library-title">
                      Grupos de stickers
                    </span>
                    <button
                      type="button"
                      className="telegram-link-button graphics-new-group"
                      onClick={() => setGroupDialog({ mode: "create" })}
                    >
                      + Nuevo grupo
                    </button>
                  </div>
                  {!normalizedStickerQuery &&
                    visibleTelegramGroups.length > 0 && (
                      <div className="graphics-group-toolbar">
                        <button
                          type="button"
                          className="telegram-link-button"
                          onClick={expandAllTelegramGroups}
                        >
                          Expandir todo
                        </button>
                        <button
                          type="button"
                          className="telegram-link-button"
                          onClick={collapseAllTelegramGroups}
                        >
                          Ocultar todo
                        </button>
                      </div>
                    )}
                  {visibleTelegramGroups.length === 0 ? (
                    <div className="graphics-empty-search">
                      Aún no hay grupos. Importa stickers de Telegram o crea uno
                      nuevo con nombre, imagen y contenido.
                    </div>
                  ) : (
                    <div className="telegram-groups">
                      {visibleTelegramGroups.map((group) => {
                        const expanded =
                          Boolean(normalizedStickerQuery) ||
                          expandedTelegramGroups.has(group.folder);
                        const previewPath =
                          group.coverPath ?? group.items[0]?.path ?? null;
                        return (
                          <div
                            className={`telegram-group ${
                              expanded ? "is-open" : ""
                            }`}
                            key={group.folder}
                          >
                            <div className="telegram-group-head-row">
                              <button
                                type="button"
                                className="telegram-group-head"
                                onClick={() =>
                                  toggleTelegramGroup(group.folder)
                                }
                                disabled={Boolean(normalizedStickerQuery)}
                                aria-expanded={expanded}
                                title={group.folder}
                              >
                                <span className="telegram-group-chevron">
                                  <IconChevronDown size={14} />
                                </span>
                                <span
                                  className={`telegram-group-icon ${
                                    previewPath ? "has-cover" : ""
                                  }`}
                                >
                                  {previewPath ? (
                                    <img
                                      src={convertFileSrc(previewPath)}
                                      alt=""
                                      draggable={false}
                                    />
                                  ) : (
                                    <IconSpark size={13} />
                                  )}
                                </span>
                                <span className="telegram-group-text">
                                  <span className="telegram-group-name">
                                    {group.title}
                                  </span>
                                  <span className="telegram-group-meta">
                                    {group.items.length}{" "}
                                    {group.items.length === 1
                                      ? "sticker"
                                      : "stickers"}
                                    {group.kind === "telegram"
                                      ? " · Telegram"
                                      : ""}
                                  </span>
                                </span>
                              </button>
                              <button
                                type="button"
                                className="icon-button mini telegram-group-edit"
                                onClick={() =>
                                  setGroupDialog({ mode: "edit", group })
                                }
                                title="Editar nombre, imagen y contenido del grupo"
                                aria-label={`Editar grupo ${group.title}`}
                              >
                                <IconEdit size={13} />
                              </button>
                            </div>
                            {expanded && (
                              <>
                                {group.items.length > 0 ? (
                                  <div className="sticker-grid telegram-group-grid">
                                    {group.items.map((item) => (
                                      <StickerTile
                                        key={item.path}
                                        path={item.path}
                                        name={item.name}
                                        onAdd={(path) =>
                                          onAddGraphic("sticker", {
                                            assetPath: path,
                                          })
                                        }
                                      />
                                    ))}
                                  </div>
                                ) : (
                                  <div className="telegram-group-empty">
                                    Sin contenido todavía.
                                  </div>
                                )}
                                <button
                                  type="button"
                                  className="telegram-group-add"
                                  onClick={() =>
                                    setGroupDialog({ mode: "edit", group })
                                  }
                                >
                                  <IconPlus size={11} /> Añadir stickers
                                </button>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {visiblePermanentImages.length > 0 && (
                <div className="graphics-library-section">
                  <span className="graphics-library-title">
                    Biblioteca permanente
                  </span>
                  <div className="sticker-grid">
                    {visiblePermanentImages.map((item) => (
                      <StickerTile
                        key={item.path}
                        path={item.path}
                        name={item.name}
                        onAdd={(path) =>
                          onAddGraphic("sticker", { assetPath: path })
                        }
                      />
                    ))}
                  </div>
                </div>
              )}

              {noStickerResults && (
                <div className="graphics-empty-search">
                  No hay stickers que coincidan con “{stickerQuery.trim()}”.
                </div>
              )}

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
          {source === "project" ? (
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
          ) : (
            <div className="editor-library-permanent-hint">
              Recursos guardados en la carpeta Biblioteca de VC. Doble clic o +
              para añadirlos al proyecto y a la timeline.
            </div>
          )}

          <div className="editor-library-list">
            {source === "permanent" ? (
              permanentAssets.length === 0 ? (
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
                      ? "Sin audio permanente"
                      : isImage
                        ? "Sin imágenes permanentes"
                        : "Sin videos permanentes"}
                  </strong>
                  <span>
                    Añade recursos desde la pestaña Biblioteca de la app o
                    guarda aquí un recurso del proyecto con el botón de guardar.
                  </span>
                </div>
              ) : (
                permanentAssets.map((item) => {
                  const thumb =
                    item.kind === "image"
                      ? convertFileSrc(item.path)
                      : libraryThumbs[item.path];
                  return (
                    <article
                      className={`asset-card library-permanent-card ${
                        item.kind === "audio" ? "is-audio" : ""
                      } ${item.kind === "image" ? "is-image" : ""}`}
                      key={item.path}
                      onDoubleClick={() => onAddLibraryPath(item.path)}
                      title={item.path}
                    >
                      <div className="asset-thumb">
                        {item.kind === "audio" ? (
                          <IconMusic size={18} />
                        ) : thumb ? (
                          <img src={thumb} alt="" />
                        ) : item.kind === "image" ? (
                          <IconImage size={18} />
                        ) : (
                          <IconVideo size={18} />
                        )}
                      </div>
                      <div className="asset-main">
                        <div className="asset-name">{item.name}</div>
                        <div className="asset-meta">
                          {libraryKindLabel(item.kind)} ·{" "}
                          {formatBytes(item.sizeBytes)}
                          {item.folder !== LIBRARY_DEFAULT_FOLDER[item.kind]
                            ? ` · ${libraryFolderLabel(item.folder)}`
                            : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="icon-button mini asset-add"
                        onClick={(event) => {
                          event.stopPropagation();
                          onAddLibraryPath(item.path);
                        }}
                        title="Añadir al timeline"
                        aria-label={`Añadir ${item.name} al timeline`}
                      >
                        <IconPlus size={14} />
                      </button>
                    </article>
                  );
                })
              )
            ) : visibleAssets.length === 0 ? (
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
                      ? "Añade logotipos o fotos en JPG, PNG o WebP. Luego insértalas en la capa activa con + o doble clic."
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
                    } ${isImage ? "is-image" : ""} ${
                      used > 0 ? "is-used" : ""
                    }`}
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
                      {used > 0 && (
                        <span
                          className="asset-used-badge"
                          title={`En pista: ${used} ${
                            used === 1 ? "clip" : "clips"
                          }`}
                          aria-label={`En pista: ${used} ${
                            used === 1 ? "clip" : "clips"
                          }`}
                        >
                          <IconCheck size={9} strokeWidth={3} />
                        </span>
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
                    {!isInsideLibrary(asset.path, libraryRoot) && (
                      <button
                        type="button"
                        className="icon-button mini asset-save"
                        onClick={(event) => {
                          event.stopPropagation();
                          onSaveToLibrary(asset.path);
                        }}
                        title="Guardar copia en la biblioteca permanente"
                        aria-label={`Guardar ${asset.name} en la biblioteca permanente`}
                      >
                        <IconUpload size={13} />
                      </button>
                    )}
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
            {source === "permanent"
              ? "Doble clic o + para añadir al proyecto y a la timeline. Se usa el archivo guardado en la biblioteca permanente."
              : isAudio
                ? "Doble clic o + para añadir al final de la pista de audio activa. Usa las tijeras para recortar y elegir pista."
                : isImage
                  ? "Se coloca en la capa activa, en el cursor, con 5 s."
                  : "Doble clic para añadir · + al final · tijeras para recortar y elegir pista"}
          </div>
          </>
          )}
        </>
      )}
      {telegramOpen && (
        <TelegramStickerDialog onClose={() => setTelegramOpen(false)} />
      )}
      {groupDialog && (
        <StickerGroupDialog
          mode={groupDialog.mode}
          group={groupDialog.mode === "edit" ? groupDialog.group : null}
          onClose={() => setGroupDialog(null)}
          onSaved={(folder) => {
            setExpandedTelegramGroups((current) => {
              const next = new Set(current);
              next.add(folder);
              return next;
            });
            void refreshGroups();
          }}
        />
      )}
    </section>
  );
}

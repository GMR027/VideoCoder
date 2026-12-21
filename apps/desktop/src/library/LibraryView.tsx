import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createPortal } from "react-dom";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { MediaInfo } from "../types";
import type { AudioFileInfo } from "../editor/types";
import { formatBytes, formatTimecode } from "../lib/format";
import {
  IconArrowRight,
  IconEdit,
  IconFolder,
  IconImage,
  IconLoader,
  IconMusic,
  IconRefresh,
  IconSpark,
  IconTrash,
  IconUpload,
  IconVideo,
  IconX,
  IconWarning,
} from "../components/Icons";
import {
  LIBRARY_FILTERS,
  isReservedLibraryFolder,
  isSvgLibraryItem,
  libraryCreateFolder,
  libraryDelete,
  libraryDeleteFolder,
  libraryDir,
  libraryFolderLabel,
  libraryFolderName,
  libraryImport,
  libraryKindLabel,
  libraryMoveItem,
  libraryParentFolder,
  libraryRenameFolder,
  notifyLibraryChanged,
  type LibraryItem,
  type LibraryKind,
} from "./library";
import { useLibrary } from "./useLibrary";
import { fetchCustomFont, registerCustomFont } from "../lib/customFonts";
import "./library.css";

export interface LibraryViewHandle {
  importPaths: (paths: string[]) => void;
}

type Props = {
  active: boolean;
  dragging: boolean;
  onToast: (message: string) => void;
  onAddToEditor: (path: string) => void;
  onAddToStudio: (path: string) => void;
};

type LibraryFilter = LibraryKind | "all";

type FolderDialog =
  | { mode: "create"; parent: string }
  | { mode: "rename"; path: string };

/** Nombre propio por archivo: dos grosores comparten familia. */
const libraryFontFace = (path: string) =>
  `vc-library-${path.replace(/["\\]/g, "_")}`;

type LibraryMeta = {
  durationSec?: number;
  width?: number;
  height?: number;
  codec?: string;
  sampleRate?: number;
  family?: string;
  fontError?: boolean;
};

const FILTERS: Array<{ id: LibraryFilter; label: string }> = [
  { id: "all", label: "Todos" },
  { id: "video", label: "Videos" },
  { id: "image", label: "Imágenes" },
  { id: "audio", label: "Audio" },
  { id: "lut", label: "LUTs" },
  { id: "font", label: "Fuentes" },
];

const BASE_FOLDER_ORDER = ["videos", "imagenes", "audio", "luts", "fuentes"];

function sortFolders(paths: string[]): string[] {
  return [...paths].sort((left, right) => {
    const leftParts = left.split("/");
    const rightParts = right.split("/");
    const length = Math.min(leftParts.length, rightParts.length);
    for (let index = 0; index < length; index += 1) {
      if (leftParts[index] === rightParts[index]) {
        continue;
      }
      if (index === 0) {
        const leftBase = BASE_FOLDER_ORDER.indexOf(leftParts[0]);
        const rightBase = BASE_FOLDER_ORDER.indexOf(rightParts[0]);
        if (leftBase !== -1 || rightBase !== -1) {
          if (leftBase === -1) {
            return 1;
          }
          if (rightBase === -1) {
            return -1;
          }
          return leftBase - rightBase;
        }
      }
      return leftParts[index].localeCompare(rightParts[index], "es", {
        sensitivity: "base",
      });
    }
    return leftParts.length - rightParts.length;
  });
}

export const LibraryView = forwardRef<LibraryViewHandle, Props>(
  function LibraryView(
    { active, dragging, onToast, onAddToEditor, onAddToStudio },
    ref,
  ) {
    const { items, folders, loading, error, reload } = useLibrary(active);
    const [root, setRoot] = useState<string | null>(null);
    const [filter, setFilter] = useState<LibraryFilter>("all");
    const [query, setQuery] = useState("");
    const [currentFolder, setCurrentFolder] = useState("");
    const [importing, setImporting] = useState(false);
    const importingRef = useRef(false);
    const [thumbs, setThumbs] = useState<Record<string, string>>({});
    const [meta, setMeta] = useState<Record<string, LibraryMeta>>({});
    const attemptedRef = useRef<Set<string>>(new Set());
    const [confirmItem, setConfirmItem] = useState<LibraryItem | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [folderDialog, setFolderDialog] = useState<FolderDialog | null>(null);
    const [folderName, setFolderName] = useState("");
    const [folderError, setFolderError] = useState<string | null>(null);
    const [folderBusy, setFolderBusy] = useState(false);
    const [confirmFolderDelete, setConfirmFolderDelete] = useState<
      string | null
    >(null);
    const [folderDeleting, setFolderDeleting] = useState(false);
    const [moveItem, setMoveItem] = useState<LibraryItem | null>(null);
    const [moveTarget, setMoveTarget] = useState("");
    const [moving, setMoving] = useState(false);

    useEffect(() => {
      let disposed = false;
      libraryDir()
        .then((value) => {
          if (!disposed) {
            setRoot(value);
          }
        })
        .catch(() => {
          // La ruta se muestra cuando esté disponible.
        });
      return () => {
        disposed = true;
      };
    }, []);

    useEffect(() => {
      if (
        currentFolder &&
        folders.length > 0 &&
        !folders.includes(currentFolder)
      ) {
        setCurrentFolder("");
      }
    }, [currentFolder, folders]);

    const navigateTo = useCallback((folder: string) => {
      setCurrentFolder(folder);
      setFilter("all");
      setQuery("");
    }, []);

    const runImport = useCallback(
      async (paths: string[]) => {
        if (paths.length === 0) {
          return;
        }
        if (importingRef.current) {
          onToast("Espera a que termine la importación actual.");
          return;
        }
        importingRef.current = true;
        setImporting(true);
        try {
          const result = await libraryImport(
            paths,
            currentFolder || undefined,
          );
          if (result.items.length > 0) {
            notifyLibraryChanged();
          }
          const added = result.items.length;
          if (added > 0 && result.errors.length === 0) {
            onToast(
              `${added} ${
                added === 1 ? "recurso importado" : "recursos importados"
              } a la biblioteca permanente.`,
            );
          } else if (added > 0) {
            onToast(
              `${added} ${
                added === 1 ? "recurso importado" : "recursos importados"
              }. ${result.errors.length} con error: ${result.errors[0]}`,
            );
          } else if (result.errors.length > 0) {
            onToast(result.errors[0]);
          } else {
            onToast("No se importó ningún archivo.");
          }
        } catch (reason) {
          onToast(`No se pudo importar a la biblioteca: ${String(reason)}`);
        } finally {
          importingRef.current = false;
          setImporting(false);
        }
      },
      [currentFolder, onToast],
    );

    useImperativeHandle(
      ref,
      () => ({
        importPaths(paths: string[]) {
          void runImport(paths);
        },
      }),
      [runImport],
    );

    const pickFiles = useCallback(async () => {
      try {
        const selected = await open({
          multiple: true,
          title: `Importar recursos a ${
            currentFolder
              ? libraryFolderLabel(currentFolder)
              : "la biblioteca permanente"
          }`,
          filters: LIBRARY_FILTERS,
        });
        const paths = Array.isArray(selected)
          ? selected
          : selected
            ? [selected]
            : [];
        await runImport(paths);
      } catch (reason) {
        onToast(`No se pudo abrir el selector: ${String(reason)}`);
      }
    }, [currentFolder, onToast, runImport]);

    const pickFolder = useCallback(async () => {
      try {
        const selected = await open({
          directory: true,
          multiple: false,
          title: "Importar una carpeta a la biblioteca permanente",
        });
        const directory = Array.isArray(selected) ? selected[0] : selected;
        if (typeof directory !== "string" || !directory) {
          return;
        }
        const paths = await invoke<string[]>("scan_library_folder", {
          dir: directory,
        });
        if (paths.length === 0) {
          onToast(
            "La carpeta no contiene videos, imágenes, audios, LUTs ni fuentes compatibles.",
          );
          return;
        }
        await runImport(paths);
      } catch (reason) {
        onToast(`No se pudo escanear la carpeta: ${String(reason)}`);
      }
    }, [onToast, runImport]);

    // Los metadatos y miniaturas se cargan en segundo plano. El efecto solo
    // depende de la lista de recursos para que las actualizaciones de estado
    // (meta/thumbs) no cancelen el worker a mitad de la cola.
    useEffect(() => {
      if (!active) {
        return;
      }
      const pending = items.filter((item) => {
        if (item.kind === "image" || item.kind === "lut") {
          return false;
        }
        if (attemptedRef.current.has(item.path)) {
          return false;
        }
        if (item.kind === "video") {
          return !thumbs[item.path];
        }
        return !meta[item.path];
      });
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
            if (item.kind === "audio") {
              const info = await invoke<AudioFileInfo>("probe_audio", {
                path: item.path,
              });
              if (cancelled) {
                return;
              }
              setMeta((current) => ({
                ...current,
                [item.path]: {
                  durationSec: info.durationSec,
                  codec: info.codec,
                  sampleRate: info.sampleRate,
                },
              }));
            } else if (item.kind === "font") {
              const info = await fetchCustomFont(item.path).catch(() => null);
              const loaded =
                info !== null &&
                (await registerCustomFont(
                  item.path,
                  libraryFontFace(item.path),
                  info.dataUrl,
                ));
              if (cancelled) {
                return;
              }
              setMeta((current) => ({
                ...current,
                [item.path]: { family: info?.family, fontError: !loaded },
              }));
            } else if (item.kind === "video") {
              const [info, thumb] = await Promise.all([
                invoke<MediaInfo>("probe_media", { path: item.path }).catch(
                  () => null,
                ),
                invoke<string>("generate_thumbnail", {
                  path: item.path,
                }).catch(() => null),
              ]);
              if (cancelled) {
                return;
              }
              if (info) {
                setMeta((current) => ({
                  ...current,
                  [item.path]: {
                    durationSec: info.durationSec,
                    width: info.displayWidth,
                    height: info.displayHeight,
                  },
                }));
              }
              if (thumb) {
                setThumbs((current) => ({
                  ...current,
                  [item.path]: thumb,
                }));
              }
            }
          } catch {
            // Sin datos: la tarjeta muestra el nombre y el tamaño.
          }
          if (cancelled) {
            return;
          }
          attemptedRef.current.add(item.path);
        }
      })();
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, items]);

    const refresh = useCallback(() => {
      attemptedRef.current.clear();
      void reload();
    }, [reload]);

    const confirmDelete = useCallback(async () => {
      if (!confirmItem || deleting) {
        return;
      }
      setDeleting(true);
      try {
        await libraryDelete(confirmItem.path);
        onToast(`Eliminado de la biblioteca: ${confirmItem.name}`);
        setConfirmItem(null);
        notifyLibraryChanged();
      } catch (reason) {
        onToast(`No se pudo eliminar: ${String(reason)}`);
      } finally {
        setDeleting(false);
      }
    }, [confirmItem, deleting, onToast]);

    const openFolder = useCallback(async () => {
      if (!root) {
        return;
      }
      try {
        await invoke("open_path", { path: root });
      } catch (reason) {
        onToast(`No se pudo abrir la carpeta: ${String(reason)}`);
      }
    }, [onToast, root]);

    const openItem = useCallback(
      async (item: LibraryItem) => {
        try {
          await invoke("open_path", { path: item.path });
        } catch (reason) {
          onToast(`No se pudo abrir ${item.name}: ${String(reason)}`);
        }
      },
      [onToast],
    );

    const counts = useMemo(() => {
      const base: Record<LibraryFilter, number> = {
        all: items.length,
        video: 0,
        image: 0,
        audio: 0,
        lut: 0,
        font: 0,
      };
      for (const item of items) {
        base[item.kind] += 1;
      }
      return base;
    }, [items]);

    const folderCounts = useMemo(() => {
      const result: Record<string, number> = {};
      for (const item of items) {
        let folder = item.folder;
        while (folder) {
          result[folder] = (result[folder] ?? 0) + 1;
          folder = libraryParentFolder(folder);
        }
      }
      return result;
    }, [items]);

    const subfolderCounts = useMemo(() => {
      const result: Record<string, number> = {};
      for (const folder of folders) {
        const parent = libraryParentFolder(folder);
        if (parent) {
          result[parent] = (result[parent] ?? 0) + 1;
        }
      }
      return result;
    }, [folders]);

    const directSubfolders = useMemo(
      () =>
        sortFolders(
          folders.filter(
            (folder) => libraryParentFolder(folder) === currentFolder,
          ),
        ),
      [currentFolder, folders],
    );

    const sortedFolders = useMemo(() => sortFolders(folders), [folders]);

    const breadcrumb = useMemo(() => {
      if (!currentFolder) {
        return [];
      }
      const parts = currentFolder.split("/");
      return parts.map((part, index) => ({
        name: part,
        path: parts.slice(0, index + 1).join("/"),
      }));
    }, [currentFolder]);

    const needle = query.trim().toLowerCase();
    const resultsMode = filter !== "all" || needle.length > 0;

    const visibleItems = useMemo(() => {
      if (!resultsMode) {
        return items.filter((item) => item.folder === currentFolder);
      }
      return items.filter((item) => {
        if (filter !== "all" && item.kind !== filter) {
          return false;
        }
        if (!needle) {
          return true;
        }
        return (
          item.name.toLowerCase().includes(needle) ||
          libraryFolderLabel(item.folder).toLowerCase().includes(needle)
        );
      });
    }, [currentFolder, filter, items, needle, resultsMode]);

    const openCreateFolder = useCallback(() => {
      setFolderDialog({ mode: "create", parent: currentFolder });
      setFolderName("");
      setFolderError(null);
    }, [currentFolder]);

    const openRenameFolder = useCallback((path: string) => {
      setFolderDialog({ mode: "rename", path });
      setFolderName(libraryFolderName(path));
      setFolderError(null);
    }, []);

    const submitFolderDialog = useCallback(
      async (event: FormEvent) => {
        event.preventDefault();
        if (!folderDialog || folderBusy) {
          return;
        }
        const name = folderName.trim();
        if (!name) {
          setFolderError("Escribe un nombre para la carpeta.");
          return;
        }
        setFolderBusy(true);
        try {
          if (folderDialog.mode === "create") {
            const created = await libraryCreateFolder(
              folderDialog.parent,
              name,
            );
            setFilter("all");
            setQuery("");
            onToast(`Carpeta creada: ${libraryFolderLabel(created)}`);
          } else {
            const previous = folderDialog.path;
            const renamed = await libraryRenameFolder(previous, name);
            if (currentFolder === previous) {
              setCurrentFolder(renamed);
            } else if (currentFolder.startsWith(`${previous}/`)) {
              setCurrentFolder(
                `${renamed}${currentFolder.slice(previous.length)}`,
              );
            }
            onToast(`Carpeta renombrada: ${libraryFolderLabel(renamed)}`);
          }
          notifyLibraryChanged();
          setFolderDialog(null);
        } catch (reason) {
          setFolderError(String(reason));
        } finally {
          setFolderBusy(false);
        }
      },
      [currentFolder, folderBusy, folderDialog, folderName, onToast],
    );

    const confirmDeleteFolder = useCallback(async () => {
      if (!confirmFolderDelete || folderDeleting) {
        return;
      }
      setFolderDeleting(true);
      try {
        await libraryDeleteFolder(confirmFolderDelete);
        onToast(
          `Carpeta eliminada: ${libraryFolderLabel(confirmFolderDelete)}`,
        );
        setConfirmFolderDelete(null);
        notifyLibraryChanged();
      } catch (reason) {
        onToast(`No se pudo eliminar la carpeta: ${String(reason)}`);
      } finally {
        setFolderDeleting(false);
      }
    }, [confirmFolderDelete, folderDeleting, onToast]);

    const openMoveItem = useCallback(
      (item: LibraryItem) => {
        setMoveItem(item);
        setMoveTarget(currentFolder !== item.folder ? currentFolder : "");
      },
      [currentFolder],
    );

    const confirmMove = useCallback(async () => {
      if (!moveItem || moving || moveTarget === moveItem.folder) {
        return;
      }
      setMoving(true);
      try {
        const moved = await libraryMoveItem(moveItem.path, moveTarget);
        const renamed =
          moved.name !== moveItem.name ? ` como ${moved.name}` : "";
        onToast(
          `Movido a ${libraryFolderLabel(moveTarget)}${renamed}.`,
        );
        setMoveItem(null);
        notifyLibraryChanged();
      } catch (reason) {
        onToast(`No se pudo mover: ${String(reason)}`);
      } finally {
        setMoving(false);
      }
    }, [moveItem, moveTarget, moving, onToast]);

    const kindIcon = (kind: LibraryKind) => {
      if (kind === "video") {
        return <IconVideo size={22} />;
      }
      if (kind === "image") {
        return <IconImage size={22} />;
      }
      if (kind === "audio") {
        return <IconMusic size={22} />;
      }
      if (kind === "font") {
        return <span className="library-font-icon">Aa</span>;
      }
      return <IconSpark size={22} />;
    };

    const metaFor = (item: LibraryItem): string => {
      const info = meta[item.path];
      if (item.kind === "video") {
        const parts: string[] = [];
        if (info?.durationSec != null) {
          parts.push(formatTimecode(info.durationSec, 0));
        }
        if (info?.width && info?.height) {
          parts.push(`${info.width}×${info.height}`);
        }
        return parts.length > 0 ? parts.join(" · ") : "Video";
      }
      if (item.kind === "audio") {
        const parts: string[] = [];
        if (info?.durationSec != null) {
          parts.push(formatTimecode(info.durationSec, 0));
        }
        if (info?.codec) {
          parts.push(info.codec);
        }
        if (info?.sampleRate) {
          parts.push(`${(info.sampleRate / 1000).toFixed(1)} kHz`);
        }
        return parts.length > 0 ? parts.join(" · ") : "Audio";
      }
      if (item.kind === "image") {
        return isSvgLibraryItem(item) ? "Imagen vectorial (SVG)" : "Imagen";
      }
      if (item.kind === "font") {
        return info?.fontError
          ? "No se pudo leer la fuente"
          : (info?.family ?? "Fuente de texto");
      }
      return "LUT 3D (.cube)";
    };

    const renderCard = (item: LibraryItem, showFolder: boolean) => {
      const isVideo = item.kind === "video";
      const isAudio = item.kind === "audio";
      const isImage = item.kind === "image";
      const isLut = item.kind === "lut";
      const isFont = item.kind === "font";
      const fontReady = isFont && meta[item.path]?.fontError === false;
      const svg = isSvgLibraryItem(item);
      const previewThumb = isImage
        ? convertFileSrc(item.path)
        : isVideo
          ? thumbs[item.path]
          : null;
      return (
        <article className="library-card" key={item.path}>
          <div
            className={`library-card-preview is-${item.kind}`}
            title={item.path}
          >
            {previewThumb ? (
              <img
                src={previewThumb}
                alt=""
                loading="lazy"
                draggable={false}
              />
            ) : fontReady ? (
              <span
                className="library-font-sample"
                style={{ fontFamily: `"${libraryFontFace(item.path)}"` }}
              >
                Aa
                <small>Hola, ¿qué tal? 123</small>
              </span>
            ) : (
              <span className="library-kind-icon">{kindIcon(item.kind)}</span>
            )}
            <span className={`library-kind-chip is-${item.kind}`}>
              {libraryKindLabel(item.kind)}
            </span>
          </div>
          <div className="library-card-body">
            <div className="library-card-name" title={item.path}>
              {item.name}
            </div>
            {showFolder && (
              <div
                className="library-card-folder"
                title={item.folder || "Biblioteca"}
              >
                <IconFolder size={10} /> {libraryFolderLabel(item.folder)}
              </div>
            )}
            <div className="library-card-meta">{metaFor(item)}</div>
            <div className="library-card-size">
              {formatBytes(item.sizeBytes)}
            </div>
          </div>
          <div className="library-card-actions">
            {!isLut && !isFont && !svg && (
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => onAddToEditor(item.path)}
                title="Añadir al proyecto del Editor"
              >
                Editor
              </button>
            )}
            {(isAudio || isVideo) && (
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => onAddToStudio(item.path)}
                title="Añadir al proyecto de Estudio"
              >
                Estudio
              </button>
            )}
            {isLut && (
              <span className="library-action-hint">
                Aplícala en Editor → Color
              </span>
            )}
            {isFont && (
              <span className="library-action-hint">
                Úsala en Editor → Título
              </span>
            )}
            {svg && (
              <span className="library-action-hint">
                Sticker en Editor → Gráficos
              </span>
            )}
            <span className="library-card-spacer" />
            <button
              type="button"
              className="icon-button mini"
              onClick={() => openMoveItem(item)}
              title="Mover a otra carpeta"
              aria-label={`Mover ${item.name} a otra carpeta`}
            >
              <IconFolder size={13} />
            </button>
            <button
              type="button"
              className="icon-button mini"
              onClick={() => void openItem(item)}
              title="Abrir con el sistema"
              aria-label={`Abrir ${item.name}`}
            >
              <IconArrowRight size={14} />
            </button>
            <button
              type="button"
              className="icon-button mini library-card-delete"
              onClick={() => setConfirmItem(item)}
              title="Quitar de la biblioteca"
              aria-label={`Quitar ${item.name} de la biblioteca`}
            >
              <IconTrash size={13} />
            </button>
          </div>
        </article>
      );
    };

    const renderFolder = (folder: string) => {
      const reserved = isReservedLibraryFolder(folder);
      const count = folderCounts[folder] ?? 0;
      const hasSubfolders = (subfolderCounts[folder] ?? 0) > 0;
      const canDelete = !reserved && count === 0 && !hasSubfolders;
      return (
        <article className="library-folder-card" key={`folder:${folder}`}>
          <button
            type="button"
            className="library-folder-open"
            onClick={() => navigateTo(folder)}
            title={folder}
          >
            <span className="library-folder-icon">
              <IconFolder size={22} />
            </span>
            <span className="library-folder-info">
              <span className="library-folder-name">
                {libraryFolderLabel(folder)}
              </span>
              <span className="library-folder-meta">
                {count} {count === 1 ? "recurso" : "recursos"}
                {reserved ? " · carpeta base" : ""}
              </span>
            </span>
          </button>
          {!reserved && (
            <div className="library-folder-actions">
              <button
                type="button"
                className="icon-button mini"
                onClick={() => openRenameFolder(folder)}
                title="Renombrar carpeta"
                aria-label={`Renombrar ${libraryFolderLabel(folder)}`}
              >
                <IconEdit size={13} />
              </button>
              <button
                type="button"
                className="icon-button mini library-card-delete"
                onClick={() => setConfirmFolderDelete(folder)}
                disabled={!canDelete}
                title={
                  canDelete
                    ? "Eliminar carpeta"
                    : "La carpeta debe estar vacía para poder eliminarla"
                }
                aria-label={`Eliminar ${libraryFolderLabel(folder)}`}
              >
                <IconTrash size={13} />
              </button>
            </div>
          )}
        </article>
      );
    };

    const onlyBaseFolders = directSubfolders.every((folder) =>
      isReservedLibraryFolder(folder),
    );
    const emptyLibrary =
      items.length === 0 &&
      !loading &&
      currentFolder === "" &&
      !resultsMode &&
      onlyBaseFolders;
    const activeFilterLabel =
      FILTERS.find((entry) => entry.id === filter)?.label.toLowerCase() ??
      "recursos";
    const importDestination = currentFolder
      ? libraryFolderLabel(currentFolder)
      : "la biblioteca permanente";

    return (
      <section className={`library-view ${dragging ? "is-drop-target" : ""}`}>
        <header className="library-header panel">
          <div className="library-head-text">
            <span className="library-eyebrow">Recursos permanentes</span>
            <h1>Biblioteca</h1>
            <p>
              Videos, imágenes, audio, LUTs y fuentes guardados en VC para
              reutilizarlos en cualquier proyecto del Editor o de Estudio.
              Organízalos en carpetas y subcarpetas a tu gusto.
            </p>
            <div className="library-path-row">
              <IconFolder size={14} />
              <code title={root ?? ""}>{root ?? "Cargando carpeta…"}</code>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => void openFolder()}
                disabled={!root}
              >
                Abrir carpeta
              </button>
            </div>
          </div>
          <div className="library-header-actions">
            <button
              type="button"
              className="primary-button small"
              onClick={() => void pickFiles()}
              disabled={importing}
              title={`Importar archivos en ${importDestination}`}
            >
              {importing ? (
                <IconLoader size={14} className="spin" />
              ) : (
                <IconUpload size={15} />
              )}
              {importing ? "Importando…" : "Importar archivos"}
            </button>
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => void pickFolder()}
              disabled={importing}
              title={`Importar una carpeta en ${importDestination}`}
            >
              <IconFolder size={14} /> Importar carpeta
            </button>
            <button
              type="button"
              className="icon-button mini"
              onClick={refresh}
              disabled={loading || importing}
              title="Actualizar biblioteca"
              aria-label="Actualizar biblioteca"
            >
              {loading ? (
                <IconLoader size={14} className="spin" />
              ) : (
                <IconRefresh size={14} />
              )}
            </button>
          </div>
        </header>

        <div className="library-toolbar">
          <div
            className="library-tabs"
            role="tablist"
            aria-label="Tipos de recurso"
          >
            {FILTERS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={filter === entry.id ? "is-active" : ""}
                onClick={() => setFilter(entry.id)}
              >
                {entry.label}
                <span className="library-tab-count">{counts[entry.id]}</span>
              </button>
            ))}
          </div>
          <input
            type="search"
            className="library-search"
            placeholder="Buscar en toda la biblioteca…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Buscar en la biblioteca"
          />
        </div>

        <div className="library-folder-bar">
          <nav
            className="library-breadcrumb"
            aria-label="Carpeta de la biblioteca"
          >
            <button
              type="button"
              className={
                currentFolder === "" && !resultsMode ? "is-current" : ""
              }
              onClick={() => navigateTo("")}
            >
              Biblioteca
            </button>
            {breadcrumb.map((entry) => (
              <span className="library-breadcrumb-item" key={entry.path}>
                <span className="library-breadcrumb-sep">/</span>
                <button
                  type="button"
                  className={
                    entry.path === currentFolder && !resultsMode
                      ? "is-current"
                      : ""
                  }
                  onClick={() => navigateTo(entry.path)}
                >
                  {libraryFolderLabel(entry.name)}
                </button>
              </span>
            ))}
          </nav>
          <div className="library-folder-bar-right">
            {resultsMode && (
              <span className="library-results-hint">
                Resultados en toda la biblioteca
              </span>
            )}
            <button
              type="button"
              className="secondary-button compact"
              onClick={openCreateFolder}
              title={`Crear una subcarpeta en ${libraryFolderLabel(currentFolder)}`}
            >
              <IconFolder size={13} /> Nueva carpeta
            </button>
          </div>
        </div>

        {error && (
          <div className="library-error">
            <IconWarning size={14} /> {error}
          </div>
        )}

        <div className="library-content">
          {loading && items.length === 0 && folders.length === 0 ? (
            <div className="library-empty panel">
              <IconLoader size={22} className="spin" />
              <span>Cargando biblioteca…</span>
            </div>
          ) : emptyLibrary ? (
            <div className="library-empty panel">
              <div className="library-empty-icon">
                <IconFolder size={30} />
              </div>
              <strong>Tu biblioteca permanente está vacía</strong>
              <span>
                Importa videos, imágenes, audio, LUTs (.cube) o fuentes (.ttf,
                .otf), o arrástralos aquí. Se copiarán a la carpeta de VC y podrás usarlos en
                cualquier proyecto.
              </span>
              <div className="library-empty-actions">
                <button
                  type="button"
                  className="primary-button small"
                  onClick={() => void pickFiles()}
                  disabled={importing}
                >
                  <IconUpload size={14} /> Importar archivos
                </button>
              </div>
            </div>
          ) : resultsMode ? (
            visibleItems.length === 0 ? (
              <div className="library-empty panel">
                <strong>
                  {query.trim()
                    ? "Sin resultados para tu búsqueda"
                    : `Sin ${activeFilterLabel} todavía`}
                </strong>
                <span>
                  {query.trim()
                    ? "Prueba con otro nombre o cambia de categoría."
                    : "Importa archivos de este tipo para tenerlos siempre a mano."}
                </span>
              </div>
            ) : (
              <div className="library-grid">
                {visibleItems.map((item) => renderCard(item, true))}
              </div>
            )
          ) : directSubfolders.length === 0 &&
            visibleItems.length === 0 ? (
            <div className="library-empty panel">
              <div className="library-empty-icon">
                <IconFolder size={30} />
              </div>
              <strong>Esta carpeta está vacía</strong>
              <span>
                Importa archivos aquí, crea una subcarpeta o mueve recursos
                desde otra carpeta de la biblioteca.
              </span>
              <div className="library-empty-actions">
                <button
                  type="button"
                  className="primary-button small"
                  onClick={() => void pickFiles()}
                  disabled={importing}
                >
                  <IconUpload size={14} /> Importar archivos
                </button>
              </div>
            </div>
          ) : (
            <div className="library-grid">
              {directSubfolders.map((folder) => renderFolder(folder))}
              {visibleItems.map((item) => renderCard(item, false))}
            </div>
          )}
        </div>

        <footer className="library-foot">
          Arrastra archivos a esta pestaña para copiarlos a{" "}
          {currentFolder
            ? libraryFolderLabel(currentFolder)
            : "la biblioteca permanente (organizados por tipo)"}
          . Los archivos originales no se modifican ni se borran.
        </footer>

        {confirmItem &&
          createPortal(
            <div
              className="modal-backdrop"
              role="presentation"
              onClick={() => {
                if (!deleting) {
                  setConfirmItem(null);
                }
              }}
            >
              <div
                className="modal studio-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="library-remove-title"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="modal-head">
                  <div className="modal-title-row">
                    <div className="modal-icon">
                      <IconTrash size={16} />
                    </div>
                    <div className="modal-title" id="library-remove-title">
                      Quitar de la biblioteca
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-button mini"
                    onClick={() => setConfirmItem(null)}
                    disabled={deleting}
                    aria-label="Cerrar"
                  >
                    <IconX size={14} />
                  </button>
                </div>
                <p className="studio-modal-text">
                  <strong>{confirmItem.name}</strong> se borrará de la
                  biblioteca permanente. Los proyectos que lo estén usando
                  dejarán de encontrarlo. Esta acción no se puede deshacer.
                </p>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={() => setConfirmItem(null)}
                    disabled={deleting}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="primary-button small studio-danger-button"
                    onClick={() => void confirmDelete()}
                    disabled={deleting}
                  >
                    {deleting ? "Quitando…" : "Quitar de la biblioteca"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )}

        {folderDialog &&
          createPortal(
            <div
              className="modal-backdrop"
              role="presentation"
              onClick={() => {
                if (!folderBusy) {
                  setFolderDialog(null);
                }
              }}
            >
              <form
                className="modal studio-modal library-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="library-folder-dialog-title"
                onClick={(event) => event.stopPropagation()}
                onSubmit={(event) => void submitFolderDialog(event)}
              >
                <div className="modal-head">
                  <div className="modal-title-row">
                    <div className="modal-icon">
                      <IconFolder size={16} />
                    </div>
                    <div
                      className="modal-title"
                      id="library-folder-dialog-title"
                    >
                      {folderDialog.mode === "create"
                        ? "Nueva carpeta"
                        : "Renombrar carpeta"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-button mini"
                    onClick={() => setFolderDialog(null)}
                    disabled={folderBusy}
                    aria-label="Cerrar"
                  >
                    <IconX size={14} />
                  </button>
                </div>
                <p className="studio-modal-text">
                  {folderDialog.mode === "create" ? (
                    <>
                      Se creará dentro de{" "}
                      <strong>{libraryFolderLabel(folderDialog.parent)}</strong>.
                    </>
                  ) : (
                    <>
                      Cambia el nombre de{" "}
                      <strong>{libraryFolderLabel(folderDialog.path)}</strong>.
                    </>
                  )}
                </p>
                <label className="library-folder-field">
                  <span>Nombre</span>
                  <input
                    className="library-folder-input"
                    value={folderName}
                    onChange={(event) => setFolderName(event.target.value)}
                    placeholder="Ej. Boda 2026"
                    maxLength={120}
                    autoFocus
                    disabled={folderBusy}
                  />
                </label>
                {folderError && (
                  <div className="library-modal-error">{folderError}</div>
                )}
                <div className="modal-actions">
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={() => setFolderDialog(null)}
                    disabled={folderBusy}
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="primary-button small"
                    disabled={folderBusy || !folderName.trim()}
                  >
                    {folderBusy
                      ? "Guardando…"
                      : folderDialog.mode === "create"
                        ? "Crear carpeta"
                        : "Renombrar"}
                  </button>
                </div>
              </form>
            </div>,
            document.body,
          )}

        {confirmFolderDelete &&
          createPortal(
            <div
              className="modal-backdrop"
              role="presentation"
              onClick={() => {
                if (!folderDeleting) {
                  setConfirmFolderDelete(null);
                }
              }}
            >
              <div
                className="modal studio-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="library-folder-delete-title"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="modal-head">
                  <div className="modal-title-row">
                    <div className="modal-icon">
                      <IconTrash size={16} />
                    </div>
                    <div
                      className="modal-title"
                      id="library-folder-delete-title"
                    >
                      Eliminar carpeta
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-button mini"
                    onClick={() => setConfirmFolderDelete(null)}
                    disabled={folderDeleting}
                    aria-label="Cerrar"
                  >
                    <IconX size={14} />
                  </button>
                </div>
                <p className="studio-modal-text">
                  Se eliminará la carpeta vacía{" "}
                  <strong>{libraryFolderLabel(confirmFolderDelete)}</strong>.
                  Esta acción no se puede deshacer.
                </p>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={() => setConfirmFolderDelete(null)}
                    disabled={folderDeleting}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="primary-button small studio-danger-button"
                    onClick={() => void confirmDeleteFolder()}
                    disabled={folderDeleting}
                  >
                    {folderDeleting ? "Eliminando…" : "Eliminar carpeta"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )}

        {moveItem &&
          createPortal(
            <div
              className="modal-backdrop"
              role="presentation"
              onClick={() => {
                if (!moving) {
                  setMoveItem(null);
                }
              }}
            >
              <div
                className="modal studio-modal library-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="library-move-title"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="modal-head">
                  <div className="modal-title-row">
                    <div className="modal-icon">
                      <IconFolder size={16} />
                    </div>
                    <div className="modal-title" id="library-move-title">
                      Mover recurso
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-button mini"
                    onClick={() => setMoveItem(null)}
                    disabled={moving}
                    aria-label="Cerrar"
                  >
                    <IconX size={14} />
                  </button>
                </div>
                <p className="studio-modal-text">
                  Elige la carpeta de destino para{" "}
                  <strong>{moveItem.name}</strong>.
                </p>
                <div className="library-move-list">
                  <button
                    type="button"
                    className={`library-move-option ${
                      moveTarget === "" ? "is-active" : ""
                    }`}
                    onClick={() => setMoveTarget("")}
                    disabled={moving || moveItem.folder === ""}
                  >
                    <IconFolder size={13} /> Biblioteca (raíz)
                  </button>
                  {sortedFolders.map((folder) => (
                    <button
                      key={folder}
                      type="button"
                      className={`library-move-option ${
                        moveTarget === folder ? "is-active" : ""
                      }`}
                      style={{
                        paddingLeft: `${12 + (folder.split("/").length - 1) * 14}px`,
                      }}
                      onClick={() => setMoveTarget(folder)}
                      disabled={moving || moveItem.folder === folder}
                    >
                      <IconFolder size={13} /> {libraryFolderLabel(folder)}
                    </button>
                  ))}
                </div>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={() => setMoveItem(null)}
                    disabled={moving}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="primary-button small"
                    onClick={() => void confirmMove()}
                    disabled={moving || moveTarget === moveItem.folder}
                  >
                    {moving ? "Moviendo…" : "Mover aquí"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )}
      </section>
    );
  },
);

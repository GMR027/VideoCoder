import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { MediaInfo } from "../types";
import type { AudioFileInfo } from "../editor/types";
import { formatBytes, formatTimecode } from "../lib/format";
import {
  IconArrowRight,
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
  isSvgLibraryItem,
  libraryDelete,
  libraryDir,
  libraryImport,
  libraryKindLabel,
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

export const LibraryView = forwardRef<LibraryViewHandle, Props>(
  function LibraryView(
    { active, dragging, onToast, onAddToEditor, onAddToStudio },
    ref,
  ) {
    const { items, loading, error, reload } = useLibrary(active);
    const [root, setRoot] = useState<string | null>(null);
    const [filter, setFilter] = useState<LibraryFilter>("all");
    const [query, setQuery] = useState("");
    const [importing, setImporting] = useState(false);
    const importingRef = useRef(false);
    const [thumbs, setThumbs] = useState<Record<string, string>>({});
    const [meta, setMeta] = useState<Record<string, LibraryMeta>>({});
    const attemptedRef = useRef<Set<string>>(new Set());
    const [confirmItem, setConfirmItem] = useState<LibraryItem | null>(null);
    const [deleting, setDeleting] = useState(false);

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
          const result = await libraryImport(paths);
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
      [onToast],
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
          title: "Importar recursos a la biblioteca permanente",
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
    }, [onToast, runImport]);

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

    const visibleItems = useMemo(() => {
      const needle = query.trim().toLowerCase();
      return items.filter((item) => {
        if (filter !== "all" && item.kind !== filter) {
          return false;
        }
        if (needle && !item.name.toLowerCase().includes(needle)) {
          return false;
        }
        return true;
      });
    }, [filter, items, query]);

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

    const renderCard = (item: LibraryItem) => {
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

    const emptyLibrary = items.length === 0 && !loading;
    const activeFilterLabel =
      FILTERS.find((entry) => entry.id === filter)?.label.toLowerCase() ??
      "recursos";

    return (
      <section className={`library-view ${dragging ? "is-drop-target" : ""}`}>
        <header className="library-header panel">
          <div className="library-head-text">
            <span className="library-eyebrow">Recursos permanentes</span>
            <h1>Biblioteca</h1>
            <p>
              Videos, imágenes, audio, LUTs y fuentes guardados en VC para
              reutilizarlos en cualquier proyecto del Editor o de Estudio.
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
            placeholder="Buscar en la biblioteca…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Buscar en la biblioteca"
          />
        </div>

        {error && (
          <div className="library-error">
            <IconWarning size={14} /> {error}
          </div>
        )}

        <div className="library-content">
          {loading && items.length === 0 ? (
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
          ) : visibleItems.length === 0 ? (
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
              {visibleItems.map((item) => renderCard(item))}
            </div>
          )}
        </div>

        <footer className="library-foot">
          Arrastra archivos a esta pestaña para copiarlos a la biblioteca
          permanente. Los archivos originales no se modifican ni se borran.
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
      </section>
    );
  },
);

import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  IconImage,
  IconLoader,
  IconPlus,
  IconSpark,
  IconWarning,
  IconX,
} from "../components/Icons";
import { notifyLibraryChanged } from "../library/library";

export interface StickerGroupInfo {
  folder: string;
  name: string;
  title: string;
  coverPath: string | null;
  kind: "telegram" | "custom";
}

type StickerGroupAddResult = {
  added: number;
  errors: string[];
};

type Props = {
  mode: "create" | "edit";
  group?: StickerGroupInfo | null;
  onClose: () => void;
  onSaved: (folder: string) => void;
};

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function StickerGroupDialog({
  mode,
  group = null,
  onClose,
  onSaved,
}: Props) {
  const [name, setName] = useState(group?.title ?? "");
  const [coverSource, setCoverSource] = useState<string | null>(
    group?.coverPath ?? null,
  );
  const [coverChanged, setCoverChanged] = useState(false);
  const [contentPaths, setContentPaths] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createdFolderRef = useRef<string | null>(null);
  const savedNameRef = useRef(group?.title ?? "");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const pickCover = async () => {
    const selected = await open({
      multiple: false,
      title: "Elegir imagen para el grupo",
      filters: [
        {
          name: "Imagen",
          extensions: ["png", "jpg", "jpeg", "webp", "gif", "svg", "apng"],
        },
      ],
    });
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (typeof path === "string" && path) {
      setCoverSource(path);
      setCoverChanged(true);
      setError(null);
    }
  };

  const pickContent = async () => {
    const selected = await open({
      multiple: true,
      title: "Añadir stickers al grupo",
      filters: [
        {
          name: "Stickers (imagen, TGS, WebM)",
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
    const paths = (Array.isArray(selected) ? selected : selected ? [selected] : [])
      .filter((value): value is string => typeof value === "string" && Boolean(value));
    if (paths.length > 0) {
      setContentPaths((current) => {
        const next = [...current];
        for (const path of paths) {
          if (!next.includes(path)) {
            next.push(path);
          }
        }
        return next;
      });
      setError(null);
    }
  };

  const save = async () => {
    if (saving) {
      return;
    }
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Escribe un nombre para el grupo.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      let folder = group?.folder ?? createdFolderRef.current;
      if (!folder) {
        const created = await invoke<StickerGroupInfo>("sticker_group_create", {
          name: trimmed,
        });
        folder = created.folder;
        createdFolderRef.current = folder;
        savedNameRef.current = created.title;
        notifyLibraryChanged();
      }
      if (savedNameRef.current !== trimmed) {
        await invoke("sticker_group_rename", { folder, name: trimmed });
        savedNameRef.current = trimmed;
      }
      if (coverChanged) {
        await invoke("sticker_group_set_cover", {
          folder,
          sourcePath: coverSource,
        });
        setCoverChanged(false);
      }
      if (contentPaths.length > 0) {
        const result = await invoke<StickerGroupAddResult>(
          "sticker_group_add_content",
          { folder, paths: contentPaths },
        );
        if (result.added === 0 && result.errors.length > 0) {
          throw new Error(result.errors.join(" "));
        }
        setContentPaths([]);
      }
      notifyLibraryChanged();
      onSaved(folder);
      onClose();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setSaving(false);
    }
  };

  const title =
    mode === "create" ? "Nuevo grupo de stickers" : "Editar grupo de stickers";

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) {
          onClose();
        }
      }}
    >
      <div
        className="modal sticker-group-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconSpark size={17} />
            </span>
            <span className="modal-title">{title}</span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            disabled={saving}
            aria-label="Cerrar"
          >
            <IconX size={17} />
          </button>
        </div>

        <div className="sticker-group-body">
          <label className="telegram-field">
            <span className="telegram-field-label">Nombre del grupo</span>
            <input
              className="text-input"
              type="text"
              autoFocus
              maxLength={80}
              placeholder="Mis stickers favoritos"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void save();
                }
              }}
              disabled={saving}
            />
          </label>

          <div className="telegram-field">
            <span className="telegram-field-label">Imagen del grupo</span>
            <div className="sticker-group-cover-row">
              <div className="sticker-group-cover-preview">
                {coverSource ? (
                  <img src={convertFileSrc(coverSource)} alt="" />
                ) : (
                  <IconImage size={24} />
                )}
              </div>
              <div className="sticker-group-cover-actions">
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={() => void pickCover()}
                  disabled={saving}
                >
                  <IconImage size={14} />
                  {coverSource ? "Cambiar imagen…" : "Elegir imagen…"}
                </button>
                {coverSource && (
                  <button
                    type="button"
                    className="telegram-link-button"
                    onClick={() => {
                      setCoverSource(null);
                      setCoverChanged(true);
                    }}
                    disabled={saving}
                  >
                    Quitar imagen
                  </button>
                )}
                <span className="telegram-hint">
                  PNG, JPG, WebP, GIF o SVG. Se usa como portada del grupo en
                  Gráficos.
                </span>
              </div>
            </div>
          </div>

          <div className="telegram-field">
            <span className="telegram-field-label">
              {mode === "create" ? "Contenido inicial (opcional)" : "Añadir más contenido (opcional)"}
            </span>
            <div className="sticker-group-content-row">
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => void pickContent()}
                disabled={saving}
              >
                <IconPlus size={14} /> Elegir stickers…
              </button>
              {contentPaths.length > 0 && (
                <button
                  type="button"
                  className="telegram-link-button"
                  onClick={() => setContentPaths([])}
                  disabled={saving}
                >
                  Quitar selección
                </button>
              )}
            </div>
            {contentPaths.length > 0 ? (
              <div className="sticker-group-content-list">
                <strong>
                  {contentPaths.length}{" "}
                  {contentPaths.length === 1
                    ? "archivo seleccionado"
                    : "archivos seleccionados"}
                </strong>
                {contentPaths.slice(0, 5).map((path) => (
                  <span key={path} title={path}>
                    {baseName(path)}
                  </span>
                ))}
                {contentPaths.length > 5 && (
                  <span>y {contentPaths.length - 5} más…</span>
                )}
              </div>
            ) : (
              <span className="telegram-hint">
                Puedes añadir imágenes, GIF, APNG, SVG, TGS o WebM. Los TGS y
                WebM se convierten automáticamente a WebP animado.
              </span>
            )}
          </div>

          {error && (
            <div className="telegram-error">
              <IconWarning size={14} />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={onClose}
            disabled={saving}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => void save()}
            disabled={saving || !name.trim()}
          >
            {saving ? (
              <>
                <IconLoader size={14} className="spin" /> Guardando…
              </>
            ) : mode === "create" ? (
              "Crear grupo"
            ) : (
              "Guardar cambios"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

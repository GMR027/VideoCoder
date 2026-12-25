import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fileName } from "../lib/format";
import type { ProjectFile } from "../lib/useProjectFile";
import { IconChevronDown, IconFolder, IconLoader, IconWarning, IconX } from "./Icons";

type Props = { file: ProjectFile };

const MAX_LISTED = 8;

function formatDate(ms: number): string {
  return ms > 0
    ? new Date(ms).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" })
    : "";
}

/** Menú «Proyecto» de la barra: nuevo, abrir, guardar y recientes. */
export function ProjectMenu({ file }: Props) {
  const [openMenu, setOpenMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { refreshRecents } = file;

  useEffect(() => {
    if (!openMenu) {
      return;
    }
    refreshRecents();
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setOpenMenu(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenu(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu, refreshRecents]);

  const run = (action: () => unknown) => () => {
    setOpenMenu(false);
    void action();
  };

  const status = file.saving
    ? "Guardando…"
    : file.dirty
      ? "Cambios sin guardar"
      : file.path
        ? "Guardado"
        : "";

  return (
    <>
      {status && (
        <span
          className={`editor-save-state ${
            file.saving ? "is-saving" : file.dirty ? "" : "is-saved"
          }`}
          title={file.path ?? "El proyecto aún no se ha guardado en un archivo"}
        >
          {status}
        </span>
      )}
      <div className="editor-settings-menu" ref={menuRef}>
        <button
          type="button"
          className={`secondary-button compact editor-settings-trigger ${
            openMenu ? "is-open" : ""
          }`}
          onClick={() => setOpenMenu((value) => !value)}
          aria-expanded={openMenu}
          aria-haspopup="menu"
          title="Guardar, abrir y crear proyectos"
        >
          <IconFolder size={14} /> Proyecto
          <IconChevronDown size={12} />
        </button>
        {openMenu && (
          <div className="editor-settings-popover project-menu" role="menu">
            <div className="editor-settings-section">
              {(
                [
                  ["Nuevo", "Ctrl+N", file.newProject],
                  ["Abrir…", "Ctrl+O", file.openProject],
                  ["Guardar", "Ctrl+S", file.saveProject],
                  ["Guardar como…", "Ctrl+Mayús+S", file.saveAs],
                ] as const
              ).map(([label, keys, action]) => (
                <button
                  key={label}
                  type="button"
                  role="menuitem"
                  className="project-menu-item"
                  onClick={run(action)}
                >
                  <span>{label}</span>
                  <em>{keys}</em>
                </button>
              ))}
            </div>
            <div className="editor-settings-section">
              <div className="editor-settings-title">Recientes</div>
              {file.recents.length === 0 && (
                <div className="field-note">Aún no hay proyectos guardados.</div>
              )}
              {file.recents.slice(0, MAX_LISTED).map((recent) => (
                <button
                  key={recent.path}
                  type="button"
                  role="menuitem"
                  className="project-menu-item"
                  title={recent.path}
                  onClick={run(() => file.openRecent(recent.path))}
                >
                  <span>{recent.name}</span>
                  <em>{formatDate(recent.modifiedMs)}</em>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/** Aviso de cambios sin guardar de la sesión anterior. */
export function ProjectRecoveryBanner({ file }: Props) {
  const { recovery } = file;
  if (!recovery) {
    return null;
  }
  const name =
    (recovery.project as { name?: unknown } | null)?.name ?? "Proyecto sin título";
  return (
    <div className="project-recovery" role="status">
      <IconWarning size={15} />
      <span>
        <strong>{String(name)}</strong> quedó con cambios sin guardar (
        {formatDate(recovery.savedAtMs)}).
      </span>
      <button
        type="button"
        className="secondary-button compact"
        onClick={file.discardRecovery}
      >
        Descartar
      </button>
      <button type="button" className="primary-button small" onClick={file.recover}>
        Recuperar proyecto
      </button>
    </div>
  );
}

/** Diálogos de cambios sin guardar y de archivos que faltan. */
export function ProjectDialogs({ file }: Props) {
  const { prompt } = file;
  const busy = prompt?.kind === "missing" && prompt.busy;
  const { cancelPrompt } = file;

  useEffect(() => {
    if (!prompt || busy) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        cancelPrompt();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, cancelPrompt, prompt]);

  if (!prompt) {
    return null;
  }
  const title =
    prompt.kind === "unsaved" ? "Cambios sin guardar" : "Faltan archivos";

  return createPortal(
    <div className="modal-backdrop">
      <div
        className="modal editor-remove-asset-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconWarning size={17} />
            </span>
            <span className="modal-title">{title}</span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={cancelPrompt}
            disabled={busy}
            aria-label="Cerrar"
          >
            <IconX size={17} />
          </button>
        </div>

        {prompt.kind === "unsaved" ? (
          <>
            <p className="editor-remove-asset-text">
              El proyecto abierto tiene cambios que no están en su archivo. ¿Los
              guardas antes de continuar?
            </p>
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={cancelPrompt}>
                Cancelar
              </button>
              <button
                type="button"
                className="secondary-button is-danger"
                onClick={() => void file.answerUnsaved("discard")}
              >
                No guardar
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => void file.answerUnsaved("save")}
                autoFocus
              >
                Guardar
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="editor-remove-asset-text">
              {prompt.opened.missing.length === 1
                ? "Un archivo del proyecto ya no está donde estaba."
                : `${prompt.opened.missing.length} archivos del proyecto ya no están donde estaban.`}{" "}
              Elige la carpeta donde están ahora y VC los buscará por su nombre,
              también en sus subcarpetas.
            </p>
            <ul className="project-missing-list">
              {prompt.opened.missing.map((path) => (
                <li key={path} title={path}>
                  {fileName(path)}
                </li>
              ))}
            </ul>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={cancelPrompt}
                disabled={busy}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={file.openWithMissing}
                disabled={busy}
              >
                Abrir igualmente
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => void file.relinkMissing()}
                disabled={busy}
              >
                {busy ? (
                  <>
                    <IconLoader size={13} className="spin" /> Buscando…
                  </>
                ) : (
                  "Localizar…"
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

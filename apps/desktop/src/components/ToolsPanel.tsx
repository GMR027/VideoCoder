import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Tool, ToolsInstallNote, ToolStatus } from "../types";
import { notifyToolsChanged, useToolsStatus } from "../lib/tools";
import { IconLoader, IconWarning } from "./Icons";

/** Ajustes → Herramientas: descarga verificada de modelos y binarios. */
export function ToolsPanel() {
  const { tools, loaded, refresh } = useToolsStatus();
  const [installing, setInstalling] = useState<Tool | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<ToolsInstallNote>("tools-install-note", (event) => {
      if (!disposed) {
        setMessage(event.payload.message);
      }
    }).then((stop) => {
      if (disposed) {
        stop();
      } else {
        unlisten = stop;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const install = useCallback(
    async (tool: Tool) => {
      setInstalling(tool);
      setError(null);
      setMessage("Iniciando descarga…");
      try {
        await invoke<string>("tools_install", { tool });
        setMessage("Instalado y verificado (SHA-256).");
        refresh();
        notifyToolsChanged();
      } catch (reason) {
        setError(String(reason));
        setMessage(null);
      } finally {
        setInstalling(null);
      }
    },
    [refresh],
  );

  return (
    <div className="settings-ai tools-panel">
      {!loaded && <div className="field-note">Comprobando herramientas…</div>}
      {loaded && tools.length === 0 && (
        <div className="field-note">No hay herramientas disponibles.</div>
      )}
      {tools.map((item: ToolStatus) => (
        <div className="tools-row" key={item.tool}>
          <div className="tools-row-main">
            <div className="tools-row-title">
              <strong>{item.label}</strong>
              <span className="tools-row-version">v{item.version}</span>
              {item.installed && <span className="tools-badge">Instalado</span>}
            </div>
            <div className="tools-row-desc">{item.description}</div>
            <div className="tools-row-meta">
              {item.installed
                ? `Ruta: ${item.path ?? "instalada"}`
                : `${item.downloadMb} MB · ${item.license}`}
            </div>
          </div>
          {!item.installed && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={installing !== null}
              onClick={() => void install(item.tool)}
            >
              {installing === item.tool ? (
                <>
                  <IconLoader size={12} className="spin" /> Descargando…
                </>
              ) : (
                "Descargar"
              )}
            </button>
          )}
        </div>
      ))}
      {message && <div className="settings-encoders">{message}</div>}
      {error && (
        <div className="settings-encoders tools-error">
          <IconWarning size={13} /> {error}
        </div>
      )}
      <div className="field-note">
        Se descargan bajo demanda en la carpeta de datos de la app y se
        verifican con SHA-256. Se pueden usar sin conexión después de
        instalarlas.
      </div>
    </div>
  );
}

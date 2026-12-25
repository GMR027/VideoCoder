import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AiTool, Tool, ToolsProgress } from "../types";
import { newJobId } from "../lib/format";
import { notifyToolsChanged, useToolsStatus } from "../lib/tools";
import { IconLoader, IconWarning } from "./Icons";

type Row = {
  id: Tool | AiTool;
  ai: boolean;
  label: string;
  description: string;
  /** Licencia y versión, o nada si no se conocen. */
  origin: string;
  installed: boolean;
  outdated: boolean;
  path: string | null;
  downloadMb: number;
  diskMb: number;
};

const AI_DESCRIPTIONS: Record<AiTool, string> = {
  upscale: "Superresolución: amplía videos pequeños reconstruyendo detalle (GPU).",
  interpolate: "Fluidez: crea fotogramas intermedios hasta 60 o 120 fps (GPU).",
  nvidia:
    "Acelera las dos anteriores con TensorRT o CUDA. Necesita Python 3 con venv; los paquetes de Python se descargan con versión fijada y los modelos, además, con firma.",
};

function formatSize(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

/** Ajustes → Herramientas: descarga, actualización y desinstalación. */
export function ToolsPanel() {
  const { tools, aiTools, loaded } = useToolsStatus();
  const [job, setJob] = useState<{ id: string; tool: Row["id"] } | null>(null);
  const [progress, setProgress] = useState<ToolsProgress | null>(null);
  const [removing, setRemoving] = useState<Row["id"] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const unlisten = listen<ToolsProgress>("tools-progress", (event) =>
      setProgress(event.payload),
    );
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  const rows = useMemo<Row[]>(
    () => [
      ...tools.map((item) => ({
        ...item,
        id: item.tool,
        ai: false,
        origin: `v${item.version} · ${item.license}`,
      })),
      ...aiTools.map((item) => ({
        ...item,
        id: item.tool,
        ai: true,
        description: AI_DESCRIPTIONS[item.tool],
        origin: "",
        outdated: false,
      })),
    ],
    [aiTools, tools],
  );
  const total = rows.reduce((sum, row) => sum + row.diskMb, 0);

  const install = useCallback(async (row: Row) => {
    const id = newJobId();
    setJob({ id, tool: row.id });
    setProgress(null);
    setError(null);
    setMessage(null);
    try {
      await invoke<string>(row.ai ? "ai_install" : "tools_install", {
        jobId: id,
        tool: row.id,
      });
      setMessage(`${row.label}: listo para usar.`);
    } catch (reason) {
      const text = String(reason);
      if (text.includes("cancelada")) {
        setMessage("Instalación cancelada.");
      } else {
        setError(text);
      }
    } finally {
      setJob(null);
      setProgress(null);
      notifyToolsChanged();
    }
  }, []);

  const cancel = useCallback(() => {
    if (job) {
      void invoke("cancel_encode", { jobId: job.id });
    }
  }, [job]);

  const uninstall = useCallback(async (row: Row) => {
    setRemoving(null);
    setError(null);
    setMessage(null);
    try {
      await invoke(row.ai ? "ai_uninstall" : "tools_uninstall", { tool: row.id });
      setMessage(`${row.label}: desinstalado.`);
    } catch (reason) {
      setError(String(reason));
    } finally {
      notifyToolsChanged();
    }
  }, []);

  return (
    <div className="settings-ai tools-panel">
      {!loaded && <div className="field-note">Comprobando herramientas…</div>}
      {loaded && rows.length === 0 && (
        <div className="field-note">No hay herramientas disponibles.</div>
      )}
      {rows.map((row) => {
        const active = job?.tool === row.id;
        const current = active && progress?.tool === row.id ? progress : null;
        const percent =
          current?.progress != null ? Math.round(current.progress * 100) : null;
        return (
          <div className="tools-row" key={row.id}>
            <div className="tools-row-main">
              <div className="tools-row-title">
                <strong>{row.label}</strong>
                {row.installed && <span className="tools-badge">Instalado</span>}
                {row.outdated && (
                  <span className="tools-badge">Versión anterior</span>
                )}
              </div>
              <div className="tools-row-desc">{row.description}</div>
              {active ? (
                <>
                  <div className="tools-row-meta">
                    {current?.message ?? "Preparando…"}
                    {percent != null && ` ${percent} %`}
                  </div>
                  <progress
                    className="tools-progress"
                    max={1}
                    value={current?.progress ?? undefined}
                    aria-label={`Descarga de ${row.label}`}
                  />
                </>
              ) : (
                <div className="tools-row-meta" title={row.path ?? undefined}>
                  {[
                    row.diskMb > 0
                      ? `Ocupa ${formatSize(row.diskMb)}`
                      : row.installed
                        ? `Del sistema: ${row.path}`
                        : `Descarga: ${formatSize(row.downloadMb)}`,
                    row.origin,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              )}
            </div>
            <div className="tools-row-actions">
              {active ? (
                <button type="button" className="secondary-button compact" onClick={cancel}>
                  <IconLoader size={12} className="spin" /> Cancelar
                </button>
              ) : removing === row.id ? (
                <>
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={() => setRemoving(null)}
                  >
                    No
                  </button>
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={() => void uninstall(row)}
                  >
                    Sí, desinstalar
                  </button>
                </>
              ) : (
                <>
                  {!row.installed && (
                    <button
                      type="button"
                      className="secondary-button compact"
                      disabled={job !== null}
                      onClick={() => void install(row)}
                    >
                      {row.outdated ? "Actualizar" : "Descargar"}
                    </button>
                  )}
                  {row.diskMb > 0 && (
                    <button
                      type="button"
                      className="secondary-button compact"
                      disabled={job !== null}
                      onClick={() => setRemoving(row.id)}
                    >
                      Desinstalar
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
      {message && <div className="settings-encoders">{message}</div>}
      {error && (
        <div className="settings-encoders tools-error">
          <IconWarning size={13} /> {error}
        </div>
      )}
      <div className="field-note">
        {total > 0 && `En total ocupan ${formatSize(Math.round(total * 10) / 10)}. `}
        Se descargan bajo demanda en la carpeta de datos de la app y funcionan
        sin conexión después de instalarlas.
      </div>
    </div>
  );
}

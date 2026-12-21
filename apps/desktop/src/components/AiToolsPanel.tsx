import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AiTool, AiToolStatus, EnhanceOptions } from "../types";

type Props = {
  enhance: EnhanceOptions;
  onChange: (enhance: EnhanceOptions) => void;
};

/** IA local: estado y descarga de Real-ESRGAN y RIFE, y sus opciones. */
export function AiToolsPanel({ enhance, onChange }: Props) {
  const [tools, setTools] = useState<AiToolStatus[]>([]);
  const [installing, setInstalling] = useState<AiTool | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(() => {
    invoke<AiToolStatus[]>("ai_tools_status")
      .then(setTools)
      .catch(() => setTools([]));
  }, []);

  useEffect(() => {
    refresh();
    const unlisten = listen<{ tool: AiTool; message: string }>(
      "ai-install-note",
      (event) => setMessage(event.payload.message),
    );
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, [refresh]);

  const install = async (tool: AiTool) => {
    setInstalling(tool);
    setMessage(null);
    try {
      await invoke<string>("ai_install", { tool });
      setMessage("Instalado y verificado.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setInstalling(null);
      refresh();
    }
  };

  const status = (tool: AiTool) => tools.find((item) => item.tool === tool);
  const upscale = status("upscale");
  const interpolate = status("interpolate");
  // Solo aparece con GPU NVIDIA: TensorRT/CUDA, más rápido que Vulkan.
  const nvidia = status("nvidia");
  const nvidiaReady = nvidia?.installed ?? false;

  return (
    <div className="field">
      <div className="field-label">IA local (GPU)</div>
      {[upscale, interpolate, nvidia].map(
        (item) =>
          item && (
            <div className="field-row" key={item.tool}>
              <span>
                {item.label}
                {item.installed ? " · instalado" : ` · ${item.downloadMb} MB`}
              </span>
              {!item.installed && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={installing !== null}
                  onClick={() => void install(item.tool)}
                >
                  {installing === item.tool ? "Descargando…" : "Descargar"}
                </button>
              )}
            </div>
          ),
      )}
      {message && <div className="settings-encoders">{message}</div>}
      {nvidia && (
        <div className="settings-encoders">
          {nvidiaReady
            ? "GPU NVIDIA: la IA usa TensorRT (o CUDA) en memoria; la primera vez prepara el motor y tarda unos minutos más."
            : "GPU NVIDIA detectada: la aceleración TensorRT/CUDA es varias veces más rápida que Vulkan. Necesita Python 3 con venv y unos 3 GB."}
        </div>
      )}
      <label className="field-row">
        <input
          type="checkbox"
          checked={enhance.upscaleAi ?? false}
          disabled={!upscale?.installed && !nvidiaReady}
          onChange={(event) =>
            onChange({ ...enhance, upscaleAi: event.target.checked })
          }
        />
        <span>
          Superresolución con IA cuando la fuente es menor que el destino (p. ej.
          720p → 1080p), también al exportar desde el Editor. Lenta: usa la GPU
          fotograma a fotograma.
        </span>
      </label>
      <label className="field-row">
        <span>Fluidez (interpolación con IA)</span>
        <select
          value={enhance.fpsTarget ?? ""}
          disabled={!interpolate?.installed && !nvidiaReady}
          onChange={(event) =>
            onChange({
              ...enhance,
              fpsTarget: event.target.value ? Number(event.target.value) : null,
            })
          }
        >
          <option value="">Original</option>
          <option value="60">60 fps</option>
          <option value="120">120 fps</option>
        </select>
      </label>
      {(enhance.fpsTarget ?? 0) > 60 && (
        <div className="settings-encoders">
          YouTube, Instagram, TikTok, Facebook y WhatsApp publican como máximo
          a 60 fps: reducirán los 120 fps al subirlo. Útil para archivo, TV o
          monitores de alta frecuencia.
        </div>
      )}
      <div className="settings-encoders">
        En el Editor la IA se aplica a la composición ya montada, en 8 bits; no
        se usa en exportaciones de 10 bits.
      </div>
    </div>
  );
}

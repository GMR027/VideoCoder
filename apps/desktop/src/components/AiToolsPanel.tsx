import type { EnhanceOptions } from "../types";
import { useToolsStatus } from "../lib/tools";

type Props = {
  enhance: EnhanceOptions;
  onChange: (enhance: EnhanceOptions) => void;
};

/** Opciones de la IA local. Los modelos se descargan en Herramientas. */
export function AiToolsPanel({ enhance, onChange }: Props) {
  const { loaded, aiStatusFor } = useToolsStatus();
  const upscale = aiStatusFor("upscale");
  const interpolate = aiStatusFor("interpolate");
  // Solo aparece con GPU NVIDIA: TensorRT/CUDA, más rápido que Vulkan.
  const nvidia = aiStatusFor("nvidia");
  const nvidiaReady = nvidia?.installed ?? false;
  const missing = !nvidiaReady && (!upscale?.installed || !interpolate?.installed);

  return (
    <div className="settings-ai">
      {loaded && missing && (
        <div className="settings-encoders">
          Las opciones desactivadas necesitan su modelo: descárgalo en
          Herramientas.
        </div>
      )}
      {nvidia && (
        <div className="settings-encoders">
          {nvidiaReady
            ? "GPU NVIDIA: la IA usa TensorRT (o CUDA) en memoria; la primera vez prepara el motor y tarda unos minutos más."
            : "GPU NVIDIA detectada: la aceleración TensorRT/CUDA es varias veces más rápida que Vulkan. Descárgala en Herramientas (unos 3 GB)."}
        </div>
      )}
      <label className="settings-check">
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

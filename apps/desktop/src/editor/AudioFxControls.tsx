import type { EditorAudioEqPreset, EditorAudioFx } from "./types";
import { audioFxPreset, defaultAudioFx } from "./project";
import { useToolsStatus } from "../lib/tools";

type Props = {
  fx: EditorAudioFx;
  onChange: (fx: EditorAudioFx) => void;
  hideNote?: boolean;
};

function sameFx(left: EditorAudioFx, right: EditorAudioFx): boolean {
  return (
    Math.abs(left.highpassHz - right.highpassHz) < 0.01 &&
    Math.abs(left.denoiseDb - right.denoiseDb) < 0.01 &&
    Boolean(left.denoiseNeural) === Boolean(right.denoiseNeural) &&
    left.compressor === right.compressor &&
    left.eqPreset === right.eqPreset &&
    left.deesser === right.deesser &&
    Math.abs(left.gateThresholdDb - right.gateThresholdDb) < 0.01
  );
}

export function AudioFxControls({ fx, onChange, hideNote }: Props) {
  const { rnnoiseInstalled } = useToolsStatus();
  const voicePreset = {
    ...audioFxPreset("voice"),
    voiceLeveling: fx.voiceLeveling ?? "off",
  };
  const ambientPreset = {
    ...audioFxPreset("ambient"),
    voiceLeveling: fx.voiceLeveling ?? "off",
  };
  const nonePreset = {
    ...defaultAudioFx(),
    voiceLeveling: fx.voiceLeveling ?? "off",
  };

  return (
    <div className="audio-fx-controls">
      <div className="audio-fx-presets">
        <button
          type="button"
          className={`timeline-chip-button ${
            sameFx(fx, nonePreset) ? "is-active" : ""
          }`}
          onClick={() => onChange(nonePreset)}
        >
          Sin cambios
        </button>
        <button
          type="button"
          className={`timeline-chip-button ${
            sameFx(fx, voicePreset) ? "is-active" : ""
          }`}
          onClick={() => onChange(voicePreset)}
        >
          Voz limpia
        </button>
        <button
          type="button"
          className={`timeline-chip-button ${
            sameFx(fx, ambientPreset) ? "is-active" : ""
          }`}
          onClick={() => onChange(ambientPreset)}
        >
          Ambiente
        </button>
      </div>

      <label className="field-row">
        <span>Pasa-altos</span>
        <span className="field-with-unit">
          <input
            type="number"
            min={0}
            max={400}
            step={10}
            value={Math.round(fx.highpassHz)}
            onChange={(event) =>
              onChange({
                ...fx,
                highpassHz: Math.max(
                  0,
                  Math.min(400, Number(event.target.value) || 0),
                ),
              })
            }
          />
          <em>Hz</em>
        </span>
      </label>
      <label className="field-row">
        <span>Reducir ruido</span>
        <span className="field-with-unit">
          <input
            type="number"
            min={0}
            max={30}
            step={1}
            value={Math.round(fx.denoiseDb)}
            onChange={(event) =>
              onChange({
                ...fx,
                denoiseDb: Math.max(
                  0,
                  Math.min(30, Number(event.target.value) || 0),
                ),
              })
            }
          />
          <em>dB</em>
        </span>
      </label>
      <label
        className="field-check"
        title={
          rnnoiseInstalled
            ? "Limpieza de ruido con red neuronal (RNNoise)"
            : "Instala el modelo de voz en Ajustes → Herramientas"
        }
      >
        <input
          type="checkbox"
          checked={Boolean(fx.denoiseNeural)}
          disabled={!rnnoiseInstalled && !fx.denoiseNeural}
          onChange={(event) =>
            onChange({ ...fx, denoiseNeural: event.target.checked })
          }
        />
        <span>
          Reducción de ruido con IA (RNNoise)
          {!rnnoiseInstalled && (
            <em className="field-inline-hint">
              {" "}
              · requiere modelo en Ajustes → Herramientas
            </em>
          )}
        </span>
      </label>
      <label className="field-check">
        <input
          type="checkbox"
          checked={fx.compressor}
          onChange={(event) =>
            onChange({ ...fx, compressor: event.target.checked })
          }
        />
        <span>Compresor de voz</span>
      </label>
      <label className="field-row">
        <span>Ecualización</span>
        <select
          value={fx.eqPreset}
          onChange={(event) =>
            onChange({
              ...fx,
              eqPreset: event.target.value as EditorAudioEqPreset,
            })
          }
        >
          <option value="flat">Sin EQ</option>
          <option value="voice">Voz</option>
          <option value="warm">Cálida</option>
          <option value="bright">Brillante</option>
        </select>
      </label>
      <label className="field-check">
        <input
          type="checkbox"
          checked={fx.deesser}
          onChange={(event) =>
            onChange({ ...fx, deesser: event.target.checked })
          }
        />
        <span>De-esser</span>
      </label>
      <label className="field-check">
        <input
          type="checkbox"
          checked={fx.gateThresholdDb < -1}
          onChange={(event) =>
            onChange({
              ...fx,
              gateThresholdDb: event.target.checked ? -45 : 0,
            })
          }
        />
        <span>Puerta de ruido</span>
      </label>
      {fx.gateThresholdDb < -1 && (
        <label className="field-row">
          <span>Umbral de puerta</span>
          <span className="field-with-unit">
            <input
              type="number"
              min={-60}
              max={-15}
              step={1}
              value={Math.round(fx.gateThresholdDb)}
              onChange={(event) =>
                onChange({
                  ...fx,
                  gateThresholdDb: Math.max(
                    -60,
                    Math.min(-15, Number(event.target.value) || -45),
                  ),
                })
              }
            />
            <em>dBFS</em>
          </span>
        </label>
      )}
      {!hideNote && (
        <div className="field-note">
          Los efectos se aplican al exportar. Usa “Con efectos” abajo para
          comparar un fragmento renderizado.
        </div>
      )}
    </div>
  );
}

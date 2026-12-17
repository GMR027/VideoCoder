import type { EditorAudioEqPreset, EditorAudioFx } from "./types";
import { audioFxPreset, defaultAudioFx } from "./project";

type Props = {
  fx: EditorAudioFx;
  onChange: (fx: EditorAudioFx) => void;
  hideNote?: boolean;
};

function sameFx(left: EditorAudioFx, right: EditorAudioFx): boolean {
  return (
    Math.abs(left.highpassHz - right.highpassHz) < 0.01 &&
    Math.abs(left.denoiseDb - right.denoiseDb) < 0.01 &&
    left.compressor === right.compressor &&
    left.eqPreset === right.eqPreset
  );
}

export function AudioFxControls({ fx, onChange, hideNote }: Props) {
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
      {!hideNote && (
        <div className="field-note">
          Los efectos se aplican al exportar. Usa “Con efectos” abajo para
          comparar un fragmento renderizado.
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { VoiceLevelAnalysis, VoiceLevelPreset } from "../types";
import type { EditorAudioFx } from "./types";
import { IconLoader, IconVolume, IconWarning } from "../components/Icons";

type Props = {
  fx: EditorAudioFx;
  onChange: (fx: EditorAudioFx) => void;
  path?: string;
  startSec?: number;
  durationSec?: number;
  hideNote?: boolean;
};

const presetOptions: Array<{ value: VoiceLevelPreset; label: string }> = [
  { value: "off", label: "Desactivado" },
  { value: "soft", label: "Suave" },
  { value: "balanced", label: "Equilibrado" },
  { value: "strong", label: "Fuerte" },
  { value: "music", label: "Música / ambiente" },
];

export function VoiceLevelControls({
  fx,
  onChange,
  path,
  startSec = 0,
  durationSec = 0,
  hideNote,
}: Props) {
  const [analysis, setAnalysis] = useState<VoiceLevelAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preset = fx.voiceLeveling ?? "off";
  const options = presetOptions.some((option) => option.value === preset)
    ? presetOptions
    : [...presetOptions, { value: preset, label: voiceLevelLabel(preset) }];
  const canAnalyze = Boolean(path && durationSec > 0);

  useEffect(() => {
    setAnalysis(null);
    setError(null);
  }, [path, startSec, durationSec]);

  const analyze = async () => {
    if (!path || durationSec <= 0 || analyzing) {
      return;
    }
    setAnalyzing(true);
    setError(null);
    try {
      const result = await invoke<VoiceLevelAnalysis>("analyze_voice_level", {
        path,
        startSec: Math.max(0, startSec),
        durationSec,
      });
      setAnalysis(result);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setAnalyzing(false);
    }
  };

  const recommended = analysis?.suggestedPreset ?? "off";
  const canApplyRecommended =
    recommended !== "off" &&
    recommended !== "auto" &&
    recommended !== "normalize";
  const recommendedLabel =
    recommended === "normalize"
      ? "Solo normalizar (usa Normalizar loudness al exportar)"
      : voiceLevelLabel(recommended);

  return (
    <div className="voice-level-controls">
      <label className="field-row">
        <span>Preset</span>
        <select
          value={preset}
          onChange={(event) =>
            onChange({
              ...fx,
              voiceLeveling: event.target.value as VoiceLevelPreset,
            })
          }
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {canAnalyze && (
        <div className="voice-level-analysis">
          <button
            type="button"
            className="secondary-button compact"
            disabled={analyzing}
            onClick={() => void analyze()}
          >
            {analyzing ? (
              <IconLoader size={12} className="spin" />
            ) : (
              <IconVolume size={12} />
            )}
            {analyzing ? "Analizando voz…" : "Analizar voz"}
          </button>
          {error && (
            <div className="audio-level-note is-warning">
              <IconWarning size={12} /> {error}
            </div>
          )}
          {analysis && (
            <div className="voice-level-result">
              <div className="field-note">
                Variación:{" "}
                <strong>{analysis.variationLu.toFixed(1)} LU</strong> ·
                Recomendado:{" "}
                <strong>{recommendedLabel}</strong>
              </div>
              <div className="field-note">
                Voz {Math.round(analysis.speechRatio * 100)}% · ruido{" "}
                {analysis.noiseFloorDbfs.toFixed(1)} dBFS
                {analysis.clippedSamples > 0
                  ? ` · ${analysis.clippedSamples} muestras con clipping`
                  : ""}
              </div>
              {canApplyRecommended && recommended !== preset && (
                <button
                  type="button"
                  className="timeline-chip-button"
                  onClick={() =>
                    onChange({
                      ...fx,
                      voiceLeveling: recommended as VoiceLevelPreset,
                    })
                  }
                >
                  Usar {voiceLevelLabel(recommended)}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {!hideNote && (
        <div className="field-note">
          Reduce las diferencias de volumen entre frases y también nivela la
          música del clip. Se aplica al exportar; usa “Con efectos” en la
          pestaña Efectos para comparar un fragmento.
        </div>
      )}
    </div>
  );
}

function voiceLevelLabel(preset: VoiceLevelPreset): string {
  switch (preset) {
    case "normalize":
      return "Solo normalizar";
    case "soft":
      return "Suave";
    case "balanced":
      return "Equilibrado";
    case "strong":
      return "Fuerte";
    case "music":
      return "Música/ambiente";
    case "auto":
      return "Automático";
    default:
      return "Desactivado";
  }
}

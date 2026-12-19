import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  EncoderCatalog,
  StabilizationAnalysis,
  StabilizationCrop,
  StabilizationInterpolation,
  StabilizationSettings,
} from "../types";
import {
  STABILIZATION_CROP_LABELS,
  STABILIZATION_CROP_VALUES,
  STABILIZATION_INTERPOLATION_LABELS,
  STABILIZATION_INTERPOLATION_VALUES,
  STABILIZATION_PRESETS,
  defaultStabilization,
  normalizeStabilization,
  resolveStabilization,
  stabilizationPresetLabel,
} from "../lib/stabilization";
import { IconLoader, IconSpark, IconWarning } from "./Icons";

type AnalyzeRequest = {
  path: string;
  startSec: number;
  durationSec: number;
};

type Props = {
  value: StabilizationSettings;
  onChange: (next: StabilizationSettings) => void;
  catalog: EncoderCatalog | null;
  disabled?: boolean;
  analyzeRequest?: AnalyzeRequest | null;
  showAdvanced?: boolean;
  compact?: boolean;
  className?: string;
};

export function StabilizationControls({
  value,
  onChange,
  catalog,
  disabled = false,
  analyzeRequest = null,
  showAdvanced = true,
  compact = false,
  className = "",
}: Props) {
  const settings = normalizeStabilization(value ?? defaultStabilization());
  const resolved = resolveStabilization(settings);
  const hasVidstab = Boolean(catalog?.hasVidstab);
  const hasDeshake = Boolean(catalog?.hasDeshake);
  const supportKnown = Boolean(catalog);
  const engineAvailable = hasVidstab || hasDeshake;
  const engineUnavailable = supportKnown && !engineAvailable;
  const controlsDisabled = disabled || engineUnavailable;
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<StabilizationAnalysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const analyzeKey = analyzeRequest
    ? `${analyzeRequest.path}:${analyzeRequest.startSec.toFixed(3)}:${analyzeRequest.durationSec.toFixed(3)}`
    : "";

  useEffect(() => {
    setAnalysis(null);
    setAnalysisError(null);
    setAnalyzing(false);
  }, [analyzeKey]);

  const patch = (next: Partial<StabilizationSettings>) => {
    onChange(normalizeStabilization({ ...settings, ...next }));
  };

  const resetAdvanced = () => {
    patch({
      smoothing: null,
      zoom: null,
      crop: null,
      maxShift: null,
      maxAngle: null,
      interpolation: null,
      tripod: null,
    });
  };

  const runAnalyze = async () => {
    if (!analyzeRequest || analyzing || !hasVidstab) {
      return;
    }
    setAnalyzing(true);
    setAnalysisError(null);
    try {
      const result = await invoke<StabilizationAnalysis>(
        "analyze_stabilization",
        {
          path: analyzeRequest.path,
          startSec: analyzeRequest.startSec,
          durationSec: analyzeRequest.durationSec,
        },
      );
      setAnalysis(result);
    } catch (error) {
      setAnalysis(null);
      setAnalysisError(String(error));
    } finally {
      setAnalyzing(false);
    }
  };

  const applySuggested = () => {
    if (!analysis) {
      return;
    }
    onChange({
      ...defaultStabilization(),
      preset: analysis.suggestedPreset,
    });
  };

  const shakeTone =
    !analysis || analysis.shakeScore <= 0.01
      ? "is-stable"
      : analysis.shakeScore >= 60
        ? "is-high"
        : "is-medium";

  const engineLabel = hasVidstab
    ? "vidstab · 2 pasadas (CPU)"
    : hasDeshake
      ? "deshake · 1 pasada (CPU)"
      : supportKnown
        ? "no disponible en este FFmpeg"
        : "detectando…";

  return (
    <div
      className={`stab-controls ${compact ? "is-compact" : ""} ${className}`.trim()}
    >
      <div className="stab-preset-row">
        <label className="stab-preset-field">
          <span className="stab-label">Modo</span>
          <select
            value={settings.preset}
            disabled={disabled}
            onChange={(event) =>
              patch({
                preset: event.target.value as StabilizationSettings["preset"],
              })
            }
            title={STABILIZATION_PRESETS.find(
              (entry) => entry.value === settings.preset,
            )?.description}
          >
            {STABILIZATION_PRESETS.map((entry) => (
              <option
                key={entry.value}
                value={entry.value}
                disabled={engineUnavailable && entry.value !== "off"}
              >
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        {analyzeRequest && (
          <button
            type="button"
            className="secondary-button compact stab-analyze-button"
            onClick={() => void runAnalyze()}
            disabled={disabled || analyzing || !hasVidstab}
            title={
              hasVidstab
                ? "Mide la vibración del clip sin modificar el archivo y sugiere un preset"
                : "Analizar vibración necesita un FFmpeg con vidstab (libvidstab)"
            }
          >
            {analyzing ? (
              <IconLoader size={13} className="spin" />
            ) : (
              <IconSpark size={13} />
            )}
            {analyzing ? "Analizando…" : "Analizar vibración"}
          </button>
        )}
      </div>

      <div className="stab-engine-row">
        <span className="stab-engine-chip">{engineLabel}</span>
        {hasVidstab && (
          <span className="stab-engine-note">
            Análisis y filtro en CPU; la codificación sigue en GPU.
          </span>
        )}
      </div>

      {supportKnown && !engineAvailable && (
        <div className="stab-warning">
          <IconWarning size={13} />
          <span>
            Este FFmpeg no incluye <code>vidstabdetect</code>/
            <code>vidstabtransform</code> ni <code>deshake</code>. Instala un
            FFmpeg con <code>libvidstab</code> para estabilizar.
          </span>
        </div>
      )}

      {analyzeRequest && !hasVidstab && supportKnown && (
        <div className="stab-note">
          Sin <code>libvidstab</code> se usará <code>deshake</code> en una
          pasada y no hay análisis de vibración.
        </div>
      )}

      {analysis && (
        <div className={`stab-analysis ${shakeTone}`}>
          <div className="stab-analysis-head">
            <span>
              Vibración medida:{" "}
              <strong>
                {analysis.jitterPx.toFixed(2)} px/fotograma
              </strong>{" "}
              <em>(equivalente 1080p)</em>
            </span>
            <span className="stab-analysis-score">
              {Math.round(analysis.shakeScore)}/100
            </span>
          </div>
          <div className="stab-analysis-meta">
            {analysis.framesAnalyzed} fotogramas · movimiento medio{" "}
            {analysis.meanMotionPx.toFixed(2)} px · pico{" "}
            {analysis.peakMotionPx.toFixed(2)} px
          </div>
          <div className="stab-analysis-actions">
            <span>
              Sugerencia:{" "}
              <strong>
                {stabilizationPresetLabel(analysis.suggestedPreset)}
              </strong>
            </span>
            {settings.preset !== analysis.suggestedPreset && (
              <button
                type="button"
                className="secondary-button compact"
                onClick={applySuggested}
                disabled={disabled}
              >
                Usar {stabilizationPresetLabel(analysis.suggestedPreset)}
              </button>
            )}
          </div>
        </div>
      )}

      {analysisError && (
        <div className="stab-warning">
          <IconWarning size={13} />
          <span>{analysisError}</span>
        </div>
      )}

      {settings.preset !== "off" && showAdvanced && (
        <details className="stab-advanced">
          <summary>Ajustes avanzados</summary>
          <div className="stab-advanced-grid">
            <label className="stab-field">
              <span className="stab-field-head">
                <span>Suavizado</span>
                <em>{Math.round(resolved.smoothing)} fotogramas</em>
              </span>
              <input
                type="range"
                min={0}
                max={60}
                step={1}
                value={Math.min(60, Math.max(0, resolved.smoothing))}
                disabled={controlsDisabled}
                onChange={(event) =>
                  patch({ smoothing: Number(event.target.value) })
                }
              />
            </label>
            <label className="stab-field">
              <span className="stab-field-head">
                <span>Zoom extra</span>
                <em>{resolved.zoom.toFixed(1)} %</em>
              </span>
              <input
                type="range"
                min={-10}
                max={20}
                step={0.5}
                value={Math.min(20, Math.max(-10, resolved.zoom))}
                disabled={controlsDisabled}
                onChange={(event) =>
                  patch({ zoom: Number(event.target.value) })
                }
              />
            </label>
            <label className="stab-field">
              <span className="stab-field-head">
                <span>Recorte de bordes</span>
              </span>
              <select
                value={resolved.crop}
                disabled={controlsDisabled}
                onChange={(event) =>
                  patch({
                    crop: event.target.value as StabilizationCrop,
                  })
                }
              >
                {STABILIZATION_CROP_VALUES.map((entry) => (
                  <option key={entry} value={entry}>
                    {STABILIZATION_CROP_LABELS[entry]}
                  </option>
                ))}
              </select>
            </label>
            <label className="stab-field">
              <span className="stab-field-head">
                <span>Desplazamiento máx.</span>
                <em>
                  {resolved.maxShift < 0
                    ? "sin límite"
                    : `${resolved.maxShift} px`}
                </em>
              </span>
              <input
                type="range"
                min={-1}
                max={200}
                step={1}
                value={Math.min(200, Math.max(-1, resolved.maxShift))}
                disabled={controlsDisabled}
                onChange={(event) =>
                  patch({ maxShift: Number(event.target.value) })
                }
              />
            </label>
            <label className="stab-field">
              <span className="stab-field-head">
                <span>Ángulo máximo</span>
                <em>
                  {resolved.maxAngle < 0
                    ? "sin límite"
                    : `${resolved.maxAngle.toFixed(2)} rad`}
                </em>
              </span>
              <input
                type="range"
                min={-1}
                max={0.5}
                step={0.05}
                value={Math.min(0.5, Math.max(-1, resolved.maxAngle))}
                disabled={controlsDisabled}
                onChange={(event) =>
                  patch({ maxAngle: Number(event.target.value) })
                }
              />
            </label>
            <label className="stab-field">
              <span className="stab-field-head">
                <span>Interpolación</span>
              </span>
              <select
                value={resolved.interpolation}
                disabled={controlsDisabled}
                onChange={(event) =>
                  patch({
                    interpolation: event.target
                      .value as StabilizationInterpolation,
                  })
                }
              >
                {STABILIZATION_INTERPOLATION_VALUES.map((entry) => (
                  <option key={entry} value={entry}>
                    {STABILIZATION_INTERPOLATION_LABELS[entry]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="stab-advanced-footer">
            <label className="stab-check">
              <input
                type="checkbox"
                checked={resolved.tripod}
                disabled={controlsDisabled}
                onChange={(event) =>
                  patch({ tripod: event.target.checked })
                }
              />
              <span>
                Modo trípode (bloquea el encuadre a la referencia; ignora
                paneos)
              </span>
            </label>
            <button
              type="button"
              className="link-button"
              onClick={resetAdvanced}
              disabled={controlsDisabled}
            >
              Restablecer al preset
            </button>
          </div>
        </details>
      )}

      {settings.preset !== "off" && (
        <div className="stab-note">
          Recorta o zoomea ligeramente el encuadre para ocultar bordes. El
          filtro se aplica al exportar; la vista previa no cambia. El análisis
          queda en caché por archivo y rango.
        </div>
      )}
    </div>
  );
}

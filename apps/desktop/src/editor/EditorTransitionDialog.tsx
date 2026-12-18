import { useState } from "react";
import type {
  EditorClip,
  EditorTransition,
  EditorTransitionType,
} from "./types";
import {
  MAX_TRANSITION_SEC,
  MIN_TRANSITION_SEC,
  TRANSITION_OPTIONS,
  clipDuration,
  transitionLabel,
} from "./project";
import { formatTimecode } from "../lib/format";
import { IconLayers, IconScissors, IconX } from "../components/Icons";

type Props = {
  clip: EditorClip;
  previous: EditorClip;
  transition: EditorTransition | null;
  trackClipCount: number;
  onApply: (type: EditorTransitionType, durationSec: number) => void;
  onApplyAll: (type: EditorTransitionType, durationSec: number) => void;
  onRemove: () => void;
  onClose: () => void;
};

export function EditorTransitionDialog({
  clip,
  previous,
  transition,
  trackClipCount,
  onApply,
  onApplyAll,
  onRemove,
  onClose,
}: Props) {
  const maxDuration = Math.max(
    MIN_TRANSITION_SEC,
    Math.min(
      MAX_TRANSITION_SEC,
      clipDuration(previous),
      clipDuration(clip),
    ),
  );
  const [type, setType] = useState<EditorTransitionType>(
    transition?.type ?? "fade",
  );
  const [duration, setDuration] = useState(
    Math.min(
      maxDuration,
      Math.max(MIN_TRANSITION_SEC, transition?.durationSec ?? 0.5),
    ),
  );

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="modal editor-transition-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Transición"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconScissors size={17} />
            </span>
            <span className="modal-title">
              Transición · {transitionLabel(type)}
            </span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar transición"
          >
            <IconX size={17} />
          </button>
        </div>

        <p className="editor-transition-intro">
          Se aplicará entre el clip anterior y este. Los clips se solaparán{" "}
          {formatTimecode(duration, 2)} al aplicar.
        </p>

        <div className="editor-transition-grid">
          {TRANSITION_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`editor-transition-option ${
                type === option.value ? "is-selected" : ""
              }`}
              onClick={() => setType(option.value)}
              aria-pressed={type === option.value}
            >
              <span className="editor-transition-thumb" data-kind={option.value}>
                <span className="editor-transition-thumb-a" />
                <span className="editor-transition-thumb-b" />
              </span>
              <span className="editor-transition-name">{option.label}</span>
              <span className="editor-transition-desc">
                {option.description}
              </span>
            </button>
          ))}
        </div>

        <div className="field">
          <div className="field-label">Duración</div>
          <div className="editor-transition-duration">
            <input
              type="range"
              min={MIN_TRANSITION_SEC}
              max={maxDuration}
              step={0.05}
              value={duration}
              onChange={(event) => setDuration(Number(event.target.value))}
            />
            <span className="field-with-unit">
              <input
                type="number"
                min={MIN_TRANSITION_SEC}
                max={maxDuration}
                step={0.1}
                value={Number(duration.toFixed(2))}
                onChange={(event) =>
                  setDuration(
                    Math.max(
                      MIN_TRANSITION_SEC,
                      Math.min(
                        maxDuration,
                        Number(event.target.value) || MIN_TRANSITION_SEC,
                      ),
                    ),
                  )
                }
              />
              <em>s</em>
            </span>
          </div>
          <div className="editor-transition-presets">
            {[0.3, 0.5, 1, 2, 5, 10]
              .filter((value) => value <= maxDuration + 0.001)
              .map((value) => (
                <button
                  type="button"
                  key={value}
                  className={`timeline-chip-button ${
                    Math.abs(duration - value) < 0.02 ? "is-active" : ""
                  }`}
                  onClick={() => setDuration(value)}
                >
                  {value} s
                </button>
              ))}
          </div>
          <div className="field-note">
            Máximo para estos clips: {formatTimecode(maxDuration, 2)}. La
            duración real también depende del solape disponible. Al aplicar a
            toda la pista, cada corte ajusta la duración a su solape.
          </div>
        </div>

        <div className="modal-actions editor-transition-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancelar
          </button>
          {transition && (
            <button
              type="button"
              className="secondary-button is-danger"
              onClick={onRemove}
            >
              Quitar
            </button>
          )}
          <button
            type="button"
            className="secondary-button editor-transition-all-button"
            onClick={() => onApplyAll(type, duration)}
            disabled={trackClipCount < 2}
            title="Aplica este tipo y duración a todos los cortes de la pista"
          >
            <IconLayers size={14} /> Aplicar a toda la pista
          </button>
          <button
            type="button"
            className="primary-button small"
            onClick={() => onApply(type, duration)}
          >
            Aplicar transición
          </button>
        </div>

        <div className="modal-foot">
          La transición afecta al video y al audio del corte.
        </div>
      </div>
    </div>
  );
}

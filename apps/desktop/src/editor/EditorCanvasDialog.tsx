import { useState } from "react";
import type { EditorAsset, EditorCanvas } from "./types";
import { autoCanvasForAsset } from "./project";
import {
  IconLayers,
  IconLock,
  IconUnlock,
  IconWarning,
  IconX,
} from "../components/Icons";

type Props = {
  canvas: EditorCanvas;
  sourceAsset: EditorAsset | null;
  onApply: (canvas: EditorCanvas) => void;
  onClose: () => void;
};

const FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

const CANVAS_PRESETS = [
  { label: "1080p", width: 1920, height: 1080 },
  { label: "1080p vertical", width: 1080, height: 1920 },
  { label: "1440p", width: 2560, height: 1440 },
  { label: "4K UHD", width: 3840, height: 2160 },
  { label: "4K vertical", width: 2160, height: 3840 },
  { label: "Cuadrado", width: 1080, height: 1080 },
];

function even(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

function clampFps(value: number): number {
  return Math.max(1, Math.min(120, Math.round(value * 1000) / 1000));
}

export function EditorCanvasDialog({
  canvas,
  sourceAsset,
  onApply,
  onClose,
}: Props) {
  const [width, setWidth] = useState(canvas.width);
  const [height, setHeight] = useState(canvas.height);
  const [fpsChoice, setFpsChoice] = useState(
    FPS_OPTIONS.includes(canvas.fps) ? String(canvas.fps) : "custom",
  );
  const [customFps, setCustomFps] = useState(String(canvas.fps));
  const [auto, setAuto] = useState(canvas.auto);
  const [lockAspect, setLockAspect] = useState(true);
  const [aspectRatio, setAspectRatio] = useState(
    canvas.width / canvas.height,
  );
  const [sourceApplied, setSourceApplied] = useState(false);

  const fps =
    fpsChoice === "custom" ? Number(customFps) || canvas.fps : Number(fpsChoice);
  const sourceFps =
    sourceAsset?.kind === "video" && sourceAsset.fps > 0
      ? sourceAsset.fps
      : null;
  const upscaling =
    Boolean(sourceAsset) &&
    (width > sourceAsset!.width || height > sourceAsset!.height);
  const sourceAspect = sourceAsset
    ? sourceAsset.width / sourceAsset.height
    : null;
  const aspectChanges =
    sourceAspect != null &&
    Math.abs(width / height - sourceAspect) > 0.005;
  const heavy =
    width * height > 3840 * 2160 || fps > 60;

  const markManual = () => {
    if (auto) {
      setAuto(false);
      setSourceApplied(false);
    }
  };

  const changeWidth = (value: number) => {
    if (!Number.isFinite(value)) {
      return;
    }
    markManual();
    const next = Math.min(3840, Math.max(0, Math.round(value)));
    setWidth(next);
    if (lockAspect) {
      setHeight(
        Math.min(3840, Math.max(0, Math.round(next / aspectRatio))),
      );
    }
  };

  const changeHeight = (value: number) => {
    if (!Number.isFinite(value)) {
      return;
    }
    markManual();
    const next = Math.min(3840, Math.max(0, Math.round(value)));
    setHeight(next);
    if (lockAspect) {
      setWidth(
        Math.min(3840, Math.max(0, Math.round(next * aspectRatio))),
      );
    }
  };

  const selectPreset = (presetWidth: number, presetHeight: number) => {
    markManual();
    setWidth(presetWidth);
    setHeight(presetHeight);
    setAspectRatio(presetWidth / presetHeight);
  };

  const useFirstClip = () => {
    if (!sourceAsset) {
      return;
    }
    const next = autoCanvasForAsset(sourceAsset, fps);
    setWidth(next.width);
    setHeight(next.height);
    setAspectRatio(next.width / next.height);
    setAuto(false);
    const nextFps = String(next.fps);
    if (FPS_OPTIONS.includes(next.fps)) {
      setFpsChoice(nextFps);
    } else {
      setFpsChoice("custom");
      setCustomFps(nextFps);
    }
    setSourceApplied(true);
  };

  const apply = () => {
    onApply({
      width: Math.min(3840, even(Math.max(2, width))),
      height: Math.min(3840, even(Math.max(2, height))),
      fps: clampFps(fps),
      auto,
    });
  };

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
        className="modal editor-canvas-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Lienzo del proyecto"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconLayers size={17} />
            </span>
            <span className="modal-title">Lienzo del proyecto</span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar lienzo"
          >
            <IconX size={17} />
          </button>
        </div>

        <div className="editor-canvas-presets">
          {CANVAS_PRESETS.map((preset) => {
            const selected =
              width === preset.width && height === preset.height;
            return (
              <button
                key={preset.label}
                type="button"
                className={`editor-canvas-preset ${
                  selected ? "is-selected" : ""
                }`}
                onClick={() => selectPreset(preset.width, preset.height)}
              >
                <strong>{preset.label}</strong>
                <span>
                  {preset.width}×{preset.height}
                </span>
              </button>
            );
          })}
        </div>

        <div className="editor-canvas-fields">
          <label className="editor-canvas-field">
            <span>Ancho</span>
            <span className="field-with-unit">
              <input
                className="text-input"
                type="number"
                min={2}
                max={3840}
                step={2}
                value={width}
                onChange={(event) => changeWidth(Number(event.target.value))}
              />
              <em>px</em>
            </span>
          </label>
          <span className="editor-canvas-times">×</span>
          <label className="editor-canvas-field">
            <span>Alto</span>
            <span className="field-with-unit">
              <input
                className="text-input"
                type="number"
                min={2}
                max={3840}
                step={2}
                value={height}
                onChange={(event) => changeHeight(Number(event.target.value))}
              />
              <em>px</em>
            </span>
          </label>
          <button
            type="button"
            className={`editor-canvas-lock ${
              lockAspect ? "is-active" : ""
            }`}
            onClick={() => {
              if (!lockAspect && width > 0 && height > 0) {
                setAspectRatio(width / height);
              }
              setLockAspect((value) => !value);
            }}
            title={
              lockAspect
                ? "Desbloquear proporción"
                : "Bloquear proporción actual"
            }
            aria-pressed={lockAspect}
          >
            {lockAspect ? (
              <IconLock size={15} />
            ) : (
              <IconUnlock size={15} />
            )}
          </button>
        </div>

        <div className="editor-canvas-row">
          <label className="editor-canvas-field is-fps">
            <span>FPS</span>
            <select
              className="text-input"
              value={fpsChoice}
              onChange={(event) => {
                markManual();
                setFpsChoice(event.target.value);
              }}
            >
              {FPS_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
              <option value="custom">Personalizado</option>
            </select>
          </label>
          {fpsChoice === "custom" && (
            <label className="editor-canvas-field is-fps">
              <span>FPS personalizados</span>
              <input
                className="text-input"
                type="number"
                min={1}
                max={120}
                step={0.001}
                value={customFps}
                onChange={(event) => {
                  markManual();
                  setCustomFps(event.target.value);
                }}
              />
            </label>
          )}
          <button
            type="button"
            className="secondary-button compact editor-canvas-source"
            onClick={useFirstClip}
            disabled={!sourceAsset}
            title={
              sourceAsset
                ? "Usar la resolución y fps del primer clip"
                : "Añade un clip para usar su resolución"
            }
          >
            Usar el primer clip
          </button>
        </div>

        <label className="field-check editor-canvas-auto">
          <input
            type="checkbox"
            checked={auto}
            onChange={(event) => {
              setAuto(event.target.checked);
              setSourceApplied(false);
            }}
          />
          <span>Adaptar al primer clip de la capa base</span>
        </label>
        <div className="field-note editor-canvas-auto-note">
          {auto
            ? "Si la capa base está vacía, el lienzo se adaptará al primer clip que añadas."
            : sourceApplied
              ? "Lienzo fijado a partir del primer clip. Añadir clips no lo cambiará."
              : "Lienzo personalizado. Añadir clips no cambiará la resolución ni los fps."}
        </div>

        {upscaling && (
          <div className="editor-canvas-warning">
            <IconWarning size={14} />
            <span>
              El lienzo es mayor que el primer clip. El video base se ampliará
              y no ganará detalle.
            </span>
          </div>
        )}
        {sourceFps != null && fps > sourceFps + 0.001 && (
          <div className="editor-canvas-warning">
            <IconWarning size={14} />
            <span>
              El primer clip es {sourceFps} fps. Un lienzo a {fps} fps no crea
              movimiento real; los fotogramas se duplicarán al exportar.
            </span>
          </div>
        )}
        {sourceFps != null && fps < sourceFps - 0.001 && (
          <div className="editor-canvas-warning">
            <IconWarning size={14} />
            <span>
              El primer clip es {sourceFps} fps. Un lienzo a {fps} fps
              descartará fotogramas al exportar.
            </span>
          </div>
        )}
        {aspectChanges && (
          <div className="editor-canvas-warning">
            <IconWarning size={14} />
            <span>
              La proporción cambia. Las capas base usarán su modo Encajar,
              Rellenar o Difuminar.
            </span>
          </div>
        )}
        {heavy && (
          <div className="editor-canvas-warning">
            <IconWarning size={14} />
            <span>
              Un lienzo de {width}×{height} a {fps} fps puede tardar bastante
              en exportar con H.264 por software.
            </span>
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="primary-button small"
            onClick={apply}
            disabled={width < 2 || height < 2 || fps < 1}
          >
            Aplicar lienzo
          </button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AutoColorSuggestion,
  EditorAsset,
  EditorClip,
  EditorColor,
  EditorColorLook,
  EditorProject,
} from "./types";
import {
  BUILTIN_COLOR_LOOKS,
  clipSourceSpan,
  defaultColor,
  isColorActive,
  normalizeColor,
  uid,
} from "./project";
import { fileName } from "../lib/format";
import {
  IconLoader,
  IconPlus,
  IconSpark,
  IconTrash,
  IconUpload,
  IconWarning,
} from "../components/Icons";
import { isInsideLibrary } from "../library/library";
import { loadLut } from "./lut";
import { useLibrary } from "../library/useLibrary";

type Props = {
  project: EditorProject;
  clip: EditorClip;
  asset: EditorAsset;
  onChangeClip: (patch: Partial<EditorClip>) => void;
  onChangeColorLooks: (looks: EditorColorLook[]) => void;
  onApplyToAll: () => void;
  libraryRoot?: string | null;
  onSavePathToLibrary?: (path: string) => Promise<string | null>;
  onToast?: (message: string) => void;
};

type ColorSliderProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (value: number) => void;
};

function ColorSlider({
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  onChange,
}: ColorSliderProps) {
  return (
    <label className="field-row">
      <span>{label}</span>
      <span className="field-range">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <em>
          {Math.round(value)}
          {unit}
        </em>
      </span>
    </label>
  );
}

export function ColorPanel({
  project,
  clip,
  asset,
  onChangeClip,
  onChangeColorLooks,
  onApplyToAll,
  libraryRoot = null,
  onSavePathToLibrary,
  onToast,
}: Props) {
  const color = normalizeColor(clip.color);
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  const [autoNote, setAutoNote] = useState<string | null>(null);
  const [lookName, setLookName] = useState("");
  const [lutSaving, setLutSaving] = useState(false);
  const { items: libraryItems } = useLibrary(true);
  const libraryLuts = libraryItems.filter((item) => item.kind === "lut");
  const lutInLibrary = isInsideLibrary(clip.lutPath, libraryRoot);
  const colorActive = isColorActive(color);
  const lutActive = Boolean(clip.lutPath) && clip.lutIntensity > 0;
  const [lutError, setLutError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    setLutError(null);
    if (clip.lutPath) {
      loadLut(clip.lutPath).catch((error) => {
        if (!disposed) {
          setLutError(error instanceof Error ? error.message : String(error));
        }
      });
    }
    return () => {
      disposed = true;
    };
  }, [clip.lutPath]);
  const autoRequestRef = useRef(0);
  const clipRef = useRef(clip);
  clipRef.current = clip;
  const onChangeClipRef = useRef(onChangeClip);
  onChangeClipRef.current = onChangeClip;

  /**
   * Cancela cualquier análisis de Auto color en curso. Si el usuario ajusta
   * algo a mano mientras se analiza, la sugerencia pendiente no debe pisar su
   * cambio cuando termine.
   */
  const invalidateAutoColor = () => {
    autoRequestRef.current += 1;
    setAutoBusy(false);
    setAutoError(null);
    setAutoNote(null);
  };

  useEffect(() => {
    autoRequestRef.current += 1;
    setAutoBusy(false);
    setAutoError(null);
    setAutoNote(null);
  }, [clip.id]);

  const updateColor = (patch: Partial<EditorColor>) => {
    invalidateAutoColor();
    onChangeClip({ color: normalizeColor({ ...color, ...patch }) });
  };

  const applyLookColor = (preset: EditorColor) => {
    invalidateAutoColor();
    onChangeClip({ color: normalizeColor(preset) });
  };

  const runAutoColor = async () => {
    if (autoBusy) {
      return;
    }
    const requestId = autoRequestRef.current + 1;
    autoRequestRef.current = requestId;
    const clipId = clip.id;
    const startColor = JSON.stringify(color);
    setAutoBusy(true);
    setAutoError(null);
    setAutoNote(null);
    try {
      const suggestion = await invoke<AutoColorSuggestion>(
        "suggest_auto_color",
        {
          path: asset.path,
          startSec: asset.kind === "image" ? 0 : clip.trimStartSec,
          durationSec:
            asset.kind === "image"
              ? 0
              : Math.min(30, Math.max(0.5, clipSourceSpan(clip))),
        },
      );
      const latest = clipRef.current;
      if (
        autoRequestRef.current !== requestId ||
        latest.id !== clipId ||
        JSON.stringify(normalizeColor(latest.color)) !== startColor
      ) {
        return;
      }
      onChangeClipRef.current({
        color: normalizeColor({
          ...latest.color,
          brightness: suggestion.brightness,
          contrast: suggestion.contrast,
          saturation: suggestion.saturation,
          temperature: suggestion.temperature,
          tint: suggestion.tint,
          sharpness: suggestion.sharpness,
        }),
      });
      setAutoNote("Auto color aplicado. Puedes ajustar los valores a mano.");
    } catch (reason) {
      if (autoRequestRef.current === requestId) {
        setAutoError(String(reason));
      }
    } finally {
      if (autoRequestRef.current === requestId) {
        setAutoBusy(false);
      }
    }
  };

  const pickLut = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "Elegir LUT 3D (.cube)",
        filters: [{ name: "LUT 3D", extensions: ["cube"] }],
      });
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (typeof path === "string" && path) {
        invalidateAutoColor();
        onChangeClip({
          lutPath: path,
          lutIntensity: clip.lutIntensity > 0 ? clip.lutIntensity : 100,
        });
      }
    } catch (reason) {
      setAutoError(String(reason));
    }
  };

  const saveLutToLibrary = async () => {
    if (!clip.lutPath || !onSavePathToLibrary || lutSaving) {
      return;
    }
    setLutSaving(true);
    try {
      const savedPath = await onSavePathToLibrary(clip.lutPath);
      if (savedPath) {
        invalidateAutoColor();
        onChangeClip({ lutPath: savedPath });
        onToast?.(
          `LUT guardada en la biblioteca permanente: ${fileName(savedPath)}`,
        );
      }
    } finally {
      setLutSaving(false);
    }
  };

  const applySavedLook = (look: EditorColorLook) => {
    invalidateAutoColor();
    onChangeClip({
      color: normalizeColor(look.color),
      lutPath: look.lutPath,
      lutIntensity: look.lutIntensity,
    });
  };

  const saveLook = () => {
    const name = lookName.trim();
    if (!name) {
      return;
    }
    const next: EditorColorLook = {
      id: uid("look"),
      name: name.slice(0, 40),
      color: { ...color },
      lutPath: clip.lutPath,
      lutIntensity: clip.lutIntensity,
    };
    onChangeColorLooks([...project.colorLooks, next]);
    setLookName("");
  };

  return (
    <>
      <div className="inspector-section">
        <div className="inspector-section-title">Looks</div>
        <div className="audio-fx-presets">
          {BUILTIN_COLOR_LOOKS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="timeline-chip-button"
              onClick={() => applyLookColor(preset.color)}
            >
              {preset.name}
            </button>
          ))}
        </div>
        {project.colorLooks.length > 0 && (
          <div className="volume-point-list">
            {project.colorLooks.map((look) => (
              <span className="volume-point-chip" key={look.id}>
                <button
                  type="button"
                  className="color-look-apply"
                  title="Aplicar look guardado"
                  onClick={() => applySavedLook(look)}
                >
                  {look.name}
                </button>
                <button
                  type="button"
                  title="Eliminar look"
                  aria-label="Eliminar look guardado"
                  onClick={() =>
                    onChangeColorLooks(
                      project.colorLooks.filter((item) => item.id !== look.id),
                    )
                  }
                >
                  <IconTrash size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="color-look-save">
          <input
            type="text"
            value={lookName}
            maxLength={40}
            placeholder="Nombre del look…"
            onChange={(event) => setLookName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                saveLook();
              }
            }}
          />
          <button
            type="button"
            className="secondary-button compact"
            disabled={!lookName.trim()}
            onClick={saveLook}
          >
            <IconPlus size={12} /> Guardar look
          </button>
        </div>
        <div className="field-note">
          Los looks guardan los ajustes de color y la LUT actual del clip.
        </div>
      </div>

      <div className="inspector-section">
        <div className="inspector-section-title">Ajustes básicos</div>
        <ColorSlider
          label="Brillo"
          value={color.brightness}
          min={-100}
          max={100}
          onChange={(value) => updateColor({ brightness: value })}
        />
        <ColorSlider
          label="Contraste"
          value={color.contrast}
          min={-100}
          max={100}
          onChange={(value) => updateColor({ contrast: value })}
        />
        <ColorSlider
          label="Saturación"
          value={color.saturation}
          min={0}
          max={200}
          unit="%"
          onChange={(value) => updateColor({ saturation: value })}
        />
        <ColorSlider
          label="Temperatura"
          value={color.temperature}
          min={-100}
          max={100}
          onChange={(value) => updateColor({ temperature: value })}
        />
        <ColorSlider
          label="Tinte"
          value={color.tint}
          min={-100}
          max={100}
          onChange={(value) => updateColor({ tint: value })}
        />
        <ColorSlider
          label="Nitidez"
          value={color.sharpness}
          min={0}
          max={100}
          onChange={(value) => updateColor({ sharpness: value })}
        />
        <div className="inspector-button-row">
          <button
            type="button"
            className="secondary-button compact"
            disabled={autoBusy}
            onClick={() => void runAutoColor()}
          >
            {autoBusy ? (
              <>
                <IconLoader size={12} className="spin" /> Analizando…
              </>
            ) : (
              <>
                <IconSpark size={12} /> Auto color
              </>
            )}
          </button>
          <button
            type="button"
            className="secondary-button compact"
            disabled={!colorActive}
            onClick={() => {
              invalidateAutoColor();
              onChangeClip({ color: defaultColor() });
            }}
          >
            Restablecer
          </button>
        </div>
        {autoError && (
          <div className="audio-level-note is-warning">
            <IconWarning size={12} /> {autoError}
          </div>
        )}
        {autoNote && <div className="audio-level-note">{autoNote}</div>}
        <div className="field-note">
          La vista previa aplica brillo, contraste, saturación, temperatura,
          tinte y LUT; la nitidez se aplica al exportar.
        </div>
      </div>

      <div className="inspector-section">
        <div className="inspector-section-title">LUT 3D (.cube)</div>
        {clip.lutPath ? (
          <>
            <div className="color-lut-current" title={clip.lutPath}>
              <span>{fileName(clip.lutPath)}</span>
              <button
                type="button"
                className="icon-button mini"
                title="Quitar LUT"
                onClick={() => {
                  invalidateAutoColor();
                  onChangeClip({ lutPath: null, lutIntensity: 100 });
                }}
              >
                <IconTrash size={12} />
              </button>
            </div>
            {lutInLibrary && (
              <div className="field-note">
                LUT guardada en la biblioteca permanente.
              </div>
            )}
            <ColorSlider
              label="Intensidad"
              value={clip.lutIntensity}
              min={0}
              max={100}
              unit="%"
              onChange={(value) => {
                invalidateAutoColor();
                onChangeClip({ lutIntensity: value });
              }}
            />
            <div className="field-note">
              {clip.lutIntensity <= 0
                ? "LUT desactivada (intensidad 0 %)."
                : "Se ve en la vista previa y se aplica igual al exportar."}
            </div>
            {lutError && (
              <div className="audio-level-note is-warning">
                <IconWarning size={12} /> No se pudo usar la LUT: {lutError}
              </div>
            )}
          </>
        ) : (
          <div className="field-note">
            Sin LUT. Puedes cargar un archivo .cube 3D propio; se guarda la ruta
            en el proyecto.
          </div>
        )}
        {libraryLuts.length > 0 && (
          <div className="color-lut-library">
            <div className="color-lut-library-title">
              LUTs de la biblioteca
            </div>
            <div className="volume-point-list">
              {libraryLuts.map((item) => (
                <span className="volume-point-chip" key={item.path}>
                  <button
                    type="button"
                    className={`color-look-apply ${
                      clip.lutPath === item.path ? "is-active" : ""
                    }`}
                    title={item.path}
                    onClick={() => {
                      invalidateAutoColor();
                      onChangeClip({
                        lutPath: item.path,
                        lutIntensity:
                          clip.lutIntensity > 0 ? clip.lutIntensity : 100,
                      });
                    }}
                  >
                    {item.name}
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
        <div className="inspector-button-row">
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void pickLut()}
          >
            {clip.lutPath ? "Cambiar LUT…" : "Elegir LUT…"}
          </button>
          <button
            type="button"
            className="secondary-button compact"
            disabled={!colorActive && !lutActive}
            onClick={() => {
              invalidateAutoColor();
              onApplyToAll();
            }}
            title="Copia el color y la LUT de este clip a todos los clips"
          >
            Aplicar a todos
          </button>
        </div>
        {clip.lutPath &&
          !lutInLibrary &&
          onSavePathToLibrary && (
            <div className="inspector-button-row">
              <button
                type="button"
                className="secondary-button compact"
                disabled={lutSaving}
                onClick={() => void saveLutToLibrary()}
                title="Copia esta LUT a la biblioteca permanente para reutilizarla en otros proyectos"
              >
                {lutSaving ? (
                  <>
                    <IconLoader size={12} className="spin" /> Guardando…
                  </>
                ) : (
                  <>
                    <IconUpload size={12} /> Guardar LUT en biblioteca
                  </>
                )}
              </button>
            </div>
          )}
      </div>
    </>
  );
}

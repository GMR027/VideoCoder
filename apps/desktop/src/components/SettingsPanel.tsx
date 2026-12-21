import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  EncoderCatalog,
  EncoderPreference,
  EnhanceLevel,
  EnhanceOptions,
  SpeedMode,
  Settings,
} from "../types";
import type { PreviewAcceleration } from "../editor/types";
import { encoderKindLabel } from "../lib/format";
import {
  defaultStabilization,
  normalizeStabilization,
} from "../lib/stabilization";
import { StabilizationControls } from "./StabilizationControls";
import { AiToolsPanel } from "./AiToolsPanel";
import {
  IconFolder,
  IconImage,
  IconSettings,
  IconTrash,
  IconX,
} from "./Icons";

type Props = {
  settings: Settings;
  catalog: EncoderCatalog | null;
  onClose: () => void;
  onSave: (settings: Settings) => Promise<void>;
  onOpenFolder: (path: string) => void;
};

const speedOptions: Array<{
  value: SpeedMode;
  label: string;
  desc: string;
}> = [
  {
    value: "fast",
    label: "Rápido",
    desc: "Codifica con la GPU. Termina antes, pero necesita casi el doble de bitrate para la misma calidad.",
  },
  {
    value: "quality",
    label: "Calidad",
    desc: "x264 / x265 / SVT-AV1 por CPU con presets lentos. Más nitidez con menos peso. Recomendado.",
  },
  {
    value: "monster",
    label: "Monstruo",
    desc: "Los presets más lentos del encoder. Para el máster definitivo; puede tardar varias veces más.",
  },
];

const defaultEnhance: EnhanceOptions = {
  denoise: "auto",
  sharpen: "auto",
  deband: true,
  autoColor: false,
};

const enhanceLevels: Array<{ value: EnhanceLevel; label: string }> = [
  { value: "auto", label: "Automático" },
  { value: "off", label: "No" },
  { value: "light", label: "Suave" },
  { value: "strong", label: "Fuerte" },
];

const encoderOptions: Array<{
  value: EncoderPreference;
  label: string;
  desc: string;
}> = [
  {
    value: "auto",
    label: "Ambos (GPU + CPU)",
    desc: "Exporta por CPU en modo Calidad y por GPU en modo Rápido. La vista previa usa la GPU si está disponible.",
  },
  {
    value: "hardware",
    label: "GPU (hardware)",
    desc: "Fuerza VA-API, NVENC, AMF o QSV para exportar y generar proxies.",
  },
  {
    value: "software",
    label: "CPU (software)",
    desc: "Fuerza x264 / x265 y proxies por CPU. Máxima compatibilidad.",
  },
];

export function SettingsPanel({
  settings,
  catalog,
  onClose,
  onSave,
  onOpenFolder,
}: Props) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acceleration, setAcceleration] =
    useState<PreviewAcceleration | null>(null);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    let disposed = false;
    invoke<PreviewAcceleration>("preview_acceleration")
      .then((value) => {
        if (!disposed) {
          setAcceleration(value);
        }
      })
      .catch(() => {
        if (!disposed) {
          setAcceleration(null);
        }
      });
    return () => {
      disposed = true;
    };
  }, [settings.encoderPreference]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pickFolder = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Elegir carpeta de salida",
    });
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (path) {
      setDraft({ ...draft, outputDir: path });
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const stabilization = normalizeStabilization(
    draft.stabilization ?? defaultStabilization(),
  );
  const watermark = draft.watermark ?? {
    enabled: false,
    path: null,
    position: "topRight" as const,
    sizePercent: 14,
    marginPercent: 3,
    opacity: 80,
  };
  const updateWatermark = (patch: Partial<Settings["watermark"]>) => {
    setDraft({ ...draft, watermark: { ...watermark, ...patch } });
  };
  const pickWatermark = async () => {
    const selected = await open({
      multiple: false,
      title: "Elegir logo o marca de agua",
      filters: [
        { name: "Logo", extensions: ["png", "svg", "jpg", "jpeg", "webp"] },
      ],
    });
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (typeof path === "string" && path) {
      updateWatermark({ path, enabled: true });
    }
  };

  const hardware = catalog?.encoders.filter(
    (encoder) =>
      encoder.available && encoder.codec === "h264" && encoder.kind !== "software",
  );
  const hardwareKinds = [
    ...new Set((hardware ?? []).map((encoder) => encoderKindLabel(encoder.kind))),
  ];
  const hardwareLabel =
    hardwareKinds.length > 0 ? hardwareKinds.join(" · ") : "no disponible";
  const gpuAvailable =
    (acceleration?.preferred.hardware ?? false) || (hardware?.length ?? 0) > 0;
  const gpuLabel = acceleration?.preferred.hardware
    ? acceleration.preferred.label
    : hardwareLabel;
  const usage =
    draft.encoderPreference === "software"
      ? {
          tone: "is-software",
          title: "En uso: CPU (software)",
          detail:
            "x264 / x265 y proxies de vista previa por procesador. Máxima compatibilidad.",
        }
      : draft.encoderPreference === "hardware"
        ? gpuAvailable
          ? {
              tone: "is-hardware",
              title: `En uso: GPU · ${gpuLabel}`,
              detail: acceleration?.preferred.hardware
                ? `Decodificación ${acceleration.preferred.decoder} · Codificación ${acceleration.preferred.encoder}`
                : "Exportación y proxies con aceleración por hardware.",
            }
          : {
              tone: "is-software",
              title: "GPU no disponible · se usará CPU",
              detail:
                "No se detectó aceleración por hardware compatible en este equipo.",
            }
        : gpuAvailable
          ? {
              tone: "is-hardware",
              title: "En uso: GPU + CPU (ambos)",
              detail: `${gpuLabel} para acelerar y CPU como respaldo automático.`,
            }
          : {
              tone: "is-software",
              title: "En uso: CPU (sin GPU compatible)",
              detail:
                "No se detectó aceleración por hardware; se usa software (libx264).",
            };
  const ffmpegLabel = catalog
    ? catalog.ffmpegVersion.replace(/\s+Copyright.*$/i, "")
    : "Detectando FFmpeg…";

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label="Ajustes">
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconSettings size={18} />
            </span>
            <span className="modal-title">Ajustes</span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar ajustes"
          >
            <IconX size={17} />
          </button>
        </div>

        <div className="field">
          <div className="field-label">Carpeta de salida</div>
          <div className="field-row">
            <input
              className="text-input"
              value={draft.outputDir}
              onChange={(event) =>
                setDraft({ ...draft, outputDir: event.target.value })
              }
              spellCheck={false}
              placeholder="~/Vídeos/VC"
            />
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => void pickFolder()}
            >
              <IconFolder size={15} /> Elegir
            </button>
          </div>
          <button
            type="button"
            className="link-button"
            onClick={() => onOpenFolder(draft.outputDir)}
          >
            Abrir carpeta de salida
          </button>
        </div>

        <div className="field">
          <div className="field-label">Motor de calidad</div>
          <div className="encoder-choice">
            {speedOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`encoder-option ${
                  (draft.speed ?? "quality") === option.value ? "is-selected" : ""
                }`}
                onClick={() => setDraft({ ...draft, speed: option.value })}
                aria-pressed={(draft.speed ?? "quality") === option.value}
              >
                <span className="encoder-radio" />
                <span className="encoder-option-text">
                  <span className="encoder-option-name">{option.label}</span>
                  <span className="encoder-option-desc">{option.desc}</span>
                </span>
              </button>
            ))}
          </div>
          <label className="field-row">
            <input
              type="checkbox"
              checked={draft.qualitySearch ?? true}
              onChange={(event) =>
                setDraft({ ...draft, qualitySearch: event.target.checked })
              }
            />
            <span>
              Calidad por video (VMAF): prueba muestras con varios CRF y elige el
              archivo más ligero que conserva la calidad. Añade ~1 min por video.
            </span>
          </label>
        </div>

        <div className="field">
          <div className="field-label">Mejoras de imagen</div>
          <label className="field-row">
            <span>Limpieza de ruido</span>
            <select
              value={(draft.enhance ?? defaultEnhance).denoise}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  enhance: {
                    ...(draft.enhance ?? defaultEnhance),
                    denoise: event.target.value as EnhanceLevel,
                  },
                })
              }
            >
              {enhanceLevels.map((level) => (
                <option key={level.value} value={level.value}>
                  {level.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field-row">
            <span>Nitidez adaptativa</span>
            <select
              value={(draft.enhance ?? defaultEnhance).sharpen}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  enhance: {
                    ...(draft.enhance ?? defaultEnhance),
                    sharpen: event.target.value as EnhanceLevel,
                  },
                })
              }
            >
              {enhanceLevels.map((level) => (
                <option key={level.value} value={level.value}>
                  {level.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field-row">
            <input
              type="checkbox"
              checked={(draft.enhance ?? defaultEnhance).deband}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  enhance: {
                    ...(draft.enhance ?? defaultEnhance),
                    deband: event.target.checked,
                  },
                })
              }
            />
            <span>Quitar bandas en cielos y degradados (salidas de 8 bits)</span>
          </label>
          <label className="field-row">
            <input
              type="checkbox"
              checked={(draft.enhance ?? defaultEnhance).autoColor}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  enhance: {
                    ...(draft.enhance ?? defaultEnhance),
                    autoColor: event.target.checked,
                  },
                })
              }
            />
            <span>Color y luz automáticos (suave, respeta el balance de blancos)</span>
          </label>
        </div>

        <AiToolsPanel
          enhance={draft.enhance ?? defaultEnhance}
          onChange={(enhance) => setDraft({ ...draft, enhance })}
        />

        <div className="field">
          <div className="field-label">CPU / GPU (encoder)</div>
          <div className={`settings-usage ${usage.tone}`}>
            <span className="settings-usage-dot" />
            <div>
              <strong>{usage.title}</strong>
              <em>{usage.detail}</em>
            </div>
          </div>
          <div className="encoder-choice">
            {encoderOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`encoder-option ${
                  draft.encoderPreference === option.value ? "is-selected" : ""
                }`}
                onClick={() =>
                  setDraft({ ...draft, encoderPreference: option.value })
                }
                aria-pressed={draft.encoderPreference === option.value}
              >
                <span className="encoder-radio" />
                <span className="encoder-option-text">
                  <span className="encoder-option-name">{option.label}</span>
                  <span className="encoder-option-desc">{option.desc}</span>
                </span>
              </button>
            ))}
          </div>
          <div className="settings-encoders">
            <div>H.264 por hardware: {hardwareLabel}</div>
            <div>{ffmpegLabel}</div>
          </div>
        </div>

        <div className="field">
          <div className="field-label">Nivelación de voz</div>
          <label className="field-row">
            <span>Preset para el Preparador individual</span>
            <select
              value={draft.voiceLeveling ?? "off"}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  voiceLeveling: event.target.value as Settings["voiceLeveling"],
                })
              }
            >
              <option value="off">Desactivado</option>
              <option value="normalize">Solo normalizar</option>
              <option value="soft">Suave</option>
              <option value="balanced">Equilibrado</option>
              <option value="strong">Fuerte</option>
              <option value="music">Música / ambiente</option>
              <option value="auto">Automático</option>
            </select>
          </label>
          <div className="field-note">
            Reduce las diferencias de volumen entre voces y también nivela la
            música. En el Lote se elige un preset por lote.
          </div>
        </div>

        <div className="field">
          <div className="field-label">Estabilización de imagen</div>
          <StabilizationControls
            value={stabilization}
            onChange={(next) => setDraft({ ...draft, stabilization: next })}
            catalog={catalog}
            compact
          />
          <div className="field-note">
            Valor por defecto del Preparador individual y del Lote; en el
            Lote se puede cambiar por lote. En el Editor se activa por clip.
          </div>
        </div>

        <div className="field">
          <div className="field-label">Marca de agua / logo global</div>
          <label className="field-check">
            <input
              type="checkbox"
              checked={watermark.enabled}
              disabled={!watermark.path}
              onChange={(event) =>
                updateWatermark({ enabled: event.target.checked })
              }
            />
            <span>Aplicar marca de agua en todas las exportaciones</span>
          </label>
          <div className="field-row">
            <input
              className="text-input"
              value={watermark.path ?? ""}
              readOnly
              placeholder="PNG, SVG, JPG o WebP con transparencia…"
            />
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => void pickWatermark()}
            >
              <IconImage size={15} /> Elegir logo
            </button>
          </div>
          {watermark.path && (
            <div className="watermark-preview-row">
              <span className="watermark-preview-box">
                <img src={convertFileSrc(watermark.path)} alt="Logo" />
              </span>
              <span className="watermark-preview-name" title={watermark.path}>
                {watermark.path.split("/").pop()}
              </span>
              <button
                type="button"
                className="icon-button mini"
                title="Quitar marca de agua"
                onClick={() => updateWatermark({ path: null, enabled: false })}
              >
                <IconTrash size={13} />
              </button>
            </div>
          )}
          {watermark.path && (
            <>
              <label className="field-row">
                <span>Posición</span>
                <select
                  value={watermark.position}
                  onChange={(event) =>
                    updateWatermark({
                      position: event.target
                        .value as Settings["watermark"]["position"],
                    })
                  }
                >
                  <option value="topLeft">Arriba izquierda</option>
                  <option value="topRight">Arriba derecha</option>
                  <option value="bottomLeft">Abajo izquierda</option>
                  <option value="bottomRight">Abajo derecha</option>
                  <option value="center">Centro</option>
                </select>
              </label>
              <label className="field-row">
                <span>Tamaño (ancho)</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={3}
                    max={50}
                    step={1}
                    value={Math.round(watermark.sizePercent)}
                    onChange={(event) =>
                      updateWatermark({
                        sizePercent: Number(event.target.value),
                      })
                    }
                  />
                  <em>{Math.round(watermark.sizePercent)}%</em>
                </span>
              </label>
              <label className="field-row">
                <span>Margen</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={0}
                    max={15}
                    step={0.5}
                    value={watermark.marginPercent}
                    onChange={(event) =>
                      updateWatermark({
                        marginPercent: Number(event.target.value),
                      })
                    }
                  />
                  <em>{watermark.marginPercent}%</em>
                </span>
              </label>
              <label className="field-row">
                <span>Opacidad</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={5}
                    max={100}
                    step={5}
                    value={Math.round(watermark.opacity)}
                    onChange={(event) =>
                      updateWatermark({ opacity: Number(event.target.value) })
                    }
                  />
                  <em>{Math.round(watermark.opacity)}%</em>
                </span>
              </label>
            </>
          )}
          <div className="field-note">
            Se aplica al preparador (Individual y Lote) y a las exportaciones
            del Editor. Con marca de agua el preparador usa codificación por
            software para garantizar la superposición.
          </div>
        </div>

        {error && <div className="inline-error">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="primary-button small"
            disabled={!draft.outputDir.trim() || saving}
            onClick={() => void save()}
          >
            {saving ? "Guardando…" : "Guardar"}
          </button>
        </div>

        <div className="modal-foot">
          Todo se procesa en tu equipo. La app no sube tus videos a ningún
          servidor.
        </div>
      </div>
    </div>
  );
}

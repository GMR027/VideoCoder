import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  EncoderCatalog,
  EncoderPreference,
  Settings,
} from "../types";
import { encoderKindLabel } from "../lib/format";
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

const encoderOptions: Array<{
  value: EncoderPreference;
  label: string;
  desc: string;
}> = [
  {
    value: "auto",
    label: "Automático",
    desc: "Usa hardware (NVIDIA/AMD/Intel) si está disponible y cae a software si hace falta, también en la vista previa.",
  },
  {
    value: "hardware",
    label: "Hardware",
    desc: "VA-API, NVENC, AMF o QSV. Acelera exportación y proxies de vista previa.",
  },
  {
    value: "software",
    label: "Software",
    desc: "x264 / x265 y proxies de vista previa por CPU. Más lento, máxima compatibilidad.",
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

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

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
          <div className="field-label">Encoder</div>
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

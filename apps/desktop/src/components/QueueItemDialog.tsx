import { useEffect, useMemo, useState } from "react";
import type {
  ArchiveCodec,
  CropFocus,
  FillMode,
  Orientation,
  Preset,
  QualityChoice,
  QualityMode,
  QueueItem,
} from "../types";
import { clampCropFocus, cropGeometry, cropPositionLabel } from "../lib/crop";
import { orientedSize } from "../lib/format";
import {
  itemArchiveCodec,
  itemQualityChoice,
  resolveItemOrientation,
} from "../lib/queue";
import { CropModal } from "./CropModal";
import { IconEdit, IconX } from "./Icons";
import { PresetPicker } from "./PresetPicker";
import { ArchiveCodecPicker } from "./QualityPicker";

type Props = {
  item: QueueItem;
  presets: Preset[];
  av1Available: boolean;
  onSave: (patch: Partial<QueueItem>) => void;
  onClose: () => void;
};

const qualityOptions: Array<{ value: QualityChoice; label: string }> = [
  { value: "max", label: "Máxima" },
  { value: "ultra", label: "Nitidez" },
  { value: "balanced", label: "Equilibrada" },
  { value: "archive", label: "Archivo" },
];

export function QueueItemDialog({
  item,
  presets,
  av1Available,
  onSave,
  onClose,
}: Props) {
  const socialPresets = useMemo(
    () => presets.filter((preset) => preset.kind === "social"),
    [presets],
  );
  const initialQuality = itemQualityChoice(item);
  const [quality, setQuality] = useState<QualityChoice>(initialQuality);
  const [archiveCodec, setArchiveCodec] = useState<ArchiveCodec>(
    itemArchiveCodec(item),
  );
  const [presetId, setPresetId] = useState(() =>
    item.presetId.startsWith("archive-")
      ? (socialPresets[0]?.id ?? "")
      : item.presetId,
  );
  const [orientation, setOrientation] = useState<Orientation>(() =>
    resolveItemOrientation(item),
  );
  const [fill, setFill] = useState<FillMode>(item.fill ?? "blur");
  const [cropFocus, setCropFocus] = useState<CropFocus>(() =>
    clampCropFocus(item.cropFocus),
  );
  const [cropOpen, setCropOpen] = useState(false);

  const archiving = quality === "archive";
  const effectiveArchiveCodec: ArchiveCodec = av1Available
    ? archiveCodec
    : "hevc";
  const selectedPreset =
    socialPresets.find((preset) => preset.id === presetId) ?? null;
  const sourceWidth = item.width ?? 0;
  const sourceHeight = item.height ?? 0;
  const targetSize =
    !archiving && selectedPreset
      ? orientedSize(selectedPreset, orientation)
      : null;
  const aspectMismatch =
    !archiving &&
    sourceWidth > 0 &&
    sourceHeight > 0 &&
    targetSize != null &&
    Math.abs(
      sourceWidth / sourceHeight - targetSize.width / targetSize.height,
    ) > 0.02;
  const cropGeo =
    aspectMismatch && targetSize
      ? cropGeometry(
          sourceWidth,
          sourceHeight,
          targetSize.width,
          targetSize.height,
          cropFocus,
        )
      : null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !cropOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cropOpen, onClose]);

  const save = () => {
    if (!archiving && !selectedPreset) {
      return;
    }
    const archiveLabel =
      effectiveArchiveCodec === "av1" ? "Archivo AV1" : "Archivo HEVC";
    const nextQuality: QualityMode = archiving ? "max" : (quality as QualityMode);
    const patch: Partial<QueueItem> = {
      presetId: archiving
        ? `archive-${effectiveArchiveCodec}`
        : selectedPreset!.id,
      presetLabel: archiving ? archiveLabel : selectedPreset!.label,
      platform: archiving ? "archive" : selectedPreset!.platform,
      quality: nextQuality,
      orientation,
      fill: archiving ? "blur" : fill,
      cropFocus: archiving || fill !== "fill" ? null : clampCropFocus(cropFocus),
    };
    onSave(patch);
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
        className="modal queue-edit-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Ajustar trabajo"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconEdit size={18} />
            </span>
            <div>
              <div className="modal-title">Ajustar trabajo</div>
              <div className="queue-edit-sub" title={item.inputPath}>
                {item.inputName}
                {item.width && item.height
                  ? ` · ${item.width}×${item.height}`
                  : ""}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar ajustes del trabajo"
          >
            <IconX size={17} />
          </button>
        </div>

        <div className="queue-edit-body">
          <div className="field">
            <div className="field-label">Calidad</div>
            <div
              className="segmented queue-edit-quality"
              role="group"
              aria-label="Calidad"
            >
              {qualityOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={quality === option.value ? "is-active" : ""}
                  onClick={() => setQuality(option.value)}
                  aria-pressed={quality === option.value}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {archiving && (
              <div className="queue-edit-archive">
                <ArchiveCodecPicker
                  value={effectiveArchiveCodec}
                  av1Available={av1Available}
                  onChange={setArchiveCodec}
                />
                <div className="field-note">
                  Archivo guarda 10 bits a resolución original. No es un máster
                  para redes.
                </div>
              </div>
            )}
          </div>

          {!archiving && (
            <>
              <div className="field">
                <div className="field-label">Destino</div>
                <PresetPicker
                  presets={socialPresets}
                  selectedId={presetId}
                  recommendedId={null}
                  orientation={orientation}
                  disabled={false}
                  onSelect={setPresetId}
                />
              </div>

              <div className="field">
                <div className="field-label">Formato</div>
                <div
                  className="segmented"
                  role="group"
                  aria-label="Formato"
                >
                  <button
                    type="button"
                    className={orientation === "horizontal" ? "is-active" : ""}
                    onClick={() => setOrientation("horizontal")}
                    aria-pressed={orientation === "horizontal"}
                  >
                    Horizontal 16:9
                  </button>
                  <button
                    type="button"
                    className={orientation === "vertical" ? "is-active" : ""}
                    onClick={() => setOrientation("vertical")}
                    aria-pressed={orientation === "vertical"}
                  >
                    Vertical 9:16
                  </button>
                </div>
              </div>

              {aspectMismatch && (
                <div className="field">
                  <div className="field-label">Encuadre</div>
                  <div
                    className="segmented"
                    role="group"
                    aria-label="Encuadre"
                  >
                    <button
                      type="button"
                      className={fill === "blur" ? "is-active" : ""}
                      onClick={() => setFill("blur")}
                      aria-pressed={fill === "blur"}
                    >
                      Difuminar
                    </button>
                    <button
                      type="button"
                      className={fill === "fill" ? "is-active" : ""}
                      onClick={() => setFill("fill")}
                      aria-pressed={fill === "fill"}
                    >
                      Recortar
                    </button>
                    <button
                      type="button"
                      className={fill === "fit" ? "is-active" : ""}
                      onClick={() => setFill("fit")}
                      aria-pressed={fill === "fit"}
                    >
                      Barras
                    </button>
                  </div>
                  {fill === "fill" && cropGeo?.axis && targetSize && (
                    <div className="queue-edit-crop-row">
                      <span>
                        Sección:{" "}
                        {cropPositionLabel(cropFocus, cropGeo.axis)}.
                      </span>
                      <button
                        type="button"
                        className="crop-adjust-link"
                        onClick={() => setCropOpen(true)}
                      >
                        Cambiar sección
                      </button>
                    </div>
                  )}
                  <div className="field-note">
                    {fill === "blur"
                      ? "Fondo difuminado y video centrado."
                      : fill === "fill"
                        ? "Recorta los lados para llenar el formato."
                        : "Añade barras negras y conserva el encuadre."}
                  </div>
                </div>
              )}
            </>
          )}

          <div className="field-note">
            Los cambios se aplican al siguiente intento o ejecución de este
            trabajo. El recorte temporal se ajusta con las tijeras de la fila.
          </div>
        </div>

        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="primary-button small"
            onClick={save}
            disabled={!archiving && !selectedPreset}
          >
            Guardar cambios
          </button>
        </div>
      </div>

      {cropOpen && targetSize && aspectMismatch && (
        <CropModal
          path={item.inputPath}
          title={item.inputName}
          thumbnail={null}
          sourceWidth={sourceWidth}
          sourceHeight={sourceHeight}
          targetWidth={targetSize.width}
          targetHeight={targetSize.height}
          initialFocus={cropFocus}
          onApply={(focus) => {
            setCropFocus(focus);
            setFill("fill");
            setCropOpen(false);
          }}
          onClose={() => setCropOpen(false)}
        />
      )}
    </div>
  );
}

import type { ArchiveCodec, QualityChoice } from "../types";
import { IconWarning } from "./Icons";

type Props = {
  quality: QualityChoice;
  onChange: (quality: QualityChoice) => void;
  archiveCodec: ArchiveCodec;
  av1Available: boolean;
  onArchiveCodecChange: (codec: ArchiveCodec) => void;
  disabled?: boolean;
};

const archiveCodecs: Array<{ value: ArchiveCodec; label: string }> = [
  { value: "av1", label: "AV1 · más rápido" },
  { value: "hevc", label: "HEVC · más compatible" },
];

const options: Array<{
  value: QualityChoice;
  name: string;
  tag: string;
  desc: string;
}> = [
  {
    value: "max",
    name: "Máxima",
    tag: "Recomendada",
    desc: "El mejor máster para subir. Archivos más grandes.",
  },
  {
    value: "ultra",
    name: "Nitidez máxima",
    tag: "Más detalle",
    desc: "Sube el bitrate y baja el CRF. Archivos aún más grandes.",
  },
  {
    value: "balanced",
    name: "Equilibrada",
    tag: "CRF +3",
    desc: "Buena calidad con archivos más manejables.",
  },
  {
    value: "archive",
    name: "Archivo",
    tag: "Más pequeño",
    desc: "AV1 o HEVC para guardar. No lo subas a la red.",
  },
];

export function ArchiveCodecPicker({
  value,
  av1Available,
  onChange,
  disabled,
}: {
  value: ArchiveCodec;
  av1Available: boolean;
  onChange: (codec: ArchiveCodec) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className="segmented archive-codec"
      role="group"
      aria-label="Códec del archivo"
    >
      {archiveCodecs.map((option) => (
        <button
          key={option.value}
          type="button"
          className={value === option.value ? "is-active" : ""}
          onClick={() => onChange(option.value)}
          disabled={disabled || (option.value === "av1" && !av1Available)}
          title={
            option.value === "av1" && !av1Available
              ? "Este FFmpeg no incluye un encoder AV1 que funcione"
              : undefined
          }
          aria-pressed={value === option.value}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function QualityPicker({
  quality,
  onChange,
  archiveCodec,
  av1Available,
  onArchiveCodecChange,
  disabled,
}: Props) {
  return (
    <>
      <div className="quality-grid">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`quality-card ${
              quality === option.value ? "is-selected" : ""
            }`}
            onClick={() => onChange(option.value)}
            disabled={disabled}
            aria-pressed={quality === option.value}
          >
            <span className="quality-head">
              <span className="quality-name">{option.name}</span>
              <span className="quality-tag">{option.tag}</span>
            </span>
            <span className="quality-desc">{option.desc}</span>
          </button>
        ))}
      </div>
      {quality === "archive" ? (
        <>
          <ArchiveCodecPicker
            value={archiveCodec}
            av1Available={av1Available}
            onChange={onArchiveCodecChange}
            disabled={disabled}
          />
          <div className="archive-note">
            <IconWarning size={14} />
            <span>
              Modo archivo: {archiveCodec === "av1" ? "AV1" : "HEVC"} de 10 bits a
              resolución original, sin tener en cuenta la plataforma. No es un
              máster de subida.
            </span>
          </div>
        </>
      ) : (
        <p className="quality-note">
          El FPS se conserva hasta el máximo de cada plataforma. La nitidez se
          mejora con bitrate, no con FPS.
        </p>
      )}
    </>
  );
}

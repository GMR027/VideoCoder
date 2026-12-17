import type { QualityChoice } from "../types";
import { IconWarning } from "./Icons";

type Props = {
  quality: QualityChoice;
  onChange: (quality: QualityChoice) => void;
  disabled?: boolean;
};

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
    desc: "HEVC para guardar. No lo subas a la red.",
  },
];

export function QualityPicker({ quality, onChange, disabled }: Props) {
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
        <div className="archive-note">
          <IconWarning size={14} />
          <span>
            Modo archivo: se usará HEVC a resolución original y se ignorará la
            plataforma. No es un máster de subida.
          </span>
        </div>
      ) : (
        <p className="quality-note">
          El FPS se conserva hasta el máximo de cada plataforma. La nitidez se
          mejora con bitrate, no con FPS.
        </p>
      )}
    </>
  );
}

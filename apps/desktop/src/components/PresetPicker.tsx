import type { CSSProperties } from "react";
import type { Orientation, Preset } from "../types";
import { orientedSize, platformColor } from "../lib/format";
import { IconCheck } from "./Icons";

type Props = {
  presets: Preset[];
  selectedId: string;
  recommendedId: string | null;
  orientation: Orientation;
  disabled: boolean;
  onSelect: (id: string) => void;
};

const shortDescriptions: Record<string, string> = {
  "youtube-1080p": "Estándar HD con alta nitidez",
  "youtube-1440p": "1080p reescalado: mejor códec en YouTube",
  "youtube-4k": "Máximo detalle UHD",
  "instagram-reels": "Reels 9:16 o feed 16:9",
  tiktok: "9:16 nativo; 16:9 con barras",
  "facebook-reels": "Reels 9:16 o feed 16:9",
  "whatsapp-status": "Estado 9:16 o video 16:9 · máx. 90 s",
};

export function PresetPicker({
  presets,
  selectedId,
  recommendedId,
  orientation,
  disabled,
  onSelect,
}: Props) {
  return (
    <div className="preset-grid">
      {presets.map((preset) => {
        const selected = preset.id === selectedId;
        const recommended = preset.id === recommendedId;
        const size = orientedSize(preset, orientation);
        const resolution = size
          ? `${size.width}×${size.height}`
          : "Original";
        const description =
          shortDescriptions[preset.id] ?? preset.description;

        return (
          <button
            key={preset.id}
            type="button"
            className={`preset-card ${selected ? "is-selected" : ""} ${
              disabled ? "is-disabled" : ""
            }`}
            style={{ "--platform": platformColor(preset.platform) } as CSSProperties}
            onClick={() => {
              if (!disabled) {
                onSelect(preset.id);
              }
            }}
            disabled={disabled}
            aria-pressed={selected}
          >
            <span className="preset-top">
              <span className="preset-dot" />
              <span className="preset-label">{preset.label}</span>
              {recommended && (
                <span className="preset-recommended">Recomendado</span>
              )}
              {selected && <IconCheck size={14} className="preset-check" />}
            </span>
            <span className="preset-bottom">
              <span className="preset-desc">{description}</span>
              <span className="preset-meta">{resolution}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

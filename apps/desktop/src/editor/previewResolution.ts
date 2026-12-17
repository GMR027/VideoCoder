export type PreviewResolution =
  | "auto"
  | "original"
  | "1080p"
  | "720p"
  | "480p"
  | "360p";

export const AUTO_PREVIEW_HEIGHT = 720;

export const PREVIEW_RESOLUTIONS: Array<{
  value: PreviewResolution;
  label: string;
  description: string;
}> = [
  {
    value: "auto",
    label: "Automática",
    description: "Proxy hasta 720p, sin upscaling (tiempo real)",
  },
  { value: "1080p", label: "1080p", description: "Proxy Full HD" },
  { value: "720p", label: "720p", description: "Proxy HD" },
  { value: "480p", label: "480p", description: "Proxy ligero" },
  { value: "360p", label: "360p", description: "Proxy mínimo, máxima fluidez" },
  {
    value: "original",
    label: "Original",
    description: "Sin proxy; decodifica el archivo original (puede ir lento en 4K)",
  },
];

const PREVIEW_RESOLUTION_VALUES = new Set<PreviewResolution>(
  PREVIEW_RESOLUTIONS.map((option) => option.value),
);

export function normalizePreviewResolution(value: unknown): PreviewResolution {
  return typeof value === "string" &&
    PREVIEW_RESOLUTION_VALUES.has(value as PreviewResolution)
    ? (value as PreviewResolution)
    : "auto";
}

export function previewHeightFor(resolution: PreviewResolution): number | null {
  if (resolution === "original") {
    return null;
  }
  if (resolution === "auto") {
    return AUTO_PREVIEW_HEIGHT;
  }
  return Number(resolution.replace("p", ""));
}

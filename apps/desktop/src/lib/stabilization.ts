import type {
  StabilizationCrop,
  StabilizationInterpolation,
  StabilizationPreset,
  StabilizationSettings,
} from "../types";

export const STABILIZATION_PRESET_VALUES: StabilizationPreset[] = [
  "off",
  "soft",
  "balanced",
  "strong",
  "action",
  "tripod",
];

export const STABILIZATION_PRESETS: Array<{
  value: StabilizationPreset;
  label: string;
  description: string;
}> = [
  {
    value: "off",
    label: "Desactivado",
    description: "No se modifica la imagen.",
  },
  {
    value: "soft",
    label: "Suave",
    description: "Vibración ligera; conserva casi todo el encuadre.",
  },
  {
    value: "balanced",
    label: "Equilibrado",
    description: "Recomendado para la mayoría de videos con cámara en mano.",
  },
  {
    value: "strong",
    label: "Fuerte",
    description: "Temblor claro o grabación caminando; más suavizado.",
  },
  {
    value: "action",
    label: "Acción",
    description: "Movimientos rápidos con respuesta más inmediata.",
  },
  {
    value: "tripod",
    label: "Trípode",
    description: "Cámara fija: elimina paneos y movimientos intencionales.",
  },
];

export const STABILIZATION_CROP_VALUES: StabilizationCrop[] = ["keep", "black"];

export const STABILIZATION_CROP_LABELS: Record<StabilizationCrop, string> = {
  keep: "Conservar bordes",
  black: "Bordes negros",
};

export const STABILIZATION_INTERPOLATION_VALUES: StabilizationInterpolation[] =
  ["none", "linear", "bilinear", "bicubic"];

export const STABILIZATION_INTERPOLATION_LABELS: Record<
  StabilizationInterpolation,
  string
> = {
  none: "Ninguna",
  linear: "Lineal",
  bilinear: "Bilineal",
  bicubic: "Bicúbica",
};

export interface ResolvedStabilization {
  smoothing: number;
  zoom: number;
  crop: StabilizationCrop;
  maxShift: number;
  maxAngle: number;
  interpolation: StabilizationInterpolation;
  tripod: boolean;
}

export function defaultStabilization(): StabilizationSettings {
  return {
    preset: "off",
    smoothing: null,
    zoom: null,
    crop: null,
    maxShift: null,
    maxAngle: null,
    interpolation: null,
    tripod: null,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function numberInRange(
  value: unknown,
  min: number,
  max: number,
  integer: boolean,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  const clamped = clamp(value, min, max);
  return integer ? Math.round(clamped) : clamped;
}

export function normalizeStabilization(value: unknown): StabilizationSettings {
  const source =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const preset = STABILIZATION_PRESET_VALUES.includes(
    source.preset as StabilizationPreset,
  )
    ? (source.preset as StabilizationPreset)
    : "off";
  const crop = STABILIZATION_CROP_VALUES.includes(
    source.crop as StabilizationCrop,
  )
    ? (source.crop as StabilizationCrop)
    : null;
  const interpolation = STABILIZATION_INTERPOLATION_VALUES.includes(
    source.interpolation as StabilizationInterpolation,
  )
    ? (source.interpolation as StabilizationInterpolation)
    : null;
  return {
    preset,
    smoothing: numberInRange(source.smoothing, 0, 1000, true),
    zoom: numberInRange(source.zoom, -100, 100, false),
    crop,
    maxShift: numberInRange(source.maxShift, -1, 500, true),
    maxAngle: numberInRange(source.maxAngle, -1, 3.14, false),
    interpolation,
    tripod: typeof source.tripod === "boolean" ? source.tripod : null,
  };
}

export function isStabilizationActive(
  value: StabilizationSettings | null | undefined,
): boolean {
  return Boolean(value && value.preset && value.preset !== "off");
}

export function resolveStabilization(
  settings: StabilizationSettings,
): ResolvedStabilization {
  let baseSmoothing = 15;
  let baseMaxShift = 80;
  let baseMaxAngle = 0.035;
  let baseTripod = false;
  switch (settings.preset) {
    case "soft":
      baseSmoothing = 10;
      baseMaxShift = 40;
      baseMaxAngle = 0.02;
      break;
    case "strong":
      baseSmoothing = 30;
      baseMaxShift = 120;
      baseMaxAngle = 0.05;
      break;
    case "action":
      baseSmoothing = 8;
      baseMaxShift = 160;
      baseMaxAngle = 0.07;
      break;
    case "tripod":
      baseSmoothing = 15;
      baseTripod = true;
      break;
    default:
      break;
  }
  return {
    smoothing: settings.smoothing ?? baseSmoothing,
    zoom: settings.zoom ?? 0,
    crop: settings.crop ?? "keep",
    maxShift: settings.maxShift ?? baseMaxShift,
    maxAngle: settings.maxAngle ?? baseMaxAngle,
    interpolation: settings.interpolation ?? "bicubic",
    tripod: settings.tripod ?? baseTripod,
  };
}

export function stabilizationPresetLabel(
  preset: StabilizationPreset,
): string {
  return (
    STABILIZATION_PRESETS.find((entry) => entry.value === preset)?.label ??
    "Desactivado"
  );
}

export function stabilizationSummary(
  settings: StabilizationSettings | null | undefined,
): string {
  if (!isStabilizationActive(settings)) {
    return "Sin estabilización";
  }
  const preset = settings!.preset;
  return `Estabilización ${stabilizationPresetLabel(preset)}`;
}

import type { CropFocus } from "../types";

export const DEFAULT_CROP_FOCUS: CropFocus = { x: 0.5, y: 0.5 };

export type CropAxis = "x" | "y";

export interface CropGeometry {
  /** Eje que se recorta; `null` si origen y destino tienen la misma proporción. */
  axis: CropAxis | null;
  /** Fracción del ancho y alto originales que se conserva. */
  widthFrac: number;
  heightFrac: number;
  /** Esquina superior izquierda de la ventana, como fracción del original. */
  left: number;
  top: number;
  targetAspect: number;
}

export function clampCropFocus(focus?: CropFocus | null): CropFocus {
  const clamp = (value: unknown) => {
    const number = typeof value === "number" ? value : 0.5;
    if (!Number.isFinite(number)) {
      return 0.5;
    }
    return Math.min(1, Math.max(0, number));
  };
  return {
    x: clamp(focus?.x),
    y: clamp(focus?.y),
  };
}

export function cropGeometry(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
  focus?: CropFocus | null,
): CropGeometry {
  const safeSourceWidth = Math.max(1, sourceWidth);
  const safeSourceHeight = Math.max(1, sourceHeight);
  const safeTargetWidth = Math.max(1, targetWidth);
  const safeTargetHeight = Math.max(1, targetHeight);
  const sourceAspect = safeSourceWidth / safeSourceHeight;
  const targetAspect = safeTargetWidth / safeTargetHeight;
  const safeFocus = clampCropFocus(focus);

  if (Math.abs(sourceAspect - targetAspect) < 1e-6) {
    return {
      axis: null,
      widthFrac: 1,
      heightFrac: 1,
      left: 0,
      top: 0,
      targetAspect,
    };
  }

  const cropX = sourceAspect > targetAspect;
  const widthFrac = cropX ? targetAspect / sourceAspect : 1;
  const heightFrac = cropX ? 1 : sourceAspect / targetAspect;
  return {
    axis: cropX ? "x" : "y",
    widthFrac,
    heightFrac,
    left: (1 - widthFrac) * safeFocus.x,
    top: (1 - heightFrac) * safeFocus.y,
    targetAspect,
  };
}

export function cropPositionLabel(
  focus: CropFocus | null | undefined,
  axis: CropAxis,
): string {
  const value = axis === "x" ? clampCropFocus(focus).x : clampCropFocus(focus).y;
  if (value < 0.34) {
    return axis === "x" ? "izquierda" : "arriba";
  }
  if (value > 0.66) {
    return axis === "x" ? "derecha" : "abajo";
  }
  return "centro";
}

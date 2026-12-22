import type {
  ArchiveCodec,
  Orientation,
  QualityChoice,
  QueueItem,
} from "../types";

export function resolveItemOrientation(item: QueueItem): Orientation {
  if (item.orientation) {
    return item.orientation;
  }
  if (item.presetId === "whatsapp-status") {
    return "vertical";
  }
  if (item.width && item.height) {
    return item.height > item.width ? "vertical" : "horizontal";
  }
  return "horizontal";
}

export function itemQualityChoice(item: QueueItem): QualityChoice {
  return item.presetId.startsWith("archive-") ? "archive" : item.quality;
}

export function itemArchiveCodec(item: QueueItem): ArchiveCodec {
  return item.presetId === "archive-hevc" ? "hevc" : "av1";
}

export function queueQualityLabel(item: QueueItem): string {
  if (item.presetId.startsWith("archive-")) {
    return item.presetId === "archive-hevc" ? "Archivo HEVC" : "Archivo AV1";
  }
  switch (item.quality) {
    case "ultra":
      return "Nitidez máxima";
    case "balanced":
      return "Equilibrada";
    default:
      return "Máxima";
  }
}

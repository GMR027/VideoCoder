import type { EncoderKind, Orientation, Preset } from "../types";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** index;
  const decimals = index === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[index]}`;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remaining = total % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
  }
  return `${minutes}:${String(remaining).padStart(2, "0")}`;
}

export function formatTimecode(seconds: number, decimals = 1): string {
  const safe = Math.max(0, seconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const secsText = secs
    .toFixed(decimals)
    .padStart(decimals > 0 ? 3 + decimals : 2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${secsText}`
    : `${minutes}:${secsText}`;
}

export function formatFps(fps: number): string {
  if (!Number.isFinite(fps) || fps <= 0) {
    return "—";
  }
  return `${Number.isInteger(fps) ? fps : fps.toFixed(2)} fps`;
}

export function formatBitrate(kbps: number | null): string {
  if (kbps == null) {
    return "Sin techo";
  }
  if (kbps >= 1000) {
    return `${(kbps / 1000).toFixed(kbps % 1000 === 0 ? 0 : 1)} Mbps`;
  }
  return `${Math.round(kbps)} kbps`;
}

export function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function dirName(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? path.slice(0, index) : path;
}

export function shortPath(path: string, maxLength = 54): string {
  if (path.length <= maxLength) {
    return path;
  }
  return `…${path.slice(path.length - maxLength + 1)}`;
}

export function platformLabel(platform: string): string {
  const labels: Record<string, string> = {
    youtube: "YouTube",
    instagram: "Instagram",
    tiktok: "TikTok",
    facebook: "Facebook",
    whatsapp: "WhatsApp",
    archive: "Archivo",
  };
  return labels[platform.toLowerCase()] ?? platform;
}

export function platformColor(platform: string): string {
  const colors: Record<string, string> = {
    youtube: "#ff3b5c",
    instagram: "#e1306c",
    tiktok: "#25f4ee",
    facebook: "#1877f2",
    whatsapp: "#25d366",
    archive: "#a78bfa",
  };
  return colors[platform.toLowerCase()] ?? "#8b5cf6";
}

export function encoderKindLabel(kind: EncoderKind): string {
  const labels: Record<EncoderKind, string> = {
    nvenc: "NVENC",
    qsv: "QSV",
    amf: "AMF",
    vaapi: "VA-API",
    software: "Software",
  };
  return labels[kind] ?? kind;
}

export function orientationForPreset(preset: Preset): Orientation {
  return (preset.video.width ?? 0) >= (preset.video.height ?? 0)
    ? "horizontal"
    : "vertical";
}

export function orientedSize(
  preset: Preset,
  orientation: Orientation,
): { width: number; height: number } | null {
  if (!preset.video.width || !preset.video.height) {
    return null;
  }
  const native = orientationForPreset(preset);
  return orientation === native
    ? { width: preset.video.width, height: preset.video.height }
    : { width: preset.video.height, height: preset.video.width };
}

export function orientationShort(orientation: Orientation): string {
  return orientation === "vertical" ? "9:16" : "16:9";
}

export function encoderNameLabel(name: string): string {
  if (name === "libx264") {
    return "x264";
  }
  if (name === "libx265") {
    return "x265";
  }
  if (name === "libsvtav1") {
    return "SVT-AV1";
  }
  return name;
}

export function newJobId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

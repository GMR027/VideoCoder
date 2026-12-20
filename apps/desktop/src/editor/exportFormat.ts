import type {
  EditorExportAudioCodec,
  EditorExportContainer,
  EditorExportVideoCodec,
  EditorOutputFormat,
} from "./types";

export const EXPORT_CONTAINERS: Array<{
  value: EditorExportContainer;
  label: string;
}> = [
  { value: "mp4", label: "MP4" },
  { value: "mkv", label: "MKV" },
  { value: "webm", label: "WebM" },
];

export const VIDEO_CODECS_BY_CONTAINER: Record<
  EditorExportContainer,
  EditorExportVideoCodec[]
> = {
  mp4: ["h264", "hevc", "av1"],
  mkv: ["h264", "hevc", "av1", "vp9"],
  webm: ["vp9", "av1"],
};

export const AUDIO_CODECS_BY_CONTAINER: Record<
  EditorExportContainer,
  EditorExportAudioCodec[]
> = {
  mp4: ["aac"],
  mkv: ["aac", "opus", "flac"],
  webm: ["opus"],
};

export const AUDIO_BITRATES = [128, 192, 256, 320];

export const VIDEO_CODEC_LABELS: Record<EditorExportVideoCodec, string> = {
  h264: "H.264",
  hevc: "H.265 (HEVC)",
  vp9: "VP9",
  av1: "AV1",
};

export const AUDIO_CODEC_LABELS: Record<EditorExportAudioCodec, string> = {
  aac: "AAC",
  opus: "Opus",
  flac: "FLAC",
};

export function supportsTenBit(codec: EditorExportVideoCodec): boolean {
  return codec === "hevc" || codec === "av1";
}

export function defaultVideoCodec(container: EditorExportContainer): EditorExportVideoCodec {
  return container === "webm" ? "vp9" : "h264";
}

export function defaultAudioCodec(container: EditorExportContainer): EditorExportAudioCodec {
  return container === "webm" ? "opus" : "aac";
}

export function normalizeOutputFormat(
  value: Partial<EditorOutputFormat> | null | undefined,
): EditorOutputFormat {
  const container: EditorExportContainer =
    value?.container === "mkv" || value?.container === "webm"
      ? value.container
      : "mp4";
  const videoOptions = VIDEO_CODECS_BY_CONTAINER[container];
  const videoCodec = videoOptions.includes(
    value?.videoCodec as EditorExportVideoCodec,
  )
    ? (value!.videoCodec as EditorExportVideoCodec)
    : defaultVideoCodec(container);
  const audioOptions = AUDIO_CODECS_BY_CONTAINER[container];
  const audioCodec = audioOptions.includes(
    value?.audioCodec as EditorExportAudioCodec,
  )
    ? (value!.audioCodec as EditorExportAudioCodec)
    : defaultAudioCodec(container);
  const rawBitrate = value?.audioBitrateKbps;
  const audioBitrateKbps =
    audioCodec === "flac" || typeof rawBitrate !== "number" || !Number.isFinite(rawBitrate)
      ? null
      : Math.max(32, Math.min(512, Math.round(rawBitrate)));
  const tenBit = supportsTenBit(videoCodec) && value?.tenBit === true;
  return { container, videoCodec, audioCodec, audioBitrateKbps, tenBit };
}

export function outputExtension(format: EditorOutputFormat): string {
  return format.container;
}

export function outputFormatLabel(format: EditorOutputFormat): string {
  const container = format.container.toUpperCase();
  const video = VIDEO_CODEC_LABELS[format.videoCodec];
  const audio = AUDIO_CODEC_LABELS[format.audioCodec];
  return `${container} · ${video} + ${audio}`;
}

export function outputFormatDetails(format: EditorOutputFormat): string {
  const audio =
    format.audioCodec === "flac"
      ? "FLAC sin pérdida"
      : `${AUDIO_CODEC_LABELS[format.audioCodec]}${
          format.audioBitrateKbps ? ` ${format.audioBitrateKbps} kbps` : ""
        }`;
  const depth = format.tenBit ? " 10 bits" : "";
  return `${format.container.toUpperCase()} · ${VIDEO_CODEC_LABELS[format.videoCodec]}${depth} · ${audio}`;
}

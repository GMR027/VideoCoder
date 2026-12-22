import type { EditorSubtitleCue } from "./types";

function parseTimestamp(raw: string): number | null {
  const value = raw.trim().replace(",", ".");
  const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(value);
  if (!match) {
    return null;
  }
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number((match[4] ?? "0").padEnd(3, "0").slice(0, 3));
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds) ||
    !Number.isFinite(millis)
  ) {
    return null;
  }
  if (minutes >= 60 || seconds >= 60) {
    return null;
  }
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function cleanCueText(lines: string[]): string {
  const joined = lines
    .join("\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .map((line) => decodeEntities(line.trim()))
    .join("\n")
    .trim();
  return joined.replace(/\n{3,}/g, "\n\n");
}

function parseBlocks(
  content: string,
  skipPrefixes: string[],
): EditorSubtitleCue[] {
  const cues: EditorSubtitleCue[] = [];
  const blocks = content.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n");
    const first = lines[0]?.trim() ?? "";
    if (
      skipPrefixes.some((prefix) => first.toUpperCase().startsWith(prefix))
    ) {
      continue;
    }
    let arrowIndex = -1;
    for (let index = 0; index < Math.min(lines.length, 3); index += 1) {
      if (lines[index].includes("-->")) {
        arrowIndex = index;
        break;
      }
    }
    if (arrowIndex < 0) {
      continue;
    }
    const timing = lines[arrowIndex];
    const [left, rightRaw] = timing.split("-->");
    if (!left || !rightRaw) {
      continue;
    }
    const start = parseTimestamp(left);
    // Las líneas VTT pueden traer ajustes después del tiempo final.
    const endToken = rightRaw.trim().split(/\s+/)[0] ?? "";
    const end = parseTimestamp(endToken);
    if (start == null || end == null || end - start <= 0.01) {
      continue;
    }
    const text = cleanCueText(lines.slice(arrowIndex + 1));
    if (!text) {
      continue;
    }
    cues.push({
      startSec: Math.max(0, start),
      endSec: Math.max(start + 0.01, end),
      text,
    });
  }
  cues.sort((left, right) => left.startSec - right.startSec);
  return cues;
}

/** Parsea un archivo SRT o WebVTT a entradas de subtítulo. */
export function parseSubtitleFile(content: string, fileName: string): EditorSubtitleCue[] {
  const normalized = content.replace(/^\uFEFF/, "");
  const isVtt =
    fileName.toLowerCase().endsWith(".vtt") ||
    normalized.trimStart().startsWith("WEBVTT");
  if (isVtt) {
    const withoutHeader = normalized.replace(/^\s*WEBVTT[^\n]*\n/, "");
    return parseBlocks(withoutHeader, ["NOTE", "STYLE", "REGION"]);
  }
  return parseBlocks(normalized, []);
}

/** Agrupa subtítulos por idioma para usarlos como pista. */
export function defaultSubtitleTrackName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return base.replace(/\.(srt|vtt)$/i, "") || "Subtítulos";
}

export const SUBTITLE_LANGUAGES: Array<{ value: string; label: string }> = [
  { value: "spa", label: "Español" },
  { value: "eng", label: "Inglés" },
  { value: "por", label: "Portugués" },
  { value: "fra", label: "Francés" },
  { value: "deu", label: "Alemán" },
  { value: "ita", label: "Italiano" },
  { value: "jpn", label: "Japonés" },
  { value: "und", label: "Sin idioma" },
];

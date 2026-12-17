import { useMemo } from "react";
import type { WaveformData } from "./types";

type Props = {
  waveform: WaveformData | undefined;
  assetDurationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  bars?: number;
  className?: string;
};

/**
 * Forma de onda en barras verticales simétricas para los clips del Estudio.
 * Normaliza la amplitud respecto al percentil 95 del audio para que las
 * grabaciones bajas muestren claramente sus picos y valles.
 */
export function StudioWaveform({
  waveform,
  assetDurationSec,
  trimStartSec,
  trimEndSec,
  bars = 160,
  className,
}: Props) {
  const path = useMemo(() => {
    if (!waveform || waveform.peaksLeft.length === 0) {
      return null;
    }
    const left = waveform.peaksLeft;
    const right =
      waveform.peaksRight.length === left.length
        ? waveform.peaksRight
        : waveform.peaksLeft;
    const length = left.length;
    const total =
      waveform.durationSec > 0.001
        ? waveform.durationSec
        : Math.max(0.001, assetDurationSec);
    const start = Math.max(0, Math.min(total, trimStartSec));
    const end = Math.max(start, Math.min(total, trimEndSec));
    if (end - start <= 0.0001) {
      return null;
    }

    // Referencia dinámica: percentil 95 de los picos de todo el audio.
    const samples = new Array<number>(length);
    for (let index = 0; index < length; index += 1) {
      samples[index] = Math.max(left[index] ?? 0, right[index] ?? 0);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const percentile =
      sorted[Math.min(length - 1, Math.floor(length * 0.95))] ?? 0;
    const reference = Math.max(0.02, percentile);

    const count = Math.max(24, Math.min(520, Math.round(bars)));
    const unit = 1000 / count;
    const gap = Math.min(unit * 0.32, 1.1);
    const barWidth = Math.max(0.5, unit - gap);
    const span = end - start;
    const parts: string[] = [];

    for (let index = 0; index < count; index += 1) {
      const t0 = start + (span * index) / count;
      const t1 = start + (span * (index + 1)) / count;
      const from = Math.max(0, Math.min(length - 1, Math.floor((t0 / total) * length)));
      const to = Math.max(
        from,
        Math.min(length - 1, Math.ceil((t1 / total) * length) - 1),
      );
      let peak = 0;
      if (to <= from) {
        const sampleIndex = Math.max(
          0,
          Math.min(length - 1, Math.round((((t0 + t1) / 2) / total) * (length - 1))),
        );
        peak = samples[sampleIndex] ?? 0;
      } else {
        for (let sampleIndex = from; sampleIndex <= to; sampleIndex += 1) {
          peak = Math.max(peak, samples[sampleIndex] ?? 0);
        }
      }
      const amplitude = Math.min(1, peak / reference);
      const shaped = Math.max(0.035, Math.pow(amplitude, 0.6));
      const half = shaped * 46;
      const x = index * unit + gap / 2;
      const yTop = 50 - half;
      const height = half * 2;
      parts.push(
        `M${x.toFixed(2)} ${yTop.toFixed(2)}h${barWidth.toFixed(2)}v${height.toFixed(2)}h${(-barWidth).toFixed(2)}Z`,
      );
    }
    return parts.join("");
  }, [
    assetDurationSec,
    bars,
    trimEndSec,
    trimStartSec,
    waveform,
  ]);

  if (!path) {
    return null;
  }

  return (
    <svg
      className={`studio-waveform ${className ?? ""}`}
      viewBox="0 0 1000 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line
        className="studio-waveform-axis"
        x1="0"
        y1="50"
        x2="1000"
        y2="50"
      />
      <path className="studio-waveform-bars" d={path} />
    </svg>
  );
}

import { useMemo } from "react";
import type { WaveformData } from "./types";

type Props = {
  waveform: WaveformData | undefined;
  assetDurationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  /** Barras a dibujar; conviene que dependa del ancho del clip. */
  bars?: number;
  className?: string;
};

/**
 * Forma de onda en barras verticales simétricas, como en el Estudio.
 * Normaliza respecto al percentil 95 del audio completo para que las
 * grabaciones bajas muestren claramente sus picos y valles.
 */
export function AudioWaveform({
  waveform,
  assetDurationSec,
  trimStartSec,
  trimEndSec,
  bars = 140,
  className,
}: Props) {
  const reference = useMemo(() => {
    if (!waveform || waveform.peaksLeft.length === 0) {
      return 1;
    }
    const samples = combinedPeaks(waveform);
    const sorted = Array.from(samples).sort((a, b) => a - b);
    const percentile =
      sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
    return Math.max(0.02, percentile);
  }, [waveform]);

  const path = useMemo(() => {
    if (!waveform || waveform.peaksLeft.length === 0) {
      return null;
    }
    const samples = combinedPeaks(waveform);
    const length = samples.length;
    const total =
      waveform.durationSec > 0.001
        ? waveform.durationSec
        : Math.max(0.001, assetDurationSec);
    const start = Math.max(0, Math.min(total, trimStartSec));
    const end = Math.max(start, Math.min(total, trimEndSec));
    const span = end - start;
    if (span <= 0.0001) {
      return null;
    }

    const count = Math.max(12, Math.min(600, Math.round(bars)));
    const unit = 1000 / count;
    const gap = Math.min(unit * 0.32, 1.1);
    const barWidth = Math.max(0.5, unit - gap);
    const parts: string[] = [];

    for (let index = 0; index < count; index += 1) {
      const t0 = start + (span * index) / count;
      const t1 = start + (span * (index + 1)) / count;
      const from = clampIndex(Math.floor((t0 / total) * length), length);
      const to = clampIndex(Math.ceil((t1 / total) * length) - 1, length);
      let peak = 0;
      if (to <= from) {
        peak =
          samples[clampIndex(Math.round(((t0 + t1) / 2 / total) * (length - 1)), length)] ?? 0;
      } else {
        for (let sample = from; sample <= to; sample += 1) {
          peak = Math.max(peak, samples[sample] ?? 0);
        }
      }
      const amplitude = Math.min(1, peak / reference);
      const half = Math.max(0.035, Math.pow(amplitude, 0.6)) * 46;
      const x = index * unit + gap / 2;
      parts.push(
        `M${x.toFixed(2)} ${(50 - half).toFixed(2)}h${barWidth.toFixed(2)}v${(half * 2).toFixed(2)}h${(-barWidth).toFixed(2)}Z`,
      );
    }
    return parts.join("");
  }, [assetDurationSec, bars, reference, trimEndSec, trimStartSec, waveform]);

  if (!path) {
    return null;
  }
  return (
    <svg
      className={`timeline-audio-waveform ${className ?? ""}`}
      viewBox="0 0 1000 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line className="timeline-audio-waveform-axis" x1="0" y1="50" x2="1000" y2="50" />
      <path d={path} />
    </svg>
  );
}

const peaksCache = new WeakMap<WaveformData, Float32Array>();

function combinedPeaks(waveform: WaveformData): Float32Array {
  const cached = peaksCache.get(waveform);
  if (cached) {
    return cached;
  }
  const left = waveform.peaksLeft;
  const right =
    waveform.peaksRight.length === left.length ? waveform.peaksRight : left;
  const samples = new Float32Array(left.length);
  for (let index = 0; index < left.length; index += 1) {
    samples[index] = Math.max(left[index] ?? 0, right[index] ?? 0);
  }
  peaksCache.set(waveform, samples);
  return samples;
}

function clampIndex(value: number, length: number): number {
  return Math.max(0, Math.min(length - 1, value));
}

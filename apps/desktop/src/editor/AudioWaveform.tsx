import { useMemo } from "react";
import type { WaveformData } from "./types";

type Props = {
  waveform: WaveformData | undefined;
  assetDurationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  className?: string;
};

const SAMPLES = 140;

export function AudioWaveform({
  waveform,
  assetDurationSec,
  trimStartSec,
  trimEndSec,
  className,
}: Props) {
  const path = useMemo(() => {
    if (!waveform || waveform.peaksLeft.length === 0) {
      return null;
    }
    const total =
      waveform.durationSec > 0.001
        ? waveform.durationSec
        : Math.max(0.001, assetDurationSec);
    const start = Math.max(0, Math.min(total, trimStartSec));
    const end = Math.max(start, Math.min(total, trimEndSec));
    const length = waveform.peaksLeft.length;
    const top: string[] = [];
    const bottom: string[] = [];

    for (let index = 0; index < SAMPLES; index += 1) {
      const ratio = SAMPLES <= 1 ? 0 : index / (SAMPLES - 1);
      const sourceTime = start + (end - start) * ratio;
      const peakIndex = Math.max(
        0,
        Math.min(length - 1, Math.floor((sourceTime / total) * length)),
      );
      const amplitude = Math.max(
        waveform.peaksLeft[peakIndex] ?? 0,
        waveform.peaksRight[peakIndex] ?? 0,
      );
      const shaped = Math.min(1, Math.pow(Math.max(0, amplitude), 0.7));
      const x = ratio * 1000;
      const height = shaped * 44;
      top.push(`${x.toFixed(1)},${(50 - height).toFixed(1)}`);
      bottom.push(`${x.toFixed(1)},${(50 + height).toFixed(1)}`);
    }

    bottom.reverse();
    return `M ${top.join(" L ")} L ${bottom.join(" L ")} Z`;
  }, [assetDurationSec, trimEndSec, trimStartSec, waveform]);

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
      <path d={path} />
    </svg>
  );
}

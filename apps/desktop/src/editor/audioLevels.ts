import type { EditorProject, WaveformData } from "./types";
import {
  audioClipDuration,
  audioClipEnd,
  audioClipGainAt,
  clampSpeed,
  clipDuration,
  clipEnd,
  findAsset,
  nextClipOnTrack,
  previousClipOnTrack,
  sourceOffsetForClipElapsed,
  transitionDuration,
  videoClipAudioGainAt,
} from "./project";

export interface PreviewAudioLevels {
  left: number;
  right: number;
  peakDbfs: number;
  clipping: boolean;
  duckingActive: boolean;
}

function peakAt(
  waveform: WaveformData | undefined,
  assetDuration: number,
  sourceTime: number,
): { left: number; right: number } {
  if (!waveform || waveform.peaksLeft.length === 0) {
    return { left: 0, right: 0 };
  }
  const total =
    waveform.durationSec > 0.001
      ? waveform.durationSec
      : Math.max(0.001, assetDuration);
  const ratio = Math.max(0, Math.min(0.999999, sourceTime / total));
  const index = Math.floor(ratio * waveform.peaksLeft.length);
  return {
    left: waveform.peaksLeft[index] ?? 0,
    right: waveform.peaksRight[index] ?? waveform.peaksLeft[index] ?? 0,
  };
}

export function computePreviewAudioLevels(
  project: EditorProject,
  time: number,
  waveforms: Record<string, WaveformData>,
): PreviewAudioLevels {
  let left = 0;
  let right = 0;
  let voiceLevel = 0;
  let duckingActive = false;

  interface ActiveExternal {
    left: number;
    right: number;
    baseGain: number;
    trackId: string;
    role: string;
    ducking: EditorProject["audioTracks"][number]["ducking"] | null;
  }
  const externals: ActiveExternal[] = [];

  for (const clip of project.clips) {
    const track = project.videoTracks.find((item) => item.id === clip.trackId);
    if (!track || track.hidden || clip.muted) {
      continue;
    }
    const asset = findAsset(project, clip.assetId);
    if (!asset || !asset.hasAudio) {
      continue;
    }
    if (time < clip.startSec || time >= clipEnd(clip)) {
      continue;
    }
    const duration = Math.max(0.01, clipDuration(clip));
    const elapsed = Math.max(0, time - clip.startSec);
    let gain = videoClipAudioGainAt(clip, elapsed, duration);
    const previous = previousClipOnTrack(project, clip);
    if (clip.transitionIn && previous) {
      const transition = transitionDuration(project, clip);
      if (transition > 0.001 && time < clip.startSec + transition) {
        gain *= Math.max(0, Math.min(1, (time - clip.startSec) / transition));
      }
    }
    const next = nextClipOnTrack(project, clip);
    if (next?.transitionIn) {
      const transition = transitionDuration(project, next);
      const end = clipEnd(clip);
      if (transition > 0.001 && time > end - transition) {
        gain *= Math.max(0, Math.min(1, (end - time) / transition));
      }
    }
    const waveform = waveforms[clip.assetId];
    const peaks = peakAt(
      waveform,
      asset.durationSec,
      clip.trimStartSec + sourceOffsetForClipElapsed(clip, elapsed),
    );
    left += peaks.left * gain;
    right += peaks.right * gain;
  }

  for (const clip of project.audioClips) {
    const track = project.audioTracks.find((item) => item.id === clip.trackId);
    if (!track || track.muted) {
      continue;
    }
    if (time < clip.startSec || time >= audioClipEnd(clip)) {
      continue;
    }
    const asset = findAsset(project, clip.assetId);
    if (!asset) {
      continue;
    }
    const elapsed = Math.max(0, time - clip.startSec);
    const duration = Math.max(0.01, audioClipDuration(clip));
    const gain = audioClipGainAt(clip, track.volume, elapsed, duration);
    const waveform = waveforms[clip.assetId];
    const peaks = peakAt(
      waveform,
      asset.durationSec,
      clip.trimStartSec + elapsed * clampSpeed(clip.speed),
    );
    if (track.role === "voz") {
      voiceLevel = Math.max(voiceLevel, peaks.left * gain, peaks.right * gain);
    }
    externals.push({
      left: peaks.left,
      right: peaks.right,
      baseGain: gain,
      trackId: track.id,
      role: track.role,
      ducking: track.ducking,
    });
  }

  for (const entry of externals) {
    let gain = entry.baseGain;
    if (entry.role !== "voz" && entry.ducking?.enabled) {
      const sensitivity = Math.max(
        0,
        Math.min(1, entry.ducking.sensitivity),
      );
      const threshold = 10 ** ((-30 + sensitivity * 18) / 20);
      if (voiceLevel > threshold) {
        gain *= 10 ** (-entry.ducking.reductionDb / 20);
        duckingActive = true;
      }
    }
    left += entry.left * gain;
    right += entry.right * gain;
  }

  const peak = Math.max(left, right);
  return {
    left,
    right,
    peakDbfs: 20 * Math.log10(Math.max(peak, 0.00001)),
    clipping: left >= 0.999 || right >= 0.999,
    duckingActive,
  };
}

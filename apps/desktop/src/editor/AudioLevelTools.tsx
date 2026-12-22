import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { mediaUrl } from "../lib/media";
import type { AudioLoudness, EditorAudioFx } from "./types";
import { defaultAudioFx, isAudioFxActive } from "./project";
import { IconLoader, IconVolume, IconWarning } from "../components/Icons";

type Props = {
  path: string;
  startSec: number;
  durationSec: number;
  fx: EditorAudioFx;
  showCompare?: boolean;
};

const loudnessCache = new Map<string, Promise<AudioLoudness>>();

function loadLoudness(path: string): Promise<AudioLoudness> {
  const existing = loudnessCache.get(path);
  if (existing) {
    return existing;
  }
  const request = invoke<AudioLoudness>("analyze_audio_loudness", { path });
  request.catch(() => {
    loudnessCache.delete(path);
  });
  loudnessCache.set(path, request);
  return request;
}

export function AudioLevelTools({
  path,
  startSec,
  durationSec,
  fx,
  showCompare = true,
}: Props) {
  const [loudness, setLoudness] = useState<AudioLoudness | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [snippet, setSnippet] = useState<{
    label: string;
    url: string;
  } | null>(null);
  const [rendering, setRendering] = useState<"original" | "fx" | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const fxActive = isAudioFxActive(fx);

  useEffect(() => {
    let cancelled = false;
    setAnalyzing(true);
    setError(null);
    setLoudness(null);
    loadLoudness(path)
      .then((result) => {
        if (!cancelled) {
          setLoudness(result);
        }
      })
      .catch((reason) => {
        if (!cancelled) {
          setError(String(reason));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAnalyzing(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  useEffect(() => {
    setSnippet(null);
    setPreviewError(null);
  }, [
    path,
    startSec,
    fxActive,
    fx.highpassHz,
    fx.denoiseDb,
    fx.compressor,
    fx.eqPreset,
    fx.voiceLeveling,
    fx.deesser,
    fx.gateThresholdDb,
  ]);

  const playSnippet = async (applyFx: boolean) => {
    setRendering(applyFx ? "fx" : "original");
    setPreviewError(null);
    try {
      const file = await invoke<string>("render_audio_preview", {
        path,
        startSec: Math.max(0, startSec),
        durationSec: Math.min(6, Math.max(0.5, durationSec)),
        fx: applyFx ? fx : defaultAudioFx(),
      });
      setSnippet({
        label: applyFx ? "Con efectos" : "Original",
        url: mediaUrl(file),
      });
    } catch (reason) {
      setPreviewError(String(reason));
    } finally {
      setRendering(null);
    }
  };

  const highPeak = loudness != null && loudness.truePeakDbtp > -0.1;

  return (
    <div className="audio-level-panel">
      <div className="audio-level-stats">
        <div>
          <span>Loudness</span>
          <strong>
            {loudness ? `${loudness.integratedLufs.toFixed(1)} LUFS` : "—"}
          </strong>
        </div>
        <div>
          <span>Pico</span>
          <strong>
            {loudness ? `${loudness.truePeakDbtp.toFixed(1)} dBTP` : "—"}
          </strong>
        </div>
        <div>
          <span>Rango</span>
          <strong>
            {loudness ? `${loudness.lraLu.toFixed(1)} LU` : "—"}
          </strong>
        </div>
      </div>

      {analyzing && (
        <div className="audio-level-note">
          <IconLoader size={12} className="spin" /> Midiendo loudness…
        </div>
      )}
      {error && (
        <div className="audio-level-note is-warning">
          <IconWarning size={12} /> No se pudo analizar el audio.
        </div>
      )}
      {loudness && highPeak && (
        <div className="audio-level-warning">
          <IconWarning size={12} />
          <span>
            {loudness.truePeakDbtp > 0
              ? "Pico por encima de 0 dBTP: posible clipping."
              : "Pico muy cerca de 0 dBTP: riesgo de clipping."}
          </span>
        </div>
      )}

      {showCompare && (
        <div className="audio-compare">
          <div className="audio-compare-buttons">
            <button
              type="button"
              className="secondary-button compact"
              disabled={rendering != null}
              onClick={() => void playSnippet(false)}
            >
              <IconVolume size={12} />
              {rendering === "original" ? "Generando…" : "Escuchar original"}
            </button>
            <button
              type="button"
              className="secondary-button compact"
              disabled={rendering != null || !fxActive}
              title={
                fxActive
                  ? "Genera un fragmento con los efectos del clip"
                  : "Aplica un preset de efectos para comparar"
              }
              onClick={() => void playSnippet(true)}
            >
              <IconVolume size={12} />
              {rendering === "fx" ? "Generando…" : "Con efectos"}
            </button>
          </div>
          {previewError && (
            <div className="audio-level-note is-warning">{previewError}</div>
          )}
          {snippet && (
            <div className="audio-compare-player">
              <span>
                {snippet.label} · primeros{" "}
                {Math.min(6, Math.max(0.5, durationSec)).toFixed(1)} s
              </span>
              <audio key={snippet.url} controls autoPlay src={snippet.url} />
            </div>
          )}
          <div className="field-note">
            La vista previa reproduce el fragmento renderizado con FFmpeg; la
            mezcla final se aplica al exportar.
          </div>
        </div>
      )}
    </div>
  );
}

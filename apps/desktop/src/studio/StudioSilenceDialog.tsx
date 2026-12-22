import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  IconLoader,
  IconScissors,
  IconWarning,
  IconX,
} from "../components/Icons";
import {
  applySilenceRemoval,
  findStudioAsset,
  findStudioClip,
} from "./project";
import type {
  AudioSilenceRange,
  StudioProject,
} from "./types";

type Props = {
  project: StudioProject;
  clipId: string | null;
  trackId: string;
  initialScope: "clip" | "track";
  onApply: (
    project: StudioProject,
    summary: { removedSec: number; cutCount: number },
  ) => void;
  onClose: () => void;
};

export function StudioSilenceDialog({
  project,
  clipId,
  trackId,
  initialScope,
  onApply,
  onClose,
}: Props) {
  const selectedClip = clipId ? findStudioClip(project, clipId) : null;
  const [scope, setScope] = useState<"clip" | "track">(
    selectedClip ? initialScope : "track",
  );
  const [thresholdDb, setThresholdDb] = useState(-35);
  const [minSilenceSec, setMinSilenceSec] = useState(0.35);
  const [keepMarginSec, setKeepMarginSec] = useState(0.1);
  const [compact, setCompact] = useState(true);
  const [silencesByAssetId, setSilencesByAssetId] = useState<
    Record<string, AudioSilenceRange[]>
  >({});
  const [analyzedKey, setAnalyzedKey] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const currentKey = `${thresholdDb.toFixed(1)}:${minSilenceSec.toFixed(2)}`;
  const stale = analyzedKey !== currentKey;

  const candidateClips = useMemo(() => {
    if (scope === "clip" && selectedClip) {
      return [selectedClip];
    }
    return project.clips
      .filter((clip) => clip.trackId === trackId && !clip.muted)
      .sort((left, right) => left.startSec - right.startSec);
  }, [project.clips, scope, selectedClip, trackId]);

  const candidateIds = useMemo(
    () => candidateClips.map((clip) => clip.id),
    [candidateClips],
  );
  const neededAssets = useMemo(() => {
    const map = new Map<string, string>();
    for (const clip of candidateClips) {
      const asset = findStudioAsset(project, clip.assetId);
      if (asset) {
        map.set(asset.id, asset.path);
      }
    }
    return map;
  }, [candidateClips, project]);

  const analyze = async () => {
    if (neededAssets.size === 0) {
      setSilencesByAssetId({});
      setAnalyzedKey(currentKey);
      setError(null);
      return;
    }
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setAnalyzing(true);
    setError(null);
    const entries = Array.from(neededAssets.entries());
    const queue = [...entries];
    const collected: Record<string, AudioSilenceRange[]> = {};
    let failure: string | null = null;
    const worker = async () => {
      while (queue.length > 0) {
        const entry = queue.shift();
        if (!entry) {
          return;
        }
        const [assetId, path] = entry;
        try {
          const ranges = await invoke<AudioSilenceRange[]>(
            "detect_audio_silences",
            { path, thresholdDb, minSilenceSec },
          );
          collected[assetId] = ranges;
        } catch (reason) {
          failure = String(reason).replace(/^Error:\s*/, "");
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(2, entries.length) }, () => worker()),
    );
    if (requestRef.current !== requestId) {
      return;
    }
    setAnalyzing(false);
    if (failure) {
      setError(failure);
      return;
    }
    setSilencesByAssetId(collected);
    setAnalyzedKey(currentKey);
  };

  useEffect(() => {
    void analyze();
    // Al cambiar de alcance se vuelve a analizar lo necesario.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, clipId, trackId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const preview = useMemo(() => {
    if (stale || analyzing || error) {
      return null;
    }
    return applySilenceRemoval(
      project,
      candidateIds,
      silencesByAssetId,
      { keepMarginSec, compact },
    );
  }, [
    analyzing,
    candidateIds,
    compact,
    error,
    keepMarginSec,
    project,
    silencesByAssetId,
    stale,
  ]);

  const canApply = Boolean(preview && preview.cutCount > 0 && !analyzing);
  const scopeTrack = project.tracks.find((track) => track.id === trackId);

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="modal studio-export-modal studio-silence-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-silence-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <div className="modal-icon">
              <IconScissors size={16} />
            </div>
            <div>
              <div className="modal-title" id="studio-silence-title">
                Quitar silencios
              </div>
              <div className="studio-export-subtitle">
                {project.name}
                {scopeTrack ? ` · ${scopeTrack.name}` : ""}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button mini"
            onClick={onClose}
            aria-label="Cerrar"
          >
            <IconX size={14} />
          </button>
        </div>

        <div className="studio-silence-intro">
          Detecta las pausas del audio y las recorta conservando un margen para
          que la voz no suene cortada. Los cortes se hacen en la línea de
          tiempo y se pueden deshacer.
        </div>

        <div className="studio-silence-scope">
          {selectedClip && (
            <button
              type="button"
              className={`secondary-button compact ${
                scope === "clip" ? "is-active" : ""
              }`}
              onClick={() => setScope("clip")}
              disabled={analyzing}
            >
              Clip seleccionado
            </button>
          )}
          <button
            type="button"
            className={`secondary-button compact ${
              scope === "track" ? "is-active" : ""
            }`}
            onClick={() => setScope("track")}
            disabled={analyzing}
          >
            Pista activa ({project.clips.filter((clip) => clip.trackId === trackId && !clip.muted).length}{" "}
            clips)
          </button>
        </div>

        <div className="studio-silence-grid">
          <label className="studio-field">
            <span className="studio-field-label">Umbral de silencio</span>
            <span className="field-with-unit">
              <input
                className="studio-number"
                type="number"
                min={-60}
                max={-20}
                step={1}
                value={thresholdDb}
                disabled={analyzing}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value)) {
                    setThresholdDb(Math.max(-60, Math.min(-20, value)));
                  }
                }}
              />
              <em>dBFS</em>
            </span>
          </label>
          <label className="studio-field">
            <span className="studio-field-label">Silencio mínimo</span>
            <span className="field-with-unit">
              <input
                className="studio-number"
                type="number"
                min={0.1}
                max={5}
                step={0.05}
                value={minSilenceSec}
                disabled={analyzing}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value)) {
                    setMinSilenceSec(Math.max(0.1, Math.min(5, value)));
                  }
                }}
              />
              <em>s</em>
            </span>
          </label>
          <label className="studio-field">
            <span className="studio-field-label">Margen a conservar</span>
            <span className="field-with-unit">
              <input
                className="studio-number"
                type="number"
                min={0}
                max={0.5}
                step={0.01}
                value={keepMarginSec}
                disabled={analyzing}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value)) {
                    setKeepMarginSec(Math.max(0, Math.min(0.5, value)));
                  }
                }}
              />
              <em>s</em>
            </span>
          </label>
        </div>

        <label className="field-check studio-silence-compact">
          <input
            type="checkbox"
            checked={compact}
            onChange={(event) => setCompact(event.target.checked)}
          />
          <span>Compactar pista (cierra huecos y desplaza lo posterior)</span>
        </label>
        {compact && (
          <div className="field-note studio-silence-note">
            Al compactar, el audio del clip se adelanta respecto a las demás
            pistas. Si quieres mantener la sincronía, desactívalo.
          </div>
        )}

        <div className="studio-silence-analysis">
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void analyze()}
            disabled={analyzing || neededAssets.size === 0}
          >
            {analyzing ? (
              <>
                <IconLoader size={13} className="spin" /> Analizando…
              </>
            ) : (
              "Analizar silencios"
            )}
          </button>
          {!analyzing && !error && stale && (
            <span className="studio-level-pending">
              Cambiaste los ajustes: vuelve a analizar para ver el recorte.
            </span>
          )}
        </div>

        {error && (
          <div className="studio-send-error">
            <IconWarning size={13} /> {error}
          </div>
        )}
        {!analyzing && !error && preview && (
          <div
            className={`studio-silence-summary ${
              preview.cutCount === 0 ? "is-empty" : ""
            }`}
          >
            {preview.cutCount === 0 ? (
              <span>
                No se detectaron silencios con estos ajustes en{" "}
                {candidateIds.length}{" "}
                {candidateIds.length === 1 ? "clip" : "clips"}.
              </span>
            ) : (
              <>
                <strong>
                  {preview.cutCount} {preview.cutCount === 1 ? "corte" : "cortes"}{" "}
                  · {preview.removedSec.toFixed(1)} s eliminados
                </strong>
                <span>
                  Se editarán {preview.affectedClipIds.length}{" "}
                  {preview.affectedClipIds.length === 1 ? "clip" : "clips"}.
                </span>
              </>
            )}
          </div>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="secondary-button compact"
            onClick={onClose}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="primary-button small"
            disabled={!canApply}
            onClick={() => {
              if (!preview) {
                return;
              }
              onApply(preview.project, {
                removedSec: preview.removedSec,
                cutCount: preview.cutCount,
              });
              onClose();
            }}
          >
            Aplicar recorte
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

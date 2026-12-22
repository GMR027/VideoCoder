import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  IconLoader,
  IconVolume,
  IconWarning,
  IconX,
} from "../components/Icons";
import { formatTimecode } from "../lib/format";
import type { AudioLoudness, StudioProject } from "./types";
import {
  findStudioAsset,
  studioClipDuration,
  volumeForTargetLufs,
} from "./project";

type Props = {
  project: StudioProject;
  initialClipId?: string | null;
  onApply: (updates: { clipId: string; volume: number }[]) => void;
  onClose: () => void;
};

type ClipResult =
  | { status: "analyzing" }
  | { status: "done"; loudness: AudioLoudness }
  | { status: "error"; error: string };

export function StudioLevelDialog({
  project,
  initialClipId,
  onApply,
  onClose,
}: Props) {
  const tracks = useMemo(
    () => new Map(project.tracks.map((track) => [track.id, track])),
    [project.tracks],
  );
  const sortedClips = useMemo(
    () =>
      [...project.clips].sort((left, right) => {
        const leftTrack = project.tracks.findIndex(
          (track) => track.id === left.trackId,
        );
        const rightTrack = project.tracks.findIndex(
          (track) => track.id === right.trackId,
        );
        return leftTrack - rightTrack || left.startSec - right.startSec;
      }),
    [project.clips, project.tracks],
  );
  const defaultSelection = useMemo(() => {
    const selection: Record<string, boolean> = {};
    for (const clip of sortedClips) {
      const track = tracks.get(clip.trackId);
      const audible = !clip.muted && track && !track.muted;
      selection[clip.id] =
        initialClipId != null ? clip.id === initialClipId : Boolean(audible);
    }
    if (initialClipId != null && !selection[initialClipId]) {
      for (const clip of sortedClips) {
        selection[clip.id] = Boolean(!clip.muted && tracks.get(clip.trackId)?.muted === false);
      }
    }
    return selection;
  }, [initialClipId, sortedClips, tracks]);

  const [selected, setSelected] =
    useState<Record<string, boolean>>(defaultSelection);
  const [targetLufs, setTargetLufs] = useState(-18);
  const [targetDraft, setTargetDraft] = useState("-18");
  const [results, setResults] = useState<Record<string, ClipResult>>({});
  const [running, setRunning] = useState(false);
  const cancelledRef = useRef(false);
  const startedRef = useRef(false);

  const analyzeClips = async (clipIds: string[]) => {
    const uniqueIds = Array.from(new Set(clipIds)).filter((id) => {
      const clip = project.clips.find((entry) => entry.id === id);
      return Boolean(clip && findStudioAsset(project, clip.assetId));
    });
    if (uniqueIds.length === 0) {
      return;
    }
    setResults((current) => {
      const next = { ...current };
      for (const id of uniqueIds) {
        next[id] = { status: "analyzing" };
      }
      return next;
    });
    setRunning(true);
    const queue = [...uniqueIds];
    const worker = async () => {
      while (queue.length > 0 && !cancelledRef.current) {
        const id = queue.shift();
        if (!id) {
          return;
        }
        const clip = project.clips.find((entry) => entry.id === id);
        const asset = clip ? findStudioAsset(project, clip.assetId) : null;
        if (!clip || !asset) {
          continue;
        }
        try {
          const loudness = await invoke<AudioLoudness>(
            "analyze_studio_clip_loudness",
            {
              path: asset.path,
              startSec: clip.trimStartSec,
              durationSec: Math.max(
                0.05,
                clip.trimEndSec - clip.trimStartSec,
              ),
              speed: clip.speed,
              fx: clip.fx,
            },
          );
          if (!cancelledRef.current) {
            setResults((current) => ({
              ...current,
              [id]: { status: "done", loudness },
            }));
          }
        } catch (error) {
          if (!cancelledRef.current) {
            setResults((current) => ({
              ...current,
              [id]: {
                status: "error",
                error: String(error).replace(/^Error:\s*/, ""),
              },
            }));
          }
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(2, uniqueIds.length) }, () => worker()),
    );
    if (!cancelledRef.current) {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (startedRef.current) {
      return;
    }
    startedRef.current = true;
    const ids = Object.entries(defaultSelection)
      .filter(([, checked]) => checked)
      .map(([id]) => id);
    void analyzeClips(ids);
    return () => {
      cancelledRef.current = true;
    };
    // Solo se lanza al abrir el diálogo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const toggleClip = (clipId: string, checked: boolean) => {
    setSelected((current) => ({ ...current, [clipId]: checked }));
    if (checked && !results[clipId]) {
      void analyzeClips([clipId]);
    }
  };

  const selectedIds = Object.entries(selected)
    .filter(([, checked]) => checked)
    .map(([id]) => id);
  const parsedTarget =
    targetDraft.trim() === "" ? Number.NaN : Number(targetDraft);
  const effectiveTargetLufs = Number.isFinite(parsedTarget)
    ? Math.max(-30, Math.min(-10, parsedTarget))
    : targetLufs;
  const readyUpdates = selectedIds.flatMap((clipId) => {
    const result = results[clipId];
    if (!result || result.status !== "done") {
      return [];
    }
    const adjustment = volumeForTargetLufs(
      result.loudness.integratedLufs,
      effectiveTargetLufs,
    );
    if (result.loudness.integratedLufs <= -69) {
      return [];
    }
    return [{ clipId, volume: adjustment.volume }];
  });
  const canApply = readyUpdates.length > 0 && !running;
  const commitTarget = (raw: string) => {
    const value = raw.trim() === "" ? Number.NaN : Number(raw);
    if (Number.isFinite(value)) {
      const clamped = Math.max(-30, Math.min(-10, value));
      setTargetLufs(clamped);
      setTargetDraft(String(clamped));
    } else {
      setTargetDraft(String(targetLufs));
    }
  };

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="modal studio-export-modal studio-level-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-level-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <div className="modal-icon">
              <IconVolume size={16} />
            </div>
            <div>
              <div className="modal-title" id="studio-level-title">
                Igualar niveles
              </div>
              <div className="studio-export-subtitle">
                {project.name} · {sortedClips.length}{" "}
                {sortedClips.length === 1 ? "clip" : "clips"}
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

        <div className="studio-level-intro">
          Se mide el loudness de cada clip con su recorte, velocidad y efectos
          actuales, y se ajusta su volumen para acercarlo a un objetivo común.
          El máster y la normalización final se aplican después.
        </div>

        <div className="studio-export-row studio-level-controls">
          <label className="studio-field">
            <span className="studio-field-label">Objetivo (LUFS)</span>
            <input
              className="studio-number"
              type="number"
              min={-30}
              max={-10}
              step={0.5}
              value={targetDraft}
              onChange={(event) => setTargetDraft(event.target.value)}
              onBlur={(event) => commitTarget(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  commitTarget(event.currentTarget.value);
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => {
              cancelledRef.current = false;
              void analyzeClips(selectedIds);
            }}
            disabled={running || selectedIds.length === 0}
          >
            {running ? (
              <>
                <IconLoader size={13} className="spin" /> Analizando…
              </>
            ) : (
              "Reanalizar seleccionados"
            )}
          </button>
        </div>

        <div className="studio-level-list">
          {sortedClips.length === 0 ? (
            <div className="studio-level-empty">
              Añade clips al proyecto para igualar sus niveles.
            </div>
          ) : (
            <table className="studio-level-table">
              <thead>
                <tr>
                  <th aria-label="Seleccionar" />
                  <th>Clip</th>
                  <th>Pista</th>
                  <th>Medido</th>
                  <th>Ganancia</th>
                  <th>Volumen</th>
                </tr>
              </thead>
              <tbody>
                {sortedClips.map((clip) => {
                  const asset = findStudioAsset(project, clip.assetId);
                  const track = tracks.get(clip.trackId);
                  const result = results[clip.id];
                  const loudness =
                    result?.status === "done" ? result.loudness : null;
                  const adjustment = loudness
                    ? volumeForTargetLufs(
                        loudness.integratedLufs,
                        effectiveTargetLufs,
                      )
                    : null;
                  const silent = loudness
                    ? loudness.integratedLufs <= -69
                    : false;
                  const peakRisk =
                    loudness && adjustment
                      ? loudness.truePeakDbtp + adjustment.gainDb > -1
                      : false;
                  return (
                    <tr key={clip.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={Boolean(selected[clip.id])}
                          disabled={running}
                          onChange={(event) =>
                            toggleClip(clip.id, event.target.checked)
                          }
                          aria-label={`Seleccionar ${asset?.name ?? "clip"}`}
                        />
                      </td>
                      <td>
                        <strong>{asset?.name ?? "Audio"}</strong>
                        <span>
                          {formatTimecode(studioClipDuration(clip), 1)}
                          {clip.muted ? " · silenciado" : ""}
                        </span>
                      </td>
                      <td>{track?.name ?? "—"}</td>
                      <td>
                        {!result ? (
                          <span className="studio-level-pending">—</span>
                        ) : result.status === "analyzing" ? (
                          <span className="studio-level-pending">
                            <IconLoader size={12} className="spin" />{" "}
                            Midiendo…
                          </span>
                        ) : result.status === "error" ? (
                          <span
                            className="studio-level-error"
                            title={result.error}
                          >
                            <IconWarning size={12} /> Error
                          </span>
                        ) : (
                          <span>
                            {result.loudness.integratedLufs.toFixed(1)} LUFS
                          </span>
                        )}
                      </td>
                      <td>
                        {adjustment && !silent ? (
                          <span>
                            {adjustment.gainDb >= 0 ? "+" : ""}
                            {adjustment.gainDb.toFixed(1)} dB
                            {adjustment.clamped ? " *" : ""}
                          </span>
                        ) : silent ? (
                          <span className="studio-level-pending">Silencio</span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {adjustment && !silent ? (
                          <>
                            <span>
                              {Math.round(adjustment.volume * 100)} %
                            </span>
                            {peakRisk && (
                              <span
                                className="studio-level-warning"
                                title="El pico real superaría −1 dBTP"
                              >
                                <IconWarning size={11} /> Pico
                              </span>
                            )}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <div className="field-note studio-level-note">
          * La ganancia se limita a −24 / +12 dB. Los clips silenciosos se
          omiten. Revisa el aviso de pico antes de aplicar.
        </div>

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
            title={
              canApply
                ? "Aplicar los niveles propuestos"
                : running
                  ? "Espera a que termine el análisis"
                  : "Selecciona al menos un clip analizado"
            }
            onClick={() => {
              onApply(readyUpdates);
              onClose();
            }}
          >
            Aplicar niveles ({readyUpdates.length})
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

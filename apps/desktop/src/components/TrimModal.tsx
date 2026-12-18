import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { mediaUrl } from "../lib/media";
import type { TrimRange } from "../types";
import { formatTimecode } from "../lib/format";
import {
  PREVIEW_RESOLUTIONS,
  normalizePreviewResolution,
  previewHeightFor,
  type PreviewResolution,
} from "../editor/previewResolution";
import {
  IconFilm,
  IconFolder,
  IconLoader,
  IconMusic,
  IconPause,
  IconPlay,
  IconVideo,
  IconWarning,
  IconX,
} from "./Icons";

export type TrimPlacement = "cursor" | "end";

export type TrimDestinationTrack = {
  id: string;
  label: string;
  disabled?: boolean;
};

export type TrimDestination = {
  tracks: TrimDestinationTrack[];
  initialTrackId?: string | null;
  initialPlacement?: TrimPlacement;
  cursorSec: number;
  onApply: (trim: TrimRange, trackId: string, placement: TrimPlacement) => void;
};

type Props = {
  path: string;
  title: string;
  durationSec: number;
  maxDurationSec: number | null;
  initialTrim: TrimRange | null;
  poster?: string | null;
  kind?: "video" | "audio";
  previewResolution?: PreviewResolution;
  destination?: TrimDestination;
  onApply?: (trim: TrimRange) => void;
  onClose: () => void;
  onOpenExternal: () => void;
};

const MIN_TRIM_SEC = 0.5;
const STORYBOARD_COUNT = 12;

export function TrimModal({
  path,
  title,
  durationSec,
  maxDurationSec,
  initialTrim,
  poster,
  kind = "video",
  previewResolution = "auto",
  destination,
  onApply,
  onClose,
  onOpenExternal,
}: Props) {
  const duration = Math.max(0.5, durationSec);
  const defaultEnd = Math.min(duration, maxDurationSec ?? duration);
  const initialStart = clamp(
    initialTrim?.startSec ?? 0,
    0,
    Math.max(0, defaultEnd - MIN_TRIM_SEC),
  );
  const initialEnd = clamp(
    initialTrim?.endSec ?? defaultEnd,
    initialStart + MIN_TRIM_SEC,
    Math.min(
      duration,
      initialStart + (maxDurationSec ?? duration),
    ),
  );

  const [trimStart, setTrimStart] = useState(initialStart);
  const [trimEnd, setTrimEnd] = useState(initialEnd);
  const [currentTime, setCurrentTime] = useState(initialStart);
  const [playing, setPlaying] = useState(false);
  const [dragKind, setDragKind] = useState<"start" | "end" | null>(null);
  const [storyboard, setStoryboard] = useState<string[]>([]);
  const [storyboardLoading, setStoryboardLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [resolution, setResolution] = useState<PreviewResolution>(() =>
    normalizePreviewResolution(previewResolution),
  );
  const [proxyPath, setProxyPath] = useState<string | null>(null);
  const [proxyLoading, setProxyLoading] = useState(false);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const previewHeight = previewHeightFor(resolution);
  const [destinationTrackId, setDestinationTrackId] = useState(() => {
    if (!destination) {
      return "";
    }
    const initial = destination.tracks.find(
      (track) => track.id === destination.initialTrackId && !track.disabled,
    );
    return (
      (initial ?? destination.tracks.find((track) => !track.disabled))?.id ??
      ""
    );
  });
  const [placement, setPlacement] = useState<TrimPlacement>(
    destination?.initialPlacement ?? "cursor",
  );

  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const trimRef = useRef({ start: initialStart, end: initialEnd });
  const selectionPlayRef = useRef(false);
  const restoreStateRef = useRef<{ time: number; playing: boolean } | null>(
    null,
  );
  const selectedTrack =
    destination?.tracks.find((track) => track.id === destinationTrackId) ??
    null;
  const canApplyDestination =
    !destination || Boolean(selectedTrack && !selectedTrack.disabled);

  const setRange = useCallback(
    (start: number, end: number) => {
      const safeStart = clamp(start, 0, Math.max(0, duration - MIN_TRIM_SEC));
      const safeEnd = clamp(end, safeStart + MIN_TRIM_SEC, duration);
      trimRef.current = { start: safeStart, end: safeEnd };
      setTrimStart(safeStart);
      setTrimEnd(safeEnd);
    },
    [duration],
  );

  const seek = useCallback((seconds: number) => {
    const media = mediaRef.current;
    const time = clamp(seconds, 0, duration);
    setCurrentTime(time);
    if (media) {
      media.currentTime = time;
    }
  }, [duration]);

  useEffect(() => {
    if (kind === "audio") {
      setStoryboard([]);
      setStoryboardLoading(false);
      return;
    }
    let disposed = false;
    setStoryboardLoading(true);
    invoke<string[]>("generate_storyboard", {
      path,
      count: STORYBOARD_COUNT,
    })
      .then((frames) => {
        if (!disposed) {
          setStoryboard(Array.isArray(frames) ? frames : []);
        }
      })
      .catch(() => {
        if (!disposed) {
          setStoryboard([]);
        }
      })
      .finally(() => {
        if (!disposed) {
          setStoryboardLoading(false);
        }
      });

    return () => {
      disposed = true;
    };
  }, [path, kind]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!dragKind) {
      return;
    }

    const onMove = (event: PointerEvent) => {
      const track = timelineRef.current;
      if (!track) {
        return;
      }
      const rect = track.getBoundingClientRect();
      const time = clamp(
        ((event.clientX - rect.left) / rect.width) * duration,
        0,
        duration,
      );
      const current = trimRef.current;

      if (dragKind === "start") {
        let start = clamp(time, 0, duration - MIN_TRIM_SEC);
        let end = current.end;
        const selected = current.end - current.start;
        if (maxDurationSec && selected >= maxDurationSec - 0.05) {
          end = Math.min(duration, start + maxDurationSec);
          if (end - start < maxDurationSec) {
            start = Math.max(0, end - maxDurationSec);
          }
        } else {
          if (start > end - MIN_TRIM_SEC) {
            end = Math.min(duration, start + MIN_TRIM_SEC);
          }
          if (maxDurationSec && end - start > maxDurationSec) {
            end = start + maxDurationSec;
          }
        }
        setRange(start, end);
        seek(start);
      } else {
        let end = clamp(time, current.start + MIN_TRIM_SEC, duration);
        if (maxDurationSec && end - current.start > maxDurationSec) {
          end = current.start + maxDurationSec;
        }
        setRange(current.start, end);
        seek(Math.max(current.start, end - 0.05));
      }
    };

    const onUp = () => setDragKind(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragKind, duration, maxDurationSec, seek, setRange]);

  const beginDrag = (handle: "start" | "end") => {
    const media = mediaRef.current;
    if (media) {
      media.pause();
    }
    selectionPlayRef.current = false;
    setPlaying(false);
    setDragKind(handle);
  };

  const togglePlay = () => {
    const media = mediaRef.current;
    if (!media) {
      return;
    }
    selectionPlayRef.current = false;
    if (media.paused) {
      if (currentTime < trimStart || currentTime >= trimEnd) {
        seek(trimStart);
      }
      void media.play();
    } else {
      media.pause();
    }
  };

  const playSelection = () => {
    const media = mediaRef.current;
    if (!media) {
      return;
    }
    seek(trimStart);
    selectionPlayRef.current = true;
    void media.play();
  };

  const commitStart = (value: number) => {
    let start = clamp(value, 0, duration - MIN_TRIM_SEC);
    let end = trimEnd;
    if (start > end - MIN_TRIM_SEC) {
      end = Math.min(duration, start + MIN_TRIM_SEC);
    }
    if (maxDurationSec && end - start > maxDurationSec) {
      end = start + maxDurationSec;
    }
    setRange(start, end);
    seek(start);
  };

  const commitEnd = (value: number) => {
    let end = clamp(value, trimStart + MIN_TRIM_SEC, duration);
    if (maxDurationSec && end - trimStart > maxDurationSec) {
      end = trimStart + maxDurationSec;
    }
    setRange(trimStart, end);
    seek(Math.max(trimStart, end - 0.05));
  };

  const reset = () => {
    const end = Math.min(duration, maxDurationSec ?? duration);
    setRange(0, end);
    seek(0);
  };

  useEffect(() => {
    setFailed(false);
    setProxyPath(null);
    setProxyError(null);
    restoreStateRef.current = null;
  }, [path, kind]);

  useEffect(() => {
    if (kind === "audio") {
      setProxyLoading(false);
      setProxyError(null);
      return;
    }
    if (previewHeight === null) {
      const media = mediaRef.current;
      if (media) {
        restoreStateRef.current = {
          time: media.currentTime,
          playing: !media.paused && !media.ended,
        };
      }
      setProxyLoading(false);
      setProxyError(null);
      setProxyPath(null);
      return;
    }

    let disposed = false;
    setProxyLoading(true);
    setProxyError(null);
    void invoke<string>("generate_preview_proxy", {
      path,
      maxHeight: previewHeight,
    })
      .then((generated) => {
        if (disposed) {
          return;
        }
        const media = mediaRef.current;
        if (media) {
          restoreStateRef.current = {
            time: media.currentTime,
            playing: !media.paused && !media.ended,
          };
        }
        setProxyPath(generated);
        setFailed(false);
      })
      .catch((error) => {
        if (!disposed) {
          setProxyError(String(error));
        }
      })
      .finally(() => {
        if (!disposed) {
          setProxyLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, [kind, path, previewHeight]);

  const generateProxy = async () => {
    setProxyLoading(true);
    setProxyError(null);
    try {
      const generated = await invoke<string>("generate_preview_proxy", {
        path,
        maxHeight: previewHeight ?? 720,
      });
      const media = mediaRef.current;
      if (media) {
        restoreStateRef.current = {
          time: media.currentTime,
          playing: !media.paused && !media.ended,
        };
      }
      setProxyPath(generated);
      setFailed(false);
    } catch (error) {
      setProxyError(String(error));
    } finally {
      setProxyLoading(false);
    }
  };

  const changeResolution = (next: PreviewResolution) => {
    if (next === resolution) {
      return;
    }
    const media = mediaRef.current;
    if (media) {
      restoreStateRef.current = {
        time: media.currentTime,
        playing: !media.paused && !media.ended,
      };
    }
    setResolution(next);
  };

  const handleLoadedMetadata = (media: HTMLMediaElement) => {
    const restore = restoreStateRef.current;
    restoreStateRef.current = null;
    const target = restore?.time ?? currentTime;
    if (target > 0.01) {
      const bounded = Math.min(target, media.duration || duration);
      try {
        media.currentTime = bounded;
      } catch {
        // El video puede no permitir saltos hasta tener metadatos completos.
      }
      setCurrentTime(Math.min(bounded, duration));
    }
    if (restore?.playing) {
      void media.play().catch(() => setPlaying(false));
    }
  };

  const apply = () => {
    const trim = {
      startSec: round(trimStart),
      endSec: round(trimEnd),
    };
    if (destination) {
      if (!selectedTrack || selectedTrack.disabled) {
        return;
      }
      destination.onApply(trim, selectedTrack.id, placement);
      return;
    }
    onApply?.(trim);
  };

  const startPercent = (trimStart / duration) * 100;
  const endPercent = (trimEnd / duration) * 100;
  const playheadPercent = (currentTime / duration) * 100;
  const selectedDuration = trimEnd - trimStart;
  const videoSrc = proxyPath ? mediaUrl(proxyPath) : mediaUrl(path);
  const modalTitle = destination
    ? kind === "audio"
      ? "Recortar y añadir audio"
      : "Recortar y añadir video"
    : kind === "audio"
      ? "Recortar audio"
      : "Recortar video";

  return (
    <div
      className="trim-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="trim-modal"
        role="dialog"
        aria-modal="true"
        aria-label={modalTitle}
      >
        <div className="trim-head">
          <div className="trim-title-group">
            <span className="trim-icon">
              {kind === "audio" ? (
                <IconMusic size={16} />
              ) : (
                <IconFilm size={16} />
              )}
            </span>
            <div className="trim-title-text">
              <div className="trim-title">{modalTitle}</div>
              <div className="trim-subtitle" title={path}>
                {title} · {formatTimecode(duration)}
              </div>
            </div>
          </div>
          <div className="trim-head-actions">
            {kind !== "audio" && (
              <label
                className="trim-quality"
                title="Resolución de la vista previa del recorte"
              >
                <span>Vista previa</span>
                <select
                  value={resolution}
                  onChange={(event) =>
                    changeResolution(
                      normalizePreviewResolution(event.target.value),
                    )
                  }
                >
                  {PREVIEW_RESOLUTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.value === "auto"
                        ? "Automática (720p)"
                        : option.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              className="icon-button"
              onClick={onClose}
              aria-label="Cerrar recorte"
            >
              <IconX size={17} />
            </button>
          </div>
        </div>

        <div className="trim-preview">
          {failed ? (
            <div className="trim-video-error">
              <IconWarning size={24} />
              <div>
                <strong>
                  {kind === "audio"
                    ? "No se puede reproducir este audio en la app."
                    : "No se puede reproducir este formato en la app."}
                </strong>
                <p>
                  {kind === "audio"
                    ? "La línea de tiempo sigue funcionando. Abre el audio en el reproductor del sistema si quieres escucharlo."
                    : "El filmstrip y la línea de tiempo siguen funcionando. Genera una vista previa o abre el video en el reproductor del sistema."}
                </p>
                {proxyError && <p className="trim-proxy-error">{proxyError}</p>}
                <div className="trim-error-actions">
                  {kind !== "audio" && !proxyPath && (
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() => void generateProxy()}
                      disabled={proxyLoading}
                    >
                      {proxyLoading ? (
                        <>
                          <IconLoader size={14} className="spin" /> Generando…
                        </>
                      ) : (
                        <>
                          <IconVideo size={15} /> Generar vista previa
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={onOpenExternal}
                  >
                    <IconFolder size={15} /> Reproductor del sistema
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {kind === "audio" ? (
                <>
                  <audio
                    ref={(node) => {
                      mediaRef.current = node;
                    }}
                    className="trim-audio-element"
                    src={videoSrc}
                    preload="metadata"
                    onTimeUpdate={(event) => {
                      const media = event.currentTarget;
                      setCurrentTime(media.currentTime);
                      if (
                        selectionPlayRef.current &&
                        media.currentTime >= trimEnd - 0.02
                      ) {
                        media.pause();
                        selectionPlayRef.current = false;
                        setCurrentTime(trimEnd);
                      }
                    }}
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onEnded={() => setPlaying(false)}
                    onError={() => {
                      setPlaying(false);
                      setFailed(true);
                    }}
                  />
                  <div className="trim-audio-preview" aria-hidden="true">
                    <span className="trim-audio-icon">
                      <IconMusic size={28} />
                    </span>
                    <strong>{title}</strong>
                    <span>Audio · {formatTimecode(duration)}</span>
                  </div>
                </>
              ) : (
                <video
                  key={proxyPath ?? "source"}
                  ref={(node) => {
                    mediaRef.current = node;
                  }}
                  className="trim-video"
                  src={videoSrc}
                  poster={poster ?? undefined}
                  preload="metadata"
                  playsInline
                  onLoadedMetadata={(event) =>
                    handleLoadedMetadata(event.currentTarget)
                  }
                  onTimeUpdate={(event) => {
                    const video = event.currentTarget;
                    setCurrentTime(video.currentTime);
                    if (
                      selectionPlayRef.current &&
                      video.currentTime >= trimEnd - 0.02
                    ) {
                      video.pause();
                      selectionPlayRef.current = false;
                      setCurrentTime(trimEnd);
                    }
                  }}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onEnded={() => setPlaying(false)}
                  onError={() => {
                    setPlaying(false);
                    setFailed(true);
                  }}
                />
              )}
              <button
                type="button"
                className="trim-play-toggle"
                onClick={togglePlay}
                aria-label={playing ? "Pausar" : "Reproducir"}
              >
                {playing ? <IconPause size={20} /> : <IconPlay size={20} />}
              </button>
              <span className="trim-time-readout">
                {formatTimecode(currentTime)} / {formatTimecode(duration)}
              </span>
              {proxyLoading && previewHeight !== null && (
                <span className="trim-proxy-badge">
                  <IconLoader size={12} className="spin" /> Preparando{" "}
                  {previewHeight}p…
                </span>
              )}
            </>
          )}
        </div>

        {kind !== "audio" && (
          <div className="trim-filmstrip">
            {storyboardLoading
              ? Array.from({ length: STORYBOARD_COUNT }, (_, index) => (
                  <div className="trim-frame skeleton" key={index} />
                ))
              : storyboard.map((frame, index) => {
                  const time = (duration * (index + 0.5)) / storyboard.length;
                  const selected = time >= trimStart && time <= trimEnd;
                  return (
                    <button
                      key={`${frame.slice(-16)}-${index}`}
                      type="button"
                      className={`trim-frame ${selected ? "is-selected" : ""}`}
                      onClick={() => seek(time)}
                      title={`Ir a ${formatTimecode(time)}`}
                    >
                      <img src={frame} alt="" draggable={false} />
                    </button>
                  );
                })}
          </div>
        )}

        <div
          className="trim-track"
          ref={timelineRef}
          onPointerDown={(event) => {
            if ((event.target as HTMLElement).closest(".trim-handle")) {
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            const time = clamp(
              ((event.clientX - rect.left) / rect.width) * duration,
              0,
              duration,
            );
            seek(time);
          }}
        >
          <div
            className="trim-selection"
            style={{
              left: `${startPercent}%`,
              width: `${endPercent - startPercent}%`,
            }}
          />
          <div
            className="trim-playhead"
            style={{ left: `${playheadPercent}%` }}
          />
          <button
            type="button"
            className="trim-handle is-start"
            style={{ left: `${startPercent}%` }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              beginDrag("start");
            }}
            onKeyDown={(event) => nudgeHandle(event, "start", trimStart, setRange, trimRef, maxDurationSec, duration, seek)}
            aria-label="Inicio del recorte"
          />
          <button
            type="button"
            className="trim-handle is-end"
            style={{ left: `${endPercent}%` }}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              beginDrag("end");
            }}
            onKeyDown={(event) => nudgeHandle(event, "end", trimEnd, setRange, trimRef, maxDurationSec, duration, seek)}
            aria-label="Fin del recorte"
          />
        </div>

        <div className="trim-fields">
          <TimeField
            label="Inicio"
            value={trimStart}
            onCommit={commitStart}
          />
          <TimeField label="Fin" value={trimEnd} onCommit={commitEnd} />
          <div className="trim-duration">
            <span>Duración</span>
            <strong>{formatTimecode(selectedDuration)}</strong>
            {maxDurationSec && (
              <small>Máx. {formatTimecode(maxDurationSec)}</small>
            )}
          </div>
        </div>

        {destination && (
          <div className="trim-destination">
            <label className="trim-field">
              <span>Pista destino</span>
              <select
                value={destinationTrackId}
                onChange={(event) =>
                  setDestinationTrackId(event.target.value)
                }
                disabled={
                  !destination.tracks.some((track) => !track.disabled)
                }
              >
                {destination.tracks.map((track) => (
                  <option
                    key={track.id}
                    value={track.id}
                    disabled={track.disabled}
                  >
                    {track.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="trim-field trim-placement">
              <span>Posición</span>
              <div className="segmented">
                <button
                  type="button"
                  className={placement === "cursor" ? "is-active" : ""}
                  onClick={() => setPlacement("cursor")}
                >
                  En el cursor ({formatTimecode(destination.cursorSec)})
                </button>
                <button
                  type="button"
                  className={placement === "end" ? "is-active" : ""}
                  onClick={() => setPlacement("end")}
                >
                  Al final de la pista
                </button>
              </div>
            </div>
            {!canApplyDestination && (
              <div className="trim-warning">
                <IconWarning size={14} />
                <span>
                  No hay una pista disponible. Desbloquea una capa o crea una
                  nueva para añadir el recorte.
                </span>
              </div>
            )}
            {canApplyDestination && placement === "cursor" && (
              <div className="trim-destination-note">
                Se colocará en el cursor actual. Si la pista está ocupada en ese
                punto, se añadirá al final.
              </div>
            )}
          </div>
        )}

        <div className="trim-actions">
          <div className="trim-actions-left">
            <button
              type="button"
              className="secondary-button compact"
              onClick={playSelection}
              disabled={failed}
            >
              <IconPlay size={14} /> Reproducir selección
            </button>
            <button
              type="button"
              className="link-button trim-reset"
              onClick={reset}
            >
              Restablecer
            </button>
          </div>
          <div className="trim-actions-right">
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
              onClick={apply}
              disabled={!canApplyDestination}
            >
              {destination
                ? selectedTrack
                  ? `Añadir recorte a ${selectedTrack.label}`
                  : "Añadir recorte"
                : "Aplicar recorte"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function TimeField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(formatTimecode(value));

  useEffect(() => {
    setText(formatTimecode(value));
  }, [value]);

  const commit = () => {
    const parsed = parseTimecode(text);
    if (parsed == null) {
      setText(formatTimecode(value));
      return;
    }
    onCommit(parsed);
  };

  return (
    <label className="trim-field">
      <span>{label}</span>
      <input
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
        spellCheck={false}
        inputMode="decimal"
      />
    </label>
  );
}

function nudgeHandle(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  kind: "start" | "end",
  value: number,
  setRange: (start: number, end: number) => void,
  trimRef: { current: { start: number; end: number } },
  maxDurationSec: number | null,
  duration: number,
  seek: (seconds: number) => void,
) {
  const step = event.shiftKey ? 5 : 1;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
    return;
  }
  event.preventDefault();
  const delta = event.key === "ArrowRight" ? step : -step;
  const current = trimRef.current;

  if (kind === "start") {
    let start = clamp(value + delta, 0, duration - MIN_TRIM_SEC);
    let end = current.end;
    if (start > end - MIN_TRIM_SEC) {
      end = Math.min(duration, start + MIN_TRIM_SEC);
    }
    if (maxDurationSec && end - start > maxDurationSec) {
      end = start + maxDurationSec;
    }
    setRange(start, end);
    seek(start);
  } else {
    let end = clamp(value + delta, current.start + MIN_TRIM_SEC, duration);
    if (maxDurationSec && end - current.start > maxDurationSec) {
      end = current.start + maxDurationSec;
    }
    setRange(current.start, end);
    seek(Math.max(current.start, end - 0.05));
  }
}

function parseTimecode(raw: string): number | null {
  const parts = raw.trim().split(":");
  if (parts.length === 0 || parts.length > 3) {
    return null;
  }
  const values = parts.map((part) => Number(part.replace(",", ".")));
  if (values.some((value) => !Number.isFinite(value) || value < 0)) {
    return null;
  }
  if (values.length === 1) {
    return values[0];
  }
  if (values.length === 2) {
    return values[0] * 60 + values[1];
  }
  return values[0] * 3600 + values[1] * 60 + values[2];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { formatTimecode } from "../lib/format";
import {
  IconLoader,
  IconMic,
  IconMusic,
  IconPause,
  IconPlay,
  IconPlus,
  IconScissors,
  IconSkipBack,
  IconTrash,
  IconVolume,
  IconVolumeOff,
} from "../components/Icons";
import {
  STUDIO_MAX_VOLUME,
  clampSpeed,
  findStudioAsset,
  findStudioClip,
  studioClipDuration,
} from "./project";
import { StudioWaveform } from "./StudioWaveform";
import type {
  StudioClip,
  StudioProject,
  StudioTrack,
  WaveformData,
} from "./types";

export type StudioTrimPatch = {
  startSec?: number;
  trimStartSec?: number;
  trimEndSec?: number;
};

type Props = {
  project: StudioProject;
  selectedClipId: string | null;
  activeTrackId: string;
  currentTime: number;
  playing: boolean;
  duration: number;
  pxPerSec: number;
  waveforms: Record<string, WaveformData>;
  missing: Set<string>;
  mixPreparing: boolean;
  mixError: string | null;
  canSplit: boolean;
  onSelectClip: (clipId: string | null) => void;
  onSelectTrack: (trackId: string) => void;
  onSeek: (time: number) => void;
  onTogglePlay: () => void;
  onGoToStart: () => void;
  onOpenRecord: () => void;
  onZoomChange: (pxPerSec: number) => void;
  onMoveClipLive: (
    clipId: string,
    patch: { startSec?: number; trackId?: string },
  ) => void;
  onChangeTrack: (
    trackId: string,
    patch: Partial<StudioTrack>,
    live?: boolean,
  ) => void;
  onAddTrack: () => void;
  onTrimClipLive: (clipId: string, patch: StudioTrimPatch) => void;
  onFadeClipLive: (
    clipId: string,
    patch: { fadeInSec?: number; fadeOutSec?: number },
  ) => void;
  onClipEditStart: () => void;
  onSplit: () => void;
  onDelete: () => void;
  onToggleSelectedMute: () => void;
};

const LANE_HEIGHT = 86;
const TRACK_HEADER_WIDTH = 132;
const MIN_ZOOM = 12;
const MAX_ZOOM = 320;

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function chooseTickStep(pxPerSec: number): number {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const step of steps) {
    if (step * pxPerSec >= 66) {
      return step;
    }
  }
  return 900;
}

function tickLabel(seconds: number, showTenths: boolean): string {
  if (showTenths) {
    const minutes = Math.floor(seconds / 60);
    const rest = seconds - minutes * 60;
    return `${minutes}:${rest.toFixed(1).padStart(4, "0")}`;
  }
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function roleLabel(role: string): string {
  if (role === "voz") {
    return "Voz";
  }
  if (role === "musica") {
    return "Música";
  }
  if (role === "efectos") {
    return "FX";
  }
  return "";
}

export function attachWindowDrag(
  onMove: (event: PointerEvent) => void,
  onEnd?: () => void,
) {
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    document.body.classList.remove("studio-dragging");
    onEnd?.();
  };
  document.body.classList.add("studio-dragging");
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

export function StudioTimeline({
  project,
  selectedClipId,
  activeTrackId,
  currentTime,
  playing,
  duration,
  pxPerSec,
  waveforms,
  missing,
  mixPreparing,
  mixError,
  canSplit,
  onSelectClip,
  onSelectTrack,
  onSeek,
  onTogglePlay,
  onGoToStart,
  onOpenRecord,
  onZoomChange,
  onMoveClipLive,
  onChangeTrack,
  onAddTrack,
  onTrimClipLive,
  onFadeClipLive,
  onClipEditStart,
  onSplit,
  onDelete,
  onToggleSelectedMute,
}: Props) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const lanesRef = useRef<HTMLDivElement | null>(null);
  const zoomAnchorRef = useRef<{ time: number; offset: number } | null>(null);
  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const [panning, setPanning] = useState(false);
  const [fadingId, setFadingId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [viewportWidth, setViewportWidth] = useState(800);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const delta =
        event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2
            ? event.deltaY * 100
            : event.deltaY;
      if (Math.abs(delta) < 0.001) {
        return;
      }
      const next = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, pxPerSec * Math.exp(-delta * 0.0015)),
      );
      if (Math.abs(next - pxPerSec) < 0.001) {
        return;
      }
      const scroll = scrollRef.current;
      if (scroll) {
        const bounds = scroll.getBoundingClientRect();
        const offset = Math.max(
          TRACK_HEADER_WIDTH,
          Math.min(bounds.width, event.clientX - bounds.left),
        );
        zoomAnchorRef.current = {
          time: Math.max(
            0,
            (scroll.scrollLeft + offset - TRACK_HEADER_WIDTH) / pxPerSec,
          ),
          offset,
        };
      }
      onZoomChange(next);
    };
    section.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      section.removeEventListener("wheel", onWheel);
    };
  }, [onZoomChange, pxPerSec]);

  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    const scroll = scrollRef.current;
    if (!anchor || !scroll) {
      return;
    }
    const maxScroll = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
    scroll.scrollLeft = Math.min(
      maxScroll,
      Math.max(
        0,
        anchor.time * pxPerSec + TRACK_HEADER_WIDTH - anchor.offset,
      ),
    );
    zoomAnchorRef.current = null;
  }, [pxPerSec]);

  const beginPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 1) {
      return;
    }
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
    };
    setPanning(true);
    const move = (moveEvent: PointerEvent) => {
      const pan = panRef.current;
      if (!pan || moveEvent.pointerId !== pan.pointerId) {
        return;
      }
      moveEvent.preventDefault();
      element.scrollLeft = pan.scrollLeft - (moveEvent.clientX - pan.startX);
      element.scrollTop = pan.scrollTop - (moveEvent.clientY - pan.startY);
    };
    const up = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== panRef.current?.pointerId) {
        return;
      }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      panRef.current = null;
      setPanning(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const update = () => setViewportWidth(element.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const timelineWidth = Math.max(
    viewportWidth - TRACK_HEADER_WIDTH,
    Math.ceil(Math.max(duration, 8) * pxPerSec) + 120,
  );
  const tickStep = chooseTickStep(pxPerSec);
  const ticks = useMemo(() => {
    const count = Math.floor(timelineWidth / pxPerSec / tickStep) + 1;
    return Array.from({ length: count }, (_, index) => index * tickStep);
  }, [pxPerSec, tickStep, timelineWidth]);

  useEffect(() => {
    if (!playing) {
      return;
    }
    const element = scrollRef.current;
    if (!element || element.scrollWidth <= element.clientWidth) {
      return;
    }
    const x = TRACK_HEADER_WIDTH + currentTime * pxPerSec;
    const visibleLeft = element.scrollLeft + TRACK_HEADER_WIDTH;
    if (
      x < visibleLeft + 40 ||
      x > element.scrollLeft + element.clientWidth - 90
    ) {
      element.scrollLeft = Math.max(
        0,
        x - TRACK_HEADER_WIDTH - 140,
      );
    }
  }, [currentTime, playing, pxPerSec]);

  const selectedClip = selectedClipId
    ? findStudioClip(project, selectedClipId)
    : null;
  const hasClips = project.clips.length > 0;

  const timeAtClientX = (clientX: number): number => {
    const content = contentRef.current;
    if (!content) {
      return 0;
    }
    const rect = content.getBoundingClientRect();
    return clamp(
      (clientX - rect.left - TRACK_HEADER_WIDTH) / pxPerSec,
      0,
      Math.max(0, duration),
    );
  };

  const beginScrub = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) {
      return;
    }
    const target = event.target as HTMLElement;
    if (
      target.closest(".studio-clip") ||
      target.closest(".studio-track-head") ||
      target.closest("button") ||
      target.closest("input") ||
      target.closest("select")
    ) {
      return;
    }
    event.preventDefault();
    onSeek(timeAtClientX(event.clientX));
    attachWindowDrag((moveEvent) => {
      onSeek(timeAtClientX(moveEvent.clientX));
    });
  };

  const beginClipDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    clip: StudioClip,
  ) => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    onSelectClip(clip.id);
    onSelectTrack(clip.trackId);
    const startX = event.clientX;
    const startY = event.clientY;
    const originalStart = clip.startSec;
    const px = pxPerSec;
    const trackCount = project.tracks.length;
    let moved = false;
    let targetTrackId = clip.trackId;
    attachWindowDrag(
      (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (!moved) {
          if (Math.hypot(dx, dy) < 3) {
            return;
          }
          moved = true;
          onClipEditStart();
          setDraggingId(clip.id);
        }
        const nextStart = Math.max(0, roundTo(originalStart + dx / px, 0.01));
        const lanes = lanesRef.current;
        if (lanes && trackCount > 1) {
          const rect = lanes.getBoundingClientRect();
          const index = clamp(
            Math.floor((moveEvent.clientY - rect.top) / LANE_HEIGHT),
            0,
            trackCount - 1,
          );
          targetTrackId = project.tracks[index]?.id ?? clip.trackId;
        }
        onMoveClipLive(
          clip.id,
          targetTrackId === clip.trackId
            ? { startSec: nextStart }
            : { startSec: nextStart, trackId: targetTrackId },
        );
      },
      () => {
        setDraggingId(null);
        if (targetTrackId !== clip.trackId) {
          onSelectTrack(targetTrackId);
        }
      },
    );
  };

  const beginTrimDrag = (
    event: ReactPointerEvent<HTMLSpanElement>,
    clip: StudioClip,
    side: "start" | "end",
  ) => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    onSelectClip(clip.id);
    onSelectTrack(clip.trackId);
    const px = pxPerSec;
    const speed = clampSpeed(clip.speed);
    const startX = event.clientX;
    const asset = findStudioAsset(project, clip.assetId);
    const maxSource =
      asset && asset.durationSec > 0 ? asset.durationSec : Number.POSITIVE_INFINITY;
    const minSource = Math.max(0.05, 0.05 * speed);
    const original = {
      startSec: clip.startSec,
      trimStartSec: clip.trimStartSec,
      trimEndSec: clip.trimEndSec,
    };
    let moved = false;
    attachWindowDrag((moveEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!moved) {
        if (Math.abs(dx) < 2) {
          return;
        }
        moved = true;
        onClipEditStart();
      }
      const deltaSource = (dx / px) * speed;
      if (side === "start") {
        const minAllowedByStart = original.trimStartSec - original.startSec * speed;
        let nextTrimStart = roundTo(
          clamp(
            original.trimStartSec + deltaSource,
            Math.max(0, minAllowedByStart),
            original.trimEndSec - minSource,
          ),
          0.01,
        );
        nextTrimStart = Math.max(
          0,
          Math.min(nextTrimStart, original.trimEndSec - minSource),
        );
        const applied = nextTrimStart - original.trimStartSec;
        const nextStart = Math.max(
          0,
          roundTo(original.startSec + applied / speed, 0.01),
        );
        onTrimClipLive(clip.id, {
          startSec: nextStart,
          trimStartSec: nextTrimStart,
        });
      } else {
        const upper = Number.isFinite(maxSource)
          ? maxSource
          : original.trimEndSec + 3600;
        const nextTrimEnd = roundTo(
          clamp(
            original.trimEndSec + deltaSource,
            original.trimStartSec + minSource,
            upper,
          ),
          0.01,
        );
        onTrimClipLive(clip.id, { trimEndSec: nextTrimEnd });
      }
    });
  };

  const beginFadeDrag = (
    event: ReactPointerEvent<HTMLSpanElement>,
    clip: StudioClip,
    side: "start" | "end",
  ) => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    onSelectClip(clip.id);
    onSelectTrack(clip.trackId);
    const px = pxPerSec;
    const startX = event.clientX;
    const duration = studioClipDuration(clip);
    const originalIn = clip.fadeInSec;
    const originalOut = clip.fadeOutSec;
    let moved = false;
    attachWindowDrag(
      (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        if (!moved) {
          if (Math.abs(dx) < 2) {
            return;
          }
          moved = true;
          onClipEditStart();
          setFadingId(clip.id);
        }
        const delta = dx / px;
        const other = side === "start" ? originalOut : originalIn;
        const raw =
          side === "start" ? originalIn + delta : originalOut - delta;
        const maxFade = Math.max(0, duration - other);
        const next =
          Math.round(Math.max(0, Math.min(maxFade, raw)) * 100) / 100;
        onFadeClipLive(
          clip.id,
          side === "start" ? { fadeInSec: next } : { fadeOutSec: next },
        );
      },
      () => setFadingId(null),
    );
  };

  return (
    <section
      className={`editor-panel studio-timeline-panel ${
        panning ? "is-panning" : ""
      }`}
      ref={sectionRef}
    >
      <div className="studio-transport">
        <div className="studio-transport-group">
          <button
            type="button"
            className="icon-button"
            onClick={onGoToStart}
            title="Ir al inicio (Inicio)"
            aria-label="Ir al inicio"
          >
            <IconSkipBack size={15} />
          </button>
          <button
            type="button"
            className={`studio-play-button ${playing ? "is-playing" : ""}`}
            onClick={onTogglePlay}
            disabled={!hasClips || mixPreparing}
            title={playing ? "Pausar (Espacio)" : "Reproducir (Espacio)"}
            aria-label={playing ? "Pausar" : "Reproducir"}
          >
            {mixPreparing ? (
              <IconLoader size={16} className="spin" />
            ) : playing ? (
              <IconPause size={16} />
            ) : (
              <IconPlay size={16} />
            )}
          </button>
          <button
            type="button"
            className="icon-button studio-record-button"
            onClick={onOpenRecord}
            disabled={playing || mixPreparing}
            title="Grabar con el micrófono en la pista activa"
            aria-label="Grabar con el micrófono"
          >
            <IconMic size={15} />
          </button>
          <div className="studio-time">
            <strong>{formatTimecode(currentTime, 2)}</strong>
            <span>/ {formatTimecode(duration, 2)}</span>
          </div>
        </div>

        <div className="studio-transport-group studio-transport-tools">
          <button
            type="button"
            className="secondary-button compact"
            onClick={onSplit}
            disabled={!canSplit}
            title="Dividir el clip seleccionado en el cursor (S)"
          >
            <IconScissors size={13} /> Dividir
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={onToggleSelectedMute}
            disabled={!selectedClip}
            title={
              selectedClip?.muted
                ? "Reactivar clip seleccionado"
                : "Silenciar clip seleccionado"
            }
            aria-label="Silenciar clip"
          >
            {selectedClip?.muted ? (
              <IconVolumeOff size={15} />
            ) : (
              <IconVolume size={15} />
            )}
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={onDelete}
            disabled={!selectedClip}
            title="Eliminar clip seleccionado (Supr)"
            aria-label="Eliminar clip"
          >
            <IconTrash size={15} />
          </button>
          <div
            className="studio-zoom"
            title="Ctrl + rueda del ratón para ampliar o reducir · Botón central del ratón para mover la línea de tiempo"
          >
            <button
              type="button"
              className="icon-button mini"
              onClick={() =>
                onZoomChange(Math.max(MIN_ZOOM, pxPerSec * 0.8))
              }
              title="Alejar"
              aria-label="Alejar"
            >
              −
            </button>
            <span>{Math.round(pxPerSec)} px/s</span>
            <button
              type="button"
              className="icon-button mini"
              onClick={() =>
                onZoomChange(Math.min(MAX_ZOOM, pxPerSec * 1.25))
              }
              title="Acercar"
              aria-label="Acercar"
            >
              +
            </button>
          </div>
        </div>
      </div>

      {mixError && <div className="studio-mix-status is-error">{mixError}</div>}

      <div
        className="studio-timeline-scroll"
        ref={scrollRef}
        onPointerDownCapture={beginPan}
      >
        <div
          className="studio-timeline-content"
          ref={contentRef}
          style={{ width: TRACK_HEADER_WIDTH + timelineWidth }}
        >
          <div
            className="studio-ruler"
            onPointerDown={beginScrub}
            title="Haz clic o arrastra para mover el cursor"
          >
            <div
              className="studio-ruler-corner"
              style={{ width: TRACK_HEADER_WIDTH }}
            >
              Pistas
            </div>
            {ticks.map((seconds) => (
              <div
                key={seconds}
                className="studio-ruler-tick"
                style={{
                  left: TRACK_HEADER_WIDTH + seconds * pxPerSec,
                }}
              >
                <span>{tickLabel(seconds, tickStep < 1)}</span>
              </div>
            ))}
          </div>

          <div className="studio-lanes" ref={lanesRef}>
            {project.tracks.map((track, trackIndex) => {
              const clips = project.clips
                .filter((clip) => clip.trackId === track.id)
                .sort((left, right) => left.startSec - right.startSec);
              const isActive = track.id === activeTrackId;
              return (
                <div
                  key={track.id}
                  className={`studio-lane ${isActive ? "is-active" : ""} ${
                    track.muted ? "is-muted" : ""
                  }`}
                  style={{ height: LANE_HEIGHT }}
                  onPointerDown={(event) => {
                    if (event.button !== 0) {
                      return;
                    }
                    const target = event.target as HTMLElement;
                    if (
                      target.closest(".studio-clip") ||
                      target.closest(".studio-track-head")
                    ) {
                      return;
                    }
                    onSelectClip(null);
                    onSelectTrack(track.id);
                    beginScrub(event);
                  }}
                >
                  <div
                    className={`studio-track-head ${
                      isActive ? "is-active" : ""
                    } ${track.muted ? "is-muted" : ""}`}
                    style={{ width: TRACK_HEADER_WIDTH }}
                    data-tone={trackIndex % 6}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      if (event.button === 0) {
                        onSelectTrack(track.id);
                      }
                    }}
                    title={`${track.name} · clic para activar la pista`}
                  >
                    <div className="studio-track-head-row">
                      <span className="studio-track-color" />
                      <span className="studio-track-head-name">
                        {track.name}
                      </span>
                      {track.role !== "neutral" && (
                        <span
                          className="studio-track-role"
                          data-role={track.role}
                          title={`Rol: ${roleLabel(track.role)}`}
                        >
                          {roleLabel(track.role)}
                        </span>
                      )}
                      {track.ducking.enabled && track.role !== "voz" && (
                        <span
                          className="studio-track-duck"
                          title="Auto-ducking activo: baja cuando habla la voz"
                        >
                          DUCK
                        </span>
                      )}
                    </div>
                    <div className="studio-track-head-row studio-track-head-controls">
                      <button
                        type="button"
                        className={`studio-track-mini ${
                          track.muted ? "is-on" : ""
                        }`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onChangeTrack(track.id, { muted: !track.muted });
                        }}
                        title={
                          track.muted
                            ? "Reactivar pista"
                            : "Silenciar pista"
                        }
                        aria-label="Silenciar pista"
                        aria-pressed={track.muted}
                      >
                        M
                      </button>
                      <button
                        type="button"
                        className={`studio-track-mini is-solo ${
                          track.solo ? "is-on" : ""
                        }`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onChangeTrack(track.id, { solo: !track.solo });
                        }}
                        title="Solo: escuchar solo esta pista"
                        aria-label="Solo"
                        aria-pressed={track.solo}
                      >
                        S
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={STUDIO_MAX_VOLUME}
                        step={0.01}
                        value={track.volume}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          onClipEditStart();
                        }}
                        onKeyDown={(event) => {
                          if (
                            event.key === "ArrowLeft" ||
                            event.key === "ArrowRight" ||
                            event.key === "ArrowUp" ||
                            event.key === "ArrowDown" ||
                            event.key === "Home" ||
                            event.key === "End"
                          ) {
                            onClipEditStart();
                          }
                        }}
                        onChange={(event) =>
                          onChangeTrack(
                            track.id,
                            { volume: Number(event.target.value) },
                            true,
                          )
                        }
                        title={`Volumen de ${track.name}: ${Math.round(
                          track.volume * 100,
                        )} %`}
                        aria-label={`Volumen de ${track.name}`}
                      />
                      <span className="studio-track-vol">
                        {Math.round(track.volume * 100)}
                      </span>
                    </div>
                  </div>

                  {clips.map((clip) => {
                    const asset = findStudioAsset(project, clip.assetId);
                    const waveform = waveforms[clip.assetId];
                    const clipDuration = studioClipDuration(clip);
                    const width = Math.max(3, clipDuration * pxPerSec);
                    const selected = clip.id === selectedClipId;
                    const isMuted = clip.muted || track.muted;
                    const missingFile = missing.has(clip.assetId);
                    const fadeInPx = Math.min(width / 2, clip.fadeInSec * pxPerSec);
                    const fadeOutPx = Math.min(
                      width / 2,
                      clip.fadeOutSec * pxPerSec,
                    );
                    return (
                      <div
                        key={clip.id}
                        className={`studio-clip ${selected ? "is-selected" : ""} ${
                          isMuted ? "is-muted" : ""
                        } ${missingFile ? "is-missing" : ""} ${
                          fadingId === clip.id ? "is-fading" : ""
                        } ${draggingId === clip.id ? "is-dragging" : ""}`}
                        style={{
                          left:
                            TRACK_HEADER_WIDTH + clip.startSec * pxPerSec,
                          width,
                        }}
                        onPointerDown={(event) => beginClipDrag(event, clip)}
                        onDoubleClick={(event) => {
                          event.stopPropagation();
                          onSeek(clip.startSec);
                        }}
                        title={`${asset?.name ?? "Audio"} · ${formatTimecode(
                          clipDuration,
                          2,
                        )}`}
                      >
                        {waveform && (
                          <StudioWaveform
                            waveform={waveform}
                            assetDurationSec={
                              asset?.durationSec ?? clip.trimEndSec
                            }
                            trimStartSec={clip.trimStartSec}
                            trimEndSec={clip.trimEndSec}
                            bars={Math.max(
                              40,
                              Math.min(560, Math.round(width / 2.4)),
                            )}
                            className="studio-clip-wave"
                          />
                        )}
                        {fadeInPx > 0.5 && (
                          <span
                            className="studio-clip-fade is-in"
                            style={{ width: fadeInPx }}
                          />
                        )}
                        {fadeOutPx > 0.5 && (
                          <span
                            className="studio-clip-fade is-out"
                            style={{ width: fadeOutPx }}
                          />
                        )}
                        <span className="studio-clip-label">
                          {missingFile
                            ? "Archivo no encontrado"
                            : (asset?.name ?? "Audio")}
                          {clip.speed !== 1
                            ? ` · ${clip.speed.toFixed(2)}×`
                            : ""}
                        </span>
                        <span
                          className="studio-clip-handle is-left"
                          onPointerDown={(event) =>
                            beginTrimDrag(event, clip, "start")
                          }
                          title="Recortar inicio"
                        />
                        <span
                          className="studio-clip-handle is-right"
                          onPointerDown={(event) =>
                            beginTrimDrag(event, clip, "end")
                          }
                          title="Recortar final"
                        />
                        <span
                          className="studio-fade-handle is-start"
                          onPointerDown={(event) =>
                            beginFadeDrag(event, clip, "start")
                          }
                          title="Arrastrar para ajustar el fundido de entrada"
                        />
                        <span
                          className="studio-fade-handle is-end"
                          onPointerDown={(event) =>
                            beginFadeDrag(event, clip, "end")
                          }
                          title="Arrastrar para ajustar el fundido de salida"
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })}

            {!hasClips && (
              <div
                className="studio-empty-hint"
                style={{ left: TRACK_HEADER_WIDTH }}
              >
                <IconMusic size={22} />
                <strong>La pista está vacía</strong>
                <span>
                  Añade un audio desde la biblioteca o arrastra archivos aquí.
                </span>
              </div>
            )}
          </div>

          <div
            className="studio-add-track-row"
            style={{ paddingLeft: TRACK_HEADER_WIDTH + 12 }}
          >
            <button
              type="button"
              className="secondary-button compact studio-add-track"
              onClick={onAddTrack}
              title="Añadir una nueva pista de audio"
            >
              <IconPlus size={13} /> Nueva pista de audio
            </button>
          </div>

          <div
            className="studio-playhead"
            style={{
              left: TRACK_HEADER_WIDTH + currentTime * pxPerSec,
            }}
          >
            <span
              className="studio-playhead-cap"
              onPointerDown={(event) => {
                event.stopPropagation();
                beginScrub(event);
              }}
            />
          </div>
        </div>
      </div>
    </section>
  );
}

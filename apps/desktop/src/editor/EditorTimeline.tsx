import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  EditorAudioClip,
  EditorClip,
  EditorProject,
  WaveformData,
} from "./types";
import { AudioWaveform } from "./AudioWaveform";
import {
  assetMaxClipDuration,
  audioClipDuration,
  audioClipEnd,
  clampSpeed,
  clipDuration,
  clipEffectiveSpeed,
  clipEnd,
  findAsset,
  graphicDisplayName,
  MIN_CLIP_SEC,
  projectDuration,
  snapTime,
  timelineWidthSec,
  trackIndex,
  transitionDuration,
  transitionLabel,
  titleDuration,
} from "./project";
import { formatTimecode } from "../lib/format";
import {
  IconEye,
  IconEyeOff,
  IconLock,
  IconPlus,
  IconScissors,
  IconSpark,
  IconTrash,
  IconUnlock,
  IconVolume,
  IconVolumeOff,
  IconWarning,
} from "../components/Icons";

type Props = {
  project: EditorProject;
  selectedClipId: string | null;
  selectedAudioClipId: string | null;
  selectedTitleId: string | null;
  selectedGraphicId: string | null;
  activeTrackId: string;
  activeAudioTrackId: string;
  currentTime: number;
  playing: boolean;
  pxPerSec: number;
  fps: number;
  thumbnails: Record<string, string>;
  waveforms: Record<string, WaveformData>;
  missing: Set<string>;
  onSelectClip: (clipId: string) => void;
  onSelectAudioClip: (clipId: string) => void;
  onSelectTitle: (titleId: string) => void;
  onSelectGraphic: (graphicId: string) => void;
  onSelectTrack: (trackId: string) => void;
  onSelectAudioTrack: (trackId: string) => void;
  onSeek: (time: number) => void;
  onMoveClip: (
    clipId: string,
    patch: { startSec?: number; trackId?: string },
  ) => void;
  onMoveAudioClip: (
    clipId: string,
    patch: { startSec?: number; trackId?: string },
  ) => void;
  onTrimClip: (
    clipId: string,
    patch: {
      startSec?: number;
      trimStartSec?: number;
      trimEndSec?: number;
    },
  ) => void;
  onSnapshot: () => void;
  onToggleTrackHidden: (trackId: string) => void;
  onToggleTrackLocked: (trackId: string) => void;
  onToggleAudioTrackMuted: (trackId: string) => void;
  onAddVideoTrack: () => void;
  onAddAudioTrack: () => void;
  onAddTitle: () => void;
  onSplitClip: () => void;
  onRippleDelete: () => void;
  inPoint: number | null;
  outPoint: number | null;
  onClearRange: () => void;
  onEditTransition: (clipId: string) => void;
  onVideoFade: (
    clipId: string,
    patch: {
      videoFadeInSec?: number;
      videoFadeOutSec?: number;
      audioFadeInSec?: number;
      audioFadeOutSec?: number;
    },
  ) => void;
  onAudioFade: (
    clipId: string,
    patch: { fadeInSec?: number; fadeOutSec?: number },
  ) => void;
  onToggleClipMuted: (clipId: string) => void;
  onZoomChange: (value: number) => void;
};

type DragState = {
  clipId: string;
  startX: number;
  originalStart: number;
  originalTrack: string;
  duration: number;
  moved: boolean;
  snapshotDone: boolean;
};

type TrimDragState = {
  clipId: string;
  side: "start" | "end";
  startX: number;
  originalStart: number;
  originalTrimStart: number;
  originalTrimEnd: number;
  assetDuration: number;
  effectiveSpeed: number;
  moved: boolean;
  snapshotDone: boolean;
};

type AudioDragState = {
  clipId: string;
  startX: number;
  originalStart: number;
  originalTrack: string;
  moved: boolean;
  snapshotDone: boolean;
};

type FadeDragState = {
  clipId: string;
  scope: "video" | "clip-audio" | "audio";
  side: "start" | "end";
  startX: number;
  originalIn: number;
  originalOut: number;
  duration: number;
  moved: boolean;
  snapshotDone: boolean;
};

const RULER_HEIGHT = 30;
const TRACK_HEIGHT = 48;

export function EditorTimeline({
  project,
  selectedClipId,
  selectedAudioClipId,
  selectedTitleId,
  selectedGraphicId,
  activeTrackId,
  activeAudioTrackId,
  currentTime,
  playing,
  pxPerSec,
  fps,
  thumbnails,
  waveforms,
  missing,
  onSelectClip,
  onSelectAudioClip,
  onSelectTitle,
  onSelectGraphic,
  onSelectTrack,
  onSelectAudioTrack,
  onSeek,
  onMoveClip,
  onMoveAudioClip,
  onTrimClip,
  onSnapshot,
  onToggleTrackHidden,
  onToggleTrackLocked,
  onToggleAudioTrackMuted,
  onAddVideoTrack,
  onAddAudioTrack,
  onAddTitle,
  onSplitClip,
  onRippleDelete,
  inPoint,
  outPoint,
  onClearRange,
  onEditTransition,
  onVideoFade,
  onAudioFade,
  onToggleClipMuted,
  onZoomChange,
}: Props) {
  const projectRef = useRef(project);
  const currentTimeRef = useRef(currentTime);
  const sectionRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const zoomAnchorRef = useRef<{ time: number; offset: number } | null>(
    null,
  );
  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const [panning, setPanning] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const trimDragRef = useRef<TrimDragState | null>(null);
  const audioDragRef = useRef<AudioDragState | null>(null);
  const fadeDragRef = useRef<FadeDragState | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [trimmingId, setTrimmingId] = useState<string | null>(null);
  const [fadingId, setFadingId] = useState<string | null>(null);
  const [draggingAudioId, setDraggingAudioId] = useState<string | null>(
    null,
  );

  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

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
        320,
        Math.max(12, pxPerSec * Math.exp(-delta * 0.0015)),
      );
      if (Math.abs(next - pxPerSec) < 0.001) {
        return;
      }
      const scroll = scrollRef.current;
      if (scroll) {
        const bounds = scroll.getBoundingClientRect();
        const offset = Math.max(
          0,
          Math.min(bounds.width, event.clientX - bounds.left),
        );
        zoomAnchorRef.current = {
          time: (scroll.scrollLeft + offset) / pxPerSec,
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
    const maxScroll = Math.max(
      0,
      scroll.scrollWidth - scroll.clientWidth,
    );
    scroll.scrollLeft = Math.min(
      maxScroll,
      Math.max(0, anchor.time * pxPerSec - anchor.offset),
    );
    zoomAnchorRef.current = null;
  }, [pxPerSec]);

  useEffect(() => {
    if (!playing) {
      return;
    }
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const x = currentTime * pxPerSec;
    const margin = 40;
    if (
      x < element.scrollLeft + margin ||
      x > element.scrollLeft + element.clientWidth - margin
    ) {
      element.scrollLeft = Math.max(0, x - element.clientWidth * 0.3);
    }
  }, [currentTime, playing, pxPerSec]);

  const totalSec = timelineWidthSec(project);
  const contentWidth = Math.max(240, totalSec * pxPerSec);
  const duration = projectDuration(project);

  const timeFromClientX = useCallback(
    (clientX: number) => {
      const element = rulerRef.current;
      if (!element) {
        return 0;
      }
      const bounds = element.getBoundingClientRect();
      const time = (clientX - bounds.left) / pxPerSec;
      return Math.max(0, Math.min(totalSec, time));
    },
    [pxPerSec, totalSec],
  );

  const beginSeek = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    onSeek(timeFromClientX(event.clientX));
    const move = (moveEvent: PointerEvent) => {
      onSeek(timeFromClientX(moveEvent.clientX));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const beginClipDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    clip: EditorClip,
  ) => {
    if (event.button !== 0) {
      return;
    }
    const track = projectRef.current.videoTracks.find(
      (item) => item.id === clip.trackId,
    );
    if (track?.locked) {
      onSelectClip(clip.id);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onSelectClip(clip.id);

    dragRef.current = {
      clipId: clip.id,
      startX: event.clientX,
      originalStart: clip.startSec,
      originalTrack: clip.trackId,
      duration: clipDuration(clip),
      moved: false,
      snapshotDone: false,
    };

    const move = (moveEvent: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) {
        return;
      }
      const delta = (moveEvent.clientX - drag.startX) / pxPerSec;
      if (!drag.moved) {
        if (Math.abs(moveEvent.clientX - drag.startX) < 2) {
          return;
        }
        drag.moved = true;
        if (!drag.snapshotDone) {
          drag.snapshotDone = true;
          onSnapshot();
        }
        setDraggingId(drag.clipId);
      }

      let nextStart = Math.max(0, drag.originalStart + delta);
      const current = projectRef.current;
      const candidates = [0, currentTimeRef.current];
      for (const item of current.clips) {
        if (item.id === drag.clipId) {
          continue;
        }
        candidates.push(item.startSec, clipEnd(item));
      }
      nextStart = snapTime(nextStart, candidates, pxPerSec);

      const element = document.elementFromPoint(
        moveEvent.clientX,
        moveEvent.clientY,
      );
      const trackElement = element?.closest<HTMLElement>("[data-video-track]");
      const trackId = trackElement?.dataset.videoTrack ?? drag.originalTrack;

      onMoveClip(drag.clipId, {
        startSec: nextStart,
        trackId,
      });
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      dragRef.current = null;
      setDraggingId(null);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const beginAudioClipDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    clip: EditorAudioClip,
  ) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onSelectAudioClip(clip.id);

    audioDragRef.current = {
      clipId: clip.id,
      startX: event.clientX,
      originalStart: clip.startSec,
      originalTrack: clip.trackId,
      moved: false,
      snapshotDone: false,
    };

    const move = (moveEvent: PointerEvent) => {
      const drag = audioDragRef.current;
      if (!drag) {
        return;
      }
      if (!drag.moved) {
        if (Math.abs(moveEvent.clientX - drag.startX) < 2) {
          return;
        }
        drag.moved = true;
        if (!drag.snapshotDone) {
          drag.snapshotDone = true;
          onSnapshot();
        }
        setDraggingAudioId(drag.clipId);
      }

      const delta = (moveEvent.clientX - drag.startX) / pxPerSec;
      let nextStart = Math.max(0, drag.originalStart + delta);
      const current = projectRef.current;
      const candidates = [0, currentTimeRef.current];
      for (const item of current.clips) {
        candidates.push(item.startSec, clipEnd(item));
      }
      for (const item of current.audioClips) {
        if (item.id === drag.clipId) {
          continue;
        }
        candidates.push(item.startSec, audioClipEnd(item));
      }
      nextStart = snapTime(nextStart, candidates, pxPerSec);

      const element = document.elementFromPoint(
        moveEvent.clientX,
        moveEvent.clientY,
      );
      const trackElement = element?.closest<HTMLElement>("[data-audio-track]");
      const trackId = trackElement?.dataset.audioTrack ?? drag.originalTrack;

      onMoveAudioClip(drag.clipId, {
        startSec: nextStart,
        trackId,
      });
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      audioDragRef.current = null;
      setDraggingAudioId(null);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const beginClipTrim = (
    event: ReactPointerEvent<HTMLSpanElement>,
    clip: EditorClip,
    side: "start" | "end",
  ) => {
    if (event.button !== 0) {
      return;
    }
    const track = projectRef.current.videoTracks.find(
      (item) => item.id === clip.trackId,
    );
    if (track?.locked) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onSelectClip(clip.id);

    const asset = findAsset(projectRef.current, clip.assetId);
    if (!asset) {
      return;
    }

    trimDragRef.current = {
      clipId: clip.id,
      side,
      startX: event.clientX,
      originalStart: clip.startSec,
      originalTrimStart: clip.trimStartSec,
      originalTrimEnd: clip.trimEndSec,
      assetDuration: assetMaxClipDuration(asset),
      effectiveSpeed: Math.max(0.001, clipEffectiveSpeed(clip)),
      moved: false,
      snapshotDone: false,
    };

    const move = (moveEvent: PointerEvent) => {
      const drag = trimDragRef.current;
      if (!drag) {
        return;
      }
      if (!drag.moved) {
        if (Math.abs(moveEvent.clientX - drag.startX) < 2) {
          return;
        }
        drag.moved = true;
        if (!drag.snapshotDone) {
          drag.snapshotDone = true;
          onSnapshot();
        }
        setTrimmingId(drag.clipId);
      }

      const delta = (moveEvent.clientX - drag.startX) / pxPerSec;
      const current = projectRef.current;
      const candidates = [0, currentTimeRef.current];
      for (const item of current.clips) {
        if (item.id === drag.clipId) {
          continue;
        }
        candidates.push(item.startSec, clipEnd(item));
      }

      const effectiveSpeed = drag.effectiveSpeed;
      if (drag.side === "start") {
        const rawStart = roundToFrame(drag.originalStart + delta, fps);
        const snappedStart = snapTime(rawStart, candidates, pxPerSec);
        let appliedDelta = snappedStart - drag.originalStart;
        const minDelta = Math.max(
          -drag.originalStart,
          -drag.originalTrimStart / effectiveSpeed,
        );
        const maxDelta =
          (drag.originalTrimEnd - drag.originalTrimStart) / effectiveSpeed -
          MIN_CLIP_SEC;
        appliedDelta = Math.max(
          minDelta,
          Math.min(appliedDelta, maxDelta),
        );
        onTrimClip(drag.clipId, {
          startSec: Math.max(0, drag.originalStart + appliedDelta),
          trimStartSec: Math.max(
            0,
            Math.min(
              drag.originalTrimEnd - MIN_CLIP_SEC * effectiveSpeed,
              drag.originalTrimStart + appliedDelta * effectiveSpeed,
            ),
          ),
        });
      } else {
        const rawEnd =
          drag.originalStart +
          (drag.originalTrimEnd - drag.originalTrimStart) / effectiveSpeed +
          delta;
        const snappedEnd = snapTime(
          roundToFrame(rawEnd, fps),
          candidates,
          pxPerSec,
        );
        const trimEnd = Math.max(
          drag.originalTrimStart + MIN_CLIP_SEC * effectiveSpeed,
          Math.min(
            drag.originalTrimStart +
              (snappedEnd - drag.originalStart) * effectiveSpeed,
            drag.assetDuration,
          ),
        );
        onTrimClip(drag.clipId, { trimEndSec: trimEnd });
      }
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      trimDragRef.current = null;
      setTrimmingId(null);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const beginFadeDrag = (
    event: ReactPointerEvent<HTMLSpanElement>,
    clipId: string,
    scope: FadeDragState["scope"],
    side: FadeDragState["side"],
    originalIn: number,
    originalOut: number,
    duration: number,
  ) => {
    if (event.button !== 0) {
      return;
    }
    if (scope !== "audio") {
      const clip = projectRef.current.clips.find((item) => item.id === clipId);
      const track = clip
        ? projectRef.current.videoTracks.find(
            (item) => item.id === clip.trackId,
          )
        : null;
      if (track?.locked) {
        return;
      }
    }
    event.preventDefault();
    event.stopPropagation();
    if (scope === "audio") {
      onSelectAudioClip(clipId);
    } else {
      onSelectClip(clipId);
    }

    fadeDragRef.current = {
      clipId,
      scope,
      side,
      startX: event.clientX,
      originalIn,
      originalOut,
      duration,
      moved: false,
      snapshotDone: false,
    };

    const move = (moveEvent: PointerEvent) => {
      const drag = fadeDragRef.current;
      if (!drag) {
        return;
      }
      if (!drag.moved) {
        if (Math.abs(moveEvent.clientX - drag.startX) < 2) {
          return;
        }
        drag.moved = true;
        if (!drag.snapshotDone) {
          drag.snapshotDone = true;
          onSnapshot();
        }
        setFadingId(drag.clipId);
      }

      const delta = (moveEvent.clientX - drag.startX) / pxPerSec;
      const other = drag.side === "start" ? drag.originalOut : drag.originalIn;
      const raw =
        drag.side === "start"
          ? drag.originalIn + delta
          : drag.originalOut - delta;
      const next =
        Math.round(
          Math.max(0, Math.min(Math.max(0, drag.duration - other), raw)) * 100,
        ) / 100;

      if (drag.scope === "audio") {
        onAudioFade(
          drag.clipId,
          drag.side === "start"
            ? { fadeInSec: next }
            : { fadeOutSec: next },
        );
      } else if (drag.scope === "video") {
        onVideoFade(
          drag.clipId,
          drag.side === "start"
            ? { videoFadeInSec: next }
            : { videoFadeOutSec: next },
        );
      } else {
        onVideoFade(
          drag.clipId,
          drag.side === "start"
            ? { audioFadeInSec: next }
            : { audioFadeOutSec: next },
        );
      }
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      fadeDragRef.current = null;
      setFadingId(null);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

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
      const dx = moveEvent.clientX - pan.startX;
      const dy = moveEvent.clientY - pan.startY;
      element.scrollLeft = pan.scrollLeft - dx;
      element.scrollTop = pan.scrollTop - dy;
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

  const interval = tickInterval(pxPerSec);
  const ticks: number[] = [];
  for (let time = 0; time <= totalSec + 0.001; time += interval) {
    ticks.push(Number(time.toFixed(3)));
  }

  return (
    <section
      className={`editor-panel editor-timeline ${
        panning ? "is-panning" : ""
      }`}
      ref={sectionRef}
    >
      <div className="editor-timeline-toolbar">
        <div className="timeline-toolbar-left">
          <span className="timeline-duration">
            {formatTimecode(duration, 1)}
          </span>
          {inPoint != null || outPoint != null ? (
            <span className="timeline-range-info">
              Rango {formatTimecode(inPoint ?? 0, 1)} –{" "}
              {formatTimecode(outPoint ?? duration, 1)}
              <button
                type="button"
                className="timeline-range-clear"
                onClick={onClearRange}
                title="Limpiar marcas I/O (Shift+I / Shift+O)"
              >
                Limpiar
              </button>
            </span>
          ) : (
            <span className="timeline-toolbar-hint">
              {project.clips.length}{" "}
              {project.clips.length === 1 ? "clip" : "clips"} ·{" "}
              {project.videoTracks.length} pistas de video
            </span>
          )}
        </div>
        <div className="timeline-toolbar-right">
          <button
            type="button"
            className="secondary-button compact"
            onClick={onSplitClip}
            title="Dividir el clip en el cursor (S)"
          >
            <IconScissors size={13} /> Dividir
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={onRippleDelete}
            title="Quitar el elemento seleccionado y cerrar el hueco (Shift+Supr)"
          >
            <IconTrash size={13} /> Cerrar hueco
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={onAddVideoTrack}
            title="Añadir una pista de video encima"
          >
            <IconPlus size={13} /> Pista
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={onAddAudioTrack}
            title="Añadir una pista de audio"
          >
            <IconPlus size={13} /> Audio
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={onAddTitle}
            title="Añadir un título en el playhead"
          >
            <IconPlus size={13} /> Título
          </button>
          <div
            className="timeline-zoom"
            title="Ctrl + rueda del ratón para ampliar o reducir"
          >
            <button
              type="button"
              className="icon-button mini"
              onClick={() => onZoomChange(Math.max(12, pxPerSec * 0.8))}
              title="Alejar"
            >
              −
            </button>
            <span>{Math.round(pxPerSec)} px/s</span>
            <button
              type="button"
              className="icon-button mini"
              onClick={() => onZoomChange(Math.min(320, pxPerSec * 1.25))}
              title="Acercar"
            >
              +
            </button>
          </div>
        </div>
      </div>

      <div className="editor-timeline-body">
        <div className="timeline-headers">
          <div style={{ height: RULER_HEIGHT }} className="timeline-ruler-corner">
            <span>Pistas</span>
          </div>

          {project.videoTracks.map((track) => (
            <div
              className={`timeline-track-header ${
                activeTrackId === track.id ? "is-active" : ""
              } ${track.locked ? "is-locked" : ""}`}
              key={track.id}
              style={{ height: TRACK_HEIGHT }}
              onClick={() => onSelectTrack(track.id)}
              title="Seleccionar esta capa para añadir clips"
            >
              <span className="track-kind video">V</span>
              <span className="track-name">{track.name}</span>
              <button
                type="button"
                className="icon-button mini track-eye"
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleTrackHidden(track.id);
                }}
                title={track.hidden ? "Mostrar capa" : "Ocultar capa"}
              >
                {track.hidden ? (
                  <IconEyeOff size={13} />
                ) : (
                  <IconEye size={13} />
                )}
              </button>
              <button
                type="button"
                className={`icon-button mini track-lock ${
                  track.locked ? "is-locked" : ""
                }`}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleTrackLocked(track.id);
                }}
                title={track.locked ? "Desbloquear capa" : "Bloquear capa"}
              >
                {track.locked ? (
                  <IconLock size={13} />
                ) : (
                  <IconUnlock size={13} />
                )}
              </button>
            </div>
          ))}

          {project.audioTracks.map((track) => (
            <div
              className={`timeline-track-header ${
                activeAudioTrackId === track.id ? "is-active" : ""
              }`}
              key={track.id}
              style={{ height: TRACK_HEIGHT }}
              onClick={() => onSelectAudioTrack(track.id)}
              title="Seleccionar esta pista de audio"
            >
              <span className="track-kind audio">A</span>
              <span className="track-name">{track.name}</span>
              {track.role !== "neutral" && (
                <span
                  className={`track-role-badge is-${track.role}`}
                  title={`Rol: ${audioRoleLabel(track.role)}${
                    track.ducking.enabled && track.role !== "voz"
                      ? " · auto-ducking activo"
                      : ""
                  }`}
                >
                  {audioRoleShortLabel(track.role)}
                </span>
              )}
              <button
                type="button"
                className="icon-button mini track-eye"
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleAudioTrackMuted(track.id);
                }}
                title={track.muted ? "Activar pista" : "Silenciar pista"}
              >
                {track.muted ? (
                  <IconVolumeOff size={13} />
                ) : (
                  <IconVolume size={13} />
                )}
              </button>
            </div>
          ))}

          <div
            className="timeline-track-header"
            style={{ height: TRACK_HEIGHT }}
            title="Pista de títulos"
          >
            <span className="track-kind title">T</span>
            <span className="track-name">T1</span>
            <button
              type="button"
              className="icon-button mini track-eye"
              onClick={onAddTitle}
              title="Añadir un título en el playhead"
            >
              <IconPlus size={13} />
            </button>
          </div>

          <div
            className="timeline-track-header"
            style={{ height: TRACK_HEIGHT }}
            title="Pista de gráficos: stickers, formas y plantillas"
          >
            <span className="track-kind title">G</span>
            <span className="track-name">G1</span>
          </div>
        </div>

        <div
          className={`timeline-scroll ${panning ? "is-panning" : ""}`}
          ref={scrollRef}
          onPointerDownCapture={beginPan}
          onMouseDownCapture={(event) => {
            if (event.button === 1) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onAuxClick={(event) => {
            if (event.button === 1) {
              event.preventDefault();
            }
          }}
        >
          <div className="timeline-content" style={{ width: contentWidth }}>
            <div
              className="timeline-ruler"
              style={{ height: RULER_HEIGHT }}
              ref={rulerRef}
              onPointerDown={beginSeek}
            >
              {ticks.map((time) => (
                <div
                  className="timeline-tick"
                  key={time}
                  style={{ left: time * pxPerSec }}
                >
                  <span>{formatTimecode(time, 0)}</span>
                </div>
              ))}
            </div>

            <div className="timeline-tracks">
              {project.videoTracks.map((track) => {
                const clips = project.clips
                  .filter((clip) => clip.trackId === track.id)
                  .sort((left, right) => left.startSec - right.startSec);
                return (
                  <div
                    className={`timeline-track-row ${
                      activeTrackId === track.id ? "is-active" : ""
                    } ${track.hidden ? "is-hidden" : ""} ${
                      track.locked ? "is-locked" : ""
                    }`}
                    key={track.id}
                    data-video-track={track.id}
                    style={{ height: TRACK_HEIGHT }}
                    onPointerDown={(event) => {
                      if (event.target === event.currentTarget) {
                        onSelectTrack(track.id);
                        onSeek(timeFromClientX(event.clientX));
                      }
                    }}
                  >
                    {clips.length === 0 && (
                      <span className="timeline-row-hint">
                        {track.locked
                          ? "Capa bloqueada"
                          : "Arrastra un video o imagen aquí o usa “+”"}
                      </span>
                    )}
                    {clips.map((clip) => {
                      const asset = findAsset(project, clip.assetId);
                      const clipLength = clipDuration(clip);
                      const width = Math.max(14, clipLength * pxPerSec);
                      const index = trackIndex(project, clip.trackId);
                      const selected = clip.id === selectedClipId;
                      const videoFadeIn = Math.min(
                        clipLength,
                        Math.max(0, clip.videoFadeInSec),
                      );
                      const videoFadeOut = Math.min(
                        clipLength - videoFadeIn,
                        Math.max(0, clip.videoFadeOutSec),
                      );
                      const audioFadeIn = Math.min(
                        clipLength,
                        Math.max(0, clip.audioFadeInSec),
                      );
                      const audioFadeOut = Math.min(
                        clipLength - audioFadeIn,
                        Math.max(0, clip.audioFadeOutSec),
                      );
                      return (
                        <div
                          className={`timeline-clip track-${index} ${
                            selected ? "is-selected" : ""
                          } ${draggingId === clip.id ? "is-dragging" : ""} ${
                            trimmingId === clip.id ? "is-trimming" : ""
                          } ${fadingId === clip.id ? "is-fading" : ""} ${
                            missing.has(clip.assetId) ? "is-missing" : ""
                          } ${track.locked ? "is-locked" : ""} ${
                            clip.muted ? "is-muted" : ""
                          }`}
                          key={clip.id}
                          style={{
                            left: clip.startSec * pxPerSec,
                            width,
                          }}
                          title={`${asset?.name ?? "Clip"} · ${formatTimecode(
                            clip.startSec,
                            1,
                          )} – ${formatTimecode(clipEnd(clip), 1)}`}
                          role="button"
                          tabIndex={0}
                          aria-label={`Clip ${asset?.name ?? "sin archivo"}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelectClip(clip.id);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              onSelectClip(clip.id);
                            }
                          }}
                          onPointerDown={(event) => beginClipDrag(event, clip)}
                        >
                          {thumbnails[clip.assetId] && (
                            <img
                              className="timeline-clip-thumb"
                              src={thumbnails[clip.assetId]}
                              alt=""
                            />
                          )}
                          <div className="timeline-clip-shade" />
                          <div className="timeline-clip-content">
                            <span className="timeline-clip-title-row">
                              <span className="timeline-clip-name">
                                {asset?.name ?? "Archivo no encontrado"}
                              </span>
                              {asset?.hasAudio && (
                                <button
                                  type="button"
                                  className={`timeline-clip-mute ${
                                    clip.muted ? "is-muted" : ""
                                  }`}
                                  disabled={track.locked}
                                  aria-pressed={clip.muted}
                                  aria-label={
                                    clip.muted
                                      ? "Activar audio del clip"
                                      : "Silenciar clip"
                                  }
                                  title={
                                    track.locked
                                      ? "Capa bloqueada"
                                      : clip.muted
                                        ? "Activar audio del clip"
                                        : "Silenciar clip"
                                  }
                                  onPointerDown={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                  }}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onToggleClipMuted(clip.id);
                                  }}
                                  onKeyDown={(event) => event.stopPropagation()}
                                >
                                  {clip.muted ? (
                                    <IconVolumeOff size={11} />
                                  ) : (
                                    <IconVolume size={11} />
                                  )}
                                </button>
                              )}
                            </span>
                            <span className="timeline-clip-meta">
                              {formatTimecode(clipDuration(clip), 0)}
                            </span>
                          </div>
                          {asset?.kind !== "image" &&
                            (clip.speedKeyframes.length > 0 ||
                              Math.abs(clampSpeed(clip.speed) - 1) > 0.001) && (
                              <span
                                className="timeline-speed-badge"
                                title={
                                  clip.speedKeyframes.length > 0
                                    ? `Rampa de velocidad · media ${clipEffectiveSpeed(clip).toFixed(2)}×`
                                    : `Velocidad ${clampSpeed(clip.speed).toFixed(2)}×`
                                }
                              >
                                {clip.speedKeyframes.length > 0
                                  ? "RAMP"
                                  : `${clampSpeed(clip.speed).toFixed(2)}×`}
                              </span>
                            )}
                          {missing.has(clip.assetId) && (
                            <IconWarning
                              size={12}
                              className="timeline-clip-warning"
                            />
                          )}
                          {videoFadeIn > 0.001 && (
                            <span
                              className="timeline-fade-wedge is-video is-in"
                              style={{ width: videoFadeIn * pxPerSec }}
                            />
                          )}
                          {videoFadeOut > 0.001 && (
                            <span
                              className="timeline-fade-wedge is-video is-out"
                              style={{ width: videoFadeOut * pxPerSec }}
                            />
                          )}
                          {asset?.hasAudio && audioFadeIn > 0.001 && (
                            <span
                              className="timeline-fade-wedge is-audio is-in"
                              style={{ width: audioFadeIn * pxPerSec }}
                            />
                          )}
                          {asset?.hasAudio && audioFadeOut > 0.001 && (
                            <span
                              className="timeline-fade-wedge is-audio is-out"
                              style={{ width: audioFadeOut * pxPerSec }}
                            />
                          )}
                          {!track.locked && (
                            <>
                              <span
                                className="timeline-fade-handle is-video is-start"
                                style={{
                                  left: `${Math.min(
                                    width - 7,
                                    Math.max(7, videoFadeIn * pxPerSec),
                                  )}px`,
                                }}
                                title={`Fundido de imagen: ${formatTimecode(
                                  videoFadeIn,
                                  2,
                                )}`}
                                onPointerDown={(event) =>
                                  beginFadeDrag(
                                    event,
                                    clip.id,
                                    "video",
                                    "start",
                                    videoFadeIn,
                                    videoFadeOut,
                                    clipLength,
                                  )
                                }
                              />
                              <span
                                className="timeline-fade-handle is-video is-end"
                                style={{
                                  right: `${Math.min(
                                    width - 7,
                                    Math.max(7, videoFadeOut * pxPerSec),
                                  )}px`,
                                }}
                                title={`Fundido de imagen: ${formatTimecode(
                                  videoFadeOut,
                                  2,
                                )}`}
                                onPointerDown={(event) =>
                                  beginFadeDrag(
                                    event,
                                    clip.id,
                                    "video",
                                    "end",
                                    videoFadeIn,
                                    videoFadeOut,
                                    clipLength,
                                  )
                                }
                              />
                              {asset?.hasAudio && (
                                <>
                                  <span
                                    className="timeline-fade-handle is-audio is-start"
                                    style={{
                                      left: `${Math.min(
                                        width - 7,
                                        Math.max(7, audioFadeIn * pxPerSec),
                                      )}px`,
                                    }}
                                    title={`Fundido de audio: ${formatTimecode(
                                      audioFadeIn,
                                      2,
                                    )}`}
                                    onPointerDown={(event) =>
                                      beginFadeDrag(
                                        event,
                                        clip.id,
                                        "clip-audio",
                                        "start",
                                        audioFadeIn,
                                        audioFadeOut,
                                        clipLength,
                                      )
                                    }
                                  />
                                  <span
                                    className="timeline-fade-handle is-audio is-end"
                                    style={{
                                      right: `${Math.min(
                                        width - 7,
                                        Math.max(7, audioFadeOut * pxPerSec),
                                      )}px`,
                                    }}
                                    title={`Fundido de audio: ${formatTimecode(
                                      audioFadeOut,
                                      2,
                                    )}`}
                                    onPointerDown={(event) =>
                                      beginFadeDrag(
                                        event,
                                        clip.id,
                                        "clip-audio",
                                        "end",
                                        audioFadeIn,
                                        audioFadeOut,
                                        clipLength,
                                      )
                                    }
                                  />
                                </>
                              )}
                            </>
                          )}
                          {asset?.hasAudio &&
                            clip.volumeKeyframes.map((point, pointIndex) => (
                            <span
                              className="timeline-keyframe-dot"
                              key={`kf-${point.timeSec}-${pointIndex}`}
                              style={{
                                left: `${Math.min(
                                  width - 5,
                                  Math.max(
                                    3,
                                    point.timeSec * pxPerSec,
                                  ),
                                )}px`,
                              }}
                              title={`Volumen ${Math.round(
                                point.volume * 100,
                              )}% · ${formatTimecode(point.timeSec, 2)}`}
                            />
                            ))}
                          {!track.locked && asset?.kind !== "image" && (
                            <span
                              className="timeline-trim-handle is-start"
                              title="Recortar inicio"
                              onPointerDown={(event) =>
                                beginClipTrim(event, clip, "start")
                              }
                            />
                          )}
                          {!track.locked && (
                            <span
                              className="timeline-trim-handle is-end"
                              title={
                                asset?.kind === "image"
                                  ? "Ajustar duración"
                                  : "Recortar final"
                              }
                              onPointerDown={(event) =>
                                beginClipTrim(event, clip, "end")
                              }
                            />
                          )}
                        </div>
                      );
                    })}

                    {clips.map((clip, pairIndex) => {
                      if (pairIndex === 0) {
                        return null;
                      }
                      const previous = clips[pairIndex - 1];
                      const overlap = clipEnd(previous) - clip.startSec;
                      if (overlap < -0.02) {
                        return null;
                      }
                      const hasTransition =
                        Boolean(clip.transitionIn) && overlap > 0.02;
                      const badgeWidth = hasTransition
                        ? Math.max(
                            18,
                            Math.min(
                              Math.max(overlap, 0) * pxPerSec,
                              90,
                            ),
                          )
                        : 16;
                      const left = hasTransition
                        ? clip.startSec * pxPerSec
                        : clip.startSec * pxPerSec - 8;

                      return (
                        <button
                          key={`transition-${clip.id}`}
                          type="button"
                          className={`timeline-transition ${
                            hasTransition ? "has-transition" : ""
                          }`}
                          style={{ left, width: badgeWidth }}
                          title={
                            hasTransition && clip.transitionIn
                              ? `${transitionLabel(clip.transitionIn.type)} · ${formatTimecode(
                                  transitionDuration(project, clip),
                                  2,
                                )}`
                              : "Añadir transición"
                          }
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            onEditTransition(clip.id);
                          }}
                        >
                          {hasTransition ? (
                            <>
                              <IconSpark size={10} />
                              {badgeWidth > 54 && (
                                <span>
                                  {formatTimecode(
                                    transitionDuration(project, clip),
                                    1,
                                  )}
                                </span>
                              )}
                            </>
                          ) : (
                            <IconPlus size={10} />
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })}

              {project.audioTracks.map((track) => {
                const clips = project.audioClips
                  .filter((clip) => clip.trackId === track.id)
                  .sort((left, right) => left.startSec - right.startSec);
                return (
                  <div
                    className={`timeline-track-row audio-row ${
                      activeAudioTrackId === track.id ? "is-active" : ""
                    }`}
                    key={track.id}
                    data-audio-track={track.id}
                    style={{ height: TRACK_HEIGHT }}
                    onPointerDown={(event) => {
                      if (event.target === event.currentTarget) {
                        onSelectAudioTrack(track.id);
                        onSeek(timeFromClientX(event.clientX));
                      }
                    }}
                  >
                    {clips.length === 0 && (
                      <span className="timeline-row-hint">
                        Añade audio desde la biblioteca
                      </span>
                    )}
                    {clips.map((clip) => {
                      const asset = findAsset(project, clip.assetId);
                      const clipLength = audioClipDuration(clip);
                      const clipWidth = Math.max(18, clipLength * pxPerSec);
                      const selected = clip.id === selectedAudioClipId;
                      const fadeIn = Math.min(
                        clipLength,
                        Math.max(0, clip.fadeInSec),
                      );
                      const fadeOut = Math.min(
                        clipLength - fadeIn,
                        Math.max(0, clip.fadeOutSec),
                      );
                      return (
                        <div
                          className={`timeline-audio-clip ${
                            selected ? "is-selected" : ""
                          } ${
                            draggingAudioId === clip.id ? "is-dragging" : ""
                          } ${fadingId === clip.id ? "is-fading" : ""}`}
                          key={clip.id}
                          style={{
                            left: clip.startSec * pxPerSec,
                            width: clipWidth,
                          }}
                          title={`${asset?.name ?? "Audio"} · ${formatTimecode(
                            clip.startSec,
                            1,
                          )} – ${formatTimecode(audioClipEnd(clip), 1)}`}
                          role="button"
                          tabIndex={0}
                          aria-label={`Audio ${asset?.name ?? "sin archivo"}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelectAudioClip(clip.id);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              onSelectAudioClip(clip.id);
                            }
                          }}
                          onPointerDown={(event) =>
                            beginAudioClipDrag(event, clip)
                          }
                        >
                          <AudioWaveform
                            waveform={waveforms[clip.assetId]}
                            assetDurationSec={asset?.durationSec ?? clipLength}
                            trimStartSec={clip.trimStartSec}
                            trimEndSec={clip.trimEndSec}
                          />
                          <span className="timeline-audio-name">
                            {asset?.name ?? "Audio no encontrado"}
                          </span>
                          <span className="timeline-audio-meta">
                            {formatTimecode(clipLength, 0)}
                            {Math.abs(clampSpeed(clip.speed) - 1) > 0.001
                              ? ` · ${clampSpeed(clip.speed).toFixed(2)}×`
                              : ""}
                          </span>
                          {fadeIn > 0.001 && (
                            <span
                              className="timeline-fade-wedge is-audio is-in"
                              style={{ width: fadeIn * pxPerSec }}
                            />
                          )}
                          {fadeOut > 0.001 && (
                            <span
                              className="timeline-fade-wedge is-audio is-out"
                              style={{ width: fadeOut * pxPerSec }}
                            />
                          )}
                          <span
                            className="timeline-fade-handle is-audio is-start"
                            style={{
                              left: `${Math.min(
                                clipWidth - 7,
                                Math.max(7, fadeIn * pxPerSec),
                              )}px`,
                            }}
                            title={`Fundido de audio: ${formatTimecode(
                              fadeIn,
                              2,
                            )}`}
                            onPointerDown={(event) =>
                              beginFadeDrag(
                                event,
                                clip.id,
                                "audio",
                                "start",
                                fadeIn,
                                fadeOut,
                                clipLength,
                              )
                            }
                          />
                          <span
                            className="timeline-fade-handle is-audio is-end"
                            style={{
                              right: `${Math.min(
                                clipWidth - 7,
                                Math.max(7, fadeOut * pxPerSec),
                              )}px`,
                            }}
                            title={`Fundido de audio: ${formatTimecode(
                              fadeOut,
                              2,
                            )}`}
                            onPointerDown={(event) =>
                              beginFadeDrag(
                                event,
                                clip.id,
                                "audio",
                                "end",
                                fadeIn,
                                fadeOut,
                                clipLength,
                              )
                            }
                          />
                          {clip.volumeKeyframes.map((point, pointIndex) => (
                            <span
                              className="timeline-keyframe-dot"
                              key={`kf-${point.timeSec}-${pointIndex}`}
                              style={{
                                left: `${Math.min(
                                  clipWidth - 5,
                                  Math.max(
                                    3,
                                    point.timeSec * pxPerSec,
                                  ),
                                )}px`,
                              }}
                              title={`Volumen ${Math.round(
                                point.volume * 100,
                              )}% · ${formatTimecode(point.timeSec, 2)}`}
                            />
                          ))}
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              <div
                className="timeline-track-row title-row"
                style={{ height: TRACK_HEIGHT }}
                aria-label="Pista de títulos T1"
                onPointerDown={(event) => {
                  if (event.target === event.currentTarget) {
                    onSeek(timeFromClientX(event.clientX));
                  }
                }}
              >
                {project.titles.length === 0 && (
                  <span className="timeline-row-hint">
                    Pulsa el + de T1 para añadir un título
                  </span>
                )}
                {project.titles.map((title) => {
                  const selected = title.id === selectedTitleId;
                  const width = Math.max(
                    18,
                    titleDuration(title) * pxPerSec,
                  );
                  return (
                    <div
                      className={`timeline-title-clip ${
                        selected ? "is-selected" : ""
                      }`}
                      key={title.id}
                      style={{
                        left: title.startSec * pxPerSec,
                        width,
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`Título ${title.text || "sin texto"}`}
                      title={title.text}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onSelectTitle(title.id);
                      }}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onSelectTitle(title.id);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onSelectTitle(title.id);
                        }
                      }}
                    >
                      <span className="timeline-title-name">
                        {title.text || "Título"}
                      </span>
                      <span className="timeline-title-meta">
                        {formatTimecode(titleDuration(title), 0)}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div
                className="timeline-track-row graphic-row"
                style={{ height: TRACK_HEIGHT }}
                aria-label="Pista de gráficos G1"
                onPointerDown={(event) => {
                  if (event.target === event.currentTarget) {
                    onSeek(timeFromClientX(event.clientX));
                  }
                }}
              >
                {(project.graphics ?? []).length === 0 && (
                  <span className="timeline-row-hint">
                    Añade stickers, formas o plantillas desde Gráficos
                  </span>
                )}
                {(project.graphics ?? []).map((graphic) => {
                  const selected = graphic.id === selectedGraphicId;
                  const width = Math.max(
                    18,
                    (graphic.endSec - graphic.startSec) * pxPerSec,
                  );
                  return (
                    <div
                      className={`timeline-title-clip timeline-graphic-clip ${
                        selected ? "is-selected" : ""
                      }`}
                      key={graphic.id}
                      style={{
                        left: graphic.startSec * pxPerSec,
                        width,
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`Gráfico ${graphicDisplayName(graphic)}`}
                      title={`${graphicDisplayName(graphic)} · ${formatTimecode(
                        graphic.startSec,
                        1,
                      )} – ${formatTimecode(graphic.endSec, 1)}`}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onSelectGraphic(graphic.id);
                      }}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onSelectGraphic(graphic.id);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onSelectGraphic(graphic.id);
                        }
                      }}
                    >
                      <span className="timeline-title-name">
                        {graphicDisplayName(graphic)}
                      </span>
                      <span className="timeline-title-meta">
                        {formatTimecode(graphic.endSec - graphic.startSec, 0)}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div
                className="timeline-playhead"
                style={{ left: currentTime * pxPerSec }}
              >
                <span className="timeline-playhead-handle" />
              </div>
            </div>

            {(inPoint != null || outPoint != null) &&
              (outPoint ?? duration) > (inPoint ?? 0) && (
                <div
                  className="timeline-range-overlay"
                  style={{
                    left: (inPoint ?? 0) * pxPerSec,
                    width:
                      ((outPoint ?? duration) - (inPoint ?? 0)) * pxPerSec,
                  }}
                />
              )}
            {inPoint != null && (
              <div
                className="timeline-range-marker is-in"
                style={{ left: inPoint * pxPerSec }}
                title={`Entrada: ${formatTimecode(inPoint, 2)}`}
              >
                <span>I</span>
              </div>
            )}
            {outPoint != null && (
              <div
                className="timeline-range-marker is-out"
                style={{ left: outPoint * pxPerSec }}
                title={`Salida: ${formatTimecode(outPoint, 2)}`}
              >
                <span>O</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function audioRoleLabel(role: EditorProject["audioTracks"][number]["role"]): string {
  if (role === "voz") return "Voz";
  if (role === "musica") return "Música";
  if (role === "efectos") return "Efectos";
  return "Sin rol";
}

function audioRoleShortLabel(
  role: EditorProject["audioTracks"][number]["role"],
): string {
  if (role === "voz") return "VOZ";
  if (role === "musica") return "MÚS";
  if (role === "efectos") return "FX";
  return "";
}

function roundToFrame(value: number, fps: number): number {
  const safeFps = Math.max(1, fps);
  return Math.round(value * safeFps) / safeFps;
}

function tickInterval(pxPerSec: number): number {
  if (pxPerSec >= 200) return 0.5;
  if (pxPerSec >= 100) return 1;
  if (pxPerSec >= 60) return 2;
  if (pxPerSec >= 30) return 5;
  if (pxPerSec >= 16) return 10;
  return 20;
}

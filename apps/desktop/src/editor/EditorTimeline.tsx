import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  EditorAudioClip,
  EditorClip,
  EditorGraphic,
  EditorProject,
  EditorTitleClip,
  WaveformData,
} from "./types";
import { AudioWaveform } from "./AudioWaveform";
import { ClipFilmstrip } from "./ClipFilmstrip";
import { playheadClock } from "./playheadClock";
import {
  audioClipDuration,
  audioClipEnd,
  clampFadePair,
  clampSpeed,
  clipDuration,
  clipEffectiveSpeed,
  clipEnd,
  findAsset,
  graphicDisplayName,
  MIN_TITLE_SEC,
  projectDuration,
  snapTime,
  timelineWidthSec,
  trackIndex,
  transitionDuration,
  transitionLabel,
} from "./project";
import {
  moveVideoClip,
  resizeAudioClip,
  resizeVideoClip,
  snapRange,
  type ClipEdge,
} from "./timelineEdit";
import { formatTimecode } from "../lib/format";
import {
  packGraphicLanes,
  type GraphicLaneLayout,
} from "./graphicLanes";
import {
  IconChevronDown,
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
  collapsed: boolean;
  onToggleCollapsed: () => void;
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
  filmstrips: Record<string, string[]>;
  clipLook: ClipLook;
  missing: Set<string>;
  onSelectClip: (clipId: string) => void;
  onSelectAudioClip: (clipId: string) => void;
  onSelectTitle: (titleId: string) => void;
  onSelectGraphic: (graphicId: string) => void;
  onSelectTrack: (trackId: string) => void;
  onSelectAudioTrack: (trackId: string) => void;
  onSeek: (time: number) => void;
  /** Sustituye los clips de video durante un arrastre. */
  onArrangeClips: (clips: EditorClip[]) => void;
  onMoveAudioClip: (
    clipId: string,
    patch: { startSec?: number; trackId?: string },
  ) => void;
  onResizeAudioClip: (clip: EditorAudioClip) => void;
  onChangeTitle: (titleId: string, patch: OverlayPatch) => void;
  onChangeGraphic: (graphicId: string, patch: OverlayPatch) => void;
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
  /** Se empieza o se termina de arrastrar un borde. */
  onTrimmingChange: (trimming: boolean) => void;
};

export type OverlayPatch = {
  startSec?: number;
  endSec?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
};

type OverlayKind = "title" | "graphic";

type DragState = {
  clipId: string;
  startX: number;
  originalStart: number;
  originalTrack: string;
  duration: number;
  base: EditorProject;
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
  scope: "video" | "clip-audio" | "audio" | OverlayKind;
  side: "start" | "end";
  startX: number;
  originalIn: number;
  originalOut: number;
  duration: number;
  moved: boolean;
  snapshotDone: boolean;
};

const EPSILON_SEC = 0.001;
const RESIZE_HINT =
  "Encoge para recortar o estira para recuperar lo recortado. Con Mayús, estirar ralentiza.";
const RULER_HEIGHT = 30;
/** Cómo se ven los clips de la pista de video (Ajustes del editor). */
export type ClipLook = {
  mode: "frames" | "color";
  /** Brillo de los fotogramas, en % (100 = normal). */
  brightness: number;
  color: string;
};

export const DEFAULT_CLIP_LOOK: ClipLook = {
  mode: "frames",
  brightness: 100,
  color: "#3d6f8f",
};

/** Color claro: el nombre del clip pasa a texto oscuro. */
function isLightColor(hex: string): boolean {
  const value = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!value) {
    return false;
  }
  const [r, g, b] = [0, 2, 4].map(
    (at) => parseInt(value.slice(at, at + 2), 16) / 255,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6;
}

const TRACK_HEIGHT = 48;
const GRAPHIC_LANE_HEIGHT = 40;
// Más alta: los controles del clip van entre los tiradores de imagen y audio.
const VIDEO_TRACK_HEIGHT = 62;

export function EditorTimeline({
  project,
  collapsed,
  onToggleCollapsed,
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
  filmstrips,
  clipLook,
  missing,
  onSelectClip,
  onSelectAudioClip,
  onSelectTitle,
  onSelectGraphic,
  onSelectTrack,
  onSelectAudioTrack,
  onSeek,
  onArrangeClips,
  onMoveAudioClip,
  onResizeAudioClip,
  onChangeTitle,
  onChangeGraphic,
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
  onTrimmingChange,
}: Props) {
  const solidClips = clipLook.mode === "color";
  const lightClips = isLightColor(clipLook.color);
  const mediaFilter =
    Math.abs(clipLook.brightness - 100) > 0.5
      ? `brightness(${clipLook.brightness / 100})`
      : undefined;
  const projectRef = useRef(project);
  const currentTimeRef = useRef(currentTime);
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  const sectionRef = useRef<HTMLElement>(null);
  const timelineBodyRef = useRef<HTMLDivElement>(null);
  const headersRef = useRef<HTMLDivElement>(null);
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
  const audioDragRef = useRef<AudioDragState | null>(null);
  const fadeDragRef = useRef<FadeDragState | null>(null);
  const frozenGraphicLanesRef = useRef<{
    id: string;
    layout: GraphicLaneLayout;
  } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [trimmingId, setTrimmingId] = useState<string | null>(null);
  const [fadingId, setFadingId] = useState<string | null>(null);
  const trimming = trimmingId !== null;
  useEffect(() => {
    onTrimmingChange(trimming);
  }, [onTrimmingChange, trimming]);
  const [draggingAudioId, setDraggingAudioId] = useState<string | null>(
    null,
  );

  const baseGraphicLanes = useMemo(
    () => packGraphicLanes(project.graphics ?? []),
    [project.graphics],
  );
  const frozenGraphicLanes = frozenGraphicLanesRef.current;
  const activeGraphicLanes =
    frozenGraphicLanes &&
    (frozenGraphicLanes.id === draggingId ||
      frozenGraphicLanes.id === trimmingId)
      ? frozenGraphicLanes.layout
      : baseGraphicLanes;
  const graphicLaneCount = activeGraphicLanes.laneCount;
  const graphicStacked = graphicLaneCount > 1;
  const graphicRowHeight = graphicStacked
    ? graphicLaneCount * GRAPHIC_LANE_HEIGHT
    : TRACK_HEIGHT;

  const selectedTitle = selectedTitleId
    ? project.titles.find((title) => title.id === selectedTitleId) ?? null
    : null;
  const selectedGraphic = selectedGraphicId
    ? (project.graphics ?? []).find(
        (graphic) => graphic.id === selectedGraphicId,
      ) ?? null
    : null;
  const selectedOverlay = selectedGraphic
    ? { kind: "graphic" as const, name: graphicDisplayName(selectedGraphic) }
    : selectedTitle
      ? {
          kind: "title" as const,
          name: selectedTitle.text || "Título",
        }
      : null;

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
      const scroll = timelineBodyRef.current;
      if (scroll) {
        const bounds = scroll.getBoundingClientRect();
        const headerWidth = headersRef.current?.offsetWidth ?? 0;
        const visibleWidth = Math.max(0, bounds.width - headerWidth);
        const offset = Math.max(
          0,
          Math.min(
            visibleWidth,
            event.clientX - bounds.left - headerWidth,
          ),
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
    const scroll = timelineBodyRef.current;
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

  // Durante la reproducción el cabezal sigue al reloj del motor en cada
  // fotograma, escribiendo el DOM directamente: React solo recibe el tiempo
  // unas pocas veces por segundo y no hace falta re-renderizar la línea de
  // tiempo para que el cabezal se mueva con fluidez.
  const playheadRef = useRef<HTMLDivElement>(null);
  const frozenPlayheadRef = useRef<number | null>(null);
  if (playing) {
    if (frozenPlayheadRef.current === null) {
      frozenPlayheadRef.current = currentTime * pxPerSec;
    }
  } else {
    frozenPlayheadRef.current = null;
  }
  const playheadLeft = playing
    ? (frozenPlayheadRef.current ?? currentTime * pxPerSec)
    : currentTime * pxPerSec;

  useEffect(() => {
    if (!playing) {
      return;
    }
    const follow = (time: number) => {
      const x = time * pxPerSec;
      const head = playheadRef.current;
      if (head) {
        head.style.left = `${x}px`;
      }
      const element = timelineBodyRef.current;
      if (!element) {
        return;
      }
      const headerWidth = headersRef.current?.offsetWidth ?? 0;
      const visibleWidth = Math.max(120, element.clientWidth - headerWidth);
      const margin = 40;
      if (
        x < element.scrollLeft + margin ||
        x > element.scrollLeft + visibleWidth - margin
      ) {
        element.scrollLeft = Math.max(0, x - visibleWidth * 0.3);
      }
    };
    if (playheadClock.playing()) {
      follow(playheadClock.time());
    }
    return playheadClock.subscribe((time, clockPlaying) => {
      if (clockPlaying) {
        follow(time);
      }
    });
  }, [playing, pxPerSec]);

  // Al seleccionar un título o gráfico, asegurar que su clip quede visible
  // aunque la selección venga de la vista previa o del inspector.
  useEffect(() => {
    const body = timelineBodyRef.current;
    if (!body) {
      return;
    }
    const item = selectedGraphicId
      ? (projectRef.current.graphics ?? []).find(
          (graphic) => graphic.id === selectedGraphicId,
        )
      : selectedTitleId
        ? projectRef.current.titles.find(
            (title) => title.id === selectedTitleId,
          )
        : null;
    if (!item) {
      return;
    }
    const px = pxPerSecRef.current;
    const headerWidth = headersRef.current?.offsetWidth ?? 0;
    const visibleWidth = Math.max(80, body.clientWidth - headerWidth);
    const margin = 36;
    const startX = item.startSec * px;
    const endX = item.endSec * px;
    const fullyVisible =
      startX >= body.scrollLeft + margin &&
      endX <= body.scrollLeft + visibleWidth - margin;
    if (!fullyVisible) {
      const tooWide = endX - startX > visibleWidth - margin * 2;
      const target = tooWide
        ? startX - margin
        : (startX + endX) / 2 - visibleWidth / 2;
      const maxScroll = Math.max(
        0,
        body.scrollWidth - body.clientWidth,
      );
      body.scrollLeft = Math.min(maxScroll, Math.max(0, target));
    }

    const clip = Array.from(
      sectionRef.current?.querySelectorAll<HTMLElement>(
        "[data-timeline-item-id]",
      ) ?? [],
    ).find((element) => element.dataset.timelineItemId === item.id);
    if (!clip) {
      return;
    }
    const bodyRect = body.getBoundingClientRect();
    const clipRect = clip.getBoundingClientRect();
    if (clipRect.top < bodyRect.top + 6) {
      body.scrollTop -= bodyRect.top + 6 - clipRect.top;
    } else if (clipRect.bottom > bodyRect.bottom - 8) {
      body.scrollTop += clipRect.bottom - (bodyRect.bottom - 8);
    }
  }, [selectedGraphicId, selectedTitleId]);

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
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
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
      base: projectRef.current,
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
      const candidates = [0, currentTimeRef.current];
      for (const item of drag.base.clips) {
        if (item.id === drag.clipId) {
          continue;
        }
        candidates.push(item.startSec, clipEnd(item));
      }
      nextStart = snapRange(nextStart, drag.duration, candidates, pxPerSec);

      const element = document.elementFromPoint(
        moveEvent.clientX,
        moveEvent.clientY,
      );
      const trackElement = element?.closest<HTMLElement>("[data-video-track]");
      const trackId = trackElement?.dataset.videoTrack ?? drag.originalTrack;

      onArrangeClips(
        moveVideoClip(drag.base, drag.clipId, trackId, nextStart),
      );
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

  /** Arrastre horizontal: avisa del desplazamiento en segundos. */
  const beginTimeDrag = (
    event: ReactPointerEvent<HTMLElement>,
    id: string,
    setActive: (id: string | null) => void,
    onDelta: (deltaSec: number, event: PointerEvent) => void,
    onEnd?: () => void,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    let moved = false;
    const move = (moveEvent: PointerEvent) => {
      if (!moved) {
        if (Math.abs(moveEvent.clientX - startX) < 2) {
          return;
        }
        moved = true;
        onSnapshot();
        setActive(id);
      }
      onDelta((moveEvent.clientX - startX) / pxPerSec, moveEvent);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setActive(null);
      onEnd?.();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  /** Bordes a los que se imanta un arrastre, sin contar el propio elemento. */
  const snapCandidates = (base: EditorProject, ownId: string): number[] => {
    const candidates = [0, currentTimeRef.current];
    for (const item of base.clips) {
      if (item.id !== ownId) {
        candidates.push(item.startSec, clipEnd(item));
      }
    }
    for (const item of base.audioClips) {
      if (item.id !== ownId) {
        candidates.push(item.startSec, audioClipEnd(item));
      }
    }
    for (const item of [...base.titles, ...(base.graphics ?? [])]) {
      if (item.id !== ownId) {
        candidates.push(item.startSec, item.endSec);
      }
    }
    return candidates;
  };

  const beginClipResize = (
    event: ReactPointerEvent<HTMLSpanElement>,
    clip: EditorClip,
    side: ClipEdge,
  ) => {
    const base = projectRef.current;
    const track = base.videoTracks.find((item) => item.id === clip.trackId);
    if (event.button !== 0 || track?.locked) {
      return;
    }
    onSelectClip(clip.id);
    const origin = side === "start" ? clip.startSec : clipEnd(clip);
    const candidates = snapCandidates(base, clip.id);
    beginTimeDrag(event, clip.id, setTrimmingId, (delta, moveEvent) => {
      const edge = snapTime(
        roundToFrame(origin + delta, fps),
        candidates,
        pxPerSec,
      );
      onArrangeClips(
        resizeVideoClip(base, clip.id, side, edge, !moveEvent.shiftKey),
      );
    });
  };

  const beginAudioResize = (
    event: ReactPointerEvent<HTMLSpanElement>,
    clip: EditorAudioClip,
    side: ClipEdge,
  ) => {
    if (event.button !== 0) {
      return;
    }
    const base = projectRef.current;
    onSelectAudioClip(clip.id);
    const origin = side === "start" ? clip.startSec : audioClipEnd(clip);
    const candidates = snapCandidates(base, clip.id);
    beginTimeDrag(event, clip.id, setTrimmingId, (delta, moveEvent) => {
      const edge = snapTime(origin + delta, candidates, pxPerSec);
      const resized = resizeAudioClip(
        base,
        clip.id,
        side,
        edge,
        !moveEvent.shiftKey,
      );
      if (resized) {
        onResizeAudioClip(resized);
      }
    });
  };

  const selectOverlay = (kind: OverlayKind, id: string) =>
    kind === "title" ? onSelectTitle(id) : onSelectGraphic(id);

  const changeOverlay = (
    kind: OverlayKind,
    id: string,
    patch: OverlayPatch,
  ) =>
    kind === "title" ? onChangeTitle(id, patch) : onChangeGraphic(id, patch);

  const beginOverlayDrag = (
    event: ReactPointerEvent<HTMLElement>,
    kind: OverlayKind,
    item: EditorTitleClip | EditorGraphic,
    part: ClipEdge | "body",
  ) => {
    if (event.button !== 0) {
      return;
    }
    selectOverlay(kind, item.id);
    const { startSec, endSec, fadeInSec, fadeOutSec } = item;
    const length = endSec - startSec;
    const candidates = snapCandidates(projectRef.current, item.id);
    if (kind === "graphic") {
      frozenGraphicLanesRef.current = {
        id: item.id,
        layout: baseGraphicLanes,
      };
    }
    beginTimeDrag(
      event,
      item.id,
      part === "body" ? setDraggingId : setTrimmingId,
      (delta) => {
        if (part === "body") {
          const start = snapRange(
            Math.max(0, startSec + delta),
            length,
            candidates,
            pxPerSec,
          );
          changeOverlay(kind, item.id, {
            startSec: start,
            endSec: start + length,
          });
          return;
        }
        const edge = snapTime(
          (part === "start" ? startSec : endSec) + delta,
          candidates,
          pxPerSec,
        );
        const nextStart =
          part === "start" ? Math.min(edge, endSec - MIN_TITLE_SEC) : startSec;
        const nextEnd =
          part === "end" ? Math.max(edge, startSec + MIN_TITLE_SEC) : endSec;
        changeOverlay(kind, item.id, {
          startSec: Math.max(0, nextStart),
          endSec: nextEnd,
          ...clampFadePair(fadeInSec, fadeOutSec, nextEnd - nextStart),
        });
      },
      kind === "graphic"
        ? () => {
            frozenGraphicLanesRef.current = null;
          }
        : undefined,
    );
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
    if (scope === "video" || scope === "clip-audio") {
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
    if (scope === "title" || scope === "graphic") {
      selectOverlay(scope, clipId);
    } else if (scope === "audio") {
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

      if (drag.scope === "title" || drag.scope === "graphic") {
        changeOverlay(
          drag.scope,
          drag.clipId,
          drag.side === "start"
            ? { fadeInSec: next }
            : { fadeOutSec: next },
        );
      } else if (drag.scope === "audio") {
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
    const element = timelineBodyRef.current;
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

  const renderOverlay = (
    kind: OverlayKind,
    item: EditorTitleClip | EditorGraphic,
    name: string,
  ) => {
    const length = Math.max(0, item.endSec - item.startSec);
    const width = Math.max(18, length * pxPerSec);
    const fades = clampFadePair(item.fadeInSec, item.fadeOutSec, length);
    const selected =
      item.id === (kind === "title" ? selectedTitleId : selectedGraphicId);
    const isGraphic = kind === "graphic";
    const lane = isGraphic
      ? activeGraphicLanes.laneById.get(item.id) ?? 0
      : 0;
    const stacked = isGraphic && graphicStacked;
    const style: CSSProperties = {
      left: item.startSec * pxPerSec,
      width,
      ...(stacked
        ? {
            top: lane * GRAPHIC_LANE_HEIGHT + 5,
            height: GRAPHIC_LANE_HEIGHT - 10,
            bottom: "auto",
          }
        : {}),
    };
    return (
      <div
        className={`timeline-title-clip ${
          isGraphic ? "timeline-graphic-clip" : ""
        } ${stacked ? "is-stacked" : ""} ${
          selected ? "is-selected" : ""
        } ${draggingId === item.id ? "is-dragging" : ""} ${
          trimmingId === item.id ? "is-trimming" : ""
        } ${fadingId === item.id ? "is-fading" : ""}`}
        key={item.id}
        data-timeline-item-id={item.id}
        data-lane={isGraphic ? lane : undefined}
        style={style}
        role="button"
        tabIndex={0}
        aria-label={`${kind === "title" ? "Título" : "Gráfico"} ${name}`}
        title={`${name} · ${formatTimecode(
          item.startSec,
          1,
        )} – ${formatTimecode(item.endSec, 1)}`}
        onPointerDown={(event) => beginOverlayDrag(event, kind, item, "body")}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            selectOverlay(kind, item.id);
          }
        }}
      >
        <span className="timeline-title-name">{name}</span>
        <span className="timeline-title-meta">{formatTimecode(length, 1)}</span>
        {(["start", "end"] as const).map((side) => {
          const isStart = side === "start";
          const value = isStart ? fades.fadeInSec : fades.fadeOutSec;
          const offset = `${Math.min(
            width - 7,
            Math.max(7, value * pxPerSec),
          )}px`;
          return (
            <Fragment key={side}>
              {value > EPSILON_SEC && (
                <span
                  className={`timeline-fade-wedge is-title ${
                    isStart ? "is-in" : "is-out"
                  }`}
                  style={{ width: value * pxPerSec }}
                />
              )}
              <span
                className={`timeline-fade-handle is-title is-${side}`}
                style={isStart ? { left: offset } : { right: offset }}
                title={`${
                  isStart ? "Entrada" : "Salida"
                } gradual: ${formatTimecode(value, 2)}`}
                onPointerDown={(event) =>
                  beginFadeDrag(
                    event,
                    item.id,
                    kind,
                    side,
                    fades.fadeInSec,
                    fades.fadeOutSec,
                    length,
                  )
                }
              />
            </Fragment>
          );
        })}
        <ResizeHandles
          width={width}
          hint="Arrastra para cambiar la duración"
          onBegin={(event, side) => beginOverlayDrag(event, kind, item, side)}
        />
      </div>
    );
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
      } ${collapsed ? "is-collapsed" : ""}`}
      ref={sectionRef}
      style={
        mediaFilter
          ? ({ "--clip-media-filter": mediaFilter } as CSSProperties)
          : undefined
      }
    >
      <div className="editor-timeline-toolbar">
        <div className="timeline-toolbar-left">
          <span className="timeline-duration">
            {formatTimecode(duration, 1)}
          </span>
          {selectedOverlay && (
            <span
              className={`timeline-selection-chip is-${selectedOverlay.kind}`}
              title={`${
                selectedOverlay.kind === "graphic" ? "Gráfico" : "Título"
              } seleccionado: ${selectedOverlay.name}`}
            >
              <span className="timeline-selection-kind">
                {selectedOverlay.kind === "graphic" ? "G" : "T"}
              </span>
              <span className="timeline-selection-name">
                {selectedOverlay.name}
              </span>
            </span>
          )}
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
          <button
            type="button"
            className={`timeline-collapse-toggle ${
              collapsed ? "is-expanded" : ""
            }`}
            onClick={onToggleCollapsed}
            title={
              collapsed
                ? "Mostrar la timeline"
                : "Ocultar la timeline para ampliar la vista previa"
            }
            aria-label={collapsed ? "Mostrar timeline" : "Ocultar timeline"}
            aria-expanded={!collapsed}
          >
            <IconChevronDown size={14} />
            {collapsed && <span>Mostrar timeline</span>}
          </button>
        </div>
      </div>

      <div className="editor-timeline-body" ref={timelineBodyRef}>
        <div className="timeline-headers" ref={headersRef}>
          <div style={{ height: RULER_HEIGHT }} className="timeline-ruler-corner">
            <span>Pistas</span>
          </div>

          {project.videoTracks.map((track) => (
            <div
              className={`timeline-track-header ${
                activeTrackId === track.id ? "is-active" : ""
              } ${track.locked ? "is-locked" : ""}`}
              key={track.id}
              style={{ height: VIDEO_TRACK_HEIGHT }}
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
            className="timeline-track-header graphic-header"
            style={{ height: graphicRowHeight }}
            title={
              graphicStacked
                ? `Pista de gráficos G1 · ${graphicLaneCount} carriles por solapamiento`
                : "Pista de gráficos: stickers, formas y plantillas"
            }
          >
            <span className="track-kind title">G</span>
            <span className="track-name">G1</span>
            {graphicStacked && (
              <span className="track-lane-count">×{graphicLaneCount}</span>
            )}
          </div>
        </div>

        <div
          className={`timeline-scroll ${panning ? "is-panning" : ""}`}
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
                    style={{ height: VIDEO_TRACK_HEIGHT }}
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
                    {clips.map((clip, clipIndex) => {
                      const asset = findAsset(project, clip.assetId);
                      const clipLength = clipDuration(clip);
                      const width = Math.max(14, clipLength * pxPerSec);
                      // La insignia de transición tapa el inicio del clip.
                      const overlapPx =
                        clipIndex > 0 && clip.transitionIn
                          ? Math.min(
                              90,
                              Math.max(
                                0,
                                clipEnd(clips[clipIndex - 1]) - clip.startSec,
                              ) * pxPerSec,
                            )
                          : 0;
                      const controlsWidth = width - overlapPx - 32;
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
                          } ${solidClips ? "is-solid" : ""} ${
                            solidClips && lightClips ? "is-light" : ""
                          }`}
                          key={clip.id}
                          style={{
                            left: clip.startSec * pxPerSec,
                            width,
                            ...(solidClips
                              ? { background: clipLook.color }
                              : {}),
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
                          {solidClips ? null : asset?.kind === "video" &&
                            filmstrips[clip.assetId]?.length ? (
                            <ClipFilmstrip
                              clip={clip}
                              asset={asset}
                              frames={filmstrips[clip.assetId]}
                              clipLengthSec={clipLength}
                              widthPx={width}
                              heightPx={VIDEO_TRACK_HEIGHT - 12}
                            />
                          ) : (
                            thumbnails[clip.assetId] && (
                              <img
                                className="timeline-clip-thumb"
                                src={thumbnails[clip.assetId]}
                                alt=""
                              />
                            )
                          )}
                          <div className="timeline-clip-shade" />
                          <div
                            className="timeline-clip-content"
                            style={{ paddingLeft: 16 + overlapPx }}
                          >
                            <span className="timeline-clip-name">
                              {asset?.name ?? "Archivo no encontrado"}
                            </span>
                            <span className="timeline-clip-controls">
                              {asset?.hasAudio && controlsWidth >= 20 && (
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
                                      : "Quitar audio del clip"
                                  }
                                  title={
                                    track.locked
                                      ? "Capa bloqueada"
                                      : clip.muted
                                        ? "Activar audio del clip"
                                        : "Quitar audio del clip"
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
                                    <IconVolumeOff size={14} />
                                  ) : (
                                    <IconVolume size={14} />
                                  )}
                                  {clip.muted && controlsWidth >= 120 && (
                                    <span>Sin audio</span>
                                  )}
                                </button>
                              )}
                              {controlsWidth >= 60 && (
                                <span className="timeline-clip-meta">
                                  {formatTimecode(clipDuration(clip), 0)}
                                </span>
                              )}
                              {controlsWidth >= 100 &&
                                asset?.kind !== "image" &&
                                (clip.speedKeyframes.length > 0 ||
                                  Math.abs(clampSpeed(clip.speed) - 1) >
                                    0.001) && (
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
                            </span>
                          </div>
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
                          {!track.locked && (
                            <ResizeHandles
                              width={width}
                              hint={
                                asset?.kind === "image"
                                  ? "Arrastra para cambiar la duración"
                                  : RESIZE_HINT
                              }
                              onBegin={(event, side) =>
                                beginClipResize(event, clip, side)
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
                          } ${trimmingId === clip.id ? "is-trimming" : ""} ${fadingId === clip.id ? "is-fading" : ""}`}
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
                            bars={Math.round(clipWidth / 3)}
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
                          <ResizeHandles
                            width={clipWidth}
                            hint={RESIZE_HINT}
                            onBegin={(event, side) =>
                              beginAudioResize(event, clip, side)
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              <div
                className={`timeline-track-row title-row ${
                  selectedTitle ? "has-selection" : ""
                }`}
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
                {project.titles.map((title) =>
                  renderOverlay("title", title, title.text || "Título"),
                )}
              </div>

              <div
                className={`timeline-track-row graphic-row ${
                  graphicStacked ? "is-stacked" : ""
                } ${selectedGraphic ? "has-selection" : ""}`}
                style={{ height: graphicRowHeight }}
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
                {(project.graphics ?? []).map((graphic) =>
                  renderOverlay(
                    "graphic",
                    graphic,
                    graphicDisplayName(graphic),
                  ),
                )}
              </div>

              <div
                ref={playheadRef}
                className="timeline-playhead"
                style={{ left: playheadLeft }}
                onPointerDown={beginSeek}
                title="Arrastra para mover el cursor de tiempo"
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

function ResizeHandles({
  width,
  hint,
  onBegin,
}: {
  width: number;
  hint: string;
  onBegin: (event: ReactPointerEvent<HTMLSpanElement>, side: ClipEdge) => void;
}) {
  // En clips muy cortos queda sitio en el centro para moverlos.
  const size = Math.min(14, width / 3);
  return (
    <>
      {(["start", "end"] as const).map((side) => (
        <span
          key={side}
          className={`timeline-trim-handle is-${side}`}
          style={{ width: size }}
          title={hint}
          onPointerDown={(event) => onBegin(event, side)}
        />
      ))}
    </>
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

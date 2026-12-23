import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { mediaUrl } from "../lib/media";
import {
  ClipVideo,
  HANDOFF_MS,
  PooledAudio,
  PooledVideo,
  frameSerial,
  mediaOf,
  mediaTimeAt,
  type PreviewMedia,
} from "./PooledMedia";
import type { EncoderPreference } from "../types";
import type {
  EditorAsset,
  EditorChromaKey,
  EditorClip,
  EditorColor,
  EditorFit,
  EditorGraphic,
  EditorProject,
  EditorTitleClip,
  EditorTracker,
  EditorTransform,
  PreviewAcceleration,
  WaveformData,
} from "./types";
import { computePreviewAudioLevels } from "./audioLevels";
import {
  audioClipDuration,
  audioClipEnd,
  audioClipGainAt,
  clampSpeed,
  clipDuration,
  clipEnd,
  clipInstantSpeedAtElapsed,
  clipSourceSpan,
  findAsset,
  graphicDisplayName,
  graphicFadeFactor,
  graphicProgress,
  imageFadeFactor,
  isBaseTrack,
  isClipActive,
  isGraphicActive,
  isTitleActive,
  nextClipOnTrack,
  previousClipOnTrack,
  projectDuration,
  sourceOffsetForClipElapsed,
  titleOpacity,
  transformAtClipTime,
  transitionDuration,
  videoClipAudioGainAt,
} from "./project";
import { formatTimecode } from "../lib/format";
import { registerCustomFont } from "../lib/customFonts";
import { multiply, sourceToCanvas } from "./tracking";
import {
  contentTimeAt,
  drawTrackers,
  isContentFrozen,
  makeTrackerScratch,
  shownSourceTime,
  trackerMediaKey,
  trackerVideos,
  type Drawable,
  type TrackerScratch,
} from "./trackingPreview";
import { graphicPose, titlePose, unanchorDelta } from "./anchor";
import {
  activeKeyframesAnimation,
  evaluateGraphicAnimation,
  evaluateGraphicAnimations,
  upsertGraphicKeyframe,
} from "./graphicAnimation";
import { isTrackerActive } from "./tracking";
import { playheadClock } from "./playheadClock";
import { TrackingOverlay } from "./TrackingOverlay";
import type { TrackingStage } from "./useTracking";
import { applyLutToPixels, loadLut, loadedLut, type CubeLut } from "./lut";
import {
  AUTO_PREVIEW_HEIGHT,
  PREVIEW_RESOLUTIONS,
  type PreviewResolution,
} from "./previewResolution";
import {
  IconCheck,
  IconChevronDown,
  IconLoader,
  IconMonitor,
  IconPause,
  IconPlay,
  IconVideo,
  IconWarning,
} from "../components/Icons";

export interface EditorPreviewHandle {
  play: (startTime?: number) => void;
  pause: () => void;
}

type Props = {
  project: EditorProject;
  selectedClip: EditorClip | null;
  selectedAsset: EditorAsset | null;
  currentTime: number;
  playing: boolean;
  thumbnails: Record<string, string>;
  waveforms: Record<string, WaveformData>;
  previewResolution: PreviewResolution;
  previewHeight: number | null;
  encoderPreference: EncoderPreference;
  onPreviewResolutionChange: (resolution: PreviewResolution) => void;
  missing: Set<string>;
  previewError: string | null;
  /** Se está arrastrando un borde en la timeline: los proxies esperan. */
  trimming: boolean;
  onPlaybackBlocked: () => void;
  onPlaybackReady: () => void;
  onProxyPlay: () => void;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onTimeUpdate: (time: number, urgent?: boolean) => void;
  onEnded: () => void;
  onError: (message?: string) => void;
  onEditCanvas: () => void;
  /** Vista previa ampliada: paneles laterales ocultos. */
  previewFocus: boolean;
  onTogglePreviewFocus: () => void;
  onTransformSnapshot: () => void;
  onTransformChange: (clipId: string, transform: EditorTransform) => void;
  selectedTitleId: string | null;
  onSelectTitle: (titleId: string) => void;
  onTitleSnapshot: () => void;
  onTitleChange: (
    titleId: string,
    patch: { x?: number; y?: number },
  ) => void;
  selectedGraphicId: string | null;
  onSelectGraphic: (graphicId: string) => void;
  onGraphicSnapshot: () => void;
  onGraphicChange: (
    graphicId: string,
    patch: Partial<EditorGraphic>,
  ) => void;
  tracking: TrackingStage;
  trackingAvailable: boolean;
  onOpenTracking: () => void;
};

type ResizeHandle = "tl" | "tr" | "bl" | "br";

type Interaction = {
  clipId: string;
  mode: "move" | "resize";
  handle: ResizeHandle | null;
  startX: number;
  startY: number;
  original: EditorTransform;
  aspectRatio: number | null;
  moved: boolean;
};

type PlaybackStats = {
  fps: number;
  driftMs: number;
  resyncs: number;
  realtime: boolean;
};

type PreviewScratch = {
  prep: Map<string, HTMLCanvasElement>;
  layer: Map<string, HTMLCanvasElement>;
  blur: HTMLCanvasElement | null;
  trackers: Map<string, TrackerScratch>;
};

type SyncStats = {
  maxDrift: number;
  resyncs: number;
  /** Desfase (en segundos de fuente) del video que marca el reloj. */
  leadDrift: number | null;
  leadRate: number;
};

type PaintRecord = {
  at: number;
  signature: string;
  videos: Array<[HTMLVideoElement, number]>;
  fallback: boolean;
};

/**
 * Presentación directa del `<video>` cuando no hace falta procesar píxeles.
 * Se puede desactivar para depurar con
 * `localStorage.setItem("vc.preview.direct", "off")`.
 */
const DIRECT_PRESENTATION = (() => {
  try {
    return window.localStorage.getItem("vc.preview.direct") !== "off";
  } catch {
    return true;
  }
})();

function setMediaGain(
  media: HTMLMediaElement,
  gain: number,
  forceMute: boolean,
): void {
  const volume = Math.max(0, Math.min(1, gain));
  if (Math.abs(media.volume - volume) > 0.0005) {
    media.volume = volume;
  }
  const muted = forceMute || volume <= 0.001;
  if (media.muted !== muted) {
    media.muted = muted;
  }
}

/** ¿Cambia el lienzo con el tiempo aunque los videos no avancen? */
function sceneAnimated(project: EditorProject, time: number): boolean {
  for (const clip of project.clips) {
    if (!isClipActive(clip, time)) {
      continue;
    }
    if ((clip.transformKeyframes?.length ?? 0) > 0) {
      return true;
    }
    if ((clip.videoFadeInSec ?? 0) > 0 || (clip.videoFadeOutSec ?? 0) > 0) {
      return true;
    }
    if (
      clip.transitionIn &&
      time < clip.startSec + transitionDuration(project, clip) + 0.05
    ) {
      return true;
    }
  }
  return false;
}

/** ¿Hay títulos, gráficos o controles que se mueven con el cabezal? */
function overlaysAnimated(
  project: EditorProject,
  selectedClip: EditorClip | null,
  time: number,
): boolean {
  for (const title of project.titles) {
    if (isTitleActive(title, time) || isTitleActive(title, time + 0.15)) {
      return true;
    }
  }
  for (const graphic of project.graphics ?? []) {
    if (isGraphicActive(graphic, time) || isGraphicActive(graphic, time + 0.15)) {
      return true;
    }
  }
  return Boolean(
    selectedClip &&
      (selectedClip.transformKeyframes?.length ?? 0) > 0 &&
      isClipActive(selectedClip, time),
  );
}

export const EditorPreview = forwardRef<EditorPreviewHandle, Props>(
  function EditorPreview(
    {
      project,
      selectedClip,
      selectedAsset,
      currentTime: propTime,
      playing,
      thumbnails,
      waveforms,
      previewResolution,
      previewHeight,
      encoderPreference,
      onPreviewResolutionChange,
      missing,
      previewError,
      trimming,
      onPlaybackBlocked,
      onPlaybackReady,
      onProxyPlay,
      onTogglePlay,
      onSeek,
      onTimeUpdate,
      onEnded,
      onError,
      onEditCanvas,
      previewFocus,
      onTogglePreviewFocus,
      onTransformSnapshot,
      onTransformChange,
      selectedTitleId,
      onSelectTitle,
      onTitleSnapshot,
      onTitleChange,
      selectedGraphicId,
      onSelectGraphic,
      onGraphicSnapshot,
      onGraphicChange,
      tracking,
      trackingAvailable,
      onOpenTracking,
    },
    ref,
  ) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [stage, setStage] = useState({ width: 640, height: 360 });
    // Durante la reproducción la vista previa pinta su propio tiempo (títulos,
    // gráficos, contador) sin esperar a que el editor completo se re-renderice.
    const [liveTime, setLiveTime] = useState(propTime);
    const enginePlayingRef = useRef(false);
    const currentTime =
      playing && enginePlayingRef.current ? liveTime : propTime;
    const previewSubtitleTrack =
      (project.subtitles ?? []).find((track) => track.default) ??
      (project.subtitles ?? [])[0];
    const previewSubtitleText = (previewSubtitleTrack?.cues ?? [])
      .filter(
        (cue) => currentTime >= cue.startSec && currentTime <= cue.endSec,
      )
      .map((cue) => cue.text)
      .join("\n");
    const [guidesVisible, setGuidesVisible] = useState(false);

    const projectRef = useRef(project);
    const selectedClipRef = useRef(selectedClip);
    const stageRef = useRef(stage);
    const videoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
    const audioRefs = useRef<Map<string, HTMLAudioElement>>(new Map());
    const imageCache = useRef<Map<string, HTMLImageElement>>(new Map());
    const proxyEntriesRef = useRef<
      Map<
        string,
        { media: PreviewMedia; path: string; height: number }
      >
    >(new Map());
    const proxyRequestsRef = useRef<Map<string, string>>(new Map());
    const proxyQueueRef = useRef<Promise<void>>(Promise.resolve());
    const proxyGenerationRef = useRef(0);
    const previewHeightRef = useRef(previewHeight);
    previewHeightRef.current = previewHeight;
    const [proxies, setProxies] = useState<Record<string, PreviewMedia>>({});
    const [preparingProxy, setPreparingProxy] = useState(false);
    const [proxyError, setProxyError] = useState<string | null>(null);
    const [proxyReadyName, setProxyReadyName] = useState<string | null>(null);
    const [resolutionMenuOpen, setResolutionMenuOpen] = useState(false);
    const resolutionMenuRef = useRef<HTMLDivElement | null>(null);
    const [controlsVisible, setControlsVisible] = useState(true);
    const controlsVisibleRef = useRef(true);
    controlsVisibleRef.current = controlsVisible;
    const controlsTimerRef = useRef<number | null>(null);
    const controlsHoverRef = useRef(false);
    const playingRef = useRef(playing);
    playingRef.current = playing;
    const resolutionMenuOpenRef = useRef(resolutionMenuOpen);
    resolutionMenuOpenRef.current = resolutionMenuOpen;
    const lastRevealRef = useRef(0);

    const clearControlsTimer = useCallback(() => {
      if (controlsTimerRef.current != null) {
        window.clearTimeout(controlsTimerRef.current);
        controlsTimerRef.current = null;
      }
    }, []);

    const scheduleControlsHide = useCallback(
      (delay = 2200) => {
        clearControlsTimer();
        if (
          !playingRef.current ||
          controlsHoverRef.current ||
          resolutionMenuOpenRef.current
        ) {
          return;
        }
        controlsTimerRef.current = window.setTimeout(() => {
          controlsTimerRef.current = null;
          if (
            playingRef.current &&
            !controlsHoverRef.current &&
            !resolutionMenuOpenRef.current
          ) {
            setControlsVisible(false);
          }
        }, delay);
      },
      [clearControlsTimer],
    );

    useEffect(() => {
      if (playing) {
        scheduleControlsHide(2200);
      } else {
        clearControlsTimer();
        setControlsVisible(true);
      }
      return clearControlsTimer;
    }, [playing, scheduleControlsHide, clearControlsTimer]);

    useEffect(() => {
      if (resolutionMenuOpen) {
        clearControlsTimer();
        setControlsVisible(true);
      } else if (playingRef.current) {
        scheduleControlsHide(2200);
      }
    }, [resolutionMenuOpen, scheduleControlsHide, clearControlsTimer]);

    const handleStagePointerMove = useCallback(() => {
      if (!controlsVisibleRef.current) {
        setControlsVisible(true);
      }
      const now = performance.now();
      if (playingRef.current && now - lastRevealRef.current > 400) {
        lastRevealRef.current = now;
        scheduleControlsHide(2200);
      }
    }, [scheduleControlsHide]);

    const handleStagePointerLeave = useCallback(() => {
      controlsHoverRef.current = false;
      if (playingRef.current) {
        scheduleControlsHide(900);
      }
    }, [scheduleControlsHide]);

    const [acceleration, setAcceleration] =
      useState<PreviewAcceleration | null>(null);
    const [, setFontRevision] = useState(0);
    const [playbackStats, setPlaybackStats] = useState<PlaybackStats | null>(
      null,
    );
    const scratchRef = useRef<PreviewScratch>({
      prep: new Map(),
      layer: new Map(),
      blur: null,
      trackers: new Map(),
    });
    const statsRef = useRef({
      windowStart: 0,
      frames: 0,
      driftSum: 0,
      driftCount: 0,
      resyncs: 0,
    });
    const onPlaybackBlockedRef = useRef(onPlaybackBlocked);
    const onProxyPlayRef = useRef(onProxyPlay);
    const internalTimeRef = useRef(propTime);
    const lastLiveRef = useRef(0);
    const lastTickRef = useRef(0);
    const publishedTimesRef = useRef<number[]>([]);
    const directVideoRef = useRef<HTMLVideoElement | null>(null);
    const directClearRef = useRef<number | null>(null);
    /** Videos que ya se han pintado alguna vez (tienen un fotograma válido). */
    const paintedVideosRef = useRef(new WeakSet<HTMLVideoElement>());
    const lastPaintRef = useRef<PaintRecord | null>(null);
    const paintingRef = useRef<PaintRecord | null>(null);
    const rafRef = useRef<number | null>(null);
    const wallStartRef = useRef(0);
    const lastUiRef = useRef(0);
    const filterSupportRef = useRef<boolean | null>(null);
    const interactionRef = useRef<Interaction | null>(null);
    const titleDragRef = useRef<{
      id: string;
      startX: number;
      startY: number;
      originalX: number;
      originalY: number;
      moved: boolean;
      snapshotDone: boolean;
    } | null>(null);

    const onTimeUpdateRef = useRef(onTimeUpdate);
    const onPlaybackReadyRef = useRef(onPlaybackReady);
    const onEndedRef = useRef(onEnded);
    const onErrorRef = useRef(onError);
    const onTransformSnapshotRef = useRef(onTransformSnapshot);
    const onTransformChangeRef = useRef(onTransformChange);
    const onSelectGraphicRef = useRef(onSelectGraphic);
    const onGraphicSnapshotRef = useRef(onGraphicSnapshot);
    const onGraphicChangeRef = useRef(onGraphicChange);
    const graphicDragRef = useRef<{
      id: string;
      startX: number;
      startY: number;
      originalX: number;
      originalY: number;
      moved: boolean;
      snapshotDone: boolean;
    } | null>(null);

    onSelectGraphicRef.current = onSelectGraphic;
    onGraphicSnapshotRef.current = onGraphicSnapshot;
    onGraphicChangeRef.current = onGraphicChange;
    onPlaybackBlockedRef.current = onPlaybackBlocked;
    onProxyPlayRef.current = onProxyPlay;
    projectRef.current = project;
    selectedClipRef.current = selectedClip;
    stageRef.current = stage;
    onTimeUpdateRef.current = onTimeUpdate;
    onPlaybackReadyRef.current = onPlaybackReady;
    onEndedRef.current = onEnded;
    onErrorRef.current = onError;
    onTransformSnapshotRef.current = onTransformSnapshot;
    onTransformChangeRef.current = onTransformChange;

    useEffect(() => {
      if (playing) {
        setProxyReadyName(null);
      }
    }, [playing]);

    useEffect(() => {
      let disposed = false;
      const customTitles = project.titles.filter(
        (title) => title.fontPath && title.fontFamily,
      );
      if (customTitles.length === 0) {
        return;
      }
      void (async () => {
        let loaded = false;
        for (const title of customTitles) {
          if (!title.fontPath) {
            continue;
          }
          const ok = await registerCustomFont(title.fontPath, title.fontFamily);
          if (ok) {
            loaded = true;
          }
        }
        if (!disposed && loaded) {
          setFontRevision((value) => value + 1);
        }
      })();
      return () => {
        disposed = true;
      };
    }, [project.titles]);

    useEffect(() => {
      let disposed = false;
      invoke<PreviewAcceleration>("preview_acceleration")
        .then((value) => {
          if (!disposed) {
            setAcceleration(value);
          }
        })
        .catch(() => {
          if (!disposed) {
            setAcceleration(null);
          }
        });
      return () => {
        disposed = true;
      };
    }, [encoderPreference]);

    useEffect(() => {
      if (!resolutionMenuOpen) {
        return;
      }
      const onPointerDown = (event: PointerEvent) => {
        if (
          resolutionMenuRef.current &&
          !resolutionMenuRef.current.contains(event.target as Node)
        ) {
          setResolutionMenuOpen(false);
        }
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          setResolutionMenuOpen(false);
        }
      };
      window.addEventListener("pointerdown", onPointerDown);
      window.addEventListener("keydown", onKeyDown);
      return () => {
        window.removeEventListener("pointerdown", onPointerDown);
        window.removeEventListener("keydown", onKeyDown);
      };
    }, [resolutionMenuOpen]);

    const duration = projectDuration(project);
    const hasClips = project.clips.length > 0;
    const canPlay = duration > 0.001;
    const selectedBase = selectedClip
      ? isBaseTrack(project, selectedClip.trackId)
      : false;
    const selectedLocked = selectedClip
      ? Boolean(
          project.videoTracks.find(
            (track) => track.id === selectedClip.trackId,
          )?.locked,
        )
      : false;

    useEffect(() => {
      const element = wrapRef.current;
      if (!element) {
        return;
      }

      const update = () => {
        const bounds = element.getBoundingClientRect();
        const inset = 8;
        const availableWidth = Math.max(120, bounds.width - inset);
        const availableHeight = Math.max(90, bounds.height - inset);
        const scale = Math.min(
          availableWidth / project.canvas.width,
          availableHeight / project.canvas.height,
        );
        setStage({
          width: Math.max(120, Math.round(project.canvas.width * scale)),
          height: Math.max(90, Math.round(project.canvas.height * scale)),
        });
      };

      update();
      const observer = new ResizeObserver(update);
      observer.observe(element);
      return () => observer.disconnect();
    }, [project.canvas.width, project.canvas.height]);

    const ensurePreviewProxy = useCallback(
      (
        clip: EditorClip,
        asset: EditorAsset,
        options?: { height?: number; proactive?: boolean },
      ) => {
        const proactive = options?.proactive ?? false;
        const height =
          options?.height ?? previewHeightRef.current ?? AUTO_PREVIEW_HEIGHT;
        const generation = proxyGenerationRef.current;
        const duration = Math.max(0.1, clipSourceSpan(clip));
        const requestKey = `${height}:${asset.path}:${clip.trimStartSec.toFixed(3)}:${duration.toFixed(3)}`;
        const publish = () =>
          setProxies(
            Object.fromEntries(
              [...proxyEntriesRef.current].map(([id, entry]) => [
                id,
                entry.media,
              ]),
            ),
          );
        // Sirve cualquier proxy del mismo archivo que ya cubra el tramo: al
        // acortar o dividir un clip no hace falta generar ni cargar otro.
        const covers = (entry: { media: PreviewMedia; path: string; height: number }) =>
          entry.path === asset.path &&
          entry.height === height &&
          entry.media.startSec <= clip.trimStartSec + 0.005 &&
          entry.media.startSec + entry.media.durationSec >=
            clip.trimStartSec + duration - 0.005;
        const existing = proxyEntriesRef.current.get(clip.id);
        if (existing && covers(existing)) {
          proxyRequestsRef.current.delete(clip.id);
          setPreparingProxy(proxyRequestsRef.current.size > 0);
          return;
        }
        const shared = [...proxyEntriesRef.current.values()].find(covers);
        if (shared) {
          proxyRequestsRef.current.delete(clip.id);
          setPreparingProxy(proxyRequestsRef.current.size > 0);
          proxyEntriesRef.current.set(clip.id, shared);
          publish();
          return;
        }
        if (existing && proactive) {
          // El proxy se queda corto: el original cubre el tramo mientras se
          // genera otro (el relevo conserva la imagen anterior hasta cargarlo).
          proxyEntriesRef.current.delete(clip.id);
          publish();
        }
        if (proxyRequestsRef.current.get(clip.id) === requestKey) {
          return;
        }
        proxyRequestsRef.current.set(clip.id, requestKey);
        setPreparingProxy(true);
        setProxyError(null);
        const isCurrentTarget = () =>
          generation === proxyGenerationRef.current &&
          proxyRequestsRef.current.get(clip.id) === requestKey &&
          (previewHeightRef.current === height ||
            (previewHeightRef.current === null && !proactive));
        const run = async () => {
          try {
            if (!isCurrentTarget()) {
              return;
            }
            const path = await invoke<string>("generate_editor_proxy", {
              path: asset.path,
              startSec: clip.trimStartSec,
              durationSec: duration,
              maxHeight: height,
            });
            if (!isCurrentTarget()) {
              return;
            }
            proxyEntriesRef.current.set(clip.id, {
              media: {
                url: mediaUrl(path),
                proxy: true,
                startSec: clip.trimStartSec,
                durationSec: duration,
              },
              path: asset.path,
              height,
            });
            publish();
            if (!proactive) {
              setProxyReadyName(asset.name);
            }
          } catch (reason) {
            if (isCurrentTarget()) {
              setProxyError(String(reason));
            }
          } finally {
            if (proxyRequestsRef.current.get(clip.id) === requestKey) {
              proxyRequestsRef.current.delete(clip.id);
            }
            setPreparingProxy(proxyRequestsRef.current.size > 0);
          }
        };
        proxyQueueRef.current = proxyQueueRef.current.then(run, run);
      },
      [],
    );

    useEffect(() => {
      proxyGenerationRef.current += 1;
      proxyRequestsRef.current.clear();
      setProxyReadyName(null);
      setProxyError(null);
      setPreparingProxy(false);
      // Al cambiar la resolución de reproducción se regeneran los proxies
      // visibles para reproducir exactamente a la resolución elegida.
      proxyEntriesRef.current.clear();
      setProxies({});
    }, [previewHeight]);

    useEffect(() => {
      const clipIds = new Set(project.clips.map((clip) => clip.id));
      for (const key of scratchRef.current.prep.keys()) {
        if (!clipIds.has(key)) {
          scratchRef.current.prep.delete(key);
        }
      }
      for (const key of scratchRef.current.trackers.keys()) {
        if (!clipIds.has(key)) {
          scratchRef.current.trackers.delete(key);
        }
      }
      for (const key of scratchRef.current.layer.keys()) {
        if (!clipIds.has(key)) {
          scratchRef.current.layer.delete(key);
        }
      }
    }, [project.clips]);

    // Anota qué fotograma de cada video se ha pintado, para no volver a copiar
    // al lienzo un fotograma que ya está en pantalla.
    const notePainted = (video: HTMLVideoElement | null, fallback = false) => {
      const record = paintingRef.current;
      if (!record) {
        return;
      }
      if (fallback) {
        record.fallback = true;
        return;
      }
      if (video) {
        record.videos.push([video, frameSerial(video) ?? -1]);
        paintedVideosRef.current.add(video);
      }
    };

    const trackerMedia = (
      clip: EditorClip,
      tracker: EditorTracker,
    ): Drawable | null => {
      const asset = findAsset(
        projectRef.current,
        tracker.content.assetId ?? "",
      );
      const inserted = videoRefs.current.get(
        trackerMediaKey(clip.id, tracker.id),
      );
      if (tracker.content.kind === "video") {
        if (!inserted || inserted.readyState < 2 || inserted.videoWidth <= 0) {
          notePainted(null, true);
          return null;
        }
        if (inserted.dataset.hidden === "true") {
          return null;
        }
        notePainted(inserted);
        return {
          source: inserted,
          width: inserted.videoWidth,
          height: inserted.videoHeight,
        };
      }
      const image = asset ? imageCache.current.get(asset.id) : undefined;
      return image && image.complete && image.naturalWidth > 0
        ? {
            source: image,
            width: image.naturalWidth,
            height: image.naturalHeight,
          }
        : null;
    };

    const drawClip = (
      context: CanvasRenderingContext2D,
      clip: EditorClip,
      trackIndex: number,
      width: number,
      height: number,
      time: number,
      filterSupported: boolean,
    ): boolean => {
      const currentProject = projectRef.current;
      const asset = findAsset(currentProject, clip.assetId);
      if (!asset) {
        return false;
      }
      const video = videoRefs.current.get(clip.id);
      const image = imageCache.current.get(asset.id);
      let source: CanvasImageSource | null = null;
      let sourceWidth = asset.width;
      let sourceHeight = asset.height;

      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        source = video;
        sourceWidth = video.videoWidth;
        sourceHeight = video.videoHeight;
        notePainted(video);
      } else if (image && image.complete && image.naturalWidth > 0) {
        if (asset.kind === "video") {
          // Miniatura provisional mientras el video carga.
          notePainted(null, true);
        }
        source = image;
        sourceWidth = image.naturalWidth;
        sourceHeight = image.naturalHeight;
      }

      if (!source || sourceWidth <= 0 || sourceHeight <= 0) {
        return false;
      }

      const clipTimelineDuration = Math.max(0.01, clipDuration(clip));
      const elapsed = Math.max(0, time - clip.startSec);
      const fade = imageFadeFactor(
        clip,
        elapsed,
        clipTimelineDuration,
      );
      if (fade <= 0.001) {
        return true;
      }
      const transform = transformAtClipTime(clip, elapsed);
      const hasAnimatedTransform =
        (clip.transformKeyframes?.length ?? 0) > 0;
      const baseNeedsTransform =
        hasAnimatedTransform ||
        Math.abs(transform.x) > 0.0005 ||
        Math.abs(transform.y) > 0.0005 ||
        Math.abs(transform.width - 1) > 0.0005 ||
        Math.abs(transform.height - 1) > 0.0005 ||
        Math.abs(transform.opacity - 1) > 0.0005;
      const colorMaxDimension = trackIndex === 0 ? 960 : 640;
      let tracked: Drawable = {
        source,
        width: sourceWidth,
        height: sourceHeight,
      };
      if (clip.trackers.length > 0 && asset.kind === "video") {
        let trackerScratch = scratchRef.current.trackers.get(clip.id);
        if (!trackerScratch) {
          trackerScratch = makeTrackerScratch();
          scratchRef.current.trackers.set(clip.id, trackerScratch);
        }
        tracked = drawTrackers(
          clip,
          tracked,
          shownSourceTime(
            clip,
            elapsed,
            source === video ? video : undefined,
            video ? (mediaOf(video)?.startSec ?? 0) : 0,
          ),
          trackerScratch,
          (tracker) => trackerMedia(clip, tracker),
        );
      }
      const prepared = prepareClipSource(
        clip,
        tracked.source,
        tracked.width,
        tracked.height,
        colorMaxDimension,
        scratchRef.current,
        clip.id,
      );

      context.save();
      context.globalAlpha *= fade;

      if (trackIndex === 0) {
        if (!baseNeedsTransform) {
          drawBase(
            context,
            prepared.source,
            prepared.width,
            prepared.height,
            clip.fit,
            width,
            height,
            filterSupported,
            scratchRef.current,
          );
        } else {
          const ratio = window.devicePixelRatio || 1;
          const layerWidth = Math.max(1, Math.round(width * ratio));
          const layerHeight = Math.max(1, Math.round(height * ratio));
          let layer = scratchRef.current.layer.get(clip.id);
          if (!layer) {
            layer = document.createElement("canvas");
            scratchRef.current.layer.set(clip.id, layer);
          }
          if (layer.width !== layerWidth) {
            layer.width = layerWidth;
          }
          if (layer.height !== layerHeight) {
            layer.height = layerHeight;
          }
          const layerContext = layer.getContext("2d");
          if (layerContext) {
            layerContext.setTransform(1, 0, 0, 1, 0, 0);
            layerContext.clearRect(0, 0, layerWidth, layerHeight);
            layerContext.setTransform(ratio, 0, 0, ratio, 0, 0);
            drawBase(
              layerContext,
              prepared.source,
              prepared.width,
              prepared.height,
              clip.fit,
              width,
              height,
              filterSupported,
              scratchRef.current,
            );
          }
          context.save();
          context.fillStyle = "#000000";
          context.fillRect(0, 0, width, height);
          context.restore();
          context.save();
          context.globalAlpha *= Math.max(0, Math.min(1, transform.opacity));
          context.drawImage(
            layer,
            transform.x * width,
            transform.y * height,
            transform.width * width,
            transform.height * height,
          );
          context.restore();
        }
      } else {
        drawOverlay(
          context,
          prepared.source,
          prepared.width,
          prepared.height,
          transform,
          width,
          height,
          asset.kind !== "image" && !hasAnimatedTransform,
        );
      }
      context.restore();
      return true;
    };

    const drawTransition = (
      context: CanvasRenderingContext2D,
      previous: EditorClip,
      current: EditorClip,
      progress: number,
      trackIndex: number,
      width: number,
      height: number,
      time: number,
      filterSupported: boolean,
    ) => {
      const transition = current.transitionIn;
      if (!transition) {
        return;
      }
      const eased = easeInOut(Math.max(0, Math.min(1, progress)));
      if (trackIndex === 0) {
        context.fillStyle = "#000000";
        context.fillRect(0, 0, width, height);
      }

      if (transition.type === "fadeblack") {
        if (progress < 0.5) {
          context.save();
          context.globalAlpha = Math.max(0, 1 - progress * 2);
          drawClip(
            context,
            previous,
            trackIndex,
            width,
            height,
            time,
            filterSupported,
          );
          context.restore();
        } else {
          context.save();
          context.globalAlpha = Math.max(0, progress * 2 - 1);
          drawClip(
            context,
            current,
            trackIndex,
            width,
            height,
            time,
            filterSupported,
          );
          context.restore();
        }
        return;
      }

      if (transition.type === "fadewhite") {
        if (progress < 0.5) {
          drawClip(
            context,
            previous,
            trackIndex,
            width,
            height,
            time,
            filterSupported,
          );
          context.save();
          context.globalAlpha = progress * 2;
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, width, height);
          context.restore();
        } else {
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, width, height);
          context.save();
          context.globalAlpha = progress * 2 - 1;
          drawClip(
            context,
            current,
            trackIndex,
            width,
            height,
            time,
            filterSupported,
          );
          context.restore();
        }
        return;
      }

      drawClip(
        context,
        previous,
        trackIndex,
        width,
        height,
        time,
        filterSupported,
      );

      const transitionTransform = transformAtClipTime(
        current,
        Math.max(0, time - current.startSec),
      );
      const finalX =
        trackIndex === 0 ? 0 : transitionTransform.x * width;
      const finalY =
        trackIndex === 0 ? 0 : transitionTransform.y * height;
      const boxWidth =
        trackIndex === 0 ? width : transitionTransform.width * width;
      const boxHeight =
        trackIndex === 0 ? height : transitionTransform.height * height;

      context.save();
      if (transition.type === "fade") {
        context.globalAlpha = Math.max(0, Math.min(1, progress));
      } else if (transition.type === "slide-left") {
        context.translate((width - finalX) * (1 - eased), 0);
      } else if (transition.type === "slide-right") {
        context.translate(-(finalX + boxWidth) * (1 - eased), 0);
      } else if (transition.type === "slide-up") {
        context.translate(0, (height - finalY) * (1 - eased));
      } else if (transition.type === "slide-down") {
        context.translate(0, -(finalY + boxHeight) * (1 - eased));
      } else if (transition.type === "wipe-left") {
        context.beginPath();
        context.rect(finalX, finalY, boxWidth * eased, boxHeight);
        context.clip();
      } else if (transition.type === "wipe-right") {
        context.beginPath();
        context.rect(
          finalX + boxWidth * (1 - eased),
          finalY,
          boxWidth * eased,
          boxHeight,
        );
        context.clip();
      } else if (transition.type === "wipe-up") {
        context.beginPath();
        context.rect(finalX, finalY, boxWidth, boxHeight * eased);
        context.clip();
      } else if (transition.type === "wipe-down") {
        context.beginPath();
        context.rect(
          finalX,
          finalY + boxHeight * (1 - eased),
          boxWidth,
          boxHeight * eased,
        );
        context.clip();
      } else if (transition.type === "circle") {
        const centerX = finalX + boxWidth / 2;
        const centerY = finalY + boxHeight / 2;
        const radius = Math.hypot(boxWidth / 2, boxHeight / 2) * eased;
        context.beginPath();
        context.arc(centerX, centerY, Math.max(0.1, radius), 0, Math.PI * 2);
        context.clip();
      } else if (transition.type === "zoom") {
        const centerX = finalX + boxWidth / 2;
        const centerY = finalY + boxHeight / 2;
        const scale = 1.12 - 0.12 * eased;
        context.globalAlpha = Math.max(0, Math.min(1, progress));
        context.translate(centerX, centerY);
        context.scale(scale, scale);
        context.translate(-centerX, -centerY);
      }
      drawClip(
        context,
        current,
        trackIndex,
        width,
        height,
        time,
        filterSupported,
      );
      context.restore();
    };

    /**
     * Presentación directa: si en este instante solo se ve un clip de video
     * sin procesado de píxeles, el propio `<video>` se muestra en el escenario
     * y el compositor de WebKit lo pinta desde la GPU sin copiarlo al lienzo,
     * igual que AVPlayerLayer en los editores de Apple. En cuanto aparece algo
     * que necesita el lienzo (color, LUT, croma, recorte, transiciones,
     * superposiciones…) se vuelve al compositor por canvas.
     */
    const findDirectClip = (
      time: number,
    ): { clip: EditorClip; video: HTMLVideoElement; fit: string; opacity: number } | null => {
      if (!DIRECT_PRESENTATION) {
        return null;
      }
      const currentProject = projectRef.current;
      let found: EditorClip | null = null;
      let foundTrackOpacity = 1;
      for (const clip of currentProject.clips) {
        if (!isClipActive(clip, time)) {
          continue;
        }
        const trackIndex = currentProject.videoTracks.findIndex(
          (track) => track.id === clip.trackId,
        );
        const track = currentProject.videoTracks[trackIndex];
        if (!track || track.hidden || track.opacity <= 0.001) {
          continue;
        }
        if (found || trackIndex !== 0) {
          return null;
        }
        found = clip;
        foundTrackOpacity = Math.max(0, Math.min(1, track.opacity));
      }
      if (!found) {
        return null;
      }
      const clip = found;
      const asset = findAsset(currentProject, clip.assetId);
      const video = videoRefs.current.get(clip.id);
      if (
        !asset ||
        asset.kind !== "video" ||
        !video ||
        // Durante un salto el video ya visible conserva su último fotograma.
        video.readyState < (video === directVideoRef.current ? 1 : 2) ||
        video.videoWidth <= 0 ||
        clip.trackers.length > 0 ||
        clip.chromaKey?.enabled ||
        previewColorActive(clip.color) ||
        (clip.lutPath && clip.lutIntensity > 0) ||
        clip.flipH ||
        clip.flipV ||
        (clip.rotation !== 0 && clip.rotation != null) ||
        (clip.transformKeyframes?.length ?? 0) > 0
      ) {
        return null;
      }
      const crop = clip.crop;
      if (
        crop &&
        (crop.left > 0.0001 ||
          crop.top > 0.0001 ||
          crop.right > 0.0001 ||
          crop.bottom > 0.0001)
      ) {
        return null;
      }
      const elapsed = Math.max(0, time - clip.startSec);
      const transform = transformAtClipTime(clip, elapsed);
      if (
        Math.abs(transform.x) > 0.0005 ||
        Math.abs(transform.y) > 0.0005 ||
        Math.abs(transform.width - 1) > 0.0005 ||
        Math.abs(transform.height - 1) > 0.0005 ||
        Math.abs(transform.opacity - 1) > 0.0005
      ) {
        return null;
      }
      let fit = "contain";
      if (clip.fit === "fill") {
        fit = "cover";
      } else if (clip.fit === "blur") {
        const { width, height } = stageRef.current;
        const sameAspect =
          Math.abs(video.videoWidth / video.videoHeight - width / height) <
          0.01;
        if (!sameAspect) {
          return null;
        }
      }
      const fade = imageFadeFactor(
        clip,
        elapsed,
        Math.max(0.01, clipDuration(clip)),
      );
      return { clip, video, fit, opacity: fade * foundTrackOpacity };
    };

    const applyDirect = (
      direct: { clip: EditorClip; video: HTMLVideoElement; fit: string; opacity: number } | null,
    ) => {
      for (const [key, video] of videoRefs.current) {
        if (direct && key === direct.clip.id) {
          continue;
        }
        if (video.dataset.direct === "true") {
          delete video.dataset.direct;
          video.style.opacity = "";
          video.style.objectFit = "";
        }
      }
      directVideoRef.current = direct ? direct.video : null;
      if (!direct) {
        return;
      }
      const { video } = direct;
      if (video.dataset.direct !== "true") {
        video.dataset.direct = "true";
      }
      if (video.style.objectFit !== direct.fit) {
        video.style.objectFit = direct.fit;
      }
      const opacity = String(Math.round(direct.opacity * 1000) / 1000);
      if (video.style.opacity !== opacity) {
        video.style.opacity = opacity;
      }
    };

    const draw = useCallback((time: number, opportunistic = false) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      const context = canvas.getContext("2d");
      if (!context) {
        return;
      }

      const { width, height } = stageRef.current;
      const ratio = window.devicePixelRatio || 1;
      const pixelWidth = Math.max(1, Math.round(width * ratio));
      const pixelHeight = Math.max(1, Math.round(height * ratio));
      let resized = false;
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        resized = true;
      }

      const direct = findDirectClip(time);
      const enteringDirect =
        direct !== null && direct.video !== directVideoRef.current;
      applyDirect(direct);
      if (direct && !enteringDirect) {
        return;
      }
      if (directClearRef.current !== null) {
        window.clearTimeout(directClearRef.current);
        directClearRef.current = null;
      }
      if (enteringDirect) {
        // WebKit tarda unos fotogramas en pintar el video a tamaño completo.
        // El lienzo muestra debajo la misma imagen y se vacía después.
        opportunistic = false;
        directClearRef.current = window.setTimeout(() => {
          directClearRef.current = null;
          context.setTransform(1, 0, 0, 1, 0, 0);
          context.clearRect(0, 0, canvas.width, canvas.height);
          lastPaintRef.current = null;
        }, HANDOFF_MS);
      }

      const currentProject = projectRef.current;
      const now = performance.now();
      let signature = `${pixelWidth}x${pixelHeight}`;
      for (const clip of currentProject.clips) {
        if (isClipActive(clip, time)) {
          signature += `|${clip.id}`;
        }
      }
      const last = lastPaintRef.current;
      if (
        !resized &&
        last?.signature === signature &&
        currentProject.clips.some((clip) => {
          const video = isClipActive(clip, time)
            ? videoRefs.current.get(clip.id)
            : undefined;
          return (
            video !== undefined &&
            video.seeking &&
            video.readyState < 2 &&
            paintedVideosRef.current.has(video)
          );
        })
      ) {
        // A mitad de un salto no hay fotograma: se deja el anterior en vez de
        // enseñar la miniatura. `seeked` vuelve a pintar.
        return;
      }
      if (
        opportunistic &&
        !resized &&
        last &&
        !last.fallback &&
        last.signature === signature &&
        now - last.at < 250 &&
        last.videos.every(
          ([video, serial]) =>
            serial >= 0 && frameSerial(video) === serial,
        ) &&
        !sceneAnimated(currentProject, time)
      ) {
        // Ningún video ha presentado un fotograma nuevo y nada se anima:
        // repintar solo gastaría una copia GPU→CPU por video.
        return;
      }
      paintingRef.current = {
        at: now,
        signature,
        videos: [],
        fallback: false,
      };
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      // Lienzo opaco negro: los fundidos y la opacidad de pista se mezclan
      // contra negro real, sin dejar ver el fondo de la interfaz.
      context.fillStyle = "#000000";
      context.fillRect(0, 0, width, height);

      if (filterSupportRef.current === null) {
        filterSupportRef.current = detectCanvasFilter(context);
      }

      for (let index = 0; index < currentProject.videoTracks.length; index += 1) {
        const track = currentProject.videoTracks[index];
        if (track.hidden || track.opacity <= 0.001) {
          continue;
        }
        context.save();
        if (index === 0 && track.opacity < 0.999) {
          context.fillStyle = "#000000";
          context.fillRect(0, 0, width, height);
        }
        context.globalAlpha *= Math.max(0, Math.min(1, track.opacity));
        const active = currentProject.clips
          .filter(
            (clip) =>
              clip.trackId === track.id && isClipActive(clip, time),
          )
          .sort((left, right) => left.startSec - right.startSec);

        const pairByB = new Map<
          string,
          { previous: EditorClip; progress: number }
        >();
        const pairByA = new Set<string>();
        for (const clip of active) {
          if (!clip.transitionIn) {
            continue;
          }
          const previous = previousClipOnTrack(currentProject, clip);
          if (!previous || !isClipActive(previous, time)) {
            continue;
          }
          const duration = transitionDuration(currentProject, clip);
          if (duration <= 0.001) {
            continue;
          }
          const progress = (time - clip.startSec) / duration;
          if (progress >= 0.999) {
            continue;
          }
          pairByB.set(clip.id, {
            previous,
            progress: Math.max(0, Math.min(1, progress)),
          });
          pairByA.add(previous.id);
        }

        for (const clip of active) {
          const transition = pairByB.get(clip.id);
          if (transition) {
            drawTransition(
              context,
              transition.previous,
              clip,
              transition.progress,
              index,
              width,
              height,
              time,
              filterSupportRef.current === true,
            );
            continue;
          }
          if (pairByA.has(clip.id)) {
            continue;
          }
          drawClip(
            context,
            clip,
            index,
            width,
            height,
            time,
            filterSupportRef.current === true,
          );
        }
        context.restore();
      }
      lastPaintRef.current = paintingRef.current;
      paintingRef.current = null;
    }, []);
    const drawRef = useRef(draw);
    drawRef.current = draw;

    // Las LUT se leen en segundo plano; al llegar, se repinta el fotograma.
    const lutPaths = [
      ...new Set(
        project.clips.flatMap((clip) =>
          clip.lutPath && clip.lutIntensity > 0 ? [clip.lutPath] : [],
        ),
      ),
    ].join("\n");
    useEffect(() => {
      let disposed = false;
      for (const path of lutPaths.split("\n").filter(Boolean)) {
        if (loadedLut(path)) {
          continue;
        }
        loadLut(path)
          .then(() => {
            if (!disposed) {
              drawRef.current(internalTimeRef.current);
            }
          })
          .catch(() => {
            // El panel Color muestra el motivo.
          });
      }
      return () => {
        disposed = true;
      };
    }, [lutPaths]);

    const syncVideos = useCallback(
      (
        time: number,
        isPlaying: boolean,
        /** `true`: alinear todo; un elemento: alinear solo ese. */
        align: boolean | HTMLMediaElement = false,
      ): SyncStats => {
        const currentProject = projectRef.current;
        const stats: SyncStats = {
          maxDrift: 0,
          resyncs: 0,
          leadDrift: null,
          leadRate: 1,
        };
        let leadTrackIndex = Number.POSITIVE_INFINITY;
        for (const clip of currentProject.clips) {
          const video = videoRefs.current.get(clip.id);
          if (!video) {
            continue;
          }
          const trackIndex = currentProject.videoTracks.findIndex(
            (item) => item.id === clip.trackId,
          );
          const track = currentProject.videoTracks[trackIndex];
          const visible = Boolean(track && !track.hidden);
          const active =
            visible && time >= clip.startSec && time < clipEnd(clip);
          const hardSeek = align === true || align === video;

          if (active) {
            const elapsed = Math.max(0, time - clip.startSec);
            const sourceSpan = Math.max(0.01, clipSourceSpan(clip));
            const sourceOffset = sourceOffsetForClipElapsed(clip, elapsed);
            const target = mediaTimeAt(
              video,
              clip.trimStartSec +
                Math.max(0, Math.min(sourceSpan, sourceOffset)),
            );
            const drift = target - video.currentTime;
            const absDrift = Math.abs(drift);
            const baseRate = clipInstantSpeedAtElapsed(clip, elapsed);
            if (isPlaying) {
              if (!video.seeking) {
                if (!hardSeek) {
                  stats.maxDrift = Math.max(stats.maxDrift, absDrift);
                }
                // Solo se salta con un seek si el desfase es grande. Los
                // desfases pequeños ya no se corrigen tocando playbackRate
                // (en WebKitGTK cada cambio de velocidad vacía la tubería de
                // GStreamer y produce un tirón): es el reloj del editor el que
                // se ajusta al video principal.
                const seekThreshold = hardSeek ? 0.03 : 0.5;
                if (absDrift > seekThreshold) {
                  try {
                    video.currentTime = target;
                    if (!hardSeek) {
                      stats.resyncs += 1;
                    }
                  } catch {
                    // El archivo aún no tiene metadata.
                  }
                } else if (
                  !hardSeek &&
                  !video.paused &&
                  video.readyState >= 3 &&
                  trackIndex < leadTrackIndex
                ) {
                  leadTrackIndex = trackIndex;
                  stats.leadDrift = drift;
                  stats.leadRate = Math.max(0.05, baseRate);
                }
              }
            } else if (!video.seeking && absDrift > 0.04) {
              try {
                video.currentTime = target;
              } catch {
                // El archivo aún no tiene metadata.
              }
            }

            // Durante una rampa de velocidad el cambio se aplica a saltos de
            // 0,05× para no reconfigurar el decodificador en cada fotograma;
            // el reloj absorbe la diferencia. Las velocidades fijas son exactas.
            const playbackRate = Math.max(0.25, Math.min(4.5, baseRate));
            const ramping =
              Math.abs(
                clipInstantSpeedAtElapsed(clip, elapsed + 0.25) - baseRate,
              ) > 0.001;
            const rateDelta = Math.abs(video.playbackRate - playbackRate);
            if (rateDelta > (ramping && isPlaying ? 0.05 : 0.004)) {
              try {
                video.playbackRate = playbackRate;
              } catch {
                // Algunos navegadores limitan playbackRate.
              }
            }
            keepPitch(video);

            const clipLength = Math.max(0.01, clipDuration(clip));
            let gain = videoClipAudioGainAt(clip, elapsed, clipLength);
            const previous = previousClipOnTrack(currentProject, clip);
            if (clip.transitionIn && previous) {
              const transition = transitionDuration(currentProject, clip);
              if (transition > 0.001 && time < clip.startSec + transition) {
                gain *= Math.max(
                  0,
                  Math.min(1, (time - clip.startSec) / transition),
                );
              }
            }
            const next = nextClipOnTrack(currentProject, clip);
            if (next?.transitionIn) {
              const transition = transitionDuration(currentProject, next);
              const end = clipEnd(clip);
              if (transition > 0.001 && time > end - transition) {
                gain *= Math.max(
                  0,
                  Math.min(1, (end - time) / transition),
                );
              }
            }
            setMediaGain(video, gain, clip.muted);
            if (isPlaying && video.paused) {
              void video.play().catch(() => {
                // WebKit puede bloquear el autoplay; se reintenta al reproducir.
              });
            } else if (!isPlaying && !video.paused) {
              video.pause();
            }
          } else {
            if (!video.paused) {
              video.pause();
            }
            if (
              isPlaying &&
              visible &&
              time > clip.startSec - 1 &&
              time < clip.startSec
            ) {
              const leadTarget = mediaTimeAt(video, clip.trimStartSec);
              if (
                !video.seeking &&
                Math.abs(video.currentTime - leadTarget) > 0.1
              ) {
                try {
                  video.currentTime = leadTarget;
                } catch {
                  // Sin metadata todavía.
                }
              }
            }
          }
        }

        for (const { key, clip, tracker, asset } of trackerVideos(
          currentProject.clips,
          currentProject.assets,
        )) {
          const video = videoRefs.current.get(key);
          if (!video) {
            continue;
          }
          const track = currentProject.videoTracks.find(
            (item) => item.id === clip.trackId,
          );
          const elapsed = time - clip.startSec;
          const sourceTime =
            clip.trimStartSec +
            sourceOffsetForClipElapsed(clip, Math.max(0, elapsed));
          const active =
            Boolean(track && !track.hidden) &&
            elapsed >= 0 &&
            time < clipEnd(clip) &&
            isTrackerActive(tracker, sourceTime);
          const target = active
            ? contentTimeAt(tracker, sourceTime, asset.durationSec)
            : null;
          video.dataset.hidden = String(target === null);
          if (target === null) {
            if (!video.paused) {
              video.pause();
            }
            continue;
          }
          const hardSeek = align === true || align === video;
          const drift = Math.abs(target - video.currentTime);
          const moving =
            isPlaying && !isContentFrozen(tracker, sourceTime, asset.durationSec);
          if (
            !video.seeking &&
            drift > (moving ? (hardSeek ? 0.03 : 0.2) : 0.04)
          ) {
            try {
              video.currentTime = target;
            } catch {
              // Sin metadata todavía.
            }
          }
          const rate = Math.max(
            0.25,
            Math.min(4.5, clipInstantSpeedAtElapsed(clip, elapsed)),
          );
          if (Math.abs(video.playbackRate - rate) > 0.004) {
            video.playbackRate = rate;
          }
          if (moving && video.paused) {
            void video.play().catch(() => {
              // Se reintenta en el siguiente fotograma.
            });
          } else if (!moving && !video.paused) {
            video.pause();
          }
        }

        for (const clip of currentProject.audioClips) {
          const audio = audioRefs.current.get(clip.id);
          if (!audio) {
            continue;
          }
          const hardSeek = align === true || align === audio;
          const track = currentProject.audioTracks.find(
            (item) => item.id === clip.trackId,
          );
          if (!track) {
            if (!audio.paused) {
              audio.pause();
            }
            continue;
          }

          const active =
            !track.muted &&
            time >= clip.startSec &&
            time < audioClipEnd(clip);

          if (active) {
            const elapsed = Math.max(0, time - clip.startSec);
            const speed = clampSpeed(clip.speed);
            const local = clip.trimStartSec + elapsed * speed;
            const target = Math.max(
              clip.trimStartSec,
              Math.min(clip.trimEndSec, local),
            );
            const drift = target - audio.currentTime;
            const absDrift = Math.abs(drift);
            if (isPlaying) {
              if (!audio.seeking) {
                if (!hardSeek) {
                  stats.maxDrift = Math.max(stats.maxDrift, absDrift);
                }
                const threshold = hardSeek ? 0.03 : 0.12;
                if (absDrift > threshold) {
                  try {
                    audio.currentTime = target;
                    if (!hardSeek) {
                      stats.resyncs += 1;
                    }
                  } catch {
                    // Sin metadata todavía.
                  }
                }
              }
            } else if (!audio.seeking && absDrift > 0.04) {
              try {
                audio.currentTime = target;
              } catch {
                // Sin metadata todavía.
              }
            }
            if (Math.abs(audio.playbackRate - speed) > 0.001) {
              try {
                audio.playbackRate = speed;
              } catch {
                // Algunos navegadores limitan playbackRate.
              }
            }
            keepPitch(audio);

            const duration = Math.max(0.01, audioClipDuration(clip));
            const gain = audioClipGainAt(
              clip,
              track.volume,
              elapsed,
              duration,
            );

            setMediaGain(audio, gain, false);
            if (isPlaying && audio.paused) {
              void audio.play().catch(() => {
                // Autoplay bloqueado; se reintenta al reproducir.
              });
            } else if (!isPlaying && !audio.paused) {
              audio.pause();
            }
          } else {
            if (!audio.paused) {
              audio.pause();
            }
            if (
              isPlaying &&
              !track.muted &&
              time > clip.startSec - 1 &&
              time < clip.startSec
            ) {
              if (
                !audio.seeking &&
                Math.abs(audio.currentTime - clip.trimStartSec) > 0.1
              ) {
                try {
                  audio.currentTime = clip.trimStartSec;
                } catch {
                  // Sin metadata todavía.
                }
              }
            }
          }
        }
        return stats;
      },
      [],
    );

    const stopEngine = useCallback(() => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      enginePlayingRef.current = false;
      setPlaybackStats(null);
      const time = internalTimeRef.current;
      syncVideos(time, false);
      drawRef.current(time);
      playheadClock.publish(time, false);
      // El editor recibe el tiempo exacto de la pausa (urgente, no como
      // transición) para que el cabezal no retroceda al último tiempo enviado.
      onTimeUpdateRef.current(time, true);
    }, [syncVideos]);

    const startEngine = useCallback(
      (startTime?: number) => {
        const total = projectDuration(projectRef.current);
        if (total <= 0) {
          return;
        }

        let time = startTime ?? internalTimeRef.current;
        if (time >= total - 0.02) {
          time = 0;
        }
        time = Math.max(0, Math.min(time, total));
        internalTimeRef.current = time;

        if (enginePlayingRef.current) {
          wallStartRef.current = performance.now() - time * 1000;
          syncVideos(time, true, true);
          playheadClock.publish(time, true);
          return;
        }

        enginePlayingRef.current = true;
        wallStartRef.current = performance.now() - time * 1000;
        lastUiRef.current = performance.now();
        lastLiveRef.current = 0;
        lastTickRef.current = performance.now();
        publishedTimesRef.current = [];
        setLiveTime(time);
        playheadClock.publish(time, true);
        statsRef.current = {
          windowStart: performance.now(),
          frames: 0,
          driftSum: 0,
          driftCount: 0,
          resyncs: 0,
        };
        setPlaybackStats(null);
        // Al arrancar, alinea todos los elementos exactamente en el cabezal.
        syncVideos(time, true, true);
        drawRef.current(time);

        const tick = (now: number) => {
          const currentTotal = projectDuration(projectRef.current);
          let current = (now - wallStartRef.current) / 1000;

          if (current >= currentTotal) {
            current = currentTotal;
            internalTimeRef.current = current;
            drawRef.current(current);
            syncVideos(current, false);
            enginePlayingRef.current = false;
            setPlaybackStats(null);
            if (rafRef.current !== null) {
              cancelAnimationFrame(rafRef.current);
              rafRef.current = null;
            }
            playheadClock.publish(current, false);
            onTimeUpdateRef.current(current, true);
            onEndedRef.current();
            return;
          }

          const stats = syncVideos(current, true);
          if (stats.leadDrift !== null) {
            // El reloj sigue al video principal (como el reloj de AVPlayer):
            // se acerca un 15 % del desfase por fotograma, sin saltos y sin
            // tocar la velocidad del decodificador. La corrección nunca supera
            // el 40 % del fotograma: si el video se atasca, el editor avanza
            // más despacio pero no se congela.
            const frameSec = Math.max(0.001, (now - lastTickRef.current) / 1000);
            const limit = frameSec * 0.4;
            const correction = Math.max(
              -limit,
              Math.min(limit, (stats.leadDrift / stats.leadRate) * 0.15),
            );
            wallStartRef.current += correction * 1000;
            current = Math.max(0, current - correction);
          }
          lastTickRef.current = now;
          internalTimeRef.current = current;
          playheadClock.publish(current, true);
          drawRef.current(current, true);

          if (
            now - lastLiveRef.current >= 100 ||
            overlaysAnimated(
              projectRef.current,
              selectedClipRef.current,
              current,
            )
          ) {
            lastLiveRef.current = now;
            setLiveTime(current);
          }
          if (now - lastUiRef.current >= 250) {
            lastUiRef.current = now;
            const published = publishedTimesRef.current;
            published.push(current);
            if (published.length > 24) {
              published.shift();
            }
            onTimeUpdateRef.current(current);
          }

          const window = statsRef.current;
          window.frames += 1;
          if (stats.maxDrift > 0 || stats.resyncs > 0) {
            window.driftSum += stats.maxDrift;
            window.driftCount += 1;
          }
          window.resyncs += stats.resyncs;
          const elapsedWindow = now - window.windowStart;
          if (elapsedWindow >= 500) {
            const fps = Math.round(
              (window.frames * 1000) / Math.max(1, elapsedWindow),
            );
            const driftMs =
              window.driftCount > 0
                ? Math.round(
                    (window.driftSum / window.driftCount) * 1000,
                  )
                : 0;
            const realtime =
              fps >= 20 && driftMs <= 180 && window.resyncs <= 1;
            setPlaybackStats({
              fps,
              driftMs,
              resyncs: window.resyncs,
              realtime,
            });
            statsRef.current = {
              windowStart: now,
              frames: 0,
              driftSum: 0,
              driftCount: 0,
              resyncs: 0,
            };
          }

          rafRef.current = requestAnimationFrame(tick);
        };

        rafRef.current = requestAnimationFrame(tick);
      },
      [syncVideos],
    );

    useImperativeHandle(
      ref,
      () => ({
        play(startTime?: number) {
          startEngine(startTime);
        },
        pause() {
          stopEngine();
        },
      }),
      [startEngine, stopEngine],
    );

    useEffect(() => {
      if (playing) {
        if (!enginePlayingRef.current) {
          startEngine();
        }
      } else if (enginePlayingRef.current) {
        stopEngine();
      }
    }, [playing, startEngine, stopEngine]);

    useEffect(() => {
      if (playing && enginePlayingRef.current) {
        // Los tiempos que publica el propio motor llegan con retraso (se
        // aplican como transición): no son un salto del usuario.
        if (
          Math.abs(propTime - internalTimeRef.current) < 0.35 ||
          publishedTimesRef.current.includes(propTime)
        ) {
          return;
        }
        internalTimeRef.current = propTime;
        wallStartRef.current = performance.now() - propTime * 1000;
        syncVideos(propTime, true, true);
        drawRef.current(propTime);
        playheadClock.publish(propTime, true);
        return;
      }

      if (
        propTime !== internalTimeRef.current &&
        publishedTimesRef.current.includes(propTime)
      ) {
        // Tiempo atrasado de la reproducción que acaba de pausarse; el exacto
        // ya está en camino.
        return;
      }
      internalTimeRef.current = propTime;
      syncVideos(propTime, false);
      drawRef.current(propTime);
      playheadClock.publish(propTime, false);
    }, [
      propTime,
      playing,
      project,
      stage.height,
      stage.width,
      syncVideos,
    ]);

    useEffect(() => {
      const assetIds = new Set(project.assets.map((asset) => asset.id));
      for (const assetId of imageCache.current.keys()) {
        if (!assetIds.has(assetId)) {
          imageCache.current.delete(assetId);
        }
      }

      for (const asset of project.assets) {
        const source =
          asset.kind === "image"
            ? mediaUrl(asset.path)
            : thumbnails[asset.id];
        if (!source || imageCache.current.has(asset.id)) {
          continue;
        }
        const image = new Image();
        if (!source.startsWith("data:") && !source.startsWith("blob:")) {
          image.crossOrigin = "anonymous";
        }
        image.onload = () => {
          drawRef.current(internalTimeRef.current);
        };
        image.onerror = () => {
          const fallback = thumbnails[asset.id];
          if (
            asset.kind === "image" &&
            fallback &&
            image.src !== fallback
          ) {
            image.src = fallback;
          } else {
            imageCache.current.delete(asset.id);
          }
        };
        image.src = source;
        imageCache.current.set(asset.id, image);
      }
    }, [project.assets, thumbnails]);

    useEffect(() => {
      return () => {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        if (directClearRef.current !== null) {
          window.clearTimeout(directClearRef.current);
          directClearRef.current = null;
        }
        for (const video of videoRefs.current.values()) {
          video.pause();
        }
        for (const audio of audioRefs.current.values()) {
          audio.pause();
        }
      };
    }, []);

    const handleMediaReady = useCallback(
      (media: HTMLMediaElement, metadata: boolean) => {
        if (media instanceof HTMLVideoElement && mediaOf(media)?.proxy) {
          onPlaybackReadyRef.current();
        }
        const time = internalTimeRef.current;
        const isPlaying = enginePlayingRef.current;
        // Reproduciendo, solo se alinea el elemento recién cargado: mover los
        // demás por cada evento daba un tirón en el video que se está viendo.
        syncVideos(time, isPlaying, isPlaying && metadata ? media : false);
        drawRef.current(time);
      },
      [syncVideos],
    );

    /** Lleva al cabezal un video que aún no se ve; `true` si ya está. */
    const alignHiddenVideo = useCallback(
      (clipId: string, video: HTMLVideoElement): boolean => {
        const clip = projectRef.current.clips.find(
          (item) => item.id === clipId,
        );
        if (!clip) {
          return true;
        }
        const elapsed = Math.max(
          0,
          Math.min(clipDuration(clip), internalTimeRef.current - clip.startSec),
        );
        const target = mediaTimeAt(
          video,
          Math.min(
            clip.trimEndSec,
            clip.trimStartSec + sourceOffsetForClipElapsed(clip, elapsed),
          ),
        );
        const moving =
          enginePlayingRef.current &&
          isClipActive(clip, internalTimeRef.current);
        if (Math.abs(target - video.currentTime) <= (moving ? 0.3 : 0.04)) {
          return true;
        }
        video.currentTime = target + (moving ? 0.1 : 0);
        return false;
      },
      [],
    );

    const hasActiveVideo = useMemo(
      () =>
        project.clips.some((clip) => {
          const track = project.videoTracks.find(
            (item) => item.id === clip.trackId,
          );
          return Boolean(
            track && !track.hidden && isClipActive(clip, currentTime),
          );
        }),
      [currentTime, project],
    );

    const selectedClipTransform = selectedClip
      ? transformAtClipTime(
          selectedClip,
          Math.max(0, currentTime - selectedClip.startSec),
        )
      : null;
    const hasAnyAudio = useMemo(
      () =>
        project.audioClips.length > 0 ||
        project.clips.some(
          (clip) => findAsset(project, clip.assetId)?.hasAudio === true,
        ),
      [project],
    );
    const audioLevels = hasAnyAudio
      ? computePreviewAudioLevels(project, currentTime, waveforms)
      : null;
    const meterPercent = (level: number) => {
      const db = 20 * Math.log10(Math.max(level, 0.00001));
      return Math.max(2, Math.min(100, ((db + 60) / 60) * 100));
    };
    const currentResolution =
      PREVIEW_RESOLUTIONS.find(
        (option) => option.value === previewResolution,
      ) ?? PREVIEW_RESOLUTIONS[0];

    const selectedGraphic = selectedGraphicId
      ? (project.graphics ?? []).find(
          (graphic) => graphic.id === selectedGraphicId,
        ) ?? null
      : null;
    const selectedGraphicActive = selectedGraphic
      ? isGraphicActive(selectedGraphic, currentTime)
      : false;
    const graphicRenderState = (graphic: EditorGraphic) => {
      const animation = evaluateGraphicAnimations(graphic, currentTime);
      const pose = graphicPose(project, graphic, currentTime);
      const centerX =
        (pose ? pose.x : graphic.x + graphic.width / 2) + animation.dx;
      const centerY =
        (pose ? pose.y : graphic.y + graphic.height / 2) + animation.dy;
      const scale = Math.max(
        0.001,
        (pose ? pose.scale : 1) * animation.scale,
      );
      const rotation =
        (pose ? pose.angle : 0) +
        (graphic.kind === "progress" ? 0 : graphic.rotation) +
        animation.rotation;
      return {
        left: centerX - graphic.width / 2,
        top: centerY - graphic.height / 2,
        centerX,
        centerY,
        scale,
        rotation,
        opacity: animation.opacity,
      };
    };
    const graphicKeyframeRecording = (graphic: EditorGraphic) => {
      const animation = activeKeyframesAnimation(graphic);
      if (!animation) {
        return null;
      }
      const duration = Math.max(0.05, graphic.endSec - graphic.startSec);
      const rawLocal = currentTime - graphic.startSec;
      if (rawLocal < -0.001 || rawLocal > duration + 0.001) {
        return null;
      }
      const localTime = Math.max(0, Math.min(duration, rawLocal));
      return {
        animation,
        localTime,
        transform: evaluateGraphicAnimation(animation, localTime),
        animations: graphic.animations ?? [],
      };
    };
    const selectedGraphicRender =
      selectedGraphic && selectedGraphicActive
        ? graphicRenderState(selectedGraphic)
        : null;
    let selectedGraphicOverlapCount = 0;
    if (selectedGraphic && selectedGraphicActive) {
      const boxOf = (graphic: EditorGraphic) => {
        const state = graphicRenderState(graphic);
        const halfWidth = (graphic.width * state.scale) / 2;
        const halfHeight = (graphic.height * state.scale) / 2;
        return {
          left: state.centerX - halfWidth,
          top: state.centerY - halfHeight,
          right: state.centerX + halfWidth,
          bottom: state.centerY + halfHeight,
        };
      };
      const selectedBox = boxOf(selectedGraphic);
      selectedGraphicOverlapCount =
        1 +
        (project.graphics ?? []).filter((graphic) => {
          if (
            graphic.id === selectedGraphic.id ||
            !isGraphicActive(graphic, currentTime)
          ) {
            return false;
          }
          const box = boxOf(graphic);
          return (
            box.left < selectedBox.right &&
            box.right > selectedBox.left &&
            box.top < selectedBox.bottom &&
            box.bottom > selectedBox.top
          );
        }).length;
    }

    // Ventana de clips precargados: se recalcula cada medio segundo, no en
    // cada fotograma de la reproducción.
    const poolTime = Math.floor(currentTime * 2) / 2;
    const previewClips = useMemo(() => {
      const preroll = 3;
      return project.clips.filter((clip) => {
        const track = project.videoTracks.find(
          (item) => item.id === clip.trackId,
        );
        if (!track || track.hidden) {
          return false;
        }
        return (
          poolTime >= clip.startSec - preroll &&
          poolTime <= clipEnd(clip) + preroll
        );
      });
    }, [project.clips, project.videoTracks, poolTime]);

    // Los proxies se piden cuando el recorte se queda quieto, no en cada paso
    // del ratón: cada petición es una codificación y un video nuevo.
    useEffect(() => {
      if (trimming) {
        return;
      }
      const timer = window.setTimeout(() => {
        for (const clip of previewClips) {
          const asset = findAsset(projectRef.current, clip.assetId);
          if (!asset || asset.kind === "image" || missing.has(asset.id)) {
            continue;
          }
          if (previewHeight != null) {
            ensurePreviewProxy(clip, asset, {
              height: previewHeight,
              proactive: true,
            });
          } else if (proxyEntriesRef.current.has(clip.id)) {
            // El original no se puede reproducir: su proxy sigue al recorte.
            ensurePreviewProxy(clip, asset);
          }
        }
      }, 200);
      return () => window.clearTimeout(timer);
    }, [ensurePreviewProxy, missing, previewClips, previewHeight, trimming]);

    const beginInteraction = (
      event: ReactPointerEvent<HTMLElement>,
      mode: Interaction["mode"],
      handle: ResizeHandle | null = null,
    ) => {
      const clip = selectedClipRef.current;
      if (!clip || event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      let aspectRatio = selectedAsset
        ? selectedAsset.width /
          selectedAsset.height /
          (project.canvas.width / project.canvas.height)
        : null;
      if (selectedAsset) {
        const cropW =
          selectedAsset.width * (1 - clip.crop.left - clip.crop.right);
        const cropH =
          selectedAsset.height * (1 - clip.crop.top - clip.crop.bottom);
        const rotated = clip.rotation === 90 || clip.rotation === 270;
        const effectiveWidth = rotated ? cropH : cropW;
        const effectiveHeight = rotated ? cropW : cropH;
        if (effectiveWidth > 0 && effectiveHeight > 0) {
          aspectRatio =
            effectiveWidth /
            effectiveHeight /
            (project.canvas.width / project.canvas.height);
        }
      }
      const clipTime = Math.max(
        0,
        Math.min(
          clipDuration(clip),
          internalTimeRef.current - clip.startSec,
        ),
      );

      interactionRef.current = {
        clipId: clip.id,
        mode,
        handle,
        startX: event.clientX,
        startY: event.clientY,
        original: { ...transformAtClipTime(clip, clipTime) },
        aspectRatio,
        moved: false,
      };

      const move = (moveEvent: PointerEvent) => {
        const interaction = interactionRef.current;
        if (!interaction) {
          return;
        }
        const totalDelta =
          Math.abs(moveEvent.clientX - interaction.startX) +
          Math.abs(moveEvent.clientY - interaction.startY);
        if (!interaction.moved) {
          if (totalDelta < 2) {
            return;
          }
          interaction.moved = true;
          onTransformSnapshotRef.current();
        }

        const deltaX = (moveEvent.clientX - interaction.startX) / stage.width;
        const deltaY = (moveEvent.clientY - interaction.startY) / stage.height;
        const next =
          interaction.mode === "move"
            ? moveTransform(interaction.original, deltaX, deltaY)
            : resizeTransform(
                interaction.original,
                interaction.handle,
                deltaX,
                deltaY,
                interaction.aspectRatio,
              );
        onTransformChangeRef.current(interaction.clipId, next);
      };

      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        interactionRef.current = null;
      };

      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };

    const beginGraphicResize = (
      event: ReactPointerEvent<HTMLElement>,
      graphic: EditorGraphic,
      corner: "tl" | "tr" | "bl" | "br",
    ) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onSelectGraphicRef.current(graphic.id);
      const base = {
        x: graphic.x,
        y: graphic.y,
        width: graphic.width,
        height: graphic.height,
      };
      const keyframe = graphicKeyframeRecording(graphic);
      const visual = graphicRenderState(graphic);
      const canvasWidth = Math.max(1, projectRef.current.canvas.width);
      const canvasHeight = Math.max(1, projectRef.current.canvas.height);
      const startX = event.clientX;
      const startY = event.clientY;
      const radians = (visual.rotation * Math.PI) / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const visualScale = Math.max(0.001, visual.scale);
      const signX = corner.endsWith("r") ? 1 : -1;
      const signY = corner.startsWith("b") ? 1 : -1;
      let snapshotDone = false;
      let moved = false;
      const move = (moveEvent: PointerEvent) => {
        if (!moved) {
          if (
            Math.abs(moveEvent.clientX - startX) < 2 &&
            Math.abs(moveEvent.clientY - startY) < 2
          ) {
            return;
          }
          moved = true;
          if (!snapshotDone) {
            snapshotDone = true;
            onGraphicSnapshotRef.current();
          }
        }
        const screenDx = moveEvent.clientX - startX;
        const screenDy = moveEvent.clientY - startY;
        const canvasDx = (screenDx / Math.max(1, stage.width)) * canvasWidth;
        const canvasDy = (screenDy / Math.max(1, stage.height)) * canvasHeight;
        const localPxX = (cos * canvasDx + sin * canvasDy) / visualScale;
        const localPxY = (-sin * canvasDx + cos * canvasDy) / visualScale;
        const deltaWidth = (signX * localPxX) / canvasWidth;
        const deltaHeight = (signY * localPxY) / canvasHeight;
        if (keyframe) {
          const deltaScale =
            ((signX * deltaWidth) / Math.max(0.001, base.width) +
              (signY * deltaHeight) / Math.max(0.001, base.height)) /
            2;
          const nextScale = Math.max(
            0.01,
            Math.min(5, keyframe.transform.scale + deltaScale),
          );
          const scaleChange = nextScale - keyframe.transform.scale;
          const nextTransform = {
            dx:
              keyframe.transform.dx +
              (signX * base.width * scaleChange) / 2,
            dy:
              keyframe.transform.dy +
              (signY * base.height * scaleChange) / 2,
            scale: nextScale,
            rotation: keyframe.transform.rotation,
            opacity: keyframe.transform.opacity,
          };
          const nextAnimations = keyframe.animations.map((animation) =>
            animation.id === keyframe.animation.id
              ? upsertGraphicKeyframe(
                  animation,
                  keyframe.localTime,
                  nextTransform,
                )
              : animation,
          );
          onGraphicChangeRef.current(graphic.id, {
            animations: nextAnimations,
          });
          return;
        }
        let nextWidth = Math.max(
          0.005,
          Math.min(2, base.width + deltaWidth),
        );
        let nextHeight = Math.max(
          0.005,
          Math.min(2, base.height + deltaHeight),
        );
        if (moveEvent.shiftKey) {
          const factor = Math.max(
            0.001,
            ((base.width > 0.001 ? nextWidth / base.width : 1) +
              (base.height > 0.001 ? nextHeight / base.height : 1)) /
              2,
          );
          nextWidth = Math.max(0.005, Math.min(2, base.width * factor));
          nextHeight = Math.max(0.005, Math.min(2, base.height * factor));
        }
        const dW = nextWidth - base.width;
        const dH = nextHeight - base.height;
        const x = base.x + ((signX - 1) / 2) * dW;
        const y = base.y + ((signY - 1) / 2) * dH;
        onGraphicChangeRef.current(graphic.id, {
          x: Math.max(-1, Math.min(2, x)),
          y: Math.max(-1, Math.min(2, y)),
          width: nextWidth,
          height: nextHeight,
        });
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };

    const beginGraphicRotate = (
      event: ReactPointerEvent<HTMLElement>,
      graphic: EditorGraphic,
    ) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onSelectGraphicRef.current(graphic.id);
      const keyframe = graphicKeyframeRecording(graphic);
      const visual = graphicRenderState(graphic);
      const stageElement = event.currentTarget.closest(
        ".editor-stage",
      ) as HTMLElement | null;
      const rect = stageElement?.getBoundingClientRect();
      if (!rect) {
        return;
      }
      const centerX = rect.left + visual.centerX * rect.width;
      const centerY = rect.top + visual.centerY * rect.height;
      const startPointer = {
        x: event.clientX,
        y: event.clientY,
      };
      const startAngle = Math.atan2(
        startPointer.y - centerY,
        startPointer.x - centerX,
      );
      const startRotation = graphic.rotation;
      let snapshotDone = false;
      let moved = false;
      const move = (moveEvent: PointerEvent) => {
        if (!moved) {
          if (
            Math.abs(moveEvent.clientX - startPointer.x) < 2 &&
            Math.abs(moveEvent.clientY - startPointer.y) < 2
          ) {
            return;
          }
          moved = true;
          if (!snapshotDone) {
            snapshotDone = true;
            onGraphicSnapshotRef.current();
          }
        }
        const angle = Math.atan2(
          moveEvent.clientY - centerY,
          moveEvent.clientX - centerX,
        );
        let delta = ((angle - startAngle) * 180) / Math.PI;
        if (moveEvent.shiftKey) {
          delta = Math.round(delta / 15) * 15;
        }
        if (keyframe) {
          const nextTransform = {
            dx: keyframe.transform.dx,
            dy: keyframe.transform.dy,
            scale: keyframe.transform.scale,
            rotation: keyframe.transform.rotation + delta,
            opacity: keyframe.transform.opacity,
          };
          const nextAnimations = keyframe.animations.map((animation) =>
            animation.id === keyframe.animation.id
              ? upsertGraphicKeyframe(
                  animation,
                  keyframe.localTime,
                  nextTransform,
                )
              : animation,
          );
          onGraphicChangeRef.current(graphic.id, {
            animations: nextAnimations,
          });
          return;
        }
        let next = startRotation + delta;
        next = ((((next + 180) % 360) + 360) % 360) - 180;
        onGraphicChangeRef.current(graphic.id, { rotation: next });
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };

    const beginTitleDrag = (
      event: ReactPointerEvent<HTMLDivElement>,
      title: EditorTitleClip,
    ) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onSelectTitle(title.id);
      const pose = titlePose(project, title, currentTime);
      titleDragRef.current = {
        id: title.id,
        startX: event.clientX,
        startY: event.clientY,
        originalX: title.x,
        originalY: title.y,
        moved: false,
        snapshotDone: false,
      };

      const move = (moveEvent: PointerEvent) => {
        const drag = titleDragRef.current;
        if (!drag) {
          return;
        }
        if (!drag.moved) {
          if (
            Math.abs(moveEvent.clientX - drag.startX) < 2 &&
            Math.abs(moveEvent.clientY - drag.startY) < 2
          ) {
            return;
          }
          drag.moved = true;
          if (!drag.snapshotDone) {
            drag.snapshotDone = true;
            onTitleSnapshot();
          }
        }
        const [dx, dy] = unanchorDelta(
          pose,
          moveEvent.clientX - drag.startX,
          moveEvent.clientY - drag.startY,
        );
        const x = drag.originalX + dx / stage.width;
        const y = drag.originalY + dy / stage.height;
        onTitleChange(drag.id, {
          x: Math.max(0, Math.min(1, x)),
          y: Math.max(0, Math.min(1, y)),
        });
      };

      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        titleDragRef.current = null;
      };

      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };

    const cycleGraphicAtPoint = (event: ReactPointerEvent<HTMLElement>) => {
      const hitIds = new Set<string>();
      for (const element of document.elementsFromPoint(
        event.clientX,
        event.clientY,
      )) {
        const id = (element as HTMLElement).dataset?.graphicId;
        if (id) {
          hitIds.add(id);
        }
      }
      if (hitIds.size === 0) {
        return;
      }
      const candidates = (projectRef.current.graphics ?? []).filter(
        (graphic) => hitIds.has(graphic.id),
      );
      if (candidates.length === 0) {
        return;
      }
      const index = candidates.findIndex(
        (graphic) => graphic.id === selectedGraphicId,
      );
      const next =
        index === -1
          ? candidates[candidates.length - 1]
          : candidates[
              (index - 1 + candidates.length) % candidates.length
            ];
      if (next && next.id !== selectedGraphicId) {
        onSelectGraphicRef.current(next.id);
      }
    };

    const beginGraphicDrag = (
      event: ReactPointerEvent<HTMLElement>,
      graphic: EditorGraphic,
    ) => {
      if (event.button !== 0) {
        return;
      }
      if (event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        cycleGraphicAtPoint(event);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onSelectGraphicRef.current(graphic.id);
      const keyframe = graphicKeyframeRecording(graphic);
      const pose = graphicPose(project, graphic, currentTime);
      graphicDragRef.current = {
        id: graphic.id,
        startX: event.clientX,
        startY: event.clientY,
        originalX: graphic.x,
        originalY: graphic.y,
        moved: false,
        snapshotDone: false,
      };

      const move = (moveEvent: PointerEvent) => {
        const drag = graphicDragRef.current;
        if (!drag) {
          return;
        }
        if (!drag.moved) {
          if (
            Math.abs(moveEvent.clientX - drag.startX) < 2 &&
            Math.abs(moveEvent.clientY - drag.startY) < 2
          ) {
            return;
          }
          drag.moved = true;
          if (!drag.snapshotDone) {
            drag.snapshotDone = true;
            onGraphicSnapshotRef.current();
          }
        }
        const [dx, dy] = unanchorDelta(
          pose,
          moveEvent.clientX - drag.startX,
          moveEvent.clientY - drag.startY,
        );
        if (keyframe) {
          const nextTransform = {
            dx: keyframe.transform.dx + dx / stage.width,
            dy: keyframe.transform.dy + dy / stage.height,
            scale: keyframe.transform.scale,
            rotation: keyframe.transform.rotation,
            opacity: keyframe.transform.opacity,
          };
          const nextAnimations = keyframe.animations.map((animation) =>
            animation.id === keyframe.animation.id
              ? upsertGraphicKeyframe(
                  animation,
                  keyframe.localTime,
                  nextTransform,
                )
              : animation,
          );
          onGraphicChangeRef.current(drag.id, {
            animations: nextAnimations,
          });
          return;
        }
        const x = drag.originalX + dx / stage.width;
        const y = drag.originalY + dy / stage.height;
        onGraphicChangeRef.current(drag.id, {
          x: Math.max(-1, Math.min(2, x)),
          y: Math.max(-1, Math.min(2, y)),
        });
      };

      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        graphicDragRef.current = null;
      };

      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    };

    return (
      <section className="editor-panel editor-preview-panel">
        <div
          className="editor-stage-wrap"
          ref={wrapRef}
          onPointerMove={handleStagePointerMove}
          onPointerLeave={handleStagePointerLeave}
        >
          <div
            className={`editor-stage ${
              selectedClip && selectedBase ? "has-base-selection" : ""
            }`}
            style={{ width: stage.width, height: stage.height }}
          >
            <div className="editor-stage-backdrop" />
            <canvas
              className="editor-canvas"
              ref={canvasRef}
              style={{ width: stage.width, height: stage.height }}
            />
            {/* Los videos de los clips viven en el escenario: ocultos (1 px)
                mientras el lienzo los compone, o a tamaño completo cuando la
                presentación directa los deja pintar por la GPU. */}
            <div className="editor-video-layer" aria-hidden="true">
              {previewClips.map((clip) => {
                const asset = findAsset(project, clip.assetId);
                if (!asset || missing.has(clip.assetId)) {
                  return null;
                }
                if (asset.kind === "image") {
                  return null;
                }
                return (
                  <ClipVideo
                    key={clip.id}
                    media={
                      proxies[clip.id] ?? {
                        url: mediaUrl(asset.path),
                        proxy: false,
                        startSec: 0,
                        durationSec: asset.durationSec,
                      }
                    }
                    className="editor-stage-video"
                    muted={clip.muted}
                    onShow={(video, previous) => {
                      videoRefs.current.set(clip.id, video);
                      if (previous) {
                        previous.pause();
                        handleMediaReady(video, false);
                      }
                    }}
                    onDetach={(video) => {
                      if (videoRefs.current.get(clip.id) === video) {
                        videoRefs.current.delete(clip.id);
                      }
                    }}
                    onReady={handleMediaReady}
                    onAlign={(video) => alignHiddenVideo(clip.id, video)}
                    onError={(video, media, shown) => {
                      if (media.proxy) {
                        onErrorRef.current(
                          `No se pudo reproducir el proxy de ${asset.name} (código ${
                            video.error?.code ?? "?"
                          }). Prueba con el reproductor del sistema.`,
                        );
                        return;
                      }
                      if (shown) {
                        onPlaybackBlockedRef.current();
                      }
                      ensurePreviewProxy(clip, asset);
                    }}
                  />
                );
              })}
            </div>

            {guidesVisible && (
              <div className="editor-guides" aria-hidden="true">
                <span className="editor-guide-v is-one" />
                <span className="editor-guide-v is-two" />
                <span className="editor-guide-h is-one" />
                <span className="editor-guide-h is-two" />
                <span className="editor-guide-center-x" />
                <span className="editor-guide-center-y" />
              </div>
            )}

            {selectedClip &&
              selectedClipTransform &&
              !selectedBase &&
              !selectedLocked &&
              !tracking.visible &&
              isClipActive(selectedClip, currentTime) && (
                <div
                  className="editor-pip-box"
                  style={{
                    left: `${selectedClipTransform.x * 100}%`,
                    top: `${selectedClipTransform.y * 100}%`,
                    width: `${selectedClipTransform.width * 100}%`,
                    height: `${selectedClipTransform.height * 100}%`,
                  }}
                  onPointerDown={(event) => beginInteraction(event, "move")}
                >
                  <span className="pip-label">
                    {project.videoTracks.find(
                      (track) => track.id === selectedClip.trackId,
                    )?.name ?? "PiP"}{" "}
                    ·{" "}
                    {formatTimecode(
                      clipEnd(selectedClip) - selectedClip.startSec,
                      0,
                    )}
                  </span>
                  {(["tl", "tr", "bl", "br"] as const).map((handle) => (
                    <span
                      key={handle}
                      className={`pip-handle is-${handle}`}
                      onPointerDown={(event) =>
                        beginInteraction(event, "resize", handle)
                      }
                    />
                  ))}
                </div>
              )}

            {project.titles.map((title) => {
              if (!isTitleActive(title, currentTime)) {
                return null;
              }
              const selected = title.id === selectedTitleId;
              const opacity = titleOpacity(title, currentTime);
              const titleScale = stage.height / project.canvas.height;
              const pose = titlePose(project, title, currentTime);
              return (
                <div
                  className={`editor-title-preview ${
                    selected ? "is-selected" : ""
                  }`}
                  key={title.id}
                  style={{
                    left: `${(pose?.x ?? title.x) * 100}%`,
                    top: `${(pose?.y ?? title.y) * 100}%`,
                    transform: pose
                      ? `translate(-50%, -50%) rotate(${pose.angle}deg) scale(${pose.scale})`
                      : undefined,
                    fontSize: `${Math.max(10, title.fontSize * titleScale)}px`,
                    padding: `${Math.max(
                      2,
                      title.fontSize * 0.14 * titleScale,
                    )}px ${Math.max(4, title.fontSize * 0.2 * titleScale)}px`,
                    color: title.color,
                    background: title.background
                      ? hexToRgba(
                          title.background,
                          title.backgroundOpacity,
                        )
                      : "transparent",
                    fontWeight: title.bold ? 700 : 400,
                    fontStyle: title.italic ? "italic" : "normal",
                    textDecoration: title.underline ? "underline" : "none",
                    fontFamily: `"${title.fontFamily}", sans-serif`,
                    opacity,
                    pointerEvents: "auto",
                    cursor: selected ? "move" : "pointer",
                    textShadow: title.background
                      ? "none"
                      : "0 2px 8px rgba(0, 0, 0, 0.85)",
                  }}
                  onPointerDown={(event) =>
                    beginTitleDrag(event, title)
                  }
                >
                  {title.text || "Título"}
                </div>
              );
            })}

            {(project.graphics ?? []).map((graphic) => {
              if (!isGraphicActive(graphic, currentTime)) {
                return null;
              }
              const selected = graphic.id === selectedGraphicId;
              const state = graphicRenderState(graphic);
              const opacity = Math.max(
                0,
                Math.min(
                  1,
                  graphic.opacity *
                    state.opacity *
                    graphicFadeFactor(graphic, currentTime),
                ),
              );
              const fontPx = Math.max(8, graphic.fontSize * (stage.height / 1080));
              const accentWidth = Math.min(
                18,
                Math.max(4, graphic.width * stage.width * 0.018),
              );
              return (
                <div
                  key={graphic.id}
                  data-graphic-id={graphic.id}
                  className={`editor-graphic-preview is-${graphic.kind} ${
                    selected ? "is-selected" : ""
                  }`}
                  style={{
                    left: `${state.left * 100}%`,
                    top: `${state.top * 100}%`,
                    transform: `rotate(${state.rotation}deg) scale(${state.scale})`,
                    width: `${graphic.width * 100}%`,
                    height: `${graphic.height * 100}%`,
                    opacity,
                    pointerEvents: "auto",
                    cursor: "move",
                  }}
                  onPointerDown={(event) => beginGraphicDrag(event, graphic)}
                >
                  {graphic.kind === "sticker" &&
                    (graphic.assetPath ? (
                      <img
                        className="editor-graphic-sticker"
                        src={mediaUrl(graphic.assetPath)}
                        alt=""
                        draggable={false}
                      />
                    ) : (
                      <span className="editor-graphic-missing">Sticker</span>
                    ))}
                  {graphic.kind === "shape" && (
                    <div
                      className={`editor-graphic-shape is-${graphic.shape}`}
                      style={
                        graphic.shape === "circle"
                          ? { background: graphic.color, borderRadius: "50%" }
                          : graphic.shape === "line"
                            ? {
                                background: graphic.color,
                                height: "30%",
                                marginTop: "35%",
                                borderRadius: 999,
                              }
                            : { background: graphic.color, borderRadius: "12%" }
                      }
                    />
                  )}
                  {graphic.kind === "lowerThird" && (
                    <div
                      className="editor-graphic-lower"
                      style={{
                        background: hexToRgba(
                          graphic.color2,
                          graphic.backgroundOpacity,
                        ),
                      }}
                    >
                      <span
                        className="editor-graphic-accent"
                        style={{ background: graphic.color, width: accentWidth }}
                      />
                      <div className="editor-graphic-lower-text">
                        {graphic.text && (
                          <strong
                            style={{
                              color: graphic.textColor,
                              fontSize: `${fontPx}px`,
                              fontWeight: graphic.bold ? 700 : 400,
                            }}
                          >
                            {graphic.text}
                          </strong>
                        )}
                        {graphic.subtitle && (
                          <span
                            style={{
                              color: graphic.textColor,
                              fontSize: `${fontPx * 0.52}px`,
                              opacity: 0.78,
                            }}
                          >
                            {graphic.subtitle}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                  {graphic.kind === "progress" && (
                    <div
                      className="editor-graphic-progress-track"
                      style={{
                        background: hexToRgba(
                          graphic.color2,
                          graphic.backgroundOpacity,
                        ),
                      }}
                    >
                      <div
                        className="editor-graphic-progress-fill"
                        style={{
                          background: graphic.color,
                          width: `${graphicProgress(graphic, currentTime) * 100}%`,
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}

            {selectedGraphic &&
              selectedGraphicActive &&
              !tracking.visible &&
              (() => {
                const state = selectedGraphicRender;
                if (!state) {
                  return null;
                }
                const left = state.left;
                const top = state.top;
                const rawLeftPct = left * 100;
                const labelLeft = Math.max(2, Math.min(98, rawLeftPct));
                const labelTop = Math.max(2, Math.min(92, top * 100));
                const labelAlignLeft = rawLeftPct > 52;
                return (
                  <>
                    <div
                      className={`editor-graphic-selection is-${selectedGraphic.kind}`}
                      data-graphic-id={selectedGraphic.id}
                      style={{
                        left: `${left * 100}%`,
                        top: `${top * 100}%`,
                        transform: `rotate(${state.rotation}deg) scale(${state.scale})`,
                        width: `${selectedGraphic.width * 100}%`,
                        height: `${selectedGraphic.height * 100}%`,
                      }}
                      title="Arrastra para mover · Alt+clic para cambiar entre gráficos superpuestos"
                      onPointerDown={(event) =>
                        beginGraphicDrag(event, selectedGraphic)
                      }
                    >
                      {(["tl", "tr", "bl", "br"] as const).map((corner) => (
                        <span
                          key={corner}
                          role="button"
                          tabIndex={-1}
                          aria-label={`Escalar desde ${corner}`}
                          title="Arrastrar para escalar · Mayús mantiene la proporción"
                          className={`editor-graphic-selection-corner is-${corner}`}
                          onPointerDown={(event) =>
                            beginGraphicResize(event, selectedGraphic, corner)
                          }
                        />
                      ))}
                      <span
                        className="editor-graphic-rotate-stem"
                        aria-hidden="true"
                      />
                      <span
                        role="button"
                        tabIndex={-1}
                        aria-label="Rotar gráfico"
                        title="Arrastrar para rotar · Mayús ajusta de 15° en 15°"
                        className="editor-graphic-rotate-handle"
                        onPointerDown={(event) =>
                          beginGraphicRotate(event, selectedGraphic)
                        }
                      >
                        ↻
                      </span>
                      <span
                        role="button"
                        tabIndex={-1}
                        aria-label="Mover gráfico"
                        title="Arrastrar para mover"
                        className="editor-graphic-move-handle"
                        onPointerDown={(event) =>
                          beginGraphicDrag(event, selectedGraphic)
                        }
                      >
                        ✥
                      </span>
                    </div>
                    <span
                      className="editor-graphic-selection-label"
                      style={{
                        left: `${labelLeft}%`,
                        top: `${labelTop}%`,
                        transform: labelAlignLeft
                          ? "translateX(-100%)"
                          : undefined,
                      }}
                    >
                      <strong>{graphicDisplayName(selectedGraphic)}</strong>
                      {selectedGraphicOverlapCount > 1 && (
                        <em>
                          {selectedGraphicOverlapCount} superpuestos · Alt+clic
                        </em>
                      )}
                    </span>
                  </>
                );
              })()}

            {previewSubtitleText && (
              <div
                className="editor-subtitle-preview"
                style={{
                  fontSize: `${Math.max(11, stage.height * 0.038)}px`,
                }}
              >
                {previewSubtitleText}
              </div>
            )}

            {tracking.visible &&
              !selectedLocked &&
              selectedClip &&
              selectedAsset &&
              selectedClipTransform && (
                <TrackingOverlay
                  width={stage.width}
                  height={stage.height}
                  toStage={multiply(
                    [stage.width, 0, 0, 0, stage.height, 0, 0, 0, 1],
                    sourceToCanvas(
                      selectedClip,
                      selectedAsset,
                      project.canvas,
                      selectedClipTransform,
                      selectedBase,
                    ),
                  )}
                  timeSec={tracking.sourceTime}
                  tracker={tracking.tracker}
                  drawing={tracking.drawing}
                  editMode={tracking.editMode}
                  busy={tracking.busy}
                  onDraw={tracking.onDraw}
                  onCancelDraw={tracking.onCancelDraw}
                  onSnapshot={tracking.onSnapshot}
                  onChange={tracking.onChange}
                />
              )}

            {!hasClips && !canPlay && (
              <div className="editor-stage-empty">
                <IconVideo size={30} />
                <strong>Añade un video para empezar</strong>
                <span>
                  Elige un archivo de la biblioteca o arrástralo aquí.
                </span>
              </div>
            )}

            {hasClips && !hasActiveVideo && (
              <div className="editor-stage-gap">Sin imagen en este punto</div>
            )}

            {selectedClip &&
              !isClipActive(selectedClip, currentTime) &&
              hasClips && (
                <div className="editor-stage-hint">
                  El cabezal está fuera del clip seleccionado.
                </div>
              )}

            {(preparingProxy || proxyError || proxyReadyName) && (
              <div
                className={`editor-stage-proxy ${
                  proxyError ? "is-error" : ""
                }`}
              >
                {proxyError ? (
                  <IconWarning size={16} />
                ) : preparingProxy ? (
                  <IconLoader size={16} className="spin" />
                ) : (
                  <IconVideo size={16} />
                )}
                <span>
                  {proxyError
                    ? `No se pudo preparar la vista previa: ${proxyError}`
                    : preparingProxy
                      ? `Preparando vista previa ${
                          previewHeight ? `${previewHeight}p` : "H.264"
                        }${
                          acceleration
                            ? ` · ${acceleration.preferred.label}`
                            : ""
                        }…`
                      : `Vista previa lista: ${proxyReadyName}`}
                </span>
                {!preparingProxy && proxyReadyName && (
                  <button
                    type="button"
                    className="editor-proxy-play"
                    onClick={() => {
                      setProxyReadyName(null);
                      onProxyPlayRef.current();
                    }}
                  >
                    Reproducir
                  </button>
                )}
              </div>
            )}

            {previewError && (
              <div className="editor-stage-error">
                <IconWarning size={18} />
                <span>{previewError}</span>
              </div>
            )}
          </div>

          <div
            className="editor-stage-tools"
            role="toolbar"
            aria-label="Herramientas de vista previa"
          >
            <button
              type="button"
              className={`editor-canvas-chip ${
                tracking.visible ? "is-active" : ""
              }`}
              onClick={onOpenTracking}
              disabled={!trackingAvailable}
              title="Dibujar una zona que siga a un objeto del video"
            >
              Seguimiento
            </button>
            <button
              type="button"
              className={`editor-canvas-chip ${
                guidesVisible ? "is-active" : ""
              }`}
              onClick={() => setGuidesVisible((value) => !value)}
              title="Mostrar u ocultar guías de tercios y centro"
              aria-pressed={guidesVisible}
            >
              Guías
            </button>
            <button
              type="button"
              className={`editor-canvas-chip ${
                previewFocus ? "is-active" : ""
              }`}
              onClick={onTogglePreviewFocus}
              title={
                previewFocus
                  ? "Salir del enfoque y recuperar paneles y timeline"
                  : "Ocultar paneles, timeline y barras para ampliar la vista previa"
              }
              aria-pressed={previewFocus}
            >
              {previewFocus ? "Salir del enfoque" : "Ampliar"}
            </button>
          </div>

          <div className="editor-stage-meta">
            <button
              type="button"
              className="editor-canvas-chip"
              onClick={onEditCanvas}
              title="Cambiar resolución y fps del lienzo"
            >
              <IconMonitor size={11} />
              {project.canvas.width}×{project.canvas.height} ·{" "}
              {project.canvas.fps} fps
            </button>
            {selectedClip && (
              <span className="editor-preview-track-badge">
                {project.videoTracks.find(
                  (track) => track.id === selectedClip.trackId,
                )?.name ?? "—"}
              </span>
            )}
          </div>

          <div
            className={`editor-preview-controls ${
              controlsVisible ? "" : "is-hidden"
            }`}
            style={{ maxWidth: Math.max(320, stage.width) }}
            onPointerEnter={() => {
              controlsHoverRef.current = true;
              clearControlsTimer();
              setControlsVisible(true);
            }}
            onPointerLeave={() => {
              controlsHoverRef.current = false;
              if (playingRef.current) {
                scheduleControlsHide(1200);
              }
            }}
            onFocusCapture={() => {
              clearControlsTimer();
              setControlsVisible(true);
            }}
            onBlurCapture={(event) => {
              if (
                !event.currentTarget.contains(
                  event.relatedTarget as Node | null,
                )
              ) {
                scheduleControlsHide(2200);
              }
            }}
          >
          <button
            type="button"
            className="editor-play-button"
            onClick={onTogglePlay}
            disabled={!canPlay}
            aria-label={playing ? "Pausar" : "Reproducir"}
          >
            {playing ? <IconPause size={16} /> : <IconPlay size={16} />}
          </button>
          <span className="editor-timecode">
            {formatTimecode(currentTime, 1)}
            <span className="editor-timecode-total">
              {" "}
              / {formatTimecode(duration, 1)}
            </span>
          </span>
          {playing && playbackStats && (
            <span
              className={`editor-realtime-chip ${
                playbackStats.realtime ? "is-realtime" : "is-slow"
              }`}
              title={
                playbackStats.realtime
                  ? `Reproducción en tiempo real: ${playbackStats.fps} fps · desfase ${playbackStats.driftMs} ms${
                      acceleration
                        ? ` · ${acceleration.preferred.label}`
                        : ""
                    }`
                  : `La vista previa no alcanza el tiempo real (${playbackStats.fps} fps, desfase ${playbackStats.driftMs} ms). Prueba una resolución menor o revisa la aceleración por hardware.`
              }
            >
              <span className="editor-realtime-dot" />
              {playbackStats.realtime
                ? `Tiempo real · ${playbackStats.fps} fps`
                : `Lenta · ${playbackStats.fps} fps`}
            </span>
          )}
          {audioLevels && (
            <div
              className={`editor-audio-meter ${
                audioLevels.clipping ? "is-clipping" : ""
              }`}
              title={`Nivel de mezcla estimado: ${audioLevels.peakDbfs.toFixed(
                1,
              )} dBFS${
                audioLevels.duckingActive ? " · auto-ducking activo" : ""
              }${audioLevels.clipping ? " · posible clipping" : ""}`}
              aria-label="Medidor de audio de la vista previa"
            >
              <div className="editor-audio-meter-bars">
                <span className="editor-audio-meter-channel">L</span>
                <span className="editor-audio-meter-track">
                  <span
                    className="editor-audio-meter-fill"
                    style={{ width: `${meterPercent(audioLevels.left)}%` }}
                  />
                </span>
                <span className="editor-audio-meter-channel">R</span>
                <span className="editor-audio-meter-track">
                  <span
                    className="editor-audio-meter-fill"
                    style={{ width: `${meterPercent(audioLevels.right)}%` }}
                  />
                </span>
                {audioLevels.duckingActive && (
                  <span className="editor-audio-meter-duck">DUCK</span>
                )}
                {audioLevels.clipping && (
                  <span className="editor-audio-meter-clip">CLIP</span>
                )}
              </div>
              <span className="editor-audio-meter-db">
                {audioLevels.peakDbfs <= -59.9
                  ? "−∞"
                  : `${audioLevels.peakDbfs.toFixed(0)}`}{" "}
                dB
              </span>
            </div>
          )}
          <div
            className="editor-preview-resolution"
            ref={resolutionMenuRef}
          >
            <button
              type="button"
              className={`editor-resolution-trigger ${
                resolutionMenuOpen ? "is-open" : ""
              } ${preparingProxy ? "is-loading" : ""}`}
              onClick={() => setResolutionMenuOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={resolutionMenuOpen}
              title={`Resolución de reproducción: ${currentResolution.label} — ${currentResolution.description}${
                acceleration
                  ? ` · ${acceleration.preferred.label}`
                  : ""
              }`}
            >
              {preparingProxy ? (
                <IconLoader size={12} className="spin" />
              ) : (
                <IconMonitor size={12} />
              )}
              <span className="editor-resolution-value">
                {currentResolution.label}
              </span>
              <IconChevronDown size={11} />
            </button>
            {resolutionMenuOpen && (
              <div
                className="editor-resolution-menu"
                role="menu"
                aria-label="Resolución de reproducción"
              >
                <div className="editor-resolution-menu-title">
                  Resolución de reproducción
                </div>
                {PREVIEW_RESOLUTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={previewResolution === option.value}
                    className={`editor-resolution-option ${
                      previewResolution === option.value ? "is-selected" : ""
                    }`}
                    onClick={() => {
                      onPreviewResolutionChange(option.value);
                      setResolutionMenuOpen(false);
                    }}
                    title={option.description}
                  >
                    <span className="editor-resolution-option-head">
                      <strong>{option.label}</strong>
                      {previewResolution === option.value && (
                        <IconCheck size={12} />
                      )}
                    </span>
                    <em>{option.description}</em>
                  </button>
                ))}
                <div
                  className={`editor-accel-status ${
                    acceleration?.preferred.hardware
                      ? "is-hardware"
                      : "is-software"
                  }`}
                >
                  <span className="editor-accel-dot" />
                  <div>
                    <strong>
                      {acceleration
                        ? acceleration.preferred.label
                        : "Detectando aceleración…"}
                    </strong>
                    <em>
                      {acceleration
                        ? acceleration.preferred.hardware
                          ? `Decodificación ${acceleration.preferred.decoder} · Codificación ${acceleration.preferred.encoder}`
                          : "Aceleración por hardware desactivada o no disponible; se usa CPU (libx264)."
                        : "Comprobando GPU y FFmpeg"}
                    </em>
                  </div>
                </div>
                <div className="editor-resolution-note">
                  Los proxies se generan una vez y se reutilizan. GOP corto
                  para scrubbing en tiempo real.
                </div>
              </div>
            )}
          </div>
          <input
            className="editor-scrub"
            type="range"
            min={0}
            max={Math.max(0.1, duration)}
            step={0.01}
            value={Math.min(currentTime, Math.max(0.1, duration))}
            disabled={!canPlay}
            onChange={(event) => onSeek(Number(event.target.value))}
            aria-label="Posición del video"
          />
          </div>
        </div>

        <div className="editor-media-pool" aria-hidden="true">
          {trackerVideos(previewClips, project.assets)
            .filter(({ asset }) => !missing.has(asset.id))
            .map(({ key, clip, asset }) => (
              <PooledVideo
                key={`${key}-${proxies[key]?.url ?? "source"}`}
                media={
                  proxies[key] ?? {
                    url: mediaUrl(asset.path),
                    proxy: false,
                    startSec: 0,
                    durationSec: asset.durationSec,
                  }
                }
                onAttach={(video) => videoRefs.current.set(key, video)}
                onDetach={(video) => {
                  if (videoRefs.current.get(key) === video) {
                    videoRefs.current.delete(key);
                  }
                }}
                className="editor-pool-video"
                muted
                onLoadedMetadata={(event) =>
                  handleMediaReady(event.currentTarget, true)
                }
                onCanPlay={(event) =>
                  handleMediaReady(event.currentTarget, false)
                }
                onSeeked={(event) =>
                  handleMediaReady(event.currentTarget, false)
                }
                onError={() => {
                  if (proxies[key]) {
                    onErrorRef.current(
                      `No se pudo reproducir el proxy de ${asset.name}.`,
                    );
                    return;
                  }
                  ensurePreviewProxy(
                    {
                      ...clip,
                      id: key,
                      trimStartSec: 0,
                      trimEndSec: asset.durationSec,
                    },
                    asset,
                  );
                }}
              />
            ))}
          {project.audioClips.map((clip) => {
            const asset = findAsset(project, clip.assetId);
            if (!asset || missing.has(clip.assetId)) {
              return null;
            }
            return (
              <PooledAudio
                key={clip.id}
                onAttach={(audio) => audioRefs.current.set(clip.id, audio)}
                onDetach={() => audioRefs.current.delete(clip.id)}
                className="editor-pool-audio"
                src={mediaUrl(asset.path)}
                onLoadedMetadata={(event) =>
                  handleMediaReady(event.currentTarget, true)
                }
                onCanPlay={(event) =>
                  handleMediaReady(event.currentTarget, false)
                }
                onSeeked={(event) =>
                  handleMediaReady(event.currentTarget, false)
                }
                onError={(event) => {
                  const audio = event.currentTarget;
                  const asset = findAsset(project, clip.assetId);
                  onErrorRef.current(
                    `No se pudo reproducir el audio de ${
                      asset?.name ?? "un clip"
                    } (código ${audio.error?.code ?? "?"}).`,
                  );
                }}
              />
            );
          })}
        </div>
      </section>
    );
  },
);

function hexToRgba(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  if (value.length !== 6) {
    return `rgba(0, 0, 0, ${alpha})`;
  }
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function easeInOut(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function moveTransform(
  original: EditorTransform,
  deltaX: number,
  deltaY: number,
): EditorTransform {
  return {
    ...original,
    x: clamp(original.x + deltaX, 0, Math.max(0, 1 - original.width)),
    y: clamp(original.y + deltaY, 0, Math.max(0, 1 - original.height)),
  };
}

function resizeTransform(
  original: EditorTransform,
  handle: ResizeHandle | null,
  deltaX: number,
  deltaY: number,
  aspectRatio: number | null,
): EditorTransform {
  if (!handle) {
    return original;
  }

  const anchorX =
    handle === "tl" || handle === "bl"
      ? original.x + original.width
      : original.x;
  const anchorY =
    handle === "tl" || handle === "tr"
      ? original.y + original.height
      : original.y;

  const pointerX =
    (handle === "tl" || handle === "bl"
      ? original.x
      : original.x + original.width) + deltaX;
  const pointerY =
    (handle === "tl" || handle === "tr"
      ? original.y
      : original.y + original.height) + deltaY;

  const maxWidth = Math.min(
    1,
    handle === "tl" || handle === "bl" ? anchorX : 1 - anchorX,
  );
  const maxHeight = Math.min(
    1,
    handle === "tl" || handle === "tr" ? anchorY : 1 - anchorY,
  );

  let width = Math.min(Math.abs(pointerX - anchorX), maxWidth);
  let height = Math.min(Math.abs(pointerY - anchorY), maxHeight);

  if (aspectRatio && aspectRatio > 0) {
    if (width / Math.max(height, 1e-6) > aspectRatio) {
      height = width / aspectRatio;
    } else {
      width = height * aspectRatio;
    }
    if (width > maxWidth) {
      width = maxWidth;
      height = width / aspectRatio;
    }
    if (height > maxHeight) {
      height = maxHeight;
      width = height * aspectRatio;
    }
  }

  width = Math.max(0.04, width);
  height = Math.max(0.04, height);
  if (aspectRatio && aspectRatio > 0) {
    if (width / height > aspectRatio) {
      width = height * aspectRatio;
    } else {
      height = width / aspectRatio;
    }
  }

  const x =
    handle === "tl" || handle === "bl" ? anchorX - width : anchorX;
  const y =
    handle === "tl" || handle === "tr" ? anchorY - height : anchorY;

  return {
    ...original,
    x: clamp(x, 0, Math.max(0, 1 - width)),
    y: clamp(y, 0, Math.max(0, 1 - height)),
    width,
    height,
  };
}

function detectCanvasFilter(context: CanvasRenderingContext2D): boolean {
  try {
    if (!("filter" in context)) {
      return false;
    }
    const previous = context.filter;
    context.filter = "blur(1px)";
    const supported = context.filter !== "none";
    context.filter = previous;
    return supported;
  } catch {
    return false;
  }
}

function previewColorActive(color: EditorColor | null | undefined): boolean {
  if (!color) {
    return false;
  }
  return (
    Math.abs(color.brightness) > 0.01 ||
    Math.abs(color.contrast) > 0.01 ||
    Math.abs(color.saturation - 100) > 0.01 ||
    Math.abs(color.temperature) > 0.01 ||
    Math.abs(color.tint) > 0.01
  );
}

/**
 * Aplica color y LUT (en ese orden, como la exportación) en la vista previa sobre los píxeles del lienzo. WebKitGTK no
 * aplica de forma fiable `CanvasRenderingContext2D.filter`, así que usamos un
 * procesado equivalente al eq/colorbalance de FFmpeg para que los cambios se
 * vean siempre al mover los sliders.
 */
function applyColorAdjustments(
  canvas: HTMLCanvasElement,
  color: EditorColor,
  lut: CubeLut | null,
  lutIntensity: number,
): void {
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  let image: ImageData;
  try {
    image = context.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return;
  }
  const safe = (value: number, fallback: number) =>
    Number.isFinite(value) ? value : fallback;
  const brightness = Math.max(-1, Math.min(1, safe(color.brightness, 0) / 100));
  const contrast = Math.max(0.05, Math.min(2.5, 1 + safe(color.contrast, 0) / 100));
  const saturation = Math.max(0, Math.min(2, safe(color.saturation, 100) / 100));
  const warmShift = Math.max(
    -0.35,
    Math.min(0.35, (safe(color.temperature, 0) / 100) * 0.35),
  );
  const tintShift = Math.max(
    -0.3,
    Math.min(0.3, -(safe(color.tint, 0) / 100) * 0.3),
  );
  const applySat = Math.abs(saturation - 1) > 0.001;
  const applyShift = Math.abs(warmShift) > 0.001 || Math.abs(tintShift) > 0.001;
  const rShift = warmShift * 150;
  const bShift = -warmShift * 150;
  const gShift = tintShift * 150;
  const tone = new Uint8ClampedArray(256);
  for (let value = 0; value < 256; value += 1) {
    const normalized = (value / 255 - 0.5) * contrast + 0.5 + brightness;
    tone[value] = Math.round(
      Math.max(0, Math.min(1, normalized)) * 255,
    );
  }
  const data = image.data;
  const colorLength = previewColorActive(color) ? data.length : 0;
  for (let index = 0; index < colorLength; index += 4) {
    if (data[index + 3] === 0) {
      continue;
    }
    let r = tone[data[index]];
    let g = tone[data[index + 1]];
    let b = tone[data[index + 2]];
    if (applySat) {
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = luma + (r - luma) * saturation;
      g = luma + (g - luma) * saturation;
      b = luma + (b - luma) * saturation;
    }
    if (applyShift) {
      r += rShift;
      g += gShift;
      b += bShift;
    }
    data[index] = r < 0 ? 0 : r > 255 ? 255 : r;
    data[index + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    data[index + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }
  if (lut) {
    applyLutToPixels(data, lut, lutIntensity);
  }
  context.putImageData(image, 0, 0);
}

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const value = hex.trim().replace(/^#/, "");
  if (value.length < 6 || !/^[0-9a-f]{6}$/i.test(value.slice(0, 6))) {
    return fallback;
  }
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
}

function applyChromaKey(
  canvas: HTMLCanvasElement,
  chroma: EditorChromaKey,
): void {
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  let image: ImageData;
  try {
    image = context.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return;
  }
  const data = image.data;
  const [kr, kg, kb] = parseHexRgb(chroma.color, [0, 255, 0]);
  const similarity = Math.max(0.01, Math.min(1, chroma.similarity));
  const blend = Math.max(0, Math.min(1, chroma.blend));
  const spill = Math.max(0, Math.min(1, chroma.spill));
  const maxDistance = 441.67295593;
  const greenDominant = kg >= kr && kg >= kb;
  const blueDominant = !greenDominant && kb >= kr && kb >= kg;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    if (alpha === 0) {
      continue;
    }
    const r = data[index];
    const g = data[index + 1];
    const b = data[index + 2];
    const dr = r - kr;
    const dg = g - kg;
    const db = b - kb;
    const distance = Math.sqrt(dr * dr + dg * dg + db * db) / maxDistance;
    let factor = 1;
    if (distance <= similarity) {
      factor = 0;
    } else if (blend > 0.0001 && distance < similarity + blend) {
      factor = (distance - similarity) / blend;
    }
    if (factor <= 0) {
      data[index + 3] = 0;
      continue;
    }
    data[index + 3] = Math.round(alpha * factor);
    if (spill > 0.001) {
      if (greenDominant) {
        const limit = Math.max(r, b);
        if (g > limit) {
          data[index + 1] = Math.round(g - (g - limit) * spill);
        }
      } else if (blueDominant) {
        const limit = Math.max(r, g);
        if (b > limit) {
          data[index + 2] = Math.round(b - (b - limit) * spill);
        }
      } else {
        const limit = Math.max(g, b);
        if (r > limit) {
          data[index] = Math.round(r - (r - limit) * spill);
        }
      }
    }
  }
  context.putImageData(image, 0, 0);
}

function keepPitch(media: HTMLMediaElement): void {
  const withPitch = media as HTMLMediaElement & {
    preservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  try {
    if (withPitch.preservesPitch === false) {
      withPitch.preservesPitch = true;
    }
    if (withPitch.webkitPreservesPitch === false) {
      withPitch.webkitPreservesPitch = true;
    }
  } catch {
    // Propiedad no disponible en este motor web.
  }
}

function prepareClipSource(
  clip: EditorClip,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  colorMaxDimension = 960,
  scratch?: PreviewScratch,
  cacheKey?: string,
): { source: CanvasImageSource; width: number; height: number } {
  const crop = clip.crop ?? { left: 0, top: 0, right: 0, bottom: 0 };
  const cropActive =
    crop.left > 0.0001 ||
    crop.top > 0.0001 ||
    crop.right > 0.0001 ||
    crop.bottom > 0.0001;
  const rotation =
    clip.rotation === 90 || clip.rotation === 180 || clip.rotation === 270
      ? clip.rotation
      : 0;
  const chroma =
    clip.chromaKey && clip.chromaKey.enabled && !clip.chromaKey.auto
      ? clip.chromaKey
      : null;
  const lutIntensity = Number.isFinite(clip.lutIntensity)
    ? Math.max(0, Math.min(1, clip.lutIntensity / 100))
    : 1;
  const lut = lutIntensity > 0.001 ? loadedLut(clip.lutPath) : null;
  const colorActive = previewColorActive(clip.color) || lut !== null;
  const geometryActive =
    cropActive || clip.flipH || clip.flipV || rotation !== 0;
  if (!geometryActive && !chroma && !colorActive) {
    return { source, width: sourceWidth, height: sourceHeight };
  }
  const left = sourceWidth * crop.left;
  const top = sourceHeight * crop.top;
  const cw = Math.max(1, sourceWidth * (1 - crop.left - crop.right));
  const ch = Math.max(1, sourceHeight * (1 - crop.top - crop.bottom));
  const rotated = rotation === 90 || rotation === 270;
  const effectiveWidth = rotated ? ch : cw;
  const effectiveHeight = rotated ? cw : ch;
  const maxDimension = colorActive
    ? Math.max(64, colorMaxDimension)
    : geometryActive
      ? 1920
      : 1280;
  const scale = Math.min(1, maxDimension / Math.max(effectiveWidth, effectiveHeight));
  const canvasWidth = Math.max(1, Math.round(effectiveWidth * scale));
  const canvasHeight = Math.max(1, Math.round(effectiveHeight * scale));
  let canvas: HTMLCanvasElement;
  if (scratch && cacheKey) {
    canvas = scratch.prep.get(cacheKey) ?? document.createElement("canvas");
    scratch.prep.set(cacheKey, canvas);
  } else {
    canvas = document.createElement("canvas");
  }
  if (canvas.width !== canvasWidth) {
    canvas.width = canvasWidth;
  }
  if (canvas.height !== canvasHeight) {
    canvas.height = canvasHeight;
  }
  const context = canvas.getContext("2d");
  if (!context) {
    return { source, width: sourceWidth, height: sourceHeight };
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvasWidth, canvasHeight);
  context.save();
  context.translate(canvasWidth / 2, canvasHeight / 2);
  context.rotate((rotation * Math.PI) / 180);
  context.scale(clip.flipH ? -1 : 1, clip.flipV ? -1 : 1);
  const preWidth = rotated ? canvasHeight : canvasWidth;
  const preHeight = rotated ? canvasWidth : canvasHeight;
  context.drawImage(
    source,
    geometryActive ? left : 0,
    geometryActive ? top : 0,
    geometryActive ? cw : sourceWidth,
    geometryActive ? ch : sourceHeight,
    -preWidth / 2,
    -preHeight / 2,
    preWidth,
    preHeight,
  );
  context.restore();
  if (chroma) {
    applyChromaKey(canvas, chroma);
  }
  if (colorActive) {
    applyColorAdjustments(canvas, clip.color, lut, lutIntensity);
  }
  return { source: canvas, width: canvasWidth, height: canvasHeight };
}

function drawBase(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  fit: EditorFit,
  width: number,
  height: number,
  filterSupported: boolean,
  scratch: PreviewScratch,
) {
  if (fit === "fill") {
    drawCover(context, source, sourceWidth, sourceHeight, 0, 0, width, height);
    return;
  }

  if (fit === "blur") {
    // Si el aspecto coincide, drawContain ya llena el lienzo y no hace falta
    // calcular el fondo desenfocado.
    const sameAspect =
      Math.abs(sourceWidth / sourceHeight - width / height) < 0.01;
    if (!sameAspect) {
      // El fondo es un desenfoque fuerte: se calcula a 1/4 de resolución y se
      // escala. Visualmente es equivalente y mucho más rápido en tiempo real.
      const blurScale = 0.25;
      const blurWidth = Math.max(1, Math.round(width * blurScale));
      const blurHeight = Math.max(1, Math.round(height * blurScale));
      let blur = scratch.blur;
      if (!blur) {
        blur = document.createElement("canvas");
        scratch.blur = blur;
      }
      if (blur.width !== blurWidth) {
        blur.width = blurWidth;
      }
      if (blur.height !== blurHeight) {
        blur.height = blurHeight;
      }
      const blurContext = filterSupported ? blur.getContext("2d") : null;
      if (blurContext) {
        blurContext.setTransform(1, 0, 0, 1, 0, 0);
        blurContext.fillStyle = "#0a0b0d";
        blurContext.fillRect(0, 0, blurWidth, blurHeight);
        blurContext.save();
        blurContext.setTransform(
          blurWidth / width,
          0,
          0,
          blurHeight / height,
          0,
          0,
        );
        blurContext.filter = `blur(${22 * blurScale}px) brightness(0.55)`;
        drawCover(
          blurContext,
          source,
          sourceWidth,
          sourceHeight,
          0,
          0,
          width,
          height,
        );
        blurContext.restore();
        context.save();
        context.imageSmoothingEnabled = true;
        context.drawImage(blur, 0, 0, width, height);
        context.restore();
      } else {
        context.fillStyle = "#0a0b0d";
        context.fillRect(0, 0, width, height);
      }
    }
    drawContain(
      context,
      source,
      sourceWidth,
      sourceHeight,
      0,
      0,
      width,
      height,
    );
    return;
  }

  if (fit === "fit") {
    context.fillStyle = "#000000";
    context.fillRect(0, 0, width, height);
  }

  drawContain(
    context,
    source,
    sourceWidth,
    sourceHeight,
    0,
    0,
    width,
    height,
  );
}

function drawOverlay(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  transform: EditorTransform,
  width: number,
  height: number,
  backdrop: boolean,
) {
  const x = transform.x * width;
  const y = transform.y * height;
  const boxWidth = transform.width * width;
  const boxHeight = transform.height * height;

  context.save();
  context.globalAlpha =
    context.globalAlpha * clamp(transform.opacity, 0, 1);
  if (backdrop) {
    context.fillStyle = "#050607";
    context.fillRect(x, y, boxWidth, boxHeight);
  }
  context.beginPath();
  context.rect(x, y, boxWidth, boxHeight);
  context.clip();
  drawContain(
    context,
    source,
    sourceWidth,
    sourceHeight,
    x,
    y,
    boxWidth,
    boxHeight,
  );
  context.restore();
}

function drawContain(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  context.drawImage(
    source,
    x + (width - drawWidth) / 2,
    y + (height - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );
}

function drawCover(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  context.drawImage(
    source,
    x + (width - drawWidth) / 2,
    y + (height - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

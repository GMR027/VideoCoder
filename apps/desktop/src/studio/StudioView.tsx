import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { mediaUrl } from "../lib/media";
import { listen } from "@tauri-apps/api/event";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import type { AudioFileInfo } from "../editor/types";
import type { DonePayload, EncodeProgress, TrimRange } from "../types";
import { fileName, formatTimecode, newJobId } from "../lib/format";
import { useProjectFile } from "../lib/useProjectFile";
import {
  ProjectDialogs,
  ProjectMenu,
  ProjectRecoveryBanner,
} from "../components/ProjectMenu";
import {
  notifyLibraryChanged,
  type LibraryImportResult,
} from "../library/library";
import { TrimModal, type TrimPlacement } from "../components/TrimModal";
import {
  IconArrowRight,
  IconLoader,
  IconRedo,
  IconUndo,
  IconUpload,
} from "../components/Icons";
import "../editor/editor.css";
import "./studio.css";
import {
  StudioLibrary,
} from "./StudioLibrary";
import { StudioTimeline } from "./StudioTimeline";
import { StudioInspector } from "./StudioInspector";
import { StudioExportDialog } from "./StudioExportDialog";
import { StudioSendDialog } from "./StudioSendDialog";
import { StudioLevelDialog } from "./StudioLevelDialog";
import { StudioSilenceDialog } from "./StudioSilenceDialog";
import { StudioRecordDialog } from "./StudioRecordDialog";
import { useStudioHistory } from "./useStudioHistory";
import {
  appendStartForTrack,
  clampSpeed,
  createDefaultStudioProject,
  DEFAULT_STUDIO_PROJECT_NAME,
  defaultStudioTrack,
  findStudioAsset,
  findStudioClip,
  isStudioMediaPath,
  makeStudioClip,
  makeStudioTrack,
  normalizeStudioClip,
  normalizeStudioMaster,
  normalizeStudioProject,
  splitStudioClip,
  startForTrack,
  studioAssetFromFile,
  studioDuration,
} from "./project";
import type {
  AudioLoudness,
  StudioAsset,
  StudioClip,
  StudioExportRequest,
  StudioExportState,
  StudioHandoffFile,
  StudioHandoffMode,
  StudioHandoffPayload,
  StudioMaster,
  StudioProject,
  StudioTrack,
  StudioViewHandle,
  WaveformData,
} from "./types";

type Props = {
  active: boolean;
  dragging: boolean;
  appBusy: boolean;
  outputDir: string;
  onBusyChange: (busy: boolean) => void;
  onCountChange: (count: number) => void;
  onSendToEditor: (payload: StudioHandoffPayload) => void;
  onToast: (message: string) => void;
};

const MEDIA_FILTERS = [
  {
    name: "Audio y video",
    extensions: [
      "mp3",
      "wav",
      "m4a",
      "aac",
      "ogg",
      "opus",
      "flac",
      "aiff",
      "aif",
      "alac",
      "mp4",
      "mov",
      "mkv",
      "webm",
      "avi",
      "m4v",
      "ts",
      "mts",
      "m2ts",
    ],
  },
];

function startAudioLoad(
  audio: HTMLAudioElement,
  url: string,
): { promise: Promise<void>; cancel: () => void } {
  let settled = false;
  let resolveFn!: () => void;
  let rejectFn!: (error: Error) => void;
  const cleanup = () => {
    audio.removeEventListener("loadedmetadata", onReady);
    audio.removeEventListener("error", onError);
  };
  const onReady = () => {
    if (settled) {
      return;
    }
    settled = true;
    cleanup();
    resolveFn();
  };
  const onError = () => {
    if (settled) {
      return;
    }
    settled = true;
    cleanup();
    const code = audio.error?.code;
    const detail = audio.error?.message;
    rejectFn(
      new Error(
        `No se pudo cargar la mezcla de audio (código ${code ?? "?"}${
          detail ? `: ${detail}` : ""
        }).`,
      ),
    );
  };
  const promise = new Promise<void>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  audio.addEventListener("loadedmetadata", onReady);
  audio.addEventListener("error", onError);
  audio.src = url;
  audio.load();
  return {
    promise,
    cancel: () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      rejectFn(new Error("Carga cancelada"));
    },
  };
}

const LOAD_CANCELLED_MESSAGE = "Carga cancelada";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export const StudioView = forwardRef<StudioViewHandle, Props>(
  function StudioView(
    {
      active,
      dragging,
      appBusy,
      outputDir,
      onBusyChange,
      onCountChange,
      onSendToEditor,
      onToast,
    },
    ref,
  ) {
    const history = useStudioHistory(createDefaultStudioProject());
    const {
      project,
      projectRef,
      update,
      snapshot,
      undo,
      redo,
      reset,
      canUndo,
      canRedo,
      revision,
    } = history;

    const [loaded, setLoaded] = useState(false);
    const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
    const [activeTrackId, setActiveTrackId] = useState("");
    const [currentTime, setCurrentTime] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [pxPerSec, setPxPerSec] = useState(72);
    const [waveforms, setWaveforms] = useState<Record<string, WaveformData>>(
      {},
    );
    const [missing, setMissing] = useState<Set<string>>(new Set());
    const [importing, setImporting] = useState(false);
    const [exportOpen, setExportOpen] = useState(false);
    const [exportState, setExportState] = useState<StudioExportState>({
      status: "idle",
    });
    const [libraryTrimAssetId, setLibraryTrimAssetId] = useState<string | null>(
      null,
    );
    const [trimClipId, setTrimClipId] = useState<string | null>(null);
    const [sendOpen, setSendOpen] = useState(false);
    const [sending, setSending] = useState(false);
    const [sendError, setSendError] = useState<string | null>(null);
    const [auditionId, setAuditionId] = useState<string | null>(null);
    const [mixPreparing, setMixPreparing] = useState(false);
    const [mixError, setMixError] = useState<string | null>(null);
    const [loudness, setLoudness] = useState<AudioLoudness | null>(null);
    const [measuring, setMeasuring] = useState(false);
    const [nameDraft, setNameDraft] = useState(DEFAULT_STUDIO_PROJECT_NAME);
    const [libraryRoot, setLibraryRoot] = useState<string | null>(null);
    const [levelDialog, setLevelDialog] = useState<{
      clipId: string | null;
    } | null>(null);
    const [silenceDialog, setSilenceDialog] = useState<{
      clipId: string | null;
      trackId: string;
      initialScope: "clip" | "track";
    } | null>(null);
    const [recordOpen, setRecordOpen] = useState(false);

    const loadedRef = useRef(false);
    const selectedClipRef = useRef<string | null>(null);
    const activeTrackRef = useRef("");
    const currentTimeRef = useRef(0);
    const playingRef = useRef(false);
    const auditionIdRef = useRef<string | null>(null);
    const measuringRef = useRef(false);
    const stampRef = useRef("");
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const auditionRef = useRef<HTMLAudioElement | null>(null);
    const mixRef = useRef<{ stamp: string; path: string } | null>(null);
    const pendingMixRef = useRef<{
      stamp: string;
      promise: Promise<{ stamp: string; path: string } | null>;
    } | null>(null);
    const importingRef = useRef(false);
    const waveformRequestedRef = useRef<Set<string>>(new Set());
    const pendingPathsRef = useRef<string[]>([]);
    const exportJobRef = useRef<string | null>(null);
    const sendingRef = useRef(false);
    const importPathsRef = useRef<(paths: string[], place: boolean) => Promise<void>>(
      async () => {},
    );
    const startingPlaybackRef = useRef(false);
    const audioLoadRef = useRef<{
      stamp: string;
      promise: Promise<void>;
    } | null>(null);
    const cancelAudioLoadRef = useRef<(() => void) | null>(null);
    const blobUrlRef = useRef<string | null>(null);

    useEffect(() => {
      let disposed = false;
      invoke<string>("library_dir")
        .then((root) => {
          if (!disposed) {
            setLibraryRoot(root);
          }
        })
        .catch(() => {
          // La biblioteca permanente es opcional.
        });
      return () => {
        disposed = true;
      };
    }, []);

    const savePathToLibrary = useCallback(
      async (path: string): Promise<string | null> => {
        try {
          const result = await invoke<LibraryImportResult>("library_import", {
            paths: [path],
          });
          const item = result.items[0];
          if (item) {
            notifyLibraryChanged();
            return item.path;
          }
          onToast(
            result.errors[0] ??
              "No se pudo guardar el recurso en la biblioteca permanente.",
          );
          return null;
        } catch (error) {
          onToast(
            `No se pudo guardar en la biblioteca permanente: ${String(error)}`,
          );
          return null;
        }
      },
      [onToast],
    );

    const saveAssetToLibrary = useCallback(
      (path: string) => {
        void (async () => {
          const saved = await savePathToLibrary(path);
          if (saved) {
            onToast(`Guardado en la biblioteca permanente: ${fileName(saved)}`);
          }
        })();
      },
      [onToast, savePathToLibrary],
    );

    const addLibraryPath = useCallback((path: string) => {
      if (!path) {
        return;
      }
      void importPathsRef.current([path], true);
    }, []);

    const stamp = `${revision}:${project.updatedAt}`;
    stampRef.current = stamp;

    const duration = useMemo(() => studioDuration(project), [project]);
    const selectedClip = selectedClipId
      ? findStudioClip(project, selectedClipId)
      : null;
    const selectedAsset = selectedClip
      ? findStudioAsset(project, selectedClip.assetId)
      : null;
    const selectedTrack = selectedClip
      ? (project.tracks.find((track) => track.id === selectedClip.trackId) ??
        null)
      : null;
    const libraryTrimAsset = libraryTrimAssetId
      ? (findStudioAsset(project, libraryTrimAssetId) ?? null)
      : null;
    const trimClip = trimClipId
      ? (findStudioClip(project, trimClipId) ?? null)
      : null;
    const trimAsset = trimClip
      ? (findStudioAsset(project, trimClip.assetId) ?? null)
      : null;

    const usageCounts = useMemo(() => {
      const counts: Record<string, number> = {};
      for (const clip of project.clips) {
        counts[clip.assetId] = (counts[clip.assetId] ?? 0) + 1;
      }
      return counts;
    }, [project.clips]);

    const splitMargin = selectedClip
      ? Math.max(0.05, 0.05 * selectedClip.speed)
      : 0;
    const sourceAtCursor = selectedClip
      ? selectedClip.trimStartSec +
        (currentTime - selectedClip.startSec) * selectedClip.speed
      : 0;
    const canSplit = Boolean(
      selectedClip &&
        sourceAtCursor > selectedClip.trimStartSec + splitMargin &&
        sourceAtCursor < selectedClip.trimEndSec - splitMargin,
    );

    useEffect(() => {
      selectedClipRef.current = selectedClipId;
    }, [selectedClipId]);

    useEffect(() => {
      activeTrackRef.current = activeTrackId;
    }, [activeTrackId]);

    useEffect(() => {
      currentTimeRef.current = currentTime;
    }, [currentTime]);

    useEffect(() => {
      playingRef.current = playing;
    }, [playing]);

    useEffect(() => {
      auditionIdRef.current = auditionId;
    }, [auditionId]);

    useEffect(() => {
      setNameDraft(project.name);
    }, [project.name]);

    const pausePlayback = useCallback(() => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        audio.pause();
      }
      playingRef.current = false;
      setPlaying(false);
    }, []);

    const stopAudition = useCallback(() => {
      const audio = auditionRef.current;
      if (audio) {
        audio.pause();
      }
      auditionIdRef.current = null;
      setAuditionId(null);
    }, []);

    const seekTo = useCallback((time: number) => {
      const durationNow = studioDuration(projectRef.current);
      const clamped = Math.max(0, Math.min(durationNow, time));
      currentTimeRef.current = clamped;
      setCurrentTime(clamped);
      const audio = audioRef.current;
      if (
        audio &&
        audio.dataset.stamp === stampRef.current &&
        audio.readyState >= 1
      ) {
        const limit =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? Math.max(0, audio.duration - 0.005)
            : clamped;
        try {
          audio.currentTime = Math.min(clamped, limit);
        } catch {
          // El elemento aún no permite saltos.
        }
      }
    }, []);

    const ensureMix = useCallback(async (): Promise<{
      stamp: string;
      path: string;
    } | null> => {
      const currentStamp = stampRef.current;
      const currentProject = projectRef.current;
      if (studioDuration(currentProject) <= 0) {
        return null;
      }
      const cached = mixRef.current;
      if (cached && cached.stamp === currentStamp) {
        return cached;
      }
      const pending = pendingMixRef.current;
      if (pending && pending.stamp === currentStamp) {
        return pending.promise;
      }
      setMixPreparing(true);
      setMixError(null);
      let promise!: Promise<{ stamp: string; path: string } | null>;
      promise = invoke<string>("render_studio_preview", {
        project: currentProject,
      })
        .then((path) => {
          const entry = { stamp: currentStamp, path };
          if (stampRef.current === currentStamp) {
            mixRef.current = entry;
          }
          return entry;
        })
        .catch((error) => {
          if (stampRef.current === currentStamp) {
            setMixError(String(error));
          }
          throw error;
        })
        .finally(() => {
          if (pendingMixRef.current?.promise === promise) {
            pendingMixRef.current = null;
          }
          if (stampRef.current === currentStamp) {
            setMixPreparing(false);
          }
        });
      pendingMixRef.current = { stamp: currentStamp, promise };
      return promise;
    }, []);

    const loadMixIntoAudio = useCallback(
      (entry: { stamp: string; path: string }): Promise<void> => {
        const audio = audioRef.current;
        if (!audio) {
          return Promise.resolve();
        }
        if (audio.dataset.stamp === entry.stamp && audio.readyState >= 1) {
          return Promise.resolve();
        }
        const pending = audioLoadRef.current;
        if (pending && pending.stamp === entry.stamp) {
          return pending.promise;
        }
        if (pending) {
          cancelAudioLoadRef.current?.();
        }
        let cancelled = false;
        let cancelActive: (() => void) | null = null;
        const runLoad = async (url: string) => {
          const handle = startAudioLoad(audio, url);
          cancelActive = handle.cancel;
          await handle.promise;
          cancelActive = null;
        };
        const load = (async () => {
          try {
            await runLoad(mediaUrl(entry.path));
          } catch (primaryError) {
            if (cancelled) {
              throw new Error(LOAD_CANCELLED_MESSAGE);
            }
            if (stampRef.current !== entry.stamp) {
              throw primaryError;
            }
            // Respaldo: leer el WAV por IPC y reproducirlo como blob local.
            const bytes = await invoke<ArrayBuffer | number[]>(
              "read_studio_preview",
              { path: entry.path },
            );
            if (cancelled) {
              throw new Error(LOAD_CANCELLED_MESSAGE);
            }
            const data =
              bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes);
            const blob = new Blob([data], { type: "audio/wav" });
            const blobUrl = URL.createObjectURL(blob);
            try {
              await runLoad(blobUrl);
            } catch (fallbackError) {
              URL.revokeObjectURL(blobUrl);
              throw fallbackError;
            }
            if (blobUrlRef.current) {
              URL.revokeObjectURL(blobUrlRef.current);
            }
            blobUrlRef.current = blobUrl;
          }
        })();
        cancelAudioLoadRef.current = () => {
          cancelled = true;
          cancelActive?.();
        };
        let promise!: Promise<void>;
        promise = load
          .then(() => {
            if (audioLoadRef.current?.stamp === entry.stamp) {
              audio.dataset.stamp = entry.stamp;
            }
          })
          .finally(() => {
            if (audioLoadRef.current?.promise === promise) {
              audioLoadRef.current = null;
              cancelAudioLoadRef.current = null;
            }
          });
        audioLoadRef.current = { stamp: entry.stamp, promise };
        return promise;
      },
      [],
    );

    const beginPlayback = useCallback(
      async (fromTime?: number) => {
        if (startingPlaybackRef.current) {
          return;
        }
        const currentProject = projectRef.current;
        const totalDuration = studioDuration(currentProject);
        if (currentProject.clips.length === 0 || totalDuration <= 0) {
          return;
        }
        let start = fromTime ?? currentTimeRef.current;
        if (start >= totalDuration - 0.03) {
          start = 0;
        }
        if (fromTime !== undefined) {
          currentTimeRef.current = start;
          setCurrentTime(start);
        } else if (start !== currentTimeRef.current) {
          currentTimeRef.current = start;
          setCurrentTime(start);
        }
        startingPlaybackRef.current = true;
        try {
          const entry = await ensureMix();
          if (!entry || stampRef.current !== entry.stamp) {
            return;
          }
          const audio = audioRef.current;
          if (!audio) {
            return;
          }
          await loadMixIntoAudio(entry);
          if (stampRef.current !== entry.stamp) {
            return;
          }
          const limit =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? audio.duration
              : totalDuration;
          audio.currentTime = clamp(start, 0, Math.max(0, limit - 0.01));
          await audio.play();
          playingRef.current = true;
          setPlaying(true);
        } catch (error) {
          playingRef.current = false;
          setPlaying(false);
          const message = String(error).replace(/^Error:\s*/, "");
          if (message === LOAD_CANCELLED_MESSAGE) {
            return;
          }
          setMixError(message);
          onToast("No se pudo reproducir la mezcla de audio.");
        } finally {
          startingPlaybackRef.current = false;
        }
      },
      [ensureMix, loadMixIntoAudio, onToast],
    );

    const togglePlay = useCallback(() => {
      if (playingRef.current) {
        pausePlayback();
        return;
      }
      const audio = audioRef.current;
      const currentProject = projectRef.current;
      const totalDuration = studioDuration(currentProject);
      if (!audio || currentProject.clips.length === 0 || totalDuration <= 0) {
        return;
      }
      const ready =
        audio.dataset.stamp === stampRef.current && audio.readyState >= 1;
      if (!ready) {
        void beginPlayback();
        return;
      }
      // La mezcla ya está cargada: reproducir de forma síncrona conserva el
      // gesto del usuario y evita bloqueos de autoplay.
      let start = currentTimeRef.current;
      if (start >= totalDuration - 0.03) {
        start = 0;
      }
      const limit =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : totalDuration;
      const target = clamp(start, 0, Math.max(0, limit - 0.01));
      currentTimeRef.current = target;
      setCurrentTime(target);
      try {
        audio.currentTime = target;
        playingRef.current = true;
        setPlaying(true);
        const promise = audio.play();
        if (promise) {
          void promise.catch((error) => {
            playingRef.current = false;
            setPlaying(false);
            const message = String(error);
            setMixError(message);
            onToast("No se pudo reproducir la mezcla de audio.");
          });
        }
      } catch (error) {
        playingRef.current = false;
        setPlaying(false);
        setMixError(String(error));
        onToast("No se pudo reproducir la mezcla de audio.");
      }
    }, [beginPlayback, onToast, pausePlayback]);

    const playClip = useCallback(
      (clip: StudioClip) => {
        pausePlayback();
        void beginPlayback(clip.startSec);
      },
      [beginPlayback, pausePlayback],
    );

    const goToStart = useCallback(() => {
      seekTo(0);
    }, [seekTo]);

    const handleMixEnded = useCallback(() => {
      playingRef.current = false;
      setPlaying(false);
      const total = studioDuration(projectRef.current);
      currentTimeRef.current = total;
      setCurrentTime(total);
    }, []);

    const handleMixError = useCallback(() => {
      if (!playingRef.current) {
        return;
      }
      playingRef.current = false;
      setPlaying(false);
      setMixError("No se pudo reproducir la mezcla de audio.");
    }, []);

    const patchClipLive = useCallback(
      (clipId: string, patch: Partial<StudioClip>) => {
        update(
          (state) => ({
            ...state,
            clips: state.clips.map((clip) =>
              clip.id === clipId
                ? normalizeStudioClip(
                    { ...clip, ...patch },
                    findStudioAsset(state, clip.assetId),
                  )
                : clip,
            ),
          }),
          false,
        );
      },
      [update],
    );

    const updateClip = useCallback(
      (clipId: string, patch: Partial<StudioClip>) => {
        update((state) => ({
          ...state,
          clips: state.clips.map((clip) =>
            clip.id === clipId
              ? normalizeStudioClip(
                  { ...clip, ...patch },
                  findStudioAsset(state, clip.assetId),
                )
              : clip,
          ),
        }));
      },
      [update],
    );

    const updateTrack = useCallback(
      (trackId: string, patch: Partial<StudioTrack>, live = false) => {
        update(
          (state) => ({
            ...state,
            tracks: state.tracks.map((track) => {
              if (track.id !== trackId) {
                return track;
              }
              const merged = { ...track, ...patch };
              return {
                ...merged,
                name:
                  typeof merged.name === "string" && merged.name.trim()
                    ? merged.name
                    : track.name,
                volume: clamp(
                  Number.isFinite(merged.volume) ? merged.volume : 1,
                  0,
                  2,
                ),
              };
            }),
          }),
          !live,
        );
      },
      [update],
    );

    const updateMaster = useCallback(
      (patch: Partial<StudioMaster>, live = false) => {
        update(
          (state) => ({
            ...state,
            master: normalizeStudioMaster({ ...state.master, ...patch }),
          }),
          !live,
        );
      },
      [update],
    );

    const updateProject = useCallback(
      (patch: Partial<StudioProject>) => {
        update((state) => ({ ...state, ...patch }));
      },
      [update],
    );

    const commitName = useCallback(() => {
      const next = nameDraft.trim() || DEFAULT_STUDIO_PROJECT_NAME;
      if (next !== projectRef.current.name) {
        update((state) => ({ ...state, name: next }));
      }
      setNameDraft(next);
    }, [nameDraft, update]);

    const addTrack = useCallback(() => {
      const track = makeStudioTrack(projectRef.current);
      update((state) => ({ ...state, tracks: [...state.tracks, track] }));
      setActiveTrackId(track.id);
    }, [update]);

    const removeTrack = useCallback(
      (trackId: string) => {
        const current = projectRef.current;
        if (current.tracks.length <= 1) {
          onToast("Debe quedar al menos una pista.");
          return;
        }
        pausePlayback();
        const fallbackTrack = current.tracks.find((track) => track.id !== trackId);
        if (selectedClipRef.current) {
          const clip = findStudioClip(current, selectedClipRef.current);
          if (clip?.trackId === trackId) {
            setSelectedClipId(null);
          }
        }
        update((state) => ({
          ...state,
          tracks: state.tracks.filter((track) => track.id !== trackId),
          clips: state.clips.filter((clip) => clip.trackId !== trackId),
        }));
        if (activeTrackRef.current === trackId && fallbackTrack) {
          setActiveTrackId(fallbackTrack.id);
        }
      },
      [onToast, pausePlayback, update],
    );

    const removeAsset = useCallback(
      (assetId: string) => {
        pausePlayback();
        if (auditionIdRef.current === assetId) {
          stopAudition();
        }
        if (selectedClipRef.current) {
          const current = projectRef.current;
          const clip = findStudioClip(current, selectedClipRef.current);
          if (clip?.assetId === assetId) {
            setSelectedClipId(null);
          }
        }
        update((state) => ({
          ...state,
          assets: state.assets.filter((asset) => asset.id !== assetId),
          clips: state.clips.filter((clip) => clip.assetId !== assetId),
        }));
      },
      [pausePlayback, stopAudition, update],
    );

    const removeSelectedClip = useCallback(() => {
      const clipId = selectedClipRef.current;
      if (!clipId) {
        return;
      }
      pausePlayback();
      update((state) => ({
        ...state,
        clips: state.clips.filter((clip) => clip.id !== clipId),
      }));
      setSelectedClipId(null);
    }, [pausePlayback, update]);

    const moveClipToNewTrack = useCallback(() => {
      const clipId = selectedClipRef.current;
      const current = projectRef.current;
      const clip = clipId ? findStudioClip(current, clipId) : null;
      if (!clip) {
        return;
      }
      const track = makeStudioTrack(current);
      pausePlayback();
      update((state) => ({
        ...state,
        tracks: [...state.tracks, track],
        clips: state.clips.map((item) =>
          item.id === clip.id ? { ...item, trackId: track.id } : item,
        ),
      }));
      setActiveTrackId(track.id);
      onToast(`Clip movido a ${track.name}.`);
    }, [onToast, pausePlayback, update]);

    const openTrimClip = useCallback(() => {
      const clipId = selectedClipRef.current;
      if (!clipId) {
        return;
      }
      pausePlayback();
      setLibraryTrimAssetId(null);
      setTrimClipId(clipId);
    }, [pausePlayback]);

    const openLibraryTrim = useCallback(
      (assetId: string) => {
        const asset = findStudioAsset(projectRef.current, assetId);
        if (!asset) {
          return;
        }
        if (missing.has(assetId)) {
          onToast("El archivo no está disponible para recortar.");
          return;
        }
        if (asset.durationSec < 0.5) {
          onToast("El archivo es demasiado corto para recortar.");
          return;
        }
        pausePlayback();
        setTrimClipId(null);
        setLibraryTrimAssetId(assetId);
      },
      [missing, onToast, pausePlayback],
    );

    const applyTrimRange = useCallback(
      (range: TrimRange) => {
        const clipId = trimClipId;
        if (!clipId) {
          return;
        }
        const current = projectRef.current;
        const clip = findStudioClip(current, clipId);
        const asset = clip ? findStudioAsset(current, clip.assetId) : null;
        if (!clip || !asset) {
          setTrimClipId(null);
          return;
        }
        const speed = clampSpeed(clip.speed);
        const minSpan = Math.max(0.05, 0.05 * speed);
        const assetDuration =
          asset.durationSec > 0 ? asset.durationSec : clip.trimEndSec;
        const requestedDelta = range.startSec - clip.trimStartSec;
        const minDelta = Math.max(
          -clip.startSec * speed,
          -clip.trimStartSec,
        );
        const maxDelta =
          clip.trimEndSec - minSpan - clip.trimStartSec;
        const applied = clamp(requestedDelta, minDelta, maxDelta);
        const trimStart = clip.trimStartSec + applied;
        const startSec = Math.max(0, clip.startSec + applied / speed);
        const trimEnd = Math.max(
          trimStart + minSpan,
          Math.min(range.endSec, assetDuration),
        );
        updateClip(clip.id, {
          startSec: round2(startSec),
          trimStartSec: round2(trimStart),
          trimEndSec: round2(trimEnd),
        });
        setTrimClipId(null);
      },
      [trimClipId, updateClip],
    );

    const applyLibraryTrim = useCallback(
      (
        assetId: string,
        range: TrimRange,
        trackId: string,
        placement: TrimPlacement,
      ) => {
        const current = projectRef.current;
        const asset = findStudioAsset(current, assetId);
        const track = current.tracks.find((entry) => entry.id === trackId);
        if (!asset || !track || asset.durationSec <= 0) {
          setLibraryTrimAssetId(null);
          return;
        }
        const maxDuration = asset.durationSec;
        const trimStart = Math.max(
          0,
          Math.min(range.startSec, Math.max(0, maxDuration - 0.05)),
        );
        const trimEnd = Math.max(
          trimStart + 0.05,
          Math.min(range.endSec, maxDuration),
        );
        const duration = trimEnd - trimStart;
        const cursor = Math.max(0, currentTimeRef.current);
        const start =
          placement === "end"
            ? appendStartForTrack(current, trackId)
            : startForTrack(current, trackId, cursor, duration);
        const fallback =
          placement === "cursor" && Math.abs(start - cursor) > 0.001;
        pausePlayback();
        const base = makeStudioClip(asset, trackId, start);
        const clip = normalizeStudioClip(
          {
            ...base,
            trimStartSec: round2(trimStart),
            trimEndSec: round2(trimEnd),
          },
          asset,
        );
        update((state) => ({
          ...state,
          clips: [...state.clips, clip],
        }));
        setSelectedClipId(clip.id);
        setActiveTrackId(trackId);
        seekTo(start);
        setLibraryTrimAssetId(null);
        onToast(
          `Recorte añadido a ${track.name}${
            fallback ? " (el cursor estaba ocupado; se añadió al final)" : ""
          }.`,
        );
      },
      [onToast, pausePlayback, seekTo, update],
    );

    const splitAtPlayhead = useCallback(() => {
      const clipId = selectedClipRef.current;
      if (!clipId) {
        return;
      }
      const current = projectRef.current;
      const result = splitStudioClip(current, clipId, currentTimeRef.current);
      if (!result.secondId) {
        return;
      }
      pausePlayback();
      update(() => result.project);
    }, [pausePlayback, update]);

    const toggleSelectedMute = useCallback(() => {
      const clipId = selectedClipRef.current;
      if (!clipId) {
        return;
      }
      const clip = findStudioClip(projectRef.current, clipId);
      if (!clip) {
        return;
      }
      updateClip(clipId, { muted: !clip.muted });
    }, [updateClip]);

    const selectClip = useCallback(
      (clipId: string | null) => {
        setSelectedClipId(clipId);
        if (!clipId) {
          return;
        }
        const clip = findStudioClip(projectRef.current, clipId);
        if (clip) {
          setActiveTrackId(clip.trackId);
        }
      },
      [],
    );

    const importPaths = useCallback(
      async (paths: string[], place: boolean) => {
        if (paths.length === 0) {
          return;
        }
        if (importingRef.current) {
          onToast("Espera a que termine de importar los archivos actuales.");
          return;
        }
        const mediaPaths = paths.filter(isStudioMediaPath);
        const skipped = paths.length - mediaPaths.length;
        if (mediaPaths.length === 0) {
          onToast(
            skipped > 0
              ? "Solo se admiten archivos de audio o video en Estudio."
              : "No hay archivos que importar.",
          );
          return;
        }
        importingRef.current = true;
        setImporting(true);
        let added = 0;
        let lastClipId: string | null = null;
        try {
          for (const path of mediaPaths) {
            try {
              const info = await invoke<AudioFileInfo>("probe_audio", {
                path,
              });
              let createdClipId: string | null = null;
              update((current) => {
                let next = current;
                let asset: StudioAsset | undefined = next.assets.find(
                  (item) => item.path === info.path,
                );
                if (!asset) {
                  asset = studioAssetFromFile(info);
                  next = { ...next, assets: [...next.assets, asset] };
                }
                const resolvedAsset = asset;
                if (!place) {
                  return next;
                }
                let tracks = next.tracks;
                let trackId = activeTrackRef.current;
                if (!tracks.some((track) => track.id === trackId)) {
                  trackId = tracks[0]?.id ?? "";
                }
                if (!trackId) {
                  const createdTrack = defaultStudioTrack("Pista 1");
                  tracks = [createdTrack];
                  trackId = createdTrack.id;
                }
                const base = { ...next, tracks };
                const start = startForTrack(
                  base,
                  trackId,
                  currentTimeRef.current,
                  resolvedAsset.durationSec,
                );
                const clip = makeStudioClip(resolvedAsset, trackId, start);
                createdClipId = clip.id;
                return { ...base, clips: [...base.clips, clip] };
              });
              added += 1;
              if (createdClipId) {
                lastClipId = createdClipId;
              }
            } catch (error) {
              onToast(
                `No se pudo importar ${fileName(path)}: ${String(error).replace(/^Error:\s*/, "")}`,
              );
            }
          }
          if (lastClipId) {
            const clip = findStudioClip(projectRef.current, lastClipId);
            setSelectedClipId(lastClipId);
            if (clip) {
              setActiveTrackId(clip.trackId);
            }
          }
          if (skipped > 0 && added > 0) {
            onToast(
              `Se omitieron ${skipped} archivo${skipped === 1 ? "" : "s"} que no son de audio ni video.`,
            );
          }
        } finally {
          importingRef.current = false;
          setImporting(false);
        }
      },
      [onToast, update],
    );

    useEffect(() => {
      importPathsRef.current = importPaths;
    }, [importPaths]);

    useImperativeHandle(
      ref,
      () => ({
        addPaths(paths: string[]) {
          if (paths.length === 0) {
            return;
          }
          if (!loadedRef.current) {
            pendingPathsRef.current.push(...paths);
            return;
          }
          void importPathsRef.current(paths, true);
        },
      }),
      [],
    );

    const pickFiles = useCallback(async () => {
      try {
        const selected = await open({
          multiple: true,
          title: "Importar audio o video (de los videos solo se usa el audio)",
          filters: MEDIA_FILTERS,
        });
        const list = Array.isArray(selected)
          ? selected
          : typeof selected === "string"
            ? [selected]
            : [];
        if (list.length > 0) {
          await importPaths(list, false);
        }
      } catch (error) {
        onToast(`No se pudo abrir el selector: ${String(error)}`);
      }
    }, [importPaths, onToast]);

    const pickFolder = useCallback(async () => {
      try {
        const selected = await open({
          directory: true,
          multiple: false,
          title: "Elegir carpeta de audios o videos",
        });
        const directory = Array.isArray(selected) ? selected[0] : selected;
        if (typeof directory !== "string" || !directory) {
          return;
        }
        const [audioFiles, videoFiles] = await Promise.all([
          invoke<string[]>("scan_audio_folder", { dir: directory }).catch(
            () => [] as string[],
          ),
          invoke<string[]>("scan_video_folder", { dir: directory }).catch(
            () => [] as string[],
          ),
        ]);
        const files = Array.from(new Set([...audioFiles, ...videoFiles])).sort();
        if (files.length === 0) {
          onToast("La carpeta no contiene audios ni videos compatibles.");
          return;
        }
        await importPaths(files, false);
      } catch (error) {
        onToast(`No se pudo escanear la carpeta: ${String(error)}`);
      }
    }, [importPaths, onToast]);

    const addAssetToTrack = useCallback(
      (assetId: string) => {
        const current = projectRef.current;
        const asset = findStudioAsset(current, assetId);
        if (!asset) {
          return;
        }
        const trackId = current.tracks.some(
          (track) => track.id === activeTrackRef.current,
        )
          ? activeTrackRef.current
          : (current.tracks[0]?.id ?? "");
        if (!trackId) {
          return;
        }
        const start = startForTrack(
          current,
          trackId,
          currentTimeRef.current,
          asset.durationSec,
        );
        const clip = makeStudioClip(asset, trackId, start);
        update((state) => ({ ...state, clips: [...state.clips, clip] }));
        setSelectedClipId(clip.id);
        setActiveTrackId(trackId);
      },
      [update],
    );

    const toggleAudition = useCallback(
      async (assetId: string) => {
        const audio = auditionRef.current;
        if (!audio) {
          return;
        }
        if (auditionIdRef.current === assetId) {
          audio.pause();
          auditionIdRef.current = null;
          setAuditionId(null);
          return;
        }
        const asset = findStudioAsset(projectRef.current, assetId);
        if (!asset) {
          return;
        }
        try {
          audio.pause();
          audio.src = mediaUrl(asset.path);
          audio.currentTime = 0;
          await audio.play();
          auditionIdRef.current = assetId;
          setAuditionId(assetId);
        } catch (error) {
          auditionIdRef.current = null;
          setAuditionId(null);
          onToast(`No se pudo reproducir ${asset.name}: ${String(error)}`);
        }
      },
      [onToast],
    );

    const applyLevelUpdates = useCallback(
      (updates: { clipId: string; volume: number }[]) => {
        if (updates.length === 0) {
          return;
        }
        const gains = new Map(
          updates.map((entry) => [entry.clipId, entry.volume]),
        );
        update((state) => ({
          ...state,
          clips: state.clips.map((clip) => {
            const volume = gains.get(clip.id);
            if (volume === undefined) {
              return clip;
            }
            return normalizeStudioClip(
              { ...clip, volume },
              findStudioAsset(state, clip.assetId),
            );
          }),
        }));
        onToast(
          `Niveles aplicados a ${updates.length} ${
            updates.length === 1 ? "clip" : "clips"
          }.`,
        );
      },
      [onToast, update],
    );

    const applySilenceResult = useCallback(
      (
        nextProject: StudioProject,
        summary: { removedSec: number; cutCount: number },
      ) => {
        pausePlayback();
        update(() => nextProject);
        onToast(
          `Se quitaron ${summary.cutCount} ${
            summary.cutCount === 1 ? "silencio" : "silencios"
          } (${summary.removedSec.toFixed(1)} s).`,
        );
      },
      [onToast, pausePlayback, update],
    );

    const openLevelDialog = useCallback(
      (clipId?: string | null) => {
        pausePlayback();
        stopAudition();
        setLevelDialog({ clipId: clipId ?? null });
      },
      [pausePlayback, stopAudition],
    );

    const openSilences = useCallback(
      (
        clipId: string | null,
        trackId: string,
        initialScope: "clip" | "track",
      ) => {
        pausePlayback();
        stopAudition();
        setSilenceDialog({ clipId, trackId, initialScope });
      },
      [pausePlayback, stopAudition],
    );

    const handleRecordingActive = useCallback(
      (active: boolean) => {
        onBusyChange(active);
      },
      [onBusyChange],
    );

    const handleRecorded = useCallback(
      (info: AudioFileInfo) => {
        const asset = studioAssetFromFile(info);
        const current = projectRef.current;
        let tracks = current.tracks;
        let targetTrackId = activeTrackRef.current;
        if (!tracks.some((track) => track.id === targetTrackId)) {
          targetTrackId = tracks[0]?.id ?? "";
        }
        if (!targetTrackId) {
          const created = defaultStudioTrack("Pista 1");
          tracks = [created];
          targetTrackId = created.id;
        }
        const base = { ...current, tracks };
        const start = startForTrack(
          base,
          targetTrackId,
          currentTimeRef.current,
          asset.durationSec,
        );
        const clip = makeStudioClip(asset, targetTrackId, start);
        update((state) => ({
          ...state,
          tracks,
          assets: [...state.assets, asset],
          clips: [...state.clips, clip],
        }));
        setSelectedClipId(clip.id);
        setActiveTrackId(targetTrackId);
        onToast("Grabación añadida a la pista activa.");
      },
      [onToast, projectRef, update],
    );

    const measureLoudness = useCallback(async () => {
      if (measuringRef.current) {
        return;
      }
      measuringRef.current = true;
      setMeasuring(true);
      try {
        const entry = await ensureMix();
        if (!entry) {
          onToast("Añade audio a la pista antes de medir.");
          return;
        }
        const result = await invoke<AudioLoudness>(
          "analyze_audio_loudness",
          { path: entry.path },
        );
        if (stampRef.current === entry.stamp) {
          setLoudness(result);
        }
      } catch (error) {
        onToast(`No se pudo medir el loudness: ${String(error)}`);
      } finally {
        measuringRef.current = false;
        setMeasuring(false);
      }
    }, [ensureMix, onToast]);

    const openExport = useCallback(() => {
      if (projectRef.current.clips.length === 0) {
        onToast("Añade audio a la pista antes de exportar.");
        return;
      }
      pausePlayback();
      stopAudition();
      setExportState((current) =>
        current.status === "running" ? current : { status: "idle" },
      );
      setExportOpen(true);
    }, [onToast, pausePlayback, stopAudition]);

    const closeExport = useCallback(() => {
      if (exportJobRef.current) {
        return;
      }
      setExportOpen(false);
      setExportState({ status: "idle" });
    }, []);

    const openSendDialog = useCallback(() => {
      if (projectRef.current.clips.length === 0) {
        onToast("Añade audio a la pista antes de enviar al Editor.");
        return;
      }
      pausePlayback();
      stopAudition();
      setSendError(null);
      setSendOpen(true);
    }, [onToast, pausePlayback, stopAudition]);

    const sendToEditor = useCallback(
      async (mode: StudioHandoffMode) => {
        if (sendingRef.current) {
          return;
        }
        sendingRef.current = true;
        setSending(true);
        setSendError(null);
        onBusyChange(true);
        try {
          const current = projectRef.current;
          const files = await invoke<StudioHandoffFile[]>(
            "render_studio_handoff",
            { project: current, mode },
          );
          if (!Array.isArray(files) || files.length === 0) {
            throw new Error("No se generó audio para enviar al Editor.");
          }
          const payload: StudioHandoffPayload = {
            mode,
            projectName: current.name,
            files,
          };
          setSendOpen(false);
          onSendToEditor(payload);
          onToast(
            mode === "combined"
              ? "Mezcla enviada al Editor como pista combinada."
              : `${files.length} ${
                  files.length === 1 ? "pista enviada" : "pistas enviadas"
                } al Editor.`,
          );
        } catch (error) {
          const message = String(error).replace(/^Error:\s*/, "");
          setSendError(message);
          onToast(`No se pudo enviar al Editor: ${message}`);
        } finally {
          sendingRef.current = false;
          setSending(false);
          onBusyChange(false);
        }
      },
      [onBusyChange, onSendToEditor, onToast],
    );

    const startExport = useCallback(
      async (request: StudioExportRequest) => {
        if (exportJobRef.current) {
          return;
        }
        if (appBusy) {
          onToast("Hay otra codificación en curso. Espera a que termine.");
          return;
        }
        const current = projectRef.current;
        if (current.clips.length === 0 || studioDuration(current) <= 0) {
          onToast("Añade audio a la pista antes de exportar.");
          return;
        }
        pausePlayback();
        stopAudition();
        const jobId = newJobId();
        exportJobRef.current = jobId;
        onBusyChange(true);
        setExportState({ status: "running", jobId, progress: null });
        try {
          await invoke<string>("start_studio_export", {
            jobId,
            project: current,
            format: request.format,
            bitrateKbps: request.bitrateKbps,
            normalizeLoudness: request.normalizeLoudness,
            targetLufs: request.targetLufs,
            truePeakDbtp: request.truePeakDbtp,
          });
        } catch (error) {
          exportJobRef.current = null;
          onBusyChange(false);
          const message = String(error);
          setExportState({ status: "error", error: message });
          onToast(`No se pudo exportar: ${message}`);
        }
      },
      [appBusy, onBusyChange, onToast, pausePlayback, stopAudition],
    );

    const cancelExport = useCallback(async () => {
      const jobId = exportJobRef.current;
      if (!jobId) {
        return;
      }
      try {
        await invoke("cancel_encode", { jobId });
      } catch (error) {
        onToast(`No se pudo cancelar la exportación: ${String(error)}`);
      }
    }, [onToast]);

    const openPath = useCallback(
      async (path: string) => {
        try {
          await invoke("open_path", { path });
        } catch (error) {
          onToast(`No se pudo abrir la ruta: ${String(error)}`);
        }
      },
      [onToast],
    );

    useEffect(() => {
      if (!active) {
        pausePlayback();
        stopAudition();
      }
    }, [active, pausePlayback, stopAudition]);

    /** Pone `next` como proyecto abierto y reinicia selección y cachés. */
    const applyProject = useCallback(
      (next: StudioProject) => {
        pausePlayback();
        stopAudition();
        reset(next);
        setNameDraft(next.name);
        setActiveTrackId(next.tracks[0]?.id ?? "");
        setSelectedClipId(null);
        setCurrentTime(0);
        waveformRequestedRef.current.clear();
        setWaveforms({});
        setMissing(new Set());
        setMixError(null);
        setLoudness(null);
      },
      [pausePlayback, reset, stopAudition],
    );

    const projectFile = useProjectFile<StudioProject>({
      kind: "studio",
      active,
      loaded,
      busy: importing || recordOpen || exportState.status === "running",
      project,
      projectRef,
      defaultName: DEFAULT_STUDIO_PROJECT_NAME,
      createDefault: createDefaultStudioProject,
      normalize: normalizeStudioProject,
      apply: applyProject,
      rename: (name) => update((state) => ({ ...state, name })),
      onToast,
    });
    const { begin: beginProjectFile, checkRecovery } = projectFile;

    // La app siempre arranca con un proyecto en blanco en Estudio; los cambios
    // sin guardar de la sesión anterior se ofrecen con un aviso.
    useEffect(() => {
      const next = createDefaultStudioProject();
      applyProject(next);
      beginProjectFile(next, null, false);
      checkRecovery();
      setLoaded(true);
      loadedRef.current = true;
      onCountChange(next.clips.length);
      const pending = pendingPathsRef.current.splice(0);
      if (pending.length > 0) {
        void importPathsRef.current(pending, true);
      }
    }, [applyProject, beginProjectFile, checkRecovery, onCountChange]);

    useEffect(() => {
      if (!loaded) {
        return;
      }
      onCountChange(project.clips.length);
    }, [loaded, onCountChange, project.clips.length]);

    useEffect(() => {
      if (playingRef.current) {
        audioRef.current?.pause();
        playingRef.current = false;
        setPlaying(false);
      }
      setMixError(null);
      setMixPreparing(false);
      setLoudness(null);
    }, [stamp]);

    useEffect(() => {
      if (!active || !loaded || project.clips.length === 0) {
        return;
      }
      if (playingRef.current || startingPlaybackRef.current) {
        return;
      }
      // Renderiza y carga la mezcla en segundo plano tras editar para que
      // reproducir sea instantáneo (solo con la pestaña visible).
      const timer = window.setTimeout(() => {
        if (playingRef.current || startingPlaybackRef.current) {
          return;
        }
        void ensureMix()
          .then((entry) => {
            if (
              !entry ||
              stampRef.current !== entry.stamp ||
              playingRef.current
            ) {
              return;
            }
            return loadMixIntoAudio(entry);
          })
          .catch(() => {
            // El error queda visible en el estado de la mezcla.
          });
      }, 320);
      return () => window.clearTimeout(timer);
    }, [
      active,
      ensureMix,
      loadMixIntoAudio,
      loaded,
      project.clips.length,
      stamp,
    ]);

    useEffect(() => {
      return () => {
        if (blobUrlRef.current) {
          URL.revokeObjectURL(blobUrlRef.current);
          blobUrlRef.current = null;
        }
      };
    }, []);

    useEffect(() => {
      if (!playing) {
        return;
      }
      let frame = 0;
      let lastUpdate = 0;
      const tick = (now: number) => {
        const audio = audioRef.current;
        if (audio) {
          const time = audio.currentTime;
          currentTimeRef.current = time;
          if (now - lastUpdate > 33) {
            lastUpdate = now;
            setCurrentTime(time);
          }
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(frame);
    }, [playing]);

    useEffect(() => {
      if (!loaded) {
        return;
      }
      let disposed = false;
      for (const asset of project.assets) {
        if (waveformRequestedRef.current.has(asset.id)) {
          continue;
        }
        waveformRequestedRef.current.add(asset.id);
        invoke<WaveformData>("generate_audio_waveform", {
          path: asset.path,
          buckets: 800,
        })
          .then((waveform) => {
            if (disposed) {
              return;
            }
            setWaveforms((current) => ({ ...current, [asset.id]: waveform }));
            setMissing((current) => {
              if (!current.has(asset.id)) {
                return current;
              }
              const next = new Set(current);
              next.delete(asset.id);
              return next;
            });
          })
          .catch(() => {
            waveformRequestedRef.current.delete(asset.id);
            if (!disposed) {
              setMissing((current) => {
                if (current.has(asset.id)) {
                  return current;
                }
                const next = new Set(current);
                next.add(asset.id);
                return next;
              });
            }
          });
      }
      return () => {
        disposed = true;
      };
    }, [loaded, missing, project.assets]);

    useEffect(() => {
      if (!loaded) {
        return;
      }
      if (!project.tracks.some((track) => track.id === activeTrackId)) {
        setActiveTrackId(project.tracks[0]?.id ?? "");
      }
      if (selectedClipId && !findStudioClip(project, selectedClipId)) {
        setSelectedClipId(null);
      }
      if (trimClipId && !findStudioClip(project, trimClipId)) {
        setTrimClipId(null);
      }
      if (
        libraryTrimAssetId &&
        !findStudioAsset(project, libraryTrimAssetId)
      ) {
        setLibraryTrimAssetId(null);
      }
    }, [
      activeTrackId,
      libraryTrimAssetId,
      loaded,
      project,
      selectedClipId,
      trimClipId,
    ]);

    useEffect(() => {
      let disposed = false;
      const unlisteners: Array<() => void> = [];
      const setup = async () => {
        try {
          const progressUnlisten = await listen<EncodeProgress>(
            "studio-progress",
            (event) => {
              if (
                !exportJobRef.current ||
                event.payload.jobId !== exportJobRef.current
              ) {
                return;
              }
              setExportState((current) =>
                current.status === "running"
                  ? { ...current, progress: event.payload.percent }
                  : current,
              );
            },
          );
          const doneUnlisten = await listen<DonePayload>(
            "studio-done",
            (event) => {
              if (
                !exportJobRef.current ||
                event.payload.jobId !== exportJobRef.current
              ) {
                return;
              }
              exportJobRef.current = null;
              onBusyChange(false);
              setExportState({
                status: "done",
                outputPath: event.payload.outputPath,
                sizeBytes: event.payload.sizeBytes,
                elapsedSec: event.payload.elapsedSec,
              });
              onToast("Exportación de audio completada.");
            },
          );
          const errorUnlisten = await listen<{
            jobId: string;
            message: string;
          }>("studio-error", (event) => {
            if (
              !exportJobRef.current ||
              event.payload.jobId !== exportJobRef.current
            ) {
              return;
            }
            exportJobRef.current = null;
            onBusyChange(false);
            setExportState({ status: "error", error: event.payload.message });
            onToast("La exportación de audio falló.");
          });
          const cancelledUnlisten = await listen<{ jobId: string }>(
            "studio-cancelled",
            (event) => {
              if (
                !exportJobRef.current ||
                event.payload.jobId !== exportJobRef.current
              ) {
                return;
              }
              exportJobRef.current = null;
              onBusyChange(false);
              setExportState({ status: "cancelled" });
              onToast("Exportación de audio cancelada.");
            },
          );
          if (disposed) {
            progressUnlisten();
            doneUnlisten();
            errorUnlisten();
            cancelledUnlisten();
          } else {
            unlisteners.push(
              progressUnlisten,
              doneUnlisten,
              errorUnlisten,
              cancelledUnlisten,
            );
          }
        } catch {
          // Sin Tauri no hay eventos de exportación.
        }
      };
      void setup();
      return () => {
        disposed = true;
        unlisteners.forEach((unlisten) => unlisten());
      };
    }, [onBusyChange, onToast]);

    useEffect(() => {
      return () => {
        onBusyChange(false);
      };
    }, [onBusyChange]);

    useEffect(() => {
      if (!active) {
        return;
      }
      const onKeyDown = (event: KeyboardEvent) => {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable)
        ) {
          return;
        }
        if (exportState.status === "running") {
          return;
        }
        if (recordOpen || levelDialog || silenceDialog) {
          return;
        }
        const modifier = event.ctrlKey || event.metaKey;
        if (modifier && event.key.toLowerCase() === "z") {
          event.preventDefault();
          pausePlayback();
          if (event.shiftKey) {
            redo();
          } else {
            undo();
          }
          return;
        }
        if (modifier && event.key.toLowerCase() === "y") {
          event.preventDefault();
          pausePlayback();
          redo();
          return;
        }
        if (modifier || event.altKey) {
          return;
        }
        if (event.code === "Space") {
          event.preventDefault();
          togglePlay();
          return;
        }
        if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          removeSelectedClip();
          return;
        }
        if (event.key.toLowerCase() === "s") {
          event.preventDefault();
          splitAtPlayhead();
          return;
        }
        if (event.key === "Home") {
          event.preventDefault();
          goToStart();
        }
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    }, [
      active,
      exportState.status,
      goToStart,
      levelDialog,
      pausePlayback,
      recordOpen,
      redo,
      removeSelectedClip,
      silenceDialog,
      splitAtPlayhead,
      togglePlay,
      undo,
    ]);

    const libraryPanel = (
      <StudioLibrary
        assets={project.assets}
        usageCounts={usageCounts}
        waveforms={waveforms}
        missing={missing}
        importing={importing}
        auditionId={auditionId}
        onPickFiles={() => void pickFiles()}
        onPickFolder={() => void pickFolder()}
        onAddToTrack={addAssetToTrack}
        onTrimAsset={openLibraryTrim}
        onToggleAudition={(assetId) => void toggleAudition(assetId)}
        onRemoveAsset={removeAsset}
        libraryRoot={libraryRoot}
        onAddLibraryPath={addLibraryPath}
        onSaveToLibrary={saveAssetToLibrary}
      />
    );

    const inspectorPanel = (
      <StudioInspector
        project={project}
        activeTrackId={activeTrackId}
        clip={selectedClip}
        asset={selectedAsset}
        track={selectedTrack}
        loudness={loudness}
        measuring={measuring}
        canSplit={canSplit}
        onPlayClip={() => {
          if (selectedClip) {
            playClip(selectedClip);
          }
        }}
        onChangeClip={(patch) => {
          if (selectedClip) {
            updateClip(selectedClip.id, patch);
          }
        }}
        onChangeClipLive={(patch) => {
          if (selectedClip) {
            patchClipLive(selectedClip.id, patch);
          }
        }}
        onSnapshot={snapshot}
        onRemoveClip={removeSelectedClip}
        onSplitAtCursor={splitAtPlayhead}
        onTrimClip={openTrimClip}
        onMoveClipToNewTrack={moveClipToNewTrack}
        onChangeTrack={updateTrack}
        onRenameTrack={(trackId, name) =>
          updateTrack(trackId, { name })
        }
        onAddTrack={addTrack}
        onRemoveTrack={removeTrack}
        onChangeProject={updateProject}
        onChangeMaster={updateMaster}
        onMeasureLoudness={() => void measureLoudness()}
        onOpenLevelDialog={openLevelDialog}
        onOpenSilences={openSilences}
      />
    );

    const leftSlot =
      typeof document !== "undefined"
        ? document.getElementById("vc-studio-left-slot")
        : null;
    const rightSlot =
      typeof document !== "undefined"
        ? document.getElementById("vc-studio-right-slot")
        : null;

    if (!loaded) {
      return (
        <div className="studio-view studio-loading">
          <IconLoader size={28} className="spin" />
          <span>Cargando Estudio…</span>
        </div>
      );
    }

    const exportRunning = exportState.status === "running";

    return (
      <div className={`studio-view ${dragging ? "is-drop-target" : ""}`}>
        <header className="studio-toolbar">
          <div className="studio-title-block">
            <span className="studio-eyebrow">Estudio de audio</span>
            <input
              className="studio-project-name"
              value={nameDraft}
              onChange={(event) => setNameDraft(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
              aria-label="Nombre del proyecto de audio"
            />
            <span className="studio-meta">
              {formatTimecode(duration, 2)} · {project.clips.length}{" "}
              {project.clips.length === 1 ? "clip" : "clips"} ·{" "}
              {project.tracks.length}{" "}
              {project.tracks.length === 1 ? "pista" : "pistas"} ·{" "}
              {(project.sampleRate / 1000).toFixed(1)} kHz
            </span>
          </div>

          <div className="studio-toolbar-actions">
            <ProjectMenu file={projectFile} />
            <button
              type="button"
              className="icon-button"
              onClick={() => {
                pausePlayback();
                undo();
              }}
              disabled={!canUndo || exportRunning}
              title="Deshacer (Ctrl+Z)"
              aria-label="Deshacer"
            >
              <IconUndo size={15} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => {
                pausePlayback();
                redo();
              }}
              disabled={!canRedo || exportRunning}
              title="Rehacer (Ctrl+Y)"
              aria-label="Rehacer"
            >
              <IconRedo size={15} />
            </button>
            <button
              type="button"
              className="secondary-button compact studio-send-button"
              onClick={openSendDialog}
              disabled={project.clips.length === 0 || appBusy}
              title={
                appBusy
                  ? "Hay otra codificación en curso"
                  : "Enviar el audio de Estudio al Editor como pista combinada o separada"
              }
            >
              <IconArrowRight size={13} /> Enviar al Editor
            </button>
            <button
              type="button"
              className="primary-button small"
              onClick={openExport}
              disabled={project.clips.length === 0 || appBusy}
              title={
                appBusy
                  ? "Hay otra codificación en curso"
                  : "Exportar la mezcla de audio"
              }
            >
              <IconUpload size={14} /> Exportar
            </button>
          </div>
        </header>

        <ProjectRecoveryBanner file={projectFile} />
        <ProjectDialogs file={projectFile} />

        <StudioTimeline
          project={project}
          selectedClipId={selectedClipId}
          activeTrackId={activeTrackId}
          currentTime={currentTime}
          playing={playing}
          duration={duration}
          pxPerSec={pxPerSec}
          waveforms={waveforms}
          missing={missing}
          mixPreparing={mixPreparing}
          mixError={mixError}
          canSplit={canSplit}
          onSelectClip={selectClip}
          onSelectTrack={setActiveTrackId}
          onSeek={seekTo}
          onTogglePlay={togglePlay}
          onGoToStart={goToStart}
          onOpenRecord={() => {
            if (appBusy || exportRunning) {
              onToast("Hay otra operación en curso. Espera a que termine.");
              return;
            }
            pausePlayback();
            stopAudition();
            setRecordOpen(true);
          }}
          onZoomChange={setPxPerSec}
          onMoveClipLive={(clipId, patch) => patchClipLive(clipId, patch)}
          onChangeTrack={updateTrack}
          onAddTrack={addTrack}
          onTrimClipLive={(clipId, patch) => patchClipLive(clipId, patch)}
          onFadeClipLive={(clipId, patch) => patchClipLive(clipId, patch)}
          onClipEditStart={snapshot}
          onSplit={splitAtPlayhead}
          onDelete={removeSelectedClip}
          onToggleSelectedMute={toggleSelectedMute}
        />

        <audio
          ref={audioRef}
          preload="auto"
          className="studio-hidden-audio"
          onEnded={handleMixEnded}
          onError={handleMixError}
        />
        <audio
          ref={auditionRef}
          preload="auto"
          className="studio-hidden-audio"
          onEnded={() => {
            auditionIdRef.current = null;
            setAuditionId(null);
          }}
        />

        {!leftSlot && libraryPanel}
        {!rightSlot && inspectorPanel}
        {leftSlot && createPortal(libraryPanel, leftSlot)}
        {rightSlot && createPortal(inspectorPanel, rightSlot)}

        {exportOpen && (
          <StudioExportDialog
            project={project}
            outputDir={outputDir}
            appBusy={appBusy}
            exportState={exportState}
            onStart={(request) => void startExport(request)}
            onCancel={() => void cancelExport()}
            onClose={closeExport}
            onOpenPath={(path) => void openPath(path)}
          />
        )}

        {sendOpen && (
          <StudioSendDialog
            project={project}
            sending={sending}
            error={sendError}
            onSend={(mode) => void sendToEditor(mode)}
            onClose={() => {
              if (!sendingRef.current) {
                setSendOpen(false);
              }
            }}
          />
        )}

        {levelDialog && (
          <StudioLevelDialog
            project={project}
            initialClipId={levelDialog.clipId}
            onApply={applyLevelUpdates}
            onClose={() => setLevelDialog(null)}
          />
        )}

        {silenceDialog && (
          <StudioSilenceDialog
            project={project}
            clipId={silenceDialog.clipId}
            trackId={silenceDialog.trackId}
            initialScope={silenceDialog.initialScope}
            onApply={applySilenceResult}
            onClose={() => setSilenceDialog(null)}
          />
        )}

        {recordOpen && (
          <StudioRecordDialog
            onRecorded={handleRecorded}
            onActiveChange={handleRecordingActive}
            onClose={() => setRecordOpen(false)}
          />
        )}

        {trimClip && trimAsset && (
          <TrimModal
            kind="audio"
            path={trimAsset.path}
            title={trimAsset.name}
            durationSec={trimAsset.durationSec}
            maxDurationSec={null}
            initialTrim={{
              startSec: trimClip.trimStartSec,
              endSec: trimClip.trimEndSec,
            }}
            onApply={applyTrimRange}
            onClose={() => setTrimClipId(null)}
            onOpenExternal={() => void openPath(trimAsset.path)}
          />
        )}

        {libraryTrimAsset && (
          <TrimModal
            kind="audio"
            path={libraryTrimAsset.path}
            title={libraryTrimAsset.name}
            durationSec={libraryTrimAsset.durationSec}
            maxDurationSec={null}
            initialTrim={null}
            destination={{
              tracks: project.tracks.map((track) => ({
                id: track.id,
                label: `${track.name}${
                  track.muted ? " (silenciada)" : ""
                }${track.solo ? " · solo" : ""}`,
              })),
              initialTrackId: activeTrackId,
              initialPlacement: "cursor",
              cursorSec: currentTime,
              onApply: (range, trackId, placement) =>
                applyLibraryTrim(libraryTrimAsset.id, range, trackId, placement),
            }}
            onClose={() => setLibraryTrimAssetId(null)}
            onOpenExternal={() => void openPath(libraryTrimAsset.path)}
          />
        )}
      </div>
    );
  },
);

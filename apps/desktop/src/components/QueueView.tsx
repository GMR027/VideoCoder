import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  ArchiveCodec,
  DonePayload,
  EncodeErrorPayload,
  EncodeNotePayload,
  EncodeProgress,
  EncoderCatalog,
  FillMode,
  MediaInfo,
  Orientation,
  Preset,
  QueueItem,
  QueueState,
  QueueStatus,
  QualityChoice,
  Settings,
  StabilizationAnalysis,
  StabilizationSettings,
  VoiceLevelAnalysis,
  VoiceLevelPreset,
} from "../types";
import {
  dirName,
  fileName,
  formatBytes,
  formatDuration,
  formatTimecode,
  newJobId,
  orientationShort,
  platformColor,
} from "../lib/format";
import {
  IconCheck,
  IconCheckCircle,
  IconEdit,
  IconFilm,
  IconFolder,
  IconLoader,
  IconPause,
  IconPlay,
  IconRefresh,
  IconScissors,
  IconTrash,
  IconUpload,
  IconWarning,
  IconX,
} from "./Icons";
import { TrimModal } from "./TrimModal";
import { ArchiveCodecPicker } from "./QualityPicker";
import { VmafPanel } from "./VmafPanel";
import { UploadValidationDialog } from "./UploadValidationDialog";
import { VideoPreview } from "./VideoPreview";
import { QueueItemDialog } from "./QueueItemDialog";
import { useToolsStatus } from "../lib/tools";
import { DEFAULT_CROP_FOCUS } from "../lib/crop";
import { resolveItemOrientation, queueQualityLabel } from "../lib/queue";
import { orientedSize } from "../lib/format";
import { StabilizationControls } from "./StabilizationControls";
import {
  defaultStabilization,
  isStabilizationActive,
  normalizeStabilization,
  stabilizationPresetLabel,
  stabilizationSummary,
} from "../lib/stabilization";

export interface QueueViewHandle {
  addPaths: (paths: string[]) => void;
}

type Props = {
  presets: Preset[];
  catalog: EncoderCatalog | null;
  settings: Settings | null;
  appBusy: boolean;
  dragging: boolean;
  onBusyChange: (busy: boolean) => void;
  onCountChange: (count: number) => void;
  onOpenFolder: (path: string) => void;
  onOpenFile: (path: string) => void;
  onEdit: (path: string) => void;
  onOpenSettings: () => void;
  setToast: (message: string) => void;
};

const MAX_PARALLEL_JOBS = 2;

export const QueueView = forwardRef<QueueViewHandle, Props>(function QueueView(
  {
    presets,
    catalog,
    settings,
    appBusy,
    dragging,
    onBusyChange,
    onCountChange,
    onOpenFolder,
    onOpenFile,
    onEdit,
    onOpenSettings,
    setToast,
  },
  ref,
) {
  const { rnnoiseInstalled } = useToolsStatus();
  const [items, setItems] = useState<QueueItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [paused, setPaused] = useState(true);
  const [active, setActive] = useState(false);
  const [running, setRunning] = useState(false);
  const [destination, setDestination] = useState<string>("youtube-1080p");
  const [quality, setQuality] = useState<QualityChoice>("max");
  const [archiveCodec, setArchiveCodec] = useState<ArchiveCodec>("av1");
  const archiving = quality === "archive";
  const av1Available =
    !catalog ||
    catalog.encoders.some(
      (encoder) => encoder.available && encoder.codec === "av1",
    );
  const effectiveArchiveCodec: ArchiveCodec = av1Available
    ? archiveCodec
    : "hevc";
  const targetPresetId = archiving
    ? `archive-${effectiveArchiveCodec}`
    : destination;
  const [voiceLeveling, setVoiceLeveling] = useState<VoiceLevelPreset>(
    settings?.voiceLeveling ?? "off",
  );
  const [voiceDenoise, setVoiceDenoise] = useState(
    settings?.voiceDenoise ?? false,
  );
  const [stabilization, setStabilization] = useState<StabilizationSettings>(
    normalizeStabilization(settings?.stabilization ?? defaultStabilization()),
  );
  const [orientationMode, setOrientationMode] = useState<"auto" | Orientation>(
    "auto",
  );
  const [fill, setFill] = useState<FillMode>("blur");
  const [trimTarget, setTrimTarget] = useState<QueueItem | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<QueueItem | null>(null);
  const [preview, setPreview] = useState<{
    path: string;
    title: string;
  } | null>(null);
  const [uploadTarget, setUploadTarget] = useState<{
    path: string;
    label: string;
  } | null>(null);
  const [adding, setAdding] = useState(false);

  const itemsRef = useRef<QueueItem[]>([]);
  const pausedRef = useRef(true);
  const activeRef = useRef(false);
  /** Trabajos en marcha: jobId → itemId. */
  const activeJobsRef = useRef<Map<string, string>>(new Map());
  const startItemRef = useRef<(item: QueueItem) => void>(() => {});
  const settingsDefaultsRef = useRef<{
    voiceLeveling: VoiceLevelPreset;
    voiceDenoise: boolean;
    stabilizationKey: string;
  } | null>(null);

  const socialPresets = useMemo(
    () => presets.filter((preset) => preset.kind === "social"),
    [presets],
  );

  const setActiveBoth = useCallback((value: boolean) => {
    activeRef.current = value;
    setActive(value);
  }, []);

  const setPausedBoth = useCallback((value: boolean) => {
    pausedRef.current = value;
    setPaused(value);
  }, []);

  const updateItem = useCallback((id: string, patch: Partial<QueueItem>) => {
    const next = itemsRef.current.map((item) =>
      item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item,
    );
    itemsRef.current = next;
    setItems(next);
  }, []);

  const persist = useCallback(
    async (nextItems: QueueItem[], nextPaused: boolean) => {
      try {
        const payload: QueueState = {
          version: 1,
          items: nextItems.map((item) => ({ ...item, progress: null })),
          paused: nextPaused,
          updatedAt: Date.now(),
        };
        await invoke("queue_save", { state: JSON.stringify(payload) });
      } catch (error) {
        setToast(`No se pudo guardar el lote: ${String(error)}`);
      }
    },
    [setToast],
  );

  const processNext = useCallback(() => {
    if (!activeRef.current || pausedRef.current) {
      setActiveBoth(false);
      return;
    }

    // Hasta dos trabajos a la vez: el backend reparte GPU y CPU y espera si
    // ambos necesitan el mismo recurso.
    while (activeJobsRef.current.size < MAX_PARALLEL_JOBS) {
      const next = itemsRef.current.find((item) => item.status === "pending");
      if (!next) {
        if (activeJobsRef.current.size === 0) {
          setActiveBoth(false);
          setPausedBoth(false);
        }
        return;
      }
      startItemRef.current(next);
    }
  }, [setActiveBoth, setPausedBoth]);

  const startItem = useCallback(
    async (item: QueueItem) => {
      updateItem(item.id, {
        status: "encoding",
        progress: null,
        error: undefined,
        note: undefined,
      });
      void persist(itemsRef.current, pausedRef.current);

      const jobId = newJobId();
      activeJobsRef.current.set(jobId, item.id);
      setRunning(true);

      try {
        await invoke("start_encode", {
          jobId,
          input: item.inputPath,
          presetId: item.presetId,
          quality: item.quality,
          fill: item.fill ?? "blur",
          orientation: resolveItemOrientation(item),
          trim: item.trim ?? null,
          cropFocus: item.cropFocus ?? null,
          encoderOverride: null,
          voiceLeveling: item.voiceLeveling ?? "off",
          voiceDenoise: item.voiceDenoise ?? settings?.voiceDenoise ?? false,
          stabilization: normalizeStabilization(
            item.stabilization ?? stabilization,
          ),
        });

        if (!activeRef.current) {
          try {
            await invoke("cancel_encode", { jobId });
          } catch {
            // El trabajo ya pudo haber terminado.
          }
        }
      } catch (error) {
        updateItem(item.id, { status: "error", error: String(error) });
        activeJobsRef.current.delete(jobId);
        setRunning(activeJobsRef.current.size > 0);
        void persist(itemsRef.current, pausedRef.current);
        processNext();
      }
    },
    [updateItem, persist, processNext, settings?.voiceDenoise, stabilization],
  );

  useEffect(() => {
    startItemRef.current = (item) => {
      void startItem(item);
    };
  }, [startItem]);

  useEffect(() => {
    let disposed = false;

    (async () => {
      try {
        const raw = await invoke<string | null>("queue_load");
        if (disposed) {
          return;
        }

        if (raw) {
          const parsed = JSON.parse(raw) as QueueState;
          if (parsed.version === 1 && Array.isArray(parsed.items)) {
            const restored = parsed.items.map((item) => ({
              ...item,
              progress: null,
              voiceLeveling: item.voiceLeveling ?? "off",
              voiceDenoise:
                item.voiceDenoise ?? settings?.voiceDenoise ?? false,
              stabilization: normalizeStabilization(
                item.stabilization ??
                  settings?.stabilization ??
                  defaultStabilization(),
              ),
              fill: item.fill ?? "blur",
              cropFocus: item.cropFocus ?? null,
              status:
                item.status === "encoding"
                  ? ("interrupted" as const)
                  : item.status,
              updatedAt: item.updatedAt ?? Date.now(),
            }));
            itemsRef.current = restored;
            setItems(restored);
            const hasPending = restored.some(
              (item) =>
                item.status === "pending" || item.status === "interrupted",
            );
            setPausedBoth(hasPending);
          }
        }
      } catch (error) {
        setToast(`No se pudo cargar el lote: ${String(error)}`);
      } finally {
        if (!disposed) {
          setLoaded(true);
        }
      }
    })();

    return () => {
      disposed = true;
    };
  }, [setPausedBoth, setToast]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    (async () => {
      try {
        const progressUnlisten = await listen<EncodeProgress>(
          "encode-progress",
          (event) => {
            const itemId = activeJobsRef.current.get(event.payload.jobId);
            if (!itemId) {
              return;
            }
            const activeJob = { jobId: event.payload.jobId, itemId };
            updateItem(activeJob.itemId, { progress: event.payload });
          },
        );

        const doneUnlisten = await listen<DonePayload>(
          "encode-done",
          (event) => {
            const itemId = activeJobsRef.current.get(event.payload.jobId);
            if (!itemId) {
              return;
            }
            const activeJob = { jobId: event.payload.jobId, itemId };

            updateItem(activeJob.itemId, {
              status: "done",
              outputPath: event.payload.outputPath,
              sizeBytes: event.payload.sizeBytes,
              elapsedSec: event.payload.elapsedSec,
              progress: null,
            });
            activeJobsRef.current.delete(activeJob.jobId);
            setRunning(activeJobsRef.current.size > 0);
            void persist(itemsRef.current, pausedRef.current);
            processNext();
          },
        );

        const errorUnlisten = await listen<EncodeErrorPayload>(
          "encode-error",
          (event) => {
            const itemId = activeJobsRef.current.get(event.payload.jobId);
            if (!itemId) {
              return;
            }
            const activeJob = { jobId: event.payload.jobId, itemId };

            updateItem(activeJob.itemId, {
              status: "error",
              error: event.payload.message,
              progress: null,
              note: undefined,
            });
            activeJobsRef.current.delete(activeJob.jobId);
            setRunning(activeJobsRef.current.size > 0);
            void persist(itemsRef.current, pausedRef.current);
            processNext();
          },
        );

        const cancelledUnlisten = await listen<{ jobId: string }>(
          "encode-cancelled",
          (event) => {
            const itemId = activeJobsRef.current.get(event.payload.jobId);
            if (!itemId) {
              return;
            }
            const activeJob = { jobId: event.payload.jobId, itemId };

            updateItem(activeJob.itemId, {
              status: "cancelled",
              progress: null,
            });
            activeJobsRef.current.delete(activeJob.jobId);
            setRunning(activeJobsRef.current.size > 0);
            setActiveBoth(false);
            setPausedBoth(true);
            void persist(itemsRef.current, true);
          },
        );

        const noteUnlisten = await listen<EncodeNotePayload>(
          "encode-note",
          (event) => {
            const itemId = activeJobsRef.current.get(event.payload.jobId);
            if (!itemId) {
              return;
            }
            const activeJob = { jobId: event.payload.jobId, itemId };
            updateItem(activeJob.itemId, { note: event.payload.message });
            void persist(itemsRef.current, pausedRef.current);
          },
        );

        if (disposed) {
          progressUnlisten();
          doneUnlisten();
          errorUnlisten();
          cancelledUnlisten();
          noteUnlisten();
        } else {
          unlisteners.push(
            progressUnlisten,
            doneUnlisten,
            errorUnlisten,
            cancelledUnlisten,
            noteUnlisten,
          );
        }
      } catch {
        // Sin Tauri no hay eventos de cola.
      }
    })();

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [
    updateItem,
    persist,
    processNext,
    setActiveBoth,
    setPausedBoth,
  ]);

  const pendingCount = items.filter(
    (item) =>
      item.status === "pending" ||
      item.status === "encoding" ||
      item.status === "interrupted",
  ).length;
  const doneCount = items.filter((item) => item.status === "done").length;
  const errorCount = items.filter((item) => item.status === "error").length;
  const cancelledCount = items.filter(
    (item) => item.status === "cancelled",
  ).length;
  const interruptedCount = items.filter(
    (item) => item.status === "interrupted",
  ).length;
  const overallPercent =
    items.length > 0 ? Math.round((doneCount / items.length) * 100) : 0;

  useEffect(() => {
    onCountChange(pendingCount);
  }, [pendingCount, onCountChange]);

  useEffect(() => {
    onBusyChange(active);
  }, [active, onBusyChange]);

  const addPaths = useCallback(
    async (paths: string[]) => {
      if (adding) {
        setToast("Ya se están analizando videos.");
        return;
      }
      if (!loaded) {
        setToast("El lote se está cargando.");
        return;
      }
      const preset = presets.find((entry) => entry.id === targetPresetId);
      if (!preset) {
        setToast("Elige un destino para el lote.");
        return;
      }

      setAdding(true);
      const newItems: QueueItem[] = [];
      let skipped = 0;

      try {
        for (const path of [...new Set(paths)]) {
          let info: MediaInfo;
          try {
            info = await invoke<MediaInfo>("probe_media", { path });
          } catch (error) {
            skipped += 1;
            setToast(`No se pudo analizar ${fileName(path)}: ${String(error)}`);
            continue;
          }

          if (info.sourceNote) {
            setToast(info.sourceNote);
          }
          // Si se abrió un proxy de cámara, `info.path` es el original.
          const source = info.path;
          const duplicate = itemsRef.current.some(
            (item) =>
              item.inputPath === source && item.presetId === preset.id,
          );
          if (duplicate) {
            skipped += 1;
            continue;
          }

          const now = Date.now();
          const orientation =
            orientationMode === "auto"
              ? info.displayHeight > info.displayWidth
                ? "vertical"
                : "horizontal"
              : orientationMode;
          newItems.push({
            id: newJobId(),
            inputPath: source,
            inputName: fileName(source),
            presetId: preset.id,
            presetLabel: preset.label,
            platform: preset.platform,
            quality: quality === "archive" ? "max" : quality,
            fill: quality === "archive" ? "blur" : fill,
            cropFocus:
              quality === "archive" || fill !== "fill"
                ? null
                : DEFAULT_CROP_FOCUS,
            orientation,
            voiceLeveling,
            voiceDenoise,
            stabilization,
            status: "pending",
            progress: null,
            width: info.displayWidth,
            height: info.displayHeight,
            durationSec: info.durationSec,
            isHdr: info.isHdr,
            hdrFormat: info.hdr?.format,
            createdAt: now,
            updatedAt: now,
          });
        }

        if (newItems.length > 0) {
          const next = [...itemsRef.current, ...newItems];
          itemsRef.current = next;
          setItems(next);
          await persist(next, pausedRef.current);
          setToast(
            `${newItems.length} trabajo${
              newItems.length === 1 ? "" : "s"
            } añadido${newItems.length === 1 ? "" : "s"}${
              skipped > 0
                ? `; ${skipped} omitido${skipped === 1 ? "" : "s"}`
                : ""
            }.`,
          );
        } else if (skipped > 0) {
          setToast("No se añadieron trabajos nuevos (duplicados o errores).");
        }
      } finally {
        setAdding(false);
      }
    },
    [
      adding,
      targetPresetId,
      loaded,
      orientationMode,
      persist,
      presets,
      quality,
      fill,
      setToast,
      stabilization,
      voiceLeveling,
      voiceDenoise,
    ],
  );

  useEffect(() => {
    if (settings?.voiceLeveling) {
      setVoiceLeveling(settings.voiceLeveling);
    }
  }, [settings?.voiceLeveling]);

  useEffect(() => {
    if (typeof settings?.voiceDenoise === "boolean") {
      setVoiceDenoise(settings.voiceDenoise);
    }
  }, [settings?.voiceDenoise]);

  useEffect(() => {
    if (settings?.stabilization) {
      setStabilization((current) =>
        isStabilizationActive(current)
          ? current
          : normalizeStabilization(settings.stabilization),
      );
    }
  }, [settings?.stabilization]);

  useEffect(() => {
    if (!settings) {
      return;
    }
    const nextVoiceLeveling = settings.voiceLeveling ?? "off";
    const nextVoiceDenoise = settings.voiceDenoise ?? false;
    const nextStabilization = normalizeStabilization(
      settings.stabilization ?? defaultStabilization(),
    );
    const nextKey = JSON.stringify(nextStabilization);
    const previous = settingsDefaultsRef.current;
    settingsDefaultsRef.current = {
      voiceLeveling: nextVoiceLeveling,
      voiceDenoise: nextVoiceDenoise,
      stabilizationKey: nextKey,
    };
    if (!previous) {
      return;
    }
    const voiceChanged = previous.voiceLeveling !== nextVoiceLeveling;
    const denoiseChanged = previous.voiceDenoise !== nextVoiceDenoise;
    const stabilizationChanged = previous.stabilizationKey !== nextKey;
    if (!voiceChanged && !denoiseChanged && !stabilizationChanged) {
      return;
    }
    if (stabilizationChanged) {
      setStabilization(nextStabilization);
    }
    const next = itemsRef.current.map((item) => {
      if (item.status !== "pending" && item.status !== "interrupted") {
        return item;
      }
      const patch: Partial<QueueItem> = {};
      if (
        voiceChanged &&
        (item.voiceLeveling ?? "off") !== nextVoiceLeveling
      ) {
        patch.voiceLeveling = nextVoiceLeveling;
      }
      if (
        denoiseChanged &&
        (item.voiceDenoise ?? false) !== nextVoiceDenoise
      ) {
        patch.voiceDenoise = nextVoiceDenoise;
      }
      if (stabilizationChanged) {
        patch.stabilization = nextStabilization;
      }
      if (Object.keys(patch).length === 0) {
        return item;
      }
      return { ...item, ...patch, updatedAt: Date.now() };
    });
    const changed = next.some((item, index) => item !== itemsRef.current[index]);
    if (changed) {
      itemsRef.current = next;
      setItems(next);
      void persist(next, pausedRef.current);
    }
  }, [settings, persist]);

  const applyStabilization = useCallback(
    (value: StabilizationSettings) => {
      const nextValue = normalizeStabilization(value);
      setStabilization(nextValue);
      const next = itemsRef.current.map((item) =>
        item.status === "pending" || item.status === "interrupted"
          ? { ...item, stabilization: nextValue, updatedAt: Date.now() }
          : item,
      );
      itemsRef.current = next;
      setItems(next);
      void persist(next, pausedRef.current);
    },
    [persist],
  );

  const applyVoiceLeveling = useCallback(
    (value: VoiceLevelPreset) => {
      setVoiceLeveling(value);
      const next = itemsRef.current.map((item) =>
        item.status === "pending" || item.status === "interrupted"
          ? { ...item, voiceLeveling: value, updatedAt: Date.now() }
          : item,
      );
      itemsRef.current = next;
      setItems(next);
      void persist(next, pausedRef.current);
    },
    [persist],
  );

  const applyVoiceDenoise = useCallback(
    (value: boolean) => {
      setVoiceDenoise(value);
      const next = itemsRef.current.map((item) =>
        item.status === "pending" || item.status === "interrupted"
          ? { ...item, voiceDenoise: value, updatedAt: Date.now() }
          : item,
      );
      itemsRef.current = next;
      setItems(next);
      void persist(next, pausedRef.current);
    },
    [persist],
  );

  const analyzeVoices = useCallback(async () => {
    if (adding) {
      return;
    }
    const pending = itemsRef.current.filter(
      (item) => item.status === "pending" || item.status === "interrupted",
    );
    if (pending.length === 0) {
      setToast("Añade videos al lote para analizar la voz.");
      return;
    }

    setAdding(true);
    let analyzed = 0;
    for (const item of pending) {
      try {
        const startSec = item.trim?.startSec ?? 0;
        const durationSec = item.trim
          ? item.trim.endSec - item.trim.startSec
          : (item.durationSec ?? 0);
        const analysis = await invoke<VoiceLevelAnalysis>("analyze_voice_level", {
          path: item.inputPath,
          startSec,
          durationSec,
        });
        updateItem(item.id, { voiceAnalysis: analysis });
        analyzed += 1;
      } catch (error) {
        setToast(`No se pudo analizar ${item.inputName}: ${String(error)}`);
      }
    }
    await persist(itemsRef.current, pausedRef.current);
    setAdding(false);
    setToast(
      `Analizados ${analyzed} video${analyzed === 1 ? "" : "s"}. Revisa la recomendación por fila.`,
    );
  }, [adding, persist, setToast, updateItem]);

  const analyzeStabilization = useCallback(async () => {
    if (adding) {
      return;
    }
    if (!catalog?.hasVidstab) {
      setToast(
        "Este FFmpeg no incluye vidstab; no se puede analizar la vibración.",
      );
      return;
    }
    const pending = itemsRef.current.filter(
      (item) => item.status === "pending" || item.status === "interrupted",
    );
    if (pending.length === 0) {
      setToast("Añade videos al lote para analizar la vibración.");
      return;
    }

    setAdding(true);
    let analyzed = 0;
    for (const item of pending) {
      try {
        const startSec = item.trim?.startSec ?? 0;
        const durationSec =
          item.trim
            ? item.trim.endSec - item.trim.startSec
            : (item.durationSec ?? 0);
        if (!(durationSec > 0)) {
          continue;
        }
        const analysis = await invoke<StabilizationAnalysis>(
          "analyze_stabilization",
          {
            path: item.inputPath,
            startSec,
            durationSec,
          },
        );
        updateItem(item.id, { stabilizationAnalysis: analysis });
        analyzed += 1;
      } catch (error) {
        setToast(
          `No se pudo analizar la vibración de ${item.inputName}: ${String(error)}`,
        );
      }
    }
    await persist(itemsRef.current, pausedRef.current);
    setAdding(false);
    setToast(
      `Analizados ${analyzed} video${analyzed === 1 ? "" : "s"}. Revisa la recomendación de estabilización por fila.`,
    );
  }, [adding, catalog, persist, setToast, updateItem]);

  const pickFiles = useCallback(async () => {
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        title: "Elegir videos",
        filters: [
          {
            name: "Video",
            extensions: ["mp4", "mov", "mkv", "webm", "avi", "m4v", "ts"],
          },
        ],
      });
      const paths = Array.isArray(selected)
        ? selected
        : selected
          ? [selected]
          : [];
      if (paths.length > 0) {
        await addPaths(paths);
      }
    } catch (error) {
      setToast(`No se pudo abrir el selector: ${String(error)}`);
    }
  }, [addPaths, setToast]);

  useImperativeHandle(
    ref,
    () => ({
      addPaths: (paths) => {
        void addPaths(paths);
      },
    }),
    [addPaths],
  );

  const resume = useCallback(() => {
    if (appBusy) {
      setToast("Hay una codificación individual en curso.");
      return;
    }
    if (!catalog) {
      setToast("Todavía se está detectando el hardware.");
      return;
    }

    const nextItems = itemsRef.current.map((item) =>
      item.status === "interrupted"
        ? { ...item, status: "pending" as const, progress: null }
        : item,
    );
    const hasPending = nextItems.some((item) => item.status === "pending");
    if (!hasPending) {
      setToast("No hay trabajos pendientes.");
      setPausedBoth(false);
      return;
    }

    itemsRef.current = nextItems;
    setItems(nextItems);
    setPausedBoth(false);
    setActiveBoth(true);
    void persist(nextItems, false);
    processNext();
  }, [
    appBusy,
    catalog,
    processNext,
    persist,
    setActiveBoth,
    setPausedBoth,
    setToast,
  ]);

  const pause = useCallback(() => {
    setPausedBoth(true);
    if (!running) {
      setActiveBoth(false);
    }
    void persist(itemsRef.current, true);
  }, [persist, running, setActiveBoth, setPausedBoth]);

  const cancelCurrent = useCallback(async () => {
    setPausedBoth(true);
    const jobIds = [...activeJobsRef.current.keys()];
    if (jobIds.length === 0) {
      setActiveBoth(false);
      return;
    }
    for (const jobId of jobIds) {
      try {
        await invoke("cancel_encode", { jobId });
      } catch (error) {
        setToast(`No se pudo cancelar: ${String(error)}`);
      }
    }
  }, [setActiveBoth, setPausedBoth, setToast]);

  const cancelAll = useCallback(async () => {
    for (const jobId of activeJobsRef.current.keys()) {
      try {
        await invoke("cancel_encode", { jobId });
      } catch {
        // El proceso pudo haber terminado.
      }
    }

    activeJobsRef.current.clear();
    setRunning(false);
    setActiveBoth(false);
    setPausedBoth(false);

    const next = itemsRef.current.map((item) =>
      item.status === "pending" ||
      item.status === "encoding" ||
      item.status === "interrupted"
        ? { ...item, status: "cancelled" as const, progress: null }
        : item,
    );
    itemsRef.current = next;
    setItems(next);
    void persist(next, false);
  }, [persist, setActiveBoth, setPausedBoth]);

  const retryItem = useCallback(
    (id: string) => {
      updateItem(id, { status: "pending", error: undefined, progress: null });
      void persist(itemsRef.current, pausedRef.current);
      if (activeRef.current && !pausedRef.current) {
        processNext();
      }
    },
    [persist, processNext, updateItem],
  );

  const retryFailed = useCallback(() => {
    const next = itemsRef.current.map((item) =>
      item.status === "error" || item.status === "interrupted"
        ? { ...item, status: "pending" as const, error: undefined, progress: null }
        : item,
    );
    itemsRef.current = next;
    setItems(next);
    void persist(next, pausedRef.current);
    if (activeRef.current && !pausedRef.current) {
      processNext();
    }
  }, [persist, processNext]);

  const clearCompleted = useCallback(() => {
    const next = itemsRef.current.filter(
      (item) => item.status !== "done" && item.status !== "cancelled",
    );
    itemsRef.current = next;
    setItems(next);
    void persist(next, pausedRef.current);
  }, [persist]);

  const removeItem = useCallback(
    (id: string) => {
      const item = itemsRef.current.find((entry) => entry.id === id);
      if (!item || item.status === "encoding") {
        return;
      }
      const next = itemsRef.current.filter((entry) => entry.id !== id);
      itemsRef.current = next;
      setItems(next);
      void persist(next, pausedRef.current);
    },
    [persist],
  );

  const hasPending = pendingCount > 0;
  const canResume =
    !appBusy && Boolean(catalog) && hasPending && !active && !adding;
  const canPause = active && !paused;
  const canCancelCurrent = running;
  const canCancelAll =
    pendingCount > 0 || running;
  const canRetryFailed = errorCount + interruptedCount > 0;
  const canClear = doneCount + cancelledCount > 0;
  const outputDir = settings?.outputDir ?? "";
  const trimPreset = trimTarget
    ? presets.find((preset) => preset.id === trimTarget.presetId)
    : null;
  const trimMax = trimPreset?.limits.trimToLimit
    ? trimPreset.limits.maxDurationSec
    : null;

  return (
    <main className="workspace queue-workspace">
      <section className="column column-left">
        <section className="panel">
          <div className="panel-title-row">
            <h2>Añadir videos</h2>
            <span className="panel-hint">Lote</span>
          </div>

          <button
            type="button"
            className={`queue-drop ${dragging ? "is-dragging" : ""}`}
            onClick={() => void pickFiles()}
            disabled={!loaded || adding || presets.length === 0}
          >
            <span className="queue-drop-icon">
              {adding ? (
                <IconLoader className="spin" size={22} />
              ) : (
                <IconUpload size={22} />
              )}
            </span>
            <span className="queue-drop-title">
              {adding ? "Analizando videos…" : "Añadir varios videos"}
            </span>
            <span className="queue-drop-sub">
              Arrastra archivos aquí o haz clic para explorar
            </span>
          </button>

          <div className="queue-section">
            <div className="queue-section-head">
              <span>Destino</span>
              <span className="panel-hint">
                {archiving
                  ? "Archivo no usa red de destino"
                  : "Un trabajo por video"}
              </span>
            </div>
            <div className="queue-destinations">
              {socialPresets.map((preset) => {
                const selected = !archiving && destination === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`queue-dest ${selected ? "is-selected" : ""}`}
                    style={
                      {
                        "--platform": platformColor(preset.platform),
                      } as CSSProperties
                    }
                    onClick={() => setDestination(preset.id)}
                    disabled={archiving}
                    aria-pressed={selected}
                  >
                    <span className="preset-dot" />
                    <span>{preset.label}</span>
                    {selected && <IconCheck size={12} />}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="queue-section">
            <div className="queue-section-head">
              <span>Formato</span>
              <span className="panel-hint">16:9 / 9:16</span>
            </div>
            <div className="segmented">
              <button
                type="button"
                className={orientationMode === "auto" ? "is-active" : ""}
                onClick={() => setOrientationMode("auto")}
                disabled={archiving}
              >
                Auto
              </button>
              <button
                type="button"
                className={orientationMode === "horizontal" ? "is-active" : ""}
                onClick={() => setOrientationMode("horizontal")}
                disabled={archiving}
              >
                Horizontal
              </button>
              <button
                type="button"
                className={orientationMode === "vertical" ? "is-active" : ""}
                onClick={() => setOrientationMode("vertical")}
                disabled={archiving}
              >
                Vertical
              </button>
            </div>
          </div>

          <div className="queue-section">
            <div className="queue-section-head">
              <span>Encuadre</span>
              <span className="panel-hint">Si cambia la proporción</span>
            </div>
            <div className="segmented">
              <button
                type="button"
                className={fill === "blur" ? "is-active" : ""}
                onClick={() => setFill("blur")}
                disabled={archiving}
              >
                Difuminar
              </button>
              <button
                type="button"
                className={fill === "fill" ? "is-active" : ""}
                onClick={() => setFill("fill")}
                disabled={archiving}
              >
                Recortar
              </button>
              <button
                type="button"
                className={fill === "fit" ? "is-active" : ""}
                onClick={() => setFill("fit")}
                disabled={archiving}
              >
                Barras
              </button>
            </div>
            <p className="queue-hint">
              Se aplica al añadir videos. En Recortar puedes ajustar la sección
              de cada fila con el botón de editar.
            </p>
          </div>

          <div className="queue-section">
            <div className="queue-section-head">
              <span>Calidad</span>
            </div>
            <div className="segmented">
              <button
                type="button"
                className={quality === "max" ? "is-active" : ""}
                onClick={() => setQuality("max")}
              >
                Máxima
              </button>
              <button
                type="button"
                className={quality === "ultra" ? "is-active" : ""}
                onClick={() => setQuality("ultra")}
              >
                Nitidez
              </button>
              <button
                type="button"
                className={quality === "balanced" ? "is-active" : ""}
                onClick={() => setQuality("balanced")}
              >
                Equilibrada
              </button>
              <button
                type="button"
                className={archiving ? "is-active" : ""}
                onClick={() => setQuality("archive")}
              >
                Archivo
              </button>
            </div>
            {archiving && (
              <>
                <ArchiveCodecPicker
                  value={effectiveArchiveCodec}
                  av1Available={av1Available}
                  onChange={setArchiveCodec}
                />
                <p className="queue-hint">
                  10 bits a resolución original, para guardar. Se aplica a los
                  videos que añadas a partir de ahora.
                </p>
              </>
            )}
          </div>

          <p className="queue-hint">
            Destino, formato, calidad y encuadre se aplican a los videos que
            añadas a partir de ahora. Usa el botón de editar de cada fila para
            cambiar un trabajo pendiente.
          </p>

          <div className="queue-section">
            <div className="queue-section-head">
              <span>Nivelación de voz</span>
              <span className="panel-hint">Música incluida</span>
            </div>
            <select
              className="queue-level-select"
              value={voiceLeveling}
              onChange={(event) =>
                applyVoiceLeveling(event.target.value as VoiceLevelPreset)
              }
              disabled={running || adding}
            >
              <option value="off">Desactivado</option>
              <option value="normalize">Solo normalizar</option>
              <option value="soft">Suave</option>
              <option value="balanced">Equilibrado</option>
              <option value="strong">Fuerte</option>
              <option value="music">Música / ambiente</option>
              <option value="auto">Automático</option>
            </select>
            <div className="queue-level-row">
              <button
                type="button"
                className="queue-action"
                onClick={() => void analyzeVoices()}
                disabled={adding || running || items.length === 0}
              >
                {adding ? (
                  <IconLoader className="spin" size={13} />
                ) : (
                  <IconPlay size={13} />
                )}
                Analizar voces
              </button>
            </div>
            <p className="queue-hint">
              Reduce las diferencias entre voces y también nivela la música.
              Desactivado por defecto. Con Automático se elige por archivo.
            </p>
            <label className="field-check queue-denoise-check">
              <input
                type="checkbox"
                checked={voiceDenoise}
                onChange={(event) => applyVoiceDenoise(event.target.checked)}
                disabled={
                  running || adding || (!rnnoiseInstalled && !voiceDenoise)
                }
              />
              <span>
                Limpiar ruido del micrófono (RNNoise)
                {!rnnoiseInstalled && (
                  <em className="field-inline-hint">
                    {" "}
                    · instala el modelo en Ajustes → Herramientas
                  </em>
                )}
              </span>
            </label>
          </div>

          <div className="queue-section queue-stab-section">
            <div className="queue-section-head">
              <span>Estabilización de imagen</span>
              <span className="panel-hint">CPU · se aplica al exportar</span>
            </div>
            <StabilizationControls
              value={stabilization}
              onChange={applyStabilization}
              catalog={catalog}
              disabled={running || adding}
              compact
            />
            <div className="queue-level-row">
              <button
                type="button"
                className="queue-action"
                onClick={() => void analyzeStabilization()}
                disabled={
                  adding ||
                  running ||
                  items.length === 0 ||
                  !catalog?.hasVidstab
                }
                title={
                  catalog?.hasVidstab
                    ? "Mide la vibración de cada video del lote y sugiere un preset"
                    : "Analizar vibración necesita un FFmpeg con vidstab (libvidstab)"
                }
              >
                {adding ? (
                  <IconLoader className="spin" size={13} />
                ) : (
                  <IconPlay size={13} />
                )}
                Analizar vibración
              </button>
            </div>
            <p className="queue-hint">
              Reduce el temblor de la imagen con vidstab (2 pasadas) y deshake
              como respaldo. El análisis se cachea por video y rango; la
              codificación sigue usando la GPU.
            </p>
          </div>

          <div className="queue-output">
            <IconFolder size={14} />
            <span title={outputDir}>
              {outputDir || "Carpeta de salida no configurada"}
            </span>
            <button
              type="button"
              className="queue-output-change"
              onClick={onOpenSettings}
              disabled={running}
              title={running ? "Espera a que termine el trabajo actual" : undefined}
            >
              Cambiar
            </button>
          </div>
          <p className="queue-hint">
            El lote se guarda automáticamente. Cada video genera un trabajo.
          </p>
        </section>
      </section>

      <section className="column column-right">
        <section className="panel queue-panel">
          <div className="queue-head">
            <div className="queue-head-left">
              <h2>Lote</h2>
              <span className="queue-count">
                {doneCount}/{items.length}
              </span>
            </div>
            <div className="queue-summary">
              {doneCount} de {items.length}{" "}
              {items.length === 1 ? "listo" : "listos"}
              {errorCount > 0 && (
                <>
                  {" · "}
                  {errorCount} error{errorCount === 1 ? "" : "es"}
                </>
              )}
              {pendingCount > 0 && (
                <>
                  {" · "}
                  {pendingCount} pendiente{pendingCount === 1 ? "" : "s"}
                </>
              )}
              {cancelledCount > 0 && (
                <>
                  {" · "}
                  {cancelledCount} cancelado{cancelledCount === 1 ? "" : "s"}
                </>
              )}
            </div>
          </div>

          <div className="progress-bar queue-overall">
            <div
              className="progress-fill"
              style={{ width: `${overallPercent}%` }}
            />
          </div>

          <div className="queue-actions">
            <button
              type="button"
              className="queue-action is-accent"
              onClick={resume}
              disabled={!canResume}
            >
              <IconPlay size={14} />
              {paused ? "Reanudar" : "Iniciar lote"}
            </button>
            <button
              type="button"
              className="queue-action"
              onClick={pause}
              disabled={!canPause}
            >
              <IconPause size={14} /> Pausar
            </button>
            <button
              type="button"
              className="queue-action"
              onClick={() => void cancelCurrent()}
              disabled={!canCancelCurrent}
            >
              <IconX size={14} /> Cancelar actual
            </button>
            <button
              type="button"
              className="queue-action is-danger"
              onClick={() => void cancelAll()}
              disabled={!canCancelAll}
            >
              <IconX size={14} /> Cancelar todo
            </button>
            <button
              type="button"
              className="queue-action"
              onClick={retryFailed}
              disabled={!canRetryFailed}
            >
              <IconRefresh size={14} /> Reintentar fallidos
            </button>
            <button
              type="button"
              className="queue-action"
              onClick={clearCompleted}
              disabled={!canClear}
            >
              <IconTrash size={14} /> Limpiar completados
            </button>
            <button
              type="button"
              className="queue-action queue-action-open"
              onClick={() => onOpenFolder(outputDir)}
              disabled={!outputDir}
            >
              <IconFolder size={14} /> Abrir carpeta
            </button>
          </div>

          {!loaded ? (
            <div className="queue-empty">
              <IconLoader className="spin" size={26} />
              <div>Cargando lote…</div>
            </div>
          ) : items.length === 0 ? (
            <div className="queue-empty">
              <IconFilm size={28} />
              <div>El lote está vacío.</div>
              <div>
                Añade videos y elige el destino. Cada video será un trabajo
                independiente; puedes ajustar cada fila antes de iniciar.
              </div>
            </div>
          ) : (
            <div className="queue-list">
              {items.map((item) => {
                const preset = presets.find(
                  (entry) => entry.id === item.presetId,
                );
                return (
                  <QueueRow
                    key={item.id}
                    item={item}
                    preset={preset ?? null}
                    trimSec={
                      preset?.limits.trimToLimit
                        ? preset.limits.maxDurationSec
                        : null
                    }
                    onTrim={() => setTrimTarget(item)}
                    onRetry={() => retryItem(item.id)}
                    onRemove={() => removeItem(item.id)}
                    onAdjust={
                      item.status !== "encoding" && item.status !== "done"
                        ? () => setAdjustTarget(item)
                        : undefined
                    }
                    adjustDisabled={running || adding}
                    onPreview={
                      item.status === "done" && item.outputPath
                        ? () =>
                            setPreview({
                              path: item.outputPath!,
                              title: `${item.inputName} · ${item.presetLabel}`,
                            })
                        : undefined
                    }
                    onOpen={
                      item.outputPath
                        ? () => onOpenFolder(dirName(item.outputPath!))
                        : undefined
                    }
                    onEdit={
                      item.outputPath
                        ? () => onEdit(item.outputPath!)
                        : undefined
                    }
                    onValidateUpload={
                      item.outputPath &&
                      !item.isHdr &&
                      ["youtube", "instagram", "tiktok", "facebook"].includes(
                        item.platform,
                      )
                        ? () =>
                            setUploadTarget({
                              path: item.outputPath!,
                              label: item.presetLabel,
                            })
                        : undefined
                    }
                    vmafDisabledReason={
                      running ? "Espera a que termine la cola." : null
                    }
                  />
                );
              })}
            </div>
          )}

          <div className="queue-footnote">
            <span>El lote continúa aunque cambies de pestaña.</span>
            <span>Los trabajos interrumpidos se pueden reintentar.</span>
          </div>

          {appBusy && (
            <div className="queue-blocked">
              <IconWarning size={14} />
              Hay otra codificación en curso. El lote esperará a que termine.
            </div>
          )}
        </section>
      </section>

      {trimTarget && (
        <TrimModal
          path={trimTarget.inputPath}
          title={trimTarget.inputName}
          durationSec={trimTarget.durationSec ?? 0}
          maxDurationSec={trimMax}
          initialTrim={trimTarget.trim ?? null}
          onApply={(range) => {
            updateItem(trimTarget.id, { trim: range });
            void persist(itemsRef.current, pausedRef.current);
            setTrimTarget(null);
          }}
          onClose={() => setTrimTarget(null)}
          onOpenExternal={() => onOpenFile(trimTarget.inputPath)}
        />
      )}

      {uploadTarget && (
        <UploadValidationDialog
          masterPath={uploadTarget.path}
          presetLabel={uploadTarget.label}
          onClose={() => setUploadTarget(null)}
        />
      )}

      {adjustTarget && (
        <QueueItemDialog
          key={adjustTarget.id}
          item={adjustTarget}
          presets={presets}
          av1Available={av1Available}
          onClose={() => setAdjustTarget(null)}
          onSave={(patch) => {
            updateItem(adjustTarget.id, patch);
            void persist(itemsRef.current, pausedRef.current);
            setAdjustTarget(null);
          }}
        />
      )}

      {preview && (
        <VideoPreview
          path={preview.path}
          title={preview.title}
          onClose={() => setPreview(null)}
          onOpenExternal={() => onOpenFile(preview.path)}
        />
      )}
    </main>
  );
});

function voiceLevelLabel(preset: VoiceLevelPreset): string {
  switch (preset) {
    case "normalize":
      return "Solo normalizar";
    case "soft":
      return "Suave";
    case "balanced":
      return "Equilibrado";
    case "strong":
      return "Fuerte";
    case "music":
      return "Música/ambiente";
    case "auto":
      return "Automático";
    default:
      return "Desactivado";
  }
}

function QueueRow({
  item,
  preset,
  trimSec,
  onTrim,
  onRetry,
  onRemove,
  onAdjust,
  adjustDisabled = false,
  onPreview,
  onOpen,
  onEdit,
  onValidateUpload,
  vmafDisabledReason = null,
}: {
  item: QueueItem;
  preset: Preset | null;
  trimSec?: number | null;
  onTrim: () => void;
  onRetry: () => void;
  onRemove: () => void;
  onAdjust?: () => void;
  adjustDisabled?: boolean;
  onPreview?: () => void;
  onOpen?: () => void;
  onEdit?: () => void;
  onValidateUpload?: () => void;
  vmafDisabledReason?: string | null;
}) {
  const percent = Math.min(
    100,
    Math.max(0, item.progress?.percent ?? 0),
  );
  const itemTrim = item.trim ?? null;
  const willTrim =
    itemTrim != null ||
    (trimSec != null &&
      item.durationSec != null &&
      item.durationSec > trimSec);
  const itemOrientation = resolveItemOrientation(item);
  const archiving = item.presetId.startsWith("archive-");
  const targetSize =
    !archiving && preset ? orientedSize(preset, itemOrientation) : null;
  const aspectMismatch =
    !archiving &&
    item.width != null &&
    item.height != null &&
    targetSize != null &&
    Math.abs(
      item.width / item.height - targetSize.width / targetSize.height,
    ) > 0.02;
  const fillMode: FillMode = item.fill ?? "blur";
  const fillChip =
    aspectMismatch && fillMode === "blur"
      ? "Difumina"
      : aspectMismatch && fillMode === "fill"
        ? "Recorta"
        : aspectMismatch && fillMode === "fit"
          ? "Barras"
          : null;
  const statusText =
    item.status === "done"
      ? `Listo · ${formatBytes(item.sizeBytes ?? 0)}`
      : item.status === "encoding"
        ? `Codificando ${Math.round(percent)}%`
        : statusLabel(item.status);

  return (
    <div className={`queue-item is-${item.status}`}>
      <span className="queue-status-icon">{statusIcon(item.status)}</span>
      <div className="queue-item-main">
        <div className="queue-item-top">
          <span className="queue-item-name" title={item.inputPath}>
            {item.inputName}
          </span>
          <span className="queue-dest-chip">{item.presetLabel}</span>
          <span className="queue-quality" title="Calidad del máster">
            {queueQualityLabel(item)}
          </span>
          {!archiving && (
            <span className="queue-orientation">
              {orientationShort(itemOrientation)}
            </span>
          )}
          {item.width && item.height && (
            <span className="queue-item-dim">
              {item.width}×{item.height}
            </span>
          )}
          {item.durationSec != null && (
            <span className="queue-item-dim">
              {formatDuration(item.durationSec)}
            </span>
          )}
          {item.isHdr && (
            <span className="queue-hdr">{hdrLabel(item)}</span>
          )}
          {willTrim && (
            <span className="queue-trim" title={itemTrim ? `${formatTimecode(itemTrim.startSec)} – ${formatTimecode(itemTrim.endSec)}` : undefined}>
              Recorta{" "}
              {itemTrim
                ? formatDuration(itemTrim.endSec - itemTrim.startSec)
                : formatDuration(trimSec ?? 0)}
            </span>
          )}
          {fillChip && <span className="queue-fill">{fillChip}</span>}
          {item.voiceAnalysis && (
            <span
              className={`queue-voice ${
                item.voiceAnalysis.variationLu >= 12 ? "is-high" : ""
              }`}
              title={`Ruido ${item.voiceAnalysis.noiseFloorDbfs.toFixed(1)} dBFS · Voz ${Math.round(
                item.voiceAnalysis.speechRatio * 100,
              )}%`}
            >
              Voz {item.voiceAnalysis.variationLu.toFixed(1)} LU ·{" "}
              {voiceLevelLabel(item.voiceAnalysis.suggestedPreset)}
            </span>
          )}
          {isStabilizationActive(item.stabilization) && (
            <span
              className="queue-stab"
              title={stabilizationSummary(item.stabilization)}
            >
              {stabilizationPresetLabel(item.stabilization!.preset)}
            </span>
          )}
          {item.stabilizationAnalysis && (
            <span
              className={`queue-stab ${
                item.stabilizationAnalysis.shakeScore >= 60 ? "is-high" : ""
              }`}
              title={`Vibración ${item.stabilizationAnalysis.jitterPx.toFixed(2)} px/fotograma (1080p) · movimiento medio ${item.stabilizationAnalysis.meanMotionPx.toFixed(2)} px`}
            >
              Vibración{" "}
              {Math.round(item.stabilizationAnalysis.shakeScore)}/100 ·{" "}
              {stabilizationPresetLabel(
                item.stabilizationAnalysis.suggestedPreset,
              )}
            </span>
          )}
        </div>

        {item.status === "encoding" && (
          <div className="queue-progress">
            <div
              className={`queue-progress-fill ${
                item.progress ? "" : "is-indeterminate"
              }`}
              style={{ width: item.progress ? `${percent}%` : "34%" }}
            />
          </div>
        )}

        {item.error && <div className="queue-item-error">{item.error}</div>}
        {item.note && <div className="queue-item-note">{item.note}</div>}
      </div>

      <span
        className="queue-item-status"
        title={
          item.status === "done" && item.elapsedSec != null
            ? `${item.elapsedSec.toFixed(1)} s`
            : undefined
        }
      >
        {statusText}
      </span>

      <div className="queue-item-actions">
        {item.status === "done" && onPreview && (
          <button
            type="button"
            className="icon-button mini"
            onClick={onPreview}
            title="Ver resultado"
            aria-label="Ver resultado"
          >
            <IconPlay size={13} />
          </button>
        )}
        {onAdjust && (
          <button
            type="button"
            className="icon-button mini"
            onClick={onAdjust}
            disabled={adjustDisabled}
            title="Ajustar trabajo"
            aria-label="Ajustar trabajo"
          >
            <IconEdit size={13} />
          </button>
        )}
        {item.status !== "encoding" &&
          item.status !== "done" &&
          item.durationSec != null && (
            <button
              type="button"
              className="icon-button mini"
              onClick={onTrim}
              title="Ajustar recorte"
            >
              <IconScissors size={13} />
            </button>
          )}
        {item.status === "done" && onOpen && (
          <button
            type="button"
            className="icon-button mini"
            onClick={onOpen}
            title="Abrir carpeta"
          >
            <IconFolder size={13} />
          </button>
        )}
        {item.status === "done" && onEdit && (
          <button
            type="button"
            className="icon-button mini"
            onClick={onEdit}
            title="Editar en Editor"
          >
            <IconScissors size={13} />
          </button>
        )}
        {item.status === "done" && item.outputPath && onValidateUpload && (
          <button
            type="button"
            className="icon-button mini"
            onClick={onValidateUpload}
            title="Validar tras publicar"
            aria-label="Validar tras publicar"
          >
            <IconUpload size={13} />
          </button>
        )}
        {item.status === "done" && item.outputPath && (
          <VmafPanel
            compact
            disabledReason={
              item.isHdr
                ? "VMAF no está disponible para exportaciones HDR en esta fase."
                : isStabilizationActive(item.stabilization)
                  ? "VMAF compara con el original sin estabilizar; no se muestra con estabilización en esta fase."
                  : vmafDisabledReason
            }
            request={{
              input: item.inputPath,
              output: item.outputPath,
              presetId: item.presetId,
              fill: item.fill ?? "blur",
              orientation: itemOrientation,
              trim: item.trim ?? null,
              cropFocus: item.cropFocus ?? null,
            }}
          />
        )}
        {(item.status === "error" ||
          item.status === "interrupted" ||
          item.status === "cancelled") && (
          <button
            type="button"
            className="icon-button mini"
            onClick={onRetry}
            title="Reintentar"
          >
            <IconRefresh size={13} />
          </button>
        )}
        {item.status !== "encoding" && (
          <button
            type="button"
            className="icon-button mini"
            onClick={onRemove}
            title="Quitar del lote"
          >
            <IconX size={13} />
          </button>
        )}
      </div>
    </div>
  );
}

function statusIcon(status: QueueStatus) {
  switch (status) {
    case "encoding":
      return <IconLoader size={17} className="spin" />;
    case "done":
      return <IconCheckCircle size={17} />;
    case "error":
      return <IconWarning size={17} />;
    case "interrupted":
      return <IconWarning size={17} />;
    case "cancelled":
      return <IconX size={17} />;
    default:
      return <IconPause size={17} />;
  }
}

function statusLabel(status: QueueStatus): string {
  switch (status) {
    case "pending":
      return "En espera";
    case "encoding":
      return "Codificando";
    case "done":
      return "Listo";
    case "error":
      return "Error";
    case "cancelled":
      return "Cancelado";
    case "interrupted":
      return "Interrumpido";
  }
}

function hdrLabel(item: QueueItem): string {
  switch (item.hdrFormat) {
    case "hdr10":
      return "HDR10";
    case "hlg":
      return "HLG";
    case "dolbyVision":
      return "DV";
    default:
      return "HDR";
  }
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  ArchiveCodec,
  BatchJob,
  CropFocus,
  DonePayload,
  EncodeErrorPayload,
  EncodeNotePayload,
  EncodePlan,
  EncodeProgress,
  EncoderCatalog,
  EncoderPreference,
  FillMode,
  MediaInfo,
  Orientation,
  Preset,
  QualityChoice,
  QualityMode,
  Settings,
  StabilizationSettings,
  TrimRange,
  VoiceLevelAnalysis,
  VoiceLevelPreset,
} from "./types";
import logoIcon from "./assets/logo.svg";
import {
  defaultStabilization,
  isStabilizationActive,
  normalizeStabilization,
} from "./lib/stabilization";
import {
  dirName,
  encoderKindLabel,
  fileName,
  formatTimecode,
  newJobId,
  orientedSize,
} from "./lib/format";
import {
  clampCropFocus,
  cropGeometry,
  cropPositionLabel,
  DEFAULT_CROP_FOCUS,
} from "./lib/crop";
import { BatchCard } from "./components/BatchCard";
import { CropModal } from "./components/CropModal";
import { DropZone } from "./components/DropZone";
import { MediaCard } from "./components/MediaCard";
import { PresetPicker } from "./components/PresetPicker";
import { QualityPicker } from "./components/QualityPicker";
import { PlanSummary } from "./components/PlanSummary";
import { ProgressCard } from "./components/ProgressCard";
import { ResultCard } from "./components/ResultCard";
import { SettingsPanel } from "./components/SettingsPanel";
import { StabilizationControls } from "./components/StabilizationControls";
import { TrimModal } from "./components/TrimModal";
import { VideoPreview } from "./components/VideoPreview";
import { QueueView, type QueueViewHandle } from "./components/QueueView";
import { useToolsStatus } from "./lib/tools";
import { EditorView } from "./editor/EditorView";
import type { EditorViewHandle } from "./editor/types";
import { StudioView } from "./studio/StudioView";
import type { StudioHandoffPayload, StudioViewHandle } from "./studio/types";
import { LibraryView, type LibraryViewHandle } from "./library/LibraryView";
import {
  IconArrowRight,
  IconFilm,
  IconLoader,
  IconLock,
  IconSettings,
  IconSpark,
  IconVideo,
  IconWarning,
  IconX,
} from "./components/Icons";

type Step =
  | "idle"
  | "probing"
  | "ready"
  | "encoding"
  | "done"
  | "batch"
  | "error";

type ActiveJob =
  | { jobId: string; kind: "single" }
  | { jobId: string; kind: "batch"; index: number };

type EngineTone = "ok" | "muted" | "error";

const voiceLevelOptions: Array<{ value: VoiceLevelPreset; label: string }> = [
  { value: "off", label: "Desactivado" },
  { value: "normalize", label: "Solo normalizar" },
  { value: "soft", label: "Suave" },
  { value: "balanced", label: "Equilibrado" },
  { value: "strong", label: "Fuerte" },
  { value: "music", label: "Música / ambiente" },
  { value: "auto", label: "Automático" },
];

export default function App() {
  const { rnnoiseInstalled } = useToolsStatus();
  const [presets, setPresets] = useState<Preset[]>([]);
  const [catalog, setCatalog] = useState<EncoderCatalog | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [media, setMedia] = useState<MediaInfo | null>(null);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [presetId, setPresetId] = useState<string>("instagram-reels");
  const [recommendedId, setRecommendedId] = useState<string | null>(null);
  const [quality, setQuality] = useState<QualityChoice>("max");
  const [archiveCodec, setArchiveCodec] = useState<ArchiveCodec>("av1");
  const [orientation, setOrientation] = useState<Orientation>("horizontal");
  const [fill, setFill] = useState<FillMode>("blur");
  const [cropFocus, setCropFocus] = useState<CropFocus>(DEFAULT_CROP_FOCUS);
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [trim, setTrim] = useState<TrimRange | null>(null);
  const [trimOpen, setTrimOpen] = useState(false);
  const [stabilization, setStabilization] = useState<StabilizationSettings>(
    defaultStabilization,
  );
  const [voiceLeveling, setVoiceLeveling] = useState<VoiceLevelPreset>("off");
  const [voiceDenoise, setVoiceDenoise] = useState(false);
  const [voiceAnalysis, setVoiceAnalysis] =
    useState<VoiceLevelAnalysis | null>(null);
  const [analyzingVoice, setAnalyzingVoice] = useState(false);

  const [plan, setPlan] = useState<EncodePlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const [step, setStep] = useState<Step>("idle");
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<EncodeProgress | null>(null);
  const [done, setDone] = useState<DonePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preview, setPreview] = useState<{
    path: string;
    title: string;
    poster?: string | null;
  } | null>(null);
  const [view, setView] = useState<
    "individual" | "queue" | "editor" | "studio" | "library"
  >("individual");
  const [queueCount, setQueueCount] = useState(0);
  const [queueBusy, setQueueBusy] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorClipCount, setEditorClipCount] = useState(0);
  const [studioBusy, setStudioBusy] = useState(false);
  const [studioClipCount, setStudioClipCount] = useState(0);

  const [batch, setBatch] = useState<BatchJob[] | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);

  const busyRef = useRef(false);
  const activeJobRef = useRef<ActiveJob | null>(null);
  const batchRef = useRef<BatchJob[] | null>(null);
  const batchCancelledRef = useRef(false);
  const startNextBatchJobRef = useRef<(index: number) => void>(() => {});
  const queueRef = useRef<QueueViewHandle>(null);
  const editorRef = useRef<EditorViewHandle>(null);
  const studioRef = useRef<StudioViewHandle>(null);
  const libraryRef = useRef<LibraryViewHandle>(null);
  const viewRef = useRef(view);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const currentSettings: Settings = settings ?? {
    outputDir: "",
    encoderPreference: "auto",
    speed: "quality",
    qualitySearch: true,
    gpuOmitCpuFilters: false,
    enhance: { denoise: "auto", sharpen: "auto", deband: true, autoColor: false },
    watermark: {
      enabled: false,
      path: null,
      position: "topRight",
      sizePercent: 14,
      marginPercent: 3,
      opacity: 80,
    },
    voiceLeveling: "off",
    voiceDenoise: false,
    stabilization: defaultStabilization(),
  };

  useEffect(() => {
    if (settings?.stabilization) {
      setStabilization(normalizeStabilization(settings.stabilization));
    }
  }, [settings?.stabilization]);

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
    setVoiceAnalysis(null);
    setAnalyzingVoice(false);
  }, [media?.path, trim?.startSec, trim?.endSec]);

  const socialPresets = useMemo(
    () => presets.filter((preset) => preset.kind === "social"),
    [presets],
  );

  const av1Available =
    !catalog ||
    catalog.encoders.some((encoder) => encoder.available && encoder.codec === "av1");
  const effectiveArchiveCodec: ArchiveCodec = av1Available ? archiveCodec : "hevc";
  const activePresetId =
    quality === "archive" ? `archive-${effectiveArchiveCodec}` : presetId;
  const activePreset = useMemo(
    () => presets.find((preset) => preset.id === activePresetId) ?? null,
    [presets, activePresetId],
  );

  const effectiveQuality: QualityMode =
    quality === "balanced"
      ? "balanced"
      : quality === "ultra"
        ? "ultra"
        : "max";

  const activePresetSize = useMemo(
    () => (activePreset ? orientedSize(activePreset, orientation) : null),
    [activePreset, orientation],
  );

  const trimLimit = activePreset?.limits.trimToLimit
    ? activePreset.limits.maxDurationSec
    : null;

  const trimLabel = useMemo(() => {
    const start = plan?.trimStartSec ?? trim?.startSec;
    const end = plan?.trimEndSec ?? trim?.endSec;
    if (start == null || end == null) {
      return "Todo el video";
    }
    return `${formatTimecode(start)} – ${formatTimecode(end)} (${formatTimecode(
      end - start,
    )})`;
  }, [trim, plan]);

  const aspectMismatch = useMemo(() => {
    if (!media || !activePresetSize) {
      return false;
    }
    const source = media.displayWidth / media.displayHeight;
    const target = activePresetSize.width / activePresetSize.height;
    return Math.abs(source - target) > 0.02;
  }, [media, activePresetSize]);

  const cropGeometryPreview = useMemo(() => {
    if (!media || !activePresetSize) {
      return null;
    }
    return cropGeometry(
      media.displayWidth,
      media.displayHeight,
      activePresetSize.width,
      activePresetSize.height,
      cropFocus,
    );
  }, [media, activePresetSize, cropFocus]);

  const cropActive =
    fill === "fill" &&
    aspectMismatch &&
    activePreset?.kind === "social" &&
    quality !== "archive" &&
    Boolean(cropGeometryPreview?.axis);

  const needsCropFor = useCallback(
    (preset: Preset | null | undefined, nextOrientation: Orientation) => {
      if (
        !media ||
        !preset ||
        preset.kind !== "social" ||
        quality === "archive"
      ) {
        return false;
      }
      const size = orientedSize(preset, nextOrientation);
      if (!size) {
        return false;
      }
      const sourceAspect = media.displayWidth / media.displayHeight;
      const targetAspect = size.width / size.height;
      return (
        Math.abs(sourceAspect - targetAspect) > 0.02 &&
        cropGeometry(
          media.displayWidth,
          media.displayHeight,
          size.width,
          size.height,
          cropFocus,
        ).axis !== null
      );
    },
    [media, quality, cropFocus],
  );

  const hardwareEncoder = useMemo(
    () =>
      catalog?.encoders.find(
        (encoder) =>
          encoder.codec === "h264" &&
          encoder.available &&
          encoder.kind !== "software",
      ) ?? null,
    [catalog],
  );

  const engineLabel = booting
    ? "Detectando hardware"
    : catalog
      ? hardwareEncoder
        ? encoderKindLabel(hardwareEncoder.kind)
        : "Software"
      : "FFmpeg no detectado";

  const engineTone: EngineTone = booting
    ? "muted"
    : hardwareEncoder
      ? "ok"
      : catalog
        ? "muted"
        : "error";

  const engineBusy = queueBusy || editorBusy || studioBusy;

  const canStart = Boolean(
    media &&
      plan &&
      !planLoading &&
      !planError &&
      !bootError &&
      !engineBusy &&
      (step === "ready" || step === "error"),
  );

  const canBatch = Boolean(
    media &&
      plan &&
      !planLoading &&
      !planError &&
      !bootError &&
      !engineBusy &&
      step === "ready" &&
      quality !== "archive",
  );

  const startLabel =
    quality === "archive" ? "Archivar video" : "Preparar video";

  const doneBatchJob = batch?.find((job) => job.status === "done");
  const batchFolder = doneBatchJob?.outputPath
    ? dirName(doneBatchJob.outputPath)
    : settings?.outputDir ?? "";

  useEffect(() => {
    let disposed = false;

    const boot = async () => {
      const [presetsResult, settingsResult, catalogResult] =
        await Promise.allSettled([
          invoke<Preset[]>("list_presets"),
          invoke<Settings>("get_settings"),
          invoke<EncoderCatalog>("detect_encoders"),
        ]);

      if (disposed) {
        return;
      }

      if (presetsResult.status === "fulfilled") {
        setPresets(presetsResult.value);
      } else {
        setBootError(String(presetsResult.reason));
      }

      if (settingsResult.status === "fulfilled") {
        setSettings(settingsResult.value);
      } else {
        setSettings({
          outputDir: "",
          encoderPreference: "auto",
    speed: "quality",
    qualitySearch: true,
    gpuOmitCpuFilters: false,
    enhance: { denoise: "auto", sharpen: "auto", deband: true, autoColor: false },
          watermark: {
            enabled: false,
            path: null,
            position: "topRight",
            sizePercent: 14,
            marginPercent: 3,
            opacity: 80,
          },
          voiceLeveling: "off",
          voiceDenoise: false,
          stabilization: defaultStabilization(),
        });
        setBootError(String(settingsResult.reason));
      }

      if (catalogResult.status === "fulfilled") {
        setCatalog(catalogResult.value);
      } else {
        setBootError(String(catalogResult.reason));
      }

      setBooting(false);
    };

    void boot();
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timeout = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const loadFile = useCallback(async (path: string) => {
    if (busyRef.current) {
      return;
    }

    setStep("probing");
    setError(null);
    setPlanError(null);
    setDone(null);
    setProgress(null);
    setNote(null);
    setPlan(null);
    setMedia(null);
    setThumbnail(null);
    setRecommendedId(null);
    setCropFocus(DEFAULT_CROP_FOCUS);
    setCropModalOpen(false);
    setBatch(null);
    setBatchRunning(false);
    batchRef.current = null;
    batchCancelledRef.current = false;

    try {
      const [info, thumb] = await Promise.all([
        invoke<MediaInfo>("probe_media", { path }),
        invoke<string>("generate_thumbnail", { path }).catch(() => null),
      ]);

      setMedia(info);
      setThumbnail(thumb);

      const vertical = info.displayHeight > info.displayWidth;
      const is4k = info.displayWidth >= 3840 || info.displayHeight >= 2160;
      const recommended = vertical
        ? "instagram-reels"
        : is4k
          ? "youtube-4k"
          : "youtube-1080p";

      setPresetId(recommended);
      setRecommendedId(recommended);
      setQuality("max");
      setOrientation(
        info.displayHeight > info.displayWidth ? "vertical" : "horizontal",
      );
      setFill("blur");
      setTrim(null);
      setTrimOpen(false);
      setStep("ready");
    } catch (err) {
      setMedia(null);
      setThumbnail(null);
      setError(String(err));
      setStep("error");
    }
  }, []);

  const openBatchMode = useCallback(() => {
    setView("queue");
  }, []);

  const pickFile = useCallback(async () => {
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        title: "Elegir video",
        filters: [
          {
            name: "Video",
            extensions: ["mp4", "mov", "mkv", "webm", "avi", "m4v", "ts"],
          },
        ],
      });
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (path) {
        await loadFile(path);
      }
    } catch (err) {
      setToast(`No se pudo abrir el selector: ${String(err)}`);
    }
  }, [loadFile]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const setup = async () => {
      try {
        const fn = await getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type === "enter" || event.payload.type === "over") {
            setDragging(true);
            return;
          }
          if (event.payload.type === "leave") {
            setDragging(false);
            return;
          }
          if (event.payload.type === "drop") {
            setDragging(false);

            if (viewRef.current === "editor") {
              if (event.payload.paths.length > 0) {
                editorRef.current?.addPaths(event.payload.paths);
              }
              return;
            }

            if (viewRef.current === "studio") {
              if (event.payload.paths.length > 0) {
                studioRef.current?.addPaths(event.payload.paths);
              }
              return;
            }

            if (viewRef.current === "queue") {
              if (event.payload.paths.length > 0) {
                queueRef.current?.addPaths(event.payload.paths);
              }
              return;
            }

            if (viewRef.current === "library") {
              if (event.payload.paths.length > 0) {
                libraryRef.current?.importPaths(event.payload.paths);
              }
              return;
            }

            const path = event.payload.paths[0];
            if (event.payload.paths.length > 1) {
              setView("queue");
              queueRef.current?.addPaths(event.payload.paths);
              return;
            }

            if (path && !busyRef.current) {
              void loadFile(path);
            }
          }
        });

        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      } catch {
        // En el navegador no existe la API de drag & drop de Tauri.
      }
    };

    void setup();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadFile]);

  const updateBatchJob = useCallback(
    (index: number, patch: Partial<BatchJob>) => {
      const current = batchRef.current;
      if (!current) {
        return;
      }
      const next = current.map((job, jobIndex) =>
        jobIndex === index ? { ...job, ...patch } : job,
      );
      batchRef.current = next;
      setBatch(next);
    },
    [],
  );

  const finishBatch = useCallback((cancelled: boolean) => {
    const current = batchRef.current;
    if (cancelled && current) {
      const next = current.map((job) =>
        job.status === "pending"
          ? { ...job, status: "cancelled" as const }
          : job,
      );
      batchRef.current = next;
      setBatch(next);
    }
    setBatchRunning(false);
    activeJobRef.current = null;
    busyRef.current = false;
  }, []);

  const startBatchJob = async (index: number) => {
    if (batchCancelledRef.current) {
      finishBatch(true);
      return;
    }

    const jobs = batchRef.current;
    const job = jobs?.[index];
    if (!job) {
      finishBatch(false);
      return;
    }

    if (!media) {
      updateBatchJob(index, {
        status: "error",
        error: "No hay video cargado.",
      });
      finishBatch(false);
      return;
    }

    updateBatchJob(index, {
      status: "encoding",
      progress: null,
      error: undefined,
      note: undefined,
    });

    const jobId = newJobId();
    activeJobRef.current = { jobId, kind: "batch", index };
    busyRef.current = true;

    try {
      await invoke("start_encode", {
        jobId,
        input: media.path,
        presetId: job.presetId,
        quality: effectiveQuality,
        fill: job.fill ?? "blur",
        orientation: job.orientation,
        trim: job.trim ?? null,
        cropFocus: job.cropFocus ?? null,
        encoderOverride: null,
        voiceLeveling,
        voiceDenoise,
        stabilization,
      });

      if (batchCancelledRef.current) {
        try {
          await invoke("cancel_encode", { jobId });
        } catch {
          // El proceso ya pudo haber terminado.
        }
      }
    } catch (err) {
      updateBatchJob(index, { status: "error", error: String(err) });
      activeJobRef.current = null;

      if (batchCancelledRef.current) {
        finishBatch(true);
        return;
      }

      const currentJobs = batchRef.current;
      if (currentJobs && index + 1 < currentJobs.length) {
        startNextBatchJobRef.current(index + 1);
      } else {
        finishBatch(false);
      }
    }
  };

  useEffect(() => {
    startNextBatchJobRef.current = (index) => {
      void startBatchJob(index);
    };
  });

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const setup = async () => {
      try {
        const progressUnlisten = await listen<EncodeProgress>(
          "encode-progress",
          (event) => {
            const active = activeJobRef.current;
            if (!active || event.payload.jobId !== active.jobId) {
              return;
            }

            if (active.kind === "single") {
              setProgress(event.payload);
            } else {
              updateBatchJob(active.index, {
                progress: event.payload,
              });
            }
          },
        );

        const doneUnlisten = await listen<DonePayload>(
          "encode-done",
          (event) => {
            const active = activeJobRef.current;
            if (!active || event.payload.jobId !== active.jobId) {
              return;
            }

            if (active.kind === "single") {
              setDone(event.payload);
              setStep("done");
              activeJobRef.current = null;
              busyRef.current = false;
              return;
            }

            updateBatchJob(active.index, {
              status: "done",
              outputPath: event.payload.outputPath,
              sizeBytes: event.payload.sizeBytes,
              elapsedSec: event.payload.elapsedSec,
            });
            activeJobRef.current = null;

            if (batchCancelledRef.current) {
              finishBatch(true);
              return;
            }

            const jobs = batchRef.current;
            if (jobs && active.index + 1 < jobs.length) {
              startNextBatchJobRef.current(active.index + 1);
            } else {
              finishBatch(false);
            }
          },
        );

        const errorUnlisten = await listen<EncodeErrorPayload>(
          "encode-error",
          (event) => {
            const active = activeJobRef.current;
            if (!active || event.payload.jobId !== active.jobId) {
              return;
            }

            if (active.kind === "single") {
              setError(event.payload.message);
              setStep("error");
              activeJobRef.current = null;
              busyRef.current = false;
              return;
            }

            updateBatchJob(active.index, {
              status: "error",
              error: event.payload.message,
              note: undefined,
            });
            activeJobRef.current = null;

            if (batchCancelledRef.current) {
              finishBatch(true);
              return;
            }

            const jobs = batchRef.current;
            if (jobs && active.index + 1 < jobs.length) {
              startNextBatchJobRef.current(active.index + 1);
            } else {
              finishBatch(false);
            }
          },
        );

        const cancelledUnlisten = await listen<{ jobId: string }>(
          "encode-cancelled",
          (event) => {
            const active = activeJobRef.current;
            if (!active || event.payload.jobId !== active.jobId) {
              return;
            }

            if (active.kind === "single") {
              activeJobRef.current = null;
              busyRef.current = false;
              setProgress(null);
              setNote(null);
              setStep("ready");
              return;
            }

            updateBatchJob(active.index, { status: "cancelled" });
            finishBatch(true);
          },
        );

        const noteUnlisten = await listen<EncodeNotePayload>(
          "encode-note",
          (event) => {
            const active = activeJobRef.current;
            if (!active || event.payload.jobId !== active.jobId) {
              return;
            }

            if (active.kind === "single") {
              setNote(event.payload.message);
            } else {
              updateBatchJob(active.index, {
                note: event.payload.message,
              });
            }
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
        // Sin Tauri no hay eventos; la app muestra el error de arranque.
      }
    };

    void setup();
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [updateBatchJob, finishBatch]);

  useEffect(() => {
    const preset = presets.find((item) => item.id === presetId);
    if (preset) {
      setFill(preset.kind === "social" ? "blur" : "fit");
    }
  }, [presetId, presets]);

  useEffect(() => {
    if (
      !media ||
      !settings ||
      !catalog ||
      presets.length === 0 ||
      step !== "ready"
    ) {
      setPlanLoading(false);
      return;
    }

    let cancelled = false;
    setPlan(null);
    setPlanError(null);
    setPlanLoading(true);

    const timer = window.setTimeout(async () => {
      try {
        const nextPlan = await invoke<EncodePlan>("plan_encode", {
          input: media.path,
          presetId: activePresetId,
          quality: effectiveQuality,
          fill,
          orientation,
          trim,
          cropFocus,
          encoderOverride: null,
        });
        if (!cancelled) {
          // Aviso de proxy de cámara: el archivo abierto era la copia LRV.
          if (media.sourceNote && !nextPlan.warnings.includes(media.sourceNote)) {
            nextPlan.warnings = [media.sourceNote, ...nextPlan.warnings];
          }
          setPlan(nextPlan);
          setPlanError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPlan(null);
          setPlanError(String(err));
        }
      } finally {
        if (!cancelled) {
          setPlanLoading(false);
        }
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    media,
    settings,
    catalog,
    presets.length,
    activePresetId,
    effectiveQuality,
    fill,
    orientation,
    trim,
    cropFocus,
    step,
  ]);

  const start = useCallback(async () => {
    if (!media || !plan || busyRef.current || engineBusy) {
      return;
    }

    const jobId = newJobId();
    activeJobRef.current = { jobId, kind: "single" };
    busyRef.current = true;
    setStep("encoding");
    setProgress(null);
    setDone(null);
    setError(null);
    setNote(null);
    setPlanError(null);

    try {
      await invoke("start_encode", {
        jobId,
        input: media.path,
        presetId: activePresetId,
        quality: effectiveQuality,
        fill,
        orientation,
        trim,
        cropFocus,
        encoderOverride: null,
        voiceLeveling,
        voiceDenoise,
        stabilization,
      });
    } catch (err) {
      activeJobRef.current = null;
      busyRef.current = false;
      setError(String(err));
      setStep("error");
    }
  }, [
    media,
    plan,
    activePresetId,
    effectiveQuality,
    fill,
    orientation,
    trim,
    cropFocus,
    engineBusy,
    voiceLeveling,
    voiceDenoise,
    stabilization,
  ]);

  const startBatch = () => {
    if (!media || busyRef.current || quality === "archive" || engineBusy) {
      return;
    }

    const youtubePreset =
      recommendedId === "youtube-4k" ? "youtube-4k" : "youtube-1080p";
    const ids = [
      youtubePreset,
      "instagram-reels",
      "tiktok",
      "facebook-reels",
      "whatsapp-status",
    ];

    const jobs: BatchJob[] = ids
      .map((id) => presets.find((preset) => preset.id === id))
      .filter((preset): preset is Preset => Boolean(preset))
      .map((preset, index) => ({
        id: `${newJobId()}-${index}`,
        presetId: preset.id,
        label: preset.label,
        platform: preset.platform,
        orientation,
        inputPath: media.path,
        fill,
        cropFocus: fill === "fill" ? cropFocus : null,
        isHdr: media.isHdr,
        stabilization,
        trim:
          trim &&
          preset.limits.trimToLimit &&
          preset.limits.maxDurationSec
            ? {
                startSec: trim.startSec,
                endSec: Math.min(
                  media.durationSec,
                  trim.startSec + preset.limits.maxDurationSec,
                ),
              }
            : trim,
        status: "pending",
        progress: null,
      }));

    if (jobs.length === 0) {
      return;
    }

    setBatch(jobs);
    batchRef.current = jobs;
    batchCancelledRef.current = false;
    setBatchRunning(true);
    setStep("batch");
    setDone(null);
    setProgress(null);
    setNote(null);
    setError(null);
    setPlanError(null);
    busyRef.current = true;

    void startBatchJob(0);
  };

  const analyzeVoice = useCallback(async () => {
    if (!media || analyzingVoice || engineBusy) {
      return;
    }
    const startSec = trim?.startSec ?? 0;
    const durationSec = trim
      ? Math.max(0.01, trim.endSec - trim.startSec)
      : media.durationSec;
    if (!(durationSec > 0)) {
      setToast("El video no tiene una duración válida para analizar.");
      return;
    }
    setAnalyzingVoice(true);
    try {
      const analysis = await invoke<VoiceLevelAnalysis>(
        "analyze_voice_level",
        {
          path: media.path,
          startSec,
          durationSec,
        },
      );
      setVoiceAnalysis(analysis);
    } catch (err) {
      setToast(`No se pudo analizar la voz: ${String(err)}`);
    } finally {
      setAnalyzingVoice(false);
    }
  }, [media, trim, analyzingVoice, engineBusy]);

  const cancel = useCallback(async () => {
    const active = activeJobRef.current;
    if (!active || active.kind !== "single") {
      return;
    }
    try {
      await invoke("cancel_encode", { jobId: active.jobId });
    } catch (err) {
      setToast(`No se pudo cancelar: ${String(err)}`);
    }
  }, []);

  const cancelBatch = useCallback(async () => {
    batchCancelledRef.current = true;
    const active = activeJobRef.current;

    if (active?.kind === "batch") {
      try {
        await invoke("cancel_encode", { jobId: active.jobId });
      } catch (err) {
        setToast(`No se pudo cancelar el lote: ${String(err)}`);
        finishBatch(true);
      }
    } else {
      finishBatch(true);
    }
  }, [finishBatch]);

  const resetBatch = useCallback(() => {
    if (busyRef.current) {
      return;
    }
    setBatch(null);
    batchRef.current = null;
    setBatchRunning(false);
    setProgress(null);
    setNote(null);
    setStep("ready");
  }, []);

  const openPath = useCallback(async (path: string) => {
    if (!path) {
      return;
    }
    try {
      await invoke("open_path", { path });
    } catch (err) {
      setToast(`No se pudo abrir la carpeta: ${String(err)}`);
    }
  }, []);

  const editInEditor = useCallback((path: string) => {
    if (!path) {
      return;
    }
    setView("editor");
    editorRef.current?.addPaths([path]);
  }, []);

  const sendStudioToEditor = useCallback((payload: StudioHandoffPayload) => {
    editorRef.current?.addStudioAudio(payload);
    setView("editor");
  }, []);

  const addLibraryToEditor = useCallback((path: string) => {
    if (!path) {
      return;
    }
    setView("editor");
    editorRef.current?.addPaths([path]);
  }, []);

  const addLibraryToStudio = useCallback((path: string) => {
    if (!path) {
      return;
    }
    setView("studio");
    studioRef.current?.addPaths([path]);
  }, []);

  const saveSettings = useCallback(async (next: Settings) => {
    await invoke("set_settings", { settings: next });
    setSettings(next);
    setSettingsOpen(false);
  }, []);

  const changeEncoderPreference = useCallback(
    async (preference: EncoderPreference) => {
      const next = { ...currentSettings, encoderPreference: preference };
      try {
        await invoke("set_settings", { settings: next });
        setSettings(next);
      } catch (err) {
        setToast(`No se pudo guardar el uso de CPU/GPU: ${String(err)}`);
      }
    },
    [currentSettings],
  );

  const removeMedia = useCallback(() => {
    if (busyRef.current) {
      return;
    }
    setMedia(null);
    setThumbnail(null);
    setPlan(null);
    setPlanError(null);
    setProgress(null);
    setDone(null);
    setError(null);
    setNote(null);
    setTrim(null);
    setTrimOpen(false);
    setCropFocus(DEFAULT_CROP_FOCUS);
    setCropModalOpen(false);
    setStep("idle");
    setRecommendedId(null);
    setBatch(null);
    setBatchRunning(false);
    batchRef.current = null;
    batchCancelledRef.current = false;
  }, []);

  const choosePreset = useCallback(
    (id: string) => {
      setPresetId(id);
      if (fill === "fill") {
        const nextPreset = presets.find((preset) => preset.id === id) ?? null;
        if (needsCropFor(nextPreset, orientation)) {
          setCropModalOpen(true);
        }
      }
      if (step === "error" && media) {
        setError(null);
        setStep("ready");
      }
    },
    [presets, fill, orientation, needsCropFor, step, media],
  );

  const chooseQuality = useCallback(
    (next: QualityChoice) => {
      setQuality(next);
      if (next === "archive") {
        setCropModalOpen(false);
      }
      if (step === "error" && media) {
        setError(null);
        setStep("ready");
      }
    },
    [step, media],
  );

  const chooseFill = useCallback(
    (next: FillMode) => {
      if (next === "fill" && needsCropFor(activePreset, orientation)) {
        setCropModalOpen(true);
        return;
      }
      setFill(next);
      if (step === "error" && media) {
        setError(null);
        setStep("ready");
      }
    },
    [activePreset, orientation, needsCropFor, step, media],
  );

  const chooseOrientation = useCallback(
    (next: Orientation) => {
      setOrientation(next);
      if (fill === "fill" && needsCropFor(activePreset, next)) {
        setCropModalOpen(true);
      }
      if (step === "error" && media) {
        setError(null);
        setStep("ready");
      }
    },
    [activePreset, fill, needsCropFor, step, media],
  );

  const applyCrop = useCallback(
    (next: CropFocus) => {
      setCropFocus(clampCropFocus(next));
      setFill("fill");
      setCropModalOpen(false);
      if (step === "error" && media) {
        setError(null);
        setStep("ready");
      }
    },
    [step, media],
  );

  return (
    <div
      className={`app-frame ${
        view === "editor"
          ? "is-editor"
          : view === "studio"
            ? "is-studio"
            : ""
      }`}
    >
      <aside
        id="vc-editor-left-slot"
        className="editor-side-slot is-left"
        aria-label="Biblioteca y capas"
      />
      <aside
        id="vc-studio-left-slot"
        className="editor-side-slot is-left"
        aria-label="Biblioteca de audio"
      />
      <div className="app-center-column">
      <header className="app-topbar">
        <div className="topbar-inner">
        <div className="brand">
          <div className="brand-mark">
            <img src={logoIcon} alt="" />
          </div>
          <div>
            <div className="brand-name">VC</div>
            <div className="brand-tag">Preparador de video</div>
          </div>
        </div>

        <nav className="app-tabbar" aria-label="Vistas">
          <div className="tabbar-inner">
            <button
              type="button"
              className={`view-tab ${view === "individual" ? "is-active" : ""}`}
              onClick={() => setView("individual")}
            >
              Individual
            </button>
            <button
              type="button"
              className={`view-tab ${view === "queue" ? "is-active" : ""}`}
              onClick={() => setView("queue")}
            >
              Lote
              {queueCount > 0 && <span className="tab-badge">{queueCount}</span>}
              {queueBusy && <span className="tab-live" />}
            </button>
            <button
              type="button"
              className={`view-tab ${view === "editor" ? "is-active" : ""}`}
              onClick={() => setView("editor")}
            >
              Editor
              {editorClipCount > 0 && (
                <span className="tab-badge">{editorClipCount}</span>
              )}
              {editorBusy && <span className="tab-live" />}
            </button>
            <button
              type="button"
              className={`view-tab ${view === "studio" ? "is-active" : ""}`}
              onClick={() => setView("studio")}
            >
              Estudio
              {studioClipCount > 0 && (
                <span className="tab-badge">{studioClipCount}</span>
              )}
              {studioBusy && <span className="tab-live" />}
            </button>
            <button
              type="button"
              className={`view-tab ${view === "library" ? "is-active" : ""}`}
              onClick={() => setView("library")}
            >
              Biblioteca
            </button>
          </div>
        </nav>

        <div className="header-actions">
          <span
            className={`encoder-pill ${
              engineTone === "error"
                ? "is-error"
                : engineTone === "ok"
                  ? "is-ok"
                  : ""
            }`}
            title={catalog?.ffmpegVersion ?? engineLabel}
          >
            {booting ? (
              <IconLoader size={12} className="spin" />
            ) : (
              <span className={`dot ${engineTone}`} />
            )}
            {engineLabel}
          </span>
          <button
            type="button"
            className="icon-button"
            onClick={() => setSettingsOpen(true)}
            disabled={
              step === "encoding" ||
              (step === "batch" && batchRunning) ||
              engineBusy
            }
            aria-label="Ajustes"
          >
            <IconSettings size={18} />
          </button>
        </div>
        </div>
      </header>

      <div className="app-body">
      {bootError && (
        <div className="banner banner-error">
          <IconWarning size={17} />
          <div>
            <strong>No se pudo iniciar el motor de video.</strong>
            <div>{bootError}</div>
            <div>
              Instala FFmpeg con <code>sudo apt install ffmpeg</code> y vuelve a
              abrir la app.
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="banner banner-toast">
          <IconWarning size={16} />
          <span>{toast}</span>
          <button
            type="button"
            className="banner-close"
            onClick={() => setToast(null)}
            aria-label="Cerrar aviso"
          >
            <IconX size={14} />
          </button>
        </div>
      )}

      <div
        className={`view-container ${
          view === "individual" ? "" : "view-hidden"
        }`}
      >
        <main className="workspace">
          <section className="column column-left">
          {!media ? (
            <section className="panel panel-drop">
              <div className="panel-eyebrow">Paso 1</div>
              <h1 className="hero-title">
                Que la red social no te arruine el video.
              </h1>
              <p className="hero-sub">
                Preparamos un máster de subida con el bitrate, el color y el
                formato que cada plataforma espera. La compresión final la hace
                ella; nosotros le damos un archivo limpio.
              </p>

              <DropZone
                dragging={dragging}
                loading={step === "probing"}
                onPick={() => void pickFile()}
              />

              <button
                type="button"
                className="secondary-button empty-batch-button"
                onClick={openBatchMode}
              >
                <IconFilm size={16} />
                Abrir modo lote
              </button>
              <p className="empty-batch-hint">
                Varios videos con un solo destino, sin multiplicar trabajos.
              </p>

            </section>
          ) : (
            <MediaCard
              media={media}
              thumbnail={thumbnail}
              onPreview={() =>
                setPreview({
                  path: media.path,
                  title: fileName(media.path),
                  poster: thumbnail,
                })
              }
              onRemove={removeMedia}
              disabled={
                step === "encoding" || (step === "batch" && batchRunning)
              }
              cropPreview={
                cropActive && activePresetSize
                  ? {
                      focus: cropFocus,
                      targetWidth: activePresetSize.width,
                      targetHeight: activePresetSize.height,
                    }
                  : null
              }
            />
          )}

          {media &&
            step !== "encoding" &&
            step !== "done" &&
            step !== "batch" && (
              <section className="panel">
                <div className="panel-title-row">
                  <h2>Destino</h2>
                  <span className="panel-hint">
                    Elige dónde lo vas a publicar
                  </span>
                </div>

                {quality !== "archive" && (
                  <div className="orientation-row">
                    <div>
                      <div className="fill-label">Formato</div>
                      <div className="fill-hint">
                        Horizontal 16:9 o vertical 9:16.
                      </div>
                    </div>
                    <div className="segmented">
                      <button
                        type="button"
                        className={orientation === "horizontal" ? "is-active" : ""}
                        onClick={() => chooseOrientation("horizontal")}
                      >
                        Horizontal
                      </button>
                      <button
                        type="button"
                        className={orientation === "vertical" ? "is-active" : ""}
                        onClick={() => chooseOrientation("vertical")}
                      >
                        Vertical
                      </button>
                    </div>
                  </div>
                )}

                <PresetPicker
                  presets={socialPresets}
                  selectedId={presetId}
                  recommendedId={recommendedId}
                  orientation={orientation}
                  disabled={quality === "archive"}
                  onSelect={choosePreset}
                />

                {media.isHdr && (
                  <div className="hdr-note">
                    <IconWarning size={13} />
                    <span>
                      {media.hdr?.format === "dolbyVision" &&
                      media.hdr?.doviProfile === 5
                        ? "Dolby Vision perfil 5 se convertirá a SDR. YouTube conserva HDR10/HLG; Instagram, TikTok, Facebook y WhatsApp se convierten a SDR."
                        : `Fuente ${hdrLabel(
                            media.hdr?.format,
                          )}. YouTube conserva HDR con HEVC 10-bit; Instagram, TikTok, Facebook y WhatsApp se convierten a SDR.`}
                    </span>
                  </div>
                )}

                {aspectMismatch && activePreset?.kind === "social" && (
                  <div className="fill-row">
                    <div>
                      <div className="fill-label">Encuadre</div>
                      <div className="fill-hint">
                        {fill === "blur"
                          ? "Fondo difuminado y video centrado."
                          : fill === "fill"
                            ? cropActive && cropGeometryPreview?.axis
                              ? (
                                  <>
                                    Sección:{" "}
                                    {cropPositionLabel(
                                      cropFocus,
                                      cropGeometryPreview.axis,
                                    )}
                                    .{" "}
                                    <button
                                      type="button"
                                      className="crop-adjust-link"
                                      onClick={() => setCropModalOpen(true)}
                                    >
                                      Cambiar sección
                                    </button>
                                  </>
                                )
                              : "Recorta los lados para llenar el formato."
                            : "Añade barras negras y conserva el encuadre."}
                      </div>
                    </div>
                    <div className="segmented">
                      <button
                        type="button"
                        className={fill === "blur" ? "is-active" : ""}
                        onClick={() => chooseFill("blur")}
                      >
                        Difuminar
                      </button>
                      <button
                        type="button"
                        className={fill === "fill" ? "is-active" : ""}
                        onClick={() => chooseFill("fill")}
                      >
                        Recortar
                      </button>
                      <button
                        type="button"
                        className={fill === "fit" ? "is-active" : ""}
                        onClick={() => chooseFill("fit")}
                      >
                        Barras
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

          {media &&
            step !== "encoding" &&
            step !== "done" &&
            step !== "batch" && (
              <section className="panel">
                <div className="panel-title-row">
                  <h2>Calidad</h2>
                  <span className="panel-hint">
                    La calidad del máster, no la de entrega
                  </span>
                </div>
                <QualityPicker
                  quality={quality}
                  onChange={chooseQuality}
                  archiveCodec={effectiveArchiveCodec}
                  av1Available={av1Available}
                  onArchiveCodecChange={setArchiveCodec}
                />
                <div className="trim-row">
                  <div>
                    <div className="fill-label">Recorte</div>
                    <div className="fill-hint">
                      {trimLabel}
                      {trimLimit ? ` · máx. ${formatTimecode(trimLimit, 0)}` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={() => setTrimOpen(true)}
                  >
                    Ajustar
                  </button>
                </div>
              </section>
            )}

          {media &&
            step !== "encoding" &&
            step !== "done" &&
            step !== "batch" && (
              <section className="panel">
                <div className="panel-title-row">
                  <h2>Audio</h2>
                  <span className="panel-hint">
                    Nivelación y ruido de voz
                  </span>
                </div>
                <div className="audio-panel-field">
                  <span>Preset de nivelación</span>
                  <select
                    className="queue-level-select"
                    value={voiceLeveling}
                    disabled={engineBusy}
                    onChange={(event) =>
                      setVoiceLeveling(event.target.value as VoiceLevelPreset)
                    }
                  >
                    {voiceLevelOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="audio-panel-actions">
                  <button
                    type="button"
                    className="queue-action"
                    onClick={() => void analyzeVoice()}
                    disabled={
                      engineBusy ||
                      analyzingVoice ||
                      !(media.durationSec > 0)
                    }
                  >
                    {analyzingVoice ? (
                      <IconLoader size={13} className="spin" />
                    ) : (
                      <IconSpark size={13} />
                    )}
                    {analyzingVoice ? "Analizando voz…" : "Analizar voz"}
                  </button>
                </div>
                {voiceAnalysis && (
                  <div className="audio-panel-analysis">
                    <div>
                      Variación{" "}
                      <strong>{voiceAnalysis.variationLu.toFixed(1)} LU</strong>{" "}
                      · Recomendado{" "}
                      <strong>
                        {voiceLevelLabel(voiceAnalysis.suggestedPreset)}
                      </strong>
                    </div>
                    <div>
                      Voz {Math.round(voiceAnalysis.speechRatio * 100)}% ·
                      ruido {voiceAnalysis.noiseFloorDbfs.toFixed(1)} dBFS
                    </div>
                    {voiceAnalysis.suggestedPreset !== voiceLeveling && (
                      <button
                        type="button"
                        className="crop-adjust-link"
                        onClick={() =>
                          setVoiceLeveling(voiceAnalysis.suggestedPreset)
                        }
                      >
                        Usar{" "}
                        {voiceLevelLabel(voiceAnalysis.suggestedPreset)}
                      </button>
                    )}
                  </div>
                )}
                <label className="settings-check audio-panel-check">
                  <input
                    type="checkbox"
                    checked={voiceDenoise}
                    disabled={!rnnoiseInstalled && !voiceDenoise}
                    onChange={(event) => setVoiceDenoise(event.target.checked)}
                  />
                  <span>
                    Limpiar ruido del micrófono con IA (RNNoise)
                    {!rnnoiseInstalled && (
                      <em className="field-inline-hint">
                        {" "}
                        · instala el modelo en Ajustes → Herramientas
                      </em>
                    )}
                  </span>
                </label>
                <p className="queue-hint">
                  Reduce las diferencias de volumen entre frases y también
                  nivela la música. Se aplica al preparar este video.
                </p>
              </section>
            )}

          {media &&
            step !== "encoding" &&
            step !== "done" &&
            step !== "batch" && (
              <section className="panel">
                <div className="panel-title-row">
                  <h2>Herramientas de imagen</h2>
                  <span className="panel-hint">
                    Estabilización · análisis en CPU
                  </span>
                </div>
                <StabilizationControls
                  value={stabilization}
                  onChange={setStabilization}
                  catalog={catalog}
                  disabled={engineBusy}
                  analyzeRequest={{
                    path: media.path,
                    startSec: trim?.startSec ?? 0,
                    durationSec: Math.max(
                      0.01,
                      trim
                        ? trim.endSec - trim.startSec
                        : media.durationSec,
                    ),
                  }}
                />
              </section>
            )}

          {step === "done" && (
            <section className="panel done-left">
              <div className="panel-title-row">
                <h2>Otro formato</h2>
              </div>
              <p className="done-left-text">
                Prepara el mismo video para otra red sin volver a analizarlo.
              </p>
              <div className="quick-actions">
                {socialPresets
                  .filter((preset) => preset.id !== plan?.presetId)
                  .slice(0, 3)
                  .map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="quick-action"
                      onClick={() => {
                        setPresetId(preset.id);
                        setQuality("max");
                        setDone(null);
                        setProgress(null);
                        setNote(null);
                        setError(null);
                        setPlan(null);
                        setPlanError(null);
                        setStep("ready");
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
              </div>
            </section>
          )}
        </section>

        <aside className="column column-right">
          {step === "batch" && batch ? (
            <BatchCard
              jobs={batch}
              running={batchRunning}
              onCancel={() => void cancelBatch()}
              onOpenFolder={() => void openPath(batchFolder)}
              onEdit={editInEditor}
              onAnother={resetBatch}
            />
          ) : step === "encoding" && plan ? (
            <ProgressCard
              plan={plan}
              progress={progress}
              note={note}
              onCancel={() => void cancel()}
            />
          ) : step === "done" && done && plan ? (
            <ResultCard
              done={done}
              plan={plan}
              onOpenFolder={() => void openPath(dirName(done.outputPath))}
              onPreview={() =>
                setPreview({
                  path: done.outputPath,
                  title: fileName(done.outputPath),
                  poster: thumbnail,
                })
              }
              onEdit={() => editInEditor(done.outputPath)}
              onAnother={() => void pickFile()}
              vmafRequest={
                media
                  ? {
                      input: media.path,
                      output: done.outputPath,
                      presetId: plan.presetId,
                      fill,
                      orientation,
                      trim,
                      cropFocus,
                    }
                  : null
              }
              vmafDisabledReason={
                plan.hdr
                  ? "VMAF no está disponible para exportaciones HDR en esta fase."
                  : isStabilizationActive(stabilization)
                    ? "VMAF compara con el original sin estabilizar; no se muestra con estabilización en esta fase."
                    : null
              }
            />
          ) : (
            <>
              {error ? (
                <ErrorPanel
                  message={error}
                  canRetry={Boolean(media && plan)}
                  onRetry={() => void start()}
                  onPick={() => void pickFile()}
                />
              ) : (
                <>
                  <PlanSummary
                    plan={plan}
                    loading={planLoading}
                    onTrim={() => setTrimOpen(true)}
                    stabilization={stabilization}
                  />
                  <div className="action-stack">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={!canStart}
                      onClick={() => void start()}
                    >
                      {quality === "archive" ? (
                        <IconFilm size={18} />
                      ) : (
                        <IconSpark size={18} />
                      )}
                      <span>{startLabel}</span>
                      <IconArrowRight size={18} />
                    </button>
                    {quality !== "archive" && (
                      <button
                        type="button"
                        className="secondary-button batch-launch"
                        disabled={!canBatch}
                        onClick={startBatch}
                      >
                        <IconFilm size={16} />
                        <span>Preparar para todas las redes</span>
                      </button>
                    )}
                  </div>
                  {planError && <div className="inline-error">{planError}</div>}
                </>
              )}
              {!error && <TipCard />}
            </>
          )}
        </aside>
        </main>
      </div>

      <div
        className={`view-container ${view === "queue" ? "" : "view-hidden"}`}
      >
        <QueueView
          ref={queueRef}
          presets={presets}
          catalog={catalog}
          settings={settings}
          appBusy={
            step === "encoding" ||
            (step === "batch" && batchRunning) ||
            editorBusy ||
            studioBusy
          }
          dragging={dragging}
          onBusyChange={setQueueBusy}
          onCountChange={setQueueCount}
          onOpenFolder={(path) => void openPath(path)}
          onOpenFile={(path) => void openPath(path)}
          onEdit={editInEditor}
          onOpenSettings={() => setSettingsOpen(true)}
          setToast={setToast}
        />
      </div>

      <div
        className={`view-container ${view === "editor" ? "" : "view-hidden"}`}
      >
        <EditorView
          ref={editorRef}
          active={view === "editor"}
          dragging={dragging}
          appBusy={
            step === "encoding" ||
            (step === "batch" && batchRunning) ||
            queueBusy ||
            studioBusy
          }
          outputDir={settings?.outputDir ?? ""}
          encoderPreference={currentSettings.encoderPreference}
          onEncoderPreferenceChange={(preference) =>
            void changeEncoderPreference(preference)
          }
          catalog={catalog}
          onBusyChange={setEditorBusy}
          onCountChange={setEditorClipCount}
          onToast={setToast}
        />
      </div>

      <div
        className={`view-container ${view === "studio" ? "" : "view-hidden"}`}
      >
        <StudioView
          ref={studioRef}
          active={view === "studio"}
          dragging={dragging}
          appBusy={
            step === "encoding" ||
            (step === "batch" && batchRunning) ||
            queueBusy ||
            editorBusy
          }
          outputDir={settings?.outputDir ?? ""}
          onBusyChange={setStudioBusy}
          onCountChange={setStudioClipCount}
          onSendToEditor={sendStudioToEditor}
          onToast={setToast}
        />
      </div>

      <div
        className={`view-container ${view === "library" ? "" : "view-hidden"}`}
      >
        <LibraryView
          ref={libraryRef}
          active={view === "library"}
          dragging={dragging}
          onToast={setToast}
          onAddToEditor={addLibraryToEditor}
          onAddToStudio={addLibraryToStudio}
        />
      </div>

      <footer className="app-footer">
        <span className="footer-privacy">
          <IconLock size={13} /> 100 % local · Tus videos no se suben a ningún
          servidor
        </span>
        <span className="footer-meta">v0.1.0</span>
      </footer>
      </div>
      </div>
      <aside
        id="vc-editor-right-slot"
        className="editor-side-slot is-right"
        aria-label="Inspector"
      />
      <aside
        id="vc-studio-right-slot"
        className="editor-side-slot is-right"
        aria-label="Ajustes y herramientas de audio"
      />

      {trimOpen && media && (
        <TrimModal
          path={media.path}
          title={fileName(media.path)}
          durationSec={media.durationSec}
          maxDurationSec={trimLimit}
          initialTrim={
            trim ??
            (plan?.trimStartSec != null && plan.trimEndSec != null
              ? {
                  startSec: plan.trimStartSec,
                  endSec: plan.trimEndSec,
                }
              : null)
          }
          poster={thumbnail}
          onApply={(range) => {
            setTrim(range);
            setTrimOpen(false);
          }}
          onClose={() => setTrimOpen(false)}
          onOpenExternal={() => void openPath(media.path)}
        />
      )}

      {cropModalOpen &&
        media &&
        activePresetSize &&
        activePreset?.kind === "social" &&
        quality !== "archive" && (
          <CropModal
            path={media.path}
            title={fileName(media.path)}
            thumbnail={thumbnail}
            sourceWidth={media.displayWidth}
            sourceHeight={media.displayHeight}
            targetWidth={activePresetSize.width}
            targetHeight={activePresetSize.height}
            initialFocus={cropFocus}
            onApply={applyCrop}
            onClose={() => setCropModalOpen(false)}
          />
        )}

      {preview && (
        <VideoPreview
          path={preview.path}
          title={preview.title}
          poster={preview.poster ?? undefined}
          onClose={() => setPreview(null)}
          onOpenExternal={() => void openPath(preview.path)}
        />
      )}

      {settingsOpen && (
        <SettingsPanel
          settings={currentSettings}
          catalog={catalog}
          onClose={() => setSettingsOpen(false)}
          onSave={saveSettings}
          onOpenFolder={(path) => void openPath(path)}
        />
      )}
    </div>
  );
}

function hdrLabel(format?: string): string {
  switch (format) {
    case "hdr10":
      return "HDR10";
    case "hlg":
      return "HLG";
    case "dolbyVision":
      return "Dolby Vision";
    default:
      return "HDR";
  }
}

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
      return "Música / ambiente";
    case "auto":
      return "Automático";
    default:
      return "Desactivado";
  }
}

function TipCard() {
  return (
    <section className="tip-card">
      <div className="tip-head">
        <div className="tip-title">Cómo funciona</div>
        <span className="tip-badge">2–4× el bitrate de entrega</span>
      </div>
      <div className="tip-list">
        <div className="tip-item">
          <span className="tip-number">1</span>
          <span>Arrastra el video original. No lo comprimas antes.</span>
        </div>
        <div className="tip-item">
          <span className="tip-number">2</span>
          <span>Elige la red y la calidad. La app calcula el máster.</span>
        </div>
        <div className="tip-item">
          <span className="tip-number">3</span>
          <span>
            Sube el archivo resultante. La plataforma hará su compresión.
          </span>
        </div>
      </div>
    </section>
  );
}

function ErrorPanel({
  message,
  canRetry,
  onRetry,
  onPick,
}: {
  message: string;
  canRetry: boolean;
  onRetry: () => void;
  onPick: () => void;
}) {
  return (
    <section className="panel error-card">
      <div className="error-title">No se pudo completar</div>
      <div className="error-message">{message}</div>
      <div className="button-row">
        {canRetry && (
          <button
            type="button"
            className="primary-button small"
            onClick={onRetry}
          >
            <IconSpark size={15} /> Reintentar
          </button>
        )}
        <button type="button" className="secondary-button" onClick={onPick}>
          <IconVideo size={15} /> Elegir otro video
        </button>
      </div>
    </section>
  );
}

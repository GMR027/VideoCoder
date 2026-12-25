import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  forwardRef,
  startTransition,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  EncoderCatalog,
  EncoderPreference,
  MediaInfo,
  Preset,
  SceneCut,
} from "../types";
import type {
  AudioFileInfo,
  EditorAssetKind,
  EditorAudioClip,
  EditorAudioTrack,
  EditorCanvas,
  EditorClip,
  EditorExportFill,
  EditorExportQuality,
  EditorGraphic,
  EditorOutputFormat,
  EditorProject,
  EditorGraphicKind,
  EditorTitleClip,
  EditorTracker,
  EditorTransform,
  EditorTransition,
  EditorTonemap,
  EditorTransitionType,
  EditorViewHandle,
  BuiltinSticker,
  PreviewAcceleration,
  ReframeAnalysis,
  VisionAnalysis,
  VisionBox,
  WaveformData,
} from "./types";
import {
  appendStartForAudioTrack,
  audioStartForAudioTrack,
  autoReframeForBaseClip,
  defaultAudioTrackRole,
  defaultDucking,
  appendStartForTrack,
  assetFromMedia,
  assetMaxClipDuration,
  audioAssetFromFile,
  audioClipEnd,
  clipDuration,
  clipEnd,
  clipSourceSpan,
  createDefaultProject,
  defaultGraphic,
  ensureCanvasForFirstClip,
  findAsset,
  findAudioClip,
  findClip,
  findTitle,
  imageAssetFromMedia,
  imageStartForTrack,
  insertFreezeFrameClip,
  isBaseTrack,
  isClipActive,
  makeAudioClip,
  makeClip,
  makeTitle,
  MAX_TRANSITION_SEC,
  MIN_CLIP_SEC,
  MIN_TRANSITION_SEC,
  DEFAULT_PROJECT_NAME,
  nextAudioTrackName,
  nextVideoTrackName,
  normalizeAudioClipTiming,
  normalizeClipTiming,
  normalizeGraphic,
  normalizeProject,
  previousClipOnTrack,
  projectDuration,
  rippleDeleteAudioClip,
  rippleDeleteTitle,
  rippleDeleteVideoClip,
  scaleTitlesForCanvas,
  sliceProjectRange,
  sourceOffsetForClipElapsed,
  sourceOffsetToTimelineElapsed,
  splitAudioClip,
  splitVideoClip,
  trackIsLocked,
  transformAtClipTime,
  upsertTransformKeyframe,
} from "./project";
import { useEditorHistory } from "./useEditorHistory";
import { useProjectFile } from "../lib/useProjectFile";
import {
  ProjectDialogs,
  ProjectMenu,
  ProjectRecoveryBanner,
} from "../components/ProjectMenu";
import { EditorLibrary } from "./EditorLibrary";
import { EditorPreview, type EditorPreviewHandle } from "./EditorPreview";
import { EditorInspector } from "./EditorInspector";
import { EditorAudioInspector } from "./EditorAudioInspector";
import { EditorTitleInspector } from "./EditorTitleInspector";
import { EditorGraphicInspector } from "./EditorGraphicInspector";
import {
  EditorTimeline,
  DEFAULT_CLIP_LOOK,
  type ClipLook,
} from "./EditorTimeline";
import { moveVideoClip } from "./timelineEdit";
import { EditorCanvasDialog } from "./EditorCanvasDialog";
import { SceneDetectDialog } from "./SceneDetectDialog";
import { EditorExportDialog } from "./EditorExportDialog";
import { EditorExportQueueDialog } from "./EditorExportQueueDialog";
import { useEditorExportQueue } from "./useEditorExportQueue";
import { normalizeOutputFormat } from "./exportFormat";
import {
  PREVIEW_RESOLUTIONS,
  normalizePreviewResolution,
  previewHeightFor,
  type PreviewResolution,
} from "./previewResolution";
import { EditorRemoveAssetDialog } from "./EditorRemoveAssetDialog";
import { EditorRemoveLayerDialog } from "./EditorRemoveLayerDialog";
import { EditorTransitionDialog } from "./EditorTransitionDialog";
import { VideoPreview } from "../components/VideoPreview";
import { TrimModal, type TrimPlacement } from "../components/TrimModal";
import type { StudioHandoffPayload } from "../studio/types";
import {
  notifyLibraryChanged,
  type LibraryImportResult,
} from "../library/library";
import {
  dirName,
  encoderKindLabel,
  fileName,
  formatTimecode,
  newJobId,
} from "../lib/format";
import {
  IconChevronDown,
  IconFilm,
  IconEdit,
  IconLoader,
  IconRedo,
  IconSettings,
  IconSpark,
  IconUndo,
} from "../components/Icons";
import "./editor.css";

import { useTracking } from "./useTracking";
import { makeTracker } from "./tracking";

type Props = {
  active: boolean;
  dragging: boolean;
  appBusy: boolean;
  outputDir: string;
  encoderPreference: EncoderPreference;
  onEncoderPreferenceChange: (preference: EncoderPreference) => void;
  catalog: EncoderCatalog | null;
  onBusyChange: (busy: boolean) => void;
  onCountChange: (count: number) => void;
  onToast: (message: string) => void;
};

const VIDEO_FILTERS = [
  {
    name: "Video",
    extensions: ["mp4", "mov", "mkv", "webm", "avi", "m4v", "ts", "mts", "m2ts"],
  },
];

const AUDIO_FILTERS = [
  {
    name: "Audio",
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
    ],
  },
];

const IMAGE_FILTERS = [
  {
    name: "Imagen",
    extensions: ["jpg", "jpeg", "png", "webp", "gif", "apng"],
  },
];

const IMAGE_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "apng",
]);

const AUDIO_EXTENSIONS = new Set([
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
]);

function isAudioPath(path: string): boolean {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return AUDIO_EXTENSIONS.has(extension);
}

function isImagePath(path: string): boolean {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTENSIONS.has(extension);
}

type ToolsMode = "basic" | "advanced";
type EditorPrefs = {
  previewResolution: PreviewResolution;
  toolsMode: ToolsMode;
  clipLook: ClipLook;
};

/** Colores rápidos para la pista de video. */
const CLIP_COLORS = [
  "#3d6f8f",
  "#4f7a4a",
  "#8a5a2b",
  "#7a3f62",
  "#5b4f8f",
  "#9a8f86",
];

function normalizeClipLook(value: unknown): ClipLook {
  const raw = (value ?? {}) as Partial<ClipLook>;
  const brightness = Number(raw.brightness);
  return {
    mode: raw.mode === "color" ? "color" : "frames",
    brightness: Number.isFinite(brightness)
      ? Math.max(40, Math.min(200, brightness))
      : DEFAULT_CLIP_LOOK.brightness,
    color:
      typeof raw.color === "string" && /^#[0-9a-f]{6}$/i.test(raw.color)
        ? raw.color
        : DEFAULT_CLIP_LOOK.color,
  };
}

const EDITOR_PREFS_KEY = "vc-editor-prefs";
const EDITOR_LAYOUT_KEY = "vc-editor-layout";
const TIMELINE_MIN_HEIGHT = 120;
const PREVIEW_MIN_HEIGHT = 200;

interface EditorLayout {
  /** Altura máxima de la timeline en px; null = valor por defecto. */
  timelineHeight: number | null;
  /** Timeline plegada para dejar más espacio a la vista previa. */
  timelineCollapsed: boolean;
  /** Paneles laterales ocultos para ampliar la vista previa. */
  previewFocus: boolean;
}

function loadEditorLayout(): EditorLayout {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(EDITOR_LAYOUT_KEY) ?? "{}",
    ) as Partial<EditorLayout>;
    return {
      timelineHeight:
        typeof parsed.timelineHeight === "number" &&
        Number.isFinite(parsed.timelineHeight)
          ? Math.max(TIMELINE_MIN_HEIGHT, parsed.timelineHeight)
          : null,
      timelineCollapsed: parsed.timelineCollapsed === true,
      previewFocus: parsed.previewFocus === true,
    };
  } catch {
    return {
      timelineHeight: null,
      timelineCollapsed: false,
      previewFocus: false,
    };
  }
}

/**
 * Copia del proyecto abierto en el almacenamiento de sesión de la ventana:
 * sobrevive a recargas y a que el editor se vuelva a montar (por ejemplo, al
 * recargar el código en desarrollo), pero no a cerrar la app, que sigue
 * arrancando con un proyecto en blanco.
 */
const EDITOR_SESSION_KEY = "vc-editor-session-v1";

type EditorSession = {
  project: EditorProject;
  currentTime: number;
  /** Archivo del proyecto, si ya se guardó. */
  path: string | null;
  dirty: boolean;
};

function loadEditorSession(): EditorSession | null {
  try {
    const raw = window.sessionStorage.getItem(EDITOR_SESSION_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<EditorSession>;
    if (!parsed.project) {
      return null;
    }
    const time = Number(parsed.currentTime);
    return {
      project: normalizeProject(parsed.project),
      currentTime: Number.isFinite(time) ? Math.max(0, time) : 0,
      path: typeof parsed.path === "string" ? parsed.path : null,
      dirty: parsed.dirty !== false,
    };
  } catch {
    return null;
  }
}

function saveEditorSession(session: EditorSession) {
  try {
    window.sessionStorage.setItem(EDITOR_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Sin espacio o sin almacenamiento: no se recupera, pero se sigue.
  }
}

function loadEditorPrefs(): EditorPrefs {
  const fallback: EditorPrefs = {
    previewResolution: "auto",
    toolsMode: "advanced",
    clipLook: DEFAULT_CLIP_LOOK,
  };
  try {
    const raw = window.localStorage.getItem(EDITOR_PREFS_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<EditorPrefs>;
    const previewResolution = normalizePreviewResolution(
      parsed.previewResolution,
    );
    const toolsMode: ToolsMode =
      parsed.toolsMode === "basic" ? "basic" : "advanced";
    return {
      previewResolution,
      toolsMode,
      clipLook: normalizeClipLook(parsed.clipLook),
    };
  } catch {
    return fallback;
  }
}

export const EditorView = forwardRef<EditorViewHandle, Props>(function EditorView(
  {
    active,
    dragging,
    appBusy,
    outputDir,
    encoderPreference,
    onEncoderPreferenceChange,
    catalog,
    onBusyChange,
    onCountChange,
    onToast,
  },
  ref,
) {
  const history = useEditorHistory(createDefaultProject());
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
  } = history;

  const [loaded, setLoaded] = useState(false);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedAudioClipId, setSelectedAudioClipId] = useState<string | null>(
    null,
  );
  const [selectedTitleId, setSelectedTitleId] = useState<string | null>(null);
  const [selectedGraphicId, setSelectedGraphicId] = useState<string | null>(
    null,
  );
  const [stickers, setStickers] = useState<BuiltinSticker[]>([]);
  const [activeTrackId, setActiveTrackId] = useState("V1");
  const [activeAudioTrackId, setActiveAudioTrackId] = useState("A1");
  const [currentTime, setCurrentTime] = useState(0);
  const [inPoint, setInPoint] = useState<number | null>(null);
  const [outPoint, setOutPoint] = useState<number | null>(null);
  const [exportUseRange, setExportUseRange] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [pxPerSec, setPxPerSec] = useState(48);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [libraryRoot, setLibraryRoot] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [trimClipId, setTrimClipId] = useState<string | null>(null);
  const [timelineTrimming, setTimelineTrimming] = useState(false);
  const [sceneClipId, setSceneClipId] = useState<string | null>(null);
  const [libraryTrimAssetId, setLibraryTrimAssetId] = useState<string | null>(
    null,
  );
  const [transitionClipId, setTransitionClipId] = useState<string | null>(
    null,
  );
  const [removeAssetId, setRemoveAssetId] = useState<string | null>(null);
  const [removeTrackId, setRemoveTrackId] = useState<string | null>(null);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportQuality, setExportQuality] =
    useState<EditorExportQuality>("high");
  const [socialPresets, setSocialPresets] = useState<Preset[]>([]);
  const [exportTargetId, setExportTargetId] = useState("master");
  const [exportFill, setExportFill] = useState<EditorExportFill>("fit");
  const [exportFormat, setExportFormat] = useState<EditorOutputFormat>(() =>
    normalizeOutputFormat(null),
  );
  const [exportNormalizeAudio, setExportNormalizeAudio] = useState(true);
  const [exportExtraAudioTrackIds, setExportExtraAudioTrackIds] = useState<
    string[]
  >([]);
  const [exportTargetLufs, setExportTargetLufs] = useState(-14);
  const [exportTruePeakDbtp, setExportTruePeakDbtp] = useState(-1);
  const [exportTonemap, setExportTonemap] = useState<EditorTonemap>({
    algorithm: "hable",
    desat: 0,
    peak: 0,
  });
  const [prefs] = useState<EditorPrefs>(() => loadEditorPrefs());
  const [previewResolution, setPreviewResolution] = useState<PreviewResolution>(
    prefs.previewResolution,
  );
  const [toolsMode, setToolsMode] = useState<ToolsMode>(prefs.toolsMode);
  const [clipLook, setClipLook] = useState<ClipLook>(prefs.clipLook);
  const [layout] = useState<EditorLayout>(() => loadEditorLayout());
  const [timelineHeight, setTimelineHeight] = useState<number | null>(
    layout.timelineHeight,
  );
  const [timelineCollapsed, setTimelineCollapsed] = useState(
    layout.timelineCollapsed,
  );
  const [previewFocus, setPreviewFocus] = useState(layout.previewFocus);
  const editorViewRef = useRef<HTMLDivElement | null>(null);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const settingsMenuRef = useRef<HTMLDivElement | null>(null);
  const [acceleration, setAcceleration] =
    useState<PreviewAcceleration | null>(null);
  const previewHeight = previewHeightFor(previewResolution);
  const advanced = toolsMode === "advanced";
  const hardwareEncoders =
    catalog?.encoders.filter(
      (encoder) =>
        encoder.available &&
        encoder.codec === "h264" &&
        encoder.kind !== "software",
    ) ?? [];
  const hardwareAvailable =
    (acceleration?.preferred.hardware ?? false) ||
    hardwareEncoders.length > 0;
  const hardwareLabel = acceleration?.preferred.hardware
    ? acceleration.preferred.label
    : [...new Set(hardwareEncoders.map((encoder) => encoderKindLabel(encoder.kind)))]
        .join(" · ");
  const usage =
    encoderPreference === "software"
      ? {
          tone: "is-software",
          title: "En uso: CPU (software)",
          detail:
            "x264 / x265 y proxies de vista previa por procesador. Máxima compatibilidad.",
        }
      : encoderPreference === "hardware"
        ? hardwareAvailable
          ? {
              tone: "is-hardware",
              title: `En uso: GPU · ${hardwareLabel || "hardware"}`,
              detail: acceleration?.preferred.hardware
                ? `Decodificación ${acceleration.preferred.decoder} · Codificación ${acceleration.preferred.encoder}`
                : "Exportación y proxies con aceleración por hardware.",
            }
          : {
              tone: "is-software",
              title: "GPU no disponible · se usará CPU",
              detail:
                "No se detectó aceleración por hardware compatible en este equipo.",
            }
        : hardwareAvailable
          ? {
              tone: "is-hardware",
              title: "En uso: GPU + CPU (ambos)",
              detail: `${hardwareLabel || "GPU"} para acelerar y CPU como respaldo automático.${
                acceleration?.preferred.hardware
                  ? ` Codificación ${acceleration.preferred.encoder}.`
                  : ""
              }`,
            }
          : {
              tone: "is-software",
              title: "En uso: CPU (sin GPU compatible)",
              detail:
                "No se detectó aceleración por hardware; se usa software (libx264).",
            };
  const editorEncoder = useMemo(() => {
    if (exportFormat.videoCodec === "vp9") {
      return { name: "libvpx-vp9", kind: "software" as const };
    }
    if (!catalog) {
      return null;
    }
    const codec = exportFormat.videoCodec;
    const hardware = catalog.encoders.find(
      (encoder) =>
        encoder.available &&
        encoder.codec === codec &&
        encoder.kind !== "software",
    );
    const software = catalog.encoders.find(
      (encoder) =>
        encoder.available &&
        encoder.codec === codec &&
        encoder.kind === "software",
    );
    if (encoderPreference === "software" || exportFormat.tenBit) {
      return software ?? null;
    }
    return hardware ?? software ?? null;
  }, [catalog, encoderPreference, exportFormat.tenBit, exportFormat.videoCodec]);
  const softwareEncoderLabel = {
    h264: "H.264 software (x264)",
    hevc: "H.265 software (x265)",
    vp9: "VP9 software (libvpx)",
    av1: "AV1 software (SVT-AV1)",
  }[exportFormat.videoCodec];
  const editorEncoderLabel =
    editorEncoder && editorEncoder.kind !== "software"
      ? `${encoderKindLabel(editorEncoder.kind)} (${editorEncoder.name})`
      : softwareEncoderLabel;
  const [waveforms, setWaveforms] = useState<Record<string, WaveformData>>(
    {},
  );
  const [filmstrips, setFilmstrips] = useState<Record<string, string[]>>({});
  const [exportQueueOpen, setExportQueueOpen] = useState(false);
  const [exportPreview, setExportPreview] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState(DEFAULT_PROJECT_NAME);

  const loadedRef = useRef(false);
  const selectedClipRef = useRef<string | null>(null);
  const selectedAudioClipRef = useRef<string | null>(null);
  const selectedTitleRef = useRef<string | null>(null);
  const selectedGraphicRef = useRef<string | null>(null);
  const activeTrackRef = useRef(activeTrackId);
  const activeAudioTrackRef = useRef(activeAudioTrackId);
  const currentTimeRef = useRef(currentTime);
  const inPointRef = useRef<number | null>(inPoint);
  const outPointRef = useRef<number | null>(outPoint);
  const playingRef = useRef(playing);
  const previewRef = useRef<EditorPreviewHandle | null>(null);
  const pendingPathsRef = useRef<string[]>([]);
  const pendingStudioAudioRef = useRef<StudioHandoffPayload | null>(null);
  const applyStudioAudioRef = useRef<
    (payload: StudioHandoffPayload) => Promise<void>
  >(async () => {});
  const importingRef = useRef(false);
  const thumbLoadingRef = useRef<Set<string>>(new Set());
  const thumbAttemptedRef = useRef<Set<string>>(new Set());
  const waveformRequestedRef = useRef<Set<string>>(new Set());
  const filmstripRequestedRef = useRef<Set<string>>(new Set());
  const importPathsRef = useRef<(paths: string[], place: boolean) => Promise<void>>(
    async () => {},
  );
  const exportQueue = useEditorExportQueue({
    appBusy,
    onBusyChange,
    onToast,
  });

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

  const addLibraryPathToTimeline = useCallback((path: string) => {
    if (!path) {
      return;
    }
    void importPathsRef.current([path], true);
  }, []);

  const pendingExportCount = exportQueue.items.filter(
    (item) =>
      item.status === "pending" ||
      item.status === "rendering" ||
      item.status === "interrupted",
  ).length;
  useEffect(() => {
    try {
      window.localStorage.setItem(
        EDITOR_PREFS_KEY,
        JSON.stringify({ previewResolution, toolsMode, clipLook }),
      );
    } catch {
      // Sin persistencia local disponible.
    }
  }, [clipLook, previewResolution, toolsMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        EDITOR_LAYOUT_KEY,
        JSON.stringify({ timelineHeight, timelineCollapsed, previewFocus }),
      );
    } catch {
      // Sin persistencia local disponible.
    }
  }, [previewFocus, timelineCollapsed, timelineHeight]);

  // Divisor entre vista previa y timeline: arrastrar hacia abajo da más
  // altura a la vista previa; doble clic vuelve al reparto por defecto.
  const beginTimelineResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      const view = editorViewRef.current;
      const timeline = view?.querySelector<HTMLElement>(".editor-timeline");
      const main = view?.querySelector<HTMLElement>(".editor-main");
      if (!view || !timeline || !main) {
        return;
      }
      event.preventDefault();
      const startY = event.clientY;
      const startHeight = timeline.getBoundingClientRect().height;
      const available =
        startHeight + main.getBoundingClientRect().height - PREVIEW_MIN_HEIGHT;
      const maxHeight = Math.max(TIMELINE_MIN_HEIGHT, available);
      view.classList.add("is-resizing-split");
      const move = (moveEvent: PointerEvent) => {
        const next = startHeight - (moveEvent.clientY - startY);
        setTimelineHeight(
          Math.round(
            Math.min(maxHeight, Math.max(TIMELINE_MIN_HEIGHT, next)),
          ),
        );
      };
      const up = () => {
        view.classList.remove("is-resizing-split");
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    },
    [],
  );

  useEffect(() => {
    if (!settingsMenuOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (
        settingsMenuRef.current &&
        !settingsMenuRef.current.contains(event.target as Node)
      ) {
        setSettingsMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSettingsMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [settingsMenuOpen]);

  useEffect(() => {
    if (!settingsMenuOpen) {
      return;
    }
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
  }, [encoderPreference, settingsMenuOpen]);

  useEffect(() => {
    selectedClipRef.current = selectedClipId;
  }, [selectedClipId]);

  useEffect(() => {
    selectedAudioClipRef.current = selectedAudioClipId;
  }, [selectedAudioClipId]);

  useEffect(() => {
    selectedTitleRef.current = selectedTitleId;
  }, [selectedTitleId]);

  useEffect(() => {
    selectedGraphicRef.current = selectedGraphicId;
  }, [selectedGraphicId]);

  useEffect(() => {
    let disposed = false;
    invoke<BuiltinSticker[]>("list_builtin_stickers")
      .then((list) => {
        if (!disposed) {
          setStickers(list);
        }
      })
      .catch(() => {
        // Sin stickers integrados si falla el comando.
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    activeTrackRef.current = activeTrackId;
  }, [activeTrackId]);

  useEffect(() => {
    activeAudioTrackRef.current = activeAudioTrackId;
  }, [activeAudioTrackId]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  useEffect(() => {
    inPointRef.current = inPoint;
  }, [inPoint]);

  useEffect(() => {
    outPointRef.current = outPoint;
  }, [outPoint]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    setNameDraft(project.name);
  }, [project.name]);

  const selectedClip = useMemo(
    () => project.clips.find((clip) => clip.id === selectedClipId) ?? null,
    [project.clips, selectedClipId],
  );
  const selectedAsset = selectedClip
    ? findAsset(project, selectedClip.assetId)
    : null;
  const selectedMissing = selectedClip
    ? missing.has(selectedClip.assetId)
    : false;
  const selectedAudioClip = selectedAudioClipId
    ? findAudioClip(project, selectedAudioClipId)
    : null;
  const selectedAudioAsset = selectedAudioClip
    ? findAsset(project, selectedAudioClip.assetId)
    : null;
  const selectedAudioTrack = selectedAudioClip
    ? project.audioTracks.find(
        (track) => track.id === selectedAudioClip.trackId,
      ) ?? null
    : null;
  const selectedTitle = selectedTitleId
    ? findTitle(project, selectedTitleId)
    : null;
  const selectedGraphic = selectedGraphicId
    ? (project.graphics ?? []).find(
        (graphic) => graphic.id === selectedGraphicId,
      ) ?? null
    : null;
  const trimClip = trimClipId ? findClip(project, trimClipId) : null;
  const trimAsset = trimClip ? findAsset(project, trimClip.assetId) : null;
  const sceneClip = sceneClipId ? findClip(project, sceneClipId) : null;
  const sceneAsset = sceneClip ? findAsset(project, sceneClip.assetId) : null;
  const libraryTrimAsset = libraryTrimAssetId
    ? project.assets.find((asset) => asset.id === libraryTrimAssetId) ?? null
    : null;
  const transitionClip = transitionClipId
    ? findClip(project, transitionClipId)
    : null;
  const transitionPrevious = transitionClip
    ? previousClipOnTrack(project, transitionClip)
    : null;
  const removeAssetTarget = removeAssetId
    ? project.assets.find((asset) => asset.id === removeAssetId) ?? null
    : null;
  const removeTrackTarget = removeTrackId
    ? project.videoTracks.find((track) => track.id === removeTrackId) ?? null
    : null;
  const duration = projectDuration(project);
  const clampedInPoint =
    inPoint != null ? Math.max(0, Math.min(inPoint, duration)) : null;
  const clampedOutPoint =
    outPoint != null ? Math.max(0, Math.min(outPoint, duration)) : null;
  const rangeStart = clampedInPoint ?? 0;
  const rangeEnd = clampedOutPoint ?? duration;
  const hasRange =
    (clampedInPoint != null || clampedOutPoint != null) &&
    rangeEnd - rangeStart >= 0.1;
  const exportRange = hasRange
    ? { startSec: rangeStart, endSec: rangeEnd }
    : null;

  const usageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const clip of project.clips) {
      counts[clip.assetId] = (counts[clip.assetId] ?? 0) + 1;
      for (const { content } of clip.trackers) {
        if (content.assetId) {
          counts[content.assetId] = (counts[content.assetId] ?? 0) + 1;
        }
      }
    }
    for (const clip of project.audioClips) {
      counts[clip.assetId] = (counts[clip.assetId] ?? 0) + 1;
    }
    return counts;
  }, [project.audioClips, project.clips]);

  const canvasSourceAsset = useMemo(() => {
    const baseTrackId = project.videoTracks[0]?.id;
    const ordered = [...project.clips].sort(
      (left, right) => left.startSec - right.startSec,
    );
    const clip =
      ordered.find((item) => item.trackId === baseTrackId) ?? ordered[0];
    return clip ? findAsset(project, clip.assetId) : null;
  }, [project]);

  const applyCanvas = useCallback(
    (canvas: EditorCanvas) => {
      update((current) => {
        if (
          current.canvas.width === canvas.width &&
          current.canvas.height === canvas.height &&
          current.canvas.fps === canvas.fps &&
          current.canvas.auto === canvas.auto
        ) {
          return current;
        }
        return {
          ...current,
          canvas,
          titles: scaleTitlesForCanvas(
            current.titles,
            current.canvas.height,
            canvas.height,
          ),
        };
      });
      setCanvasOpen(false);
      onToast(
        `Lienzo actualizado a ${canvas.width}×${canvas.height} · ${canvas.fps} fps.`,
      );
    },
    [onToast, update],
  );

  const pausePlayback = useCallback(() => {
    previewRef.current?.pause();
    setPlaying(false);
  }, []);

  const seekTo = useCallback((time: number) => {
    const currentProject = projectRef.current;
    const maxTime = projectDuration(currentProject);
    const nextTime = Math.max(0, Math.min(time, Math.max(0.1, maxTime)));

    previewRef.current?.pause();
    setPlaying(false);
    setPreviewError(null);
    setCurrentTime(nextTime);
  }, []);

  const selectClip = useCallback(
    (clipId: string) => {
      pausePlayback();
      const clip = projectRef.current.clips.find((item) => item.id === clipId);
      if (!clip) {
        return;
      }
      setSelectedClipId(clipId);
      setSelectedAudioClipId(null);
      setSelectedTitleId(null);
      setSelectedGraphicId(null);
      setActiveTrackId(clip.trackId);
      setPreviewError(null);
    },
    [pausePlayback],
  );

  const selectAudioClip = useCallback(
    (clipId: string) => {
      pausePlayback();
      const clip = projectRef.current.audioClips.find(
        (item) => item.id === clipId,
      );
      if (!clip) {
        return;
      }
      setSelectedAudioClipId(clipId);
      setSelectedClipId(null);
      setSelectedTitleId(null);
      setSelectedGraphicId(null);
      setActiveAudioTrackId(clip.trackId);
      setPreviewError(null);
    },
    [pausePlayback],
  );

  const handlePlaybackTime = useCallback((time: number, urgent?: boolean) => {
    if (playingRef.current && !urgent) {
      // Durante la reproducción el resto del editor (inspector, línea de
      // tiempo) se actualiza como transición interrumpible: React cede el
      // hilo principal y nunca bloquea un fotograma de la vista previa.
      startTransition(() => {
        setCurrentTime(time);
      });
      return;
    }
    setCurrentTime(time);
  }, []);

  const handlePlaybackEnded = useCallback(() => {
    setPlaying(false);
    setCurrentTime(projectDuration(projectRef.current));
  }, []);

  const handlePlaybackError = useCallback((message?: string) => {
    previewRef.current?.pause();
    setPlaying(false);
    setPreviewError(
      message ??
        "No se pudo reproducir uno de los clips. Comprueba el códec o prueba con el reproductor del sistema.",
    );
  }, []);

  const resumeAfterRecoveryRef = useRef(false);

  const handlePlaybackBlocked = useCallback(() => {
    resumeAfterRecoveryRef.current = playingRef.current;
    previewRef.current?.pause();
    setPlaying(false);
    setPreviewError(null);
  }, []);

  const handlePlaybackReady = useCallback(() => {
    setPreviewError(null);
    // Solo reanuda tras un bloqueo. Si ya se está reproduciendo, reiniciar el
    // motor con el tiempo de React (hasta 250 ms atrasado) daba un salto atrás.
    if (resumeAfterRecoveryRef.current) {
      resumeAfterRecoveryRef.current = false;
      setPlaying(true);
      previewRef.current?.play(currentTimeRef.current);
    }
  }, []);

  const handleProxyPlay = useCallback(() => {
    setPreviewError(null);
    setCurrentTime(0);
    setPlaying(true);
    previewRef.current?.play(0);
  }, []);

  const togglePlay = useCallback(() => {
    if (playingRef.current) {
      pausePlayback();
      return;
    }

    const currentProject = projectRef.current;
    const duration = projectDuration(currentProject);
    if (duration <= 0) {
      return;
    }

    let start = currentTimeRef.current;
    if (start >= duration - 0.03) {
      start = 0;
      setCurrentTime(0);
    }

    setPreviewError(null);
    setPlaying(true);
    previewRef.current?.play(start);
  }, [pausePlayback]);

  const playSelectedClip = useCallback(() => {
    const clip = selectedClipRef.current
      ? projectRef.current.clips.find(
          (item) => item.id === selectedClipRef.current,
        ) ?? null
      : null;
    if (!clip) {
      togglePlay();
      return;
    }
    previewRef.current?.pause();
    setPlaying(false);
    setPreviewError(null);
    setCurrentTime(clip.startSec);
    setPlaying(true);
    previewRef.current?.play(clip.startSec);
  }, [togglePlay]);

  const arrangeClipsLive = useCallback(
    (clips: EditorClip[]) => {
      update((state) => ({ ...state, clips }), false);
    },
    [update],
  );

  const moveClipToTrack = useCallback(
    (trackId: string) => {
      const clipId = selectedClipRef.current;
      if (!clipId) {
        return;
      }
      const current = projectRef.current;
      const clip = findClip(current, clipId);
      if (!clip || trackIsLocked(current, clip.trackId)) {
        return;
      }
      if (trackIsLocked(current, trackId)) {
        onToast("La capa de destino está bloqueada.");
        return;
      }
      if (clip.trackId !== trackId) {
        update((state) => ({
          ...state,
          clips: moveVideoClip(state, clipId, trackId, clip.startSec),
        }));
      }
      setActiveTrackId(trackId);
    },
    [onToast, projectRef, update],
  );

  const updateClip = useCallback(
    (clipId: string, patch: Partial<EditorClip>) => {
      const current = projectRef.current;
      const clip = findClip(current, clipId);
      if (!clip || trackIsLocked(current, clip.trackId)) {
        return;
      }
      update((state) => ({
        ...state,
        clips: state.clips.map((item) =>
          item.id === clipId
            ? normalizeClipTiming({ ...item, ...patch })
            : item,
        ),
      }));
    },
    [projectRef, update],
  );

  const patchClipLive = useCallback(
    (clipId: string, patch: Partial<EditorClip>) => {
      const current = projectRef.current;
      const clip = findClip(current, clipId);
      if (!clip || trackIsLocked(current, clip.trackId)) {
        return;
      }
      update(
        (state) => ({
          ...state,
          clips: state.clips.map((item) =>
            item.id === clipId
              ? normalizeClipTiming({ ...item, ...patch })
              : item,
          ),
        }),
        false,
      );
    },
    [projectRef, update],
  );

  const patchAudioClipLive = useCallback(
    (clipId: string, patch: Partial<EditorAudioClip>) => {
      update(
        (current) => ({
          ...current,
          audioClips: current.audioClips.map((clip) =>
            clip.id === clipId
              ? normalizeAudioClipTiming({ ...clip, ...patch })
              : clip,
          ),
        }),
        false,
      );
    },
    [update],
  );

  const transformClipLive = useCallback(
    (clipId: string, transform: EditorTransform) => {
      const current = projectRef.current;
      const clip = findClip(current, clipId);
      if (!clip || trackIsLocked(current, clip.trackId)) {
        return;
      }
      if ((clip.transformKeyframes?.length ?? 0) > 0) {
        const elapsed = Math.max(
          0,
          Math.min(
            clipDuration(clip),
            currentTimeRef.current - clip.startSec,
          ),
        );
        const transformKeyframes = upsertTransformKeyframe(
          clip.transformKeyframes,
          elapsed,
          transform,
        );
        update(
          (state) => ({
            ...state,
            clips: state.clips.map((item) =>
              item.id === clipId
                ? normalizeClipTiming({ ...item, transformKeyframes })
                : item,
            ),
          }),
          false,
        );
        return;
      }
      update(
        (state) => ({
          ...state,
          clips: state.clips.map((item) =>
            item.id === clipId ? { ...item, transform } : item,
          ),
        }),
        false,
      );
    },
    [projectRef, update],
  );

  const changeTransformAtCursor = useCallback(
    (patch: Partial<EditorTransform>) => {
      const current = projectRef.current;
      const clipId = selectedClipRef.current;
      const clip = clipId ? findClip(current, clipId) : null;
      if (!clip || trackIsLocked(current, clip.trackId)) {
        return;
      }
      const elapsed = Math.max(
        0,
        Math.min(
          clipDuration(clip),
          currentTimeRef.current - clip.startSec,
        ),
      );
      const next: EditorTransform = {
        ...transformAtClipTime(clip, elapsed),
        ...patch,
      };
      if ((clip.transformKeyframes?.length ?? 0) > 0) {
        const transformKeyframes = upsertTransformKeyframe(
          clip.transformKeyframes,
          elapsed,
          next,
        );
        update((state) => ({
          ...state,
          clips: state.clips.map((item) =>
            item.id === clipId
              ? normalizeClipTiming({ ...item, transformKeyframes })
              : item,
          ),
        }));
      } else {
        update((state) => ({
          ...state,
          clips: state.clips.map((item) =>
            item.id === clipId
              ? normalizeClipTiming({ ...item, transform: next })
              : item,
          ),
        }));
      }
    },
    [projectRef, update],
  );

  const applyColorToAllClips = useCallback(() => {
    const current = projectRef.current;
    const clipId = selectedClipRef.current;
    const clip = clipId ? findClip(current, clipId) : null;
    if (!clip) {
      return;
    }
    const color = { ...clip.color };
    update((state) => ({
      ...state,
      clips: state.clips.map((item) => ({
        ...item,
        color: { ...color },
        lutPath: clip.lutPath,
        lutIntensity: clip.lutIntensity,
      })),
    }));
    onToast("Color y LUT aplicados a todos los clips.");
  }, [onToast, projectRef, update]);

  const changeColorLooks = useCallback(
    (looks: import("./types").EditorColorLook[]) => {
      update((state) => ({ ...state, colorLooks: looks }));
    },
    [update],
  );

  const changeChapters = useCallback(
    (chapters: import("./types").EditorChapter[]) => {
      update((state) => ({ ...state, chapters }));
    },
    [update],
  );

  const changeSubtitles = useCallback(
    (subtitles: import("./types").EditorSubtitleTrack[]) => {
      update((state) => ({ ...state, subtitles }));
    },
    [update],
  );

  const autoReframeSelectedClip = useCallback(
    async () => {
      const current = projectRef.current;
      const clipId = selectedClipRef.current;
      const clip = clipId ? findClip(current, clipId) : null;
      const asset = clip ? findAsset(current, clip.assetId) : null;
      if (!clip || !asset) {
        onToast("Selecciona un clip de la pista base para auto-reframe.");
        return;
      }
      if (isBaseTrack(current, clip.trackId) === false) {
        onToast(
          "El auto-reframe se aplica a clips de la pista base (V1).",
        );
        return;
      }
      if (asset.kind !== "video") {
        onToast("Selecciona un clip de video de la pista base.");
        return;
      }
      const sourceSpan = clipSourceSpan(clip);
      if (sourceSpan <= 0.05) {
        return;
      }
      onToast("Analizando el sujeto del clip…");
      try {
        const analysis = await invoke<ReframeAnalysis>("analyze_reframe", {
          path: asset.path,
          startSec: clip.trimStartSec,
          durationSec: sourceSpan,
        });
        const result = autoReframeForBaseClip(
          clip,
          asset,
          current.canvas,
          analysis,
        );
        if (!result) {
          onToast(
            "No se pudo calcular el auto-reframe para este clip.",
          );
          return;
        }
        update((state) => ({
          ...state,
          clips: state.clips.map((item) =>
            item.id === clip.id
              ? normalizeClipTiming({
                  ...item,
                  fit: result.fit,
                  transform: result.transform,
                  transformKeyframes: result.transformKeyframes,
                })
              : item,
          ),
        }));
        onToast(
          `Auto-reframe aplicado con ${result.transformKeyframes.length} keyframes. Ajusta el lienzo a 9:16 para exportar vertical.`,
        );
      } catch (error) {
        onToast(`No se pudo analizar el auto-reframe: ${String(error)}`);
      }
    },
    [onToast, projectRef, update],
  );

  const changeVideoFade = useCallback(
    (
      clipId: string,
      patch: {
        videoFadeInSec?: number;
        videoFadeOutSec?: number;
        audioFadeInSec?: number;
        audioFadeOutSec?: number;
      },
    ) => {
      const current = projectRef.current;
      const clip = findClip(current, clipId);
      if (!clip || trackIsLocked(current, clip.trackId)) {
        return;
      }
      update(
        (state) => ({
          ...state,
          clips: state.clips.map((item) =>
            item.id === clipId ? { ...item, ...patch } : item,
          ),
        }),
        false,
      );
    },
    [projectRef, update],
  );

  const changeAudioFade = useCallback(
    (
      clipId: string,
      patch: { fadeInSec?: number; fadeOutSec?: number },
    ) => {
      update(
        (current) => ({
          ...current,
          audioClips: current.audioClips.map((clip) =>
            clip.id === clipId ? { ...clip, ...patch } : clip,
          ),
        }),
        false,
      );
    },
    [update],
  );

  const updateAudioClip = useCallback(
    (clipId: string, patch: Partial<EditorAudioClip>) => {
      update((current) => ({
        ...current,
        audioClips: current.audioClips.map((clip) =>
          clip.id === clipId
            ? normalizeAudioClipTiming({ ...clip, ...patch })
            : clip,
        ),
      }));
    },
    [update],
  );

  const moveAudioClipLive = useCallback(
    (
      clipId: string,
      patch: { startSec?: number; trackId?: string },
    ) => {
      update(
        (current) => ({
          ...current,
          audioClips: current.audioClips.map((clip) =>
            clip.id === clipId
              ? {
                  ...clip,
                  startSec:
                    patch.startSec === undefined
                      ? clip.startSec
                      : Math.max(0, patch.startSec),
                  trackId: patch.trackId ?? clip.trackId,
                }
              : clip,
          ),
        }),
        false,
      );
    },
    [update],
  );

  const resizeAudioClipLive = useCallback(
    (resized: EditorAudioClip) => {
      update(
        (current) => ({
          ...current,
          audioClips: current.audioClips.map((clip) =>
            clip.id === resized.id ? resized : clip,
          ),
        }),
        false,
      );
    },
    [update],
  );

  const moveAudioClipToTrack = useCallback(
    (trackId: string) => {
      const clipId = selectedAudioClipRef.current;
      if (!clipId) {
        return;
      }
      update((current) => ({
        ...current,
        audioClips: current.audioClips.map((clip) =>
          clip.id === clipId ? { ...clip, trackId } : clip,
        ),
      }));
      setActiveAudioTrackId(trackId);
    },
    [update],
  );

  const removeSelectedAudioClip = useCallback(() => {
    const clipId = selectedAudioClipRef.current;
    if (!clipId) {
      return;
    }
    pausePlayback();
    update((current) => ({
      ...current,
      audioClips: current.audioClips.filter((clip) => clip.id !== clipId),
    }));
    setSelectedAudioClipId(null);
  }, [pausePlayback, update]);

  const addAudioTrack = useCallback(() => {
    let created = "";
    update((current) => {
      const name = nextAudioTrackName(current);
      created = name;
      return {
        ...current,
        audioTracks: [
          ...current.audioTracks,
          {
            id: name,
            name,
            volume: 1,
            muted: false,
            role: defaultAudioTrackRole(),
            ducking: defaultDucking(),
          },
        ],
      };
    });
    if (created) {
      setActiveAudioTrackId(created);
      onToast(`Pista de audio ${created} añadida.`);
    }
  }, [onToast, update]);

  const toggleAudioTrackMuted = useCallback(
    (trackId: string) => {
      update((current) => ({
        ...current,
        audioTracks: current.audioTracks.map((track) =>
          track.id === trackId ? { ...track, muted: !track.muted } : track,
        ),
      }));
    },
    [update],
  );

  const playSelectedAudio = useCallback(() => {
    const clip = selectedAudioClipRef.current
      ? findAudioClip(projectRef.current, selectedAudioClipRef.current)
      : null;
    if (!clip) {
      togglePlay();
      return;
    }
    previewRef.current?.pause();
    setPlaying(false);
    setPreviewError(null);
    setCurrentTime(clip.startSec);
    setPlaying(true);
    previewRef.current?.play(clip.startSec);
  }, [togglePlay]);

  const selectTitle = useCallback(
    (titleId: string) => {
      pausePlayback();
      const title = findTitle(projectRef.current, titleId);
      if (!title) {
        return;
      }
      setSelectedTitleId(titleId);
      setSelectedClipId(null);
      setSelectedAudioClipId(null);
      setSelectedGraphicId(null);
      setPreviewError(null);
    },
    [pausePlayback],
  );

  const addTitle = useCallback(() => {
    pausePlayback();
    const title = makeTitle(currentTimeRef.current);
    update((current) => ({
      ...current,
      titles: [...current.titles, title],
    }));
    setSelectedTitleId(title.id);
    setSelectedClipId(null);
    setSelectedAudioClipId(null);
    setSelectedGraphicId(null);
    setCurrentTime(title.startSec);
    setPreviewError(null);
  }, [pausePlayback, update]);

  const updateTitle = useCallback(
    (titleId: string, patch: Partial<EditorTitleClip>) => {
      update((current) => ({
        ...current,
        titles: current.titles.map((title) =>
          title.id === titleId ? { ...title, ...patch } : title,
        ),
      }));
    },
    [update],
  );

  const changeTitleLive = useCallback(
    (titleId: string, patch: Partial<EditorTitleClip>) => {
      update(
        (current) => ({
          ...current,
          titles: current.titles.map((title) =>
            title.id === titleId ? { ...title, ...patch } : title,
          ),
        }),
        false,
      );
    },
    [update],
  );

  const removeSelectedTitle = useCallback(() => {
    const titleId = selectedTitleRef.current;
    if (!titleId) {
      return;
    }
    pausePlayback();
    update((current) => ({
      ...current,
      titles: current.titles.filter((title) => title.id !== titleId),
    }));
    setSelectedTitleId(null);
  }, [pausePlayback, update]);

  const playSelectedTitle = useCallback(() => {
    const title = selectedTitleRef.current
      ? findTitle(projectRef.current, selectedTitleRef.current)
      : null;
    if (!title) {
      togglePlay();
      return;
    }
    previewRef.current?.pause();
    setPlaying(false);
    setSelectedTitleId(title.id);
    setSelectedClipId(null);
    setSelectedAudioClipId(null);
    setCurrentTime(title.startSec);
    setPlaying(true);
    previewRef.current?.play(title.startSec);
  }, [togglePlay]);

  const selectGraphic = useCallback(
    (graphicId: string) => {
      pausePlayback();
      const graphic = (projectRef.current.graphics ?? []).find(
        (item) => item.id === graphicId,
      );
      if (!graphic) {
        return;
      }
      setSelectedGraphicId(graphicId);
      setSelectedClipId(null);
      setSelectedAudioClipId(null);
      setSelectedTitleId(null);
      setPreviewError(null);
    },
    [pausePlayback],
  );

  const addGraphic = useCallback(
    (kind: EditorGraphicKind, extras: Record<string, unknown> = {}) => {
      pausePlayback();
      const start = currentTimeRef.current;
      const graphic = defaultGraphic(kind, start, {
        ...extras,
        endSec: start + 3,
      } as Partial<EditorGraphic>);
      update((current) => ({
        ...current,
        graphics: [...(current.graphics ?? []), graphic],
      }));
      setSelectedGraphicId(graphic.id);
      setSelectedClipId(null);
      setSelectedAudioClipId(null);
      setSelectedTitleId(null);
      setPreviewError(null);
      onToast("Gráfico añadido en el cursor. Ajusta su estilo y posición en el Inspector.");
    },
    [onToast, pausePlayback, update],
  );

  const updateGraphic = useCallback(
    (graphicId: string, patch: Partial<EditorGraphic>) => {
      update((current) => ({
        ...current,
        graphics: (current.graphics ?? []).map((graphic) =>
          graphic.id === graphicId
            ? normalizeGraphic({ ...graphic, ...patch }, 86400) ?? graphic
            : graphic,
        ),
      }));
    },
    [update],
  );

  const changeGraphicLive = useCallback(
    (graphicId: string, patch: Partial<EditorGraphic>) => {
      update(
        (current) => ({
          ...current,
          graphics: (current.graphics ?? []).map((graphic) =>
            graphic.id === graphicId ? { ...graphic, ...patch } : graphic,
          ),
        }),
        false,
      );
    },
    [update],
  );

  const removeSelectedGraphic = useCallback(() => {
    const graphicId = selectedGraphicRef.current;
    if (!graphicId) {
      return;
    }
    pausePlayback();
    update((current) => ({
      ...current,
      graphics: (current.graphics ?? []).filter(
        (graphic) => graphic.id !== graphicId,
      ),
    }));
    setSelectedGraphicId(null);
  }, [pausePlayback, update]);

  const playSelectedGraphic = useCallback(() => {
    const graphic = selectedGraphicRef.current
      ? (projectRef.current.graphics ?? []).find(
          (item) => item.id === selectedGraphicRef.current,
        ) ?? null
      : null;
    if (!graphic) {
      togglePlay();
      return;
    }
    previewRef.current?.pause();
    setPlaying(false);
    setSelectedGraphicId(graphic.id);
    setSelectedClipId(null);
    setSelectedAudioClipId(null);
    setSelectedTitleId(null);
    setCurrentTime(graphic.startSec);
    setPlaying(true);
    previewRef.current?.play(graphic.startSec);
  }, [togglePlay]);

  const openTrimClip = useCallback(() => {
    if (!selectedClipRef.current) {
      return;
    }
    pausePlayback();
    setLibraryTrimAssetId(null);
    setTrimClipId(selectedClipRef.current);
  }, [pausePlayback]);

  const openLibraryTrim = useCallback(
    (assetId: string) => {
      const asset = findAsset(projectRef.current, assetId);
      if (!asset || asset.kind === "image" || missing.has(assetId)) {
        return;
      }
      if (asset.durationSec < MIN_CLIP_SEC) {
        onToast("El archivo es demasiado corto para recortar.");
        return;
      }
      pausePlayback();
      setTrimClipId(null);
      setLibraryTrimAssetId(assetId);
    },
    [missing, onToast, pausePlayback, projectRef],
  );

  const openTransition = useCallback(
    (clipId: string) => {
      const current = projectRef.current;
      const clip = findClip(current, clipId);
      if (!clip) {
        return;
      }
      if (trackIsLocked(current, clip.trackId)) {
        onToast("La capa está bloqueada. Desbloquéala para editar transiciones.");
        return;
      }
      pausePlayback();
      setTransitionClipId(clipId);
    },
    [onToast, pausePlayback, projectRef],
  );

  const applyTransition = useCallback(
    (type: EditorTransitionType, durationSec: number) => {
      const clip = transitionClipId
        ? findClip(projectRef.current, transitionClipId)
        : null;
      if (!clip) {
        setTransitionClipId(null);
        return;
      }
      if (trackIsLocked(projectRef.current, clip.trackId)) {
        setTransitionClipId(null);
        onToast("La capa está bloqueada. Desbloquéala para editar transiciones.");
        return;
      }
      const previous = previousClipOnTrack(projectRef.current, clip);
      if (!previous) {
        setTransitionClipId(null);
        return;
      }
      const maxDuration = Math.max(
        MIN_TRANSITION_SEC,
        Math.min(
          MAX_TRANSITION_SEC,
          clipDuration(previous),
          clipDuration(clip),
        ),
      );
      const appliedDuration = Math.max(
        MIN_TRANSITION_SEC,
        Math.min(durationSec, maxDuration),
      );
      const startSec = Math.max(
        0,
        clipEnd(previous) - appliedDuration,
      );

      update((current) => ({
        ...current,
        clips: current.clips.map((item) =>
          item.id === clip.id
            ? {
                ...item,
                startSec,
                transitionIn: {
                  type,
                  durationSec: appliedDuration,
                },
              }
            : item,
        ),
      }));
      setTransitionClipId(null);
    },
    [onToast, projectRef, transitionClipId, update],
  );

  const toggleClipMuted = useCallback(
    (clipId: string) => {
      const current = projectRef.current;
      const clip = findClip(current, clipId);
      if (!clip) {
        return;
      }
      if (trackIsLocked(current, clip.trackId)) {
        onToast("La capa está bloqueada. Desbloquéala para silenciar el clip.");
        return;
      }
      updateClip(clipId, { muted: !clip.muted });
    },
    [onToast, projectRef, updateClip],
  );

  const applyTransitionToTrack = useCallback(
    (type: EditorTransitionType, durationSec: number) => {
      const current = projectRef.current;
      const clip = transitionClipId
        ? findClip(current, transitionClipId)
        : null;
      if (!clip) {
        setTransitionClipId(null);
        return;
      }
      if (trackIsLocked(current, clip.trackId)) {
        setTransitionClipId(null);
        onToast("La capa está bloqueada. Desbloquéala para editar transiciones.");
        return;
      }
      const trackClips = current.clips
        .filter((item) => item.trackId === clip.trackId)
        .sort((left, right) => left.startSec - right.startSec);
      if (trackClips.length < 2) {
        setTransitionClipId(null);
        onToast(
          "La pista necesita al menos dos clips para aplicar transiciones.",
        );
        return;
      }
      const requested = Math.max(
        MIN_TRANSITION_SEC,
        Math.min(durationSec, MAX_TRANSITION_SEC),
      );
      const updated = new Map<string, EditorClip>();
      let previous = trackClips[0];
      for (let index = 1; index < trackClips.length; index += 1) {
        const item = trackClips[index];
        const maxDuration = Math.max(
          MIN_TRANSITION_SEC,
          Math.min(
            MAX_TRANSITION_SEC,
            clipDuration(previous),
            clipDuration(item),
          ),
        );
        const appliedDuration = Math.max(
          MIN_TRANSITION_SEC,
          Math.min(requested, maxDuration),
        );
        const startSec = Math.max(0, clipEnd(previous) - appliedDuration);
        const nextClip: EditorClip = {
          ...item,
          startSec,
          transitionIn: {
            type,
            durationSec: appliedDuration,
          },
        };
        updated.set(nextClip.id, nextClip);
        previous = nextClip;
      }
      update((state) => ({
        ...state,
        clips: state.clips.map((item) => updated.get(item.id) ?? item),
      }));
      const cuts = trackClips.length - 1;
      setTransitionClipId(null);
      onToast(
        `Transición aplicada a ${cuts} ${cuts === 1 ? "corte" : "cortes"} de la pista.`,
      );
    },
    [onToast, projectRef, transitionClipId, update],
  );

  const removeTransition = useCallback(() => {
    const clip = transitionClipId
      ? findClip(projectRef.current, transitionClipId)
      : null;
    if (!clip) {
      setTransitionClipId(null);
      return;
    }
    if (trackIsLocked(projectRef.current, clip.trackId)) {
      setTransitionClipId(null);
      onToast("La capa está bloqueada. Desbloquéala para editar transiciones.");
      return;
    }
    const previous = previousClipOnTrack(projectRef.current, clip);
    const transition: EditorTransition | null =
      clip.transitionIn ?? null;
    const appliedStart =
      previous && transition
        ? Math.max(0, clipEnd(previous) - transition.durationSec)
        : null;
    const restoreStart =
      previous &&
      transition &&
      Math.abs(clip.startSec - (appliedStart ?? clip.startSec)) < 0.02;

    update((current) => ({
      ...current,
      clips: current.clips.map((item) =>
        item.id === clip.id
          ? {
              ...item,
              startSec:
                restoreStart && previous
                  ? clipEnd(previous)
                  : item.startSec,
              transitionIn: null,
            }
          : item,
      ),
    }));
    setTransitionClipId(null);
  }, [onToast, projectRef, transitionClipId, update]);

  const applyTrimRange = useCallback(
    (range: { startSec: number; endSec: number }) => {
      const current = projectRef.current;
      const clip = trimClipId ? findClip(current, trimClipId) : null;
      const asset = clip ? findAsset(current, clip.assetId) : null;
      if (!clip || !asset) {
        setTrimClipId(null);
        return;
      }
      if (trackIsLocked(current, clip.trackId)) {
        setTrimClipId(null);
        onToast("La capa está bloqueada. Desbloquéala para recortar.");
        return;
      }

      const requestedDelta = range.startSec - clip.trimStartSec;
      const minDelta = Math.max(-clip.startSec, -clip.trimStartSec);
      const maxDelta =
        range.endSec - MIN_CLIP_SEC - clip.trimStartSec;
      const appliedDelta = Math.max(
        minDelta,
        Math.min(requestedDelta, maxDelta),
      );
      const trimStart = clip.trimStartSec + appliedDelta;
      const startSec = clip.startSec + appliedDelta;
      const trimEnd = Math.max(
        trimStart + MIN_CLIP_SEC,
        Math.min(range.endSec, assetMaxClipDuration(asset)),
      );

      update((projectState) => ({
        ...projectState,
        clips: projectState.clips.map((item) =>
          item.id === clip.id
            ? normalizeClipTiming({
                ...item,
                startSec,
                trimStartSec: trimStart,
                trimEndSec: trimEnd,
              })
            : item,
        ),
      }));
      setTrimClipId(null);
    },
    [onToast, projectRef, trimClipId, update],
  );

  const applyLibraryTrim = useCallback(
    (
      assetId: string,
      range: { startSec: number; endSec: number },
      trackId: string,
      placement: TrimPlacement,
    ) => {
      const current = projectRef.current;
      const asset = findAsset(current, assetId);
      if (!asset || asset.kind === "image") {
        setLibraryTrimAssetId(null);
        return;
      }

      const cursor = Math.max(0, currentTimeRef.current);
      const maxDuration = assetMaxClipDuration(asset);
      const trimStart = Math.max(
        0,
        Math.min(range.startSec, Math.max(0, maxDuration - MIN_CLIP_SEC)),
      );
      const trimEnd = Math.max(
        trimStart + MIN_CLIP_SEC,
        Math.min(range.endSec, maxDuration),
      );
      const duration = trimEnd - trimStart;

      if (asset.kind === "audio") {
        const track = current.audioTracks.find((entry) => entry.id === trackId);
        if (!track) {
          setLibraryTrimAssetId(null);
          return;
        }
        const start =
          placement === "end"
            ? appendStartForAudioTrack(current, trackId)
            : audioStartForAudioTrack(current, trackId, cursor, duration);
        const fallback =
          placement === "cursor" && Math.abs(start - cursor) > 0.001;
        pausePlayback();
        const clip = normalizeAudioClipTiming({
          ...makeAudioClip(asset, trackId, start),
          trimStartSec: trimStart,
          trimEndSec: trimEnd,
        });
        update((state) => ({
          ...state,
          audioClips: [...state.audioClips, clip],
        }));
        setSelectedAudioClipId(clip.id);
        setSelectedClipId(null);
        setSelectedTitleId(null);
        setSelectedGraphicId(null);
        setActiveAudioTrackId(trackId);
        setCurrentTime(start);
        setPreviewError(null);
        setLibraryTrimAssetId(null);
        onToast(
          `Recorte añadido a ${track.name}${
            fallback
              ? " (el cursor estaba ocupado; se añadió al final)"
              : ""
          }.`,
        );
        return;
      }

      const track = current.videoTracks.find((entry) => entry.id === trackId);
      if (!track) {
        setLibraryTrimAssetId(null);
        return;
      }
      if (track.locked) {
        setLibraryTrimAssetId(null);
        onToast("La capa está bloqueada. Desbloquéala para añadir el recorte.");
        return;
      }
      const start =
        placement === "end"
          ? appendStartForTrack(current, trackId)
          : imageStartForTrack(current, trackId, cursor, duration);
      const fallback =
        placement === "cursor" && Math.abs(start - cursor) > 0.001;
      pausePlayback();
      const canvas = ensureCanvasForFirstClip(current, asset, trackId);
      const titles = scaleTitlesForCanvas(
        current.titles,
        current.canvas.height,
        canvas.height,
      );
      const clip = normalizeClipTiming({
        ...makeClip({ ...current, canvas }, asset, trackId, start),
        trimStartSec: trimStart,
        trimEndSec: trimEnd,
      });
      update((state) => ({
        ...state,
        canvas,
        titles,
        clips: [...state.clips, clip],
      }));
      setSelectedClipId(clip.id);
      setSelectedAudioClipId(null);
      setSelectedTitleId(null);
      setSelectedGraphicId(null);
      setActiveTrackId(trackId);
      setCurrentTime(start);
      setPreviewError(null);
      setLibraryTrimAssetId(null);
      onToast(
        `Recorte añadido a ${track.name}${
          fallback ? " (el cursor estaba ocupado; se añadió al final)" : ""
        }.`,
      );
    },
    [onToast, pausePlayback, projectRef, update],
  );

  const removeSelectedClip = useCallback(() => {
    const clipId = selectedClipRef.current;
    if (!clipId) {
      return;
    }
    const current = projectRef.current;
    const clip = findClip(current, clipId);
    if (!clip) {
      return;
    }
    if (trackIsLocked(current, clip.trackId)) {
      onToast("La capa está bloqueada. Desbloquéala para quitar el clip.");
      return;
    }
    pausePlayback();
    update((state) => ({
      ...state,
      clips: state.clips.filter((item) => item.id !== clipId),
    }));
    setSelectedClipId(null);
    setPreviewError(null);
  }, [onToast, pausePlayback, projectRef, update]);

  const splitAtPlayhead = useCallback(() => {
    const current = projectRef.current;
    const time = currentTimeRef.current;
    const insideVideo = (clip: EditorClip) =>
      time > clip.startSec + 0.0001 && time < clipEnd(clip) - 0.0001;
    const insideAudio = (clip: EditorAudioClip) =>
      time > clip.startSec + 0.0001 && time < audioClipEnd(clip) - 0.0001;
    const selectedVideo = selectedClipRef.current
      ? findClip(current, selectedClipRef.current)
      : null;
    const selectedAudio = selectedAudioClipRef.current
      ? findAudioClip(current, selectedAudioClipRef.current)
      : null;

    const tryVideo = (clip: EditorClip | null): boolean => {
      if (!clip || !insideVideo(clip)) {
        return false;
      }
      if (trackIsLocked(current, clip.trackId)) {
        onToast("La capa está bloqueada. Desbloquéala para dividir.");
        return true;
      }
      const result = splitVideoClip(current, clip.id, time);
      if (!result) {
        onToast("El cursor está demasiado cerca del borde del clip.");
        return true;
      }
      pausePlayback();
      update(() => result.project);
      setSelectedClipId(result.newClipId);
      setSelectedAudioClipId(null);
      setSelectedTitleId(null);
      setSelectedGraphicId(null);
      setPreviewError(null);
      return true;
    };

    const tryAudio = (clip: EditorAudioClip | null): boolean => {
      if (!clip || !insideAudio(clip)) {
        return false;
      }
      const result = splitAudioClip(current, clip.id, time);
      if (!result) {
        onToast("El cursor está demasiado cerca del borde del audio.");
        return true;
      }
      pausePlayback();
      update(() => result.project);
      setSelectedAudioClipId(result.newClipId);
      setSelectedClipId(null);
      setSelectedTitleId(null);
      setSelectedGraphicId(null);
      setPreviewError(null);
      return true;
    };

    if (selectedVideo && insideVideo(selectedVideo)) {
      tryVideo(selectedVideo);
      return;
    }
    if (selectedAudio && insideAudio(selectedAudio)) {
      tryAudio(selectedAudio);
      return;
    }
    const activeVideo =
      current.clips.find(
        (clip) =>
          clip.trackId === activeTrackRef.current && insideVideo(clip),
      ) ?? null;
    if (tryVideo(activeVideo)) {
      return;
    }
    const activeAudio =
      current.audioClips.find(
        (clip) =>
          clip.trackId === activeAudioTrackRef.current &&
          insideAudio(clip),
      ) ?? null;
    if (tryAudio(activeAudio)) {
      return;
    }
    if (selectedVideo) {
      onToast(
        "Coloca el cursor dentro del clip seleccionado para dividirlo.",
      );
    } else if (selectedAudio) {
      onToast(
        "Coloca el cursor dentro del audio seleccionado para dividirlo.",
      );
    } else {
      onToast("Coloca el cursor sobre un clip para dividirlo.");
    }
  }, [onToast, pausePlayback, projectRef, update]);

  const openSceneDetect = useCallback(() => {
    const current = projectRef.current;
    const clipId = selectedClipRef.current;
    if (!clipId) {
      onToast("Selecciona un clip de video para detectar escenas.");
      return;
    }
    const clip = findClip(current, clipId);
    if (!clip) {
      onToast("Selecciona un clip de video para detectar escenas.");
      return;
    }
    if (trackIsLocked(current, clip.trackId)) {
      onToast("La capa está bloqueada. Desbloquéala para detectar escenas.");
      return;
    }
    const asset = findAsset(current, clip.assetId);
    if (!asset || asset.kind !== "video") {
      onToast("Selecciona un clip de video (no una imagen).");
      return;
    }
    if ((clip.speedKeyframes?.length ?? 0) > 0) {
      onToast(
        "La detección de escenas no está disponible con rampas de velocidad en esta fase.",
      );
      return;
    }
    if (clipSourceSpan(clip) < 1.0) {
      onToast("El clip es demasiado corto para detectar escenas.");
      return;
    }
    pausePlayback();
    setSceneClipId(clipId);
  }, [onToast, pausePlayback]);

  const applySceneCuts = useCallback(
    (cuts: SceneCut[]) => {
      const clipId = sceneClipId;
      setSceneClipId(null);
      if (!clipId) {
        return;
      }
      const current = projectRef.current;
      const clip = findClip(current, clipId);
      if (!clip) {
        return;
      }
      if (trackIsLocked(current, clip.trackId)) {
        onToast("La capa está bloqueada. Desbloquéala para dividir escenas.");
        return;
      }
      const timelineCuts = cuts
        .map((cut) => {
          const offset = cut.timeSec - clip.trimStartSec;
          return clip.startSec + sourceOffsetToTimelineElapsed(clip, offset);
        })
        .sort((left, right) => left - right);
      let next = current;
      let rightClipId = clip.id;
      let applied = 0;
      for (const time of timelineCuts) {
        const rightClip = findClip(next, rightClipId);
        if (!rightClip) {
          break;
        }
        if (
          time <= rightClip.startSec + 0.05 ||
          time >= clipEnd(rightClip) - 0.05
        ) {
          continue;
        }
        const result = splitVideoClip(next, rightClipId, time);
        if (!result) {
          continue;
        }
        next = result.project;
        rightClipId = result.newClipId;
        applied += 1;
      }
      if (applied === 0) {
        onToast("No se pudo dividir el clip en los cortes detectados.");
        return;
      }
      update(() => next);
      onToast(
        `${applied} ${applied === 1 ? "corte aplicado" : "cortes aplicados"} · ${
          applied + 1
        } escenas`,
      );
    },
    [onToast, sceneClipId, update],
  );

  const separateAudioStems = useCallback(async () => {
    const current = projectRef.current;
    const clipId = selectedAudioClipRef.current;
    const clip = clipId ? findAudioClip(current, clipId) : null;
    const asset = clip ? findAsset(current, clip.assetId) : null;
    if (!clip || !asset || asset.kind !== "audio") {
      onToast("Selecciona un clip de audio externo para separar voz y música.");
      return;
    }
    const span = Math.max(0.1, clip.trimEndSec - clip.trimStartSec);
    onToast("Separando voz e instrumental…");
    try {
      const jobId = newJobId();
      const result = await invoke<{
        vocalsPath: string;
        instrumentalPath: string;
        note: string;
      }>("separate_stems", {
        jobId,
        input: asset.path,
        startSec: clip.trimStartSec,
        durationSec: span,
      });
      const [vocalsInfo, instInfo] = await Promise.all([
        invoke<AudioFileInfo>("probe_audio", { path: result.vocalsPath }),
        invoke<AudioFileInfo>("probe_audio", {
          path: result.instrumentalPath,
        }),
      ]);
      let createdId = "";
      update((state) => {
        const targetClip = state.audioClips.find((item) => item.id === clip.id);
        if (!targetClip) {
          return state;
        }
        const base = `stem-${Date.now().toString(36)}`;
        const vocalTrack: EditorAudioTrack = {
          id: `${base}-voz`,
          name: "Voz separada",
          volume: 1,
          muted: false,
          role: "voz",
          ducking: defaultDucking(),
        };
        const instTrack: EditorAudioTrack = {
          id: `${base}-inst`,
          name: "Instrumental",
          volume: 1,
          muted: false,
          role: "musica",
          ducking: defaultDucking(),
        };
        const vocalAsset = {
          ...audioAssetFromFile(vocalsInfo),
          name: "Voz separada",
        };
        const instAsset = {
          ...audioAssetFromFile(instInfo),
          name: "Instrumental",
        };
        const vocalClip = makeAudioClip(
          vocalAsset,
          vocalTrack.id,
          targetClip.startSec,
        );
        vocalClip.speed = targetClip.speed;
        vocalClip.volume = targetClip.volume;
        vocalClip.fadeInSec = targetClip.fadeInSec;
        vocalClip.fadeOutSec = targetClip.fadeOutSec;
        const instClip = makeAudioClip(
          instAsset,
          instTrack.id,
          targetClip.startSec,
        );
        instClip.speed = targetClip.speed;
        instClip.volume = targetClip.volume;
        instClip.fadeInSec = targetClip.fadeInSec;
        instClip.fadeOutSec = targetClip.fadeOutSec;
        createdId = vocalClip.id;
        return {
          ...state,
          assets: [...state.assets, vocalAsset, instAsset],
          audioTracks: [...state.audioTracks, vocalTrack, instTrack],
          audioClips: [
            ...state.audioClips.map((item) =>
              item.id === targetClip.id ? { ...item, muted: true } : item,
            ),
            vocalClip,
            instClip,
          ],
        };
      });
      if (createdId) {
        setSelectedAudioClipId(createdId);
      }
      onToast(result.note);
    } catch (error) {
      onToast(`No se pudo separar el audio: ${String(error)}`);
    }
  }, [onToast, projectRef, update]);

  const autoDetectPrivacy = useCallback(async () => {
    const current = projectRef.current;
    const clipId = selectedClipRef.current;
    const clip = clipId ? findClip(current, clipId) : null;
    const asset = clip ? findAsset(current, clip.assetId) : null;
    if (!clip || !asset || asset.kind !== "video") {
      onToast("Selecciona un clip de video para detectar caras y matrículas.");
      return;
    }
    if (trackIsLocked(current, clip.trackId)) {
      onToast("La capa está bloqueada. Desbloquéala para añadir zonas.");
      return;
    }
    const span = clipSourceSpan(clip);
    if (span < 0.2) {
      onToast("El clip es demasiado corto para detectar.");
      return;
    }
    pausePlayback();
    onToast("Detectando caras y matrículas con la visión local…");
    try {
      const analysis = await invoke<VisionAnalysis>("analyze_vision", {
        path: asset.path,
        startSec: clip.trimStartSec,
        durationSec: span,
        fps: 4,
        detectPlates: true,
      });
      const iou = (a: VisionBox, b: VisionBox) => {
        const x0 = Math.max(a.x, b.x);
        const y0 = Math.max(a.y, b.y);
        const x1 = Math.min(a.x + a.w, b.x + b.w);
        const y1 = Math.min(a.y + a.h, b.y + b.h);
        const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
        const union = a.w * a.h + b.w * b.h - inter;
        return union > 1e-7 ? inter / union : 0;
      };
      const pending: Array<{
        kind: string;
        lastTime: number;
        lastBox: VisionBox;
        samples: EditorTracker["samples"];
      }> = [];
      const frameInterval =
        analysis.fps > 0 ? 1 / analysis.fps : 0.25;
      for (const frame of analysis.frames) {
        const boxes = [...frame.boxes]
          .filter((box) => box.w * box.h >= 0.0006)
          .sort((left, right) => right.w * right.h - left.w * left.h);
        for (const box of boxes) {
          const quad = [
            box.x,
            box.y,
            box.x + box.w,
            box.y,
            box.x + box.w,
            box.y + box.h,
            box.x,
            box.y + box.h,
          ];
          const sample = {
            timeSec: frame.timeSec,
            quad,
            confidence: 1,
            manual: false,
          };
          const matched = pending.find(
            (entry) =>
              entry.kind === box.kind &&
              Math.abs(frame.timeSec - entry.lastTime) <= frameInterval * 3.5 &&
              iou(entry.lastBox, box) >= 0.18,
          );
          if (matched) {
            matched.samples.push(sample);
            matched.lastBox = box;
            matched.lastTime = frame.timeSec;
          } else {
            pending.push({
              kind: box.kind,
              lastTime: frame.timeSec,
              lastBox: box,
              samples: [sample],
            });
          }
        }
      }
      const created: EditorTracker[] = [];
      pending.forEach((entry, index) => {
        const first = entry.samples[0].quad;
        const corners = [
          [first[0], first[1]],
          [first[2], first[3]],
          [first[4], first[5]],
          [first[6], first[7]],
        ];
        const shape = {
          kind: "rect" as const,
          points: corners.map(([x, y]) => ({
            x,
            y,
            inX: 0,
            inY: 0,
            outX: 0,
            outY: 0,
          })),
        };
        const tracker = makeTracker(
          `privacy-${Date.now().toString(36)}-${index}`,
          `${entry.kind === "plate" ? "Matrícula" : "Cara"} ${index + 1}`,
          shape,
        );
        tracker.refQuad = first;
        tracker.startSec = Math.max(
          clip.trimStartSec,
          entry.samples[0].timeSec,
        );
        tracker.endSec = Math.min(
          clip.trimEndSec,
          entry.samples[entry.samples.length - 1].timeSec + frameInterval,
        );
        tracker.samples = entry.samples;
        tracker.content = {
          ...tracker.content,
          kind: "blur",
          strength: 0.85,
        };
        tracker.feather = 6;
        tracker.expand = 0.03;
        tracker.opacity = 1;
        created.push(tracker);
      });
      if (created.length === 0) {
        onToast("No se detectaron caras ni matrículas con los ajustes actuales.");
        return;
      }
      update((state) => ({
        ...state,
        clips: state.clips.map((item) =>
          item.id === clip.id
            ? { ...item, trackers: [...item.trackers, ...created] }
            : item,
        ),
      }));
      onToast(
        `${created.length} ${
          created.length === 1 ? "zona añadida" : "zonas añadidas"
        } en Seguimiento. Revisa la vista previa antes de exportar.`,
      );
    } catch (error) {
      onToast(
        `No se pudo detectar: ${String(error)}. Si falta Visión local, instálala en Ajustes → Herramientas.`,
      );
    }
  }, [onToast, pausePlayback, projectRef, update]);

  const restoreFacesSelectedClip = useCallback(async () => {
    const current = projectRef.current;
    const clipId = selectedClipRef.current;
    const clip = clipId ? findClip(current, clipId) : null;
    const asset = clip ? findAsset(current, clip.assetId) : null;
    if (!clip || !asset || asset.kind !== "video") {
      onToast("Selecciona un clip de video para mejorar sus rostros.");
      return;
    }
    if (trackIsLocked(current, clip.trackId)) {
      onToast("La capa está bloqueada. Desbloquéala para modificar el clip.");
      return;
    }
    onToast("Mejorando rostros con la visión local (puede tardar)…");
    try {
      const jobId = newJobId();
      const outputPath = await invoke<string>("enhance_faces", {
        jobId,
        input: asset.path,
        strength: 0.55,
      });
      const info = await invoke<MediaInfo>("probe_media", {
        path: outputPath,
      });
      const nextAsset = assetFromMedia(info);
      nextAsset.name = `${asset.name} · caras mejoradas`;
      update((state) => ({
        ...state,
        assets: [...state.assets, nextAsset],
        clips: state.clips.map((item) =>
          item.id === clip.id ? { ...item, assetId: nextAsset.id } : item,
        ),
      }));
      onToast("Rostros mejorados y clip actualizado. Se aplicó un filtro local suave (experimental).");
    } catch (error) {
      onToast(
        `No se pudieron mejorar las caras: ${String(error)}. Si falta Visión local, instálala en Ajustes → Herramientas.`,
      );
    }
  }, [onToast, projectRef, update]);

  const freezeSelectedFrame = useCallback(
    async (durationSec: number) => {
      const current = projectRef.current;
      const clipId = selectedClipRef.current;
      const clip = clipId ? findClip(current, clipId) : null;
      const asset = clip ? findAsset(current, clip.assetId) : null;
      if (!clip || !asset) {
        onToast("Selecciona un clip de video para congelar un fotograma.");
        return;
      }
      if (asset.kind === "image") {
        onToast(
          "Selecciona un clip de video (no una imagen) para congelar un fotograma.",
        );
        return;
      }
      const time = currentTimeRef.current;
      const clipEndTime = clipEnd(clip);
      if (time < clip.startSec - 0.001 || time > clipEndTime + 0.001) {
        onToast("Coloca el cursor dentro del clip seleccionado.");
        return;
      }
      const targetTime = Math.max(clip.startSec, Math.min(clipEndTime, time));
      const sourceSpan = clipSourceSpan(clip);
      const offset = Math.min(
        sourceSpan,
        sourceOffsetForClipElapsed(clip, targetTime - clip.startSec),
      );
      const sourceTime = Math.max(
        0,
        Math.min(
          Math.max(0, asset.durationSec - 0.02),
          clip.trimStartSec + offset,
        ),
      );
      pausePlayback();
      try {
        const framePath = await invoke<string>("capture_frame", {
          path: asset.path,
          timeSec: sourceTime,
          isHdr: asset.isHdr,
        });
        const result = insertFreezeFrameClip(
          projectRef.current,
          clip,
          targetTime,
          {
            path: framePath,
            name: `${asset.name} (fotograma).png`,
            width: asset.width,
            height: asset.height,
          },
          durationSec,
        );
        if (!result) {
          onToast(
            "No se pudo insertar el fotograma en esa posición. Aleja el cursor del borde del clip (mínimo 0.5 s) o colócalo al inicio/final.",
          );
          return;
        }
        update(() => result.project);
        setSelectedClipId(result.newClipId);
        setSelectedAudioClipId(null);
        setSelectedTitleId(null);
        setSelectedGraphicId(null);
        setActiveTrackId(clip.trackId);
        setCurrentTime(targetTime);
        setPreviewError(null);
        onToast(
          `Fotograma congelado durante ${Math.max(
            MIN_CLIP_SEC,
            durationSec,
          ).toFixed(1)} s.`,
        );
      } catch (error) {
        onToast(`No se pudo capturar el fotograma: ${String(error)}`);
      }
    },
    [onToast, pausePlayback, projectRef, update],
  );

  const rippleDeleteSelected = useCallback(() => {
    const current = projectRef.current;
    const graphicId = selectedGraphicRef.current;
    if (graphicId) {
      const graphic = (current.graphics ?? []).find(
        (item) => item.id === graphicId,
      );
      if (graphic) {
        const removed = Math.max(0, graphic.endSec - graphic.startSec);
        pausePlayback();
        update((state) => ({
          ...state,
          graphics: (state.graphics ?? [])
            .filter((item) => item.id !== graphicId)
            .map((item) =>
              item.startSec >= graphic.endSec - 0.0005
                ? {
                    ...item,
                    startSec: Math.max(0, item.startSec - removed),
                    endSec: Math.max(0, item.endSec - removed),
                  }
                : item,
            ),
        }));
        setSelectedGraphicId(null);
        onToast("Gráfico quitado y hueco cerrado.");
      }
      return;
    }
    const titleId = selectedTitleRef.current;
    if (titleId) {
      const next = rippleDeleteTitle(current, titleId);
      if (next) {
        pausePlayback();
        update(() => next);
        setSelectedTitleId(null);
        onToast("Título quitado y hueco cerrado.");
      }
      return;
    }
    const audioId = selectedAudioClipRef.current;
    if (audioId) {
      const next = rippleDeleteAudioClip(current, audioId);
      if (next) {
        pausePlayback();
        update(() => next);
        setSelectedAudioClipId(null);
        onToast("Audio quitado y hueco cerrado.");
      }
      return;
    }
    const clipId = selectedClipRef.current;
    if (!clipId) {
      onToast(
        "Selecciona un clip, audio o título para quitar con ripple.",
      );
      return;
    }
    const clip = findClip(current, clipId);
    if (!clip) {
      return;
    }
    if (trackIsLocked(current, clip.trackId)) {
      onToast("La capa está bloqueada. Desbloquéala para quitar el clip.");
      return;
    }
    const next = rippleDeleteVideoClip(current, clipId);
    if (next) {
      pausePlayback();
      update(() => next);
      setSelectedClipId(null);
      setPreviewError(null);
      onToast("Clip quitado y hueco cerrado.");
    }
  }, [onToast, pausePlayback, projectRef, update]);

  const markInPoint = useCallback(() => {
    const total = projectDuration(projectRef.current);
    const time = Math.max(0, Math.min(currentTimeRef.current, total));
    setInPoint(time);
    inPointRef.current = time;
    if (
      outPointRef.current != null &&
      outPointRef.current <= time + 0.05
    ) {
      setOutPoint(null);
      outPointRef.current = null;
    }
    onToast(`Entrada marcada en ${formatTimecode(time, 2)}.`);
  }, [onToast, projectRef]);

  const markOutPoint = useCallback(() => {
    const total = projectDuration(projectRef.current);
    const time = Math.max(0, Math.min(currentTimeRef.current, total));
    setOutPoint(time);
    outPointRef.current = time;
    if (
      inPointRef.current != null &&
      inPointRef.current >= time - 0.05
    ) {
      setInPoint(null);
      inPointRef.current = null;
    }
    onToast(`Salida marcada en ${formatTimecode(time, 2)}.`);
  }, [onToast, projectRef]);

  const clearRangeMarks = useCallback(() => {
    setInPoint(null);
    setOutPoint(null);
    inPointRef.current = null;
    outPointRef.current = null;
  }, []);

  const seekRelative = useCallback(
    (seconds: number) => {
      seekTo(currentTimeRef.current + seconds);
    },
    [seekTo],
  );

  const removeAssetNow = useCallback(
    (assetId: string) => {
      const current = projectRef.current;
      const asset = current.assets.find((item) => item.id === assetId);
      if (!asset) {
        return;
      }

      const removedClips =
        current.clips.filter((clip) => clip.assetId === assetId).length +
        current.audioClips.filter((clip) => clip.assetId === assetId).length;
      const selectedVideo = current.clips.find(
        (clip) => clip.id === selectedClipRef.current,
      );
      const selectedAudio = current.audioClips.find(
        (clip) => clip.id === selectedAudioClipRef.current,
      );

      update((state) => ({
        ...state,
        assets: state.assets.filter((item) => item.id !== assetId),
        clips: state.clips
          .filter((clip) => clip.assetId !== assetId)
          .map((clip) =>
            clip.trackers.some((item) => item.content.assetId === assetId)
              ? {
                  ...clip,
                  trackers: clip.trackers.map((item) =>
                    item.content.assetId === assetId
                      ? { ...item, content: { ...item.content, assetId: null } }
                      : item,
                  ),
                }
              : clip,
          ),
        audioClips: state.audioClips.filter(
          (clip) => clip.assetId !== assetId,
        ),
      }));

      if (selectedVideo?.assetId === assetId) {
        setSelectedClipId(null);
      }
      if (selectedAudio?.assetId === assetId) {
        setSelectedAudioClipId(null);
      }
      setPreviewError(null);

      setThumbnails((items) => {
        if (!(assetId in items)) {
          return items;
        }
        const next = { ...items };
        delete next[assetId];
        return next;
      });
      setMissing((items) => {
        if (!items.has(assetId)) {
          return items;
        }
        const next = new Set(items);
        next.delete(assetId);
        return next;
      });
      thumbLoadingRef.current.delete(assetId);
      thumbAttemptedRef.current.delete(assetId);

      onToast(
        removedClips > 0
          ? `«${asset.name}» quitado de la biblioteca y ${
              removedClips === 1 ? "1 clip" : `${removedClips} clips`
            } de la timeline.`
          : `«${asset.name}» quitado de la biblioteca.`,
      );
    },
    [onToast, projectRef, update],
  );

  const requestRemoveAsset = useCallback(
    (assetId: string) => {
      const current = projectRef.current;
      const usedInLockedTrack = current.clips.some(
        (clip) =>
          clip.assetId === assetId && trackIsLocked(current, clip.trackId),
      );
      if (usedInLockedTrack) {
        onToast(
          "El elemento se usa en una capa bloqueada. Desbloquéala para quitarlo.",
        );
        return;
      }
      const usageCount =
        current.clips.filter((clip) => clip.assetId === assetId).length +
        current.audioClips.filter((clip) => clip.assetId === assetId).length;

      if (usageCount === 0) {
        removeAssetNow(assetId);
        return;
      }

      setRemoveAssetId(assetId);
    },
    [onToast, projectRef, removeAssetNow],
  );

  const confirmRemoveAsset = useCallback(() => {
    if (!removeAssetId) {
      return;
    }
    pausePlayback();
    removeAssetNow(removeAssetId);
    setRemoveAssetId(null);
  }, [pausePlayback, removeAssetId, removeAssetNow]);

  const toggleTrackHidden = useCallback(
    (trackId: string) => {
      update((current) => ({
        ...current,
        videoTracks: current.videoTracks.map((track) =>
          track.id === trackId ? { ...track, hidden: !track.hidden } : track,
        ),
      }));
      const selected = projectRef.current.clips.find(
        (clip) => clip.id === selectedClipRef.current,
      );
      if (selected?.trackId === trackId) {
        pausePlayback();
      }
    },
    [pausePlayback, projectRef, update],
  );

  const muteAllVideoAudio = useCallback(() => {
    update((current) => ({
      ...current,
      clips: current.clips.map((clip) => ({ ...clip, muted: true })),
    }));
  }, [update]);

  const restoreAllVideoAudio = useCallback(() => {
    update((current) => ({
      ...current,
      clips: current.clips.map((clip) => ({ ...clip, muted: false })),
    }));
  }, [update]);

  const addVideoTrack = useCallback(() => {
    let created = "";
    update((current) => {
      const name = nextVideoTrackName(current);
      created = name;
      return {
        ...current,
        videoTracks: [
          ...current.videoTracks,
          {
            id: name,
            name,
            hidden: false,
            muted: false,
            locked: false,
            opacity: 1,
          },
        ],
      };
    });
    if (created) {
      setActiveTrackId(created);
      onToast(`Capa ${created} añadida.`);
    }
  }, [onToast, update]);

  const toggleTrackLocked = useCallback(
    (trackId: string) => {
      update((current) => ({
        ...current,
        videoTracks: current.videoTracks.map((track) =>
          track.id === trackId ? { ...track, locked: !track.locked } : track,
        ),
      }));
    },
    [update],
  );

  const renameVideoTrack = useCallback(
    (trackId: string, name: string) => {
      const next = name.trim();
      if (!next) {
        return;
      }
      update((current) => ({
        ...current,
        videoTracks: current.videoTracks.map((track) =>
          track.id === trackId ? { ...track, name: next } : track,
        ),
      }));
    },
    [update],
  );

  const setTrackOpacity = useCallback(
    (trackId: string, opacity: number) => {
      update(
        (current) => ({
          ...current,
          videoTracks: current.videoTracks.map((track) =>
            track.id === trackId
              ? { ...track, opacity: Math.max(0, Math.min(1, opacity)) }
              : track,
          ),
        }),
        false,
      );
    },
    [update],
  );

  const moveVideoTrack = useCallback(
    (trackId: string, direction: "up" | "down") => {
      update((current) => {
        const index = current.videoTracks.findIndex(
          (track) => track.id === trackId,
        );
        if (index <= 0) {
          return current;
        }
        const target = direction === "up" ? index + 1 : index - 1;
        if (target < 1 || target >= current.videoTracks.length) {
          return current;
        }
        const tracks = [...current.videoTracks];
        const [track] = tracks.splice(index, 1);
        tracks.splice(target, 0, track);
        return { ...current, videoTracks: tracks };
      });
    },
    [update],
  );

  const requestRemoveTrack = useCallback(
    (trackId: string) => {
      const current = projectRef.current;
      const index = current.videoTracks.findIndex(
        (track) => track.id === trackId,
      );
      if (index <= 0) {
        onToast("La capa base no se puede eliminar.");
        return;
      }
      if (current.videoTracks[index]?.locked) {
        onToast("La capa está bloqueada. Desbloquéala para eliminarla.");
        return;
      }
      setRemoveTrackId(trackId);
    },
    [onToast, projectRef],
  );

  const confirmRemoveTrack = useCallback(() => {
    const trackId = removeTrackId;
    if (!trackId) {
      return;
    }
    const current = projectRef.current;
    const track = current.videoTracks.find((item) => item.id === trackId);
    if (!track || current.videoTracks[0]?.id === trackId) {
      setRemoveTrackId(null);
      return;
    }
    const removedClips = current.clips.filter(
      (clip) => clip.trackId === trackId,
    ).length;

    pausePlayback();
    update((state) => ({
      ...state,
      videoTracks: state.videoTracks.filter((item) => item.id !== trackId),
      clips: state.clips.filter((clip) => clip.trackId !== trackId),
    }));

    if (
      selectedClipRef.current &&
      current.clips.some(
        (clip) =>
          clip.id === selectedClipRef.current && clip.trackId === trackId,
      )
    ) {
      setSelectedClipId(null);
    }
    const remainingTracks = current.videoTracks.filter(
      (item) => item.id !== trackId,
    );
    const fallbackTrack = remainingTracks[remainingTracks.length - 1];
    if (activeTrackRef.current === trackId) {
      setActiveTrackId(fallbackTrack?.id ?? "V1");
    }
    setRemoveTrackId(null);
    onToast(
      `Capa ${track.name} eliminada${
        removedClips > 0
          ? ` con ${removedClips === 1 ? "1 clip" : `${removedClips} clips`}`
          : ""
      }.`,
    );
  }, [onToast, pausePlayback, projectRef, removeTrackId, update]);

  const opacitySnapshot = useCallback(() => {
    snapshot();
  }, [snapshot]);

  const importPaths = useCallback(
    async (paths: string[], place: boolean) => {
      if (paths.length === 0) {
        return;
      }
      if (importingRef.current) {
        onToast("Espera a que termine de añadir los archivos actuales.");
        return;
      }

      importingRef.current = true;
      setImporting(true);
      let added = 0;
      let blockedPlacements = 0;
      let lastCreated: { kind: "video" | "audio"; id: string } | null = null;

      for (const path of paths) {
        try {
          const audio = isAudioPath(path);
          const image = !audio && isImagePath(path);
          let createdVideoId: string | null = null;
          let createdAudioId: string | null = null;

          if (audio) {
            const info = await invoke<AudioFileInfo>("probe_audio", { path });
            update((current) => {
              let next = current;
              let asset = next.assets.find(
                (item) => item.path === info.path && item.kind === "audio",
              );
              if (!asset) {
                asset = audioAssetFromFile(info);
                next = { ...next, assets: [...next.assets, asset] };
              }

              if (!place) {
                return next;
              }

              const targetTrack = activeAudioTrackRef.current;
              const trackId = next.audioTracks.some(
                (track) => track.id === targetTrack,
              )
                ? targetTrack
                : next.audioTracks[0]?.id;
              if (!trackId) {
                return next;
              }

              const start = appendStartForAudioTrack(next, trackId);
              const clip = makeAudioClip(asset, trackId, start);
              createdAudioId = clip.id;
              return {
                ...next,
                audioClips: [...next.audioClips, clip],
              };
            });
          } else {
            const media = await invoke<MediaInfo>("probe_media", { path });
            const assetKind = image ? "image" : "video";
            const thumbnail = await invoke<string>(
              image ? "generate_image_thumbnail" : "generate_thumbnail",
              { path },
            ).catch(() => null);
            const targetTrack = activeTrackRef.current;

            update((current) => {
              let next = current;
              let asset = next.assets.find(
                (item) =>
                  item.path === media.path && item.kind === assetKind,
              );
              if (!asset) {
                asset = image
                  ? imageAssetFromMedia(media)
                  : assetFromMedia(media);
                next = { ...next, assets: [...next.assets, asset] };
              }

              if (!place) {
                return next;
              }

              const trackId = next.videoTracks.some(
                (track) => track.id === targetTrack,
              )
                ? targetTrack
                : next.videoTracks[0]?.id;
              if (!trackId) {
                return next;
              }
              if (trackIsLocked(next, trackId)) {
                blockedPlacements += 1;
                return next;
              }

              const canvas = ensureCanvasForFirstClip(
                next,
                asset,
                trackId,
              );
              const titles = scaleTitlesForCanvas(
                next.titles,
                next.canvas.height,
                canvas.height,
              );
              const start = image
                ? imageStartForTrack(
                    next,
                    trackId,
                    currentTimeRef.current,
                    asset.durationSec,
                  )
                : appendStartForTrack(next, trackId);
              const clip = makeClip(
                { ...next, canvas },
                asset,
                trackId,
                start,
              );
              createdVideoId = clip.id;
              return {
                ...next,
                canvas,
                titles,
                clips: [...next.clips, clip],
              };
            });

            if (thumbnail) {
              const addedAsset = projectRef.current.assets.find(
                (item) =>
                  item.path === media.path && item.kind === assetKind,
              );
              if (addedAsset) {
                setThumbnails((current) => ({
                  ...current,
                  [addedAsset.id]: thumbnail,
                }));
                setMissing((current) => {
                  if (!current.has(addedAsset.id)) {
                    return current;
                  }
                  const next = new Set(current);
                  next.delete(addedAsset.id);
                  return next;
                });
              }
            }
          }

          if (createdVideoId) {
            lastCreated = { kind: "video", id: createdVideoId };
          }
          if (createdAudioId) {
            lastCreated = { kind: "audio", id: createdAudioId };
          }
          added += 1;
        } catch (error) {
          onToast(`No se pudo añadir ${fileName(path)}: ${String(error)}`);
        }
      }

      importingRef.current = false;
      setImporting(false);

      if (lastCreated) {
        if (lastCreated.kind === "audio") {
          const clip = findAudioClip(projectRef.current, lastCreated.id);
          if (clip) {
            setSelectedAudioClipId(clip.id);
            setSelectedClipId(null);
            setSelectedTitleId(null);
            setSelectedGraphicId(null);
            setActiveAudioTrackId(clip.trackId);
            setCurrentTime(clip.startSec);
            setPreviewError(null);
          }
        } else {
          const clip = findClip(projectRef.current, lastCreated.id);
          if (clip) {
            setSelectedClipId(clip.id);
            setSelectedAudioClipId(null);
            setSelectedTitleId(null);
            setSelectedGraphicId(null);
            setActiveTrackId(clip.trackId);
            setCurrentTime(clip.startSec);
            setPreviewError(null);
          }
        }
      }

      if (blockedPlacements > 0) {
        const placed = Math.max(0, added - blockedPlacements);
        onToast(
          placed > 0
            ? `${placed} ${
                placed === 1 ? "archivo añadido" : "archivos añadidos"
              } al timeline. La capa está bloqueada: el resto se añadió solo a la biblioteca.`
            : "La capa está bloqueada. Los archivos se añadieron solo a la biblioteca.",
        );
      } else if (added > 0) {
        onToast(
          place
            ? `${added} ${added === 1 ? "archivo añadido" : "archivos añadidos"} al timeline.`
            : `${added} ${added === 1 ? "archivo añadido" : "archivos añadidos"} a la biblioteca.`,
        );
      }
    },
    [onToast, projectRef, update],
  );

  importPathsRef.current = importPaths;

  const applyStudioAudio = useCallback(
    async (payload: StudioHandoffPayload) => {
      if (!payload.files || payload.files.length === 0) {
        return;
      }
      try {
        const infos = await Promise.all(
          payload.files.map((file) =>
            invoke<AudioFileInfo>("probe_audio", { path: file.path }),
          ),
        );
        pausePlayback();
        let firstClipId: string | null = null;
        let firstTrackId: string | null = null;
        update((current) => {
          const assets = [...current.assets];
          const audioTracks = [...current.audioTracks];
          const audioClips = [...current.audioClips];
          const usedTrackIds = new Set(audioTracks.map((track) => track.id));
          payload.files.forEach((file, index) => {
            const info = infos[index];
            if (!file || !info) {
              return;
            }
            let asset = assets.find(
              (item) => item.kind === "audio" && item.path === info.path,
            );
            if (!asset) {
              asset = {
                ...audioAssetFromFile(info),
                name: file.name || fileName(info.path),
              };
              assets.push(asset);
            }
            let trackId = "";
            do {
              trackId = `studio-${Date.now().toString(36)}-${index}-${Math.random()
                .toString(36)
                .slice(2, 7)}`;
            } while (usedTrackIds.has(trackId));
            usedTrackIds.add(trackId);
            const track: EditorAudioTrack = {
              id: trackId,
              name: file.name || `Audio de Estudio ${index + 1}`,
              volume: 1,
              muted: Boolean(file.muted),
              role: defaultAudioTrackRole(),
              ducking: defaultDucking(),
            };
            audioTracks.push(track);
            const clip = normalizeAudioClipTiming(
              makeAudioClip(asset, trackId, 0),
            );
            audioClips.push(clip);
            if (!firstClipId) {
              firstClipId = clip.id;
              firstTrackId = trackId;
            }
          });
          return { ...current, assets, audioTracks, audioClips };
        });
        if (firstClipId) {
          setSelectedAudioClipId(firstClipId);
          setSelectedClipId(null);
          setSelectedTitleId(null);
          setSelectedGraphicId(null);
          setActiveAudioTrackId(firstTrackId ?? "");
          setCurrentTime(0);
          setPreviewError(null);
          onToast(
            payload.mode === "combined"
              ? "Mezcla de Estudio añadida al Editor como pista combinada."
              : `${payload.files.length} ${
                  payload.files.length === 1
                    ? "pista de Estudio añadida"
                    : "pistas de Estudio añadidas"
                } al Editor.`,
          );
        }
      } catch (error) {
        onToast(
          `No se pudo añadir el audio de Estudio al Editor: ${String(error)}`,
        );
      }
    },
    [onToast, pausePlayback, update],
  );
  applyStudioAudioRef.current = applyStudioAudio;

  const addAssetToTimeline = useCallback(
    (assetId: string) => {
      const current = projectRef.current;
      const asset = findAsset(current, assetId);
      if (!asset) {
        return;
      }

      if (asset.kind === "audio") {
        const targetTrack = current.audioTracks.some(
          (track) => track.id === activeAudioTrackRef.current,
        )
          ? activeAudioTrackRef.current
          : current.audioTracks[0]?.id;
        if (!targetTrack) {
          return;
        }
        pausePlayback();
        const start = appendStartForAudioTrack(current, targetTrack);
        const clip = makeAudioClip(asset, targetTrack, start);
        update((state) => ({
          ...state,
          audioClips: [...state.audioClips, clip],
        }));
        setSelectedAudioClipId(clip.id);
        setSelectedClipId(null);
        setSelectedTitleId(null);
        setSelectedGraphicId(null);
        setActiveAudioTrackId(targetTrack);
        setCurrentTime(start);
        setPreviewError(null);
        return;
      }

      const targetTrack = current.videoTracks.some(
        (track) => track.id === activeTrackRef.current,
      )
        ? activeTrackRef.current
        : current.videoTracks[0]?.id;
      if (!targetTrack) {
        return;
      }
      if (trackIsLocked(current, targetTrack)) {
        onToast("La capa está bloqueada. Desbloquéala para añadir clips.");
        return;
      }

      pausePlayback();
      const start =
        asset.kind === "image"
          ? imageStartForTrack(
              current,
              targetTrack,
              currentTimeRef.current,
              asset.durationSec,
            )
          : appendStartForTrack(current, targetTrack);
      const canvas = ensureCanvasForFirstClip(
        current,
        asset,
        targetTrack,
      );
      const titles = scaleTitlesForCanvas(
        current.titles,
        current.canvas.height,
        canvas.height,
      );
      const clip = makeClip({ ...current, canvas }, asset, targetTrack, start);
      update((state) => ({
        ...state,
        canvas,
        titles,
        clips: [...state.clips, clip],
      }));
      setSelectedClipId(clip.id);
      setSelectedAudioClipId(null);
      setSelectedTitleId(null);
      setSelectedGraphicId(null);
      setActiveTrackId(targetTrack);
      setCurrentTime(start);
      setPreviewError(null);
    },
    [onToast, pausePlayback, projectRef, update],
  );

  const pickFiles = useCallback(
    async (kind: EditorAssetKind) => {
      try {
        const isAudio = kind === "audio";
        const isImage = kind === "image";
        const selected = await open({
          multiple: true,
          directory: false,
          title: isAudio
            ? "Añadir audio al Editor"
            : isImage
              ? "Añadir imágenes al Editor"
              : "Añadir videos al Editor",
          filters: isAudio
            ? AUDIO_FILTERS
            : isImage
              ? IMAGE_FILTERS
              : VIDEO_FILTERS,
        });
        const paths = Array.isArray(selected)
          ? selected
          : selected
            ? [selected]
            : [];
        await importPathsRef.current(paths, false);
      } catch (error) {
        onToast(`No se pudo abrir el selector: ${String(error)}`);
      }
    },
    [onToast],
  );

  const pickFolder = useCallback(
    async (kind: EditorAssetKind) => {
      try {
        const isAudio = kind === "audio";
        const isImage = kind === "image";
        const selected = await open({
          multiple: false,
          directory: true,
          title: isAudio
            ? "Añadir audios de una carpeta"
            : isImage
              ? "Añadir imágenes de una carpeta"
              : "Añadir videos de una carpeta",
        });
        const directory = Array.isArray(selected) ? selected[0] : selected;
        if (!directory) {
          return;
        }
        const paths = await invoke<string[]>(
          isAudio
            ? "scan_audio_folder"
            : isImage
              ? "scan_image_folder"
              : "scan_video_folder",
          { dir: directory },
        );
        if (paths.length === 0) {
          onToast(
            `No se encontraron ${
              isAudio ? "audios" : isImage ? "imágenes" : "videos"
            } compatibles en esa carpeta.`,
          );
          return;
        }
        await importPathsRef.current(paths, false);
      } catch (error) {
        onToast(`No se pudo leer la carpeta: ${String(error)}`);
      }
    },
    [onToast],
  );

  const openExternal = useCallback(
    async (path: string) => {
      try {
        await invoke("open_path", { path });
      } catch (error) {
        onToast(`No se pudo abrir el archivo: ${String(error)}`);
      }
    },
    [onToast],
  );

  useEffect(() => {
    let disposed = false;
    invoke<Preset[]>("list_presets")
      .then((presets) => {
        if (!disposed) {
          setSocialPresets(
            presets.filter((preset) => preset.kind === "social"),
          );
        }
      })
      .catch(() => {
        // El diálogo sigue ofreciendo el máster si falla la lista.
      });
    return () => {
      disposed = true;
    };
  }, []);

  const chooseExportTarget = useCallback(
    (targetId: string) => {
      setExportTargetId(targetId);
      const preset =
        socialPresets.find((item) => item.id === targetId) ?? null;
      setExportFill(preset?.defaultFill ? "fill" : "fit");
      setExportTargetLufs(preset?.audio.targetLufs ?? -14);
    },
    [socialPresets],
  );

  const openOutputFolder = useCallback(
    async (path: string) => {
      const folder = /\.(mp4|mkv|webm|mov|avi)$/i.test(path)
        ? dirName(path)
        : path;
      try {
        await invoke("open_path", { path: folder });
      } catch (error) {
        onToast(`No se pudo abrir la carpeta: ${String(error)}`);
      }
    },
    [onToast],
  );

  const enqueueExport = useCallback(() => {
    if (project.clips.length === 0) {
      return;
    }
    const projectForExport =
      exportUseRange && hasRange
        ? sliceProjectRange(project, rangeStart, rangeEnd)
        : project;
    if (projectForExport.clips.length === 0) {
      onToast("El rango marcado no contiene clips para exportar.");
      return;
    }
    const preset =
      exportTargetId === "master"
        ? null
        : socialPresets.find((item) => item.id === exportTargetId) ?? null;
    exportQueue.enqueue({
      projectName: project.name || "Proyecto",
      project: projectForExport,
      durationSec: projectDuration(projectForExport),
      quality: exportQuality,
      targetId: exportTargetId,
      targetLabel: preset?.label ?? "Máster",
      fill: exportFill,
      container: exportFormat.container,
      videoCodec: exportFormat.videoCodec,
      audioCodec: exportFormat.audioCodec,
      audioBitrateKbps: exportFormat.audioBitrateKbps,
      tenBit: exportFormat.tenBit,
      normalizeAudio: exportNormalizeAudio,
      extraAudioTrackIds: exportExtraAudioTrackIds.filter((id) =>
        projectForExport.audioClips.some((clip) => clip.trackId === id),
      ),
      targetLufs: exportTargetLufs,
      truePeakDbtp: exportTruePeakDbtp,
      tonemap: exportTonemap,
    });
    setExportOpen(false);
    setExportQueueOpen(true);
  }, [
    exportFill,
    exportFormat,
    exportExtraAudioTrackIds,
    exportNormalizeAudio,
    exportQuality,
    exportQueue,
    exportTargetId,
    exportTargetLufs,
    exportTonemap,
    exportTruePeakDbtp,
    exportUseRange,
    hasRange,
    onToast,
    project,
    rangeEnd,
    rangeStart,
    socialPresets,
  ]);

  const openExport = useCallback(() => {
    if (project.clips.length === 0 || appBusy) {
      return;
    }
    setExportUseRange(true);
    setExportOpen(true);
  }, [appBusy, project.clips.length]);

  const closeExport = useCallback(() => {
    setExportOpen(false);
  }, []);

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
      addStudioAudio(payload: StudioHandoffPayload) {
        if (!payload || payload.files.length === 0) {
          return;
        }
        if (!loadedRef.current) {
          pendingStudioAudioRef.current = payload;
          return;
        }
        void applyStudioAudioRef.current(payload);
      },
    }),
    [],
  );

  /** Pone `next` como proyecto abierto y reinicia selección, marcas y cachés. */
  const applyProject = useCallback(
    (next: EditorProject, time = 0) => {
      pausePlayback();
      reset(next);
      setNameDraft(next.name);
      thumbAttemptedRef.current.clear();
      waveformRequestedRef.current.clear();
      filmstripRequestedRef.current.clear();
      setThumbnails({});
      setWaveforms({});
      setFilmstrips({});
      setMissing(new Set());
      setPreviewError(null);
      setInPoint(null);
      setOutPoint(null);
      setExportExtraAudioTrackIds([]);
      const first = [...next.clips].sort(
        (left, right) => left.startSec - right.startSec,
      )[0];
      setActiveTrackId(first?.trackId ?? next.videoTracks[0]?.id ?? "V1");
      setActiveAudioTrackId(next.audioTracks[0]?.id ?? "A1");
      setSelectedClipId(first?.id ?? null);
      setSelectedAudioClipId(null);
      setSelectedTitleId(null);
      setSelectedGraphicId(null);
      const start = Math.min(time, projectDuration(next));
      currentTimeRef.current = start;
      setCurrentTime(start);
    },
    [pausePlayback, reset],
  );

  const projectFile = useProjectFile<EditorProject>({
    kind: "editor",
    active,
    loaded,
    busy: importing,
    project,
    projectRef,
    defaultName: DEFAULT_PROJECT_NAME,
    createDefault: createDefaultProject,
    normalize: normalizeProject,
    apply: applyProject,
    rename: (name) => update((current) => ({ ...current, name })),
    onToast,
  });
  const { begin: beginProjectFile, checkRecovery } = projectFile;
  const projectFileRef = useRef(projectFile);
  projectFileRef.current = projectFile;

  // La app arranca con un proyecto en blanco en el Editor; solo se recupera
  // el de esta misma sesión si la ventana se recarga. Los cambios sin guardar
  // de otra sesión se ofrecen con un aviso.
  useEffect(() => {
    const session = loadEditorSession();
    const next = session?.project ?? createDefaultProject();
    applyProject(next, session?.currentTime ?? 0);
    beginProjectFile(next, session?.path ?? null, session?.dirty ?? false);
    if (!session) {
      checkRecovery();
    }
    setLoaded(true);
    loadedRef.current = true;

    const pending = pendingPathsRef.current.splice(0);
    if (pending.length > 0) {
      void importPathsRef.current(pending, true);
    }
    const pendingAudio = pendingStudioAudioRef.current;
    pendingStudioAudioRef.current = null;
    if (pendingAudio) {
      void applyStudioAudioRef.current(pendingAudio);
    }
  }, [applyProject, beginProjectFile, checkRecovery]);

  // Guarda el proyecto de la sesión poco después de cada cambio, y también
  // al recargar o cerrar la ventana para no perder el último.
  const latestProjectRef = useRef(project);
  latestProjectRef.current = project;
  useEffect(() => {
    if (!loaded) {
      return;
    }
    const timer = window.setTimeout(() => {
      saveEditorSession({
        project,
        currentTime: currentTimeRef.current,
        path: projectFile.path,
        dirty: projectFile.dirty,
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [loaded, project, projectFile.dirty, projectFile.path]);
  useEffect(() => {
    if (!loaded) {
      return;
    }
    const flush = () =>
      saveEditorSession({
        project: latestProjectRef.current,
        currentTime: currentTimeRef.current,
        path: projectFileRef.current.path,
        dirty: projectFileRef.current.dirty,
      });
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      // El editor se desmonta (cambio de código, error): guardar ya.
      flush();
    };
  }, [loaded]);

  useEffect(() => {
    if (!loaded) {
      return;
    }

    const pending = project.assets.filter(
      (asset) =>
        asset.kind !== "audio" &&
        !thumbnails[asset.id] &&
        !thumbLoadingRef.current.has(asset.id) &&
        !thumbAttemptedRef.current.has(asset.id),
    );
    if (pending.length === 0) {
      return;
    }

    let disposed = false;
    let index = 0;

    const worker = async () => {
      while (!disposed) {
        const asset = pending[index];
        index += 1;
        if (!asset) {
          return;
        }
        thumbLoadingRef.current.add(asset.id);
        thumbAttemptedRef.current.add(asset.id);
        try {
          const thumbnail = await invoke<string>(
            asset.kind === "image"
              ? "generate_image_thumbnail"
              : "generate_thumbnail",
            { path: asset.path },
          );
          if (disposed) {
            return;
          }
          setThumbnails((current) => ({
            ...current,
            [asset.id]: thumbnail,
          }));
          setMissing((current) => {
            if (!current.has(asset.id)) {
              return current;
            }
            const next = new Set(current);
            next.delete(asset.id);
            return next;
          });
        } catch {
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
        } finally {
          thumbLoadingRef.current.delete(asset.id);
        }
      }
    };

    void Promise.all([worker(), worker()]);
    return () => {
      disposed = true;
    };
  }, [loaded, project.assets, thumbnails]);

  // Fotogramas de cada video para la pista de la timeline, de uno en uno
  // para no competir con las miniaturas y los proxies.
  useEffect(() => {
    if (!loaded) {
      return;
    }
    const pending = project.assets.filter(
      (asset) =>
        asset.kind === "video" &&
        !missing.has(asset.id) &&
        !filmstripRequestedRef.current.has(asset.id),
    );
    if (pending.length === 0) {
      return;
    }
    for (const asset of pending) {
      filmstripRequestedRef.current.add(asset.id);
    }
    let disposed = false;
    void (async () => {
      for (const asset of pending) {
        if (disposed) {
          filmstripRequestedRef.current.delete(asset.id);
          continue;
        }
        try {
          const frames = await invoke<string[]>("generate_filmstrip", {
            path: asset.path,
            count: 32,
          });
          if (Array.isArray(frames) && frames.length > 0) {
            setFilmstrips((current) => ({ ...current, [asset.id]: frames }));
          }
        } catch {
          filmstripRequestedRef.current.delete(asset.id);
        }
      }
    })();
    return () => {
      disposed = true;
    };
  }, [loaded, missing, project.assets]);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    let disposed = false;
    for (const asset of project.assets) {
      if (!asset.hasAudio || missing.has(asset.id)) {
        continue;
      }
      if (waveformRequestedRef.current.has(asset.id)) {
        continue;
      }
      waveformRequestedRef.current.add(asset.id);
      invoke<WaveformData>("generate_audio_waveform", {
        path: asset.path,
        buckets: 600,
      })
        .then((waveform) => {
          if (!disposed) {
            setWaveforms((current) => ({
              ...current,
              [asset.id]: waveform,
            }));
          }
        })
        .catch(() => {
          waveformRequestedRef.current.delete(asset.id);
        });
    }
    return () => {
      disposed = true;
    };
  }, [loaded, missing, project.assets]);

  useEffect(() => {
    if (selectedClipId && !findClip(project, selectedClipId)) {
      setSelectedClipId(null);
      pausePlayback();
    }
    if (
      selectedAudioClipId &&
      !findAudioClip(project, selectedAudioClipId)
    ) {
      setSelectedAudioClipId(null);
      pausePlayback();
    }
    if (selectedTitleId && !findTitle(project, selectedTitleId)) {
      setSelectedTitleId(null);
    }
    if (
      selectedGraphicId &&
      !(project.graphics ?? []).some((graphic) => graphic.id === selectedGraphicId)
    ) {
      setSelectedGraphicId(null);
    }
    if (trimClipId && !findClip(project, trimClipId)) {
      setTrimClipId(null);
    }
    if (libraryTrimAssetId && !findAsset(project, libraryTrimAssetId)) {
      setLibraryTrimAssetId(null);
    }
    if (transitionClipId && !findClip(project, transitionClipId)) {
      setTransitionClipId(null);
    }
    if (!project.videoTracks.some((track) => track.id === activeTrackId)) {
      setActiveTrackId(project.videoTracks[0]?.id ?? "V1");
    }
    if (
      !project.audioTracks.some((track) => track.id === activeAudioTrackId)
    ) {
      setActiveAudioTrackId(project.audioTracks[0]?.id ?? "A1");
    }
  }, [
    activeAudioTrackId,
    activeTrackId,
    pausePlayback,
    project,
    selectedAudioClipId,
    selectedClipId,
    selectedGraphicId,
    selectedTitleId,
    transitionClipId,
    trimClipId,
    libraryTrimAssetId,
  ]);

  useEffect(() => {
    const max = projectDuration(project);
    if (currentTimeRef.current > max + 0.001) {
      setCurrentTime(Math.max(0, max));
    }
  }, [project]);

  useEffect(() => {
    onCountChange(
      project.clips.length +
        project.audioClips.length +
        project.titles.length +
        (project.graphics ?? []).length,
    );
  }, [
    onCountChange,
    project.audioClips.length,
    project.clips.length,
    project.graphics,
    project.titles.length,
  ]);

  useEffect(() => {
    if (!active) {
      pausePlayback();
    }
  }, [active, pausePlayback]);

  const commitName = useCallback(() => {
    const nextName = nameDraft.trim();
    if (!nextName) {
      setNameDraft(project.name);
      return;
    }
    if (nextName !== project.name) {
      update((current) => ({ ...current, name: nextName }));
    }
  }, [nameDraft, project.name, update]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, [contenteditable='true']",
        )
      ) {
        return;
      }

      if (event.code === "Space") {
        event.preventDefault();
        togglePlay();
        return;
      }

      const modifier = event.ctrlKey || event.metaKey;
      if (!modifier && !event.altKey) {
        const frame = 1 / Math.max(1, projectRef.current.canvas.fps);
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          const direction = event.key === "ArrowLeft" ? -1 : 1;
          seekRelative(direction * (event.shiftKey ? 1 : frame));
          return;
        }
        if (event.key === "Home" || event.key === "End") {
          event.preventDefault();
          seekRelative(
            event.key === "Home" ? -1e6 : 1e6,
          );
          return;
        }
        const key = event.key.toLowerCase();
        if (key === "s") {
          event.preventDefault();
          if (!event.repeat) {
            splitAtPlayhead();
          }
          return;
        }
        if (key === "i") {
          event.preventDefault();
          if (event.shiftKey) {
            clearRangeMarks();
          } else if (!event.repeat) {
            markInPoint();
          }
          return;
        }
        if (key === "o") {
          event.preventDefault();
          if (event.shiftKey) {
            clearRangeMarks();
          } else if (!event.repeat) {
            markOutPoint();
          }
          return;
        }
      }

      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        if (event.shiftKey) {
          rippleDeleteSelected();
          return;
        }
        if (selectedGraphicRef.current) {
          removeSelectedGraphic();
        } else if (selectedTitleRef.current) {
          removeSelectedTitle();
        } else if (selectedAudioClipRef.current) {
          removeSelectedAudioClip();
        } else if (selectedClipRef.current) {
          removeSelectedClip();
        }
        return;
      }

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
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    active,
    clearRangeMarks,
    markInPoint,
    markOutPoint,
    pausePlayback,
    redo,
    removeSelectedAudioClip,
    removeSelectedClip,
    removeSelectedGraphic,
    removeSelectedTitle,
    rippleDeleteSelected,
    seekRelative,
    splitAtPlayhead,
    togglePlay,
    undo,
  ]);

  const tracking = useTracking({
    clip: selectedAsset?.kind === "video" ? selectedClip : null,
    currentTime,
    projectRef,
    update,
    snapshot,
    seekTo,
    pausePlayback,
    onToast,
    onPickFile: (kind) => pickFiles(kind),
  });
  // El clip elegido o, si no hay, el video visible más alto bajo el cabezal.
  const trackingClip =
    selectedClip && selectedAsset?.kind === "video"
      ? selectedClip
      : (project.videoTracks
          .filter((track) => !track.hidden)
          .reverse()
          .map((track) =>
            project.clips.find(
              (clip) =>
                clip.trackId === track.id &&
                isClipActive(clip, currentTime) &&
                findAsset(project, clip.assetId)?.kind === "video",
            ),
          )
          .find((clip) => clip !== undefined) ?? null);

  const libraryPanel = (
        <EditorLibrary
          project={project}
          assets={project.assets}
          thumbnails={thumbnails}
          missing={missing}
          usageCounts={usageCounts}
          importing={importing}
          activeTrackId={activeTrackId}
          onPickFiles={(kind) => void pickFiles(kind)}
          onPickFolder={(kind) => void pickFolder(kind)}
          onAddAsset={addAssetToTimeline}
          onTrimAsset={openLibraryTrim}
          onRemoveAsset={requestRemoveAsset}
          libraryRoot={libraryRoot}
          onAddLibraryPath={addLibraryPathToTimeline}
          onSaveToLibrary={saveAssetToLibrary}
          onSelectTrack={setActiveTrackId}
          onAddTrack={addVideoTrack}
          onRemoveTrack={requestRemoveTrack}
          onRenameTrack={renameVideoTrack}
          onToggleTrackHidden={toggleTrackHidden}
          onToggleTrackLocked={toggleTrackLocked}
          onSetTrackOpacity={setTrackOpacity}
          onOpacityStart={opacitySnapshot}
          onMoveTrack={moveVideoTrack}
          stickers={stickers}
          onAddGraphic={addGraphic}
          advanced={advanced}
        />
  );
  const inspectorPanel = (
    selectedGraphic ? (
          <EditorGraphicInspector
            graphic={selectedGraphic}
            project={project}
            currentTime={currentTime}
            onChange={(patch) => updateGraphic(selectedGraphic.id, patch)}
            onRemove={removeSelectedGraphic}
            onPlay={playSelectedGraphic}
          />
        ) : selectedTitle ? (
          <EditorTitleInspector
            title={selectedTitle}
            project={project}
            currentTime={currentTime}
            onChange={(patch) => updateTitle(selectedTitle.id, patch)}
            onRemove={removeSelectedTitle}
            onPlay={playSelectedTitle}
            libraryRoot={libraryRoot}
            onSavePathToLibrary={savePathToLibrary}
          />
        ) : selectedAudioClip && selectedAudioAsset && selectedAudioTrack ? (
          <EditorAudioInspector
            project={project}
            clip={selectedAudioClip}
            asset={selectedAudioAsset}
            track={selectedAudioTrack}
            currentTime={currentTime}
            onChangeClip={(patch) =>
              updateAudioClip(selectedAudioClip.id, patch)
            }
            onChangeClipLive={(patch) =>
              patchAudioClipLive(selectedAudioClip.id, patch)
            }
            onSnapshot={snapshot}
            onMoveToTrack={moveAudioClipToTrack}
            onChangeTrack={(patch) => {
              update((current) => ({
                ...current,
                audioTracks: current.audioTracks.map((track) =>
                  track.id === selectedAudioTrack.id
                    ? { ...track, ...patch }
                    : track,
                ),
              }));
            }}
            onRemove={removeSelectedAudioClip}
            onPlay={playSelectedAudio}
            onSeparateStems={separateAudioStems}
            advanced={advanced}
          />
        ) : (
          <EditorInspector
            project={project}
            clip={selectedClip}
            asset={selectedAsset}
            missing={selectedMissing}
            currentTime={currentTime}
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
            onMoveToTrack={moveClipToTrack}
            onRemoveClip={removeSelectedClip}
            onPlayClip={playSelectedClip}
            onTrimClip={openTrimClip}
            previousClip={
              selectedClip
                ? previousClipOnTrack(project, selectedClip)
                : null
            }
            onEditTransition={() => {
              if (selectedClip) {
                openTransition(selectedClip.id);
              }
            }}
            onMuteAllVideoAudio={muteAllVideoAudio}
            onRestoreAllVideoAudio={restoreAllVideoAudio}
            onEditCanvas={() => setCanvasOpen(true)}
            onFreezeFrame={(durationSec) =>
              void freezeSelectedFrame(durationSec)
            }
            onChangeTransformAtCursor={changeTransformAtCursor}
            onAutoReframe={() => autoReframeSelectedClip()}
            onAutoDetectPrivacy={autoDetectPrivacy}
            onRestoreFaces={restoreFacesSelectedClip}
            onChangeColorLooks={changeColorLooks}
            onChangeChapters={changeChapters}
            onChangeSubtitles={changeSubtitles}
            onSeek={seekTo}
            onApplyColorToAll={applyColorToAllClips}
            onToast={onToast}
            libraryRoot={libraryRoot}
            onSavePathToLibrary={savePathToLibrary}
            catalog={catalog}
            advanced={advanced}
            tracking={tracking.controls}
          />
        )
  );
  const leftSlot =
    typeof document !== "undefined"
      ? document.getElementById("vc-editor-left-slot")
      : null;
  const rightSlot =
    typeof document !== "undefined"
      ? document.getElementById("vc-editor-right-slot")
      : null;

  if (!loaded) {
    return (
      <div className="editor-view editor-loading">
        <IconLoader size={28} className="spin" />
        <span>Cargando Editor…</span>
      </div>
    );
  }

  return (
    <div
      ref={editorViewRef}
      className={`editor-view ${dragging ? "is-drop-target" : ""} ${
        previewFocus ? "is-preview-focus" : ""
      } ${timelineCollapsed ? "is-timeline-collapsed" : ""}`}
      style={
        timelineHeight != null
          ? ({ "--timeline-max-h": `${timelineHeight}px` } as CSSProperties)
          : undefined
      }
    >
      <header className="editor-toolbar">
        <div className="editor-title-block">
          <input
            className="editor-project-name"
            value={nameDraft}
            onChange={(event) => setNameDraft(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
            aria-label="Nombre del proyecto"
          />
          <span className="editor-meta">
            {formatTimecode(duration, 1)} · {project.clips.length}{" "}
            {project.clips.length === 1 ? "video" : "videos"} ·{" "}
            {project.audioClips.length}{" "}
            {project.audioClips.length === 1 ? "audio" : "audios"} ·{" "}
            {project.titles.length}{" "}
            {project.titles.length === 1 ? "título" : "títulos"}
          </span>
        </div>

        <div className="editor-toolbar-actions">
          <ProjectMenu file={projectFile} />
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => {
              setSelectedClipId(null);
              setSelectedAudioClipId(null);
              setSelectedTitleId(null);
              setSelectedGraphicId(null);
            }}
            title="Capítulos y subtítulos del proyecto"
          >
            <IconEdit size={14} /> Capítulos
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={openSceneDetect}
            title="Detectar escenas y dividir el clip seleccionado"
          >
            <IconFilm size={14} /> Escenas
          </button>
          <div className="editor-settings-menu" ref={settingsMenuRef}>
            <button
              type="button"
              className={`secondary-button compact editor-settings-trigger ${
                settingsMenuOpen ? "is-open" : ""
              }`}
              onClick={() => setSettingsMenuOpen((open) => !open)}
              aria-expanded={settingsMenuOpen}
              aria-haspopup="menu"
              title="Ajustes del editor: lienzo, reproducción, CPU/GPU y herramientas"
            >
              <IconSettings size={14} /> Ajustes
              <IconChevronDown size={12} />
            </button>
            {settingsMenuOpen && (
              <div className="editor-settings-popover" role="menu">
                <div className="editor-settings-section">
                  <div className="editor-settings-title">Lienzo</div>
                  <div className="editor-settings-row">
                    <span>
                      {project.canvas.width}×{project.canvas.height} ·{" "}
                      {project.canvas.fps} fps
                    </span>
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() => {
                        setSettingsMenuOpen(false);
                        setCanvasOpen(true);
                      }}
                    >
                      Cambiar…
                    </button>
                  </div>
                  <div className="field-note">
                    Resolución y fps del proyecto.
                  </div>
                </div>

                <div className="editor-settings-section">
                  <div className="editor-settings-title">
                    Reproducción en el editor
                  </div>
                  <div className="editor-settings-options">
                    {PREVIEW_RESOLUTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={previewResolution === option.value}
                        className={`editor-settings-option ${
                          previewResolution === option.value ? "is-selected" : ""
                        }`}
                        onClick={() => setPreviewResolution(option.value)}
                        title={option.description}
                      >
                        <span>{option.label}</span>
                        <em>{option.description}</em>
                      </button>
                    ))}
                  </div>
                  <div className="field-note">
                    Resolución de reproducción de la vista previa. Automática
                    usa proxies de hasta 720p para trabajar fluido con 4K;
                    Original reproduce el archivo fuente.
                  </div>
                </div>

                <div className="editor-settings-section">
                  <div className="editor-settings-title">CPU / GPU</div>
                  <div className={`editor-accel-status ${usage.tone}`}>
                    <span className="editor-accel-dot" />
                    <div>
                      <strong>{usage.title}</strong>
                      <em>{usage.detail}</em>
                    </div>
                  </div>
                  <div className="editor-usage-options">
                    {(
                      [
                        {
                          value: "software" as const,
                          label: "CPU",
                          desc: "Solo software",
                        },
                        {
                          value: "hardware" as const,
                          label: "GPU",
                          desc: "Solo hardware",
                        },
                        {
                          value: "auto" as const,
                          label: "Ambos",
                          desc: "GPU + CPU",
                        },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={encoderPreference === option.value}
                        className={`editor-settings-option ${
                          encoderPreference === option.value
                            ? "is-selected"
                            : ""
                        }`}
                        onClick={() =>
                          onEncoderPreferenceChange(option.value)
                        }
                        title={option.desc}
                      >
                        <span>{option.label}</span>
                        <em>{option.desc}</em>
                      </button>
                    ))}
                  </div>
                  <div className="field-note">
                    Afecta a la vista previa, los proxies y las exportaciones
                    del Editor y del Preparador. Ambos usa la GPU cuando está
                    disponible y la CPU como respaldo.
                  </div>
                </div>

                <div className="editor-settings-section">
                  <div className="editor-settings-title">Pista de video</div>
                  <div className="segmented editor-settings-segmented">
                    <button
                      type="button"
                      className={clipLook.mode === "frames" ? "is-active" : ""}
                      onClick={() =>
                        setClipLook((look) => ({ ...look, mode: "frames" }))
                      }
                    >
                      Fotogramas
                    </button>
                    <button
                      type="button"
                      className={clipLook.mode === "color" ? "is-active" : ""}
                      onClick={() =>
                        setClipLook((look) => ({ ...look, mode: "color" }))
                      }
                    >
                      Color sólido
                    </button>
                  </div>
                  {clipLook.mode === "frames" ? (
                    <>
                      <label className="editor-settings-row editor-clip-brightness">
                        <span>Brillo</span>
                        <input
                          type="range"
                          min={40}
                          max={200}
                          step={5}
                          value={clipLook.brightness}
                          onChange={(event) =>
                            setClipLook((look) => ({
                              ...look,
                              brightness: Number(event.target.value),
                            }))
                          }
                          aria-label="Brillo de los fotogramas de la pista"
                        />
                        <span>{clipLook.brightness} %</span>
                      </label>
                      <div className="editor-settings-row">
                        <span className="field-note">
                          Aclara u oscurece los fotogramas de los clips.
                        </span>
                        <button
                          type="button"
                          className="secondary-button compact"
                          disabled={clipLook.brightness === 100}
                          onClick={() =>
                            setClipLook((look) => ({ ...look, brightness: 100 }))
                          }
                        >
                          Normal
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="editor-clip-colors">
                        {CLIP_COLORS.map((color) => (
                          <button
                            key={color}
                            type="button"
                            className={`editor-clip-swatch ${
                              clipLook.color.toLowerCase() === color
                                ? "is-selected"
                                : ""
                            }`}
                            style={{ background: color }}
                            aria-label={`Color ${color}`}
                            aria-pressed={clipLook.color.toLowerCase() === color}
                            onClick={() =>
                              setClipLook((look) => ({ ...look, color }))
                            }
                          />
                        ))}
                        <label
                          className="editor-clip-swatch is-custom"
                          title="Elegir otro color"
                        >
                          <input
                            type="color"
                            value={clipLook.color}
                            onChange={(event) =>
                              setClipLook((look) => ({
                                ...look,
                                color: event.target.value,
                              }))
                            }
                            aria-label="Elegir otro color"
                          />
                        </label>
                      </div>
                      <div className="field-note">
                        Los clips se muestran con este color en lugar de los
                        fotogramas.
                      </div>
                    </>
                  )}
                </div>

                <div className="editor-settings-section">
                  <div className="editor-settings-title">Herramientas</div>
                  <div className="segmented editor-settings-segmented">
                    <button
                      type="button"
                      className={toolsMode === "basic" ? "is-active" : ""}
                      onClick={() => setToolsMode("basic")}
                    >
                      Básicas
                    </button>
                    <button
                      type="button"
                      className={toolsMode === "advanced" ? "is-active" : ""}
                      onClick={() => setToolsMode("advanced")}
                    >
                      Avanzadas
                    </button>
                  </div>
                  <div className="field-note">
                    {toolsMode === "basic"
                      ? "Solo lo esencial: biblioteca, timeline, recorte, texto, audio básico, encuadre y exportación."
                      : "Muestra todo: velocidad/rampas, keyframes, auto-reframe, chroma, color/LUT, efectos de audio, ducking y gráficos."}
                  </div>
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={() => {
              pausePlayback();
              undo();
            }}
            disabled={!canUndo}
            title="Deshacer (Ctrl/Cmd + Z)"
            aria-label="Deshacer"
          >
            <IconUndo size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={() => {
              pausePlayback();
              redo();
            }}
            disabled={!canRedo}
            title="Rehacer (Ctrl/Cmd + Shift + Z)"
            aria-label="Rehacer"
          >
            <IconRedo size={16} />
          </button>
          <button
            type="button"
            className={`secondary-button compact editor-queue-button${
              exportQueue.running ? " is-running" : ""
            }`}
            onClick={() => setExportQueueOpen(true)}
            title="Abrir la cola de exportación"
          >
            <IconFilm size={14} /> Cola
            {pendingExportCount > 0 && (
              <span className="editor-queue-badge">
                {pendingExportCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className="primary-button small"
            disabled={project.clips.length === 0 || appBusy}
            onClick={openExport}
            title={
              appBusy
                ? "Hay una codificación en curso"
                : project.clips.length === 0
                  ? "Añade al menos un clip"
                  : "Añadir una exportación a la cola"
            }
          >
            <IconSpark size={14} /> Exportar
          </button>
        </div>
      </header>
      <ProjectRecoveryBanner file={projectFile} />

      <div className="editor-main">
        {!leftSlot && libraryPanel}

        <EditorPreview
          ref={previewRef}
          project={project}
          selectedClip={selectedClip}
          selectedAsset={selectedAsset}
          currentTime={currentTime}
          playing={playing}
          thumbnails={thumbnails}
          waveforms={waveforms}
          missing={missing}
          previewError={previewError}
          onTogglePlay={togglePlay}
          onSeek={seekTo}
          onTimeUpdate={handlePlaybackTime}
          onEnded={handlePlaybackEnded}
          onError={handlePlaybackError}
          onEditCanvas={() => setCanvasOpen(true)}
          previewFocus={previewFocus}
          onTogglePreviewFocus={() => setPreviewFocus((value) => !value)}
          trimming={timelineTrimming}
          onPlaybackBlocked={handlePlaybackBlocked}
          onPlaybackReady={handlePlaybackReady}
          onProxyPlay={handleProxyPlay}
          onTransformSnapshot={snapshot}
          onTransformChange={transformClipLive}
          selectedTitleId={selectedTitleId}
          onSelectTitle={selectTitle}
          onTitleSnapshot={snapshot}
          onTitleChange={changeTitleLive}
          previewResolution={previewResolution}
          previewHeight={previewHeight}
          encoderPreference={encoderPreference}
          onPreviewResolutionChange={setPreviewResolution}
          selectedGraphicId={selectedGraphicId}
          onSelectGraphic={selectGraphic}
          onGraphicSnapshot={snapshot}
          onGraphicChange={changeGraphicLive}
          tracking={tracking.stage}
          trackingAvailable={trackingClip !== null}
          onOpenTracking={() => {
            if (trackingClip) {
              if (trackingClip.id !== selectedClipId) {
                selectClip(trackingClip.id);
              }
              tracking.open();
            }
          }}
        />

        {!rightSlot && inspectorPanel}
      </div>

      {leftSlot && createPortal(libraryPanel, leftSlot)}
      {rightSlot && createPortal(inspectorPanel, rightSlot)}
      <div
        className="editor-split-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Cambiar el tamaño de la vista previa y la timeline"
        title="Arrastra para repartir el espacio · doble clic para restablecer"
        onPointerDown={beginTimelineResize}
        onDoubleClick={() => setTimelineHeight(null)}
      />
      <EditorTimeline
        project={project}
        collapsed={timelineCollapsed}
        onToggleCollapsed={() => setTimelineCollapsed((value) => !value)}
        onTrimmingChange={setTimelineTrimming}
        selectedClipId={selectedClipId}
        selectedAudioClipId={selectedAudioClipId}
        selectedTitleId={selectedTitleId}
        selectedGraphicId={selectedGraphicId}
        activeTrackId={activeTrackId}
        activeAudioTrackId={activeAudioTrackId}
        currentTime={currentTime}
        playing={playing}
        pxPerSec={pxPerSec}
        fps={project.canvas.fps}
        thumbnails={thumbnails}
        waveforms={waveforms}
        filmstrips={filmstrips}
        clipLook={clipLook}
        missing={missing}
        onSelectClip={selectClip}
        onSelectAudioClip={selectAudioClip}
        onSelectTitle={selectTitle}
        onSelectGraphic={selectGraphic}
        onSelectTrack={setActiveTrackId}
        onSelectAudioTrack={setActiveAudioTrackId}
        onSeek={seekTo}
        onArrangeClips={arrangeClipsLive}
        onMoveAudioClip={moveAudioClipLive}
        onSnapshot={snapshot}
        onResizeAudioClip={resizeAudioClipLive}
        onChangeTitle={changeTitleLive}
        onChangeGraphic={changeGraphicLive}
        onToggleTrackHidden={toggleTrackHidden}
        onToggleTrackLocked={toggleTrackLocked}
        onToggleAudioTrackMuted={toggleAudioTrackMuted}
        onAddVideoTrack={addVideoTrack}
        onAddAudioTrack={addAudioTrack}
        onAddTitle={addTitle}
        onSplitClip={splitAtPlayhead}
        onRippleDelete={rippleDeleteSelected}
        inPoint={clampedInPoint}
        outPoint={clampedOutPoint}
        onClearRange={clearRangeMarks}
        onEditTransition={openTransition}
        onVideoFade={changeVideoFade}
        onAudioFade={changeAudioFade}
        onToggleClipMuted={toggleClipMuted}
        onZoomChange={setPxPerSec}
      />

      {dragging && (
        <div className="editor-drop-overlay">
          <span>Suelta para añadir videos, imágenes o audio al Editor</span>
        </div>
      )}

      {trimClip && trimAsset && (
        <TrimModal
          path={trimAsset.path}
          title={trimAsset.name}
          durationSec={trimAsset.durationSec}
          maxDurationSec={null}
          initialTrim={{
            startSec: trimClip.trimStartSec,
            endSec: trimClip.trimEndSec,
          }}
          poster={thumbnails[trimAsset.id]}
          previewResolution={previewResolution}
          onApply={applyTrimRange}
          onClose={() => setTrimClipId(null)}
          onOpenExternal={() => void openExternal(trimAsset.path)}
        />
      )}

      {libraryTrimAsset && (
        <TrimModal
          kind={libraryTrimAsset.kind === "audio" ? "audio" : "video"}
          path={libraryTrimAsset.path}
          title={libraryTrimAsset.name}
          durationSec={libraryTrimAsset.durationSec}
          maxDurationSec={null}
          initialTrim={null}
          poster={thumbnails[libraryTrimAsset.id]}
          previewResolution={previewResolution}
          destination={{
            tracks:
              libraryTrimAsset.kind === "audio"
                ? project.audioTracks.map((track) => ({
                    id: track.id,
                    label: `${track.name}${
                      track.muted ? " (silenciada)" : ""
                    }${
                      track.role === "voz"
                        ? " · Voz"
                        : track.role === "musica"
                          ? " · Música"
                          : track.role === "efectos"
                            ? " · Efectos"
                            : ""
                    }`,
                  }))
                : project.videoTracks.map((track) => ({
                    id: track.id,
                    label: `${track.name}${
                      track.locked ? " (bloqueada)" : ""
                    }${track.hidden ? " (oculta)" : ""}`,
                    disabled: track.locked,
                  })),
            initialTrackId:
              libraryTrimAsset.kind === "audio"
                ? activeAudioTrackId
                : activeTrackId,
            initialPlacement: "cursor",
            cursorSec: currentTime,
            onApply: (range, trackId, placement) =>
              applyLibraryTrim(
                libraryTrimAsset.id,
                range,
                trackId,
                placement,
              ),
          }}
          onClose={() => setLibraryTrimAssetId(null)}
          onOpenExternal={() => void openExternal(libraryTrimAsset.path)}
        />
      )}

      {transitionClip && transitionPrevious && (
        <EditorTransitionDialog
          clip={transitionClip}
          previous={transitionPrevious}
          transition={transitionClip.transitionIn ?? null}
          trackClipCount={
            project.clips.filter(
              (item) => item.trackId === transitionClip.trackId,
            ).length
          }
          onApply={applyTransition}
          onApplyAll={applyTransitionToTrack}
          onRemove={removeTransition}
          onClose={() => setTransitionClipId(null)}
        />
      )}

      {removeAssetTarget && (
        <EditorRemoveAssetDialog
          asset={removeAssetTarget}
          usageCount={usageCounts[removeAssetTarget.id] ?? 0}
          onConfirm={confirmRemoveAsset}
          onClose={() => setRemoveAssetId(null)}
        />
      )}

      {removeTrackTarget && (
        <EditorRemoveLayerDialog
          track={removeTrackTarget}
          clipCount={
            project.clips.filter(
              (clip) => clip.trackId === removeTrackTarget.id,
            ).length
          }
          onConfirm={confirmRemoveTrack}
          onClose={() => setRemoveTrackId(null)}
        />
      )}

      {sceneClip && sceneAsset?.kind === "video" && (
        <SceneDetectDialog
          target={{
            clipId: sceneClip.id,
            clipName: sceneAsset.name,
            inputPath: sceneAsset.path,
            sourceStartSec: sceneClip.trimStartSec,
            sourceDurationSec: clipSourceSpan(sceneClip),
          }}
          onApply={applySceneCuts}
          onClose={() => setSceneClipId(null)}
        />
      )}

      {canvasOpen && (
        <EditorCanvasDialog
          canvas={project.canvas}
          sourceAsset={canvasSourceAsset}
          onApply={applyCanvas}
          onClose={() => setCanvasOpen(false)}
        />
      )}

      {exportOpen && (
        <EditorExportDialog
          project={project}
          outputDir={outputDir}
          appBusy={appBusy}
          exporting={false}
          progress={null}
          result={null}
          error={null}
          quality={exportQuality}
          onQualityChange={setExportQuality}
          presets={socialPresets}
          targetId={exportTargetId}
          onTargetChange={chooseExportTarget}
          fill={exportFill}
          onFillChange={setExportFill}
          format={exportFormat}
          onFormatChange={(next) => setExportFormat(normalizeOutputFormat(next))}
          normalizeAudio={exportNormalizeAudio}
          onNormalizeAudioChange={setExportNormalizeAudio}
          extraAudioTrackIds={exportExtraAudioTrackIds}
          onExtraAudioTrackIdsChange={setExportExtraAudioTrackIds}
          targetLufs={exportTargetLufs}
          onTargetLufsChange={setExportTargetLufs}
          truePeakDbtp={exportTruePeakDbtp}
          onTruePeakChange={setExportTruePeakDbtp}
          tonemap={exportTonemap}
          onTonemapChange={setExportTonemap}
          range={exportRange}
          useRange={exportUseRange}
          onUseRangeChange={setExportUseRange}
          onStart={enqueueExport}
          onCancel={closeExport}
          onClose={closeExport}
          onOpenFolder={(path) => void openOutputFolder(path)}
          onPreview={(path) => setExportPreview(path)}
          encoderLabel={editorEncoderLabel}
          queuedExports={pendingExportCount}
        />
      )}

      <EditorExportQueueDialog
        open={exportQueueOpen}
        items={exportQueue.items}
        paused={exportQueue.paused}
        active={exportQueue.active}
        running={exportQueue.running}
        appBusy={appBusy}
        onClose={() => setExportQueueOpen(false)}
        onPause={exportQueue.pause}
        onResume={exportQueue.resume}
        onCancelCurrent={() => void exportQueue.cancelCurrent()}
        onCancelAll={() => void exportQueue.cancelAll()}
        onRetryItem={exportQueue.retryItem}
        onRetryFailed={exportQueue.retryFailed}
        onRemoveItem={exportQueue.removeItem}
        onClearFinished={exportQueue.clearFinished}
        onOpenFolder={(path) => void openOutputFolder(path)}
        onPreview={(path) => setExportPreview(path)}
      />

      <ProjectDialogs file={projectFile} />

      {exportPreview && (
        <VideoPreview
          path={exportPreview}
          title={fileName(exportPreview)}
          onClose={() => setExportPreview(null)}
          onOpenExternal={() => void openExternal(exportPreview)}
        />
      )}
    </div>
  );
});

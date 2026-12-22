import { withAnchorPaths } from "./anchor";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DonePayload, EncodeProgress } from "../types";
import { newJobId } from "../lib/format";
import type {
  EditorExportFill,
  EditorExportQuality,
  EditorProject,
  EditorTonemap,
  EditorOutputFormat,
} from "./types";
import { normalizeOutputFormat } from "./exportFormat";

export type EditorExportQueueStatus =
  | "pending"
  | "rendering"
  | "done"
  | "error"
  | "cancelled"
  | "interrupted";

export interface EditorExportQueueItem {
  id: string;
  projectName: string;
  project: EditorProject;
  durationSec: number;
  quality: EditorExportQuality;
  targetId: string;
  targetLabel: string;
  fill: EditorExportFill;
  container: EditorOutputFormat["container"];
  videoCodec: EditorOutputFormat["videoCodec"];
  audioCodec: EditorOutputFormat["audioCodec"];
  audioBitrateKbps: number | null;
  tenBit: boolean;
  normalizeAudio: boolean;
  extraAudioTrackIds: string[];
  targetLufs: number;
  truePeakDbtp: number;
  tonemap: EditorTonemap;
  status: EditorExportQueueStatus;
  progress: EncodeProgress | null;
  outputPath?: string;
  sizeBytes?: number;
  elapsedSec?: number;
  error?: string;
  note?: string;
  createdAt: number;
  updatedAt: number;
}

export type EditorExportQueueInput = Omit<
  EditorExportQueueItem,
  | "id"
  | "status"
  | "progress"
  | "outputPath"
  | "sizeBytes"
  | "elapsedSec"
  | "error"
  | "note"
  | "createdAt"
  | "updatedAt"
>;

type PersistedQueue = {
  version: 1;
  items: EditorExportQueueItem[];
  paused: boolean;
  updatedAt: number;
};

const STORAGE_KEY = "vc-editor-export-queue-v1";

type Options = {
  appBusy: boolean;
  onBusyChange: (busy: boolean) => void;
  onToast: (message: string) => void;
};

export function useEditorExportQueue({
  appBusy,
  onBusyChange,
  onToast,
}: Options) {
  const [items, setItems] = useState<EditorExportQueueItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [paused, setPaused] = useState(true);
  const [active, setActive] = useState(false);
  const [running, setRunning] = useState(false);

  const itemsRef = useRef<EditorExportQueueItem[]>([]);
  const pausedRef = useRef(true);
  const activeRef = useRef(false);
  const runningRef = useRef(false);
  const activeJobRef = useRef<{ jobId: string; itemId: string } | null>(null);
  const appBusyRef = useRef(appBusy);
  const startItemRef = useRef<(item: EditorExportQueueItem) => void>(() => {});
  const processNextRef = useRef<() => void>(() => {});

  const setPausedBoth = useCallback((value: boolean) => {
    pausedRef.current = value;
    setPaused(value);
  }, []);

  const setActiveBoth = useCallback((value: boolean) => {
    activeRef.current = value;
    setActive(value);
  }, []);

  const setRunningBoth = useCallback((value: boolean) => {
    runningRef.current = value;
    setRunning(value);
  }, []);

  const updateItem = useCallback(
    (id: string, patch: Partial<EditorExportQueueItem>) => {
      const next = itemsRef.current.map((item) =>
        item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item,
      );
      itemsRef.current = next;
      setItems(next);
    },
    [],
  );

  const persist = useCallback(
    (nextItems: EditorExportQueueItem[], nextPaused: boolean) => {
      try {
        const payload: PersistedQueue = {
          version: 1,
          items: nextItems.map((item) => ({ ...item, progress: null })),
          paused: nextPaused,
          updatedAt: Date.now(),
        };
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch (error) {
        onToast(`No se pudo guardar la cola de exportación: ${String(error)}`);
      }
    },
    [onToast],
  );

  const processNext = useCallback(() => {
    if (!activeRef.current || activeJobRef.current) {
      return;
    }
    if (pausedRef.current || appBusyRef.current) {
      if (!activeJobRef.current) {
        setActiveBoth(false);
      }
      return;
    }
    const next = itemsRef.current.find((item) => item.status === "pending");
    if (!next) {
      setActiveBoth(false);
      setPausedBoth(false);
      return;
    }
    startItemRef.current(next);
  }, [setActiveBoth, setPausedBoth]);

  const startItem = useCallback(
    async (item: EditorExportQueueItem) => {
      const jobId = newJobId();
      activeJobRef.current = { jobId, itemId: item.id };
      setRunningBoth(true);
      updateItem(item.id, {
        status: "rendering",
        progress: null,
        error: undefined,
        note: undefined,
      });
      persist(itemsRef.current, pausedRef.current);

      try {
        await invoke<string>("start_editor_export", {
          jobId,
          project: withAnchorPaths(item.project),
          quality: item.quality,
          presetId: item.targetId === "master" ? null : item.targetId,
          fill: item.fill,
          audioOptions: {
            normalizeLoudness: item.normalizeAudio,
            targetLufs: item.targetLufs,
            truePeakDbtp: item.truePeakDbtp,
            extraTrackIds: item.extraAudioTrackIds ?? [],
          },
          tonemap: item.tonemap,
          container: item.container,
          videoCodec: item.videoCodec,
          audioCodec: item.audioCodec,
          audioBitrateKbps: item.audioBitrateKbps,
          tenBit: item.tenBit,
        });
      } catch (error) {
        updateItem(item.id, {
          status: "error",
          error: String(error),
          progress: null,
        });
        activeJobRef.current = null;
        setRunningBoth(false);
        persist(itemsRef.current, pausedRef.current);
        if (pausedRef.current) {
          setActiveBoth(false);
        } else {
          processNextRef.current();
        }
      }
    },
    [persist, setActiveBoth, setRunningBoth, updateItem],
  );

  useEffect(() => {
    appBusyRef.current = appBusy;
  }, [appBusy]);

  useEffect(() => {
    startItemRef.current = (item) => {
      void startItem(item);
    };
    processNextRef.current = processNext;
  }, [processNext, startItem]);

  useEffect(() => {
    let disposed = false;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PersistedQueue;
        if (parsed.version === 1 && Array.isArray(parsed.items)) {
          const restored = parsed.items
            .filter(
              (item): item is EditorExportQueueItem =>
                Boolean(item && typeof item === "object" && item.project),
            )
            .map((item) => {
              const format = normalizeOutputFormat(item);
              return {
                ...item,
                ...format,
                project: {
                  ...item.project,
                  chapters: Array.isArray(item.project.chapters)
                    ? item.project.chapters
                    : [],
                  subtitles: Array.isArray(item.project.subtitles)
                    ? item.project.subtitles
                    : [],
                },
                extraAudioTrackIds: Array.isArray(item.extraAudioTrackIds)
                  ? item.extraAudioTrackIds
                  : [],
                progress: null,
                status:
                  item.status === "rendering"
                    ? ("interrupted" as const)
                    : item.status,
                updatedAt: Date.now(),
              };
            });
          itemsRef.current = restored;
          setItems(restored);
          const hasPending = restored.some(
            (item) =>
              item.status === "pending" || item.status === "interrupted",
          );
          pausedRef.current = hasPending;
          setPaused(hasPending);
          activeRef.current = false;
          setActive(false);
        }
      }
    } catch (error) {
      if (!disposed) {
        onToast(`No se pudo cargar la cola de exportación: ${String(error)}`);
      }
    } finally {
      if (!disposed) {
        setLoaded(true);
      }
    }
    return () => {
      disposed = true;
    };
  }, [onToast]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const setup = async () => {
      try {
        const progressUnlisten = await listen<EncodeProgress>(
          "editor-progress",
          (event) => {
            const activeJob = activeJobRef.current;
            if (!activeJob || event.payload.jobId !== activeJob.jobId) {
              return;
            }
            updateItem(activeJob.itemId, { progress: event.payload });
          },
        );

        const doneUnlisten = await listen<DonePayload>(
          "editor-done",
          (event) => {
            const activeJob = activeJobRef.current;
            if (!activeJob || event.payload.jobId !== activeJob.jobId) {
              return;
            }
            updateItem(activeJob.itemId, {
              status: "done",
              outputPath: event.payload.outputPath,
              sizeBytes: event.payload.sizeBytes,
              elapsedSec: event.payload.elapsedSec,
              progress: null,
              error: undefined,
              note: undefined,
            });
            activeJobRef.current = null;
            setRunningBoth(false);
            persist(itemsRef.current, pausedRef.current);
            onToast("Exportación completada.");
            if (pausedRef.current) {
              setActiveBoth(false);
            } else {
              processNextRef.current();
            }
          },
        );

        const errorUnlisten = await listen<{
          jobId: string;
          message: string;
        }>("editor-error", (event) => {
          const activeJob = activeJobRef.current;
          if (!activeJob || event.payload.jobId !== activeJob.jobId) {
            return;
          }
          updateItem(activeJob.itemId, {
            status: "error",
            error: event.payload.message,
            progress: null,
            note: undefined,
          });
          activeJobRef.current = null;
          setRunningBoth(false);
          persist(itemsRef.current, pausedRef.current);
          onToast("Una exportación de la cola falló.");
          if (pausedRef.current) {
            setActiveBoth(false);
          } else {
            processNextRef.current();
          }
        });

        const cancelledUnlisten = await listen<{ jobId: string }>(
          "editor-cancelled",
          (event) => {
            const activeJob = activeJobRef.current;
            if (!activeJob || event.payload.jobId !== activeJob.jobId) {
              return;
            }
            updateItem(activeJob.itemId, {
              status: "cancelled",
              progress: null,
            });
            activeJobRef.current = null;
            setRunningBoth(false);
            setActiveBoth(false);
            setPausedBoth(true);
            persist(itemsRef.current, true);
            onToast("Exportación cancelada.");
          },
        );

        const noteUnlisten = await listen<{
          jobId: string;
          message: string;
        }>("editor-note", (event) => {
          const activeJob = activeJobRef.current;
          if (!activeJob || event.payload.jobId !== activeJob.jobId) {
            return;
          }
          updateItem(activeJob.itemId, { note: event.payload.message });
          persist(itemsRef.current, pausedRef.current);
        });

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
    };

    void setup();
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [
    onToast,
    persist,
    setActiveBoth,
    setPausedBoth,
    setRunningBoth,
    updateItem,
  ]);

  useEffect(() => {
    if (!appBusy) {
      processNextRef.current();
    }
  }, [appBusy]);

  useEffect(() => {
    onBusyChange(active || running);
  }, [active, onBusyChange, running]);

  useEffect(() => {
    return () => {
      onBusyChange(false);
    };
  }, [onBusyChange]);

  const enqueue = useCallback(
    (input: EditorExportQueueInput) => {
      const now = Date.now();
      const item: EditorExportQueueItem = {
        ...input,
        id: newJobId(),
        status: "pending",
        progress: null,
        createdAt: now,
        updatedAt: now,
      };
      const next = [...itemsRef.current, item];
      itemsRef.current = next;
      setItems(next);
      setActiveBoth(true);
      setPausedBoth(false);
      persist(next, false);
      if (!appBusy) {
        processNextRef.current();
      }
    },
    [appBusy, persist, setActiveBoth, setPausedBoth],
  );

  const pause = useCallback(() => {
    setPausedBoth(true);
    if (!runningRef.current) {
      setActiveBoth(false);
    }
    persist(itemsRef.current, true);
  }, [persist, setActiveBoth, setPausedBoth]);

  const resume = useCallback(() => {
    if (appBusy) {
      onToast("Hay otra codificación en curso. Espera a que termine.");
      return;
    }
    const nextItems = itemsRef.current.map((item) =>
      item.status === "interrupted"
        ? { ...item, status: "pending" as const, progress: null }
        : item,
    );
    const hasPending = nextItems.some((item) => item.status === "pending");
    if (!hasPending) {
      onToast("No hay exportaciones pendientes.");
      setPausedBoth(false);
      return;
    }
    itemsRef.current = nextItems;
    setItems(nextItems);
    setActiveBoth(true);
    setPausedBoth(false);
    persist(nextItems, false);
    processNextRef.current();
  }, [
    appBusy,
    onToast,
    persist,
    setActiveBoth,
    setPausedBoth,
  ]);

  const cancelCurrent = useCallback(async () => {
    setPausedBoth(true);
    const activeJob = activeJobRef.current;
    if (!activeJob) {
      setActiveBoth(false);
      return;
    }
    try {
      await invoke("cancel_encode", { jobId: activeJob.jobId });
    } catch (error) {
      onToast(`No se pudo cancelar la exportación: ${String(error)}`);
    }
  }, [onToast, setActiveBoth, setPausedBoth]);

  const cancelAll = useCallback(async () => {
    const activeJob = activeJobRef.current;
    if (activeJob) {
      try {
        await invoke("cancel_encode", { jobId: activeJob.jobId });
      } catch {
        // El proceso pudo haber terminado.
      }
    }
    activeJobRef.current = null;
    setRunningBoth(false);
    setActiveBoth(false);
    setPausedBoth(false);
    const next = itemsRef.current.map((item) =>
      item.status === "pending" ||
      item.status === "rendering" ||
      item.status === "interrupted"
        ? { ...item, status: "cancelled" as const, progress: null }
        : item,
    );
    itemsRef.current = next;
    setItems(next);
    persist(next, false);
  }, [
    persist,
    setActiveBoth,
    setPausedBoth,
    setRunningBoth,
  ]);

  const retryItem = useCallback(
    (id: string) => {
      const item = itemsRef.current.find((entry) => entry.id === id);
      if (!item || item.status === "rendering") {
        return;
      }
      updateItem(id, {
        status: "pending",
        error: undefined,
        progress: null,
      });
      persist(itemsRef.current, false);
      setActiveBoth(true);
      setPausedBoth(false);
      if (!appBusy) {
        processNextRef.current();
      }
    },
    [
      appBusy,
      persist,
      setActiveBoth,
      setPausedBoth,
      updateItem,
    ],
  );

  const retryFailed = useCallback(() => {
    const next = itemsRef.current.map((item) =>
      item.status === "error" || item.status === "interrupted"
        ? {
            ...item,
            status: "pending" as const,
            error: undefined,
            progress: null,
          }
        : item,
    );
    itemsRef.current = next;
    setItems(next);
    if (next.some((item) => item.status === "pending")) {
      setActiveBoth(true);
      setPausedBoth(false);
      if (!appBusy) {
        processNextRef.current();
      }
    }
    persist(next, false);
  }, [
    appBusy,
    persist,
    setActiveBoth,
    setPausedBoth,
  ]);

  const removeItem = useCallback(
    (id: string) => {
      const item = itemsRef.current.find((entry) => entry.id === id);
      if (!item || item.status === "rendering") {
        return;
      }
      const next = itemsRef.current.filter((entry) => entry.id !== id);
      itemsRef.current = next;
      setItems(next);
      if (!next.some((item) => item.status === "pending")) {
        setActiveBoth(false);
      }
      persist(next, pausedRef.current);
    },
    [persist, setActiveBoth],
  );

  const clearFinished = useCallback(() => {
    const next = itemsRef.current.filter(
      (item) => item.status !== "done" && item.status !== "cancelled",
    );
    itemsRef.current = next;
    setItems(next);
    persist(next, pausedRef.current);
  }, [persist]);

  return {
    items,
    loaded,
    paused,
    active,
    running,
    enqueue,
    pause,
    resume,
    cancelCurrent,
    cancelAll,
    retryItem,
    retryFailed,
    removeItem,
    clearFinished,
  };
}

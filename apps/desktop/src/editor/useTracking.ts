import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import {
  clipEnd,
  clipLocalTime,
  findAsset,
  findClip,
  isClipActive,
  sourceOffsetToTimelineElapsed,
  trackIsLocked,
  uid,
} from "./project";
import {
  makeTracker,
  mergeTracking,
  neighbourKey,
  trackerOutlineAt,
  trackerQuadAt,
} from "./tracking";
import { TRACKER_SHAPES } from "./TrackingPanel";
import type {
  TrackDirection,
  TrackingControls,
  TrackingIssue,
  TrackingJob,
} from "./TrackingPanel";
import type { TrackerEditMode } from "./TrackingOverlay";
import type {
  EditorClip,
  EditorProject,
  EditorTracker,
  TrackerSample,
  TrackerShape,
  TrackerShapeKind,
  TrackOutcome,
} from "./types";

type Options = {
  clip: EditorClip | null;
  currentTime: number;
  projectRef: RefObject<EditorProject>;
  update: (
    updater: (project: EditorProject) => EditorProject,
    recordHistory?: boolean,
  ) => void;
  snapshot: () => void;
  seekTo: (time: number) => void;
  pausePlayback: () => void;
  onToast: (message: string) => void;
  onPickFile: (kind: "image" | "video") => Promise<void>;
};

/** Lo que la vista previa necesita para dibujar y editar zonas. */
export type TrackingStage = {
  visible: boolean;
  sourceTime: number;
  tracker: EditorTracker | null;
  drawing: TrackerShapeKind | null;
  editMode: TrackerEditMode;
  busy: boolean;
  onDraw: (shape: TrackerShape) => void;
  onCancelDraw: () => void;
  onSnapshot: () => void;
  onChange: (tracker: EditorTracker) => void;
};

export type TrackingPanelControls = TrackingControls & {
  openRequested: boolean;
  onOpened: () => void;
  onPanelOpen: (open: boolean) => void;
};

export function useTracking({
  clip,
  currentTime,
  projectRef,
  update,
  snapshot,
  seekTo,
  pausePlayback,
  onToast,
  onPickFile,
}: Options) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<TrackerShapeKind | null>(null);
  const [editMode, setEditMode] = useState<TrackerEditMode>("position");
  const [panelOpen, setPanelOpen] = useState(false);
  const [openRequested, setOpenRequested] = useState(false);
  const opened = useCallback(() => setOpenRequested(false), []);
  const [job, setJob] = useState<TrackingJob | null>(null);
  const [issue, setIssue] = useState<TrackingIssue | null>(null);
  const [live, setLive] = useState<TrackerSample | null>(null);
  const jobRef = useRef<{ jobId: string; clipId: string } | null>(null);

  const clipId = clip?.id ?? null;
  useEffect(() => {
    setDrawing(null);
    setIssue(null);
  }, [clipId]);
  useEffect(() => {
    if (!panelOpen) {
      setDrawing(null);
    }
  }, [panelOpen]);

  const trackers = clip?.trackers ?? [];
  const selected =
    trackers.find((item) => item.id === selectedId) ?? trackers[0] ?? null;
  const sourceTime = clip ? clipLocalTime(clip, currentTime) : 0;
  const inside = clip !== null && isClipActive(clip, currentTime);

  const changeTrackers = useCallback(
    (
      targetClip: string,
      change: (trackers: EditorTracker[]) => EditorTracker[],
      record = true,
    ) => {
      const current = projectRef.current;
      const target = findClip(current, targetClip);
      if (!target || trackIsLocked(current, target.trackId)) {
        return;
      }
      update(
        (state) => ({
          ...state,
          clips: state.clips.map((item) =>
            item.id === targetClip
              ? { ...item, trackers: change(item.trackers) }
              : item,
          ),
        }),
        record,
      );
    },
    [projectRef, update],
  );

  const changeTracker = useCallback(
    (tracker: EditorTracker, isLive = false) => {
      if (clipId) {
        changeTrackers(
          clipId,
          (items) =>
            items.map((item) => (item.id === tracker.id ? tracker : item)),
          !isLive,
        );
      }
    },
    [changeTrackers, clipId],
  );

  const seekSource = useCallback(
    (sourceSec: number, targetClip: string) => {
      const target = findClip(projectRef.current, targetClip);
      if (!target) {
        return;
      }
      const time =
        target.startSec +
        sourceOffsetToTimelineElapsed(target, sourceSec - target.trimStartSec);
      // El final del clip ya pertenece al siguiente.
      seekTo(
        Math.max(target.startSec, Math.min(clipEnd(target) - 0.002, time)),
      );
    },
    [projectRef, seekTo],
  );

  useEffect(() => {
    let disposed = false;
    const pending = listen<{
      jobId: string;
      progress: number;
      sample: TrackerSample;
    }>("tracking-progress", ({ payload }) => {
      const running = jobRef.current;
      if (disposed || !running || running.jobId !== payload.jobId) {
        return;
      }
      setJob((value) =>
        value ? { ...value, progress: payload.progress } : value,
      );
      setLive(payload.sample);
      seekSource(payload.sample.timeSec, running.clipId);
    });
    return () => {
      disposed = true;
      void pending.then((stop) => stop());
    };
  }, [seekSource]);

  const run = useCallback(
    async (trackerId: string, direction: TrackDirection) => {
      const current = projectRef.current;
      const target = clipId ? findClip(current, clipId) : null;
      const asset = target ? findAsset(current, target.assetId) : null;
      const tracker = target?.trackers.find((item) => item.id === trackerId);
      if (!target || !asset || !tracker || jobRef.current) {
        return;
      }
      pausePlayback();
      setDrawing(null);
      setIssue(null);
      const fromSec = Math.max(
        target.trimStartSec,
        Math.min(target.trimEndSec, sourceTime),
      );
      const outline = trackerOutlineAt(tracker, fromSec);
      const quad = trackerQuadAt(tracker, fromSec);
      const directions =
        direction === "both"
          ? (["forward", "backward"] as const)
          : ([direction] as const);
      const found: Array<{
        way: "forward" | "backward";
        outcome: TrackOutcome;
      }> = [];
      try {
        for (const way of directions) {
          const jobId = uid("track");
          jobRef.current = { jobId, clipId: target.id };
          setJob({ jobId, trackerId, progress: 0 });
          const outcome = await invoke<TrackOutcome>("track_zone", {
            jobId,
            request: {
              path: asset.path,
              outline,
              quad,
              mode: tracker.mode,
              fromSec,
              // Entre claves: se sigue solo hasta la siguiente.
              toSec:
                way === "forward"
                  ? Math.min(
                      target.trimEndSec,
                      neighbourKey(tracker.samples, fromSec, way)?.timeSec ??
                        Infinity,
                    )
                  : Math.max(
                      target.trimStartSec,
                      neighbourKey(tracker.samples, fromSec, way)?.timeSec ??
                        -Infinity,
                    ),
            },
          });
          found.push({ way, outcome });
          if (outcome.stop === "cancelled" || outcome.stop === "lowTexture") {
            break;
          }
        }
      } catch (error) {
        onToast(`No se pudo seguir la zona: ${String(error)}`);
      } finally {
        jobRef.current = null;
        setJob(null);
        setLive(null);
      }
      if (found.length === 0) {
        return;
      }
      changeTrackers(target.id, (items) =>
        items.map((item) =>
          item.id === trackerId
            ? found.reduce(
                (value, { way, outcome }) =>
                  mergeTracking(value, outcome, fromSec, way),
                item,
              )
            : item,
        ),
      );
      const trouble = found.find(
        ({ outcome }) =>
          outcome.stop === "lost" ||
          outcome.stop === "outOfFrame" ||
          outcome.stop === "lowTexture",
      );
      if (trouble) {
        const { outcome, way } = trouble;
        setIssue({
          trackerId,
          stop: outcome.stop,
          direction: way,
          stopSec: outcome.stopSec,
        });
        // Un fotograma más allá: ahí es donde hay que recolocar la zona.
        const frame = 1 / Math.max(1, asset.fps || 30);
        seekSource(
          outcome.stop === "lowTexture"
            ? fromSec
            : outcome.stopSec + (way === "forward" ? frame : -frame),
          target.id,
        );
      } else {
        seekSource(fromSec, target.id);
      }
    },
    [
      changeTrackers,
      clipId,
      onToast,
      pausePlayback,
      projectRef,
      seekSource,
      sourceTime,
    ],
  );

  const cancel = useCallback(() => {
    const running = jobRef.current;
    if (running) {
      void invoke("cancel_encode", { jobId: running.jobId });
    }
  }, []);

  const drawn = useCallback(
    (shape: TrackerShape) => {
      setDrawing(null);
      if (!clip || !clipId) {
        return;
      }
      const label =
        TRACKER_SHAPES.find((item) => item.kind === shape.kind)?.label ??
        "Zona";
      const count =
        clip.trackers.filter((item) => item.shape.kind === shape.kind).length +
        1;
      const tracker = makeTracker(uid("tracker"), `${label} ${count}`, shape);
      changeTrackers(clipId, (items) => [...items, tracker]);
      setSelectedId(tracker.id);
      setEditMode("position");
    },
    [changeTrackers, clip, clipId],
  );

  const working = job !== null && job.trackerId === selected?.id;
  const stage: TrackingStage = {
    visible: panelOpen && inside,
    sourceTime: working && live ? live.timeSec : sourceTime,
    tracker:
      selected && working && live
        ? { ...selected, samples: [live] }
        : selected,
    drawing,
    editMode,
    busy: working,
    onDraw: drawn,
    onCancelDraw: () => setDrawing(null),
    onSnapshot: snapshot,
    onChange: (tracker) => changeTracker(tracker, true),
  };

  const controls: TrackingPanelControls = {
    selectedId: selected?.id ?? null,
    drawing,
    editMode,
    job,
    issue,
    openRequested,
    onOpened: opened,
    onPanelOpen: setPanelOpen,
    onSelect: setSelectedId,
    onDraw: (kind) => {
      pausePlayback();
      setDrawing(kind);
    },
    onEditMode: setEditMode,
    onChange: changeTracker,
    onSnapshot: snapshot,
    onRemove: (trackerId) => {
      if (clipId) {
        changeTrackers(clipId, (items) =>
          items.filter((item) => item.id !== trackerId),
        );
      }
    },
    onTrack: (direction) => {
      if (selected) {
        void run(selected.id, direction);
      }
    },
    onCancel: cancel,
    onFinishHere: () => {
      if (issue && selected) {
        changeTracker(
          issue.direction === "forward"
            ? { ...selected, endSec: issue.stopSec }
            : { ...selected, startSec: issue.stopSec },
        );
      }
      setIssue(null);
    },
    onDismissIssue: () => setIssue(null),
    onPickFile,
    onSeekSource: (sourceSec) => {
      if (clipId) {
        seekSource(sourceSec, clipId);
      }
    },
  };

  return {
    controls,
    stage,
    open: () => setOpenRequested(true),
    panelOpen,
  };
}

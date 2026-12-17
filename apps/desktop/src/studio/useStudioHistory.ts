import { useCallback, useRef, useState } from "react";
import type { StudioProject } from "./types";

const HISTORY_LIMIT = 60;

export function useStudioHistory(initial: StudioProject) {
  const [project, setProject] = useState(initial);
  const projectRef = useRef(initial);
  const pastRef = useRef<StudioProject[]>([]);
  const futureRef = useRef<StudioProject[]>([]);
  const [revision, setRevision] = useState(0);

  const commit = useCallback(
    (next: StudioProject, recordHistory: boolean) => {
      if (next === projectRef.current) {
        return;
      }
      if (recordHistory) {
        pastRef.current.push(projectRef.current);
        if (pastRef.current.length > HISTORY_LIMIT) {
          pastRef.current.shift();
        }
        futureRef.current = [];
      }
      projectRef.current = next;
      setProject(next);
      setRevision((value) => value + 1);
    },
    [],
  );

  const update = useCallback(
    (
      updater: (project: StudioProject) => StudioProject,
      recordHistory = true,
    ) => {
      const current = projectRef.current;
      const next = updater(current);
      if (next === current) {
        return;
      }
      commit({ ...next, updatedAt: Date.now() }, recordHistory);
    },
    [commit],
  );

  const snapshot = useCallback(() => {
    pastRef.current.push(projectRef.current);
    if (pastRef.current.length > HISTORY_LIMIT) {
      pastRef.current.shift();
    }
    futureRef.current = [];
    setRevision((value) => value + 1);
  }, []);

  const undo = useCallback(() => {
    const previous = pastRef.current.pop();
    if (!previous) {
      return;
    }
    futureRef.current.push(projectRef.current);
    const next = { ...previous, updatedAt: Date.now() };
    projectRef.current = next;
    setProject(next);
    setRevision((value) => value + 1);
  }, []);

  const redo = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) {
      return;
    }
    pastRef.current.push(projectRef.current);
    const restored = { ...next, updatedAt: Date.now() };
    projectRef.current = restored;
    setProject(restored);
    setRevision((value) => value + 1);
  }, []);

  const reset = useCallback((next: StudioProject) => {
    pastRef.current = [];
    futureRef.current = [];
    projectRef.current = next;
    setProject(next);
    setRevision((value) => value + 1);
  }, []);

  return {
    project,
    projectRef,
    update,
    snapshot,
    undo,
    redo,
    reset,
    canUndo: pastRef.current.length > 0,
    canRedo: futureRef.current.length > 0,
    revision,
  };
}

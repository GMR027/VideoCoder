import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { newJobId } from "../lib/format";

export type ClipJobState = { id: string; label: string; progress: number };

/** Un análisis o proceso largo sobre un clip, con avance y cancelación. */
export function useClipJob() {
  const [job, setJob] = useState<ClipJobState | null>(null);
  const activeRef = useRef<string | null>(null);

  useEffect(() => {
    const unlisten = listen<{ jobId: string; progress: number }>(
      "clip-job-progress",
      ({ payload }) => {
        setJob((current) =>
          current?.id === payload.jobId
            ? { ...current, progress: payload.progress }
            : current,
        );
      },
    );
    return () => {
      void unlisten.then((stop) => stop());
      if (activeRef.current) {
        void invoke("cancel_encode", { jobId: activeRef.current });
      }
    };
  }, []);

  /** Devuelve `null` si se canceló. */
  const run = useCallback(
    async <T,>(
      label: string,
      command: string,
      args: Record<string, unknown>,
    ): Promise<T | null> => {
      if (activeRef.current) {
        throw new Error("espera a que termine el trabajo en curso");
      }
      const id = newJobId();
      activeRef.current = id;
      setJob({ id, label, progress: 0 });
      try {
        return await invoke<T>(command, { ...args, jobId: id });
      } catch (error) {
        if (String(error).includes("cancelado")) {
          return null;
        }
        throw error;
      } finally {
        activeRef.current = null;
        setJob(null);
      }
    },
    [],
  );

  const cancel = useCallback(() => {
    if (activeRef.current) {
      void invoke("cancel_encode", { jobId: activeRef.current });
    }
  }, []);

  return { job, run, cancel };
}

export function ClipJobBar({
  job,
  onCancel,
}: {
  job: ClipJobState | null;
  onCancel: () => void;
}) {
  if (!job) {
    return null;
  }
  return (
    <div className="clip-job" role="status">
      <span>
        {job.label} {Math.round(job.progress * 100)} %
      </span>
      <progress value={job.progress} max={1} aria-label={job.label} />
      <button
        type="button"
        className="secondary-button compact"
        onClick={onCancel}
      >
        Cancelar
      </button>
    </div>
  );
}

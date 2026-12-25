import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { fileName } from "./format";

export type ProjectKind = "editor" | "studio";

export type RecentProject = {
  path: string;
  name: string;
  modifiedMs: number;
};

type OpenedProject = {
  path: string;
  project: unknown;
  missing: string[];
};

type RecoveryState = {
  path: string | null;
  savedAtMs: number;
  project: unknown;
};

/** Diálogo pendiente de respuesta. */
export type ProjectPrompt =
  | { kind: "unsaved" }
  | { kind: "missing"; opened: OpenedProject; busy: boolean };

type NamedProject = { name: string; updatedAt: number };

type Options<T extends NamedProject> = {
  kind: ProjectKind;
  active: boolean;
  loaded: boolean;
  /** No permite cambiar de proyecto (exportación o grabación en curso). */
  busy: boolean;
  project: T;
  projectRef: { readonly current: T };
  defaultName: string;
  createDefault: () => T;
  normalize: (raw: unknown) => T;
  /** Sustituye el proyecto abierto y reinicia la selección y el cursor. */
  apply: (project: T) => void;
  rename: (name: string) => void;
  onToast: (message: string) => void;
};

const EXTENSIONS: Record<ProjectKind, string> = {
  editor: "vcedit",
  studio: "vcaudio",
};

const LABELS: Record<ProjectKind, string> = {
  editor: "Proyecto del Editor de VC",
  studio: "Proyecto de Estudio de VC",
};

const RECOVERY_DELAY_MS = 1500;

function errorText(error: unknown): string {
  return String(error).replace(/^Error:\s*/, "");
}

function baseName(path: string): string {
  return fileName(path).replace(/\.[^.]+$/, "");
}

/**
 * Archivo del proyecto abierto: guardar, abrir, recientes, cambios sin guardar
 * y recuperación. Lo comparten el Editor y Estudio.
 */
export function useProjectFile<T extends NamedProject>(options: Options<T>) {
  const { kind, active, loaded, busy, project, projectRef, onToast } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [path, setPath] = useState<string | null>(null);
  const [recents, setRecents] = useState<RecentProject[]>([]);
  const [recovery, setRecovery] = useState<RecoveryState | null>(null);
  const [prompt, setPrompt] = useState<ProjectPrompt | null>(null);
  const [saving, setSaving] = useState(false);
  // Último estado guardado (o recién abierto). `null`: aún sin punto de partida.
  const [saved, setSaved] = useState<T | null>(null);
  const pathRef = useRef<string | null>(null);
  const savedRef = useRef<T | null>(null);
  const savingRef = useRef(false);
  const pendingActionRef = useRef<(() => void) | null>(null);

  const dirty = loaded && saved !== null && project !== saved;

  const markSaved = useCallback((snapshot: T | null, nextPath: string | null) => {
    pathRef.current = nextPath;
    savedRef.current = snapshot;
    setPath(nextPath);
    setSaved(snapshot);
  }, []);

  /** Fija el punto de partida (al arrancar o al recargar la ventana). */
  const begin = useCallback(
    (snapshot: T, nextPath: string | null, isDirty: boolean) => {
      markSaved(isDirty ? ({ ...snapshot } as T) : snapshot, nextPath);
    },
    [markSaved],
  );

  const refreshRecents = useCallback(() => {
    invoke<RecentProject[]>("project_recents", { kind })
      .then(setRecents)
      .catch(() => setRecents([]));
  }, [kind]);

  const clearRecoveryCopy = useCallback(() => {
    void invoke("project_recovery_save", { kind, state: null }).catch(() => {
      // Sin copia que borrar: nada que hacer.
    });
  }, [kind]);

  // Copia de los cambios sin guardar, poco después de cada edición.
  useEffect(() => {
    if (!dirty) {
      return;
    }
    const timer = window.setTimeout(() => {
      void invoke("project_recovery_save", {
        kind,
        state: {
          path: pathRef.current,
          savedAtMs: Date.now(),
          project,
        } satisfies RecoveryState,
      }).catch((error) => {
        console.warn("No se pudo guardar la copia de recuperación", error);
      });
    }, RECOVERY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, kind, project]);

  /** Busca cambios sin guardar de la sesión anterior. */
  const checkRecovery = useCallback(() => {
    invoke<RecoveryState | null>("project_recovery_take", { kind })
      .then(setRecovery)
      .catch(() => setRecovery(null));
  }, [kind]);

  const saveTo = useCallback(
    async (target: string): Promise<boolean> => {
      if (savingRef.current) {
        return false;
      }
      savingRef.current = true;
      setSaving(true);
      try {
        const snapshot = projectRef.current;
        const previousPath = pathRef.current;
        const finalPath = await invoke<string>("project_save", {
          kind,
          path: target,
          project: snapshot,
        });
        markSaved(snapshot, finalPath);
        // Si se siguió editando durante el guardado, la copia aún hace falta.
        if (projectRef.current === snapshot) {
          clearRecoveryCopy();
        }
        // En el mismo archivo basta con el «Guardado» de la barra.
        if (finalPath !== previousPath) {
          onToast(`Proyecto guardado: ${fileName(finalPath)}`);
        }
        return true;
      } catch (error) {
        onToast(`No se pudo guardar el proyecto: ${errorText(error)}`);
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [clearRecoveryCopy, kind, markSaved, onToast, projectRef],
  );

  const saveAs = useCallback(async (): Promise<boolean> => {
    const current = projectRef.current;
    const { defaultName, rename } = optionsRef.current;
    try {
      const directory = pathRef.current
        ? pathRef.current.replace(/[\\/][^\\/]*$/, "")
        : await invoke<string>("project_default_dir");
      const suggested =
        (current.name.trim() || defaultName).replace(/[\\/:*?"<>|]+/g, " ").trim() ||
        defaultName;
      const target = await save({
        title: "Guardar proyecto como",
        defaultPath: `${directory}/${suggested}.${EXTENSIONS[kind]}`,
        filters: [{ name: LABELS[kind], extensions: [EXTENSIONS[kind]] }],
      });
      if (!target) {
        return false;
      }
      // Un proyecto sin nombre propio toma el del archivo.
      if (projectRef.current.name.trim() === defaultName) {
        rename(baseName(target) || defaultName);
      }
      return await saveTo(target);
    } catch (error) {
      onToast(`No se pudo guardar el proyecto: ${errorText(error)}`);
      return false;
    }
  }, [kind, onToast, projectRef, saveTo]);

  const saveProject = useCallback(
    () => (pathRef.current ? saveTo(pathRef.current) : saveAs()),
    [saveAs, saveTo],
  );

  const applyOpened = useCallback(
    (opened: OpenedProject) => {
      const { normalize, apply } = optionsRef.current;
      const next = normalize(opened.project);
      apply(next);
      markSaved(next, opened.path);
      clearRecoveryCopy();
      setPrompt(null);
    },
    [clearRecoveryCopy, markSaved],
  );

  const openPath = useCallback(
    async (target: string) => {
      try {
        const opened = await invoke<OpenedProject>("project_open", {
          kind,
          path: target,
        });
        if (opened.missing.length > 0) {
          setPrompt({ kind: "missing", opened, busy: false });
        } else {
          applyOpened(opened);
        }
      } catch (error) {
        onToast(`No se pudo abrir el proyecto: ${errorText(error)}`);
        refreshRecents();
      }
    },
    [applyOpened, kind, onToast, refreshRecents],
  );

  /** Ejecuta `action`, preguntando antes si hay cambios sin guardar. */
  const guard = useCallback(
    (action: () => void) => {
      if (optionsRef.current.busy) {
        onToast("Espera a que termine la tarea en curso para cambiar de proyecto.");
        return;
      }
      if (savedRef.current !== null && projectRef.current !== savedRef.current) {
        pendingActionRef.current = action;
        setPrompt({ kind: "unsaved" });
        return;
      }
      action();
    },
    [onToast, projectRef],
  );

  const newProject = useCallback(() => {
    guard(() => {
      const next = optionsRef.current.createDefault();
      optionsRef.current.apply(next);
      markSaved(next, null);
      clearRecoveryCopy();
    });
  }, [clearRecoveryCopy, guard, markSaved]);

  const openProject = useCallback(() => {
    guard(() => {
      void (async () => {
        try {
          const directory = await invoke<string>("project_default_dir");
          const selected = await open({
            multiple: false,
            directory: false,
            title: "Abrir proyecto",
            defaultPath: directory,
            filters: [{ name: LABELS[kind], extensions: [EXTENSIONS[kind]] }],
          });
          const target = Array.isArray(selected) ? selected[0] : selected;
          if (target) {
            await openPath(target);
          }
        } catch (error) {
          onToast(`No se pudo abrir el selector: ${errorText(error)}`);
        }
      })();
    });
  }, [guard, kind, onToast, openPath]);

  const openRecent = useCallback(
    (target: string) => guard(() => void openPath(target)),
    [guard, openPath],
  );

  const answerUnsaved = useCallback(
    async (answer: "save" | "discard" | "cancel") => {
      const action = pendingActionRef.current;
      setPrompt(null);
      pendingActionRef.current = null;
      if (answer === "cancel" || (answer === "save" && !(await saveProject()))) {
        return;
      }
      action?.();
    },
    [saveProject],
  );

  const relinkMissing = useCallback(async () => {
    if (prompt?.kind !== "missing") {
      return;
    }
    try {
      const selected = await open({
        multiple: false,
        directory: true,
        title: "Carpeta donde están ahora los archivos",
      });
      const directory = Array.isArray(selected) ? selected[0] : selected;
      if (!directory) {
        return;
      }
      setPrompt({ ...prompt, busy: true });
      const opened = await invoke<OpenedProject>("project_relink", {
        path: prompt.opened.path,
        project: prompt.opened.project,
        directory,
      });
      const foundCount = prompt.opened.missing.length - opened.missing.length;
      if (opened.missing.length > 0) {
        setPrompt({ kind: "missing", opened, busy: false });
        onToast(
          foundCount > 0
            ? `${foundCount} localizados; faltan ${opened.missing.length}.`
            : "En esa carpeta no están los archivos que faltan.",
        );
        return;
      }
      openRelinked(opened);
    } catch (error) {
      setPrompt({ ...prompt, busy: false });
      onToast(`No se pudieron buscar los archivos: ${errorText(error)}`);
    }

    function openRelinked(opened: OpenedProject) {
      applyOpened(opened);
      // Las rutas cambiaron: queda pendiente de guardar.
      markSaved({ ...optionsRef.current.projectRef.current }, opened.path);
      onToast("Archivos localizados. Guarda el proyecto para conservarlo.");
    }
  }, [applyOpened, markSaved, onToast, prompt]);

  const openWithMissing = useCallback(() => {
    if (prompt?.kind === "missing") {
      applyOpened(prompt.opened);
    }
  }, [applyOpened, prompt]);

  const cancelPrompt = useCallback(() => {
    pendingActionRef.current = null;
    setPrompt(null);
  }, []);

  const discardRecovery = useCallback(() => {
    setRecovery(null);
    void invoke("project_recovery_discard", { kind }).catch((error) =>
      onToast(`No se pudo borrar la copia: ${errorText(error)}`),
    );
  }, [kind, onToast]);

  const recover = useCallback(() => {
    if (!recovery) {
      return;
    }
    guard(() => {
      const next = optionsRef.current.normalize(recovery.project);
      optionsRef.current.apply(next);
      // Recuperado pero aún sin guardar: se vuelve a copiar enseguida.
      markSaved({ ...next }, recovery.path);
      void invoke("project_recovery_save", {
        kind,
        state: { ...recovery, project: next },
      })
        .then(() => {
          setRecovery(null);
          return invoke("project_recovery_discard", { kind });
        })
        .catch((error) =>
          onToast(`No se pudo actualizar la copia: ${errorText(error)}`),
        );
      onToast("Cambios recuperados. Guarda el proyecto para conservarlos.");
    });
  }, [guard, kind, markSaved, onToast, recovery]);

  useEffect(() => {
    if (!active || !loaded) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (!["s", "o", "n"].includes(key) || (event.shiftKey && key !== "s")) {
        return;
      }
      event.preventDefault();
      if (event.repeat || document.querySelector(".modal-backdrop")) {
        return;
      }
      // Confirma el campo que se esté editando (p. ej. el nombre) antes de guardar.
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (key === "s") {
        void (event.shiftKey ? saveAs() : saveProject());
      } else if (key === "o") {
        openProject();
      } else {
        newProject();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, loaded, newProject, openProject, saveAs, saveProject]);

  return {
    path,
    pathRef,
    dirty,
    saving,
    busy,
    recents,
    recovery,
    prompt,
    begin,
    checkRecovery,
    refreshRecents,
    newProject,
    openProject,
    openRecent,
    saveProject,
    saveAs,
    answerUnsaved,
    relinkMissing,
    openWithMissing,
    cancelPrompt,
    recover,
    discardRecovery,
  };
}

export type ProjectFile = Pick<
  ReturnType<typeof useProjectFile<NamedProject>>,
  | "path"
  | "dirty"
  | "saving"
  | "busy"
  | "recents"
  | "recovery"
  | "prompt"
  | "refreshRecents"
  | "newProject"
  | "openProject"
  | "openRecent"
  | "saveProject"
  | "saveAs"
  | "answerUnsaved"
  | "relinkMissing"
  | "openWithMissing"
  | "cancelPrompt"
  | "recover"
  | "discardRecovery"
>;

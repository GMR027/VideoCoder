import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  EditorChapter,
  EditorProject,
  EditorSubtitleTrack,
} from "./types";
import { uid } from "./project";
import {
  SUBTITLE_LANGUAGES,
  defaultSubtitleTrackName,
  parseSubtitleFile,
} from "./subtitles";
import { formatTimecode } from "../lib/format";
import {
  IconPlus,
  IconTrash,
  IconUpload,
  IconWarning,
} from "../components/Icons";

type Props = {
  project: EditorProject;
  currentTime: number;
  onChangeChapters: (chapters: EditorChapter[]) => void;
  onChangeSubtitles: (subtitles: EditorSubtitleTrack[]) => void;
  onSeek: (time: number) => void;
  onToast?: (message: string) => void;
};

function sortChapters(chapters: EditorChapter[]): EditorChapter[] {
  return [...chapters].sort((left, right) => left.startSec - right.startSec);
}

export function ProjectMetadataPanel({
  project,
  currentTime,
  onChangeChapters,
  onChangeSubtitles,
  onSeek,
  onToast,
}: Props) {
  const chapters = project.chapters ?? [];
  const subtitles = project.subtitles ?? [];

  const addChapter = () => {
    const startSec = Math.max(0, Math.round(currentTime * 100) / 100);
    const chapter: EditorChapter = {
      id: uid("chapter"),
      startSec,
      title: `Capítulo ${chapters.length + 1}`,
    };
    onChangeChapters(sortChapters([...chapters, chapter]));
  };

  const updateChapter = (id: string, patch: Partial<EditorChapter>) => {
    onChangeChapters(
      sortChapters(
        chapters.map((chapter) =>
          chapter.id === id ? { ...chapter, ...patch } : chapter,
        ),
      ),
    );
  };

  const removeChapter = (id: string) => {
    onChangeChapters(chapters.filter((chapter) => chapter.id !== id));
  };

  const pickSubtitles = async () => {
    const selected = await open({
      multiple: false,
      title: "Importar subtítulos SRT o VTT",
      filters: [{ name: "Subtítulos", extensions: ["srt", "vtt"] }],
    });
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (!path) {
      return;
    }
    try {
      const raw = await invoke<string>("read_subtitle_file", { path });
      const cues = parseSubtitleFile(raw, path);
      if (cues.length === 0) {
        onToast?.("No se encontraron subtítulos válidos en el archivo.");
        return;
      }
      const track: EditorSubtitleTrack = {
        id: uid("subtitle"),
        name: defaultSubtitleTrackName(path),
        language: "und",
        default: subtitles.length === 0,
        forced: false,
        cues,
      };
      onChangeSubtitles([...subtitles, track]);
      onToast?.(`${cues.length} subtítulos importados como pista suave.`);
    } catch (error) {
      onToast?.(`No se pudieron importar los subtítulos: ${String(error)}`);
    }
  };

  const updateTrack = (id: string, patch: Partial<EditorSubtitleTrack>) => {
    onChangeSubtitles(
      subtitles.map((track) =>
        track.id === id ? { ...track, ...patch } : track,
      ),
    );
  };

  const setDefaultTrack = (id: string) => {
    onChangeSubtitles(
      subtitles.map((track) => ({
        ...track,
        default: track.id === id,
      })),
    );
  };

  const removeTrack = (id: string) => {
    const next = subtitles.filter((track) => track.id !== id);
    if (next.length > 0 && !next.some((track) => track.default)) {
      next[0] = { ...next[0], default: true };
    }
    onChangeSubtitles(next);
  };

  return (
    <>
      <div className="inspector-section project-metadata-section">
        <div className="project-metadata-head">
          <div className="inspector-section-title">Capítulos</div>
          <button
            type="button"
            className="secondary-button compact"
            onClick={addChapter}
            title="Añadir un capítulo en la posición del cursor"
          >
            <IconPlus size={12} /> En cursor
          </button>
        </div>
        {chapters.length === 0 ? (
          <div className="field-note">
            Sin capítulos. Añade marcadores con nombre para que el reproductor
            muestre la navegación por capítulos.
          </div>
        ) : (
          <div className="project-chapter-list">
            {chapters.map((chapter) => (
              <div className="project-chapter-row" key={chapter.id}>
                <div className="project-chapter-top">
                  <button
                    type="button"
                    className="chapter-time-button"
                    onClick={() => onSeek(chapter.startSec)}
                    title="Ir a este capítulo"
                  >
                    {formatTimecode(chapter.startSec, 1)}
                  </button>
                  <button
                    type="button"
                    className="secondary-button compact project-chapter-cursor"
                    onClick={() =>
                      updateChapter(chapter.id, {
                        startSec:
                          Math.max(0, Math.round(currentTime * 100) / 100),
                      })
                    }
                    title="Mover el inicio de este capítulo al cursor"
                  >
                    Usar cursor
                  </button>
                  <button
                    type="button"
                    className="icon-button mini"
                    onClick={() => removeChapter(chapter.id)}
                    title="Eliminar capítulo"
                    aria-label="Eliminar capítulo"
                  >
                    <IconTrash size={12} />
                  </button>
                </div>
                <input
                  className="text-input project-metadata-input"
                  type="text"
                  value={chapter.title}
                  placeholder="Nombre del capítulo"
                  onChange={(event) =>
                    updateChapter(chapter.id, { title: event.target.value })
                  }
                />
              </div>
            ))}
          </div>
        )}
        <div className="field-note">
          Se incrustan en MP4, MKV y WebM. El último capítulo termina al final
          del video.
        </div>
      </div>

      <div className="inspector-section project-metadata-section">
        <div className="project-metadata-head">
          <div className="inspector-section-title">Subtítulos suaves</div>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void pickSubtitles()}
          >
            <IconUpload size={12} /> Importar SRT/VTT
          </button>
        </div>
        {subtitles.length === 0 ? (
          <div className="field-note">
            Importa un archivo SRT o VTT para incrustarlo como pista de
            subtítulos (no se quema en la imagen). Para textos sobreimpresos
            editables usa Títulos.
          </div>
        ) : (
          <div className="project-subtitle-list">
            {subtitles.map((track) => (
              <div className="project-subtitle-card" key={track.id}>
                <div className="project-subtitle-head">
                  <input
                    className="text-input project-metadata-input"
                    type="text"
                    value={track.name}
                    placeholder="Nombre de la pista"
                    onChange={(event) =>
                      updateTrack(track.id, { name: event.target.value })
                    }
                  />
                  <button
                    type="button"
                    className="icon-button mini"
                    onClick={() => removeTrack(track.id)}
                    title="Eliminar pista de subtítulos"
                    aria-label="Eliminar pista de subtítulos"
                  >
                    <IconTrash size={12} />
                  </button>
                </div>
                <div className="project-subtitle-row">
                  <label className="field-row">
                    <span>Idioma</span>
                    <select
                      value={track.language}
                      onChange={(event) =>
                        updateTrack(track.id, {
                          language: event.target.value,
                        })
                      }
                    >
                      {!SUBTITLE_LANGUAGES.some(
                        (language) => language.value === track.language,
                      ) && (
                        <option value={track.language}>
                          {track.language || "und"}
                        </option>
                      )}
                      {SUBTITLE_LANGUAGES.map((language) => (
                        <option key={language.value} value={language.value}>
                          {language.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="project-subtitle-count">
                    {track.cues.length}{" "}
                    {track.cues.length === 1 ? "entrada" : "entradas"}
                  </span>
                </div>
                <div className="project-subtitle-checks">
                  <label className="field-check">
                    <input
                      type="checkbox"
                      checked={track.default}
                      onChange={(event) => {
                        if (event.target.checked) {
                          setDefaultTrack(track.id);
                        } else {
                          updateTrack(track.id, { default: false });
                        }
                      }}
                    />
                    <span>Predeterminada</span>
                  </label>
                  <label className="field-check">
                    <input
                      type="checkbox"
                      checked={track.forced}
                      onChange={(event) =>
                        updateTrack(track.id, {
                          forced: event.target.checked,
                        })
                      }
                    />
                    <span>Forzada (solo diálogos puntuales)</span>
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="project-metadata-warning">
          <IconWarning size={12} />
          <span>
            Se incrustan como pista suave: MP4 usa texto plano (mov_text), MKV
            usa SRT y WebM usa WebVTT. Los estilos complejos no se conservan.
          </span>
        </div>
      </div>
    </>
  );
}

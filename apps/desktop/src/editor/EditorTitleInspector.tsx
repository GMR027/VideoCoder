import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { EditorProject, EditorTitleClip } from "./types";
import { AnchorControls } from "./AnchorControls";
import {
  MIN_TITLE_SEC,
  TITLE_TRACK_ID,
  titleDuration,
} from "./project";
import { InspectorTabs } from "./InspectorTabs";
import { fileName, formatTimecode } from "../lib/format";
import { fetchCustomFont, registerCustomFont } from "../lib/customFonts";
import { isInsideLibrary } from "../library/library";
import { useLibrary } from "../library/useLibrary";
import {
  IconPlay,
  IconTrash,
  IconUpload,
} from "../components/Icons";

type Props = {
  title: EditorTitleClip;
  project: EditorProject;
  currentTime: number;
  onChange: (patch: Partial<EditorTitleClip>) => void;
  onRemove: () => void;
  onPlay: () => void;
  libraryRoot?: string | null;
  onSavePathToLibrary?: (path: string) => Promise<string | null>;
};

const FONT_OPTIONS = [
  "Inter",
  "Roboto",
  "Open Sans",
  "Lato",
  "Montserrat",
  "Poppins",
  "Ubuntu",
  "Cantarell",
  "Noto Sans",
  "Noto Serif",
  "DejaVu Sans",
  "DejaVu Serif",
  "DejaVu Sans Mono",
  "Liberation Sans",
  "Liberation Serif",
  "Liberation Mono",
  "Georgia",
  "Times New Roman",
  "Arial",
  "Helvetica",
  "Verdana",
  "Trebuchet MS",
  "Courier New",
  "Impact",
];

/** Prefijo de los valores del selector que son archivos de la biblioteca. */
const LIBRARY_FONT = "library:";

type TitleTab = "content" | "style";

export function EditorTitleInspector({
  title,
  project,
  currentTime,
  onChange,
  onRemove,
  onPlay,
  libraryRoot = null,
  onSavePathToLibrary,
}: Props) {
  const { items: libraryItems } = useLibrary(true);
  const libraryFonts = libraryItems.filter((item) => item.kind === "font");
  const fontInLibrary = isInsideLibrary(title.fontPath, libraryRoot);
  const titleIdRef = useRef(title.id);
  titleIdRef.current = title.id;
  const [activeTab, setActiveTab] = useState<TitleTab>("content");
  const [fontLoading, setFontLoading] = useState(false);
  const [fontError, setFontError] = useState<string | null>(null);
  const duration = titleDuration(title);

  useEffect(() => {
    setActiveTab("content");
    setFontError(null);
  }, [title.id]);

  const applyFontFile = async (path: string) => {
    const titleId = title.id;
    setFontError(null);
    setFontLoading(true);
    try {
      const info = await fetchCustomFont(path);
      if (!(await registerCustomFont(path, info.family, info.dataUrl))) {
        throw new Error("No se pudo cargar la fuente.");
      }
      if (titleIdRef.current === titleId) {
        onChange({ fontFamily: info.family, fontPath: path });
      }
    } catch (error) {
      setFontError(error instanceof Error ? error.message : String(error));
    } finally {
      setFontLoading(false);
    }
  };

  const saveFontToLibrary = async () => {
    const path = title.fontPath;
    const titleId = title.id;
    if (!path || !onSavePathToLibrary) {
      return;
    }
    setFontLoading(true);
    try {
      const saved = await onSavePathToLibrary(path);
      if (saved && titleIdRef.current === titleId) {
        onChange({ fontPath: saved });
      }
    } finally {
      setFontLoading(false);
    }
  };

  const pickCustomFont = async () => {
    setFontError(null);
    try {
      const selected = await open({
        multiple: false,
        title: "Cargar fuente descargada",
        filters: [{ name: "Fuente", extensions: ["ttf", "otf"] }],
      });
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (typeof path !== "string" || !path) {
        return;
      }
      await applyFontFile(path);
    } catch (error) {
      setFontError(String(error));
    }
  };

  return (
    <section className="editor-panel editor-inspector">
      <div className="editor-panel-head">
        <div>
          <h2>Inspector</h2>
          <span className="editor-head-hint">
            {TITLE_TRACK_ID} · {formatTimecode(duration, 1)}
          </span>
        </div>
        <span className="track-chip track-chip-title">Título</span>
      </div>

      <InspectorTabs
        tabs={[
          { id: "content", label: "Contenido" },
          { id: "style", label: "Estilo" },
        ]}
        active={activeTab}
        onChange={(tabId) => setActiveTab(tabId as TitleTab)}
      />

      <div className="editor-inspector-body">
        {activeTab === "content" ? (
          <>
            <div className="inspector-section">
              <div className="inspector-section-title">Texto</div>
              <textarea
                className="title-textarea"
                value={title.text}
                onChange={(event) => onChange({ text: event.target.value })}
                rows={3}
                placeholder="Escribe el texto…"
              />
            </div>

            <div className="inspector-section">
              <div className="inspector-section-title">Tiempo</div>
              <label className="field-row">
                <span>Inicio</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={round(title.startSec, 2)}
                    onChange={(event) => {
                      const startSec = Math.max(
                        0,
                        Number(event.target.value) || 0,
                      );
                      onChange({
                        startSec,
                        endSec: startSec + Math.max(MIN_TITLE_SEC, duration),
                      });
                    }}
                  />
                  <em>s</em>
                </span>
              </label>
              <label className="field-row">
                <span>Duración</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={MIN_TITLE_SEC}
                    step={0.1}
                    value={round(duration, 2)}
                    onChange={(event) => {
                      const nextDuration = Math.max(
                        MIN_TITLE_SEC,
                        Number(event.target.value) || MIN_TITLE_SEC,
                      );
                      onChange({
                        endSec: title.startSec + nextDuration,
                        fadeInSec: Math.min(title.fadeInSec, nextDuration),
                        fadeOutSec: Math.min(title.fadeOutSec, nextDuration),
                      });
                    }}
                  />
                  <em>s</em>
                </span>
              </label>
              <div className="field-note">
                El título permanece visible durante la duración indicada.
              </div>
            </div>

            <AnchorControls
              project={project}
              currentTime={currentTime}
              startSec={title.startSec}
              endSec={title.endSec}
              x={title.x}
              y={title.y}
              anchor={title.anchor}
              onChange={(anchor, x, y) => onChange({ anchor, x, y })}
            />

            <div className="inspector-section">
              <div className="inspector-section-title">Posición</div>
              <label className="field-row">
                <span>X</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(title.x * 100)}
                    onChange={(event) =>
                      onChange({ x: Number(event.target.value) / 100 })
                    }
                  />
                  <em>{Math.round(title.x * 100)}%</em>
                </span>
              </label>
              <label className="field-row">
                <span>Y</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(title.y * 100)}
                    onChange={(event) =>
                      onChange({ y: Number(event.target.value) / 100 })
                    }
                  />
                  <em>{Math.round(title.y * 100)}%</em>
                </span>
              </label>
              <div className="field-note">
                También puedes arrastrar el título sobre la vista previa.
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="inspector-section">
              <div className="inspector-section-title">Estilo</div>
              <label className="field-row">
                <span>Tamaño</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={20}
                    max={200}
                    step={1}
                    value={title.fontSize}
                    onChange={(event) =>
                      onChange({ fontSize: Number(event.target.value) })
                    }
                  />
                  <em>{title.fontSize}px</em>
                </span>
              </label>
              <label className="field-row">
                <span>Fuente</span>
                <select
                  value={
                    title.fontPath
                      ? libraryFonts.some((item) => item.path === title.fontPath)
                        ? `${LIBRARY_FONT}${title.fontPath}`
                        : "__custom__"
                      : title.fontFamily
                  }
                  disabled={fontLoading}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "__custom__") {
                      return;
                    }
                    if (value.startsWith(LIBRARY_FONT)) {
                      void applyFontFile(value.slice(LIBRARY_FONT.length));
                      return;
                    }
                    onChange({ fontFamily: value, fontPath: null });
                  }}
                >
                  {libraryFonts.length > 0 && (
                    <optgroup label="Biblioteca">
                      {libraryFonts.map((item) => (
                        <option
                          key={item.path}
                          value={`${LIBRARY_FONT}${item.path}`}
                        >
                          {item.name.replace(/\.(ttf|otf)$/i, "")}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {title.fontPath && (
                    <option value="__custom__">
                      {title.fontFamily} (personalizada)
                    </option>
                  )}
                  {FONT_OPTIONS.map((font) => (
                    <option key={font} value={font}>
                      {font}
                    </option>
                  ))}
                </select>
              </label>
              <div className="title-font-actions">
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={() => void pickCustomFont()}
                  disabled={fontLoading}
                >
                  <IconUpload size={13} />{" "}
                  {fontLoading ? "Cargando…" : "Cargar fuente…"}
                </button>
                {title.fontPath && !fontInLibrary && onSavePathToLibrary && (
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={() => void saveFontToLibrary()}
                    disabled={fontLoading}
                  >
                    Guardar en biblioteca
                  </button>
                )}
                {title.fontPath && (
                  <button
                    type="button"
                    className="link-button title-font-clear"
                    onClick={() =>
                      onChange({ fontFamily: "Inter", fontPath: null })
                    }
                  >
                    Quitar personalizada
                  </button>
                )}
              </div>
              {title.fontPath && (
                <div className="field-note" title={title.fontPath}>
                  Fuente cargada: {fileName(title.fontPath)}
                </div>
              )}
              {fontError && (
                <div className="inline-error">{fontError}</div>
              )}
              <div className="inspector-grid title-style-grid">
                <label className="field-row">
                  <span>Color</span>
                  <input
                    type="color"
                    value={title.color}
                    onChange={(event) =>
                      onChange({ color: event.target.value })
                    }
                  />
                </label>
                <div
                  className="title-format-group"
                  role="group"
                  aria-label="Formato del texto"
                >
                  <button
                    type="button"
                    className={`title-format-button is-bold ${
                      title.bold ? "is-active" : ""
                    }`}
                    aria-pressed={title.bold}
                    title="Negrita"
                    onClick={() => onChange({ bold: !title.bold })}
                  >
                    B
                  </button>
                  <button
                    type="button"
                    className={`title-format-button is-italic ${
                      title.italic ? "is-active" : ""
                    }`}
                    aria-pressed={title.italic}
                    title="Cursiva"
                    onClick={() => onChange({ italic: !title.italic })}
                  >
                    I
                  </button>
                  <button
                    type="button"
                    className={`title-format-button is-underline ${
                      title.underline ? "is-active" : ""
                    }`}
                    aria-pressed={title.underline}
                    title="Subrayado"
                    onClick={() =>
                      onChange({ underline: !title.underline })
                    }
                  >
                    U
                  </button>
                </div>
              </div>
              <label className="field-check">
                <input
                  type="checkbox"
                  checked={title.background != null}
                  onChange={(event) =>
                    onChange({
                      background: event.target.checked ? "#000000" : null,
                    })
                  }
                />
                <span>Fondo del texto</span>
              </label>
              {title.background != null && (
                <>
                  <label className="field-row">
                    <span>Color de fondo</span>
                    <input
                      type="color"
                      value={title.background}
                      onChange={(event) =>
                        onChange({ background: event.target.value })
                      }
                    />
                  </label>
                  <label className="field-row">
                    <span>Opacidad del fondo</span>
                    <span className="field-range">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={Math.round(title.backgroundOpacity * 100)}
                        onChange={(event) =>
                          onChange({
                            backgroundOpacity:
                              Number(event.target.value) / 100,
                          })
                        }
                      />
                      <em>{Math.round(title.backgroundOpacity * 100)}%</em>
                    </span>
                  </label>
                </>
              )}
            </div>

            <div className="inspector-section">
              <div className="inspector-section-title">Fades</div>
              <label className="field-row">
                <span>Entrada</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={round(title.fadeInSec, 2)}
                    onChange={(event) =>
                      onChange({
                        fadeInSec: Math.max(
                          0,
                          Math.min(Number(event.target.value) || 0, duration),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <label className="field-row">
                <span>Salida</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={round(title.fadeOutSec, 2)}
                    onChange={(event) =>
                      onChange({
                        fadeOutSec: Math.max(
                          0,
                          Math.min(Number(event.target.value) || 0, duration),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
            </div>
          </>
        )}
      </div>

      <div className="editor-inspector-footer">
        <div className="inspector-actions">
          <button type="button" className="secondary-button" onClick={onPlay}>
            <IconPlay size={14} /> Reproducir desde aquí
          </button>
          <button
            type="button"
            className="secondary-button is-danger"
            onClick={onRemove}
          >
            <IconTrash size={14} /> Quitar
          </button>
        </div>
      </div>
    </section>
  );
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

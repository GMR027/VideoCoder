import { useEffect, useState } from "react";
import type { EditorTitleClip } from "./types";
import {
  MIN_TITLE_SEC,
  TITLE_TRACK_ID,
  titleDuration,
} from "./project";
import { InspectorTabs } from "./InspectorTabs";
import { formatTimecode } from "../lib/format";
import {
  IconPlay,
  IconTrash,
} from "../components/Icons";

type Props = {
  title: EditorTitleClip;
  onChange: (patch: Partial<EditorTitleClip>) => void;
  onRemove: () => void;
  onPlay: () => void;
};

const FONT_OPTIONS = [
  "Inter",
  "DejaVu Sans",
  "Liberation Sans",
  "Noto Sans",
  "Noto Serif",
];

type TitleTab = "content" | "style";

export function EditorTitleInspector({
  title,
  onChange,
  onRemove,
  onPlay,
}: Props) {
  const [activeTab, setActiveTab] = useState<TitleTab>("content");
  const duration = titleDuration(title);

  useEffect(() => {
    setActiveTab("content");
  }, [title.id]);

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
                        endSec: Math.max(
                          startSec + MIN_TITLE_SEC,
                          title.endSec,
                        ),
                      });
                    }}
                  />
                  <em>s</em>
                </span>
              </label>
              <label className="field-row">
                <span>Fin</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={title.startSec + MIN_TITLE_SEC}
                    step={0.1}
                    value={round(title.endSec, 2)}
                    onChange={(event) =>
                      onChange({
                        endSec: Math.max(
                          title.startSec + MIN_TITLE_SEC,
                          Number(event.target.value) || 0,
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
            </div>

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
                  value={title.fontFamily}
                  onChange={(event) =>
                    onChange({ fontFamily: event.target.value })
                  }
                >
                  {FONT_OPTIONS.map((font) => (
                    <option key={font} value={font}>
                      {font}
                    </option>
                  ))}
                </select>
              </label>
              <div className="inspector-grid">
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
                <label className="field-check">
                  <input
                    type="checkbox"
                    checked={title.bold}
                    onChange={(event) =>
                      onChange({ bold: event.target.checked })
                    }
                  />
                  <span>Negrita</span>
                </label>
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

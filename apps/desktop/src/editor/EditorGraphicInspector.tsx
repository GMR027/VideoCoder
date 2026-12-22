import { useEffect, useState } from "react";
import type { EditorGraphic, EditorGraphicShape, EditorProject } from "./types";
import { audioClipEnd, graphicDisplayName } from "./project";
import { AnchorControls } from "./AnchorControls";
import { GraphicAnimationPanel } from "./GraphicAnimationPanel";
import { InspectorTabs } from "./InspectorTabs";
import { formatTimecode } from "../lib/format";
import { IconPlay, IconTrash } from "../components/Icons";

type Props = {
  graphic: EditorGraphic;
  project: EditorProject;
  currentTime: number;
  onChange: (patch: Partial<EditorGraphic>) => void;
  onRemove: () => void;
  onPlay: () => void;
};

type GraphicTab = "content" | "style" | "animation";

const KIND_LABELS: Record<EditorGraphic["kind"], string> = {
  sticker: "Sticker",
  shape: "Forma",
  lowerThird: "Título inferior",
  progress: "Progreso",
};

export function EditorGraphicInspector({
  graphic,
  project,
  currentTime,
  onChange,
  onRemove,
  onPlay,
}: Props) {
  const [activeTab, setActiveTab] = useState<GraphicTab>("content");
  const duration = Math.max(0.05, graphic.endSec - graphic.startSec);
  const total = Math.max(0, Math.max(projectDurationSafe(project), graphic.endSec));

  useEffect(() => {
    setActiveTab("content");
  }, [graphic.id]);

  const inside =
    currentTime >= graphic.startSec - 0.001 && currentTime <= graphic.endSec + 0.001;

  return (
    <section className="editor-panel editor-inspector">
      <div className="editor-panel-head">
        <div>
          <h2>Inspector</h2>
          <span className="editor-head-hint">
            G1 · {formatTimecode(duration, 1)}
          </span>
        </div>
        <span className="track-chip track-chip-title">
          {KIND_LABELS[graphic.kind]}
        </span>
      </div>

      <InspectorTabs
        tabs={[
          { id: "content", label: "Contenido" },
          { id: "style", label: "Estilo" },
          { id: "animation", label: "Animación" },
        ]}
        active={activeTab}
        onChange={(tabId) => setActiveTab(tabId as GraphicTab)}
      />

      <div className="editor-inspector-body">
        <div className="inspector-clip-header">
          <div className="inspector-clip-title">{graphicDisplayName(graphic)}</div>
          <div className="inspector-clip-meta">
            {graphic.kind === "sticker"
              ? "Imagen u sticker con transparencia"
              : graphic.kind === "shape"
                ? "Forma vectorial"
                : graphic.kind === "lowerThird"
                  ? "Plantilla de título inferior"
                  : "Barra de progreso animada"}
            {inside ? "" : " · fuera del cursor"}
          </div>
        </div>

        {activeTab === "content" ? (
          <>
            <div className="inspector-section">
              <div className="inspector-section-title">Tiempo</div>
              <label className="field-row">
                <span>Inicio</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, total - 0.05)}
                    step={0.1}
                    value={round(graphic.startSec, 2)}
                    onChange={(event) => {
                      const startSec = Math.max(
                        0,
                        Math.min(total, Number(event.target.value) || 0),
                      );
                      onChange({
                        startSec,
                        endSec: Math.max(startSec + 0.05, graphic.endSec),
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
                    min={graphic.startSec + 0.05}
                    max={Math.max(graphic.startSec + 0.05, total)}
                    step={0.1}
                    value={round(graphic.endSec, 2)}
                    onChange={(event) =>
                      onChange({
                        endSec: Math.max(
                          graphic.startSec + 0.05,
                          Number(event.target.value) || 0,
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
            </div>

            {graphic.kind !== "progress" && (
              <AnchorControls
                project={project}
                currentTime={currentTime}
                startSec={graphic.startSec}
                endSec={graphic.endSec}
                x={graphic.x + graphic.width / 2}
                y={graphic.y + graphic.height / 2}
                anchor={graphic.anchor}
                onChange={(anchor, x, y) =>
                  onChange({
                    anchor,
                    x: x - graphic.width / 2,
                    y: y - graphic.height / 2,
                  })
                }
              />
            )}

            <div className="inspector-section">
              <div className="inspector-section-title">Posición y tamaño</div>
              <div className="inspector-grid">
                <GraphicField
                  label="X"
                  value={graphic.x}
                  min={-100}
                  max={200}
                  onChange={(value) => onChange({ x: value })}
                />
                <GraphicField
                  label="Y"
                  value={graphic.y}
                  min={-100}
                  max={200}
                  onChange={(value) => onChange({ y: value })}
                />
                <GraphicField
                  label="Ancho"
                  value={graphic.width}
                  min={1}
                  max={200}
                  onChange={(value) => onChange({ width: Math.max(0.005, value) })}
                />
                <GraphicField
                  label="Alto"
                  value={graphic.height}
                  min={1}
                  max={200}
                  onChange={(value) => onChange({ height: Math.max(0.005, value) })}
                />
              </div>
              <label className="field-row">
                <span>Opacidad</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(graphic.opacity * 100)}
                    onChange={(event) =>
                      onChange({ opacity: Number(event.target.value) / 100 })
                    }
                  />
                  <em>{Math.round(graphic.opacity * 100)}%</em>
                </span>
              </label>
              <label className="field-row">
                <span>Fundido entrada</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={round(graphic.fadeInSec, 2)}
                    onChange={(event) =>
                      onChange({
                        fadeInSec: Math.max(
                          0,
                          Math.min(duration, Number(event.target.value) || 0),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <label className="field-row">
                <span>Fundido salida</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={round(graphic.fadeOutSec, 2)}
                    onChange={(event) =>
                      onChange({
                        fadeOutSec: Math.max(
                          0,
                          Math.min(duration, Number(event.target.value) || 0),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <div className="field-note">
                También puedes arrastrar el gráfico sobre la vista previa.
              </div>
            </div>

            {graphic.kind === "lowerThird" && (
              <div className="inspector-section">
                <div className="inspector-section-title">Texto</div>
                <textarea
                  className="title-textarea"
                  value={graphic.text}
                  rows={2}
                  maxLength={160}
                  placeholder="Nombre principal"
                  onChange={(event) => onChange({ text: event.target.value })}
                />
                <input
                  className="text-input compact"
                  value={graphic.subtitle}
                  maxLength={160}
                  placeholder="Subtítulo o cargo"
                  onChange={(event) =>
                    onChange({ subtitle: event.target.value })
                  }
                />
                <label className="field-check">
                  <input
                    type="checkbox"
                    checked={graphic.bold}
                    onChange={(event) =>
                      onChange({ bold: event.target.checked })
                    }
                  />
                  <span>Texto principal en negrita</span>
                </label>
              </div>
            )}

            {graphic.kind === "shape" && (
              <div className="inspector-section">
                <div className="inspector-section-title">Forma</div>
                <div className="segmented editor-fit-segmented">
                  {(
                    [
                      ["rect", "Rectángulo"],
                      ["circle", "Círculo"],
                      ["line", "Línea"],
                    ] as Array<[EditorGraphicShape, string]>
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={graphic.shape === value ? "is-active" : ""}
                      onClick={() => onChange({ shape: value })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {graphic.kind === "sticker" && graphic.assetPath && (
              <div className="inspector-section">
                <div className="inspector-section-title">Archivo</div>
                <div className="color-lut-current" title={graphic.assetPath}>
                  <span>{graphic.assetPath.split("/").pop()}</span>
                </div>
                <div className="field-note">
                  Los stickers conservan la transparencia en la vista previa y
                  al exportar.
                </div>
              </div>
            )}

            {graphic.kind === "progress" && (
              <div className="inspector-section">
                <div className="inspector-section-title">Progreso</div>
                <div className="field-note">
                  La barra se llena de 0 % a 100 % entre el inicio y el fin del
                  gráfico. Ajusta los colores y la opacidad del fondo en la
                  pestaña Estilo.
                </div>
              </div>
            )}
          </>
        ) : activeTab === "style" ? (
          <>
            <div className="inspector-section">
              <div className="inspector-section-title">Colores</div>
              <div className="inspector-grid">
                <label className="field-row">
                  <span>
                    {graphic.kind === "lowerThird"
                      ? "Acento"
                      : graphic.kind === "progress"
                        ? "Relleno"
                        : "Color"}
                  </span>
                  <input
                    type="color"
                    value={graphic.color}
                    onChange={(event) => onChange({ color: event.target.value })}
                  />
                </label>
                <label className="field-row">
                  <span>
                    {graphic.kind === "progress"
                      ? "Pista"
                      : graphic.kind === "shape"
                        ? "Fondo"
                        : "Fondo"}
                  </span>
                  <input
                    type="color"
                    value={graphic.color2}
                    onChange={(event) => onChange({ color2: event.target.value })}
                  />
                </label>
              </div>
              {graphic.kind === "lowerThird" && (
                <>
                  <label className="field-row">
                    <span>Color del texto</span>
                    <input
                      type="color"
                      value={graphic.textColor}
                      onChange={(event) =>
                        onChange({ textColor: event.target.value })
                      }
                    />
                  </label>
                  <label className="field-row">
                    <span>Tamaño de texto</span>
                    <span className="field-range">
                      <input
                        type="range"
                        min={16}
                        max={120}
                        step={1}
                        value={graphic.fontSize}
                        onChange={(event) =>
                          onChange({ fontSize: Number(event.target.value) })
                        }
                      />
                      <em>{Math.round(graphic.fontSize)}px</em>
                    </span>
                  </label>
                  <label className="field-row">
                    <span>Opacidad del fondo</span>
                    <span className="field-range">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={Math.round(graphic.backgroundOpacity * 100)}
                        onChange={(event) =>
                          onChange({
                            backgroundOpacity: Number(event.target.value) / 100,
                          })
                        }
                      />
                      <em>{Math.round(graphic.backgroundOpacity * 100)}%</em>
                    </span>
                  </label>
                </>
              )}
              {graphic.kind === "progress" && (
                <label className="field-row">
                  <span>Opacidad de la pista</span>
                  <span className="field-range">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={Math.round(graphic.backgroundOpacity * 100)}
                      onChange={(event) =>
                        onChange({
                          backgroundOpacity: Number(event.target.value) / 100,
                        })
                      }
                    />
                    <em>{Math.round(graphic.backgroundOpacity * 100)}%</em>
                  </span>
                </label>
              )}
            </div>
            <div className="inspector-section">
              <div className="inspector-section-title">Vista previa</div>
              <div className="field-note">
                Los gráficos se dibujan encima de los clips y debajo de los
                títulos. En la exportación se generan como SVG/PNG superpuestos
                conservando la transparencia.
              </div>
            </div>
          </>
        ) : (
          <GraphicAnimationPanel
            graphic={graphic}
            currentTime={currentTime}
            onChange={onChange}
            onPlay={onPlay}
          />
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

function projectDurationSafe(project: EditorProject): number {
  let end = 0;
  for (const clip of project.clips) {
    end = Math.max(end, clip.startSec + (clip.trimEndSec - clip.trimStartSec));
  }
  for (const clip of project.audioClips) {
    end = Math.max(end, audioClipEnd(clip));
  }
  for (const graphic of project.graphics ?? []) {
    end = Math.max(end, graphic.endSec);
  }
  for (const title of project.titles) {
    end = Math.max(end, title.endSec);
  }
  return end;
}

function GraphicField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="percent-field">
      <span>{label}</span>
      <span className="field-with-unit">
        <input
          type="number"
          min={min}
          max={max}
          step={1}
          value={Math.round(value * 100)}
          onChange={(event) =>
            onChange((Number(event.target.value) || 0) / 100)
          }
        />
        <em>%</em>
      </span>
    </label>
  );
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

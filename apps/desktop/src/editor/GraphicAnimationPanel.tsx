import { useState } from "react";
import type {
  EditorGraphic,
  EditorGraphicAnimation,
  EditorGraphicAnimationPreset,
  EditorGraphicEasing,
  EditorGraphicKeyframe,
} from "./types";
import {
  GRAPHIC_EASING_OPTIONS,
  GRAPHIC_PRESET_OPTIONS,
  evaluateGraphicAnimation,
  evaluateGraphicAnimations,
  makeKeyframeAnimation,
  makePresetAnimation,
  presetMeta,
  upsertGraphicKeyframe,
} from "./graphicAnimation";
import { IconPlus, IconTrash } from "../components/Icons";

type Props = {
  graphic: EditorGraphic;
  currentTime: number;
  onChange: (patch: Partial<EditorGraphic>) => void;
  onPlay?: () => void;
};

const MAX_ANIMATIONS = 8;
const MAX_KEYFRAMES = 32;

function numberValue(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function GraphicAnimationPanel({
  graphic,
  currentTime,
  onChange,
  onPlay,
}: Props) {
  const duration = Math.max(0.05, graphic.endSec - graphic.startSec);
  const localTime = clamp(currentTime - graphic.startSec, 0, duration);
  const animations = graphic.animations ?? [];
  const isInRange =
    currentTime >= graphic.startSec - 0.001 &&
    currentTime <= graphic.endSec + 0.001;
  const liveTransform = evaluateGraphicAnimations(graphic, currentTime);
  const [editingName, setEditingName] = useState<string | null>(null);

  if (graphic.kind === "progress") {
    return (
      <div className="inspector-section">
        <div className="field-note">
          La barra de progreso ya tiene su propia animación de llenado. Las
          animaciones de movimiento están disponibles para stickers, formas y
          títulos inferiores.
        </div>
      </div>
    );
  }

  const commit = (next: EditorGraphicAnimation[]) => {
    onChange({ animations: next });
  };

  const addPreset = (preset: EditorGraphicAnimationPreset) => {
    if (animations.length >= MAX_ANIMATIONS) {
      return;
    }
    commit([...animations, makePresetAnimation(preset, duration)]);
    onPlay?.();
  };

  const addKeyframeAnimation = () => {
    if (animations.length >= MAX_ANIMATIONS) {
      return;
    }
    commit([...animations, makeKeyframeAnimation(duration)]);
  };

  const updateAnimation = (
    id: string,
    patch: Partial<EditorGraphicAnimation>,
  ) => {
    commit(
      animations.map((animation) =>
        animation.id === id ? { ...animation, ...patch } : animation,
      ),
    );
  };

  const removeAnimation = (id: string) => {
    commit(animations.filter((animation) => animation.id !== id));
  };

  const changePreset = (
    animation: EditorGraphicAnimation,
    preset: EditorGraphicAnimationPreset,
  ) => {
    const meta = presetMeta(preset);
    updateAnimation(animation.id, {
      preset,
      name: meta.label,
      durationSec: Math.min(meta.durationSec, Math.max(0.05, duration)),
      loop: meta.loop,
      startSec:
        preset === "slideOut"
          ? Math.max(
              0,
              round2(duration - Math.min(meta.durationSec, duration * 0.45)),
            )
          : 0,
    });
  };

  const addKeyframe = (animation: EditorGraphicAnimation) => {
    if (animation.keyframes.length >= MAX_KEYFRAMES) {
      return;
    }
    const timeSec = round2(localTime);
    const current = evaluateGraphicAnimation(animation, localTime);
    const next: EditorGraphicKeyframe = {
      timeSec,
      dx: current.dx,
      dy: current.dy,
      scale: current.scale,
      rotation: current.rotation,
      opacity: current.opacity,
      easing: "easeInOut",
    };
    const updated = upsertGraphicKeyframe(animation, localTime, next);
    updateAnimation(animation.id, { keyframes: updated.keyframes });
  };

  const updateKeyframe = (
    animation: EditorGraphicAnimation,
    index: number,
    patch: Partial<EditorGraphicKeyframe>,
  ) => {
    const current = animation.keyframes[index];
    if (!current) {
      return;
    }
    const edited = { ...current, ...patch };
    const next = [
      edited,
      ...animation.keyframes.filter(
        (keyframe, position) =>
          position !== index &&
          Math.abs(keyframe.timeSec - edited.timeSec) > 0.02,
      ),
    ].sort((left, right) => left.timeSec - right.timeSec);
    updateAnimation(animation.id, { keyframes: next });
  };

  const removeKeyframe = (
    animation: EditorGraphicAnimation,
    index: number,
  ) => {
    updateAnimation(animation.id, {
      keyframes: animation.keyframes.filter(
        (_keyframe, position) => position !== index,
      ),
    });
  };

  return (
    <>
      <div className="inspector-section">
        <div className="graphic-anim-top-row">
          <div className="inspector-section-title">Animación del gráfico</div>
          {onPlay && (
            <button
              type="button"
              className="secondary-button compact"
              onClick={onPlay}
              title="Reproduce el gráfico desde su inicio para ver la animación"
            >
              ▶ Probar
            </button>
          )}
        </div>
        {animations.length > 0 && (
          <div
            className={`graphic-anim-live ${
              isInRange ? "" : "is-outside"
            }`}
          >
            {isInRange
              ? `En el cursor (${localTime.toFixed(2)} s): X ${(
                  liveTransform.dx * 100
                ).toFixed(1)}% · Y ${(liveTransform.dy * 100).toFixed(
                  1,
                )}% · Escala ${Math.round(
                  liveTransform.scale * 100,
                )}% · Giro ${Math.round(
                  liveTransform.rotation,
                )}° · Opacidad ${Math.round(liveTransform.opacity * 100)}%`
              : "El cursor está fuera del rango del gráfico. Pulsa Probar o coloca el cursor dentro para ver la animación."}
          </div>
        )}
        <div className="inspector-section-title">Presets</div>
        <div className="graphic-anim-presets">
          {GRAPHIC_PRESET_OPTIONS.map((option) => (
            <button
              key={option.preset}
              type="button"
              className="graphic-anim-preset"
              title={option.hint}
              disabled={animations.length >= MAX_ANIMATIONS}
              onClick={() => addPreset(option.preset)}
            >
              <strong>{option.label}</strong>
              <span>{option.hint}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="secondary-button compact graphic-anim-add-kf"
          disabled={animations.length >= MAX_ANIMATIONS}
          onClick={addKeyframeAnimation}
        >
          <IconPlus size={12} /> Animación con keyframes
        </button>
        <div className="field-note">
          Las animaciones se aplican relativas a la posición base del gráfico.
          Puedes combinarlas (por ejemplo Pop + Flotar).
        </div>
      </div>

      <div className="inspector-section">
        <div className="inspector-section-title">Rotación base</div>
        <label className="field-row">
          <span>Orientación</span>
          <span className="field-range">
            <input
              type="range"
              min={-180}
              max={180}
              step={1}
              value={Math.round(graphic.rotation)}
              onChange={(event) =>
                onChange({ rotation: Number(event.target.value) || 0 })
              }
            />
            <em>{Math.round(graphic.rotation)}°</em>
          </span>
        </label>
      </div>

      {animations.length === 0 ? (
        <div className="inspector-section">
          <div className="field-note">
            Sin animaciones. Pulsa un preset o crea una animación con keyframes.
          </div>
        </div>
      ) : (
        <div className="graphic-anim-list">
          {animations.map((animation, animationIndex) => {
            const isKeyframes = animation.kind === "keyframes";
            const meta = presetMeta(animation.preset ?? "pop");
            return (
              <div
                className={`graphic-anim-card ${
                  animation.enabled ? "" : "is-disabled"
                }`}
                key={animation.id}
              >
                <div className="graphic-anim-head">
                  <div className="graphic-anim-title">
                    <span className="graphic-anim-number">
                      {animationIndex + 1}
                    </span>
                    {editingName === animation.id ? (
                      <input
                        className="text-input compact graphic-anim-name-input"
                        autoFocus
                        value={animation.name ?? ""}
                        maxLength={60}
                        onChange={(event) =>
                          updateAnimation(animation.id, {
                            name: event.target.value,
                          })
                        }
                        onBlur={() => setEditingName(null)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === "Escape") {
                            setEditingName(null);
                          }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="graphic-anim-name"
                        title="Cambiar nombre"
                        onClick={() => setEditingName(animation.id)}
                      >
                        {animation.name || meta.label}
                      </button>
                    )}
                    <span className="graphic-anim-kind">
                      {isKeyframes ? "Keyframes" : "Preset"}
                    </span>
                  </div>
                  <div className="graphic-anim-head-actions">
                    <label className="field-check graphic-anim-toggle">
                      <input
                        type="checkbox"
                        checked={animation.enabled}
                        onChange={(event) =>
                          updateAnimation(animation.id, {
                            enabled: event.target.checked,
                          })
                        }
                        title="Activar o desactivar animación"
                      />
                    </label>
                    <button
                      type="button"
                      className="icon-button mini"
                      title="Eliminar animación"
                      aria-label="Eliminar animación"
                      onClick={() => removeAnimation(animation.id)}
                    >
                      <IconTrash size={12} />
                    </button>
                  </div>
                </div>

                {isKeyframes ? (
                  <>
                    <div className="graphic-kf-strip" aria-hidden="true">
                      <span
                        className="graphic-kf-strip-cursor"
                        style={{
                          left: `${(localTime / duration) * 100}%`,
                        }}
                      />
                      {animation.keyframes.map((keyframe, index) => (
                        <span
                          key={`${index}-${keyframe.timeSec}`}
                          className="graphic-kf-strip-dot"
                          style={{
                            left: `${clamp(
                              (keyframe.timeSec / duration) * 100,
                              0,
                              100,
                            )}%`,
                          }}
                        />
                      ))}
                    </div>
                    <div className="field-note">
                      Con esta animación activa, mueve, gira o escala el
                      elemento en la vista previa para grabar un keyframe en el
                      cursor.
                    </div>
                    <div className="graphic-anim-row">
                      <button
                        type="button"
                        className="secondary-button compact"
                        disabled={animation.keyframes.length >= MAX_KEYFRAMES}
                        onClick={() => addKeyframe(animation)}
                      >
                        <IconPlus size={12} /> Keyframe en cursor (
                        {round2(localTime).toFixed(1)} s)
                      </button>
                    </div>
                    {animation.keyframes.length === 0 ? (
                      <div className="field-note">
                        Añade keyframes en distintos instantes del gráfico. El
                        primero y el último marcan el inicio y el fin; entre
                        ellos se interpola con el suavizado elegido.
                      </div>
                    ) : (
                      <div className="graphic-kf-list">
                        {animation.keyframes.map((keyframe, index) => (
                          <div className="graphic-kf-row" key={index}>
                            <div className="graphic-kf-head">
                              <span className="graphic-kf-index">
                                #{index + 1}
                              </span>
                              <label className="graphic-kf-time">
                                <span>t</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={duration}
                                  step={0.1}
                                  value={round2(keyframe.timeSec)}
                                  onChange={(event) =>
                                    updateKeyframe(animation, index, {
                                      timeSec: clamp(
                                        numberValue(
                                          event.target.value,
                                          keyframe.timeSec,
                                        ),
                                        0,
                                        duration,
                                      ),
                                    })
                                  }
                                />
                                <em>s</em>
                              </label>
                              <select
                                className="graphic-kf-easing"
                                value={keyframe.easing}
                                title="Suavizado hasta el siguiente keyframe"
                                onChange={(event) =>
                                  updateKeyframe(animation, index, {
                                    easing: event.target
                                      .value as EditorGraphicEasing,
                                  })
                                }
                              >
                                {GRAPHIC_EASING_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="icon-button mini"
                                title="Eliminar keyframe"
                                aria-label="Eliminar keyframe"
                                onClick={() =>
                                  removeKeyframe(animation, index)
                                }
                              >
                                <IconTrash size={11} />
                              </button>
                            </div>
                            <div className="graphic-kf-fields">
                              <label>
                                <span>X %</span>
                                <input
                                  type="number"
                                  min={-200}
                                  max={200}
                                  step={1}
                                  value={Math.round(keyframe.dx * 100)}
                                  onChange={(event) =>
                                    updateKeyframe(animation, index, {
                                      dx: clamp(
                                        numberValue(
                                          event.target.value,
                                          keyframe.dx * 100,
                                        ) / 100,
                                        -2,
                                        2,
                                      ),
                                    })
                                  }
                                />
                              </label>
                              <label>
                                <span>Y %</span>
                                <input
                                  type="number"
                                  min={-200}
                                  max={200}
                                  step={1}
                                  value={Math.round(keyframe.dy * 100)}
                                  onChange={(event) =>
                                    updateKeyframe(animation, index, {
                                      dy: clamp(
                                        numberValue(
                                          event.target.value,
                                          keyframe.dy * 100,
                                        ) / 100,
                                        -2,
                                        2,
                                      ),
                                    })
                                  }
                                />
                              </label>
                              <label>
                                <span>Escala %</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={500}
                                  step={5}
                                  value={Math.round(keyframe.scale * 100)}
                                  onChange={(event) =>
                                    updateKeyframe(animation, index, {
                                      scale: clamp(
                                        numberValue(
                                          event.target.value,
                                          keyframe.scale * 100,
                                        ) / 100,
                                        0.01,
                                        5,
                                      ),
                                    })
                                  }
                                />
                              </label>
                              <label>
                                <span>Giro °</span>
                                <input
                                  type="number"
                                  min={-720}
                                  max={720}
                                  step={5}
                                  value={Math.round(keyframe.rotation)}
                                  onChange={(event) =>
                                    updateKeyframe(animation, index, {
                                      rotation: clamp(
                                        numberValue(
                                          event.target.value,
                                          keyframe.rotation,
                                        ),
                                        -720,
                                        720,
                                      ),
                                    })
                                  }
                                />
                              </label>
                              <label>
                                <span>Opacidad %</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  step={5}
                                  value={Math.round(keyframe.opacity * 100)}
                                  onChange={(event) =>
                                    updateKeyframe(animation, index, {
                                      opacity: clamp(
                                        numberValue(
                                          event.target.value,
                                          keyframe.opacity * 100,
                                        ) / 100,
                                        0,
                                        1,
                                      ),
                                    })
                                  }
                                />
                              </label>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="field-note">
                      Tiempos relativos al inicio del gráfico. Antes del primer
                      keyframe no hay cambio; después del último se mantiene el
                      último valor.
                    </div>
                  </>
                ) : (
                  <>
                    <label className="field-row">
                      <span>Preset</span>
                      <select
                        value={animation.preset ?? "pop"}
                        onChange={(event) =>
                          changePreset(
                            animation,
                            event.target.value as EditorGraphicAnimationPreset,
                          )
                        }
                      >
                        {GRAPHIC_PRESET_OPTIONS.map((option) => (
                          <option key={option.preset} value={option.preset}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="graphic-anim-two">
                      <label className="field-row">
                        <span>Inicio</span>
                        <span className="field-with-unit">
                          <input
                            type="number"
                            min={0}
                            max={duration}
                            step={0.1}
                            value={round2(animation.startSec)}
                            onChange={(event) =>
                              updateAnimation(animation.id, {
                                startSec: clamp(
                                  numberValue(
                                    event.target.value,
                                    animation.startSec,
                                  ),
                                  0,
                                  duration,
                                ),
                              })
                            }
                          />
                          <em>s</em>
                        </span>
                      </label>
                      <label className="field-row">
                        <span>
                          {animation.loop ? "Ciclo" : "Duración"}
                        </span>
                        <span className="field-with-unit">
                          <input
                            type="number"
                            min={0.05}
                            max={60}
                            step={0.1}
                            value={round2(animation.durationSec)}
                            onChange={(event) =>
                              updateAnimation(animation.id, {
                                durationSec: clamp(
                                  numberValue(
                                    event.target.value,
                                    animation.durationSec,
                                  ),
                                  0.05,
                                  60,
                                ),
                              })
                            }
                          />
                          <em>s</em>
                        </span>
                      </label>
                    </div>
                    <label className="field-row">
                      <span>Fuerza</span>
                      <span className="field-range">
                        <input
                          type="range"
                          min={0}
                          max={200}
                          step={5}
                          value={Math.round(animation.strength * 100)}
                          onChange={(event) =>
                            updateAnimation(animation.id, {
                              strength: clamp(
                                Number(event.target.value) / 100,
                                0,
                                2,
                              ),
                            })
                          }
                        />
                        <em>{Math.round(animation.strength * 100)}%</em>
                      </span>
                    </label>
                    <label className="field-check">
                      <input
                        type="checkbox"
                        checked={animation.loop}
                        onChange={(event) =>
                          updateAnimation(animation.id, {
                            loop: event.target.checked,
                          })
                        }
                      />
                      <span>
                        Repetir en bucle hasta que termine el gráfico
                      </span>
                    </label>
                    <div className="field-note">{meta.hint}.</div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

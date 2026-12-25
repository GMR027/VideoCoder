import { useEffect, useState } from "react";
import type {
  EditorAsset,
  EditorAudioClip,
  EditorAudioTrack,
  EditorAudioTrackRole,
  EditorProject,
} from "./types";
import {
  audioClipDuration,
  clampSpeed,
  isAudioFxActive,
  MAX_CLIP_SPEED,
  MIN_CLIP_SEC,
  MIN_CLIP_SPEED,
} from "./project";
import { VolumeKeyframeEditor } from "./VolumeKeyframeEditor";
import { AudioFxControls } from "./AudioFxControls";
import { AudioLevelTools } from "./AudioLevelTools";
import { VoiceLevelControls } from "./VoiceLevelControls";
import { InspectorTabs } from "./InspectorTabs";
import { formatTimecode } from "../lib/format";
import {
  IconMusic,
  IconPlay,
  IconTrash,
} from "../components/Icons";

type Props = {
  project: EditorProject;
  clip: EditorAudioClip;
  asset: EditorAsset;
  track: EditorAudioTrack;
  currentTime: number;
  onChangeClip: (patch: Partial<EditorAudioClip>) => void;
  onChangeClipLive: (patch: Partial<EditorAudioClip>) => void;
  onSnapshot: () => void;
  onMoveToTrack: (trackId: string) => void;
  onChangeTrack: (patch: Partial<EditorAudioTrack>) => void;
  onRemove: () => void;
  onPlay: () => void;
  onSeparateStems?: () => Promise<void>;
  advanced: boolean;
};

type AudioInspectorTab = "clip" | "mix" | "ducking" | "effects";

export function EditorAudioInspector({
  project,
  clip,
  asset,
  track,
  currentTime,
  onChangeClip,
  onChangeClipLive,
  onSnapshot,
  onMoveToTrack,
  onChangeTrack,
  onRemove,
  onPlay,
  onSeparateStems,
  advanced,
}: Props) {
  const [activeTab, setActiveTab] = useState<AudioInspectorTab>("clip");
  const [stemsBusy, setStemsBusy] = useState(false);
  const speed = clampSpeed(clip.speed);
  const sourceDuration = Math.max(0, clip.trimEndSec - clip.trimStartSec);
  const duration = audioClipDuration(clip);
  const minSourceSpan = MIN_CLIP_SEC * speed;
  const maxEnd = asset.durationSec > 0 ? asset.durationSec : clip.trimEndSec;
  const voiceTracks = project.audioTracks.filter(
    (entry) =>
      entry.role === "voz" &&
      !entry.muted &&
      project.audioClips.some((audio) => audio.trackId === entry.id),
  );
  const hasVoiceTrack = voiceTracks.length > 0;
  const fxActive = isAudioFxActive(clip.audioFx);

  useEffect(() => {
    setActiveTab("clip");
  }, [clip.id]);

  useEffect(() => {
    if (!advanced && (activeTab === "ducking" || activeTab === "effects")) {
      setActiveTab("clip");
    }
  }, [activeTab, advanced]);

  const tabs = [
    { id: "clip", label: "Clip" },
    { id: "mix", label: "Mezcla" },
    ...(advanced
      ? [
          {
            id: "ducking",
            label: "Ducking",
            badge: track.ducking.enabled && track.role !== "voz",
            title: "Auto-ducking de la pista",
          },
          {
            id: "effects",
            label: "Efectos",
            badge: fxActive,
            title: "Efectos de voz, nivel y comparación",
          },
        ]
      : []),
  ];

  return (
    <section className="editor-panel editor-inspector">
      <div className="editor-panel-head">
        <div>
          <h2>Inspector</h2>
          <span className="editor-head-hint">
            {track.name} · {formatTimecode(duration, 0)}
          </span>
        </div>
        <span className="track-chip track-chip-audio">Audio</span>
      </div>

      <InspectorTabs
        tabs={tabs}
        active={activeTab}
        onChange={(tabId) => setActiveTab(tabId as AudioInspectorTab)}
      />

      <div className="editor-inspector-body">
        <div className="inspector-clip-header">
          <div className="inspector-clip-title" title={asset.path}>
            <IconMusic size={13} /> {asset.name}
          </div>
          <div className="inspector-clip-meta">
            {formatTimecode(asset.durationSec, 0)}
            {asset.audioCodec ? ` · ${asset.audioCodec}` : ""}
            {asset.sampleRate
              ? ` · ${(asset.sampleRate / 1000).toFixed(1)} kHz`
              : ""}
            {asset.channels ? ` · ${asset.channels} canales` : ""}
          </div>
        </div>

        {activeTab === "clip" && (
          <>
            {onSeparateStems && (
              <div className="inspector-section">
                <div className="inspector-section-title">Separar centro y lados</div>
                <button
                  type="button"
                  className="secondary-button compact"
                  disabled={stemsBusy}
                  onClick={async () => {
                    setStemsBusy(true);
                    try {
                      await onSeparateStems();
                    } finally {
                      setStemsBusy(false);
                    }
                  }}
                >
                  {stemsBusy
                    ? "Separando…"
                    : "Realzar centro / Quitar centro"}
                </button>
                <div className="field-note">
                  Crea dos pistas, una con lo que suena en el centro (casi
                  siempre la voz) y otra con el resto, y silencia este clip. No
                  reconoce voces: el bajo y la batería centrados se van con
                  ella. Necesita audio estéreo.
                </div>
              </div>
            )}
            <div className="inspector-section">
              <div className="inspector-section-title">Pista y tiempo</div>
              <label className="field-row">
                <span>Pista</span>
                <select
                  value={clip.trackId}
                  onChange={(event) => onMoveToTrack(event.target.value)}
                >
                  {project.audioTracks.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                      {entry.muted ? " (silenciada)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-row">
                <span>Rol de la pista</span>
                <select
                  value={track.role}
                  onChange={(event) =>
                    onChangeTrack({
                      role: event.target.value as EditorAudioTrackRole,
                    })
                  }
                >
                  <option value="neutral">Sin rol</option>
                  <option value="voz">Voz</option>
                  <option value="musica">Música</option>
                  <option value="efectos">Efectos</option>
                </select>
              </label>
              <label className="field-row">
                <span>Inicio</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={round(clip.startSec, 2)}
                    onChange={(event) =>
                      onChangeClip({
                        startSec: Math.max(0, Number(event.target.value) || 0),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
            </div>

            <div className="inspector-section">
              <div className="inspector-section-title">Recorte del audio</div>
              <label className="field-row">
                <span>Desde</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, clip.trimEndSec - minSourceSpan)}
                    step={0.1}
                    value={round(clip.trimStartSec, 2)}
                    onChange={(event) =>
                      onChangeClip({
                        trimStartSec: Math.max(
                          0,
                          Math.min(
                            Number(event.target.value) || 0,
                            clip.trimEndSec - minSourceSpan,
                          ),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <label className="field-row">
                <span>Hasta</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={clip.trimStartSec + minSourceSpan}
                    max={maxEnd}
                    step={0.1}
                    value={round(clip.trimEndSec, 2)}
                    onChange={(event) =>
                      onChangeClip({
                        trimEndSec: Math.max(
                          clip.trimStartSec + minSourceSpan,
                          Math.min(Number(event.target.value) || 0, maxEnd),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <div className="field-note">
                Fuente: {formatTimecode(sourceDuration, 1)} · en timeline:{" "}
                {formatTimecode(duration, 1)} ({speed.toFixed(2)}×)
              </div>
            </div>

            <div className="inspector-section">
              <div className="inspector-section-title">Velocidad</div>
              <label className="field-row">
                <span>Velocidad</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={MIN_CLIP_SPEED * 100}
                    max={MAX_CLIP_SPEED * 100}
                    step={5}
                    value={Math.round(speed * 100)}
                    onChange={(event) =>
                      onChangeClip({
                        speed: clampSpeed(Number(event.target.value) / 100),
                      })
                    }
                  />
                  <em>{speed.toFixed(2)}×</em>
                </span>
              </label>
              <div className="speed-preset-row">
                {[0.5, 1, 1.5, 2, 4].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={`timeline-chip-button ${
                      Math.abs(speed - value) < 0.001 ? "is-active" : ""
                    }`}
                    onClick={() => onChangeClip({ speed: value })}
                  >
                    {value}×
                  </button>
                ))}
              </div>
              <div className="field-note">
                El audio conserva el tono (atempo) y los fades y la curva de
                volumen se ajustan a la duración resultante.
              </div>
            </div>
          </>
        )}

        {activeTab === "mix" && (
          <>
            <div className="inspector-section">
              <div className="inspector-section-title">Nivelación de voz</div>
              <VoiceLevelControls
                fx={clip.audioFx}
                onChange={(audioFx) => onChangeClip({ audioFx })}
                path={asset.path}
                startSec={clip.trimStartSec}
                durationSec={sourceDuration}
              />
            </div>
            <div className="inspector-section">
              <div className="inspector-section-title">Mezcla</div>
              <label className="field-row">
                <span>Volumen del clip</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(clip.volume * 100)}
                    onChange={(event) =>
                      onChangeClip({ volume: Number(event.target.value) / 100 })
                    }
                  />
                  <em>{Math.round(clip.volume * 100)}%</em>
                </span>
              </label>
              <label className="field-row">
                <span>Volumen de {track.name}</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(track.volume * 100)}
                    onChange={(event) =>
                      onChangeTrack({
                        volume: Number(event.target.value) / 100,
                      })
                    }
                  />
                  <em>{Math.round(track.volume * 100)}%</em>
                </span>
              </label>
              <label className="field-check">
                <input
                  type="checkbox"
                  checked={track.muted}
                  onChange={(event) =>
                    onChangeTrack({ muted: event.target.checked })
                  }
                />
                <span>Silenciar la pista {track.name}</span>
              </label>
            </div>

            <div className="inspector-section">
              <div className="inspector-section-title">Fades y volumen</div>
              <label className="field-row">
                <span>Entrada</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, duration - clip.fadeOutSec)}
                    step={0.1}
                    value={round(clip.fadeInSec, 2)}
                    onChange={(event) =>
                      onChangeClip({
                        fadeInSec: Math.max(
                          0,
                          Math.min(
                            Number(event.target.value) || 0,
                            duration - clip.fadeOutSec,
                          ),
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
                    max={Math.max(0, duration - clip.fadeInSec)}
                    step={0.1}
                    value={round(clip.fadeOutSec, 2)}
                    onChange={(event) =>
                      onChangeClip({
                        fadeOutSec: Math.max(
                          0,
                          Math.min(
                            Number(event.target.value) || 0,
                            duration - clip.fadeInSec,
                          ),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <div className="field-note">
                Arrastra las esquinas superiores del clip en la timeline para
                ajustar los fundidos.
              </div>
              {advanced ? (
                <VolumeKeyframeEditor
                  duration={duration}
                  clipStart={clip.startSec}
                  currentTime={currentTime}
                  keyframes={clip.volumeKeyframes}
                  onChange={(keyframes) =>
                    onChangeClip({ volumeKeyframes: keyframes })
                  }
                  onChangeLive={(keyframes) =>
                    onChangeClipLive({ volumeKeyframes: keyframes })
                  }
                  onSnapshot={onSnapshot}
                />
              ) : (
                <div className="field-note">
                  La curva de volumen por puntos está disponible en el modo
                  Avanzado.
                </div>
              )}
            </div>
          </>
        )}

        {activeTab === "ducking" && (
          <div className="inspector-section">
            <div className="inspector-section-title">Auto-ducking</div>
            <div className="inspector-info-box">
              {track.role === "voz" ? (
                <span>
                  Esta pista está marcada como <strong>Voz</strong>: actúa como
                  sidechain para bajar las pistas de música o ambiente cuando
                  habla.
                </span>
              ) : hasVoiceTrack ? (
                <span>
                  Sidechain activo desde:{" "}
                  <strong>
                    {voiceTracks.map((entry) => entry.name).join(", ")}
                  </strong>
                  . Al activar el ducking, esta pista bajará cuando haya voz.
                </span>
              ) : (
                <span>
                  No hay ninguna pista marcada como <strong>Voz</strong> con
                  clips. Marca una pista de voz en la pestaña Clip para usar el
                  sidechain.
                </span>
              )}
            </div>
            <label className="field-check">
              <input
                type="checkbox"
                checked={track.ducking.enabled}
                disabled={track.role === "voz"}
                onChange={(event) =>
                  onChangeTrack({
                    ducking: {
                      ...track.ducking,
                      enabled: event.target.checked,
                    },
                  })
                }
              />
              <span>Bajar esta pista cuando hable la voz</span>
            </label>
            {track.ducking.enabled && track.role !== "voz" && (
              <>
                <label className="field-row">
                  <span>Reducción</span>
                  <span className="field-range">
                    <input
                      type="range"
                      min={0}
                      max={24}
                      step={1}
                      value={Math.round(track.ducking.reductionDb)}
                      onChange={(event) =>
                        onChangeTrack({
                          ducking: {
                            ...track.ducking,
                            reductionDb: Number(event.target.value),
                          },
                        })
                      }
                    />
                    <em>{Math.round(track.ducking.reductionDb)} dB</em>
                  </span>
                </label>
                <label className="field-row">
                  <span>Ataque</span>
                  <span className="field-with-unit">
                    <input
                      type="number"
                      min={1}
                      max={500}
                      step={5}
                      value={Math.round(track.ducking.attackMs)}
                      onChange={(event) =>
                        onChangeTrack({
                          ducking: {
                            ...track.ducking,
                            attackMs: Math.max(
                              1,
                              Math.min(500, Number(event.target.value) || 1),
                            ),
                          },
                        })
                      }
                    />
                    <em>ms</em>
                  </span>
                </label>
                <label className="field-row">
                  <span>Liberación</span>
                  <span className="field-with-unit">
                    <input
                      type="number"
                      min={20}
                      max={3000}
                      step={10}
                      value={Math.round(track.ducking.releaseMs)}
                      onChange={(event) =>
                        onChangeTrack({
                          ducking: {
                            ...track.ducking,
                            releaseMs: Math.max(
                              20,
                              Math.min(3000, Number(event.target.value) || 20),
                            ),
                          },
                        })
                      }
                    />
                    <em>ms</em>
                  </span>
                </label>
                <label className="field-row">
                  <span>Sensibilidad</span>
                  <span className="field-range">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={Math.round(track.ducking.sensitivity * 100)}
                      onChange={(event) =>
                        onChangeTrack({
                          ducking: {
                            ...track.ducking,
                            sensitivity: Number(event.target.value) / 100,
                          },
                        })
                      }
                    />
                    <em>{Math.round(track.ducking.sensitivity * 100)}%</em>
                  </span>
                </label>
                <div className="field-note">
                  La reducción se aplica en la exportación y se aproxima en el
                  medidor de la vista previa.
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === "effects" && (
          <>
            <div className="inspector-section">
              <div className="inspector-section-title">Efectos de audio</div>
              <AudioFxControls
                fx={clip.audioFx}
                onChange={(audioFx) => onChangeClip({ audioFx })}
              />
            </div>
            <div className="inspector-section">
              <div className="inspector-section-title">Nivel y comparación</div>
              <AudioLevelTools
                path={asset.path}
                startSec={clip.trimStartSec}
                durationSec={sourceDuration}
                fx={clip.audioFx}
              />
            </div>
          </>
        )}
      </div>

      <div className="editor-inspector-footer">
        <div className="inspector-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={onPlay}
          >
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

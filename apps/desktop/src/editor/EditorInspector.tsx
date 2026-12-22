import { useEffect, useState } from "react";
import type {
  EditorAsset,
  EditorChapter,
  EditorClip,
  EditorColorLook,
  EditorCrop,
  EditorFit,
  EditorProject,
  EditorSubtitleTrack,
  EditorTransform,
} from "./types";
import { ProjectMetadataPanel } from "./ProjectMetadataPanel";
import { VolumeKeyframeEditor } from "./VolumeKeyframeEditor";
import { AudioFxControls } from "./AudioFxControls";
import { AudioLevelTools } from "./AudioLevelTools";
import { VoiceLevelControls } from "./VoiceLevelControls";
import { ColorPanel } from "./ColorPanel";
import { SpeedRampEditor } from "./SpeedRampEditor";
import { StabilizationControls } from "../components/StabilizationControls";
import { defaultStabilization } from "../lib/stabilization";
import type { EncoderCatalog } from "../types";
import { InspectorSection, useInspectorPanelLayout } from "./InspectorSection";
import { InspectorTabs } from "./InspectorTabs";
import {
  clampSpeed,
  clipLocalTime,
  isClipActive,
  clipDuration,
  clipEnd,
  clipSourceSpan,
  defaultChromaKey,
  defaultCrop,
  isAudioFxActive,
  isBaseTrack,
  isColorActive,
  makeKenBurnsKeyframes,
  MAX_CLIP_SPEED,
  MIN_CLIP_SPEED,
  normalizeCrop,
  normalizeSpeedKeyframes,
  normalizeTransformKeyframes,
  projectDuration,
  projectDurationExcludingClip,
  sourceOffsetForClipElapsed,
  SPEED_RAMP_PRESETS,
  transformAtClipTime,
  transitionDuration,
  transitionLabel,
  upsertTransformKeyframe,
  type KenBurnsPreset,
} from "./project";
import { formatTimecode } from "../lib/format";
import {
  IconLock,
  IconPlay,
  IconScissors,
  IconTrash,
  IconVideo,
  IconWarning,
} from "../components/Icons";

import { TrackingPanel } from "./TrackingPanel";
import type { TrackingPanelControls } from "./useTracking";

type Props = {
  project: EditorProject;
  clip: EditorClip | null;
  asset: EditorAsset | null;
  missing: boolean;
  currentTime: number;
  onChangeClip: (patch: Partial<EditorClip>) => void;
  onChangeClipLive: (patch: Partial<EditorClip>) => void;
  onSnapshot: () => void;
  onMoveToTrack: (trackId: string) => void;
  onRemoveClip: () => void;
  onPlayClip: () => void;
  onTrimClip: () => void;
  previousClip: EditorClip | null;
  onEditTransition: () => void;
  onMuteAllVideoAudio: () => void;
  onRestoreAllVideoAudio: () => void;
  onEditCanvas: () => void;
  onFreezeFrame: (durationSec: number) => void;
  onChangeTransformAtCursor: (patch: Partial<EditorTransform>) => void;
  onAutoReframe: () => void | Promise<void>;
  onAutoDetectPrivacy?: () => Promise<void>;
  onRestoreFaces?: () => Promise<void>;
  onChangeColorLooks: (looks: EditorColorLook[]) => void;
  onChangeChapters: (chapters: EditorChapter[]) => void;
  onChangeSubtitles: (subtitles: EditorSubtitleTrack[]) => void;
  onSeek: (time: number) => void;
  onApplyColorToAll: () => void;
  onToast?: (message: string) => void;
  libraryRoot?: string | null;
  onSavePathToLibrary?: (path: string) => Promise<string | null>;
  catalog: EncoderCatalog | null;
  advanced: boolean;
  tracking: TrackingPanelControls;
};

type InspectorTab =
  | "project"
  | "shortcuts"
  | "clip"
  | "audio"
  | "fx"
  | "tracking"
  | "color";

const CLIP_SECTION_DEFAULTS = [
  "track",
  "speed",
  "freeze",
  "duration",
  "fade",
  "transition",
  "frame",
  "motion",
  "geometry",
  "chroma",
  "autoreframe",
  "stabilization",
];

export function EditorInspector({
  project,
  clip,
  asset,
  missing,
  currentTime,
  onChangeClip,
  onChangeClipLive,
  onSnapshot,
  onMoveToTrack,
  onRemoveClip,
  onPlayClip,
  onTrimClip,
  previousClip,
  onEditTransition,
  onMuteAllVideoAudio,
  onRestoreAllVideoAudio,
  onEditCanvas,
  onFreezeFrame,
  onChangeTransformAtCursor,
  onAutoReframe,
  onAutoDetectPrivacy,
  onRestoreFaces,
  onChangeColorLooks,
  onChangeChapters,
  onChangeSubtitles,
  onSeek,
  onApplyColorToAll,
  onToast,
  libraryRoot,
  onSavePathToLibrary,
  catalog,
  advanced,
  tracking,
}: Props) {
  const [activeTab, setActiveTab] = useState<InspectorTab>("project");
  const [freezeDurationSec, setFreezeDurationSec] = useState(2);
  const [adjustDurationSec, setAdjustDurationSec] = useState(30);
  const [reframeBusy, setReframeBusy] = useState(false);
  const [faceBusy, setFaceBusy] = useState(false);
  const clipSectionsVisible = [
    "track",
    ...(clip && advanced && asset?.kind !== "image" ? ["speed", "freeze"] : []),
    ...(clip && advanced ? ["duration"] : []),
    "fade",
    ...(clip && previousClip ? ["transition"] : []),
    "frame",
    ...(clip && advanced ? ["motion", "geometry"] : []),
    ...(clip && advanced && asset ? ["chroma"] : []),
    ...(clip &&
    advanced &&
    asset?.kind === "video" &&
    isBaseTrack(project, clip.trackId)
      ? ["autoreframe"]
      : []),
    ...(clip && asset?.kind === "video" ? ["stabilization"] : []),
  ];
  const clipLayout = useInspectorPanelLayout(
    "clip",
    CLIP_SECTION_DEFAULTS,
    clipSectionsVisible,
  );

  useEffect(() => {
    setActiveTab(clip ? "clip" : "project");
  }, [clip?.id]);

  useEffect(() => {
    if (!advanced && (activeTab === "fx" || activeTab === "color")) {
      setActiveTab("clip");
    }
  }, [activeTab, advanced]);

  const canTrack = Boolean(clip) && asset?.kind === "video";
  const { openRequested, onOpened, onPanelOpen } = tracking;
  useEffect(() => {
    if (openRequested) {
      onOpened();
      setActiveTab("tracking");
    }
  }, [onOpened, openRequested]);
  const trackingOpen = canTrack && activeTab === "tracking";
  useEffect(() => {
    onPanelOpen(trackingOpen);
    return () => onPanelOpen(false);
  }, [onPanelOpen, trackingOpen]);

  if (!clip) {
    return (
      <section className="editor-panel editor-inspector">
        <div className="editor-panel-head">
          <div>
            <h2>Inspector</h2>
            <span className="editor-head-hint">Proyecto</span>
          </div>
        </div>
        <InspectorTabs
          tabs={[
            { id: "project", label: "Proyecto" },
            { id: "shortcuts", label: "Atajos" },
          ]}
          active={activeTab === "shortcuts" ? "shortcuts" : "project"}
          onChange={(tabId) => setActiveTab(tabId as InspectorTab)}
        />
        <div className="editor-inspector-body">
          {activeTab === "shortcuts" ? (
            <div className="inspector-tip">
              <strong>Atajos</strong>
              <span>Espacio: reproducir o pausar</span>
              <span>S: dividir el clip en el cursor</span>
              <span>← / →: mover un fotograma (Mayús: 1 s)</span>
              <span>I / O: marcar entrada y salida</span>
              <span>Mayús + I/O: limpiar marcas</span>
              <span>Supr: eliminar el elemento seleccionado</span>
              <span>Mayús + Supr: quitar y cerrar hueco</span>
              <span>Ctrl + rueda: zoom de la timeline</span>
              <span>Rueda central + arrastrar: moverte por las pistas</span>
              <span>Ctrl/Cmd + Z: deshacer</span>
              <span>Ctrl/Cmd + Shift + Z: rehacer</span>
            </div>
          ) : (
            <>
              <div className="inspector-empty">
                <IconVideo size={24} />
                <strong>Selecciona un clip</strong>
                <span>
                  Haz clic en un clip de la timeline para ajustar su pista,
                  encuadre, audio o efectos. Sin selección puedes configurar el
                  proyecto.
                </span>
              </div>

              <div className="inspector-stats">
                <div>
                  <span>Clips</span>
                  <strong>{project.clips.length}</strong>
                </div>
                <div>
                  <span>Duración</span>
                  <strong>{formatTimecode(projectDuration(project), 0)}</strong>
                </div>
                <div>
                  <span>Lienzo</span>
                  <strong>
                    {project.canvas.width}×{project.canvas.height}
                  </strong>
                </div>
                <div>
                  <span>FPS</span>
                  <strong>{project.canvas.fps}</strong>
                </div>
              </div>

              <button
                type="button"
                className="secondary-button compact inspector-canvas-button"
                onClick={onEditCanvas}
              >
                Cambiar resolución y fps
              </button>

              <ProjectMetadataPanel
                project={project}
                currentTime={currentTime}
                onChangeChapters={onChangeChapters}
                onChangeSubtitles={onChangeSubtitles}
                onSeek={onSeek}
                onToast={onToast}
              />

              <div className="inspector-section">
                <div className="inspector-section-title">
                  Audio de los videos
                </div>
                <div className="inspector-button-row">
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={onMuteAllVideoAudio}
                  >
                    Silenciar todos
                  </button>
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={onRestoreAllVideoAudio}
                  >
                    Restaurar
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </section>
    );
  }

  const base = isBaseTrack(project, clip.trackId);
  const track = project.videoTracks.find((item) => item.id === clip.trackId);
  const locked = Boolean(track?.locked);
  const isImage = asset?.kind === "image";
  const hasClipAudio = Boolean(asset?.hasAudio) && !isImage;
  const clipLength = clipDuration(clip);
  const videoFadeIn = Math.min(
    clipLength,
    Math.max(0, clip.videoFadeInSec),
  );
  const videoFadeOut = Math.min(
    clipLength - videoFadeIn,
    Math.max(0, clip.videoFadeOutSec),
  );
  const audioFadeIn = Math.min(
    clipLength,
    Math.max(0, clip.audioFadeInSec),
  );
  const audioFadeOut = Math.min(
    clipLength - audioFadeIn,
    Math.max(0, clip.audioFadeOutSec),
  );
  const trackName =
    project.videoTracks.find((track) => track.id === clip.trackId)?.name ?? "—";
  const updateTransform = (patch: Partial<EditorTransform>) => {
    onChangeTransformAtCursor(patch);
  };
  const sourceSpan = clipSourceSpan(clip);
  const rampActive = clip.speedKeyframes.length > 0;
  const rampAverageSpeed =
    clipLength > 0.0001 ? sourceSpan / clipLength : clampSpeed(clip.speed);
  const cursorInsideClip =
    currentTime >= clip.startSec - 0.001 &&
    currentTime <= clipEnd(clip) + 0.001;
  const rampCursorProgress =
    cursorInsideClip && sourceSpan > 0.001
      ? Math.max(
          0,
          Math.min(
            1,
            sourceOffsetForClipElapsed(
              clip,
              Math.max(0, currentTime - clip.startSec),
            ) / sourceSpan,
          ),
        )
      : null;
  const clampedElapsed = Math.max(
    0,
    Math.min(clipLength, currentTime - clip.startSec),
  );
  const cursorInClip =
    currentTime >= clip.startSec - 0.001 &&
    currentTime <= clipEnd(clip) + 0.001;
  const currentTransform = transformAtClipTime(clip, clampedElapsed);
  const transformAnimated = clip.transformKeyframes.length > 0;
  const chromaKey = clip.chromaKey ?? defaultChromaKey();
  const motionBaseTransform = transformAtClipTime(
    clip,
    Math.min(clipLength, Math.max(0, currentTime - clip.startSec)),
  );

  const applyKenBurns = (preset: KenBurnsPreset) => {
    const base = transformAnimated ? motionBaseTransform : clip.transform;
    const keyframes = makeKenBurnsKeyframes(base, clipLength, preset);
    onChangeClip({ transform: base, transformKeyframes: keyframes });
    onToast?.("Plantilla Ken Burns aplicada.");
  };

  const addTransformKeyframeAtCursor = () => {
    if (!cursorInClip) {
      onToast?.("Coloca el cursor dentro del clip para añadir un keyframe.");
      return;
    }
    const keyframes = upsertTransformKeyframe(
      clip.transformKeyframes,
      clampedElapsed,
      currentTransform,
    );
    onChangeClip({
      transform: transformAnimated ? clip.transform : currentTransform,
      transformKeyframes: normalizeTransformKeyframes(keyframes, clipLength),
    });
  };

  const runAutoReframe = async () => {
    if (reframeBusy) {
      return;
    }
    setReframeBusy(true);
    try {
      await onAutoReframe();
    } finally {
      setReframeBusy(false);
    }
  };

  const currentRampId = (() => {
    if (!rampActive) {
      return "";
    }
    const serialized = JSON.stringify(normalizeSpeedKeyframes(clip.speedKeyframes));
    return (
      SPEED_RAMP_PRESETS.find(
        (preset) =>
          JSON.stringify(normalizeSpeedKeyframes(preset.keyframes)) ===
          serialized,
      )?.id ?? "custom"
    );
  })();

  const applyDurationAdjust = (mode: "speed" | "trim") => {
    const target = Math.max(0.1, Number(adjustDurationSec) || 0);
    if (clipLength <= 0.001) {
      return;
    }
    if (mode === "trim") {
      if (target >= clipLength - 0.001) {
        onToast?.(
          `El clip ya dura ${clipLength.toFixed(1)} s; no hay nada que recortar.`,
        );
        return;
      }
      const targetSourceOffset = sourceOffsetForClipElapsed(clip, target);
      const nextTrimEnd = Math.max(
        clip.trimStartSec + 0.05,
        clip.trimStartSec + targetSourceOffset,
      );
      onChangeClip({ trimEndSec: nextTrimEnd });
      onToast?.(`Clip recortado a ${target.toFixed(1)} s.`);
      return;
    }
    const requiredSpeed = sourceSpan / target;
    const clamped = clampSpeed(requiredSpeed);
    onChangeClip({ speed: clamped, speedKeyframes: [] });
    if (
      requiredSpeed < MIN_CLIP_SPEED - 0.0001 ||
      requiredSpeed > MAX_CLIP_SPEED + 0.0001
    ) {
      onToast?.(
        `Para durar ${target.toFixed(1)} s haría falta ${requiredSpeed.toFixed(2)}×; se aplicó el límite de ${clamped.toFixed(2)}×.`,
      );
    } else {
      onToast?.(
        `Velocidad ajustada a ${clamped.toFixed(2)}× para durar ${target.toFixed(1)} s.`,
      );
    }
  };

  const colorLooksActive =
    isColorActive(clip.color) ||
    (Boolean(clip.lutPath) && clip.lutIntensity > 0);
  const tabs = [
    { id: "clip", label: "Clip", title: "Pista, tiempo, encuadre y fundidos" },
    ...(canTrack
      ? [
          {
            id: "tracking",
            label: "Seguimiento",
            badge: clip.trackers.length > 0,
            title: "Zonas que siguen a un objeto o superficie del video",
          },
        ]
      : []),
    ...(hasClipAudio
      ? [
          {
            id: "audio",
            label: "Audio",
            badge: (clip.audioFx.voiceLeveling ?? "off") !== "off",
            title: "Volumen, fades, curva y nivelación de voz",
          },
          ...(advanced
            ? [
                {
                  id: "fx",
                  label: "Efectos",
                  badge: isAudioFxActive(clip.audioFx),
                  title: "Efectos de voz, nivel y comparación",
                },
              ]
            : []),
        ]
      : []),
    ...(advanced
      ? [
          {
            id: "color",
            label: "Color",
            badge: colorLooksActive,
            title: "Ajustes de color, looks y LUT",
          },
        ]
      : []),
  ];
  const effectiveTab = tabs.some((tab) => tab.id === activeTab)
    ? activeTab
    : "clip";

  return (
    <section className="editor-panel editor-inspector">
      <div className="editor-panel-head">
        <div>
          <h2>Inspector</h2>
          <span className="editor-head-hint">
            {trackName} · {formatTimecode(clipLength, 0)}
          </span>
        </div>
        <div className="inspector-head-tools">
          {activeTab === "clip" && (
            <button
              type="button"
              className="inspector-layout-reset"
              onClick={clipLayout.reset}
              title="Restablecer orden de paneles"
              aria-label="Restablecer orden de paneles"
            >
              ↺
            </button>
          )}
          <span className={`track-chip track-chip-${base ? "base" : "pip"}`}>
            {base ? "Base" : "PiP"}
          </span>
        </div>
      </div>

      <InspectorTabs
        tabs={tabs}
        active={effectiveTab}
        onChange={(tabId) => setActiveTab(tabId as InspectorTab)}
      />

      <div className="editor-inspector-body">
        <div className="inspector-clip-header">
          <div className="inspector-clip-title" title={asset?.path}>
            {asset?.name ?? "Clip sin archivo"}
          </div>
          <div className="inspector-clip-meta">
            {asset
              ? isImage
                ? `${asset.width}×${asset.height} · imagen${
                    asset.hasAlpha ? " con transparencia" : ""
                  }`
                : `${asset.width}×${asset.height} · ${asset.fps.toFixed(
                    asset.fps % 1 === 0 ? 0 : 2,
                  )} fps`
              : "Archivo no disponible"}
            {!isImage && (asset?.hasAudio ? " · con audio" : " · sin audio")}
            {asset?.isHdr ? " · HDR" : ""}
          </div>
        </div>

        {missing && (
          <div className="inspector-warning">
            <IconWarning size={14} />
            El archivo no está disponible en su ruta.
          </div>
        )}

        {locked && (
          <div className="inspector-warning is-lock">
            <IconLock size={14} />
            Capa bloqueada. Desbloquéala en el panel Capas para editar.
          </div>
        )}

        <fieldset className="inspector-fieldset" disabled={locked}>
          {effectiveTab === "clip" && (
            <>
              <InspectorSection
                id="track"
                title="Pista y tiempo"
                layout={clipLayout}
              >
                <label className="field-row">
                  <span>Pista</span>
                  <select
                    value={clip.trackId}
                    onChange={(event) => onMoveToTrack(event.target.value)}
                  >
                    {project.videoTracks.map((track) => (
                      <option key={track.id} value={track.id}>
                        {track.name}
                        {track.hidden ? " (oculta)" : ""}
                      </option>
                    ))}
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
                          startSec: Math.max(
                            0,
                            Number(event.target.value) || 0,
                          ),
                        })
                      }
                    />
                    <em>s</em>
                  </span>
                </label>
                {isImage ? (
                  <>
                    <label className="field-row">
                      <span>Duración</span>
                      <span className="field-with-unit">
                        <input
                          type="number"
                          min={0.5}
                          max={3600}
                          step={0.1}
                          value={round(clipLength, 2)}
                          onChange={(event) =>
                            onChangeClip({
                              trimStartSec: 0,
                              trimEndSec: Math.max(
                                0.5,
                                Number(event.target.value) || 0,
                              ),
                            })
                          }
                        />
                        <em>s</em>
                      </span>
                    </label>
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() => {
                        const rest =
                          projectDurationExcludingClip(project, clip.id) -
                          clip.startSec;
                        onChangeClip({
                          trimStartSec: 0,
                          trimEndSec: Math.max(
                            0.5,
                            rest > 0.05 ? rest : clipLength,
                          ),
                        });
                      }}
                    >
                      Cubrir resto del proyecto
                    </button>
                  </>
                ) : (
                  <>
                    <div className="field-note">
                      Del clip: {formatTimecode(clip.trimStartSec, 1)} –{" "}
                      {formatTimecode(clip.trimEndSec, 1)} · en timeline{" "}
                      {formatTimecode(clipLength, 1)}
                    </div>
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={onTrimClip}
                    >
                      <IconScissors size={14} /> Recortar clip
                    </button>
                  </>
                )}
              </InspectorSection>

              {advanced && !isImage && (
                <InspectorSection
                  id="speed"
                  title="Velocidad y duración"
                  layout={clipLayout}
                >
                <div className="field-note">
                  Fuente {formatTimecode(sourceSpan, 1)} · timeline{" "}
                  {formatTimecode(clipLength, 1)}
                  {!isImage
                    ? ` · velocidad ${rampActive ? `media ${rampAverageSpeed.toFixed(2)}×` : `${clampSpeed(clip.speed).toFixed(2)}×`}`
                    : ""}
                </div>
                    <label className="field-row">
                      <span>Velocidad</span>
                      <span className="field-range">
                        <input
                          type="range"
                          min={MIN_CLIP_SPEED * 100}
                          max={MAX_CLIP_SPEED * 100}
                          step={5}
                          disabled={rampActive}
                          value={Math.round(clampSpeed(clip.speed) * 100)}
                          onChange={(event) =>
                            onChangeClip({
                              speed: clampSpeed(
                                Number(event.target.value) / 100,
                              ),
                              speedKeyframes: [],
                            })
                          }
                        />
                        <em>{clampSpeed(clip.speed).toFixed(2)}×</em>
                      </span>
                    </label>
                    <div className="speed-preset-row">
                      {[0.5, 1, 1.5, 2, 4].map((value) => (
                        <button
                          key={value}
                          type="button"
                          className={`timeline-chip-button ${
                            !rampActive &&
                            Math.abs(clampSpeed(clip.speed) - value) < 0.001
                              ? "is-active"
                              : ""
                          }`}
                          disabled={rampActive}
                          onClick={() =>
                            onChangeClip({
                              speed: value,
                              speedKeyframes: [],
                            })
                          }
                        >
                          {value}×
                        </button>
                      ))}
                    </div>
                    {rampActive && (
                      <div className="field-note">
                        Rampa activa: la velocidad constante está desactivada.
                        Quita la rampa para volver a usar la velocidad base.
                      </div>
                    )}

                    <div className="inspector-subsection">
                      <div className="inspector-section-title">
                        Rampa de velocidad
                      </div>
                      <div className="speed-preset-row">
                        <button
                          type="button"
                          className={`timeline-chip-button ${
                            !rampActive ? "is-active" : ""
                          }`}
                          onClick={() =>
                            onChangeClip({ speedKeyframes: [] })
                          }
                        >
                          Sin rampa
                        </button>
                        {SPEED_RAMP_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            className={`timeline-chip-button ${
                              currentRampId === preset.id ? "is-active" : ""
                            }`}
                            onClick={() =>
                              onChangeClip({
                                speedKeyframes: preset.keyframes,
                              })
                            }
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                      {rampActive && (
                        <SpeedRampEditor
                          keyframes={clip.speedKeyframes}
                          baseSpeed={clip.speed}
                          cursorProgress={rampCursorProgress}
                          onChange={(speedKeyframes) =>
                            onChangeClip({ speedKeyframes })
                          }
                          onChangeLive={(speedKeyframes) =>
                            onChangeClipLive({ speedKeyframes })
                          }
                          onSnapshot={onSnapshot}
                        />
                      )}
                      <div className="field-note">
                        La rampa se interpola por progreso del clip (0–100 %
                        del contenido original) entre 0.25× y 4×. La duración en
                        timeline se recalcula automáticamente.
                      </div>
                    </div>
                </InspectorSection>
              )}

              {advanced && !isImage && (
                <InspectorSection
                  id="freeze"
                  title="Congelar fotograma"
                  layout={clipLayout}
                >
                      <label className="field-row">
                        <span>Duración</span>
                        <span className="field-with-unit">
                          <input
                            type="number"
                            min={0.5}
                            max={60}
                            step={0.5}
                            value={freezeDurationSec}
                            onChange={(event) =>
                              setFreezeDurationSec(
                                Math.max(
                                  0.5,
                                  Math.min(
                                    60,
                                    Number(event.target.value) || 0.5,
                                  ),
                                ),
                              )
                            }
                          />
                          <em>s</em>
                        </span>
                      </label>
                      <button
                        type="button"
                        className="secondary-button compact"
                        onClick={() => onFreezeFrame(freezeDurationSec)}
                      >
                        Congelar en el cursor
                      </button>
                      <div className="field-note">
                        Captura el fotograma actual, lo inserta como imagen en
                        esta pista y desplaza lo posterior. Después puedes
                        ajustar su duración.
                      </div>
                </InspectorSection>
              )}

              {advanced && (
                <InspectorSection
                  id="duration"
                  title="Ajustar a duración"
                  layout={clipLayout}
                >
                  <label className="field-row">
                    <span>Duración objetivo</span>
                    <span className="field-with-unit">
                      <input
                        type="number"
                        min={0.5}
                        max={3600}
                        step={1}
                        value={adjustDurationSec}
                        onChange={(event) =>
                          setAdjustDurationSec(
                            Math.max(0.5, Number(event.target.value) || 0.5),
                          )
                        }
                      />
                      <em>s</em>
                    </span>
                  </label>
                  <div className="speed-preset-row">
                    {[15, 30, 60, 90].map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={`timeline-chip-button ${
                          Math.abs(adjustDurationSec - value) < 0.01
                            ? "is-active"
                            : ""
                        }`}
                        onClick={() => setAdjustDurationSec(value)}
                      >
                        {value} s
                      </button>
                    ))}
                  </div>
                  <div className="inspector-button-row">
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() => applyDurationAdjust("speed")}
                    >
                      Ajustar velocidad
                    </button>
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() => applyDurationAdjust("trim")}
                    >
                      Recortar
                    </button>
                  </div>
                  <div className="field-note">
                    Ajustar velocidad calcula la velocidad necesaria (0.25×–4×)
                    y quita la rampa; Recortar conserva la velocidad y acorta el
                    clip.
                  </div>
                </InspectorSection>
              )}

              <InspectorSection
                id="fade"
                title="Fundido de imagen"
                layout={clipLayout}
              >
                <label className="field-row">
                  <span>Entrada</span>
                  <span className="field-with-unit">
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, clipLength - videoFadeOut)}
                      step={0.1}
                      value={round(videoFadeIn, 2)}
                      onChange={(event) =>
                        onChangeClip({
                          videoFadeInSec: Math.max(
                            0,
                            Math.min(
                              Number(event.target.value) || 0,
                              clipLength - videoFadeOut,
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
                      max={Math.max(0, clipLength - videoFadeIn)}
                      step={0.1}
                      value={round(videoFadeOut, 2)}
                      onChange={(event) =>
                        onChangeClip({
                          videoFadeOutSec: Math.max(
                            0,
                            Math.min(
                              Number(event.target.value) || 0,
                              clipLength - videoFadeIn,
                            ),
                          ),
                        })
                      }
                    />
                    <em>s</em>
                  </span>
                </label>
                <div className="field-note">
                  Arrastra las esquinas superiores del clip. En V1 oscurece a
                  negro; en un PiP deja ver la pista inferior.
                </div>
              </InspectorSection>

              {previousClip && (
                <InspectorSection
                  id="transition"
                  title="Transición de entrada"
                  layout={clipLayout}
                >
                  <div className="field-note">
                    {clip.transitionIn
                      ? `${transitionLabel(clip.transitionIn.type)} · ${formatTimecode(
                          transitionDuration(project, clip),
                          2,
                        )}`
                      : "Sin transición con el clip anterior."}
                  </div>
                  <button
                    type="button"
                    className="secondary-button compact"
                    onClick={onEditTransition}
                  >
                    Configurar transición
                  </button>
                </InspectorSection>
              )}

              {base ? (
                <InspectorSection
                  id="frame"
                  title="Encuadre en el lienzo"
                  layout={clipLayout}
                >
                  <div className="segmented editor-fit-segmented">
                    {(
                      [
                        ["fit", "Encajar"],
                        ["fill", "Rellenar"],
                        ["blur", "Difuminar"],
                      ] as Array<[EditorFit, string]>
                    ).map(([value, label]) => (
                      <button
                        type="button"
                        key={value}
                        className={clip.fit === value ? "is-active" : ""}
                        onClick={() => onChangeClip({ fit: value })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="field-note">
                    Encajar conserva todo; rellenar recorta; difuminar rellena
                    con una copia desenfocada.
                  </div>
                </InspectorSection>
              ) : (
                <InspectorSection
                  id="frame"
                  title="Posición PiP"
                  layout={clipLayout}
                >
                  <div className="inspector-grid">
                    <PercentField
                      label="X"
                      min={-400}
                      max={800}
                      value={currentTransform.x}
                      onChange={(value) => updateTransform({ x: value })}
                    />
                    <PercentField
                      label="Y"
                      min={-400}
                      max={800}
                      value={currentTransform.y}
                      onChange={(value) => updateTransform({ y: value })}
                    />
                    <PercentField
                      label="Ancho"
                      min={2}
                      max={800}
                      value={currentTransform.width}
                      onChange={(value) =>
                        updateTransform({ width: Math.max(0.02, value) })
                      }
                    />
                    <PercentField
                      label="Alto"
                      min={2}
                      max={800}
                      value={currentTransform.height}
                      onChange={(value) =>
                        updateTransform({ height: Math.max(0.02, value) })
                      }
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
                        value={Math.round(currentTransform.opacity * 100)}
                        onChange={(event) =>
                          updateTransform({
                            opacity: Number(event.target.value) / 100,
                          })
                        }
                      />
                      <em>{Math.round(currentTransform.opacity * 100)}%</em>
                    </span>
                  </label>
                  <div className="inspector-button-row">
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() =>
                        updateTransform({
                          x: Math.max(0, (1 - clip.transform.width) / 2),
                          y: Math.max(0, (1 - clip.transform.height) / 2),
                        })
                      }
                    >
                      Centrar
                    </button>
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() =>
                        updateTransform({
                          x: 0.55,
                          y: 0.55,
                          width: 0.4,
                          height: 0.4,
                          opacity: 1,
                        })
                      }
                    >
                      Tamaño PiP
                    </button>
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() =>
                        updateTransform({
                          x: 0,
                          y: 0,
                          width: 1,
                          height: 1,
                          opacity: 1,
                        })
                      }
                    >
                      Pantalla
                    </button>
                  </div>
                </InspectorSection>
              )}
              {advanced && (
              <>
              <InspectorSection
                id="motion"
                title="Movimiento y keyframes"
                layout={clipLayout}
              >
                {base && (
                  <>
                    <div className="inspector-grid">
                      <PercentField
                        label="X"
                        min={-400}
                        max={800}
                        value={currentTransform.x}
                        onChange={(value) => updateTransform({ x: value })}
                      />
                      <PercentField
                        label="Y"
                        min={-400}
                        max={800}
                        value={currentTransform.y}
                        onChange={(value) => updateTransform({ y: value })}
                      />
                      <PercentField
                        label="Ancho"
                        min={2}
                        max={800}
                        value={currentTransform.width}
                        onChange={(value) =>
                          updateTransform({ width: Math.max(0.02, value) })
                        }
                      />
                      <PercentField
                        label="Alto"
                        min={2}
                        max={800}
                        value={currentTransform.height}
                        onChange={(value) =>
                          updateTransform({ height: Math.max(0.02, value) })
                        }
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
                          value={Math.round(currentTransform.opacity * 100)}
                          onChange={(event) =>
                            updateTransform({
                              opacity: Number(event.target.value) / 100,
                            })
                          }
                        />
                        <em>{Math.round(currentTransform.opacity * 100)}%</em>
                      </span>
                    </label>
                    <div className="field-note">
                      En la pista base, X/Y/Ancho/Alto actúan como zoom y
                      paneo sobre el encuadre. Para Ken Burns suele bastar con
                      las plantillas; con keyframes activos, editar los campos
                      actualiza el keyframe del cursor.
                    </div>
                  </>
                )}
                <div className="inspector-button-row">
                  <button
                    type="button"
                    className="secondary-button compact"
                    disabled={!cursorInClip}
                    onClick={addTransformKeyframeAtCursor}
                  >
                    Añadir keyframe
                  </button>
                  <button
                    type="button"
                    className="secondary-button compact"
                    disabled={!transformAnimated}
                    onClick={() => onChangeClip({ transformKeyframes: [] })}
                  >
                    Quitar todos
                  </button>
                </div>
                <div className="field-note">
                  {transformAnimated
                    ? `${clip.transformKeyframes.length} ${
                        clip.transformKeyframes.length === 1
                          ? "keyframe"
                          : "keyframes"
                      } · con keyframes activos, mover el PiP o editar los campos crea o actualiza el keyframe del cursor.`
                    : "Sin animación: los cambios de posición o tamaño se aplican a todo el clip."}
                </div>
                {transformAnimated && (
                  <div className="volume-point-list">
                    {clip.transformKeyframes.map((keyframe, index) => (
                      <span
                        className="volume-point-chip"
                        key={`transform-kf-${keyframe.timeSec}-${index}`}
                        title={`X ${Math.round(keyframe.x * 100)}% · Y ${Math.round(
                          keyframe.y * 100,
                        )}% · ${Math.round(keyframe.width * 100)}×${Math.round(
                          keyframe.height * 100,
                        )}% · opacidad ${Math.round(keyframe.opacity * 100)}%`}
                      >
                        {formatTimecode(keyframe.timeSec, 2)}
                        <button
                          type="button"
                          title="Quitar keyframe"
                          aria-label="Quitar keyframe de transformación"
                          onClick={() =>
                            onChangeClip({
                              transformKeyframes: clip.transformKeyframes.filter(
                                (_, entryIndex) => entryIndex !== index,
                              ),
                            })
                          }
                        >
                          <IconTrash size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="inspector-subsection">
                  <div className="inspector-section-title">Ken Burns</div>
                  <div className="speed-preset-row">
                    {(
                      [
                        ["zoom-in", "Zoom in"],
                        ["zoom-out", "Zoom out"],
                        ["pan-left", "Paneo ←"],
                        ["pan-right", "Paneo →"],
                        ["zoom-pan", "Zoom + paneo"],
                      ] as Array<[KenBurnsPreset, string]>
                    ).map(([preset, label]) => (
                      <button
                        key={preset}
                        type="button"
                        className="timeline-chip-button"
                        onClick={() => applyKenBurns(preset)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="field-note">
                    Crea keyframes al inicio y al final del clip alrededor de
                    su encuadre actual. Ideal para fotos y clips fijos.
                  </div>
                </div>
              </InspectorSection>

              <InspectorSection
                id="geometry"
                title="Recorte, espejo y rotación"
                layout={clipLayout}
              >
                <div className="inspector-grid">
                  {(
                    [
                      ["left", "Izq."],
                      ["top", "Arriba"],
                      ["right", "Der."],
                      ["bottom", "Abajo"],
                    ] as Array<[keyof EditorCrop, string]>
                  ).map(([field, label]) => (
                    <PercentField
                      key={field}
                      label={label}
                      min={0}
                      max={45}
                      value={(clip.crop ?? defaultCrop())[field]}
                      onChange={(value) =>
                        onChangeClip({
                          crop: normalizeCrop({
                            ...(clip.crop ?? defaultCrop()),
                            [field]: value,
                          }),
                        })
                      }
                    />
                  ))}
                </div>
                <div className="speed-preset-row">
                  <button
                    type="button"
                    className={`timeline-chip-button ${
                      clip.flipH ? "is-active" : ""
                    }`}
                    onClick={() => onChangeClip({ flipH: !clip.flipH })}
                  >
                    Espejo horizontal
                  </button>
                  <button
                    type="button"
                    className={`timeline-chip-button ${
                      clip.flipV ? "is-active" : ""
                    }`}
                    onClick={() => onChangeClip({ flipV: !clip.flipV })}
                  >
                    Espejo vertical
                  </button>
                </div>
                <div className="speed-preset-row">
                  {([0, 90, 180, 270] as const).map((angle) => (
                    <button
                      key={angle}
                      type="button"
                      className={`timeline-chip-button ${
                        (clip.rotation ?? 0) === angle ? "is-active" : ""
                      }`}
                      onClick={() => onChangeClip({ rotation: angle })}
                    >
                      {angle}°
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={() =>
                    onChangeClip({
                      crop: defaultCrop(),
                      flipH: false,
                      flipV: false,
                      rotation: 0,
                    })
                  }
                >
                  Restablecer geometría
                </button>
                <div className="field-note">
                  El recorte elimina bordes (también actúa como máscara) antes
                  de espejar o rotar. Se aplica en la vista previa y al
                  exportar.
                </div>
              </InspectorSection>

              {asset && (
                <InspectorSection
                  id="chroma"
                  title="Chroma key"
                  layout={clipLayout}
                >
                  <label className="field-check">
                    <input
                      type="checkbox"
                      checked={chromaKey.enabled}
                      onChange={(event) =>
                        onChangeClip({
                          chromaKey: {
                            ...chromaKey,
                            enabled: event.target.checked,
                          },
                        })
                      }
                    />
                    <span>Quitar fondo</span>
                  </label>
                  {chromaKey.enabled && (
                    <label className="field-check">
                      <input
                        type="checkbox"
                        checked={Boolean(chromaKey.auto)}
                        onChange={(event) =>
                          onChangeClip({
                            chromaKey: {
                              ...chromaKey,
                              auto: event.target.checked,
                            },
                          })
                        }
                      />
                      <span>Automático sin croma (fondo estático)</span>
                    </label>
                  )}
                  {chromaKey.enabled && !chromaKey.auto && (
                    <>
                      <div className="speed-preset-row">
                        <button
                          type="button"
                          className={`timeline-chip-button ${
                            chromaKey.color.toLowerCase() === "#00ff00"
                              ? "is-active"
                              : ""
                          }`}
                          onClick={() =>
                            onChangeClip({
                              chromaKey: { ...chromaKey, color: "#00ff00" },
                            })
                          }
                        >
                          Verde
                        </button>
                        <button
                          type="button"
                          className={`timeline-chip-button ${
                            chromaKey.color.toLowerCase() === "#0000ff"
                              ? "is-active"
                              : ""
                          }`}
                          onClick={() =>
                            onChangeClip({
                              chromaKey: { ...chromaKey, color: "#0000ff" },
                            })
                          }
                        >
                          Azul
                        </button>
                      </div>
                      <label className="field-row">
                        <span>Color clave</span>
                        <input
                          type="color"
                          value={chromaKey.color}
                          onChange={(event) =>
                            onChangeClip({
                              chromaKey: {
                                ...chromaKey,
                                color: event.target.value,
                              },
                            })
                          }
                        />
                      </label>
                      <label className="field-row">
                        <span>Similitud</span>
                        <span className="field-range">
                          <input
                            type="range"
                            min={1}
                            max={100}
                            step={1}
                            value={Math.round(chromaKey.similarity * 100)}
                            onChange={(event) =>
                              onChangeClip({
                                chromaKey: {
                                  ...chromaKey,
                                  similarity:
                                    Number(event.target.value) / 100,
                                },
                              })
                            }
                          />
                          <em>{Math.round(chromaKey.similarity * 100)}%</em>
                        </span>
                      </label>
                      <label className="field-row">
                        <span>Suavizado</span>
                        <span className="field-range">
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={Math.round(chromaKey.blend * 100)}
                            onChange={(event) =>
                              onChangeClip({
                                chromaKey: {
                                  ...chromaKey,
                                  blend: Number(event.target.value) / 100,
                                },
                              })
                            }
                          />
                          <em>{Math.round(chromaKey.blend * 100)}%</em>
                        </span>
                      </label>
                      <label className="field-row">
                        <span>Despill</span>
                        <span className="field-range">
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={Math.round(chromaKey.spill * 100)}
                            onChange={(event) =>
                              onChangeClip({
                                chromaKey: {
                                  ...chromaKey,
                                  spill: Number(event.target.value) / 100,
                                },
                              })
                            }
                          />
                          <em>{Math.round(chromaKey.spill * 100)}%</em>
                        </span>
                      </label>
                    </>
                  )}
                  <div className="field-note">
                    {chromaKey.auto
                      ? "El modo automático usa backgroundkey de FFmpeg para quitar un fondo estático; la vista previa no lo aplica. Para fondos con movimiento o cámara en mano usa croma o una máscara de seguimiento."
                      : "El chroma key se procesa en la vista previa y con chromakey/despill al exportar."}
                  </div>
                </InspectorSection>
              )}

              {base && asset?.kind === "video" && (
                <InspectorSection
                  id="autoreframe"
                  title="Auto-reframe"
                  layout={clipLayout}
                >
                  <div className="inspector-info-box">
                    <span>
                      Sigue al sujeto del clip con análisis local de piel,
                      bordes y movimiento. Para exportar <strong>9:16</strong>,
                      cambia primero el lienzo a vertical (1080×1920); el
                      auto-reframe llenará el lienzo y paneó para seguir al
                      sujeto. Después puedes corregir keyframes a mano o
                      activar <strong>Guías</strong> en la vista previa.
                    </span>
                  </div>
                  <div className="inspector-button-row">
                    <button
                      type="button"
                      className="secondary-button compact"
                      disabled={reframeBusy}
                      onClick={() => void runAutoReframe()}
                    >
                      {reframeBusy
                        ? "Analizando…"
                        : "Reencuadrar y seguir sujeto"}
                    </button>
                    <button
                      type="button"
                      className="secondary-button compact"
                      onClick={() =>
                        onChangeClip({
                          transformKeyframes: [],
                          transform: {
                            x: 0,
                            y: 0,
                            width: 1,
                            height: 1,
                            opacity: 1,
                          },
                          fit: "fill",
                        })
                      }
                    >
                      Restablecer encuadre
                    </button>
                  </div>
                  <div className="field-note">
                    El análisis se guarda en caché por archivo y rango. El
                    resultado es editable como cualquier keyframe.
                  </div>
                </InspectorSection>
              )}

              {asset?.kind === "video" && onRestoreFaces && (
                <InspectorSection
                  id="facerestore"
                  title="Restaurar caras (experimental)"
                  layout={clipLayout}
                >
                  <div className="inspector-info-box">
                    <span>
                      Detecta rostros y aplica una mejora local de detalle y
                      contraste. Es experimental: no inventa identidades, pero
                      puede suavizar la piel o cambiar el aspecto de caras
                      pequeñas. Se procesa el video completo del clip y tarda.
                    </span>
                  </div>
                  <div className="inspector-button-row">
                    <button
                      type="button"
                      className="secondary-button compact"
                      disabled={faceBusy || locked}
                      onClick={async () => {
                        setFaceBusy(true);
                        try {
                          await onRestoreFaces();
                        } finally {
                          setFaceBusy(false);
                        }
                      }}
                    >
                      {faceBusy ? "Mejorando…" : "Mejorar caras"}
                    </button>
                  </div>
                </InspectorSection>
              )}

              {asset?.kind === "video" && (
                <InspectorSection
                  id="stabilization"
                  title="Estabilización de imagen"
                  layout={clipLayout}
                >
                  <StabilizationControls
                    value={clip.stabilization ?? defaultStabilization()}
                    onChange={(stabilization) =>
                      onChangeClip({ stabilization })
                    }
                    catalog={catalog}
                    disabled={locked}
                    showAdvanced={advanced}
                    analyzeRequest={{
                      path: asset.path,
                      startSec: clip.trimStartSec,
                      durationSec: Math.max(0.01, sourceSpan),
                    }}
                  />
                </InspectorSection>
              )}
              </>
              )}
            </>
          )}

          {effectiveTab === "tracking" && (
            <TrackingPanel
              clip={clip}
              assets={project.assets}
              sourceTime={clipLocalTime(clip, currentTime)}
              playheadInside={isClipActive(clip, currentTime)}
              controls={tracking}
              onAutoDetect={onAutoDetectPrivacy}
            />
          )}

          {effectiveTab === "audio" && hasClipAudio && asset && (
            <div className="inspector-section">
              <div className="inspector-section-title">Nivelación de voz</div>
              <VoiceLevelControls
                fx={clip.audioFx}
                onChange={(audioFx) => onChangeClip({ audioFx })}
                path={asset.path}
                startSec={clip.trimStartSec}
                durationSec={sourceSpan}
              />
            </div>
          )}

          {effectiveTab === "audio" && hasClipAudio && (
            <div className="inspector-section">
              <div className="inspector-section-title">Audio del clip</div>
              <label className="field-check">
                <input
                  type="checkbox"
                  checked={clip.muted}
                  onChange={(event) =>
                    onChangeClip({ muted: event.target.checked })
                  }
                />
                <span>Silenciar este clip</span>
              </label>
              <label className="field-row">
                <span>Volumen</span>
                <span className="field-range">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(
                      Math.max(0, Math.min(1, clip.volume)) * 100,
                    )}
                    onChange={(event) =>
                      onChangeClip({
                        volume: Number(event.target.value) / 100,
                      })
                    }
                  />
                  <em>
                    {Math.round(Math.max(0, Math.min(1, clip.volume)) * 100)}%
                  </em>
                </span>
              </label>
              <label className="field-row">
                <span>Fundido de entrada</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, clipLength - audioFadeOut)}
                    step={0.1}
                    value={round(audioFadeIn, 2)}
                    onChange={(event) =>
                      onChangeClip({
                        audioFadeInSec: Math.max(
                          0,
                          Math.min(
                            Number(event.target.value) || 0,
                            clipLength - audioFadeOut,
                          ),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <label className="field-row">
                <span>Fundido de salida</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, clipLength - audioFadeIn)}
                    step={0.1}
                    value={round(audioFadeOut, 2)}
                    onChange={(event) =>
                      onChangeClip({
                        audioFadeOutSec: Math.max(
                          0,
                          Math.min(
                            Number(event.target.value) || 0,
                            clipLength - audioFadeIn,
                          ),
                        ),
                      })
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <div className="field-note">
                Arrastra las esquinas inferiores del clip para ajustar los
                fundidos. El volumen conserva el nivel base del clip.
              </div>
              {advanced ? (
                <VolumeKeyframeEditor
                  duration={clipLength}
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
          )}

          {effectiveTab === "fx" && hasClipAudio && asset && (
            <>
              <div className="inspector-section">
                <div className="inspector-section-title">Efectos de audio</div>
                <AudioFxControls
                  fx={clip.audioFx}
                  onChange={(audioFx) => onChangeClip({ audioFx })}
                />
              </div>
              <div className="inspector-section">
                <div className="inspector-section-title">
                  Nivel y comparación
                </div>
                <AudioLevelTools
                  path={asset.path}
                  startSec={clip.trimStartSec}
                  durationSec={sourceSpan}
                  fx={clip.audioFx}
                />
              </div>
            </>
          )}
          {effectiveTab === "color" && asset && (
            <ColorPanel
              project={project}
              clip={clip}
              asset={asset}
              onChangeClip={onChangeClip}
              onChangeColorLooks={onChangeColorLooks}
              onApplyToAll={onApplyColorToAll}
              libraryRoot={libraryRoot ?? null}
              onSavePathToLibrary={onSavePathToLibrary}
              onToast={onToast}
            />
          )}
        </fieldset>
      </div>

      <div className="editor-inspector-footer">
        <div className="inspector-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={onPlayClip}
          >
            <IconPlay size={14} /> Reproducir desde el clip
          </button>
          <button
            type="button"
            className="secondary-button is-danger"
            onClick={onRemoveClip}
            disabled={locked}
          >
            <IconTrash size={14} /> Quitar
          </button>
        </div>
      </div>
    </section>
  );
}

function PercentField({
  label,
  value,
  min = 0,
  max = 400,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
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
          onChange={(event) => onChange((Number(event.target.value) || 0) / 100)}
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

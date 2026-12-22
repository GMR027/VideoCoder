import { useEffect, useState } from "react";
import { AudioFxControls } from "../editor/AudioFxControls";
import { VoiceLevelControls } from "../editor/VoiceLevelControls";
import {
  IconLoader,
  IconMusic,
  IconPlus,
  IconScissors,
  IconTrash,
  IconVolume,
  IconVolumeOff,
} from "../components/Icons";
import { formatTimecode } from "../lib/format";
import { StudioDuckingControls } from "./StudioDuckingControls";
import {
  STUDIO_MAX_LOUDNESS,
  STUDIO_MAX_VOLUME,
  STUDIO_MIN_LOUDNESS,
  STUDIO_MAX_TRUE_PEAK,
  STUDIO_MIN_TRUE_PEAK,
  formatGainDb,
  studioClipDuration,
} from "./project";
import type {
  AudioLoudness,
  StudioAsset,
  StudioClip,
  StudioMaster,
  StudioProject,
  StudioTrack,
} from "./types";

type Props = {
  project: StudioProject;
  activeTrackId: string;
  clip: StudioClip | null;
  asset: StudioAsset | null;
  track: StudioTrack | null;
  loudness: AudioLoudness | null;
  measuring: boolean;
  canSplit: boolean;
  onPlayClip: () => void;
  onChangeClip: (patch: Partial<StudioClip>) => void;
  onChangeClipLive: (patch: Partial<StudioClip>) => void;
  onSnapshot: () => void;
  onRemoveClip: () => void;
  onSplitAtCursor: () => void;
  onTrimClip: () => void;
  onMoveClipToNewTrack: () => void;
  onChangeTrack: (
    trackId: string,
    patch: Partial<StudioTrack>,
    live?: boolean,
  ) => void;
  onRenameTrack: (trackId: string, name: string) => void;
  onAddTrack: () => void;
  onRemoveTrack: (trackId: string) => void;
  onChangeProject: (patch: Partial<StudioProject>) => void;
  onChangeMaster: (patch: Partial<StudioMaster>, live?: boolean) => void;
  onMeasureLoudness: () => void;
  onOpenLevelDialog: (clipId?: string | null) => void;
  onOpenSilences: (
    clipId: string | null,
    trackId: string,
    initialScope: "clip" | "track",
  ) => void;
};

type SliderRowProps = {
  label: string;
  valueLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  onBegin?: () => void;
  onChange: (value: number) => void;
};

function SliderRow({
  label,
  valueLabel,
  min,
  max,
  step,
  value,
  disabled,
  onBegin,
  onChange,
}: SliderRowProps) {
  return (
    <label className={`studio-slider-row ${disabled ? "is-disabled" : ""}`}>
      <span className="studio-slider-head">
        <span>{label}</span>
        <strong>{valueLabel}</strong>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        disabled={disabled}
        onPointerDown={onBegin}
        onKeyDown={(event) => {
          if (
            onBegin &&
            (event.key === "ArrowLeft" ||
              event.key === "ArrowRight" ||
              event.key === "ArrowUp" ||
              event.key === "ArrowDown" ||
              event.key === "Home" ||
              event.key === "End")
          ) {
            onBegin();
          }
        }}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

function TrackNameInput({
  name,
  onCommit,
}: {
  name: string;
  onCommit: (name: string) => void;
}) {
  const [draft, setDraft] = useState(name);
  useEffect(() => {
    setDraft(name);
  }, [name]);
  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== name) {
      onCommit(trimmed);
    } else if (!trimmed) {
      setDraft(name);
    }
  };
  return (
    <input
      className="studio-track-name"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          setDraft(name);
          event.currentTarget.blur();
        }
      }}
      aria-label="Nombre de la pista"
    />
  );
}

export function StudioInspector({
  project,
  activeTrackId,
  clip,
  asset,
  track,
  loudness,
  measuring,
  canSplit,
  onPlayClip,
  onChangeClip,
  onChangeClipLive,
  onSnapshot,
  onRemoveClip,
  onSplitAtCursor,
  onTrimClip,
  onMoveClipToNewTrack,
  onChangeTrack,
  onRenameTrack,
  onAddTrack,
  onRemoveTrack,
  onChangeProject,
  onChangeMaster,
  onMeasureLoudness,
  onOpenLevelDialog,
  onOpenSilences,
}: Props) {
  const hasVoiceTrack = project.tracks.some(
    (entry) =>
      entry.role === "voz" &&
      project.clips.some(
        (item) => item.trackId === entry.id && !item.muted,
      ),
  );
  if (clip && asset && track) {
    const duration = studioClipDuration(clip);
    const sourceDuration = Math.max(0, clip.trimEndSec - clip.trimStartSec);
    const assetDuration =
      asset.durationSec > 0 ? asset.durationSec : clip.trimEndSec;
    const minSourceSpan = Math.max(0.05, 0.05 * clip.speed);
    const maxTrimStart = Math.max(0, clip.trimEndSec - minSourceSpan);
    const maxTrimEnd = Math.max(clip.trimStartSec + minSourceSpan, assetDuration);
    const maxFadeIn = Math.max(0, duration - clip.fadeOutSec);
    const maxFadeOut = Math.max(0, duration - clip.fadeInSec);
    const round2 = (value: number) => Math.round(value * 100) / 100;
    const updateTrimStart = (raw: number) => {
      const next = Math.min(maxTrimStart, Math.max(0, raw));
      const delta = next - clip.trimStartSec;
      onChangeClip({
        trimStartSec: next,
        startSec: Math.max(0, round2(clip.startSec + delta / clip.speed)),
      });
    };
    const updateTrimEnd = (raw: number) => {
      const next = Math.max(
        clip.trimStartSec + minSourceSpan,
        Math.min(maxTrimEnd, raw),
      );
      onChangeClip({ trimEndSec: next });
    };
    return (
      <section className="editor-panel editor-inspector">
        <div className="editor-panel-head">
          <div>
            <h2>Ajustes del clip</h2>
            <span className="editor-head-hint">
              {track.name} · {formatTimecode(duration, 2)}
            </span>
          </div>
          <span className="track-chip track-chip-audio">Clip</span>
        </div>

        <div className="editor-inspector-body studio-inspector-body">
          <div className="inspector-clip-header">
            <div className="inspector-clip-title" title={asset.path}>
              <IconMusic size={13} /> {asset.name}
            </div>
            <div className="inspector-clip-meta">
              {asset.source === "video" ? "Audio de video · " : ""}
              {formatTimecode(asset.durationSec, 0)}
              {asset.codec ? ` · ${asset.codec}` : ""}
              {asset.sampleRate
                ? ` · ${(asset.sampleRate / 1000).toFixed(1)} kHz`
                : ""}
              {asset.channels ? ` · ${asset.channels} canales` : ""}
            </div>
          </div>

          <div className="studio-inspector-actions">
            <button
              type="button"
              className="secondary-button compact"
              onClick={onPlayClip}
              title="Reproducir el clip seleccionado"
            >
              <IconVolume size={13} /> Reproducir
            </button>
            <button
              type="button"
              className="secondary-button compact"
              onClick={onSplitAtCursor}
              disabled={!canSplit}
              title="Dividir en el cursor (S)"
            >
              <IconScissors size={13} /> Dividir
            </button>
            <button
              type="button"
              className="secondary-button compact studio-danger-outline"
              onClick={onRemoveClip}
              title="Eliminar clip (Supr)"
            >
              <IconTrash size={13} /> Eliminar
            </button>
          </div>

          <section className="inspector-section">
            <div className="inspector-section-head">
              <div className="inspector-section-heading">
                <h3 className="inspector-section-title">Recorte de audio</h3>
              </div>
            </div>
            <div className="inspector-section-body studio-controls">
              <label className="field-row">
                <span>Desde</span>
                <span className="field-with-unit">
                  <input
                    type="number"
                    min={0}
                    max={round2(maxTrimStart)}
                    step={0.01}
                    value={round2(clip.trimStartSec)}
                    onChange={(event) =>
                      updateTrimStart(Number(event.target.value) || 0)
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
                    min={round2(clip.trimStartSec + minSourceSpan)}
                    max={round2(maxTrimEnd)}
                    step={0.01}
                    value={round2(clip.trimEndSec)}
                    onChange={(event) =>
                      updateTrimEnd(Number(event.target.value) || 0)
                    }
                  />
                  <em>s</em>
                </span>
              </label>
              <div className="field-note">
                Fuente: {formatTimecode(assetDuration, 1)} · recorte:{" "}
                {formatTimecode(sourceDuration, 1)} · en la pista:{" "}
                {formatTimecode(duration, 1)}
              </div>
              <button
                type="button"
                className="secondary-button compact studio-full-button"
                onClick={onTrimClip}
                title="Abrir el recorte con forma de onda y vista previa"
              >
                <IconScissors size={13} /> Recortar con vista previa
              </button>
              <button
                type="button"
                className="secondary-button compact studio-full-button"
                onClick={() => onOpenSilences(clip.id, track.id, "clip")}
                title="Detectar pausas y recortarlas en este clip"
              >
                <IconScissors size={13} /> Quitar silencios…
              </button>
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-section-head">
              <div className="inspector-section-heading">
                <h3 className="inspector-section-title">Fundido de audio</h3>
              </div>
            </div>
            <div className="inspector-section-body studio-controls">
              <SliderRow
                label="Fundido de entrada"
                valueLabel={`${clip.fadeInSec.toFixed(2)} s`}
                min={0}
                max={maxFadeIn}
                step={0.05}
                value={Math.min(clip.fadeInSec, maxFadeIn)}
                onBegin={onSnapshot}
                onChange={(value) => onChangeClipLive({ fadeInSec: value })}
              />
              <SliderRow
                label="Fundido de salida"
                valueLabel={`${clip.fadeOutSec.toFixed(2)} s`}
                min={0}
                max={maxFadeOut}
                step={0.05}
                value={Math.min(clip.fadeOutSec, maxFadeOut)}
                onBegin={onSnapshot}
                onChange={(value) => onChangeClipLive({ fadeOutSec: value })}
              />
              <div className="field-note">
                También puedes arrastrar las esquinas superiores del clip en la
                línea de tiempo para ajustar los fundidos.
              </div>
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-section-head">
              <div className="inspector-section-heading">
                <h3 className="inspector-section-title">Nivel y velocidad</h3>
              </div>
            </div>
            <div className="inspector-section-body studio-controls">
              <SliderRow
                label="Volumen del clip"
                valueLabel={`${Math.round(clip.volume * 100)} % · ${formatGainDb(clip.volume)}`}
                min={0}
                max={STUDIO_MAX_VOLUME}
                step={0.01}
                value={clip.volume}
                onBegin={onSnapshot}
                onChange={(value) => onChangeClipLive({ volume: value })}
              />
              <SliderRow
                label="Velocidad"
                valueLabel={`${clip.speed.toFixed(2)}×`}
                min={0.25}
                max={4}
                step={0.05}
                value={clip.speed}
                onBegin={onSnapshot}
                onChange={(value) => onChangeClipLive({ speed: value })}
              />
              <button
                type="button"
                className={`secondary-button compact studio-full-button ${
                  clip.muted ? "is-active" : ""
                }`}
                onClick={() => onChangeClip({ muted: !clip.muted })}
              >
                {clip.muted ? (
                  <IconVolumeOff size={13} />
                ) : (
                  <IconVolume size={13} />
                )}
                {clip.muted ? "Reactivar clip" : "Silenciar clip"}
              </button>
              <button
                type="button"
                className="secondary-button compact studio-full-button"
                onClick={() => onOpenLevelDialog(clip.id)}
                title="Medir este clip y otros para igualar su loudness"
              >
                <IconVolume size={13} /> Igualar niveles…
              </button>
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-section-head">
              <div className="inspector-section-heading">
                <h3 className="inspector-section-title">Efectos</h3>
              </div>
            </div>
            <div className="inspector-section-body">
              <AudioFxControls
                fx={clip.fx}
                onChange={(fx) => onChangeClip({ fx })}
                hideNote
              />
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-section-head">
              <div className="inspector-section-heading">
                <h3 className="inspector-section-title">Nivelación de audio</h3>
              </div>
            </div>
            <div className="inspector-section-body studio-controls">
              <VoiceLevelControls
                fx={clip.fx}
                onChange={(fx) => onChangeClip({ fx })}
                path={asset.path}
                startSec={clip.trimStartSec}
                durationSec={sourceDuration}
                hideNote
              />
              <div className="field-note">
                Equilibra las diferencias de volumen entre frases y también
                nivela la música o el ambiente del clip. Se aplica a la
                reproducción y a la exportación.
              </div>
            </div>
          </section>

          <section className="inspector-section">
            <div className="inspector-section-head">
              <div className="inspector-section-heading">
                <h3 className="inspector-section-title">Pista</h3>
                <span className="inspector-section-hint">{track.name}</span>
              </div>
            </div>
            <div className="inspector-section-body studio-controls">
              <label className="field-row">
                <span>Pista del clip</span>
                <select
                  className="studio-track-select"
                  value={track.id}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (next === "__new__") {
                      onMoveClipToNewTrack();
                      return;
                    }
                    if (next !== track.id) {
                      onChangeClip({ trackId: next });
                    }
                  }}
                  title="Mover el clip a otra pista"
                >
                  {project.tracks.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                      {entry.muted ? " (silenciada)" : ""}
                      {entry.solo ? " · solo" : ""}
                    </option>
                  ))}
                  <option value="__new__">+ Nueva pista de audio</option>
                </select>
              </label>
              <SliderRow
                label="Volumen de la pista"
                valueLabel={`${Math.round(track.volume * 100)} % · ${formatGainDb(track.volume)}`}
                min={0}
                max={STUDIO_MAX_VOLUME}
                step={0.01}
                value={track.volume}
                onBegin={onSnapshot}
                onChange={(value) => onChangeTrack(track.id, { volume: value }, true)}
              />
              <div className="studio-toggle-row">
                <button
                  type="button"
                  className={`secondary-button compact ${track.muted ? "is-active" : ""}`}
                  onClick={() => onChangeTrack(track.id, { muted: !track.muted })}
                >
                  {track.muted ? "Reactivar pista" : "Silenciar pista"}
                </button>
                <button
                  type="button"
                  className={`secondary-button compact ${track.solo ? "is-active" : ""}`}
                  onClick={() => onChangeTrack(track.id, { solo: !track.solo })}
                  title="Escuchar solo esta pista al exportar y reproducir"
                >
                  Solo
                </button>
              </div>
              <StudioDuckingControls
                track={track}
                hasVoiceTrack={hasVoiceTrack}
                onChange={(patch) => onChangeTrack(track.id, patch)}
                onChangeLive={(patch) => onChangeTrack(track.id, patch, true)}
                onSnapshot={onSnapshot}
              />
            </div>
          </section>
        </div>
      </section>
    );
  }

  const activeTrackForTools =
    project.tracks.find((entry) => entry.id === activeTrackId) ??
    project.tracks[0];
  const activeTrackClipCount = activeTrackForTools
    ? project.clips.filter(
        (item) => item.trackId === activeTrackForTools.id && !item.muted,
      ).length
    : 0;
  return (
    <section className="editor-panel editor-inspector">
      <div className="editor-panel-head">
        <div>
          <h2>Ajustes y herramientas</h2>
          <span className="editor-head-hint">
            {formatTimecode(
              project.clips.reduce((longest, entry) => {
                const end =
                  entry.startSec +
                  studioClipDuration(entry);
                return Math.max(longest, end);
              }, 0),
              2,
            )}{" "}
            · {project.clips.length}{" "}
            {project.clips.length === 1 ? "clip" : "clips"}
          </span>
        </div>
        <span className="track-chip">Master</span>
      </div>

      <div className="editor-inspector-body studio-inspector-body">
        <section className="inspector-section">
          <div className="inspector-section-head">
            <div className="inspector-section-heading">
              <h3 className="inspector-section-title">Mezcla y máster</h3>
            </div>
          </div>
          <div className="inspector-section-body studio-controls">
            <div className="studio-field">
              <span className="studio-field-label">Frecuencia de muestreo</span>
              <div className="segmented studio-sample-rate">
                {[44100, 48000].map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    className={project.sampleRate === rate ? "is-active" : ""}
                    onClick={() => onChangeProject({ sampleRate: rate })}
                  >
                    {(rate / 1000).toFixed(1)} kHz
                  </button>
                ))}
              </div>
            </div>

            <label className="studio-check">
              <input
                type="checkbox"
                checked={project.master.normalizeLoudness}
                onChange={(event) =>
                  onChangeMaster({ normalizeLoudness: event.target.checked })
                }
              />
              <span>Normalizar loudness al exportar</span>
            </label>

            <SliderRow
              label="Objetivo de loudness"
              valueLabel={`${project.master.targetLufs.toFixed(1)} LUFS`}
              min={STUDIO_MIN_LOUDNESS}
              max={STUDIO_MAX_LOUDNESS}
              step={0.5}
              value={project.master.targetLufs}
              disabled={!project.master.normalizeLoudness}
              onBegin={onSnapshot}
              onChange={(value) => onChangeMaster({ targetLufs: value }, true)}
            />
            <SliderRow
              label="Pico real máximo"
              valueLabel={`${project.master.truePeakDbtp.toFixed(1)} dBTP`}
              min={STUDIO_MIN_TRUE_PEAK}
              max={STUDIO_MAX_TRUE_PEAK}
              step={0.1}
              value={project.master.truePeakDbtp}
              disabled={!project.master.normalizeLoudness}
              onBegin={onSnapshot}
              onChange={(value) => onChangeMaster({ truePeakDbtp: value }, true)}
            />

            <button
              type="button"
              className="secondary-button compact studio-full-button"
              onClick={onMeasureLoudness}
              disabled={measuring || project.clips.length === 0}
              title="Mide el loudness integrado, el pico real y el rango de la mezcla actual"
            >
              {measuring ? (
                <IconLoader size={13} className="spin" />
              ) : (
                <IconVolume size={13} />
              )}
              {measuring ? "Midiendo mezcla…" : "Medir loudness"}
            </button>

            {loudness && (
              <div className="studio-loudness-grid">
                <div>
                  <span>Integrado</span>
                  <strong>{loudness.integratedLufs.toFixed(1)} LUFS</strong>
                </div>
                <div>
                  <span>Pico real</span>
                  <strong>{loudness.truePeakDbtp.toFixed(1)} dBTP</strong>
                </div>
                <div>
                  <span>Rango (LRA)</span>
                  <strong>{loudness.lraLu.toFixed(1)} LU</strong>
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="inspector-section">
          <div className="inspector-section-head">
            <div className="inspector-section-heading">
              <h3 className="inspector-section-title">Voz y pódcast</h3>
            </div>
          </div>
          <div className="inspector-section-body studio-controls">
            <button
              type="button"
              className="secondary-button compact studio-full-button"
              onClick={() => onOpenLevelDialog(null)}
              disabled={project.clips.length === 0}
              title="Mide los clips y ajusta su volumen a un objetivo común de loudness"
            >
              <IconVolume size={13} /> Igualar niveles…
            </button>
            <button
              type="button"
              className="secondary-button compact studio-full-button"
              onClick={() => {
                if (activeTrackForTools) {
                  onOpenSilences(null, activeTrackForTools.id, "track");
                }
              }}
              disabled={activeTrackClipCount === 0}
              title={
                activeTrackForTools
                  ? `Detectar y quitar silencios en ${activeTrackForTools.name}`
                  : "Añade clips a una pista para quitar silencios"
              }
            >
              <IconScissors size={13} /> Quitar silencios de la pista…
            </button>
            <div className="field-note">
              Marca una pista como <strong>Voz</strong> y activa el
              auto-ducking en la música para que baje sola cuando hable.
            </div>
          </div>
        </section>

        <section className="inspector-section">
          <div className="inspector-section-head">
            <div className="inspector-section-heading">
              <h3 className="inspector-section-title">Pistas</h3>
              <span className="inspector-section-hint">
                {project.tracks.length}
              </span>
            </div>
            <button
              type="button"
              className="icon-button mini"
              onClick={onAddTrack}
              title="Añadir pista"
              aria-label="Añadir pista"
            >
              <IconPlus size={14} />
            </button>
          </div>
          <div className="inspector-section-body studio-track-list">
            {project.tracks.map((entry) => {
              const count = project.clips.filter(
                (item) => item.trackId === entry.id,
              ).length;
              return (
                <div
                  key={entry.id}
                  className={`studio-track-card ${entry.muted ? "is-muted" : ""}`}
                >
                  <div className="studio-track-card-head">
                    <TrackNameInput
                      name={entry.name}
                      onCommit={(name) => onRenameTrack(entry.id, name)}
                    />
                    <button
                      type="button"
                      className="icon-button mini"
                      onClick={() => onRemoveTrack(entry.id)}
                      disabled={project.tracks.length <= 1}
                      title={
                        project.tracks.length <= 1
                          ? "Debe quedar al menos una pista"
                          : "Eliminar pista"
                      }
                      aria-label="Eliminar pista"
                    >
                      <IconTrash size={13} />
                    </button>
                  </div>
                  <div className="studio-track-card-body">
                    <button
                      type="button"
                      className={`secondary-button compact ${entry.muted ? "is-active" : ""}`}
                      onClick={() =>
                        onChangeTrack(entry.id, { muted: !entry.muted })
                      }
                      title="Silenciar pista"
                    >
                      {entry.muted ? "Silenciada" : "Silenciar"}
                    </button>
                    <button
                      type="button"
                      className={`secondary-button compact ${entry.solo ? "is-active" : ""}`}
                      onClick={() =>
                        onChangeTrack(entry.id, { solo: !entry.solo })
                      }
                      title="Solo"
                    >
                      Solo
                    </button>
                    <span className="studio-track-count">
                      {count} {count === 1 ? "clip" : "clips"}
                    </span>
                  </div>
                  <SliderRow
                    label="Volumen"
                    valueLabel={`${Math.round(entry.volume * 100)} % · ${formatGainDb(entry.volume)}`}
                    min={0}
                    max={STUDIO_MAX_VOLUME}
                    step={0.01}
                    value={entry.volume}
                    onBegin={onSnapshot}
                    onChange={(value) =>
                      onChangeTrack(entry.id, { volume: value }, true)
                    }
                  />
                  <StudioDuckingControls
                    track={entry}
                    hasVoiceTrack={hasVoiceTrack}
                    onChange={(patch) => onChangeTrack(entry.id, patch)}
                    onChangeLive={(patch) =>
                      onChangeTrack(entry.id, patch, true)
                    }
                    onSnapshot={onSnapshot}
                  />
                </div>
              );
            })}
            <button
              type="button"
              className="secondary-button compact studio-full-button"
              onClick={onAddTrack}
            >
              <IconPlus size={13} /> Añadir pista
            </button>
          </div>
        </section>

        <section className="inspector-section">
          <div className="inspector-section-head">
            <div className="inspector-section-heading">
              <h3 className="inspector-section-title">Atajos</h3>
            </div>
          </div>
          <div className="inspector-section-body studio-shortcuts">
            <div>
              <kbd>Espacio</kbd> Reproducir / pausar
            </div>
            <div>
              <kbd>S</kbd> Dividir en el cursor
            </div>
            <div>
              <kbd>Supr</kbd> Eliminar clip seleccionado
            </div>
            <div>
              <kbd>Ctrl</kbd> + <kbd>Z</kbd> Deshacer
            </div>
            <div>
              <kbd>Inicio</kbd> Volver al inicio
            </div>
            <div>
              <kbd>Arrastrar</kbd> Clip en horizontal (tiempo) o vertical
              (otra pista)
            </div>
            <div>
              <kbd>Ctrl</kbd> + <kbd>Rueda</kbd> Zoom en la línea de tiempo
            </div>
            <div>
              <kbd>Botón central</kbd> Arrastrar para mover la línea de tiempo
            </div>
          </div>
        </section>
      </div>
    </section>
  );
}

import type { DonePayload, EncodeProgress, Preset } from "../types";
import type {
  EditorExportFill,
  EditorExportQuality,
  EditorOutputFormat,
  EditorProject,
  EditorTonemap,
  EditorTonemapAlgorithm,
} from "./types";
import { projectDuration } from "./project";
import {
  AUDIO_BITRATES,
  AUDIO_CODECS_BY_CONTAINER,
  AUDIO_CODEC_LABELS,
  EXPORT_CONTAINERS,
  VIDEO_CODECS_BY_CONTAINER,
  VIDEO_CODEC_LABELS,
  normalizeOutputFormat,
  outputExtension,
  outputFormatDetails,
  outputFormatLabel,
  supportsTenBit,
} from "./exportFormat";
import {
  fileName,
  formatBytes,
  formatDuration,
  formatTimecode,
  platformColor,
} from "../lib/format";
import {
  IconCheckCircle,
  IconFolder,
  IconPlay,
  IconSpark,
  IconWarning,
  IconX,
} from "../components/Icons";

type Props = {
  project: EditorProject;
  outputDir: string;
  appBusy: boolean;
  exporting: boolean;
  progress: EncodeProgress | null;
  result: DonePayload | null;
  error: string | null;
  quality: EditorExportQuality;
  onQualityChange: (quality: EditorExportQuality) => void;
  presets: Preset[];
  targetId: string;
  onTargetChange: (targetId: string) => void;
  fill: EditorExportFill;
  onFillChange: (fill: EditorExportFill) => void;
  format: EditorOutputFormat;
  onFormatChange: (format: EditorOutputFormat) => void;
  normalizeAudio: boolean;
  onNormalizeAudioChange: (value: boolean) => void;
  extraAudioTrackIds: string[];
  onExtraAudioTrackIdsChange: (ids: string[]) => void;
  targetLufs: number;
  onTargetLufsChange: (value: number) => void;
  truePeakDbtp: number;
  onTruePeakChange: (value: number) => void;
  tonemap: EditorTonemap;
  onTonemapChange: (value: EditorTonemap) => void;
  range: { startSec: number; endSec: number } | null;
  useRange: boolean;
  onUseRangeChange: (value: boolean) => void;
  onStart: () => void;
  onCancel: () => void;
  onClose: () => void;
  onOpenFolder: (path: string) => void;
  onPreview: (path: string) => void;
  encoderLabel: string;
  queuedExports: number;
};

const QUALITY_OPTIONS: Array<{
  value: EditorExportQuality;
  label: string;
  description: string;
}> = [
  {
    value: "ultra",
    label: "Nitidez máxima",
    description: "CRF 16 · más detalle y archivo más grande",
  },
  {
    value: "high",
    label: "Alta",
    description: "CRF 18 · equilibrio recomendado",
  },
  {
    value: "balanced",
    label: "Equilibrada",
    description: "CRF 20 · archivo más ligero",
  },
];

export function EditorExportDialog({
  project,
  outputDir,
  appBusy,
  exporting,
  progress,
  result,
  error,
  quality,
  onQualityChange,
  presets,
  targetId,
  onTargetChange,
  fill,
  onFillChange,
  format,
  onFormatChange,
  normalizeAudio,
  onNormalizeAudioChange,
  extraAudioTrackIds,
  onExtraAudioTrackIdsChange,
  targetLufs,
  onTargetLufsChange,
  truePeakDbtp,
  onTruePeakChange,
  tonemap,
  onTonemapChange,
  range,
  useRange,
  onUseRangeChange,
  onStart,
  onCancel,
  onClose,
  onOpenFolder,
  onPreview,
  encoderLabel,
  queuedExports,
}: Props) {
  const chapters = project.chapters ?? [];
  const subtitles = project.subtitles ?? [];
  const fullDuration = projectDuration(project);
  const rangeDuration = range
    ? Math.max(0, range.endSec - range.startSec)
    : 0;
  const useMarkedRange = Boolean(range && useRange);
  const duration = useMarkedRange ? rangeDuration : fullDuration;
  const percent = Math.min(100, Math.max(0, progress?.percent ?? 0));
  const speed = progress?.speed ?? 0;
  const outTime = progress?.outTimeSec ?? 0;
  const remaining =
    speed > 0.01 ? Math.max(0, (duration - outTime) / speed) : null;
  const hasHdr = project.assets.some((asset) => asset.isHdr);
  const hasAudio =
    project.audioClips.length > 0 ||
    project.clips.some(
      (clip) =>
        !clip.muted &&
        project.assets.some(
          (asset) => asset.id === clip.assetId && asset.hasAudio,
        ),
    );
  const canClose = !exporting;
  const selectedPreset =
    presets.find((preset) => preset.id === targetId) ?? null;
  const targetWidth = selectedPreset?.video.width ?? project.canvas.width;
  const targetHeight = selectedPreset?.video.height ?? project.canvas.height;
  const targetFps = selectedPreset
    ? Math.min(selectedPreset.video.fpsMax, project.canvas.fps)
    : project.canvas.fps;
  const targetAspect = targetWidth / targetHeight;
  const canvasAspect = project.canvas.width / project.canvas.height;
  const needsFraming =
    selectedPreset != null &&
    Math.abs(targetAspect - canvasAspect) > 0.005;
  const durationLimit = selectedPreset?.limits.maxDurationSec ?? null;
  const overDurationLimit =
    durationLimit != null && duration > durationLimit;
  const outputUpscales =
    selectedPreset != null &&
    (targetWidth > project.canvas.width ||
      targetHeight > project.canvas.height);
  const fpsCapped =
    selectedPreset != null &&
    selectedPreset.video.fpsMax > project.canvas.fps + 0.001;

  const extension = outputExtension(format);
  const formatLabel = outputFormatLabel(format);

  const close = () => {
    if (canClose) {
      onClose();
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          close();
        }
      }}
    >
      <div
        className="modal editor-export-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Exportar video"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <span className="modal-icon">
              <IconSpark size={18} />
            </span>
            <span className="modal-title">
              {result ? "Video exportado" : exporting ? "Exportando" : "Exportar video"}
            </span>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={close}
            disabled={!canClose}
            aria-label="Cerrar exportación"
          >
            <IconX size={17} />
          </button>
        </div>

        {result ? (
          <>
            <div className="editor-export-success">
              <span className="editor-export-success-icon">
                <IconCheckCircle size={34} />
              </span>
              <div>
                <strong>{fileName(result.outputPath)}</strong>
                <span>
                  {formatBytes(result.sizeBytes)} ·{" "}
                  {formatDuration(result.elapsedSec)}
                </span>
              </div>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => onPreview(result.outputPath)}
              >
                <IconPlay size={15} /> Ver
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => onOpenFolder(result.outputPath)}
              >
                <IconFolder size={15} /> Abrir carpeta
              </button>
              <button type="button" className="primary-button small" onClick={onClose}>
                Cerrar
              </button>
            </div>
            <div className="modal-foot">
              El archivo está listo. Súbelo tal cual o vuelve a editarlo en
              el Editor.
            </div>
          </>
        ) : exporting ? (
          <>
            <div className="progress-top editor-export-progress-top">
              <div className="progress-percent">
                {percent.toFixed(0)}
                <span>%</span>
              </div>
              <div className="progress-status">
                <div>Renderizando capas y audio</div>
                <div>
                  {remaining != null
                    ? `~${formatDuration(remaining)} restantes`
                    : "Calculando…"}
                </div>
              </div>
            </div>
            <div
              className="progress-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(percent)}
            >
              <div
                className={`progress-fill ${progress ? "" : "is-indeterminate"}`}
                style={{ width: progress ? `${percent}%` : "34%" }}
              />
            </div>
            <div className="progress-stats">
              <div className="progress-stat">
                <span className="progress-stat-label">Velocidad</span>
                <span className="progress-stat-value">
                  {speed > 0 ? `${speed.toFixed(2)}×` : "—"}
                </span>
              </div>
              <div className="progress-stat">
                <span className="progress-stat-label">Procesado</span>
                <span className="progress-stat-value">
                  {formatTimecode(outTime, 0)}
                </span>
              </div>
              <div className="progress-stat">
                <span className="progress-stat-label">Total</span>
                <span className="progress-stat-value">
                  {formatTimecode(duration, 0)}
                </span>
              </div>
            </div>
            <button type="button" className="cancel-button" onClick={onCancel}>
              <IconX size={15} /> Cancelar exportación
            </button>
            <div className="modal-foot">
              No cierres la ventana mientras se exporta. Puedes seguir editando
              al terminar.
            </div>
          </>
        ) : error ? (
          <>
            <div className="editor-export-error">
              <IconWarning size={22} />
              <div>
                <strong>No se pudo exportar</strong>
                <span>{error}</span>
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={onClose}>
                Cerrar
              </button>
              <button type="button" className="primary-button small" onClick={onStart}>
                Reintentar
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="editor-export-summary">
              <div>
                <span>Duración</span>
                <strong>{formatTimecode(duration, 1)}</strong>
              </div>
              <div>
                <span>Salida</span>
                <strong>
                  {targetWidth}×{targetHeight}
                </strong>
              </div>
              <div>
                <span>FPS</span>
                <strong>{targetFps}</strong>
              </div>
              <div>
                <span>Clips</span>
                <strong>{project.clips.length}</strong>
              </div>
            </div>

            {range && (
              <label className="field-check editor-export-range">
                <input
                  type="checkbox"
                  checked={useRange}
                  onChange={(event) =>
                    onUseRangeChange(event.target.checked)
                  }
                />
                <span>
                  Exportar solo el rango marcado I–O:{" "}
                  {formatTimecode(range.startSec, 1)} –{" "}
                  {formatTimecode(range.endSec, 1)} (
                  {formatTimecode(rangeDuration, 0)})
                </span>
              </label>
            )}

            {outputUpscales && (
              <div className="editor-export-warning">
                <IconWarning size={14} />
                <span>
                  El destino es mayor que el lienzo (
                  {project.canvas.width}×{project.canvas.height}). Se ampliará
                  y no ganará detalle. Para una salida real a{" "}
                  {targetWidth}×{targetHeight}, cambia el lienzo.
                </span>
              </div>
            )}
            {fpsCapped && (
              <div className="editor-export-warning">
                <IconWarning size={14} />
                <span>
                  El lienzo está a {project.canvas.fps} fps. La salida se
                  limitará a {targetFps} fps aunque el destino permita{" "}
                  {selectedPreset?.video.fpsMax} fps.
                </span>
              </div>
            )}

            <div className="field">
              <div className="field-label">Destino</div>
              <div className="editor-target-grid">
                <button
                  type="button"
                  className={`editor-target-card ${
                    targetId === "master" ? "is-selected" : ""
                  }`}
                  onClick={() => onTargetChange("master")}
                  aria-pressed={targetId === "master"}
                >
                  <span className="editor-target-top">
                    <span
                      className="editor-target-dot"
                      style={{ background: "var(--accent-2)" }}
                    />
                    <span>Máster</span>
                  </span>
                  <span className="editor-target-meta">
                    {project.canvas.width}×{project.canvas.height} · sin
                    conversión
                  </span>
                </button>
                {presets.map((preset) => {
                  const width = preset.video.width ?? project.canvas.width;
                  const height = preset.video.height ?? project.canvas.height;
                  const selected = preset.id === targetId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`editor-target-card ${
                        selected ? "is-selected" : ""
                      }`}
                      onClick={() => onTargetChange(preset.id)}
                      aria-pressed={selected}
                    >
                      <span className="editor-target-top">
                        <span
                          className="editor-target-dot"
                          style={{ background: platformColor(preset.platform) }}
                        />
                        <span>{preset.label}</span>
                      </span>
                      <span className="editor-target-meta">
                        {width}×{height}
                        {preset.limits.maxDurationSec
                          ? ` · máx. ${formatTimecode(
                              preset.limits.maxDurationSec,
                              0,
                            )}`
                          : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="field-note">
                El destino ajusta la resolución final del archivo de salida.
              </div>
            </div>

            <div className="field">
              <div className="field-label">Formato de salida</div>
              <div className="editor-export-format">
                <div className="editor-export-format-row">
                  <span>Contenedor</span>
                  <div className="segmented editor-fit-segmented">
                    {EXPORT_CONTAINERS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={
                          format.container === option.value ? "is-active" : ""
                        }
                        onClick={() =>
                          onFormatChange(
                            normalizeOutputFormat({
                              ...format,
                              container: option.value,
                            }),
                          )
                        }
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="editor-export-format-row">
                  <span>Vídeo</span>
                  <div className="segmented editor-fit-segmented">
                    {VIDEO_CODECS_BY_CONTAINER[format.container].map(
                      (codec) => (
                        <button
                          key={codec}
                          type="button"
                          className={
                            format.videoCodec === codec ? "is-active" : ""
                          }
                          onClick={() =>
                            onFormatChange(
                              normalizeOutputFormat({
                                ...format,
                                videoCodec: codec,
                              }),
                            )
                          }
                        >
                          {VIDEO_CODEC_LABELS[codec]}
                        </button>
                      ),
                    )}
                  </div>
                </div>
                {supportsTenBit(format.videoCodec) && (
                  <div className="editor-export-format-row">
                    <span>Profundidad</span>
                    <div className="segmented editor-fit-segmented">
                      {[false, true].map((tenBit) => (
                        <button
                          key={String(tenBit)}
                          type="button"
                          className={format.tenBit === tenBit ? "is-active" : ""}
                          title={
                            tenBit
                              ? "Degradados más limpios; codifica por CPU"
                              : undefined
                          }
                          onClick={() =>
                            onFormatChange(
                              normalizeOutputFormat({ ...format, tenBit }),
                            )
                          }
                        >
                          {tenBit ? "10 bits (CPU)" : "8 bits"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="editor-export-format-row">
                  <span>Audio</span>
                  <div className="segmented editor-fit-segmented">
                    {AUDIO_CODECS_BY_CONTAINER[format.container].map(
                      (codec) => (
                        <button
                          key={codec}
                          type="button"
                          className={
                            format.audioCodec === codec ? "is-active" : ""
                          }
                          onClick={() =>
                            onFormatChange(
                              normalizeOutputFormat({
                                ...format,
                                audioCodec: codec,
                              }),
                            )
                          }
                        >
                          {AUDIO_CODEC_LABELS[codec]}
                        </button>
                      ),
                    )}
                  </div>
                </div>
                <label className="field-row">
                  <span>Bitrate de audio</span>
                  <select
                    value={format.audioBitrateKbps ?? ""}
                    disabled={format.audioCodec === "flac"}
                    onChange={(event) =>
                      onFormatChange(
                        normalizeOutputFormat({
                          ...format,
                          audioBitrateKbps:
                            event.target.value === ""
                              ? null
                              : Number(event.target.value),
                        }),
                      )
                    }
                  >
                    <option value="">Automático</option>
                    {AUDIO_BITRATES.map((bitrate) => (
                      <option key={bitrate} value={bitrate}>
                        {bitrate} kbps
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="field-note">
                {outputFormatDetails(format)} · Extensión .{extension}
              </div>
            </div>

            {needsFraming && (
              <div className="field">
                <div className="field-label">Encuadre</div>
                <div className="encoder-choice">
                  <button
                    type="button"
                    className={`encoder-option ${
                      fill === "fill" ? "is-selected" : ""
                    }`}
                    onClick={() => onFillChange("fill")}
                    aria-pressed={fill === "fill"}
                  >
                    <span className="encoder-radio" />
                    <span className="encoder-option-text">
                      <span className="encoder-option-name">
                        Recortar para llenar
                      </span>
                      <span className="encoder-option-desc">
                        Ocupa toda la pantalla; se pierden los bordes que no
                        caben.
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`encoder-option ${
                      fill === "fit" ? "is-selected" : ""
                    }`}
                    onClick={() => onFillChange("fit")}
                    aria-pressed={fill === "fit"}
                  >
                    <span className="encoder-radio" />
                    <span className="encoder-option-text">
                      <span className="encoder-option-name">
                        Encajar con bordes negros
                      </span>
                      <span className="encoder-option-desc">
                        Conserva toda la composición y añade barras.
                      </span>
                    </span>
                  </button>
                </div>
                <div className="field-note">
                  Se aplica a toda la composición, incluidos los títulos.
                </div>
              </div>
            )}

            <div className="field">
              <div className="field-label">Calidad de video</div>
              <div className="encoder-choice">
                {QUALITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`encoder-option ${
                      quality === option.value ? "is-selected" : ""
                    }`}
                    onClick={() => onQualityChange(option.value)}
                    aria-pressed={quality === option.value}
                  >
                    <span className="encoder-radio" />
                    <span className="encoder-option-text">
                      <span className="encoder-option-name">{option.label}</span>
                      <span className="encoder-option-desc">
                        {option.description}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div
              className="editor-export-encoder"
              role="group"
              aria-label={`Encoder de salida: ${encoderLabel}`}
            >
              <span>Encoder de salida</span>
              <strong>{encoderLabel}</strong>
              <em>
                Si el encoder elegido no puede iniciar, se reintenta
                automáticamente con el encoder software equivalente.
              </em>
            </div>

            {(chapters.length > 0 || subtitles.length > 0) && (
              <div className="field">
                <div className="field-label">Capítulos y subtítulos</div>
                <div className="editor-export-note">
                  <IconCheckCircle size={14} />
                  <span>
                    {chapters.length > 0
                      ? `${chapters.length} ${
                          chapters.length === 1 ? "capítulo" : "capítulos"
                        }`
                      : "Sin capítulos"}
                    {" · "}
                    {subtitles.length > 0
                      ? `${subtitles.length} ${
                          subtitles.length === 1
                            ? "pista de subtítulos"
                            : "pistas de subtítulos"
                        }`
                      : "sin subtítulos"}
                    . Se incrustan en el archivo final.
                    {format.container === "mp4" && subtitles.length > 0
                      ? " En MP4 los subtítulos serán texto plano (mov_text)."
                      : ""}
                  </span>
                </div>
              </div>
            )}

            <div className="field">
              <div className="field-label">Audio</div>
              <label className="field-check">
                <input
                  type="checkbox"
                  checked={normalizeAudio && hasAudio}
                  disabled={!hasAudio}
                  onChange={(event) =>
                    onNormalizeAudioChange(event.target.checked)
                  }
                />
                <span>
                  Normalizar loudness al exportar (loudnorm + limitador)
                </span>
              </label>
              {!hasAudio && (
                <div className="field-note">
                  El proyecto no tiene audio audible que normalizar.
                </div>
              )}
              {hasAudio && normalizeAudio && (
                <>
                  <label className="field-row">
                    <span>Objetivo</span>
                    <span className="field-range">
                      <input
                        type="range"
                        min={-24}
                        max={-9}
                        step={0.5}
                        value={targetLufs}
                        onChange={(event) =>
                          onTargetLufsChange(Number(event.target.value))
                        }
                      />
                      <em>{targetLufs.toFixed(1)} LUFS</em>
                    </span>
                  </label>
                  <label className="field-row">
                    <span>Techo de pico</span>
                    <span className="field-range">
                      <input
                        type="range"
                        min={-6}
                        max={0}
                        step={0.5}
                        value={truePeakDbtp}
                        onChange={(event) =>
                          onTruePeakChange(Number(event.target.value))
                        }
                      />
                      <em>{truePeakDbtp.toFixed(1)} dBTP</em>
                    </span>
                  </label>
                  <div className="field-note">
                    {selectedPreset?.audio.targetLufs != null
                      ? `Objetivo sugerido por ${selectedPreset.label}: ${selectedPreset.audio.targetLufs} LUFS. `
                      : ""}
                    Se aplica a la mezcla final antes del limitador de pico.
                  </div>
                </>
              )}
              {project.audioTracks.length > 0 && (
                <div className="editor-export-extra-audio">
                  <div className="field-label">
                    Pistas de audio adicionales
                  </div>
                  <div className="field-note">
                    Se renderizan aparte de la mezcla principal y se incrustan
                    como pistas de audio con el nombre de la pista. Usa el
                    mismo códec y bitrate elegidos arriba.
                  </div>
                  {project.audioTracks.map((track) => {
                    const clipCount = project.audioClips.filter(
                      (clip) => clip.trackId === track.id,
                    ).length;
                    const checked = extraAudioTrackIds.includes(track.id);
                    return (
                      <label className="field-check" key={track.id}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={clipCount === 0 || !hasAudio}
                          onChange={(event) => {
                            if (event.target.checked) {
                              onExtraAudioTrackIdsChange([
                                ...extraAudioTrackIds.filter(
                                  (id) => id !== track.id,
                                ),
                                track.id,
                              ]);
                            } else {
                              onExtraAudioTrackIdsChange(
                                extraAudioTrackIds.filter(
                                  (id) => id !== track.id,
                                ),
                              );
                            }
                          }}
                        />
                        <span>
                          {track.name}
                          {track.role === "voz"
                            ? " · Voz"
                            : track.role === "musica"
                              ? " · Música"
                              : track.role === "efectos"
                                ? " · Efectos"
                                : ""}
                          {clipCount === 0
                            ? " · sin clips de audio"
                            : ` · ${clipCount} ${
                                clipCount === 1 ? "clip" : "clips"
                              }`}
                          {track.muted ? " · silenciada en el proyecto" : ""}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="field">
              <div className="field-label">Carpeta de salida</div>
              <div className="editor-export-output">
                <span title={outputDir}>{outputDir || "Carpeta por defecto"}</span>
                {outputDir && (
                  <button
                    type="button"
                    className="icon-button mini"
                    onClick={() => onOpenFolder(outputDir)}
                    title="Abrir carpeta"
                  >
                    <IconFolder size={14} />
                  </button>
                )}
              </div>
              <div className="field-note">
                Nombre: {project.name || "Proyecto"}-edit
                {selectedPreset ? `-${selectedPreset.id}` : ""}.{extension}
              </div>
            </div>

            {overDurationLimit && durationLimit != null && (
              <div className="editor-export-note is-warning">
                <IconWarning size={15} />
                <span>
                  {selectedPreset?.label} recomienda hasta{" "}
                  {formatTimecode(durationLimit, 0)} y tu video dura{" "}
                  {formatTimecode(duration, 0)}. Se exportará completo. Puedes
                  ajustar la velocidad o recortar clips en Inspector → Clip →
                  Ajustar a duración.
                </span>
              </div>
            )}

            {hasHdr && (
              <div className="field">
                <div className="field-label">HDR → SDR (BT.709)</div>
                <div className="editor-export-note">
                  <IconWarning size={15} />
                  <span>
                    El proyecto contiene clips HDR. Se convertirán a SDR BT.709
                    con el tonemapping elegido.
                  </span>
                </div>
                <div className="speed-preset-row">
                  {(
                    [
                      ["hable", "Hable"],
                      ["mobius", "Mobius"],
                      ["reinhard", "Reinhard"],
                      ["clip", "Clip"],
                      ["placebo", "Placebo (libplacebo)"],
                    ] as Array<[EditorTonemapAlgorithm, string]>
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={`timeline-chip-button ${
                        tonemap.algorithm === value ? "is-active" : ""
                      }`}
                      onClick={() =>
                        onTonemapChange({ ...tonemap, algorithm: value })
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <label className="field-row">
                  <span>Desaturación</span>
                  <span className="field-range">
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.1}
                      value={tonemap.desat}
                      onChange={(event) =>
                        onTonemapChange({
                          ...tonemap,
                          desat: Number(event.target.value),
                        })
                      }
                    />
                    <em>{tonemap.desat.toFixed(1)}</em>
                  </span>
                </label>
                <label className="field-row">
                  <span>Pico (nits, 0 = auto)</span>
                  <span className="field-with-unit">
                    <input
                      type="number"
                      min={0}
                      max={4000}
                      step={50}
                      value={tonemap.peak}
                      onChange={(event) =>
                        onTonemapChange({
                          ...tonemap,
                          peak: Math.max(
                            0,
                            Math.min(4000, Number(event.target.value) || 0),
                          ),
                        })
                      }
                    />
                    <em>nit</em>
                  </span>
                </label>
                <div className="field-note">
                  Se aplica con zscale + tonemap en cada clip HDR. La
                  exportación final sigue siendo SDR de 8 bits.
                </div>
              </div>
            )}

            {appBusy && (
              <div className="editor-export-note is-warning">
                <IconWarning size={15} />
                <span>
                  Hay una codificación en curso. Espera a que termine para
                  exportar el Editor.
                </span>
              </div>
            )}

            <div
              className="editor-export-note"
              style={{ marginTop: 0, marginBottom: 12 }}
            >
              <IconSpark size={14} />
              <span>
                Se añadirá a la cola de exportación y comenzará en cuanto no
                haya otro render en curso.
                {queuedExports > 0
                  ? ` Ya hay ${queuedExports} exportación${
                      queuedExports === 1 ? "" : "es"
                    } en cola.`
                  : ""}
              </span>
            </div>
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={onClose}>
                Cancelar
              </button>
              <button
                type="button"
                className="primary-button small"
                disabled={appBusy || project.clips.length === 0}
                onClick={onStart}
              >
                <IconSpark size={15} /> Añadir a la cola
              </button>
            </div>
            <div className="modal-foot">
              {formatLabel} ·{" "}
              {selectedPreset
                ? `${selectedPreset.label} · ${targetWidth}×${targetHeight}`
                : "Resolución del lienzo"}{" "}
              · La cola renderiza una exportación cada vez.
            </div>
          </>
        )}
      </div>
    </div>
  );
}

import type { EncodePlan, StabilizationSettings } from "../types";
import {
  isStabilizationActive,
  stabilizationPresetLabel,
} from "../lib/stabilization";
import {
  encoderKindLabel,
  encoderNameLabel,
  formatBitrate,
  formatBytes,
  formatDuration,
  formatFps,
  platformLabel,
  shortPath,
} from "../lib/format";
import { IconFolder, IconWarning } from "./Icons";

type Props = {
  plan: EncodePlan | null;
  loading: boolean;
  onTrim: () => void;
  stabilization?: StabilizationSettings | null;
};

export function PlanSummary({
  plan,
  loading,
  onTrim,
  stabilization = null,
}: Props) {
  if (!plan && loading) {
    return (
      <section className="panel plan-card">
        <div className="plan-head">
          <span className="plan-title">Salida</span>
          <span className="skeleton skeleton-pill" />
        </div>
        <div className="plan-grid">
          {[0, 1, 2, 3].map((index) => (
            <div className="plan-item" key={index}>
              <span className="skeleton skeleton-line" />
              <span className="skeleton skeleton-value" />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (!plan) {
    return (
      <section className="panel plan-card plan-empty">
        <div className="plan-head">
          <span className="plan-title">Salida</span>
        </div>
        <p className="plan-empty-text">
          Arrastra un video para ver la resolución, el tamaño estimado y el
          encoder que se usará.
        </p>
      </section>
    );
  }

  const codecLabel =
    plan.codec === "h264" ? "H.264" : plan.codec === "hevc" ? "HEVC" : plan.codec.toUpperCase();
  const encoder =
    plan.encoderKind === "software"
      ? encoderNameLabel(plan.encoder)
      : encoderKindLabel(plan.encoderKind);
  const platform = platformLabel(plan.platform);
  const showPlatform = !plan.presetLabel
    .toLowerCase()
    .startsWith(platform.toLowerCase());

  return (
    <section className="panel plan-card">
      <div className="plan-head">
        <div>
          <div className="plan-title">Salida</div>
          <div className="plan-preset">
            {plan.presetLabel}
            {showPlatform ? ` · ${platform}` : ""}
          </div>
        </div>
        <span className="encoder-badge" title={plan.encoder}>
          <span className="encoder-dot" />
          {encoder}
        </span>
      </div>

      <div className="plan-grid">
        <div className="plan-item">
          <div className="plan-label">Resolución</div>
          <div className="plan-value">
            {plan.width}×{plan.height}
          </div>
        </div>
        <div className="plan-item">
          <div className="plan-label">FPS</div>
          <div className="plan-value">{formatFps(plan.fps)}</div>
        </div>
        <div className="plan-item">
          <div className="plan-label">Tamaño estimado</div>
          <div className="plan-value">~{formatBytes(plan.estimatedSizeBytes)}</div>
        </div>
        <div className="plan-item">
          <div className="plan-label">Códec</div>
          <div className="plan-value">
            {codecLabel} <small>{plan.container.toUpperCase()}</small>
          </div>
        </div>
      </div>

      <div className="plan-flags">
        <span className="plan-flag">{formatBitrate(plan.maxrateKbps)}</span>
        {plan.encoderKind === "software" ? (
          <span className="plan-flag">CRF {plan.crf}</span>
        ) : (
          <span className="plan-flag">{plan.maxrateKbps ? "VBR" : "QP"}</span>
        )}
        <span className="plan-flag">
          {plan.width > plan.height ? "Horizontal 16:9" : "Vertical 9:16"}
        </span>
        {plan.blur && (
          <span className="plan-flag is-accent">Fondo difuminado</span>
        )}
        {plan.hdr && (
          <span className="plan-flag is-accent">
            {plan.hdrFormat === "dolbyVision"
              ? "DV → HDR"
              : plan.hdrFormat === "hlg"
                ? "HLG"
                : "HDR10"}{" "}
            · HEVC 10-bit
          </span>
        )}
        {plan.tonemap && <span className="plan-flag is-accent">HDR → SDR</span>}
        {isStabilizationActive(stabilization) && (
          <span className="plan-flag is-accent">
            Estabilización {stabilizationPresetLabel(stabilization!.preset)}
          </span>
        )}
        {plan.trimSec != null && (
          <button
            type="button"
            className="plan-flag is-warn plan-trim-button"
            onClick={onTrim}
            title="Ajustar el recorte"
          >
            Recorta a {formatDuration(plan.trimSec)} · Ajustar
          </button>
        )}
        {plan.encoderKind === "software" && (
          <span className="plan-flag is-warn">Software</span>
        )}
      </div>

      {plan.trimWarning && (
        <div className="trim-warning">
          <IconWarning size={14} />
          <span>{plan.trimWarning}</span>
          <button type="button" onClick={onTrim}>
            Ajustar
          </button>
        </div>
      )}

      <div className="plan-output" title={plan.output}>
        <IconFolder size={13} />
        <span>{shortPath(plan.output, 66)}</span>
      </div>

      {plan.warnings.length > 0 && (
        <div className="warnings">
          {plan.warnings.map((warning, index) => (
            <div className="warning-item" key={`${warning}-${index}`}>
              <IconWarning size={14} />
              <span>{warning}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

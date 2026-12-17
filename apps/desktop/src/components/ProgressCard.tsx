import type { EncodePlan, EncodeProgress } from "../types";
import {
  encoderKindLabel,
  encoderNameLabel,
  formatBytes,
  formatDuration,
  formatFps,
} from "../lib/format";
import { IconX } from "./Icons";

type Props = {
  plan: EncodePlan;
  progress: EncodeProgress | null;
  note: string | null;
  onCancel: () => void;
};

export function ProgressCard({ plan, progress, note, onCancel }: Props) {
  const percent = Math.min(100, Math.max(0, progress?.percent ?? 0));
  const speed = progress?.speed ?? 0;
  const outTime = progress?.outTimeSec ?? 0;
  const remaining =
    speed > 0.01 ? Math.max(0, (plan.durationSec - outTime) / speed) : null;
  const written = progress?.totalSize ? formatBytes(progress.totalSize) : "—";
  const encoder =
    plan.encoderKind === "software"
      ? encoderNameLabel(plan.encoder)
      : encoderKindLabel(plan.encoderKind);
  const indeterminate = !progress;

  return (
    <section className="panel progress-card">
      <div className="plan-title">Procesando</div>
      <div className="progress-top">
        <div className="progress-percent">
          {percent.toFixed(0)}
          <span>%</span>
        </div>
        <div className="progress-status">
          <div>{encoder}</div>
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
          className={`progress-fill ${indeterminate ? "is-indeterminate" : ""}`}
          style={{ width: indeterminate ? "34%" : `${percent}%` }}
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
          <span className="progress-stat-label">FPS</span>
          <span className="progress-stat-value">
            {progress?.fps ? formatFps(progress.fps) : "—"}
          </span>
        </div>
        <div className="progress-stat">
          <span className="progress-stat-label">Escrito</span>
          <span className="progress-stat-value">{written}</span>
        </div>
      </div>

      {note && <div className="progress-note">{note}</div>}

      <button type="button" className="cancel-button" onClick={onCancel}>
        <IconX size={15} /> Cancelar
      </button>
      <div className="progress-foot">
        No cierres la ventana mientras se procesa.
      </div>
    </section>
  );
}

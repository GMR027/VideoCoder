import { anchorPoseAt, anchorTargets, makeAnchor } from "./anchor";
import type { EditorAnchor, EditorProject } from "./types";

type Props = {
  project: EditorProject;
  currentTime: number;
  startSec: number;
  endSec: number;
  /** Centro del elemento, tal como está guardado. */
  x: number;
  y: number;
  anchor: EditorAnchor | null | undefined;
  onChange: (anchor: EditorAnchor | null, x: number, y: number) => void;
};

/** Sección del inspector para pegar un título o gráfico a una zona. */
export function AnchorControls({
  project,
  currentTime,
  startSec,
  endSec,
  x,
  y,
  anchor,
  onChange,
}: Props) {
  const targets = anchorTargets(project);
  const target = targets.find((item) => item.tracker.id === anchor?.trackerId);
  const time = Math.max(startSec, Math.min(endSec - 0.001, currentTime));

  const pick = (trackerId: string) => {
    // Al cambiar de ancla el elemento se queda donde se ve ahora.
    const shown = anchorPoseAt(project, anchor, x, y, time) ?? { x, y };
    onChange(
      trackerId ? makeAnchor(project, trackerId, time) : null,
      shown.x,
      shown.y,
    );
  };

  return (
    <div className="inspector-section">
      <div className="inspector-section-title">Seguir una zona</div>
      {targets.length === 0 ? (
        <span className="field-note">
          Crea antes una zona en la pestaña Seguimiento de un clip de video.
        </span>
      ) : (
        <label className="field-row">
          <span>Zona</span>
          <select
            aria-label="Zona que sigue"
            value={target ? target.tracker.id : ""}
            onChange={(event) => pick(event.target.value)}
          >
            <option value="">Ninguna</option>
            {targets.map(({ clip, tracker, stabilized }) => {
              const asset = project.assets.find(
                (item) => item.id === clip.assetId,
              );
              return (
                <option
                  key={tracker.id}
                  value={tracker.id}
                  disabled={stabilized && tracker.id !== target?.tracker.id}
                >
                  {tracker.name} · {asset?.name ?? "clip"}
                  {stabilized ? " (estabilizado)" : ""}
                </option>
              );
            })}
          </select>
        </label>
      )}
      {anchor && !target && (
        <span className="field-note is-warning">
          La zona que seguía ya no existe: se queda fijo.
        </span>
      )}
      {target?.stabilized && (
        <span className="field-note is-warning">
          El clip está estabilizado y la exportación puede no coincidir con la
          zona. Quita la estabilización o el ancla.
        </span>
      )}
      {anchor && target && (
        <>
          {target.tracker.samples.length === 0 && (
            <span className="field-note">
              Esta zona todavía está fija: analízala en Seguimiento para que se
              mueva.
            </span>
          )}
          <label className="field-check">
            <input
              type="checkbox"
              checked={anchor.followScale}
              onChange={(event) =>
                onChange({ ...anchor, followScale: event.target.checked }, x, y)
              }
            />
            Crecer y encoger con la zona
          </label>
          <label className="field-check">
            <input
              type="checkbox"
              checked={anchor.followRotation}
              onChange={(event) =>
                onChange(
                  { ...anchor, followRotation: event.target.checked },
                  x,
                  y,
                )
              }
            />
            Girar con la zona
          </label>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => onChange(anchor, anchor.refX, anchor.refY)}
          >
            Centrar en la zona
          </button>
        </>
      )}
    </div>
  );
}

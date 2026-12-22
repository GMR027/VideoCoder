import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { StudioTrack, StudioTrackRole } from "./types";

type Props = {
  track: StudioTrack;
  hasVoiceTrack: boolean;
  onChange: (patch: Partial<StudioTrack>) => void;
  onChangeLive: (patch: Partial<StudioTrack>) => void;
  onSnapshot: () => void;
};

const ROLES: { value: StudioTrackRole; label: string }[] = [
  { value: "neutral", label: "Neutral" },
  { value: "voz", label: "Voz" },
  { value: "musica", label: "Música" },
  { value: "efectos", label: "Efectos" },
];

function isRangeKey(event: ReactKeyboardEvent<HTMLInputElement>): boolean {
  return (
    event.key === "ArrowLeft" ||
    event.key === "ArrowRight" ||
    event.key === "ArrowUp" ||
    event.key === "ArrowDown" ||
    event.key === "Home" ||
    event.key === "End"
  );
}

export function StudioDuckingControls({
  track,
  hasVoiceTrack,
  onChange,
  onChangeLive,
  onSnapshot,
}: Props) {
  const setDucking = (patch: Partial<StudioTrack["ducking"]>) =>
    onChange({ ducking: { ...track.ducking, ...patch } });
  const setDuckingLive = (patch: Partial<StudioTrack["ducking"]>) =>
    onChangeLive({ ducking: { ...track.ducking, ...patch } });

  return (
    <div className="studio-role-ducking">
      <label className="field-row">
        <span>Rol de la pista</span>
        <select
          className="studio-track-select"
          value={track.role}
          onChange={(event) =>
            onChange({ role: event.target.value as StudioTrackRole })
          }
          title="Marca una pista como Voz para que la música baje cuando hable"
        >
          {ROLES.map((role) => (
            <option key={role.value} value={role.value}>
              {role.label}
            </option>
          ))}
        </select>
      </label>
      {track.role === "voz" ? (
        <div className="field-note">
          Esta pista actúa como <strong>voz</strong>: las pistas con
          auto-ducking bajarán cuando hable.
        </div>
      ) : (
        <>
          <label className="field-check">
            <input
              type="checkbox"
              checked={track.ducking.enabled}
              onChange={(event) =>
                setDucking({ enabled: event.target.checked })
              }
            />
            <span>Bajar cuando hable la voz (auto-ducking)</span>
          </label>
          {track.ducking.enabled && !hasVoiceTrack && (
            <div className="field-note">
              No hay ninguna pista marcada como <strong>Voz</strong> con
              clips: el ducking no tendrá efecto todavía.
            </div>
          )}
          {track.ducking.enabled && (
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
                    onPointerDown={onSnapshot}
                    onKeyDown={(event) => {
                      if (isRangeKey(event)) {
                        onSnapshot();
                      }
                    }}
                    onChange={(event) =>
                      setDuckingLive({
                        reductionDb: Number(event.target.value),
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
                      setDucking({
                        attackMs: Math.max(
                          1,
                          Math.min(500, Number(event.target.value) || 1),
                        ),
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
                      setDucking({
                        releaseMs: Math.max(
                          20,
                          Math.min(3000, Number(event.target.value) || 20),
                        ),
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
                    onPointerDown={onSnapshot}
                    onKeyDown={(event) => {
                      if (isRangeKey(event)) {
                        onSnapshot();
                      }
                    }}
                    onChange={(event) =>
                      setDuckingLive({
                        sensitivity: Number(event.target.value) / 100,
                      })
                    }
                  />
                  <em>{Math.round(track.ducking.sensitivity * 100)}%</em>
                </span>
              </label>
            </>
          )}
        </>
      )}
    </div>
  );
}

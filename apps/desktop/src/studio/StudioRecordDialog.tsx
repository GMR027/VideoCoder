import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import type { AudioFileInfo } from "../editor/types";
import {
  IconLoader,
  IconMic,
  IconWarning,
  IconX,
} from "../components/Icons";
import type {
  StudioAudioInput,
  StudioRecordingStart,
} from "./types";

type Props = {
  onRecorded: (info: AudioFileInfo) => void;
  onActiveChange: (active: boolean) => void;
  onClose: () => void;
};

type Phase = "idle" | "countdown" | "starting" | "recording" | "stopping";

function formatElapsed(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const minutes = Math.floor(total / 60);
  const seconds = total - minutes * 60;
  return `${minutes}:${seconds.toFixed(1).padStart(4, "0")}`;
}

export function StudioRecordDialog({
  onRecorded,
  onActiveChange,
  onClose,
}: Props) {
  const [devices, setDevices] = useState<StudioAudioInput[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [countdownSec, setCountdownSec] = useState(3);
  const [countdownLeft, setCountdownLeft] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recordingIdRef = useRef<string | null>(null);
  const startedAtRef = useRef(0);
  const startingRef = useRef(false);
  const closedRef = useRef(false);

  useEffect(() => {
    let disposed = false;
    invoke<StudioAudioInput[]>("list_audio_inputs")
      .then((list) => {
        if (disposed) {
          return;
        }
        setDevices(list);
        const preferred = list.find((device) => device.isDefault) ?? list[0];
        setDeviceId(preferred?.id ?? "");
      })
      .catch((reason) => {
        if (!disposed) {
          setError(String(reason).replace(/^Error:\s*/, ""));
        }
      })
      .finally(() => {
        if (!disposed) {
          setDevicesLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      closedRef.current = true;
      const id = recordingIdRef.current;
      if (id) {
        recordingIdRef.current = null;
        onActiveChange(false);
        void invoke("cancel_audio_recording", { id }).catch(() => {});
      }
    };
  }, [onActiveChange]);

  const beginRecording = async () => {
    if (startingRef.current) {
      return;
    }
    startingRef.current = true;
    setPhase("starting");
    setError(null);
    try {
      const started = await invoke<StudioRecordingStart>(
        "start_audio_recording",
        { deviceId: deviceId || null },
      );
      if (closedRef.current) {
        void invoke("cancel_audio_recording", { id: started.id }).catch(
          () => {},
        );
        return;
      }
      recordingIdRef.current = started.id;
      startedAtRef.current = Date.now();
      setElapsedMs(0);
      onActiveChange(true);
      setPhase("recording");
    } catch (reason) {
      setError(String(reason).replace(/^Error:\s*/, ""));
      setPhase("idle");
    } finally {
      startingRef.current = false;
    }
  };

  useEffect(() => {
    if (phase !== "countdown") {
      return;
    }
    if (countdownLeft <= 0) {
      void beginRecording();
      return;
    }
    const timer = window.setTimeout(
      () => setCountdownLeft((value) => value - 1),
      1000,
    );
    return () => window.clearTimeout(timer);
    // beginRecording no cambia durante la cuenta atrás.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, countdownLeft]);

  useEffect(() => {
    if (phase !== "recording") {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAtRef.current);
    }, 100);
    return () => window.clearInterval(timer);
  }, [phase]);

  const stopRecording = async () => {
    const id = recordingIdRef.current;
    if (!id) {
      return;
    }
    setPhase("stopping");
    setError(null);
    try {
      const info = await invoke<AudioFileInfo>("stop_audio_recording", { id });
      recordingIdRef.current = null;
      onActiveChange(false);
      onRecorded(info);
      onClose();
    } catch (reason) {
      recordingIdRef.current = null;
      onActiveChange(false);
      setError(String(reason).replace(/^Error:\s*/, ""));
      setPhase("idle");
    }
  };

  const discardAndClose = async () => {
    const id = recordingIdRef.current;
    if (id) {
      recordingIdRef.current = null;
      onActiveChange(false);
      try {
        await invoke("cancel_audio_recording", { id });
      } catch {
        // La grabación se descarta igualmente.
      }
    }
    onClose();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (phase === "idle" || phase === "countdown") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, phase]);

  const busy = phase === "starting" || phase === "stopping";
  const canRecord = !devicesLoading && !busy;
  const recording = phase === "recording";

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={() => {
        if (phase === "idle") {
          onClose();
        }
      }}
    >
      <div
        className="modal studio-export-modal studio-record-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-record-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <div className="modal-icon">
              <IconMic size={16} />
            </div>
            <div>
              <div className="modal-title" id="studio-record-title">
                Grabar en pista
              </div>
              <div className="studio-export-subtitle">
                Se añade un clip en la pista activa, en la posición del cursor
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button mini"
            onClick={() => {
              if (phase === "idle") {
                onClose();
              }
            }}
            disabled={phase !== "idle"}
            aria-label="Cerrar"
          >
            <IconX size={14} />
          </button>
        </div>

        <div className="studio-silence-intro">
          La grabación se guarda en WAV 48 kHz estéreo. No hay monitorización en
          vivo del micrófono con el motor actual: graba con silencio o con
          auriculares y coloca después el clip en la pista.
        </div>

        <div className="studio-silence-grid studio-record-grid">
          <label className="studio-field">
            <span className="studio-field-label">Entrada de audio</span>
            <select
              className="studio-select"
              value={deviceId}
              disabled={devicesLoading || phase !== "idle"}
              onChange={(event) => setDeviceId(event.target.value)}
            >
              {devicesLoading ? (
                <option value="">Buscando entradas…</option>
              ) : devices.length === 0 ? (
                <option value="">Sin entradas disponibles</option>
              ) : (
                devices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.label}
                    {device.isDefault ? " (predeterminada)" : ""}
                  </option>
                ))
              )}
            </select>
          </label>
          <label className="studio-field">
            <span className="studio-field-label">Cuenta atrás</span>
            <select
              className="studio-select"
              value={countdownSec}
              disabled={phase !== "idle"}
              onChange={(event) =>
                setCountdownSec(Number(event.target.value))
              }
            >
              <option value={0}>Sin cuenta atrás</option>
              <option value={3}>3 segundos</option>
              <option value={5}>5 segundos</option>
            </select>
          </label>
        </div>

        <div
          className={`studio-record-status ${
            recording ? "is-recording" : ""
          } ${phase === "countdown" ? "is-countdown" : ""}`}
        >
          {phase === "countdown" ? (
            <>
              <span>La grabación empieza en</span>
              <strong>{countdownLeft}</strong>
            </>
          ) : recording ? (
            <>
              <span className="studio-record-dot" /> Grabar
              <strong>{formatElapsed(elapsedMs)}</strong>
            </>
          ) : phase === "starting" ? (
            <>
              <IconLoader size={14} className="spin" /> Abriendo entrada…
            </>
          ) : phase === "stopping" ? (
            <>
              <IconLoader size={14} className="spin" /> Guardando grabación…
            </>
          ) : (
            <>
              <span>Listo para grabar</span>
              <strong>00:00.0</strong>
            </>
          )}
        </div>

        {error && (
          <div className="studio-send-error">
            <IconWarning size={13} /> {error}
          </div>
        )}

        <div className="modal-actions">
          {phase === "idle" && (
            <>
              <button
                type="button"
                className="secondary-button compact"
                onClick={onClose}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="primary-button small"
                onClick={() => {
                  setError(null);
                  if (countdownSec > 0) {
                    setCountdownLeft(countdownSec);
                    setPhase("countdown");
                  } else {
                    void beginRecording();
                  }
                }}
                disabled={!canRecord || !deviceId}
              >
                <IconMic size={13} /> Grabar
              </button>
            </>
          )}
          {phase === "countdown" && (
            <>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => setPhase("idle")}
              >
                Cancelar cuenta atrás
              </button>
              <span className="studio-level-pending">
                Preparando la entrada…
              </span>
            </>
          )}
          {(phase === "starting" || phase === "stopping") && (
            <button
              type="button"
              className="secondary-button compact"
              disabled
            >
              <IconLoader size={13} className="spin" />
              {phase === "starting" ? "Abriendo…" : "Guardando…"}
            </button>
          )}
          {recording && (
            <>
              <button
                type="button"
                className="secondary-button compact studio-danger-outline"
                onClick={() => void discardAndClose()}
              >
                Descartar
              </button>
              <button
                type="button"
                className="primary-button small"
                onClick={() => void stopRecording()}
              >
                Detener y añadir
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

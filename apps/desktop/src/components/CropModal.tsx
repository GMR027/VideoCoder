import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { mediaUrl } from "../lib/media";
import {
  clampCropFocus,
  cropGeometry,
  type CropAxis,
} from "../lib/crop";
import type { CropFocus } from "../types";
import {
  IconPause,
  IconPlay,
  IconScissors,
  IconWarning,
  IconX,
} from "./Icons";

type Props = {
  path: string;
  title: string;
  thumbnail: string | null;
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
  initialFocus: CropFocus;
  onApply: (focus: CropFocus) => void;
  onClose: () => void;
};

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  startFocus: CropFocus;
};

function axisValue(focus: CropFocus, axis: CropAxis): number {
  return axis === "x" ? focus.x : focus.y;
}

export function CropModal({
  path,
  title,
  thumbnail,
  sourceWidth,
  sourceHeight,
  targetWidth,
  targetHeight,
  initialFocus,
  onApply,
  onClose,
}: Props) {
  const [focus, setFocus] = useState<CropFocus>(() =>
    clampCropFocus(initialFocus),
  );
  const [playing, setPlaying] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const geometry = useMemo(
    () =>
      cropGeometry(
        sourceWidth,
        sourceHeight,
        targetWidth,
        targetHeight,
        focus,
      ),
    [sourceWidth, sourceHeight, targetWidth, targetHeight, focus],
  );
  const axis = geometry.axis ?? "x";
  const current = axisValue(focus, axis);
  const keptPercent = Math.round(
    (axis === "x" ? geometry.widthFrac : geometry.heightFrac) * 100,
  );
  const targetVertical = targetHeight > targetWidth;
  const targetLabel = `${targetWidth}×${targetHeight} · ${
    targetVertical ? "vertical" : "horizontal"
  }`;
  const quickOptions =
    axis === "x"
      ? [
          { value: 0, label: "Izquierda" },
          { value: 0.5, label: "Centro" },
          { value: 1, label: "Derecha" },
        ]
      : [
          { value: 0, label: "Arriba" },
          { value: 0.5, label: "Centro" },
          { value: 1, label: "Abajo" },
        ];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    return () => {
      dragRef.current = null;
    };
  }, []);

  const setAxis = (value: number) => {
    const clamped = Math.min(1, Math.max(0, value));
    setFocus((previous) =>
      clampCropFocus(
        axis === "x" ? { ...previous, x: clamped } : { ...previous, y: clamped },
      ),
    );
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!geometry.axis || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startFocus: focus,
    };
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const stage = stageRef.current;
    if (!drag || !stage || drag.pointerId !== event.pointerId) {
      return;
    }
    const rect = stage.getBoundingClientRect();
    if (axis === "x") {
      const span = rect.width * (1 - geometry.widthFrac);
      if (span <= 0) {
        return;
      }
      setAxis(drag.startFocus.x + (event.clientX - drag.startX) / span);
    } else {
      const span = rect.height * (1 - geometry.heightFrac);
      if (span <= 0) {
        return;
      }
      setAxis(drag.startFocus.y + (event.clientY - drag.startY) / span);
    }
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onWindowKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.1 : 0.02;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (axis === "x") {
        setAxis(current - step);
      }
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      if (axis === "x") {
        setAxis(current + step);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (axis === "y") {
        setAxis(current - step);
      }
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (axis === "y") {
        setAxis(current + step);
      }
    } else if (event.key === "Home") {
      event.preventDefault();
      setAxis(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setAxis(1);
    }
  };

  const togglePlayback = () => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    if (video.paused) {
      void video.play().catch(() => setVideoFailed(true));
    } else {
      video.pause();
    }
  };

  const apply = () => {
    videoRef.current?.pause();
    onApply(clampCropFocus(focus));
  };

  return (
    <div
      className="trim-backdrop crop-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="crop-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Elegir sección del recorte"
      >
        <div className="crop-head">
          <div className="trim-title-group">
            <span className="trim-icon">
              <IconScissors size={16} />
            </span>
            <div className="trim-title-text">
              <div className="trim-title">Elegir sección del recorte</div>
              <div className="trim-subtitle" title={path}>
                {title} · {targetLabel}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar selección de recorte"
          >
            <IconX size={17} />
          </button>
        </div>

        <div className="crop-stage-wrap">
          <div
            className="crop-stage"
            ref={stageRef}
            style={{
              aspectRatio: `${Math.max(1, sourceWidth)} / ${Math.max(1, sourceHeight)}`,
              width: `min(100%, calc(56vh * ${
                Math.max(1, sourceWidth) / Math.max(1, sourceHeight)
              }))`,
            }}
          >
            {!videoFailed ? (
              <video
                ref={videoRef}
                className="crop-video"
                src={mediaUrl(path)}
                poster={thumbnail ?? undefined}
                muted
                loop
                playsInline
                preload="metadata"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onError={() => {
                  setVideoFailed(true);
                  setPlaying(false);
                }}
              />
            ) : thumbnail ? (
              <img className="crop-video" src={thumbnail} alt="" />
            ) : (
              <div className="crop-video-fallback">
                <IconWarning size={22} />
                <span>No se pudo cargar una vista previa del video.</span>
              </div>
            )}

            {geometry.axis && (
              <div
                className={`crop-window is-${axis}`}
                style={{
                  left: `${geometry.left * 100}%`,
                  top: `${geometry.top * 100}%`,
                  width: `${geometry.widthFrac * 100}%`,
                  height: `${geometry.heightFrac * 100}%`,
                }}
                role="slider"
                tabIndex={0}
                aria-label={
                  axis === "x"
                    ? "Posición horizontal de la sección a conservar"
                    : "Posición vertical de la sección a conservar"
                }
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(current * 100)}
                aria-valuetext={`${Math.round(current * 100)} %`}
                onPointerDown={startDrag}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={onWindowKeyDown}
              >
                <span className="crop-window-grip" aria-hidden="true" />
              </div>
            )}

            {!videoFailed && (
              <button
                type="button"
                className="crop-play"
                onClick={togglePlayback}
                aria-label={playing ? "Pausar video" : "Reproducir video"}
                title={playing ? "Pausar" : "Reproducir para ver otras escenas"}
              >
                {playing ? <IconPause size={15} /> : <IconPlay size={15} />}
              </button>
            )}
          </div>
        </div>

        <div className="crop-controls">
          <div className="crop-controls-head">
            <div>
              <div className="fill-label">Sección a conservar</div>
              <div className="fill-hint">
                Arrastra la ventana o usa el deslizador. Se conserva el{" "}
                {keptPercent} % {axis === "x" ? "del ancho" : "del alto"} y se
                llena el formato {targetVertical ? "vertical" : "horizontal"}.
              </div>
            </div>
            <button
              type="button"
              className="link-button crop-center-button"
              onClick={() => setAxis(0.5)}
              disabled={Math.abs(current - 0.5) < 0.005}
            >
              Restablecer al centro
            </button>
          </div>

          <div className="crop-quick" role="group" aria-label="Posiciones rápidas">
            {quickOptions.map((option) => {
              const active = Math.abs(current - option.value) < 0.015;
              return (
                <button
                  key={option.label}
                  type="button"
                  className={`crop-quick-button ${active ? "is-active" : ""}`}
                  onClick={() => setAxis(option.value)}
                  aria-pressed={active}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          <label className="crop-slider-row">
            <span>{axis === "x" ? "Izquierda" : "Arriba"}</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(current * 100)}
              onChange={(event) => setAxis(Number(event.target.value) / 100)}
              aria-label={
                axis === "x"
                  ? "Posición horizontal del recorte"
                  : "Posición vertical del recorte"
              }
            />
            <span>{axis === "x" ? "Derecha" : "Abajo"}</span>
          </label>
        </div>

        <div className="crop-foot">
          <button type="button" className="secondary-button" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="primary-button small"
            onClick={apply}
          >
            Aplicar recorte
          </button>
        </div>
      </div>
    </div>
  );
}

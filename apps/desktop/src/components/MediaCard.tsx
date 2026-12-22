import type { CropFocus, MediaInfo } from "../types";
import { cropGeometry } from "../lib/crop";
import {
  formatBytes,
  formatDuration,
  formatFps,
  fileName,
  shortPath,
} from "../lib/format";
import { IconPlay, IconVideo, IconX } from "./Icons";

export type MediaCropPreview = {
  focus: CropFocus;
  targetWidth: number;
  targetHeight: number;
};

type Props = {
  media: MediaInfo;
  thumbnail: string | null;
  onPreview: () => void;
  onRemove: () => void;
  disabled: boolean;
  cropPreview?: MediaCropPreview | null;
};

export function MediaCard({
  media,
  thumbnail,
  onPreview,
  onRemove,
  disabled,
  cropPreview = null,
}: Props) {
  const crop = cropPreview
    ? cropGeometry(
        media.displayWidth,
        media.displayHeight,
        cropPreview.targetWidth,
        cropPreview.targetHeight,
        cropPreview.focus,
      )
    : null;
  const showCrop = Boolean(crop?.axis);
  const cropWidth = crop ? media.displayWidth * crop.widthFrac : 0;
  const cropHeight = crop ? media.displayHeight * crop.heightFrac : 0;
  const cropLeft = crop ? media.displayWidth * crop.left : 0;
  const cropTop = crop ? media.displayHeight * crop.top : 0;
  const audio = media.audio
    ? `${media.audio.codec.toUpperCase()} · ${Math.round(media.audio.sampleRate / 1000)} kHz`
    : "Sin audio";

  const hdrLabel = media.hdr
    ? media.hdr.format === "hdr10"
      ? "HDR10"
      : media.hdr.format === "hlg"
        ? "HLG"
        : media.hdr.format === "dolbyVision"
          ? "Dolby Vision"
          : "HDR"
    : "SDR";

  return (
    <section className="panel media-card">
      <div className={`media-thumb ${showCrop ? "is-crop-preview" : ""}`}>
        {thumbnail ? (
          <img src={thumbnail} alt="" />
        ) : (
          <div className="media-thumb-placeholder">
            <IconVideo size={38} />
          </div>
        )}
        {showCrop && crop && cropPreview && (
          <>
            <svg
              className="media-crop-overlay"
              viewBox={`0 0 ${Math.max(1, media.displayWidth)} ${Math.max(1, media.displayHeight)}`}
              preserveAspectRatio="xMidYMid meet"
              aria-hidden="true"
            >
              <path
                d={`M0 0 H${media.displayWidth} V${media.displayHeight} H0 Z M${cropLeft} ${cropTop} H${cropLeft + cropWidth} V${cropTop + cropHeight} H${cropLeft} Z`}
                fill="rgba(3, 5, 9, 0.62)"
                fillRule="evenodd"
              />
              <rect
                x={cropLeft}
                y={cropTop}
                width={cropWidth}
                height={cropHeight}
                fill="none"
                stroke="rgba(255, 255, 255, 0.92)"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <span className="media-crop-badge">
              Recorte {cropPreview.targetWidth}×{cropPreview.targetHeight}
            </span>
          </>
        )}
        <div className="media-overlay">
          <div className="media-overlay-text">
            <div className="media-name">{fileName(media.path)}</div>
            <div className="media-path">{shortPath(media.path, 62)}</div>
          </div>
          <span className="media-duration">{formatDuration(media.durationSec)}</span>
        </div>
        <button
          type="button"
          className="media-play"
          onClick={onPreview}
          aria-label="Reproducir video"
          title="Reproducir video"
        >
          <IconPlay size={22} />
        </button>
        {!disabled && (
          <button
            type="button"
            className="media-remove"
            onClick={onRemove}
            aria-label="Quitar video"
          >
            <IconX size={16} />
          </button>
        )}
      </div>
      <div className="media-body">
        <div className="media-chips">
          <span className="chip">
            <IconVideo size={12} /> {media.video.codec.toUpperCase()}
          </span>
          <span className="chip">
            <strong>
              {media.displayWidth}×{media.displayHeight}
            </strong>
          </span>
          <span className="chip">{formatFps(media.video.fps)}</span>
          <span className={`chip ${media.isHdr ? "is-hdr" : ""}`}>
            {hdrLabel}
          </span>
          {media.isVfr && <span className="chip is-warn">VFR</span>}
          <span className="chip">{audio}</span>
          <span className="chip">{formatBytes(media.sizeBytes)}</span>
        </div>
      </div>
    </section>
  );
}

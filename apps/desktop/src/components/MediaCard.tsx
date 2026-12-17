import type { MediaInfo } from "../types";
import {
  formatBytes,
  formatDuration,
  formatFps,
  fileName,
  shortPath,
} from "../lib/format";
import { IconPlay, IconVideo, IconX } from "./Icons";

type Props = {
  media: MediaInfo;
  thumbnail: string | null;
  onPreview: () => void;
  onRemove: () => void;
  disabled: boolean;
};

export function MediaCard({
  media,
  thumbnail,
  onPreview,
  onRemove,
  disabled,
}: Props) {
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
      <div className="media-thumb">
        {thumbnail ? (
          <img src={thumbnail} alt="" />
        ) : (
          <div className="media-thumb-placeholder">
            <IconVideo size={38} />
          </div>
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

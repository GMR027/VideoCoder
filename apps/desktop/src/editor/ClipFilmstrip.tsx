import { memo, useMemo } from "react";
import type { EditorAsset, EditorClip } from "./types";
import { sourceOffsetForClipElapsed } from "./project";

type Props = {
  clip: EditorClip;
  asset: EditorAsset;
  frames: string[];
  clipLengthSec: number;
  widthPx: number;
  heightPx: number;
};

/** Tope de cuadros por clip para no llenar el DOM al hacer mucho zoom. */
const MAX_TILES = 240;

/**
 * Tira de fotogramas como la del recorte: cada cuadro muestra el fotograma
 * de la fuente que cae bajo ese punto del clip, respetando recorte y
 * velocidad (incluidas las rampas).
 */
export const ClipFilmstrip = memo(function ClipFilmstrip({
  clip,
  asset,
  frames,
  clipLengthSec,
  widthPx,
  heightPx,
}: Props) {
  const tiles = useMemo(() => {
    if (frames.length === 0 || widthPx <= 0 || clipLengthSec <= 0) {
      return [];
    }
    const aspect =
      asset.width > 0 && asset.height > 0
        ? Math.min(2.4, Math.max(0.5, asset.width / asset.height))
        : 16 / 9;
    const natural = Math.max(24, heightPx * aspect);
    const count = Math.min(MAX_TILES, Math.max(1, Math.ceil(widthPx / natural)));
    const tileWidth = Math.max(natural, widthPx / count);
    const total = asset.durationSec > 0 ? asset.durationSec : clip.trimEndSec;
    const result: { left: number; width: number; src: string }[] = [];
    for (let index = 0; index < count; index += 1) {
      const left = index * tileWidth;
      if (left >= widthPx) {
        break;
      }
      const center = Math.min(widthPx, left + tileWidth / 2);
      const elapsed = (center / widthPx) * clipLengthSec;
      const source = clip.trimStartSec + sourceOffsetForClipElapsed(clip, elapsed);
      const frameIndex = Math.max(
        0,
        Math.min(
          frames.length - 1,
          Math.floor((source / Math.max(0.001, total)) * frames.length),
        ),
      );
      result.push({ left, width: tileWidth, src: frames[frameIndex] });
    }
    return result;
  }, [asset, clip, clipLengthSec, frames, heightPx, widthPx]);

  if (tiles.length === 0) {
    return null;
  }
  return (
    <div className="timeline-clip-filmstrip" aria-hidden="true">
      {tiles.map((tile, index) => (
        <img
          key={index}
          src={tile.src}
          alt=""
          draggable={false}
          style={{ left: tile.left, width: tile.width }}
        />
      ))}
    </div>
  );
});

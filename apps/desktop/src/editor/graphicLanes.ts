import type { EditorGraphic } from "./types";

export type GraphicLaneLayout = {
  laneById: Map<string, number>;
  laneCount: number;
};

const OVERLAP_EPSILON = 1e-6;

/**
 * Reparte los gráficos en carriles para que los que se solapan en el tiempo
 * no se tapen entre sí en la pista G1. El orden es estable: primero por
 * inicio, luego por fin y por id.
 */
export function packGraphicLanes(graphics: EditorGraphic[]): GraphicLaneLayout {
  const ordered = [...graphics].sort(
    (left, right) =>
      left.startSec - right.startSec ||
      left.endSec - right.endSec ||
      left.id.localeCompare(right.id),
  );
  const laneEnds: number[] = [];
  const laneById = new Map<string, number>();

  for (const graphic of ordered) {
    let lane = laneEnds.findIndex(
      (end) => graphic.startSec >= end - OVERLAP_EPSILON,
    );
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(graphic.endSec);
    } else {
      laneEnds[lane] = Math.max(laneEnds[lane], graphic.endSec);
    }
    laneById.set(graphic.id, lane);
  }

  return {
    laneById,
    laneCount: Math.max(1, laneEnds.length),
  };
}

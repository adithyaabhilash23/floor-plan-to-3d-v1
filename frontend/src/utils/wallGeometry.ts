import type { WallSegment } from "../types/building";

export interface WallMeshTransform {
  id: string;
  centerX: number;
  centerZ: number;
  length: number;
  thickness: number;
  rotationY: number;
  rawLength: number;
}

/**
 * Convert Canonical Building 2D wall segments into clean 3D box transforms in Three.js XZ space.
 * Extends horizontal walls at L-corners and trims meeting vertical ends so corners meet flush
 * without overlapping coplanar top faces (preventing Z-fighting).
 */
export function buildWallMeshTransforms(walls: WallSegment[]): WallMeshTransform[] {
  const horizontals = walls.filter((w) => Math.abs(w.y2 - w.y1) < 1e-4);
  const verticals = walls.filter((w) => Math.abs(w.x2 - w.x1) < 1e-4);

  return walls
    .map((wall) => {
      let x1 = wall.x1;
      let y1 = wall.y1;
      let x2 = wall.x2;
      let y2 = wall.y2;

      const rawLength = Math.hypot(x2 - x1, y2 - y1);
      if (rawLength < 0.02) return null;

      const isHorizontal = Math.abs(y2 - y1) < 1e-4;
      const isVertical = Math.abs(x2 - x1) < 1e-4;

      if (isHorizontal) {
        const leftFirst = x1 <= x2;
        let minX = Math.min(x1, x2);
        let maxX = Math.max(x1, x2);
        const y = y1;
        const tol = Math.max(wall.thickness_m * 0.9, 0.12);

        for (const v of verticals) {
          const vx = v.x1;
          const vMinY = Math.min(v.y1, v.y2);
          const vMaxY = Math.max(v.y1, v.y2);
          if (y >= vMinY - tol && y <= vMaxY + tol) {
            if (Math.abs(minX - vx) <= tol) {
              minX = vx - v.thickness_m * 0.5;
            }
            if (Math.abs(maxX - vx) <= tol) {
              maxX = vx + v.thickness_m * 0.5;
            }
          }
        }
        x1 = leftFirst ? minX : maxX;
        x2 = leftFirst ? maxX : minX;
      } else if (isVertical) {
        const topFirst = y1 <= y2;
        let minY = Math.min(y1, y2);
        let maxY = Math.max(y1, y2);
        const x = x1;
        const tol = Math.max(wall.thickness_m * 0.9, 0.12);

        for (const h of horizontals) {
          const hy = h.y1;
          const hMinX = Math.min(h.x1, h.x2);
          const hMaxX = Math.max(h.x1, h.x2);
          if (x >= hMinX - tol && x <= hMaxX + tol) {
            if (Math.abs(minY - hy) <= tol && maxY - minY > h.thickness_m * 1.5) {
              minY = hy + h.thickness_m * 0.5;
            }
            if (Math.abs(maxY - hy) <= tol && maxY - minY > h.thickness_m * 1.5) {
              maxY = hy - h.thickness_m * 0.5;
            }
          }
        }
        y1 = topFirst ? minY : maxY;
        y2 = topFirst ? maxY : minY;
      }

      const dx = x2 - x1;
      const dy = y2 - y1;
      const length = Math.hypot(dx, dy);
      if (length < 0.02) return null;

      return {
        id: wall.id,
        centerX: (x1 + x2) / 2,
        centerZ: (y1 + y2) / 2,
        length,
        thickness: wall.thickness_m,
        rotationY: -Math.atan2(dy, dx),
        rawLength,
      };
    })
    .filter((item): item is WallMeshTransform => item !== null);
}

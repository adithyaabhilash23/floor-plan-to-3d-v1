import * as THREE from "three";
import type { Polygon2D, WallSegment } from "../types/building";

/**
 * Build a Three.js Shape from a Canonical Building 2D polygon in centred metres.
 * Floor plan coordinates are (+X right, +Y down); mapping (x, -y) and rotating
 * the extruded mesh by [-PI/2, 0, 0] places vertices at world (x, y_extrude, y).
 */
export function polygonToThreeShape(poly: Polygon2D): THREE.Shape | null {
  if (!poly.outer || poly.outer.length < 3) return null;

  const outerPts = poly.outer.map(([x, y]) => new THREE.Vector2(x, -y));
  if (Math.abs(THREE.ShapeUtils.area(outerPts)) < 1e-5) return null;

  // Enforce CCW outer contour so extruded normals point outward cleanly.
  if (THREE.ShapeUtils.isClockWise(outerPts)) {
    outerPts.reverse();
  }

  const shape = new THREE.Shape(outerPts);
  for (const hole of poly.holes ?? []) {
    if (hole.length < 3) continue;
    const holePts = hole.map(([x, y]) => new THREE.Vector2(x, -y));
    if (Math.abs(THREE.ShapeUtils.area(holePts)) < 1e-5) continue;
    // Enforce CW winding for interior holes.
    if (!THREE.ShapeUtils.isClockWise(holePts)) {
      holePts.reverse();
    }
    shape.holes.push(new THREE.Path(holePts));
  }
  return shape;
}

/** Convert a Polygon2D (outer + holes) into an SVG path string using even-odd fill. */
export function polygonToSvgPath(poly: Polygon2D): string {
  const rings = [poly.outer, ...(poly.holes ?? [])];
  const parts: string[] = [];
  for (const ring of rings) {
    if (!ring || ring.length < 3) continue;
    const cmds = ring.map(([x, y], idx) => `${idx === 0 ? "M" : "L"}${x} ${y}`);
    cmds.push("Z");
    parts.push(cmds.join(" "));
  }
  return parts.join(" ");
}

/** Compute area (m²) and axis-aligned bounding dimensions for a polygon. */
export function computePolygonMetrics(poly: Polygon2D): {
  widthM: number;
  depthM: number;
  areaM2: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly.outer) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const outerArea = Math.abs(
    THREE.ShapeUtils.area(poly.outer.map(([x, y]) => new THREE.Vector2(x, y))),
  );
  let holeArea = 0;
  for (const hole of poly.holes ?? []) {
    if (hole.length >= 3) {
      holeArea += Math.abs(
        THREE.ShapeUtils.area(hole.map(([x, y]) => new THREE.Vector2(x, y))),
      );
    }
  }

  return {
    widthM: Number.isFinite(maxX - minX) ? maxX - minX : 0,
    depthM: Number.isFinite(maxY - minY) ? maxY - minY : 0,
    areaM2: Math.max(0, outerArea - holeArea),
  };
}

/** Convert a drawn wall segment into a 4-corner Polygon2D rectangle in metres. */
export function segmentToRectPolygon(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  thicknessM: number,
): Polygon2D | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.04) return null;

  const halfT = thicknessM * 0.5;
  const nx = (-dy / len) * halfT;
  const ny = (dx / len) * halfT;
  const r = (v: number) => Math.round(v * 1000) / 1000;

  return {
    id,
    outer: [
      [r(x1 + nx), r(y1 + ny)],
      [r(x2 + nx), r(y2 + ny)],
      [r(x2 - nx), r(y2 - ny)],
      [r(x1 - nx), r(y1 - ny)],
    ],
    holes: [],
  };
}

/** Snap endpoint (x2, y2) relative to (x1, y1) strictly to 0° (horizontal) or 90° (vertical). */
export function snapSegmentOrtho(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): [number, number] {
  const dx = Math.abs(x2 - x1);
  const dy = Math.abs(y2 - y1);
  return dx >= dy ? [x2, y1] : [x1, y2];
}

/** Estimate a sensible default wall thickness from existing WallSegments (fallback 0.20 m). */
export function medianWallThickness(walls: WallSegment[]): number {
  if (!walls.length) return 0.2;
  const sorted = walls.map((w) => w.thickness_m).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return Math.round(Math.min(0.45, Math.max(0.12, value)) * 100) / 100;
}

/** Generate a collision-free ID with the given prefix. */
export function nextElementId(prefix: string, existingIds: Iterable<string>): string {
  const taken = new Set(existingIds);
  let idx = 1;
  while (taken.has(`${prefix}_${idx}`)) {
    idx += 1;
  }
  return `${prefix}_${idx}`;
}

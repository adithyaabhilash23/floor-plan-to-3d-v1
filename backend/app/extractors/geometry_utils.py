"""Shared pure OpenCV/NumPy/Shapely geometry utilities for ``kelpod_hybrid``.

Consolidates canonical mask-to-polygon vectorization (with ±12° Manhattan edge
rectification) and wall-mask centerline skeletonization into straight segments,
with zero dependencies on PyTorch, Cairo, or legacy extractors.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Literal, TypedDict

import cv2
import numpy as np

from app.schemas import WallSegment

# Canonical 4-class mask taxonomy used across polygonization.
CLASS_NAMES: tuple[str, ...] = ("floor", "wall", "door", "window")
CLASS_TO_ID: dict[str, int] = {n: i for i, n in enumerate(CLASS_NAMES)}
FLOOR_ID: int = CLASS_TO_ID["floor"]    # 0
WALL_ID: int = CLASS_TO_ID["wall"]      # 1
DOOR_ID: int = CLASS_TO_ID["door"]      # 2
WINDOW_ID: int = CLASS_TO_ID["window"]  # 3

EXTRACT_CLASSES: tuple[str, ...] = ("wall", "door", "window")

CLOSING_KERNEL_PX: int = 3
APPROX_EPSILON_PX: float = 1.5
MIN_POLYGON_AREA_PX: float = 30.0
ORTHO_SNAP_DEG: float = 12.0
_SEGMENT_ORTHO_SNAP_DEG: float = 8.0


class PolygonDict(TypedDict):
    outer: list[list[float]]
    holes: list[list[list[float]]]


@dataclass
class _Segment2D:
    x1: float
    y1: float
    x2: float
    y2: float
    orientation: Literal["H", "V", "D"]

    @property
    def length(self) -> float:
        return math.hypot(self.x2 - self.x1, self.y2 - self.y1)


def _ring_is_valid(ring: list[list[float]], min_area_px: float) -> bool:
    """Validate non-self-intersection and minimum area for a rectified polygon ring."""
    if len(ring) < 3:
        return False
    try:
        from shapely.geometry import Polygon as ShapelyPolygon

        poly = ShapelyPolygon(ring)
        return bool(poly.is_valid and poly.area >= min_area_px)
    except Exception:
        area = 0.0
        n = len(ring)
        for i in range(n):
            x1, y1 = ring[i]
            x2, y2 = ring[(i + 1) % n]
            area += x1 * y2 - x2 * y1
        return abs(area) * 0.5 >= min_area_px


def _rectify_orthogonal_ring(
    ring: list[list[float]],
    *,
    snap_deg: float = ORTHO_SNAP_DEG,
    min_area_px: float = MIN_POLYGON_AREA_PX,
) -> list[list[float]]:
    """Snap near-horizontal/near-vertical edges within ±snap_deg to exact Manhattan axes.

    Removes zero-length duplicates and collinear intermediate vertices; safely falls back
    to the original ring if snapping would introduce a self-intersection or collapse area.
    """
    n = len(ring)
    if n < 3:
        return ring

    edge_kind: list[str] = []
    edge_len: list[float] = []
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        dx = x2 - x1
        dy = y2 - y1
        length = math.hypot(dx, dy)
        edge_len.append(length)
        if length < 1e-4:
            edge_kind.append("Z")
            continue
        ang = abs(math.degrees(math.atan2(dy, dx)))
        if ang <= snap_deg or abs(ang - 180.0) <= snap_deg:
            edge_kind.append("H")
        elif abs(ang - 90.0) <= snap_deg:
            edge_kind.append("V")
        else:
            edge_kind.append("D")

    pts = [[float(x), float(y)] for x, y in ring]

    def _snap_axis(kind: str, coord_idx: int) -> None:
        visited = [False] * n
        for start in range(n):
            if visited[start] or edge_kind[start] != kind:
                continue
            run_start = start
            steps = 0
            while steps < n and edge_kind[(run_start - 1) % n] == kind:
                run_start = (run_start - 1) % n
                steps += 1
            if steps == n:
                return

            run_edges: list[int] = []
            idx = run_start
            while edge_kind[idx] == kind and not visited[idx]:
                visited[idx] = True
                run_edges.append(idx)
                idx = (idx + 1) % n

            vert_ids: list[int] = []
            w_sum = 0.0
            w_tot = 0.0
            for ei in run_edges:
                v1 = ei
                v2 = (ei + 1) % n
                vert_ids.append(v1)
                vert_ids.append(v2)
                w = max(1e-3, edge_len[ei])
                w_sum += 0.5 * (pts[v1][coord_idx] + pts[v2][coord_idx]) * w
                w_tot += w
            if w_tot > 0:
                avg_val = w_sum / w_tot
                for vid in set(vert_ids):
                    pts[vid][coord_idx] = avg_val

    _snap_axis("H", 1)
    _snap_axis("V", 0)

    dedup: list[list[float]] = []
    for p in pts:
        if not dedup or math.hypot(p[0] - dedup[-1][0], p[1] - dedup[-1][1]) >= 0.5:
            dedup.append(p)
    if len(dedup) >= 2 and math.hypot(dedup[0][0] - dedup[-1][0], dedup[0][1] - dedup[-1][1]) < 0.5:
        dedup.pop()
    if len(dedup) < 3:
        return ring

    cleaned: list[list[float]] = []
    m = len(dedup)
    for i in range(m):
        prev_p = dedup[(i - 1) % m]
        cur_p = dedup[i]
        next_p = dedup[(i + 1) % m]
        v1x, v1y = cur_p[0] - prev_p[0], cur_p[1] - prev_p[1]
        v2x, v2y = next_p[0] - cur_p[0], next_p[1] - cur_p[1]
        l1 = math.hypot(v1x, v1y)
        l2 = math.hypot(v2x, v2y)
        if l1 < 0.5 or l2 < 0.5:
            continue
        cross = abs(v1x * v2y - v1y * v2x) / (l1 * l2)
        dot = (v1x * v2x + v1y * v2y) / (l1 * l2)
        if cross < 0.015 and dot > 0.0:
            continue
        cleaned.append([round(cur_p[0], 2), round(cur_p[1], 2)])

    if _ring_is_valid(cleaned, min_area_px):
        return cleaned
    return ring


def _approx(
    contour: np.ndarray,
    approx_epsilon_px: float,
    *,
    rectify_ortho: bool = True,
    min_area_px: float = MIN_POLYGON_AREA_PX,
) -> list[list[float]]:
    """Simplify a cv2 contour and apply optional ±12° Manhattan edge snapping."""
    simplified = cv2.approxPolyDP(contour, approx_epsilon_px, closed=True)
    ring = simplified.reshape(-1, 2).astype(float).tolist()
    if rectify_ortho and len(ring) >= 3:
        return _rectify_orthogonal_ring(ring, snap_deg=ORTHO_SNAP_DEG, min_area_px=min_area_px)
    return ring


def _polygons_for_class(
    mask: np.ndarray,
    class_id: int,
    *,
    closing_kernel_px: int = CLOSING_KERNEL_PX,
    approx_epsilon_px: float = APPROX_EPSILON_PX,
    min_polygon_area_px: float = MIN_POLYGON_AREA_PX,
) -> list[PolygonDict]:
    """Extract simplified Manhattan-rectified polygons (outer + holes) for one class."""
    binary = (mask == class_id).astype(np.uint8)
    if binary.sum() == 0:
        return []

    if closing_kernel_px > 0:
        kernel = cv2.getStructuringElement(
            cv2.MORPH_RECT, (closing_kernel_px, closing_kernel_px)
        )
        closed = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, kernel)
    else:
        closed = binary

    contours, hierarchy = cv2.findContours(closed, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    if hierarchy is None:
        return []
    hierarchy = hierarchy[0]

    holes_by_parent: dict[int, list[int]] = {}
    for i, (_, _, _, parent) in enumerate(hierarchy):
        if parent != -1:
            holes_by_parent.setdefault(parent, []).append(i)

    polygons: list[PolygonDict] = []
    for i, (_, _, _, parent) in enumerate(hierarchy):
        if parent != -1:
            continue
        if cv2.contourArea(contours[i]) < min_polygon_area_px:
            continue
        outer = _approx(contours[i], approx_epsilon_px, min_area_px=min_polygon_area_px)
        if len(outer) < 3:
            continue
        holes: list[list[list[float]]] = []
        for j in holes_by_parent.get(i, []):
            if cv2.contourArea(contours[j]) < min_polygon_area_px:
                continue
            ring = _approx(contours[j], approx_epsilon_px, min_area_px=min_polygon_area_px)
            if len(ring) >= 3:
                holes.append(ring)
        polygons.append({"outer": outer, "holes": holes})
    return polygons


def mask_to_polygons(
    mask: np.ndarray,
    *,
    closing_kernel_px: int = CLOSING_KERNEL_PX,
    approx_epsilon_px: float = APPROX_EPSILON_PX,
    min_polygon_area_px: float = MIN_POLYGON_AREA_PX,
) -> dict[str, list[PolygonDict]]:
    """Convert an HxW integer class mask into per-class vector polygons."""
    return {
        cls: _polygons_for_class(
            mask,
            CLASS_TO_ID[cls],
            closing_kernel_px=closing_kernel_px,
            approx_epsilon_px=approx_epsilon_px,
            min_polygon_area_px=min_polygon_area_px,
        )
        for cls in EXTRACT_CLASSES
    }


def _map_ring_to_source(
    ring: list[list[float]],
    content_rect: tuple[int, int, int, int],
    source_size: tuple[int, int],
) -> list[list[float]]:
    left, top, inner_w, inner_h = content_rect
    orig_w, orig_h = source_size
    sx = orig_w / inner_w
    sy = orig_h / inner_h
    return [
        [
            float(np.clip((x - left) * sx, 0.0, float(orig_w))),
            float(np.clip((y - top) * sy, 0.0, float(orig_h))),
        ]
        for x, y in ring
    ]


def map_polygons_to_source(
    polygons: dict[str, list[PolygonDict]],
    content_rect: tuple[int, int, int, int],
    source_size: tuple[int, int],
) -> dict[str, list[PolygonDict]]:
    """Remap canvas-space polygon coordinates back to original image pixels."""
    mapped: dict[str, list[PolygonDict]] = {}
    for cls, items in polygons.items():
        mapped[cls] = [
            {
                "outer": _map_ring_to_source(poly["outer"], content_rect, source_size),
                "holes": [
                    _map_ring_to_source(hole, content_rect, source_size)
                    for hole in poly["holes"]
                ],
            }
            for poly in items
        ]
    return mapped


def _estimate_wall_thickness(wall_mask: np.ndarray) -> float:
    """Estimate typical wall thickness in pixels via distance transform."""
    if not np.any(wall_mask):
        return 12.0
    dist = cv2.distanceTransform(wall_mask, cv2.DIST_L2, 5)
    dilated = cv2.dilate(dist, np.ones((3, 3), np.float32))
    ridge = dist[(wall_mask > 0) & (dist >= dilated * 0.95) & (dist >= 1.5)]
    if ridge.size == 0:
        vals = dist[wall_mask > 0]
        return float(np.clip(np.median(vals) * 2.0, 4.0, 40.0))
    return float(np.clip(np.median(ridge) * 2.0, 5.0, 42.0))


def _sample_segment_thickness(wall_mask: np.ndarray, seg: _Segment2D) -> float:
    """Sample local wall width perpendicular to segment midpoint."""
    h, w = wall_mask.shape
    mx = (seg.x1 + seg.x2) / 2.0
    my = (seg.y1 + seg.y2) / 2.0
    dx = seg.x2 - seg.x1
    dy = seg.y2 - seg.y1
    length = math.hypot(dx, dy)
    if length < 1e-3:
        return 0.0
    nx, ny = -dy / length, dx / length
    count = 0
    for offset in range(-22, 23):
        px = int(round(mx + nx * offset))
        py = int(round(my + ny * offset))
        if 0 <= px < w and 0 <= py < h:
            if wall_mask[py, px] > 0:
                count += 1
            elif abs(offset) > 2 and count > 0 and offset > 0:
                break
    return float(count) if count >= 3 else 0.0


def _zhang_suen_thin(binary_mask: np.ndarray) -> np.ndarray:
    """Fast vectorized Zhang-Suen thinning returning a 1px uint8 skeleton (0/255)."""
    img = (binary_mask > 0).astype(np.uint8)
    if not np.any(img):
        return np.zeros_like(binary_mask)

    padded = np.pad(img, 1, mode="constant", constant_values=0)
    changing = True
    iters = 0
    while changing and iters < 60:
        changing = False
        iters += 1
        for step in (0, 1):
            p2 = padded[:-2, 1:-1]
            p3 = padded[:-2, 2:]
            p4 = padded[1:-1, 2:]
            p5 = padded[2:, 2:]
            p6 = padded[2:, 1:-1]
            p7 = padded[2:, :-2]
            p8 = padded[1:-1, :-2]
            p9 = padded[:-2, :-2]
            center = padded[1:-1, 1:-1]

            neighbors = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
            transitions = (
                ((p2 == 0) & (p3 == 1)).astype(np.uint8)
                + ((p3 == 0) & (p4 == 1)).astype(np.uint8)
                + ((p4 == 0) & (p5 == 1)).astype(np.uint8)
                + ((p5 == 0) & (p6 == 1)).astype(np.uint8)
                + ((p6 == 0) & (p7 == 1)).astype(np.uint8)
                + ((p7 == 0) & (p8 == 1)).astype(np.uint8)
                + ((p8 == 0) & (p9 == 1)).astype(np.uint8)
                + ((p9 == 0) & (p2 == 1)).astype(np.uint8)
            )
            if step == 0:
                c1 = (p2 * p4 * p6) == 0
                c2 = (p4 * p6 * p8) == 0
            else:
                c1 = (p2 * p4 * p8) == 0
                c2 = (p2 * p6 * p8) == 0

            to_remove = (
                (center == 1)
                & (neighbors >= 2)
                & (neighbors <= 6)
                & (transitions == 1)
                & c1
                & c2
            )
            if np.any(to_remove):
                center[to_remove] = 0
                changing = True

    return (padded[1:-1, 1:-1] * 255).astype(np.uint8)


def _detect_hough_segments(
    skeleton: np.ndarray, shape: tuple[int, int], sens: float, wall_thick_px: float
) -> list[tuple[float, float, float, float]]:
    if not np.any(skeleton):
        return []
    h, w = shape
    scale_ref = max(h, w)
    min_line_len = max(14, int(round(scale_ref * (0.032 - 0.016 * sens))))
    max_line_gap = max(10, int(round(max(12.0, wall_thick_px * 1.1) + sens * 6)))
    hough_thresh = max(12, int(round(28 - sens * 14)))

    lines = cv2.HoughLinesP(
        skeleton,
        rho=2.0,
        theta=np.pi / 180.0,
        threshold=hough_thresh,
        minLineLength=min_line_len,
        maxLineGap=max_line_gap,
    )
    if lines is None:
        return []
    return [
        (float(x1), float(y1), float(x2), float(y2))
        for x1, y1, x2, y2 in lines.reshape(-1, 4)
    ]


def _snap_orthogonal_segments(
    segments: list[tuple[float, float, float, float]],
) -> list[_Segment2D]:
    snapped: list[_Segment2D] = []
    for x1, y1, x2, y2 in segments:
        dx = x2 - x1
        dy = y2 - y1
        if math.hypot(dx, dy) < 2.0:
            continue
        abs_angle = abs(math.degrees(math.atan2(dy, dx)))
        if (
            abs_angle <= _SEGMENT_ORTHO_SNAP_DEG
            or abs(abs_angle - 180.0) <= _SEGMENT_ORTHO_SNAP_DEG
        ):
            ym = 0.5 * (y1 + y2)
            sx1, sx2 = (x1, x2) if x1 <= x2 else (x2, x1)
            snapped.append(_Segment2D(sx1, ym, sx2, ym, "H"))
        elif abs(abs_angle - 90.0) <= _SEGMENT_ORTHO_SNAP_DEG:
            xm = 0.5 * (x1 + x2)
            sy1, sy2 = (y1, y2) if y1 <= y2 else (y2, y1)
            snapped.append(_Segment2D(xm, sy1, xm, sy2, "V"))
        else:
            if (x2, y2) < (x1, y1):
                x1, y1, x2, y2 = x2, y2, x1, y1
            snapped.append(_Segment2D(x1, y1, x2, y2, "D"))
    return snapped


def _gap_supported_by_mask(
    wall_mask: np.ndarray,
    axis: Literal["H", "V"],
    fixed_coord: float,
    start: float,
    end: float,
) -> bool:
    if end <= start:
        return True
    h, w = wall_mask.shape
    c = int(round(fixed_coord))
    a = max(0, int(round(start)))
    b = int(round(end))
    band = 4
    if axis == "H":
        b = min(w - 1, b)
        if b <= a:
            return True
        y0, y1 = max(0, c - band), min(h, c + band + 1)
        strip = np.any(wall_mask[y0:y1, a : b + 1] > 0, axis=0)
    else:
        b = min(h - 1, b)
        if b <= a:
            return True
        x0, x1 = max(0, c - band), min(w, c + band + 1)
        strip = np.any(wall_mask[a : b + 1, x0:x1] > 0, axis=1)
    return float(np.mean(strip)) >= 0.72 if strip.size > 0 else False


def _merge_axis_aligned(
    segs: list[_Segment2D],
    axis: Literal["H", "V"],
    cluster_tol: float,
    merge_gap: float,
    wall_mask: np.ndarray,
) -> list[_Segment2D]:
    if not segs:
        return []

    def coord(s: _Segment2D) -> float:
        return s.y1 if axis == "H" else s.x1

    def span(s: _Segment2D) -> tuple[float, float]:
        return (
            (min(s.x1, s.x2), max(s.x1, s.x2))
            if axis == "H"
            else (min(s.y1, s.y2), max(s.y1, s.y2))
        )

    segs_sorted = sorted(segs, key=coord)
    clusters: list[list[_Segment2D]] = [[segs_sorted[0]]]
    for seg in segs_sorted[1:]:
        mean_c = sum(coord(s) for s in clusters[-1]) / len(clusters[-1])
        if abs(coord(seg) - mean_c) <= cluster_tol:
            clusters[-1].append(seg)
        else:
            clusters.append([seg])

    result: list[_Segment2D] = []
    for cluster in clusters:
        intervals = sorted(
            [(span(s)[0], span(s)[1], coord(s), max(1.0, s.length)) for s in cluster],
            key=lambda item: item[0],
        )
        cur_a, cur_b, w_sum, w_tot = (
            intervals[0][0],
            intervals[0][1],
            intervals[0][2] * intervals[0][3],
            intervals[0][3],
        )
        for a, b, c, weight in intervals[1:]:
            avg_c_now = w_sum / w_tot
            can_merge = a <= cur_b + merge_gap or (
                a <= cur_b + merge_gap * 4.5
                and _gap_supported_by_mask(wall_mask, axis, avg_c_now, cur_b, a)
            )
            if can_merge:
                cur_b = max(cur_b, b)
                w_sum += c * weight
                w_tot += weight
            else:
                avg_c = w_sum / w_tot
                result.append(
                    _Segment2D(cur_a, avg_c, cur_b, avg_c, "H")
                    if axis == "H"
                    else _Segment2D(avg_c, cur_a, avg_c, cur_b, "V")
                )
                cur_a, cur_b, w_sum, w_tot = a, b, c * weight, weight

        avg_c = w_sum / w_tot
        result.append(
            _Segment2D(cur_a, avg_c, cur_b, avg_c, "H")
            if axis == "H"
            else _Segment2D(avg_c, cur_a, avg_c, cur_b, "V")
        )
    return result


def _merge_diagonals(
    segs: list[_Segment2D], cluster_tol: float, merge_gap: float
) -> list[_Segment2D]:
    if not segs:
        return []
    used = [False] * len(segs)
    merged: list[_Segment2D] = []
    for i, base in enumerate(segs):
        if used[i]:
            continue
        used[i] = True
        dx, dy = base.x2 - base.x1, base.y2 - base.y1
        length = math.hypot(dx, dy)
        if length < 1e-3:
            continue
        ux, uy = dx / length, dy / length
        nx, ny = -uy, ux

        group = [base]
        for j in range(i + 1, len(segs)):
            if used[j]:
                continue
            cand = segs[j]
            cdx, cdy = cand.x2 - cand.x1, cand.y2 - cand.y1
            clen = math.hypot(cdx, cdy)
            if clen < 1e-3:
                continue
            if abs((cdx / clen) * ux + (cdy / clen) * uy) < math.cos(math.radians(6.0)):
                continue
            if abs((cand.x1 - base.x1) * nx + (cand.y1 - base.y1) * ny) <= cluster_tol:
                group.append(cand)
                used[j] = True

        projs = []
        for s in group:
            t1 = (s.x1 - base.x1) * ux + (s.y1 - base.y1) * uy
            t2 = (s.x2 - base.x1) * ux + (s.y2 - base.y1) * uy
            projs.append((min(t1, t2), max(t1, t2)))
        projs.sort(key=lambda p: p[0])

        cur_a, cur_b = projs[0]
        for a, b in projs[1:]:
            if a <= cur_b + merge_gap:
                cur_b = max(cur_b, b)
            else:
                merged.append(
                    _Segment2D(
                        base.x1 + cur_a * ux,
                        base.y1 + cur_a * uy,
                        base.x1 + cur_b * ux,
                        base.y1 + cur_b * uy,
                        "D",
                    )
                )
                cur_a, cur_b = a, b
        merged.append(
            _Segment2D(
                base.x1 + cur_a * ux,
                base.y1 + cur_a * uy,
                base.x1 + cur_b * ux,
                base.y1 + cur_b * uy,
                "D",
            )
        )
    return merged


def _snap_corners_and_filter(
    segments: list[_Segment2D],
    shape: tuple[int, int],
    wall_thick_px: float,
    sens: float,
) -> list[_Segment2D]:
    h, w = shape
    snap_tol = max(10.0, wall_thick_px * 1.15)
    horizontals = [s for s in segments if s.orientation == "H"]
    verticals = [s for s in segments if s.orientation == "V"]

    for hs in horizontals:
        y = hs.y1
        for vs in verticals:
            if vs.y1 - snap_tol <= y <= vs.y2 + snap_tol:
                if abs(hs.x1 - vs.x1) <= snap_tol:
                    hs.x1 = vs.x1
                if abs(hs.x2 - vs.x1) <= snap_tol:
                    hs.x2 = vs.x1

    for vs in verticals:
        x = vs.x1
        for hs in horizontals:
            if hs.x1 - snap_tol <= x <= hs.x2 + snap_tol:
                if abs(vs.y1 - hs.y1) <= snap_tol:
                    vs.y1 = hs.y1
                if abs(vs.y2 - hs.y1) <= snap_tol:
                    vs.y2 = hs.y1

    min_len_px = max(24.0, max(h, w) * (0.044 - 0.020 * sens))
    kept = [s for s in segments if s.length >= min_len_px]
    kept.sort(key=lambda s: (round(min(s.y1, s.y2), 1), round(min(s.x1, s.x2), 1)))
    return kept


def mask_to_wall_segments(
    wall_binary: np.ndarray,
    *,
    source_size: tuple[int, int],
    cx: float,
    cy: float,
    scale: float,
    sensitivity: float = 0.5,
) -> list[WallSegment]:
    """Convert a binary wall mask into backward-compatible straight ``WallSegment``s in metres."""
    wall_mask = (wall_binary > 0).astype(np.uint8) * 255
    if not np.any(wall_mask):
        return []

    wall_mask = cv2.morphologyEx(
        wall_mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    )
    mh, mw = wall_mask.shape
    orig_w, orig_h = source_size
    sx = orig_w / float(max(1, mw))
    sy = orig_h / float(max(1, mh))
    px_to_m = ((sx + sy) * 0.5) * scale

    sens = float(np.clip(sensitivity, 0.1, 1.0))
    wall_thick_px = _estimate_wall_thickness(wall_mask)
    skeleton = _zhang_suen_thin(wall_mask)
    raw_segments = _detect_hough_segments(skeleton, (mh, mw), sens, wall_thick_px)
    snapped = _snap_orthogonal_segments(raw_segments)

    cluster_tol = max(8.0, wall_thick_px * 0.75)
    merge_gap = max(12.0, wall_thick_px * 0.95)
    merged: list[_Segment2D] = []
    merged.extend(
        _merge_axis_aligned(
            [s for s in snapped if s.orientation == "H"], "H", cluster_tol, merge_gap, wall_mask
        )
    )
    merged.extend(
        _merge_axis_aligned(
            [s for s in snapped if s.orientation == "V"], "V", cluster_tol, merge_gap, wall_mask
        )
    )
    merged.extend(
        _merge_diagonals([s for s in snapped if s.orientation == "D"], cluster_tol, merge_gap)
    )

    cleaned = _snap_corners_and_filter(merged, (mh, mw), wall_thick_px, sens)

    default_thick_m = round(float(np.clip(wall_thick_px * px_to_m, 0.12, 0.42)), 3)
    walls: list[WallSegment] = []
    for idx, seg in enumerate(cleaned, start=1):
        local_thick_px = _sample_segment_thickness(wall_mask, seg)
        thick_m = (
            round(float(np.clip(local_thick_px * px_to_m, 0.10, 0.45)), 3)
            if local_thick_px > 0
            else default_thick_m
        )
        ox1, oy1 = seg.x1 * sx, seg.y1 * sy
        ox2, oy2 = seg.x2 * sx, seg.y2 * sy
        walls.append(
            WallSegment(
                id=f"w_{idx}",
                x1=round((ox1 - cx) * scale, 3),
                y1=round((oy1 - cy) * scale, 3),
                x2=round((ox2 - cx) * scale, 3),
                y2=round((oy2 - cy) * scale, 3),
                thickness_m=thick_m,
            )
        )
    return walls

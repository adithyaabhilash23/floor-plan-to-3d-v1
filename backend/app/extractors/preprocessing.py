"""Shared image preprocessing helpers for floor plan extractors."""

from __future__ import annotations

import cv2
import numpy as np

# ImageNet-mean RGB canvas color used by CubiCasa5K / rivox_unet_extractor.
CUBICASA_BG_RGB: tuple[int, int, int] = (124, 116, 104)


def strip_colored_cad_rgb(
    rgb: np.ndarray,
    *,
    sat_thresh: int = 45,
    val_thresh: int = 40,
) -> np.ndarray:
    """Replace chromatic CAD annotations (S > 45, V > 40) with white, preserving dark/grey walls."""
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    colored_mask = (hsv[:, :, 1] > sat_thresh) & (hsv[:, :, 2] > val_thresh)
    if not np.any(colored_mask):
        return rgb
    cleaned = rgb.copy()
    cleaned[colored_mask] = (255, 255, 255)
    return cleaned


def strip_colored_cad_bgr(
    bgr: np.ndarray,
    *,
    sat_thresh: int = 45,
    val_thresh: int = 40,
) -> np.ndarray:
    """BGR variant of :func:`strip_colored_cad_rgb` for OpenCV pipelines."""
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    colored_mask = (hsv[:, :, 1] > sat_thresh) & (hsv[:, :, 2] > val_thresh)
    if not np.any(colored_mask):
        return bgr
    cleaned = bgr.copy()
    cleaned[colored_mask] = (255, 255, 255)
    return cleaned


def match_cubicasa_background_rgb(
    rgb: np.ndarray,
    *,
    threshold: int = 235,
    bg_rgb: tuple[int, int, int] = CUBICASA_BG_RGB,
) -> np.ndarray:
    """Flood-fill only the border-connected exterior near-white margin to CubiCasa grey.

    Enclosed interior rooms and white window frames remain crisp white (255, 255, 255).
    """
    near_white = (
        (rgb[:, :, 0] > threshold)
        & (rgb[:, :, 1] > threshold)
        & (rgb[:, :, 2] > threshold)
    ).astype(np.uint8)
    if not np.any(near_white):
        return rgb

    _, labels = cv2.connectedComponents(near_white, connectivity=4)
    border_labels = np.unique(
        np.concatenate([labels[0, :], labels[-1, :], labels[:, 0], labels[:, -1]])
    )
    border_labels = border_labels[border_labels != 0]
    if border_labels.size == 0:
        return rgb

    exterior_mask = np.isin(labels, border_labels)
    remapped = rgb.copy()
    remapped[exterior_mask] = bg_rgb
    return remapped


def prune_wall_islands(
    binary_mask: np.ndarray,
    *,
    min_area_ratio: float = 0.002,
    min_abs_area_px: int = 60,
    elongation_ratio: float = 4.0,
) -> np.ndarray:
    """Remove tiny speckles/noise and distant exterior fragments without dropping valid split walls.

    Wide windows and doorways naturally break real exterior walls into disconnected segments,
    so structural components inside/near the main building footprint are always preserved.
    """
    fg = (binary_mask > 0).astype(np.uint8)
    if not np.any(fg):
        return np.zeros_like(binary_mask)

    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    if num_labels <= 1:
        return binary_mask

    h, w = fg.shape
    max_dim = float(max(h, w))

    comps: list[tuple[int, int, int, int, int, int]] = []
    total_wall_area = 0
    for lbl in range(1, num_labels):
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        x = int(stats[lbl, cv2.CC_STAT_LEFT])
        y = int(stats[lbl, cv2.CC_STAT_TOP])
        bw = int(stats[lbl, cv2.CC_STAT_WIDTH])
        bh = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        comps.append((lbl, area, x, y, bw, bh))
        total_wall_area += area

    if total_wall_area == 0:
        return np.zeros_like(binary_mask)

    comps.sort(key=lambda c: c[1], reverse=True)
    largest_lbl, _, lx, ly, lbw, lbh = comps[0]

    # Drop only genuinely tiny speckles (below max of absolute threshold or 0.2% of total wall area)
    # unless clearly elongated like a thin partition segment.
    min_speckle_area = max(min_abs_area_px, int(round(total_wall_area * min_area_ratio)))
    min_elong_span = max(16, int(round(max_dim * 0.035)))

    non_speckle: list[tuple[int, int, int, int, int, int]] = []
    for comp in comps:
        lbl, area, x, y, bw, bh = comp
        long_side = max(bw, bh)
        short_side = max(1, min(bw, bh))
        aspect = long_side / float(short_side)
        if area >= min_speckle_area or (aspect >= elongation_ratio and long_side >= min_elong_span):
            non_speckle.append(comp)

    if not non_speckle:
        return np.zeros_like(binary_mask)

    # Grow the building envelope from the largest wall component, jumping wide window/door gaps
    # (~14% of image span) so disconnected valid exterior walls are always absorbed.
    fx1, fy1, fx2, fy2 = lx, ly, lx + lbw, ly + lbh
    seed_labels: set[int] = {largest_lbl}
    join_gap = max(36, int(round(max_dim * 0.14)))
    substantial_thresh = max(min_speckle_area * 2, int(round(total_wall_area * 0.012)))

    changed = True
    while changed:
        changed = False
        for lbl, area, x, y, bw, bh in non_speckle:
            if lbl in seed_labels or area < substantial_thresh:
                continue
            cx1, cy1, cx2, cy2 = x, y, x + bw, y + bh
            near_x = cx1 <= fx2 + join_gap and cx2 >= fx1 - join_gap
            near_y = cy1 <= fy2 + join_gap and cy2 >= fy1 - join_gap
            if near_x and near_y:
                seed_labels.add(lbl)
                fx1 = min(fx1, cx1)
                fy1 = min(fy1, cy1)
                fx2 = max(fx2, cx2)
                fy2 = max(fy2, cy2)
                changed = True

    # Expand footprint with generous margin; only drop fragments completely outside it.
    fp_margin = max(24, int(round(max(fx2 - fx1, fy2 - fy1) * 0.10)))
    ex1, ey1, ex2, ey2 = fx1 - fp_margin, fy1 - fp_margin, fx2 + fp_margin, fy2 + fp_margin

    kept = np.zeros_like(binary_mask)
    fg_val = int(binary_mask.max()) if binary_mask.max() > 0 else 1

    for lbl, area, x, y, bw, bh in non_speckle:
        if lbl in seed_labels:
            kept[labels == lbl] = fg_val
            continue
        cx1, cy1, cx2, cy2 = x, y, x + bw, y + bh
        overlaps_footprint = not (cx2 < ex1 or cx1 > ex2 or cy2 < ey1 or cy1 > ey2)
        if overlaps_footprint:
            kept[labels == lbl] = fg_val

    return kept


def clean_wall_mask_morph(
    wall_mask: np.ndarray,
    *,
    kernel_px: int = 3,
) -> np.ndarray:
    """Shave off ragged diagonal protrusions (e.g. door swing-arc blobs) via mild rect open/close."""
    fg = (wall_mask > 0).astype(np.uint8)
    if not np.any(fg):
        return fg
    k = cv2.getStructuringElement(cv2.MORPH_RECT, (kernel_px, kernel_px))
    opened = cv2.morphologyEx(fg, cv2.MORPH_OPEN, k)
    closed = cv2.morphologyEx(opened, cv2.MORPH_CLOSE, k)
    return closed


def recover_straight_walls(
    cleaned_gray: np.ndarray,
    wall_mask: np.ndarray,
    door_mask: np.ndarray,
    window_mask: np.ndarray,
    *,
    dark_thresh: int = 140,
    opening_dilate_px: int = 5,
) -> np.ndarray:
    """Recover thin straight H/V interior partition walls missed by segmentation.

    Uses 1D horizontal ``(L, 1)`` and vertical ``(1, L)`` morphological openings on dark
    structural strokes inside the main building bounding box so straight walls survive
    while curved door swing arcs and small symbols are eliminated.
    """
    h, w = wall_mask.shape[:2]
    if cleaned_gray.shape[:2] != (h, w):
        gray = cv2.resize(cleaned_gray, (w, h), interpolation=cv2.INTER_AREA)
    else:
        gray = cleaned_gray

    # Restrict recovery to the main building bounding box (with modest padding for outer walls).
    ys, xs = np.where(wall_mask > 0)
    if xs.size == 0 or ys.size == 0:
        bx1, by1, bx2, by2 = 0, 0, w, h
    else:
        pad = max(12, int(round(0.03 * max(h, w))))
        bx1 = max(0, int(xs.min()) - pad)
        by1 = max(0, int(ys.min()) - pad)
        bx2 = min(w, int(xs.max()) + 1 + pad)
        by2 = min(h, int(ys.max()) + 1 + pad)

    dark = np.zeros((h, w), dtype=np.uint8)
    dark[by1:by2, bx1:bx2] = (gray[by1:by2, bx1:bx2] < dark_thresh).astype(np.uint8)
    if not np.any(dark):
        return (wall_mask > 0).astype(np.uint8)

    line_len = max(24, int(0.025 * max(h, w)))
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (line_len, 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, line_len))

    h_lines = cv2.morphologyEx(dark, cv2.MORPH_OPEN, h_kernel)
    v_lines = cv2.morphologyEx(dark, cv2.MORPH_OPEN, v_kernel)
    recovered = cv2.bitwise_or(h_lines, v_lines)

    if np.any(recovered):
        # Ensure thin 1-2 px CAD partitions survive contour area filtering in polygonization.
        recovered = cv2.morphologyEx(
            recovered, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
        )
        recovered = cv2.dilate(
            recovered, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)), iterations=1
        )

    # Clear recovered pixels overlapping doors/windows (dilated 2-3 px) so openings stay crisp.
    openings = ((door_mask > 0) | (window_mask > 0)).astype(np.uint8)
    if np.any(openings):
        dil_k = cv2.getStructuringElement(
            cv2.MORPH_RECT, (opening_dilate_px, opening_dilate_px)
        )
        opening_excl = cv2.dilate(openings, dil_k)
        recovered[opening_excl > 0] = 0

    return cv2.bitwise_or((wall_mask > 0).astype(np.uint8), recovered)

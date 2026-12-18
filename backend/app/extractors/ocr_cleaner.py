"""Save-then-erase OCR cleaner for architectural floor plans using RapidOCR (CPU ONNX)."""

from __future__ import annotations

from dataclasses import dataclass
import re
import threading

import cv2
import numpy as np

from app.schemas import RoomLabel

# Exact architectural room keywords requested for RIVOX 2.0 fire-announcement tagging.
_ROOM_KEYWORDS: tuple[str, ...] = (
    "BEDROOM",
    "BED",
    "LIVING",
    "HALL",
    "DRAWING",
    "DINING",
    "KITCHEN",
    "TOILET",
    "BATHROOM",
    "BATH",
    "W.C",
    "WC",
    "LOBBY",
    "CORRIDOR",
    "PASSAGE",
    "STAIRCASE",
    "STAIRS",
    "STAIR",
    "VERANDAH",
    "VERANDA",
    "VER",
    "BALCONY",
    "STORE",
    "OFFICE",
    "STUDY",
    "POOJA",
    "POJA",
    "PUJA",
    "FOYER",
    "UTILITY",
    "ENTRY",
    "ENTRANCE",
    "EXIT",
    "GARAGE",
    "PARKING",
    "MASTER",
    "GUEST",
    "DRESS",
    "TERRACE",
    "PORCH",
    "HALLWAY",
    "CONFERENCE ROOM",
    "CONFERENCE",
    "SERVER ROOM",
    "SERVER",
    "ARCHIVE",
    "RECEPTION",
    "SECURITY",
    "CAFETERIA",
    "CLINIC",
    "STORAGE",
    "RESTROOM",
)

# Multi-word or unambiguous non-room CAD title/road strings that must NEVER become room tags.
_EXCLUDE_SUBSTRINGS: tuple[str, ...] = (
    "WIDE ROAD",
    "GROUND FLOOR PLAN",
    "FIRST FLOOR PLAN",
    "SECOND FLOOR PLAN",
    "THIRD FLOOR PLAN",
    "FLOOR PLAN",
    "TYPICAL FLOOR",
    "SITE PLAN",
    "KEY PLAN",
    "LAYOUT PLAN",
    "PLOT AREA",
    "BUILT UP",
    "CARPET AREA",
    "DRAWN BY",
    "CHECKED BY",
    "TITLE BLOCK",
    "COMPOUND WALL",
)

_EXCLUDE_WORDS: frozenset[str] = frozenset(
    {
        "ROAD",
        "SCALE",
        "NORTH",
        "SOUTH",
        "EAST",
        "WEST",
        "DATE",
        "TITLE",
        "SHEET",
        "DWG",
        "REV",
        "CLIENT",
        "PROJECT",
        "ARCHITECT",
        "ELEVATION",
        "SECTION",
        "NOTES",
        "LEGEND",
        "SETBACK",
        "SQFT",
        "SQM",
    }
)

# Door/window tags (e.g., D1, W2, V1, MD1, SD-2) and dimension patterns (e.g., 10'-0" x 12'-0", 12x10).
_DOOR_WIN_CODE_RE = re.compile(r"^\s*(?:MD|SD|FD|FW|CW|[DWV])\s*-?\s*\d+[A-Z]?\s*$", re.IGNORECASE)
_DIMENSION_TAIL_RE = re.compile(
    r"[\s(\[,-]*\d+\s*(?:'|\"|ft|in|mm|cm|m)?\s*[-–.]?\s*\d*\s*(?:'|\"|'')?\s*[xX×]\s*\d+.*$",
    re.IGNORECASE,
)
_HAS_DIMENSION_RE = re.compile(
    r"(?:\d+\s*['′]\s*-?\s*\d*\s*[\"″]?)|(?:\d+(?:\.\d+)?\s*[xX×]\s*\d+(?:\.\d+)?)|(?:\b\d+(?:\.\d+)?\s*(?:mm|cm|ft|mtr|m)\b)",
    re.IGNORECASE,
)
_WORD_BOUNDARY_CACHE: dict[str, re.Pattern[str]] = {
    kw: re.compile(rf"(?<![A-Z0-9]){re.escape(kw)}(?![A-Z0-9])") for kw in _ROOM_KEYWORDS
}

_ACRONYM_MAP: dict[str, str] = {
    "WC": "WC",
    "W.C": "WC",
    "W.C.": "WC",
    "TOILET": "Toilet",
    "VER": "Veranda",
}

_ocr_lock = threading.Lock()
_shared_ocr = None


def _get_shared_ocr():
    """Lazy-load RapidOCR once on CPU ONNX Runtime (zero GPU VRAM)."""
    global _shared_ocr
    if _shared_ocr is None:
        with _ocr_lock:
            if _shared_ocr is None:
                from rapidocr_onnxruntime import RapidOCR

                _shared_ocr = RapidOCR()
    return _shared_ocr


@dataclass
class _RawOCRBox:
    text: str
    confidence: float
    x1: float
    y1: float
    x2: float
    y2: float

    @property
    def width(self) -> float:
        return max(1.0, self.x2 - self.x1)

    @property
    def height(self) -> float:
        return max(1.0, self.y2 - self.y1)

    @property
    def cx(self) -> float:
        return 0.5 * (self.x1 + self.x2)

    @property
    def cy(self) -> float:
        return 0.5 * (self.y1 + self.y2)


@dataclass
class DetectedRoomPx:
    """Room label detected in original image pixel coordinates."""

    name: str
    ocr_raw: str
    x_px: float
    y_px: float
    confidence: float


@dataclass
class OCRCleanResult:
    """Output of OCR save-then-erase pass."""

    cleaned_rgb: np.ndarray
    rooms: list[DetectedRoomPx]
    boxes_erased: int


def _is_mergeable_word_box(box: _RawOCRBox) -> bool:
    """Return True if a box looks like pure label words (not dimensions or door/window codes)."""
    t = box.text.strip()
    if not t:
        return False
    if _DOOR_WIN_CODE_RE.match(t):
        return False
    if _HAS_DIMENSION_RE.search(t):
        return False
    # Reject strings containing quotes/foot-inch marks or dominated by digits.
    if any(ch in t for ch in ("'", '"', "′", "″", "×")):
        return False
    letters = sum(1 for ch in t if ch.isalpha())
    digits = sum(1 for ch in t if ch.isdigit())
    return letters >= 2 and digits == 0


def _merge_multiline_word_boxes(boxes: list[_RawOCRBox]) -> list[_RawOCRBox]:
    """Merge stacked or split room words (e.g. 'BED' above 'ROOM', 'LIVING' above 'ROOM')."""
    word_boxes = [b for b in boxes if _is_mergeable_word_box(b)]
    if len(word_boxes) <= 1:
        return word_boxes

    # Sort top-to-bottom, left-to-right.
    ordered = sorted(word_boxes, key=lambda b: (b.cy, b.cx))
    used = [False] * len(ordered)
    merged: list[_RawOCRBox] = []

    for i, base in enumerate(ordered):
        if used[i]:
            continue
        used[i] = True
        group = [base]
        gx1, gy1, gx2, gy2 = base.x1, base.y1, base.x2, base.y2
        ref_h = base.height

        changed = True
        while changed:
            changed = False
            for j, cand in enumerate(ordered):
                if used[j]:
                    continue
                # Similar font size check avoids merging room title with tiny footnotes.
                ratio = cand.height / max(ref_h, 1.0)
                if not (0.55 <= ratio <= 1.8):
                    continue

                gcx = 0.5 * (gx1 + gx2)
                gcy = 0.5 * (gy1 + gy2)
                gw = max(1.0, gx2 - gx1)
                gh = max(1.0, gy2 - gy1)

                # Vertical stack: cand directly below (or slightly overlapping) group.
                v_gap = cand.y1 - gy2
                overlap_x = min(gx2, cand.x2) - max(gx1, cand.x1)
                x_aligned = (
                    abs(cand.cx - gcx) <= max(gw, cand.width) * 0.65
                    or overlap_x >= 0.35 * min(gw, cand.width)
                )
                is_below = (
                    x_aligned
                    and -0.35 * min(ref_h, cand.height) <= v_gap <= max(ref_h, cand.height) * 0.95
                )

                # Horizontal same-line split: e.g. 'LIVING' next to 'ROOM'.
                h_gap = max(cand.x1 - gx2, gx1 - cand.x2)
                y_aligned = abs(cand.cy - gcy) <= 0.45 * max(ref_h, cand.height)
                is_adjacent = y_aligned and -0.2 * min(gw, cand.width) <= h_gap <= max(ref_h, cand.height) * 1.4

                if is_below or is_adjacent:
                    group.append(cand)
                    used[j] = True
                    gx1 = min(gx1, cand.x1)
                    gy1 = min(gy1, cand.y1)
                    gx2 = max(gx2, cand.x2)
                    gy2 = max(gy2, cand.y2)
                    ref_h = max(ref_h, cand.height)
                    changed = True

        # Keep merged string bounded (max 3 tokens) to avoid swallowing distant text blocks.
        if len(group) > 3:
            merged.extend(group)
            continue

        # Sort tokens row-by-row (top-to-bottom, then left-to-right within same row).
        avg_h = sum(b.height for b in group) / len(group)
        group.sort(key=lambda b: (round(b.cy / max(avg_h * 0.6, 1.0)), b.x1))
        combined_text = " ".join(b.text.strip() for b in group if b.text.strip())
        avg_conf = sum(b.confidence for b in group) / len(group)
        merged.append(_RawOCRBox(combined_text, avg_conf, gx1, gy1, gx2, gy2))

    return merged


def _clean_ocr_text(raw: str) -> str:
    """Normalize punctuation and strip any trailing dimension snippet."""
    text = re.sub(r"\s+", " ", raw.strip())
    # Strip trailing dimensions if OCR stuck them on the end of a room word (e.g. "BEDROOM 10'x12'").
    stripped = _DIMENSION_TAIL_RE.sub("", text).strip(" -–:.,;/|()[]")
    return stripped if len(stripped) >= 2 else text


def _format_room_name(upper_text: str) -> str:
    """Turn raw uppercase room text into clean human-readable title case."""
    normalized = upper_text.replace("BED ROOM", "BEDROOM").replace("BATH ROOM", "BATHROOM")
    normalized = normalized.replace("WASH ROOM", "WASHROOM").replace("STORE ROOM", "STOREROOM")
    normalized = normalized.replace("W.C.", "WC").replace("W.C", "WC")
    tokens = re.findall(r"[A-Za-z0-9.]+", normalized)
    formatted: list[str] = []
    for tok in tokens:
        if tok in _ACRONYM_MAP:
            formatted.append(_ACRONYM_MAP[tok])
        elif tok == "BEDROOM":
            formatted.append("Bedroom")
        elif tok == "BATHROOM":
            formatted.append("Bathroom")
        elif tok == "WASHROOM":
            formatted.append("Washroom")
        elif tok == "STOREROOM":
            formatted.append("Storeroom")
        elif tok in ("ROOM", "HALL", "LIVING", "DINING", "KITCHEN", "DRAWING"):
            formatted.append(tok.title())
        else:
            formatted.append(tok.title())
    return " ".join(formatted).strip()


def _classify_room_label(raw_text: str) -> str | None:
    """Return a clean room display name if ``raw_text`` is a room label, else ``None``."""
    cleaned = _clean_ocr_text(raw_text)
    if not cleaned:
        return None
    upper = cleaned.upper()
    if _DOOR_WIN_CODE_RE.match(upper):
        return None
    if _HAS_DIMENSION_RE.search(upper) and not any(
        _WORD_BOUNDARY_CACHE[kw].search(upper) for kw in _ROOM_KEYWORDS
    ):
        return None

    # Drop road/title/plan strings unconditionally.
    for phrase in _EXCLUDE_SUBSTRINGS:
        if phrase in upper:
            return None

    words = set(re.findall(r"[A-Z]+", upper))
    if not words:
        return None

    # Check room keyword presence (exact word boundary).
    matched_kw = [kw for kw in _ROOM_KEYWORDS if _WORD_BOUNDARY_CACHE[kw].search(upper)]
    if not matched_kw:
        return None

    # Reject if explicitly marked as a road/scale/title/elevation/section label.
    if words & _EXCLUDE_WORDS:
        return None

    # Keep only alphabetic words and short room-number suffixes (e.g. "BEDROOM 1").
    cleaned_alpha = re.sub(r"[^A-Za-z0-9.\s&/-]", " ", cleaned)
    cleaned_alpha = re.sub(r"\s+", " ", cleaned_alpha).strip()
    if not cleaned_alpha:
        return None

    return _format_room_name(cleaned_alpha.upper())


def _sample_local_bg_rgb(
    rgb: np.ndarray,
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    ring_px: int = 3,
) -> tuple[int, int, int]:
    """Sample a safe bright-half border median around a box so nearby walls never darken the fill."""
    h, w = rgb.shape[:2]
    ox1 = max(0, x1 - ring_px)
    oy1 = max(0, y1 - ring_px)
    ox2 = min(w, x2 + ring_px)
    oy2 = min(h, y2 + ring_px)

    patch = rgb[oy1:oy2, ox1:ox2]
    if patch.size == 0:
        return (255, 255, 255)

    mask = np.ones((oy2 - oy1, ox2 - ox1), dtype=bool)
    mask[(y1 - oy1) : (y2 - oy1), (x1 - ox1) : (x2 - ox1)] = False
    ring_pixels = patch[mask]
    if ring_pixels.size == 0:
        return (255, 255, 255)

    lum = ring_pixels.mean(axis=1)
    bright_cutoff = float(np.percentile(lum, 50))
    bright_pixels = ring_pixels[lum >= bright_cutoff]
    if bright_pixels.size == 0:
        return (255, 255, 255)

    med = np.median(bright_pixels, axis=0)
    r, g, b = int(round(med[0])), int(round(med[1])), int(round(med[2]))
    # Snap near-white or unexpectedly dark samples cleanly to pure white.
    if (r >= 235 and g >= 235 and b >= 235) or (0.299 * r + 0.587 * g + 0.114 * b < 120):
        return (255, 255, 255)
    return (r, g, b)


def map_rooms_to_metres(
    rooms: list[DetectedRoomPx],
    *,
    crop_offset_xy: tuple[float, float],
    crop_size_wh: tuple[float, float],
    scale: float,
    resize_xy: tuple[float, float] = (1.0, 1.0),
) -> list[RoomLabel]:
    """Convert pixel-space room centres into centred real-world metres matching walls/polygons."""
    ox, oy = crop_offset_xy
    cw, ch = crop_size_wh
    rx, ry = resize_xy
    cx = cw / 2.0
    cy = ch / 2.0
    half_w = cx * scale + 0.2
    half_d = cy * scale + 0.2

    mapped: list[RoomLabel] = []
    for room in rooms:
        px = room.x_px * rx - ox
        py = room.y_px * ry - oy
        x_m = round((px - cx) * scale, 3)
        y_m = round((py - cy) * scale, 3)
        # Drop stray labels that ended up outside the cropped building footprint.
        if abs(x_m) > half_w or abs(y_m) > half_d:
            continue
        mapped.append(
            RoomLabel(
                id=f"room_{len(mapped) + 1}",
                name=room.name,
                x_m=x_m,
                y_m=y_m,
                confidence=round(float(np.clip(room.confidence, 0.0, 1.0)), 3),
                ocr_raw=room.ocr_raw,
            )
        )
    return mapped


class FloorPlanOCRCleaner:
    """Thread-safe RapidOCR save-then-erase preprocessor for architectural floor plans."""

    def __init__(self, *, box_pad_px: int = 5, min_confidence: float = 0.35) -> None:
        self.box_pad_px = box_pad_px
        self.min_confidence = min_confidence

    def clean(self, rgb: np.ndarray) -> OCRCleanResult:
        """Detect all text boxes, save classified room labels, and erase all text on a copy."""
        h, w = rgb.shape[:2]
        ocr_engine = _get_shared_ocr()

        # Pass BGR to match RapidOCR's default OpenCV channel order.
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        raw_result, _ = ocr_engine(bgr)

        if not raw_result:
            return OCRCleanResult(cleaned_rgb=rgb.copy(), rooms=[], boxes_erased=0)

        boxes: list[_RawOCRBox] = []
        for entry in raw_result:
            if not entry or len(entry) < 3:
                continue
            quad, text, score = entry[0], str(entry[1]), float(entry[2])
            if not text.strip() or score < self.min_confidence:
                continue
            pts = np.asarray(quad, dtype=np.float32)
            x1 = float(np.clip(pts[:, 0].min(), 0.0, float(w)))
            y1 = float(np.clip(pts[:, 1].min(), 0.0, float(h)))
            x2 = float(np.clip(pts[:, 0].max(), 0.0, float(w)))
            y2 = float(np.clip(pts[:, 1].max(), 0.0, float(h)))
            if x2 - x1 < 2 or y2 - y1 < 2:
                continue
            boxes.append(_RawOCRBox(text=text, confidence=score, x1=x1, y1=y1, x2=x2, y2=y2))

        if not boxes:
            return OCRCleanResult(cleaned_rgb=rgb.copy(), rooms=[], boxes_erased=0)

        # 1. Merge nearby multi-line / split room words and classify room labels.
        merged_candidates = _merge_multiline_word_boxes(boxes)
        rooms: list[DetectedRoomPx] = []
        seen_keys: set[tuple[str, int, int]] = set()
        for cand in merged_candidates:
            name = _classify_room_label(cand.text)
            if not name:
                continue
            dedup_key = (name.upper(), int(round(cand.cx / 25.0)), int(round(cand.cy / 25.0)))
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)
            rooms.append(
                DetectedRoomPx(
                    name=name,
                    ocr_raw=cand.text.strip(),
                    x_px=cand.cx,
                    y_px=cand.cy,
                    confidence=cand.confidence,
                )
            )

        # Also check any individual raw box that had a room word paired with trailing dims
        # (so e.g. "BEDROOM 10'-0\"x12'-0\"" still gets saved cleanly as "Bedroom").
        for raw_box in boxes:
            if _is_mergeable_word_box(raw_box):
                continue
            name = _classify_room_label(raw_box.text)
            if not name:
                continue
            # Avoid duplicating a room already captured via merging.
            if any(
                r.name.upper() == name.upper()
                and abs(r.x_px - raw_box.cx) < 60
                and abs(r.y_px - raw_box.cy) < 60
                for r in rooms
            ):
                continue
            rooms.append(
                DetectedRoomPx(
                    name=name,
                    ocr_raw=raw_box.text.strip(),
                    x_px=raw_box.cx,
                    y_px=raw_box.cy,
                    confidence=raw_box.confidence,
                )
            )

        # 2. Erase EVERY detected text box (rooms + noise) on a temporary copy ONLY.
        cleaned = rgb.copy()
        pad = self.box_pad_px
        for box in boxes:
            px1 = max(0, int(np.floor(box.x1)) - pad)
            py1 = max(0, int(np.floor(box.y1)) - pad)
            px2 = min(w, int(np.ceil(box.x2)) + pad)
            py2 = min(h, int(np.ceil(box.y2)) + pad)
            fill_rgb = _sample_local_bg_rgb(rgb, px1, py1, px2, py2)
            cleaned[py1:py2, px1:px2] = fill_rgb

        return OCRCleanResult(
            cleaned_rgb=cleaned,
            rooms=rooms,
            boxes_erased=len(boxes),
        )

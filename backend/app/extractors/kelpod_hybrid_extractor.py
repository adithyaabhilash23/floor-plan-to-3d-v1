"""Hybrid floor plan extractor combining ``kelpod-seg`` ONNX + ``floorcad-yolov8n-detect``."""

from __future__ import annotations

import base64
from dataclasses import dataclass
from io import BytesIO
import json
import os
from pathlib import Path
import threading
import time

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw, ImageOps
import torch

from app.extractors.base import BaseFloorPlanExtractor
from app.extractors.geometry_utils import (
    DOOR_ID as _CANON_DOOR_ID,
    FLOOR_ID,
    WALL_ID as _CANON_WALL_ID,
    WINDOW_ID as _CANON_WINDOW_ID,
    map_polygons_to_source,
    mask_to_polygons,
    mask_to_wall_segments,
)
from app.extractors.ocr_cleaner import DetectedRoomPx, FloorPlanOCRCleaner, map_rooms_to_metres
from app.extractors.preprocessing import (
    clean_wall_mask_morph,
    prune_wall_islands as prune_wall_islands_mask,
    recover_straight_walls,
    strip_colored_cad_rgb,
)
from app.schemas import (
    BoundsM,
    BuildingPolygons,
    CanonicalBuildingResponse,
    DetailLevel,
    Polygon2D,
)

_BACKEND_DIR = Path(__file__).resolve().parents[2]
_KELPOD_DIR = _BACKEND_DIR / "weights" / "kelpod"
_KELPOD_ONNX = _KELPOD_DIR / "model.onnx"
_KELPOD_META = _KELPOD_DIR / "best_meta.json"
_FLOORCAD_PT = _BACKEND_DIR / "weights" / "floorcad" / "floorcad-yolov8n-detect.pt"

_OVERLAY_COLORS_RGB: dict[str, tuple[tuple[int, int, int], tuple[int, int, int], int]] = {
    "wall": ((37, 99, 235), (29, 78, 216), 95),
    "door": ((245, 158, 11), (180, 83, 9), 145),
    "window": ((6, 182, 212), (14, 116, 144), 145),
}

# Single source of truth for kelpod_hybrid resolution / YOLO imgsz presets.
# All dimensions are exact multiples of 32 for both YOLOv8n and Kelpod ONNX.
DETAIL_PRESETS: dict[DetailLevel, tuple[int, float, int, int]] = {
    # detail_level: (yolo_imgsz, yolo_conf, kelpod_max_side, kelpod_wide_cap)
    # Note: "ultra" runs batched 2x2 overlapping tiles at native imgsz=640 + class-aware NMS.
    "standard": (640, 0.25, 1280, 1408),
    "large": (1280, 0.22, 1408, 1408),
    "ultra": (640, 0.20, 1600, 1600),
}
_KELPOD_MIN_SIDE = 256
_PREVIEW_MAX_DIM = 1600
_TILE_RATIO = 0.60  # 2x2 grid with 20% overlap along each axis (0.60 + 0.60 - 1.00 = 0.20)
_TILE_NMS_IOU = 0.45


@dataclass(frozen=True)
class _OpeningBox:
    x1: float
    y1: float
    x2: float
    y2: float
    score: float
    class_id: int
    class_name: str

_model_lock = threading.Lock()
_shared_kelpod: dict | None = None
_shared_yolo: dict | None = None


def _get_kelpod_session() -> dict:
    """Lazy-load kelpod-seg ONNX session + best_meta.json class taxonomy once."""
    global _shared_kelpod
    if _shared_kelpod is None:
        with _model_lock:
            if _shared_kelpod is None:
                if not _KELPOD_ONNX.is_file():
                    raise FileNotFoundError(f"Missing kelpod ONNX model: {_KELPOD_ONNX}")
                if not _KELPOD_META.is_file():
                    raise FileNotFoundError(f"Missing kelpod metadata: {_KELPOD_META}")

                meta = json.loads(_KELPOD_META.read_text(encoding="utf-8"))
                classes: list[str] = [str(c).lower() for c in meta["classes"]]
                class_to_id = {name: idx for idx, name in enumerate(classes)}

                available = ort.get_available_providers()
                providers = (
                    ["CUDAExecutionProvider", "CPUExecutionProvider"]
                    if "CUDAExecutionProvider" in available
                    else ["CPUExecutionProvider"]
                )
                sess = ort.InferenceSession(str(_KELPOD_ONNX), providers=providers)
                active_provider = sess.get_providers()[0] if sess.get_providers() else "CPUExecutionProvider"

                _shared_kelpod = {
                    "session": sess,
                    "input_name": sess.get_inputs()[0].name,
                    "output_name": sess.get_outputs()[0].name,
                    "classes": classes,
                    "wall_id": class_to_id["wall"],
                    "door_id": class_to_id["door"],
                    "window_id": class_to_id["window"],
                    "provider": active_provider,
                    "meta": meta,
                }
    return _shared_kelpod


def _get_floorcad_yolo() -> dict:
    """Lazy-load floorcad-yolov8n-detect weights once and resolve door/window/stair IDs."""
    global _shared_yolo
    if _shared_yolo is None:
        with _model_lock:
            if _shared_yolo is None:
                if not _FLOORCAD_PT.is_file():
                    raise FileNotFoundError(f"Missing FloorCAD YOLO weights: {_FLOORCAD_PT}")
                os.environ.setdefault("YOLO_AUTOINSTALL", "false")
                from ultralytics import YOLO

                model = YOLO(str(_FLOORCAD_PT))
                names: dict[int, str] = {int(k): str(v).lower() for k, v in model.names.items()}
                door_ids = {cid for cid, name in names.items() if "door" in name}
                opening_symbol_ids = {
                    cid for cid, name in names.items() if name == "opening_symbol"
                }
                window_ids = {cid for cid, name in names.items() if "window" in name}
                stair_ids = {cid for cid, name in names.items() if "stair" in name}
                device = "cuda" if torch.cuda.is_available() else "cpu"

                _shared_yolo = {
                    "model": model,
                    "names": names,
                    "door_ids": door_ids,
                    "opening_symbol_ids": opening_symbol_ids,
                    "window_ids": window_ids,
                    "stair_ids": stair_ids,
                    "device": device,
                }
    return _shared_yolo


def _decode_rgb(image_bytes: bytes) -> np.ndarray:
    try:
        with Image.open(BytesIO(image_bytes)) as opened:
            pil_img = ImageOps.exif_transpose(opened).copy()
    except Exception as exc:
        raise ValueError(f"Unable to decode uploaded image: {exc}") from exc

    if pil_img.width <= 0 or pil_img.height <= 0:
        raise ValueError("Uploaded image has zero dimensions.")

    if pil_img.mode in ("RGBA", "LA") or (
        pil_img.mode == "P" and "transparency" in pil_img.info
    ):
        rgba = pil_img.convert("RGBA")
        white_bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        return np.array(Image.alpha_composite(white_bg, rgba).convert("RGB"), dtype=np.uint8)
    return np.array(pil_img.convert("RGB"), dtype=np.uint8)


def _encode_rgb_png_data_uri(rgb: np.ndarray, max_dim: int = _PREVIEW_MAX_DIM) -> str:
    img = Image.fromarray(rgb)
    if max(img.size) > max_dim:
        ratio = max_dim / float(max(img.size))
        new_size = (
            max(1, int(round(img.width * ratio))),
            max(1, int(round(img.height * ratio))),
        )
        img = img.resize(new_size, Image.Resampling.LANCZOS)
    buf = BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _ceil_to_multiple(value: int, multiple: int = 32) -> int:
    return max(multiple, ((value + multiple - 1) // multiple) * multiple)


class KelpodHybridExtractor(BaseFloorPlanExtractor):
    """Fuses ``kelpod-seg`` white-BG segmentation with ``floorcad-yolov8n-detect`` openings."""

    def __init__(self) -> None:
        self._ocr_cleaner = FloorPlanOCRCleaner()

    def extract(
        self,
        image_bytes: bytes,
        *,
        wall_height_m: float = 3.0,
        target_width_m: float = 12.0,
        strip_colored_cad: bool = True,
        ocr_clean_text: bool = True,
        prune_wall_islands: bool = True,
        detail_level: DetailLevel = "standard",
    ) -> CanonicalBuildingResponse:
        yolo_imgsz, yolo_conf, kelpod_max_side, kelpod_wide_cap = DETAIL_PRESETS[detail_level]
        original_rgb = _decode_rgb(image_bytes)
        orig_h, orig_w = original_rgb.shape[:2]

        # 1. OCR save-then-erase on a temporary working copy only.
        detected_rooms_px: list[DetectedRoomPx] = []
        ocr_boxes_erased = 0
        if ocr_clean_text:
            ocr_res = self._ocr_cleaner.clean(original_rgb)
            proc_rgb = ocr_res.cleaned_rgb
            detected_rooms_px = ocr_res.rooms
            ocr_boxes_erased = ocr_res.boxes_erased
        else:
            proc_rgb = original_rgb.copy()

        # 2. HSV CAD colour stripping (NO grey background remap — Kelpod expects white=1.0).
        if strip_colored_cad:
            proc_rgb = strip_colored_cad_rgb(proc_rgb)

        kelpod = _get_kelpod_session()
        yolo_bundle = _get_floorcad_yolo()

        uses_cuda = (
            "CUDA" in str(kelpod["provider"]).upper()
            or str(yolo_bundle["device"]).startswith("cuda")
        )
        if torch.cuda.is_available() and uses_cuda:
            torch.cuda.synchronize()
        t0 = time.perf_counter()

        # 3. Kelpod-seg ONNX inference (adaptive resolution per detail_level, gray/255, white pad = 1.0).
        wall_mask, door_mask, window_mask, cleaned_gray, inner_w, inner_h = self._run_kelpod(
            proc_rgb,
            kelpod,
            max_side=kelpod_max_side,
            wide_cap=kelpod_wide_cap,
        )

        # Mild morphological open/close on raw wall mask to shave diagonal door-arc protrusions.
        wall_mask = clean_wall_mask_morph(wall_mask, kernel_px=3)

        # Deterministic straight-wall recovery (1D H/V openings) for thin interior partitions.
        wall_mask = recover_straight_walls(cleaned_gray, wall_mask, door_mask, window_mask)

        # Apply fixed wall-island pruning before opening fusion and polygon vectorization.
        if prune_wall_islands:
            wall_mask = prune_wall_islands_mask(wall_mask)

        # 4. FloorCAD YOLOv8n opening boost (batched 2x2 tiled inference for "ultra").
        is_ultra = detail_level == "ultra"
        if is_ultra:
            door_boxes, window_boxes, _stair_boxes = self._run_floorcad_tiled(
                proc_rgb,
                yolo_bundle,
                conf=yolo_conf,
            )
        else:
            door_boxes, window_boxes, _stair_boxes = self._run_floorcad(
                proc_rgb,
                yolo_bundle,
                imgsz=yolo_imgsz,
                conf=yolo_conf,
            )
        wall_mask, door_mask, window_mask = self._fuse_openings(
            wall_mask,
            door_mask,
            window_mask,
            door_boxes=door_boxes,
            window_boxes=window_boxes,
            source_size=(orig_w, orig_h),
            mask_size=(inner_w, inner_h),
            is_ultra=is_ultra,
        )

        # Keep wall mask clean right before Manhattan-rectified mask_to_polygons().
        wall_mask = cv2.morphologyEx(
            (wall_mask > 0).astype(np.uint8),
            cv2.MORPH_CLOSE,
            cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)),
        )
        # Ensure doorways and windows remain cleanly carved after morphological close.
        wall_mask[(door_mask > 0) | (window_mask > 0)] = 0

        # Assemble canonical 4-class mask (floor=0, wall=1, door=2, window=3).
        canon_mask = np.full((inner_h, inner_w), FLOOR_ID, dtype=np.uint8)
        canon_mask[wall_mask > 0] = _CANON_WALL_ID
        canon_mask[door_mask > 0] = _CANON_DOOR_ID
        canon_mask[window_mask > 0] = _CANON_WINDOW_ID

        canvas_polys = mask_to_polygons(canon_mask)
        source_polys = map_polygons_to_source(
            canvas_polys, (0, 0, inner_w, inner_h), (orig_w, orig_h)
        )

        if torch.cuda.is_available() and uses_cuda:
            torch.cuda.synchronize()
        inference_ms = (time.perf_counter() - t0) * 1000.0

        # 5. Content-bbox crop + scale to target_width_m.
        x0, y0, x1, y1 = self._compute_content_bbox(source_polys, orig_w, orig_h)
        cropped_rgb = original_rgb[y0:y1, x0:x1]
        crop_w = max(1, x1 - x0)
        crop_h = max(1, y1 - y0)

        longest = float(max(crop_w, crop_h))
        scale = float(target_width_m) / longest if longest > 0 else 1.0
        cx = x0 + crop_w / 2.0
        cy = y0 + crop_h / 2.0

        bounds = BoundsM(
            width=round(crop_w * scale, 3),
            depth=round(crop_h * scale, 3),
        )

        def _to_metres(ring: list[list[float]]) -> list[list[float]]:
            return [
                [round((float(px) - cx) * scale, 3), round((float(py) - cy) * scale, 3)]
                for px, py in ring
            ]

        polygons = BuildingPolygons(
            wall=[
                Polygon2D(
                    id=f"wall_{idx}",
                    outer=_to_metres(poly["outer"]),
                    holes=[_to_metres(h) for h in poly["holes"]],
                )
                for idx, poly in enumerate(source_polys["wall"], start=1)
            ],
            door=[
                Polygon2D(
                    id=f"door_{idx}",
                    outer=_to_metres(poly["outer"]),
                    holes=[_to_metres(h) for h in poly["holes"]],
                )
                for idx, poly in enumerate(source_polys["door"], start=1)
            ],
            window=[
                Polygon2D(
                    id=f"window_{idx}",
                    outer=_to_metres(poly["outer"]),
                    holes=[_to_metres(h) for h in poly["holes"]],
                )
                for idx, poly in enumerate(source_polys["window"], start=1)
            ],
        )

        walls = mask_to_wall_segments(
            wall_mask,
            source_size=(orig_w, orig_h),
            cx=cx,
            cy=cy,
            scale=scale,
        )

        rooms = map_rooms_to_metres(
            detected_rooms_px,
            crop_offset_xy=(float(x0), float(y0)),
            crop_size_wh=(float(crop_w), float(crop_h)),
            scale=scale,
        )

        overlay_rgb = self._draw_overlay(cropped_rgb, source_polys, offset_xy=(x0, y0))
        overlay_uri = _encode_rgb_png_data_uri(overlay_rgb)
        base_uri = _encode_rgb_png_data_uri(cropped_rgb)

        return CanonicalBuildingResponse(
            floor_id="F1",
            floor_height_m=round(float(wall_height_m), 3),
            bounds_m=bounds,
            walls=walls,
            polygons=polygons,
            rooms=rooms,
            ocr_boxes_erased=ocr_boxes_erased,
            preview_overlay_base64=overlay_uri,
            preview_base_base64=base_uri,
            detected_style="kelpod_floorcad",
            engine_used="kelpod_hybrid",
            device_used="CUDA" if uses_cuda else "CPU",
            inference_ms=round(inference_ms, 1),
            detail_level=detail_level,
        )

    @staticmethod
    def _compute_kelpod_scale(
        gray: np.ndarray,
        *,
        default_max_side: int = 1280,
        hard_max_side: int = 1408,
    ) -> float:
        """Choose adaptive scale (per detail_level preset) so wide plans keep walls ~6-10 px thick."""
        h, w = gray.shape[:2]
        max_side = float(max(h, w))
        aspect = max_side / max(1.0, float(min(h, w)))
        base_max = hard_max_side if aspect >= 1.55 else default_max_side
        ratio = base_max / max_side if max_side > base_max else 1.0

        dark = (gray < 140).astype(np.uint8)
        if np.any(dark):
            dist = cv2.distanceTransform(dark, cv2.DIST_L2, 5)
            dil = cv2.dilate(dist, np.ones((3, 3), np.float32))
            ridge = dist[(dark > 0) & (dist >= dil * 0.95) & (dist >= 1.0)]
            if ridge.size >= 20:
                est_thick_px = float(np.median(ridge) * 2.0)
                if est_thick_px > 0 and est_thick_px * ratio < 7.0:
                    needed_ratio = 8.0 / est_thick_px
                    ratio = min(needed_ratio, hard_max_side / max_side)

        return float(np.clip(ratio, 0.25, 2.0))

    @classmethod
    def _run_kelpod(
        cls,
        proc_rgb: np.ndarray,
        kelpod: dict,
        *,
        max_side: int = 1280,
        wide_cap: int = 1408,
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, int, int]:
        """Run kelpod-seg ONNX (gray/255, white=1.0, adaptive max_side..wide_cap, pad to multiple of 32)."""
        orig_h, orig_w = proc_rgb.shape[:2]
        gray = cv2.cvtColor(proc_rgb, cv2.COLOR_RGB2GRAY)

        ratio = cls._compute_kelpod_scale(
            gray,
            default_max_side=max_side,
            hard_max_side=wide_cap,
        )
        inner_w = max(32, int(round(orig_w * ratio)))
        inner_h = max(32, int(round(orig_h * ratio)))

        if (inner_w, inner_h) != (orig_w, orig_h):
            interp = cv2.INTER_AREA if ratio < 1.0 else cv2.INTER_LINEAR
            resized = cv2.resize(gray, (inner_w, inner_h), interpolation=interp)
        else:
            resized = gray

        pad_w = max(_KELPOD_MIN_SIDE, _ceil_to_multiple(inner_w, 32))
        pad_h = max(_KELPOD_MIN_SIDE, _ceil_to_multiple(inner_h, 32))

        canvas = np.ones((1, 1, pad_h, pad_w), dtype=np.float32)  # white = 1.0
        canvas[0, 0, :inner_h, :inner_w] = resized.astype(np.float32) / 255.0

        logits = kelpod["session"].run(
            [kelpod["output_name"]],
            {kelpod["input_name"]: canvas},
        )[0]
        pred = np.argmax(logits[0], axis=0)[:inner_h, :inner_w].astype(np.uint8)

        wall_mask = (pred == kelpod["wall_id"]).astype(np.uint8)
        door_mask = (pred == kelpod["door_id"]).astype(np.uint8)
        window_mask = (pred == kelpod["window_id"]).astype(np.uint8)
        return wall_mask, door_mask, window_mask, resized, inner_w, inner_h

    @staticmethod
    def _bucket_detections(
        detections: list[_OpeningBox],
        yolo_bundle: dict,
        *,
        include_opening_symbol: bool = False,
    ) -> tuple[list[_OpeningBox], list[_OpeningBox], list[_OpeningBox]]:
        door_ids = yolo_bundle["door_ids"]
        opening_symbol_ids = yolo_bundle.get("opening_symbol_ids", set())
        window_ids = yolo_bundle["window_ids"]
        stair_ids = yolo_bundle["stair_ids"]
        doors: list[_OpeningBox] = []
        windows: list[_OpeningBox] = []
        stairs: list[_OpeningBox] = []
        for det in detections:
            if det.class_id in door_ids or (
                include_opening_symbol and det.class_id in opening_symbol_ids
            ):
                doors.append(det)
            elif det.class_id in window_ids:
                windows.append(det)
            elif det.class_id in stair_ids:
                stairs.append(det)
        return doors, windows, stairs

    @staticmethod
    def _extract_result_boxes(
        result,
        names: dict[int, str],
        offset_xy: tuple[int, int] = (0, 0),
    ) -> list[_OpeningBox]:
        if result is None or result.boxes is None or len(result.boxes) == 0:
            return []
        ox, oy = offset_xy
        boxes = result.boxes
        xyxy = boxes.xyxy.detach().cpu().numpy()
        cls_ids = boxes.cls.detach().cpu().numpy().astype(int)
        confs = boxes.conf.detach().cpu().numpy()
        extracted: list[_OpeningBox] = []
        for coords, cid, score in zip(xyxy, cls_ids, confs):
            extracted.append(
                _OpeningBox(
                    x1=float(coords[0]) + ox,
                    y1=float(coords[1]) + oy,
                    x2=float(coords[2]) + ox,
                    y2=float(coords[3]) + oy,
                    score=float(score),
                    class_id=int(cid),
                    class_name=names.get(int(cid), str(cid)),
                )
            )
        return extracted

    @staticmethod
    def _class_aware_nms(
        detections: list[_OpeningBox], iou_threshold: float = _TILE_NMS_IOU
    ) -> list[_OpeningBox]:
        """Run class-aware Non-Maximum Suppression across merged tile detections."""
        if len(detections) <= 1:
            return detections
        from torchvision.ops import batched_nms

        boxes_t = torch.tensor(
            [[d.x1, d.y1, d.x2, d.y2] for d in detections], dtype=torch.float32
        )
        scores_t = torch.tensor([d.score for d in detections], dtype=torch.float32)
        cls_t = torch.tensor([d.class_id for d in detections], dtype=torch.int64)
        keep = batched_nms(boxes_t, scores_t, cls_t, iou_threshold)
        return [detections[int(idx)] for idx in keep.tolist()]

    @classmethod
    def _run_floorcad(
        cls,
        proc_rgb: np.ndarray,
        yolo_bundle: dict,
        *,
        imgsz: int = 640,
        conf: float = 0.25,
    ) -> tuple[list[_OpeningBox], list[_OpeningBox], list[_OpeningBox]]:
        """Run single-pass FloorCAD YOLOv8n and bucket boxes into (doors, windows, stairs)."""
        bgr = cv2.cvtColor(proc_rgb, cv2.COLOR_RGB2BGR)
        results = yolo_bundle["model"].predict(
            source=bgr,
            imgsz=imgsz,
            conf=conf,
            device=yolo_bundle["device"],
            verbose=False,
        )
        dets = cls._extract_result_boxes(results[0], yolo_bundle["names"]) if results else []
        return cls._bucket_detections(dets, yolo_bundle)

    @classmethod
    def _run_floorcad_tiled(
        cls,
        proc_rgb: np.ndarray,
        yolo_bundle: dict,
        *,
        conf: float = 0.20,
    ) -> tuple[list[_OpeningBox], list[_OpeningBox], list[_OpeningBox]]:
        """Run batched 2x2 overlapping (20%) tiled YOLOv8n at native imgsz=640 + class-aware NMS."""
        bgr = cv2.cvtColor(proc_rgb, cv2.COLOR_RGB2BGR)
        h, w = bgr.shape[:2]
        tile_w = min(w, max(1, int(round(_TILE_RATIO * w))))
        tile_h = min(h, max(1, int(round(_TILE_RATIO * h))))
        x_right = max(0, w - tile_w)
        y_bot = max(0, h - tile_h)

        origins = [(0, 0), (x_right, 0), (0, y_bot), (x_right, y_bot)]
        tiles = [bgr[oy : oy + tile_h, ox : ox + tile_w] for ox, oy in origins]

        results = yolo_bundle["model"].predict(
            source=tiles,
            imgsz=640,
            conf=conf,
            device=yolo_bundle["device"],
            verbose=False,
        )

        merged: list[_OpeningBox] = []
        names = yolo_bundle["names"]
        for res, origin in zip(results, origins):
            merged.extend(cls._extract_result_boxes(res, names, offset_xy=origin))

        deduped = cls._class_aware_nms(merged, iou_threshold=_TILE_NMS_IOU)
        return cls._bucket_detections(deduped, yolo_bundle, include_opening_symbol=True)

    @staticmethod
    def _find_opposing_stub_bridge(
        wall: np.ndarray,
        mx1: int,
        my1: int,
        mx2: int,
        my2: int,
        *,
        stub_margin: int,
        inset_px: int = 0,
    ) -> tuple[int, int, int, int] | None:
        """Locate opposing wall stubs flanking a gap and return a wall-thickness strip (x1, y1, x2, y2)."""
        mh, mw = wall.shape[:2]
        lx0 = max(0, mx1 - stub_margin)
        lx1 = min(mw, mx1 + inset_px)
        rx0 = max(0, mx2 - inset_px)
        rx1 = min(mw, mx2 + stub_margin)

        if lx1 > lx0 and rx1 > rx0:
            left_roi = wall[my1:my2, lx0:lx1]
            right_roi = wall[my1:my2, rx0:rx1]
            if np.any(left_roi > 0) and np.any(right_roi > 0):
                left_ys, left_xs = np.where(left_roi > 0)
                right_ys, right_xs = np.where(right_roi > 0)
                bridge_x1 = lx0 + int(left_xs.max())
                bridge_x2 = rx0 + int(right_xs.min()) + 1
                if bridge_x2 > bridge_x1:
                    # Align thickness band to the overlapping opposing wall stubs.
                    y_a = my1 + max(int(left_ys.min()), int(right_ys.min()))
                    y_b = my1 + min(int(left_ys.max()), int(right_ys.max())) + 1
                    if y_b <= y_a:
                        cy = my1 + int(round(0.5 * (float(left_ys.mean()) + float(right_ys.mean()))))
                        strip_h = max(4, min(10, my2 - my1))
                        y_a = max(my1, cy - strip_h // 2)
                        y_b = min(my2, y_a + strip_h)
                    else:
                        cy = (y_a + y_b) // 2
                        strip_h = max(4, min(12, y_b - y_a))
                        y_a = max(my1, cy - strip_h // 2)
                        y_b = min(my2, y_a + strip_h)
                    return bridge_x1, y_a, bridge_x2, y_b

        ty0 = max(0, my1 - stub_margin)
        ty1 = min(mh, my1 + inset_px)
        by0 = max(0, my2 - inset_px)
        by1 = min(mh, my2 + stub_margin)

        if ty1 > ty0 and by1 > by0:
            top_roi = wall[ty0:ty1, mx1:mx2]
            bot_roi = wall[by0:by1, mx1:mx2]
            if np.any(top_roi > 0) and np.any(bot_roi > 0):
                top_ys, top_xs = np.where(top_roi > 0)
                bot_ys, bot_xs = np.where(bot_roi > 0)
                bridge_y1 = ty0 + int(top_ys.max())
                bridge_y2 = by0 + int(bot_ys.min()) + 1
                if bridge_y2 > bridge_y1:
                    x_a = mx1 + max(int(top_xs.min()), int(bot_xs.min()))
                    x_b = mx1 + min(int(top_xs.max()), int(bot_xs.max())) + 1
                    if x_b <= x_a:
                        cx = mx1 + int(round(0.5 * (float(top_xs.mean()) + float(bot_xs.mean()))))
                        strip_w = max(4, min(10, mx2 - mx1))
                        x_a = max(mx1, cx - strip_w // 2)
                        x_b = min(mx2, x_a + strip_w)
                    else:
                        cx = (x_a + x_b) // 2
                        strip_w = max(4, min(12, x_b - x_a))
                        x_a = max(mx1, cx - strip_w // 2)
                        x_b = min(mx2, x_a + strip_w)
                    return x_a, bridge_y1, x_b, bridge_y2

        return None

    @classmethod
    def _fuse_openings(
        cls,
        wall_mask: np.ndarray,
        door_mask: np.ndarray,
        window_mask: np.ndarray,
        *,
        door_boxes: list[_OpeningBox],
        window_boxes: list[_OpeningBox],
        source_size: tuple[int, int],
        mask_size: tuple[int, int],
        is_ultra: bool = False,
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Carve/insert FloorCAD door & window detections where Kelpod missed them.

        Only wall pixels (or a narrow wall-thickness strip bridging opposing wall stubs)
        are converted into openings so door swing arcs never turn into giant 3D blocks.
        ``double_door`` boxes use a widened stub-search margin (2.4x+ / ~30% of long side)
        so wide courtyard entrances bridge cleanly across empty gaps between wall ends.
        When ``is_ultra`` is True, additional relaxed thresholds apply strictly to ``ultra``.
        """
        orig_w, orig_h = source_size
        mw, mh = mask_size
        sx = mw / float(max(1, orig_w))
        sy = mh / float(max(1, orig_h))

        wall = wall_mask.copy()
        door = door_mask.copy()
        window = window_mask.copy()

        def _apply_opening(
            boxes: list[_OpeningBox],
            target: np.ndarray,
            other: np.ndarray,
            pad_px: int,
            *,
            is_door_pass: bool,
        ) -> None:
            for det in boxes:
                mx1 = max(0, int(np.floor(det.x1 * sx)) - pad_px)
                my1 = max(0, int(np.floor(det.y1 * sy)) - pad_px)
                mx2 = min(mw, int(np.ceil(det.x2 * sx)) + pad_px)
                my2 = min(mh, int(np.ceil(det.y2 * sy)) + pad_px)
                if mx2 - mx1 < 3 or my2 - my1 < 3:
                    continue

                # Preserve Kelpod's clean segmentation if it already detected this opening.
                existing = int(target[my1:my2, mx1:mx2].sum())
                if is_ultra:
                    box_area = (mx2 - mx1) * (my2 - my1)
                    if existing >= max(40, int(0.35 * box_area)):
                        continue
                else:
                    if existing >= 10:
                        continue

                is_double_door = det.class_name == "double_door"
                box_long = max(mx2 - mx1, my2 - my1)
                if is_double_door:
                    stub_margin = max(12, int(round(box_long * 0.30)))
                    inset_px = max(4, int(round(box_long * 0.15)))
                elif is_ultra and is_door_pass:
                    stub_margin = 10
                    inset_px = 4
                else:
                    stub_margin = 5
                    inset_px = 0

                wall_roi = wall[my1:my2, mx1:mx2]
                wall_hits = int(wall_roi.sum())

                # Bridge opposing wall stubs before the wall-only shortcut for double_door
                # (all presets) and for all door boxes when is_ultra is True.
                if is_double_door or (is_ultra and is_door_pass):
                    bridge = cls._find_opposing_stub_bridge(
                        wall, mx1, my1, mx2, my2, stub_margin=stub_margin, inset_px=inset_px
                    )
                    if bridge is not None:
                        bx_a, by_a, bx_b, by_b = bridge
                        bridge_area = max(1, (bx_b - bx_a) * (by_b - by_a))
                        if wall_hits < bridge_area * 0.65:
                            target[by_a:by_b, bx_a:bx_b] = 1
                            other[by_a:by_b, bx_a:bx_b] = 0
                            wall[by_a:by_b, bx_a:bx_b] = 0
                            continue

                if wall_hits >= 8:
                    # Carve overlapping wall pixels into the opening mask (ignores empty door-swing interior).
                    hit_bool = wall_roi > 0
                    target[my1:my2, mx1:mx2][hit_bool] = 1
                    other[my1:my2, mx1:mx2][hit_bool] = 0
                    wall[my1:my2, mx1:mx2][hit_bool] = 0
                else:
                    bridge = cls._find_opposing_stub_bridge(
                        wall, mx1, my1, mx2, my2, stub_margin=stub_margin, inset_px=0
                    )
                    if bridge is not None:
                        bx_a, by_a, bx_b, by_b = bridge
                        target[by_a:by_b, bx_a:bx_b] = 1
                        other[by_a:by_b, bx_a:bx_b] = 0
                        wall[by_a:by_b, bx_a:bx_b] = 0

        _apply_opening(window_boxes, window, door, pad_px=2, is_door_pass=False)
        _apply_opening(door_boxes, door, window, pad_px=3, is_door_pass=True)
        return wall, door, window

    @staticmethod
    def _compute_content_bbox(
        source_polys: dict[str, list[dict]],
        orig_w: int,
        orig_h: int,
    ) -> tuple[int, int, int, int]:
        xs: list[float] = []
        ys: list[float] = []
        for cls in ("wall", "door", "window"):
            for poly in source_polys.get(cls, []):
                for x, y in poly["outer"]:
                    xs.append(float(x))
                    ys.append(float(y))

        if not xs or not ys:
            return 0, 0, orig_w, orig_h

        pad = max(8, int(round(max(orig_w, orig_h) * 0.015)))
        x0 = max(0, int(np.floor(min(xs))) - pad)
        y0 = max(0, int(np.floor(min(ys))) - pad)
        x1 = min(orig_w, int(np.ceil(max(xs))) + pad)
        y1 = min(orig_h, int(np.ceil(max(ys))) + pad)
        if x1 - x0 < 16 or y1 - y0 < 16:
            return 0, 0, orig_w, orig_h
        return x0, y0, x1, y1

    @staticmethod
    def _draw_overlay(
        base_rgb: np.ndarray,
        source_polys: dict[str, list[dict]],
        *,
        offset_xy: tuple[int, int],
    ) -> np.ndarray:
        ox, oy = offset_xy
        base_img = Image.fromarray(base_rgb).convert("RGBA")
        fill_layer = Image.new("RGBA", base_img.size, (0, 0, 0, 0))
        fdraw = ImageDraw.Draw(fill_layer)

        for cls in ("wall", "door", "window"):
            fill_rgb, _, alpha = _OVERLAY_COLORS_RGB[cls]
            fill_rgba = (*fill_rgb, alpha)
            for poly in source_polys.get(cls, []):
                outer = [(x - ox, y - oy) for x, y in poly["outer"]]
                if len(outer) >= 3:
                    fdraw.polygon(outer, fill=fill_rgba)
                for hole in poly.get("holes", []):
                    hpts = [(x - ox, y - oy) for x, y in hole]
                    if len(hpts) >= 3:
                        fdraw.polygon(hpts, fill=(0, 0, 0, 0))

        composited = Image.alpha_composite(base_img, fill_layer)
        odraw = ImageDraw.Draw(composited)
        stroke_w = max(2, int(round(max(base_img.size) / 480.0)))

        for cls in ("wall", "door", "window"):
            _, outline_rgb, _ = _OVERLAY_COLORS_RGB[cls]
            outline_rgba = (*outline_rgb, 255)
            for poly in source_polys.get(cls, []):
                for ring in [poly["outer"], *poly.get("holes", [])]:
                    pts = [(x - ox, y - oy) for x, y in ring]
                    if len(pts) >= 2:
                        odraw.line(pts + [pts[0]], fill=outline_rgba, width=stroke_w)

        return np.array(composited.convert("RGB"), dtype=np.uint8)

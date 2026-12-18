"""Automated tests for RIVOX 2.0 Kelpod + FloorCAD Hybrid floor plan extraction backend."""

from __future__ import annotations

import base64
from io import BytesIO
import math
from pathlib import Path
import sys

import cv2
from fastapi.testclient import TestClient
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import Polygon as ShapelyPolygon

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.extractors import KelpodHybridExtractor
from app.extractors.kelpod_hybrid_extractor import _OpeningBox
from app.extractors.preprocessing import (
    CUBICASA_BG_RGB,
    match_cubicasa_background_rgb,
    prune_wall_islands,
    strip_colored_cad_rgb,
)
from app.main import app
from app.samples import generate_sample_floorplan


def _load_cad_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in (
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/calibrib.ttf",
    ):
        if Path(path).is_file():
            return ImageFont.truetype(path, size=size)
    return ImageFont.load_default()


def _make_colored_cad_plan() -> bytes:
    """Create a floor plan with dark walls plus bright pink/red/blue/cyan CAD marks."""
    base_png = generate_sample_floorplan("solid_dark")
    img = Image.open(BytesIO(base_png)).convert("RGB")
    draw = ImageDraw.Draw(img)
    draw.rectangle([700, 140, 840, 260], fill=(255, 110, 190), outline=(220, 40, 140), width=3)
    draw.arc([340, 620, 430, 710], start=180, end=270, fill=(240, 30, 30), width=4)
    draw.line([(160, 760), (840, 760)], fill=(20, 120, 250), width=8)
    draw.line([(160, 776), (840, 776)], fill=(15, 200, 230), width=6)
    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_indian_cad_text_plan() -> bytes:
    """Create a floor plan with dark room text, dimensions inside rooms, and detached road label."""
    w, h = 1000, 860
    img = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    wall_segments = [
        (120, 100, 880, 100),
        (880, 100, 880, 680),
        (120, 680, 440, 680),
        (540, 680, 880, 680),
        (120, 100, 120, 680),
        (490, 100, 490, 320),
        (490, 430, 490, 680),
    ]
    half = 9
    for x1, y1, x2, y2 in wall_segments:
        draw.rectangle(
            [min(x1, x2) - half, min(y1, y2) - half, max(x1, x2) + half, max(y1, y2) + half],
            fill=(18, 18, 22),
        )

    font_room = _load_cad_font(30)
    font_dim = _load_cad_font(22)
    font_road = _load_cad_font(28)

    draw.text((205, 310), "BEDROOM", fill=(15, 15, 15), font=font_room)
    draw.text((195, 360), "12'-0\" X 10'-0\"", fill=(15, 15, 15), font=font_dim)
    draw.text((565, 310), "LIVING ROOM", fill=(15, 15, 15), font=font_room)
    draw.text((585, 360), "15'-0\" X 12'-0\"", fill=(15, 15, 15), font=font_dim)
    draw.text((350, 770), "20'-0\" WIDE ROAD", fill=(15, 15, 15), font=font_road)

    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_wide_16_9_commercial_plan() -> tuple[bytes, list[tuple[int, int]]]:
    """Create a 1920x1080 (16:9) 6-column commercial plan with thin partitions & door arcs."""
    w, h = 1920, 1080
    img = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    x0, y0, x1, y1 = 80, 90, 1840, 990
    hall_top, hall_bot = 480, 610

    ow = 14
    draw.rectangle([x0, y0, x1, y0 + ow], fill=(20, 20, 22))
    draw.rectangle([x0, y1 - ow, x1, y1], fill=(20, 20, 22))
    draw.rectangle([x0, y0, x0 + ow, y1], fill=(20, 20, 22))
    draw.rectangle([x1 - ow, y0, x1, hall_top + 25], fill=(20, 20, 22))
    draw.rectangle([x1 - ow, hall_bot - 25, x1, y1], fill=(20, 20, 22))

    col_w = (x1 - x0) // 6
    partition_midpoints: list[tuple[int, int]] = []
    for col in range(6):
        cx_l = x0 + col * col_w
        cx_r = x1 if col == 5 else cx_l + col_w
        door_a = cx_l + 60
        door_b = cx_l + 130
        draw.rectangle([cx_l, hall_top - 3, door_a, hall_top + 3], fill=(20, 20, 22))
        draw.rectangle([door_b, hall_top - 3, cx_r, hall_top + 3], fill=(20, 20, 22))
        draw.arc([door_a, hall_top - 70, door_b, hall_top], start=0, end=90, fill=(35, 35, 38), width=2)
        draw.line([(door_a, hall_top), (door_a, hall_top - 68)], fill=(35, 35, 38), width=2)

        draw.rectangle([cx_l, hall_bot - 3, door_a, hall_bot + 3], fill=(20, 20, 22))
        draw.rectangle([door_b, hall_bot - 3, cx_r, hall_bot + 3], fill=(20, 20, 22))
        draw.arc([door_a, hall_bot, door_b, hall_bot + 70], start=270, end=360, fill=(35, 35, 38), width=2)

    for col in range(1, 6):
        vx = x0 + col * col_w
        draw.rectangle([vx - 3, y0, vx + 3, hall_top], fill=(20, 20, 22))
        draw.rectangle([vx - 3, hall_bot, vx + 3, y1], fill=(20, 20, 22))
        partition_midpoints.append((vx, (y0 + hall_top) // 2))
        partition_midpoints.append((vx, (hall_bot + y1) // 2))

    font_sm = _load_cad_font(26)
    draw.text((x0 + 35, 255), "CONFERENCE", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + 70, 288), "ROOM", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + col_w + 55, 270), "SERVER", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + col_w + 68, 303), "ROOM", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + col_w * 2 + 65, 270), "ARCHIVE", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + col_w * 3 + 55, 270), "RECEPTION", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + col_w * 4 + 65, 270), "CLINIC", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + col_w * 5 + 60, 270), "STORAGE", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + 180, 530), "HALLWAY", fill=(20, 20, 20), font=font_sm)
    draw.text((x0 + 820, 530), "CORRIDOR", fill=(20, 20, 20), font=font_sm)
    draw.text((x1 - 155, 530), "EXIT", fill=(20, 20, 20), font=font_sm)

    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue(), partition_midpoints


def _assert_valid_result(
    data: dict,
    expected_height: float,
    target_width: float,
    *,
    min_walls: int = 1,
    max_walls: int = 80,
) -> None:
    assert data["floor_id"] == "F1"
    assert abs(data["floor_height_m"] - expected_height) < 1e-6

    bounds = data["bounds_m"]
    assert abs(max(bounds["width"], bounds["depth"]) - target_width) < 0.05

    walls = data["walls"]
    assert min_walls <= len(walls) <= max_walls, f"Unexpected wall count: {len(walls)}"

    half_w = bounds["width"] / 2.0 + 0.15
    half_d = bounds["depth"] / 2.0 + 0.15
    for w in walls:
        assert w["id"].startswith("w_")
        assert 0.08 <= w["thickness_m"] <= 0.55
        assert -half_w <= w["x1"] <= half_w
        assert -half_w <= w["x2"] <= half_w
        assert -half_d <= w["y1"] <= half_d
        assert -half_d <= w["y2"] <= half_d

    overlay = data["preview_overlay_base64"]
    assert overlay.startswith("data:image/png;base64,")
    raw_png = base64.b64decode(overlay.split(",", 1)[1])
    img = Image.open(BytesIO(raw_png))
    assert img.width > 100 and img.height > 100

    assert data.get("preview_base_base64", "").startswith("data:image/png;base64,")
    assert data["engine_used"] == "kelpod_hybrid"
    assert data["device_used"] in ("CUDA", "MPS", "CPU")
    assert isinstance(data["inference_ms"], (int, float)) and data["inference_ms"] >= 0.0

    polys = data["polygons"]
    assert polys is not None
    assert set(polys.keys()) == {"wall", "door", "window"}
    assert len(polys["wall"]) >= 1, "Expected at least one wall polygon"
    for cls in ("wall", "door", "window"):
        for poly in polys[cls]:
            assert poly["id"].startswith(f"{cls}_")
            assert len(poly["outer"]) >= 3
            for x, y in poly["outer"]:
                assert -half_w <= x <= half_w, f"{cls} x OOB: {x} vs ±{half_w}"
                assert -half_d <= y <= half_d, f"{cls} y OOB: {y} vs ±{half_d}"


def test_preprocessing_filters() -> None:
    arr = np.array(
        [
            [[255, 255, 255], [250, 100, 180], [20, 20, 20]],
            [[240, 240, 240], [30, 180, 250], [140, 140, 140]],
        ],
        dtype=np.uint8,
    )
    stripped = strip_colored_cad_rgb(arr)
    assert tuple(stripped[0, 1]) == (255, 255, 255)
    assert tuple(stripped[1, 1]) == (255, 255, 255)
    assert tuple(stripped[0, 2]) == (20, 20, 20)
    assert tuple(stripped[1, 2]) == (140, 140, 140)

    bg_matched = match_cubicasa_background_rgb(stripped)
    assert tuple(bg_matched[0, 0]) == CUBICASA_BG_RGB
    assert tuple(bg_matched[0, 2]) == (20, 20, 20)


def test_wall_island_pruning() -> None:
    mask = np.zeros((300, 300), dtype=np.uint8)
    mask[40:54, 40:240] = 255
    mask[190:204, 40:240] = 255
    mask[40:204, 40:54] = 255
    mask[40:95, 226:240] = 255
    mask[131:204, 226:240] = 255
    mask[100:110, 80:190] = 255
    mask[150:157, 130:137] = 255
    mask[260:270, 50:220] = 255

    pruned = prune_wall_islands(mask)
    assert pruned[45, 100] == 255, "Main perimeter wall must be preserved"
    assert pruned[160, 232] == 255, "Window-split exterior wall segment must be preserved"
    assert pruned[105, 130] == 255, "Interior partition wall must be preserved"
    assert pruned[153, 133] == 0, "Small stray blob must be pruned"
    assert pruned[265, 135] == 0, "Detached exterior road fragment must be pruned"


def test_double_door_stub_bridging_and_tiled_nms() -> None:
    wall = np.zeros((220, 300), dtype=np.uint8)
    door = np.zeros_like(wall)
    window = np.zeros_like(wall)
    wall[100:108, 20:80] = 1
    wall[100:108, 200:280] = 1

    dd_box = _OpeningBox(
        x1=96.0, y1=68.0, x2=184.0, y2=148.0, score=0.72, class_id=11, class_name="double_door"
    )
    out_wall, out_door, _ = KelpodHybridExtractor._fuse_openings(
        wall, door, window, door_boxes=[dd_box], window_boxes=[],
        source_size=(300, 220), mask_size=(300, 220),
    )
    assert out_door[104, 140] == 1
    assert out_door[104, 85] == 1 and out_door[104, 195] == 1
    assert out_door[74, 140] == 0 and out_door[140, 140] == 0
    assert out_wall[104, 50] == 1 and out_wall[104, 240] == 1

    dd_overlap = _OpeningBox(
        x1=75.0, y1=68.0, x2=205.0, y2=148.0, score=0.68, class_id=11, class_name="double_door"
    )
    _, out_door2, _ = KelpodHybridExtractor._fuse_openings(
        wall, door, window, door_boxes=[dd_overlap], window_boxes=[],
        source_size=(300, 220), mask_size=(300, 220),
    )
    assert out_door2[104, 140] == 1
    assert out_door2[74, 140] == 0 and out_door2[140, 140] == 0

    dup_a = _OpeningBox(100, 100, 150, 150, 0.85, 21, "single_door")
    dup_b = _OpeningBox(104, 102, 152, 151, 0.71, 21, "single_door")
    diff_cls = _OpeningBox(102, 101, 151, 150, 0.65, 34, "window")
    kept = KelpodHybridExtractor._class_aware_nms([dup_a, dup_b, diff_cls], iou_threshold=0.45)
    assert len(kept) == 2
    assert any(d.class_name == "single_door" and d.score == 0.85 for d in kept)
    assert any(d.class_name == "window" for d in kept)


def test_is_ultra_fuse_openings_and_opening_symbol() -> None:
    wall = np.zeros((200, 260), dtype=np.uint8)
    door_sliver = np.zeros_like(wall)
    window = np.zeros_like(wall)
    wall[100:108, 20:80] = 1
    wall[100:108, 160:240] = 1
    door_sliver[100:103, 95:100] = 1  # 15 px² sliver

    sd_box = _OpeningBox(
        x1=82.0, y1=72.0, x2=158.0, y2=136.0, score=0.62, class_id=21, class_name="single_door"
    )
    _, std_door, _ = KelpodHybridExtractor._fuse_openings(
        wall, door_sliver, window, door_boxes=[sd_box], window_boxes=[],
        source_size=(260, 200), mask_size=(260, 200), is_ultra=False,
    )
    _, ultra_door, _ = KelpodHybridExtractor._fuse_openings(
        wall, door_sliver, window, door_boxes=[sd_box], window_boxes=[],
        source_size=(260, 200), mask_size=(260, 200), is_ultra=True,
    )
    assert std_door[104, 120] == 0
    assert ultra_door[104, 120] == 1
    assert ultra_door[78, 120] == 0 and ultra_door[130, 120] == 0

    wall_empty = np.zeros_like(wall)
    wall_empty[100:108, 20:85] = 1
    wall_empty[100:108, 155:240] = 1
    door_zero = np.zeros_like(wall)
    edge_overlap_box = _OpeningBox(
        x1=83.0, y1=72.0, x2=157.0, y2=136.0, score=0.58, class_id=17, class_name="opening_symbol"
    )
    _, std_edge_door, _ = KelpodHybridExtractor._fuse_openings(
        wall_empty, door_zero, window, door_boxes=[edge_overlap_box], window_boxes=[],
        source_size=(260, 200), mask_size=(260, 200), is_ultra=False,
    )
    _, ultra_edge_door, _ = KelpodHybridExtractor._fuse_openings(
        wall_empty, door_zero, window, door_boxes=[edge_overlap_box], window_boxes=[],
        source_size=(260, 200), mask_size=(260, 200), is_ultra=True,
    )
    assert std_edge_door[104, 120] == 0
    assert ultra_edge_door[104, 120] == 1
    assert ultra_edge_door[78, 120] == 0 and ultra_edge_door[130, 120] == 0

    bundle = {
        "door_ids": {11, 21, 23},
        "opening_symbol_ids": {17},
        "window_ids": {2, 5, 34},
        "stair_ids": {26},
    }
    doors_std, _, _ = KelpodHybridExtractor._bucket_detections(
        [edge_overlap_box], bundle, include_opening_symbol=False
    )
    doors_ultra, _, _ = KelpodHybridExtractor._bucket_detections(
        [edge_overlap_box], bundle, include_opening_symbol=True
    )
    assert len(doors_std) == 0
    assert len(doors_ultra) == 1 and doors_ultra[0].class_id == 17


def test_kelpod_ocr_colored_and_16_9_commercial() -> None:
    extractor = KelpodHybridExtractor()

    # Colored CAD stripping test
    colored_res = extractor.extract(
        _make_colored_cad_plan(),
        wall_height_m=3.0,
        target_width_m=12.0,
        strip_colored_cad=True,
        ocr_clean_text=True,
        prune_wall_islands=True,
    )
    _assert_valid_result(colored_res.model_dump(), expected_height=3.0, target_width=12.0)

    # Indian CAD text save-then-erase + no fake walls inside rooms
    indian_res = extractor.extract(
        _make_indian_cad_text_plan(),
        wall_height_m=3.0,
        target_width_m=12.0,
        detail_level="standard",
    )
    indian_data = indian_res.model_dump()
    _assert_valid_result(indian_data, expected_height=3.0, target_width=12.0)
    assert indian_data["ocr_boxes_erased"] >= 3
    room_upper = [r["name"].upper() for r in indian_data["rooms"]]
    assert any("BEDROOM" in n for n in room_upper)
    assert any("LIVING" in n for n in room_upper)
    assert not any("ROAD" in n for n in room_upper)
    assert not any("12" in n or "15" in n or "10" in n for n in room_upper)
    wall_polys_ind = [np.asarray(p["outer"], dtype=np.float32) for p in indian_data["polygons"]["wall"]]
    for room in indian_data["rooms"]:
        pt = (float(room["x_m"]), float(room["y_m"]))
        for poly in wall_polys_ind:
            assert cv2.pointPolygonTest(poly, pt, False) < 0

    # 16:9 multi-room commercial plan (wall recovery + Manhattan 90° + commercial room labels)
    png, part_mids = _make_wide_16_9_commercial_plan()
    comm_res = extractor.extract(png, wall_height_m=3.2, target_width_m=24.0)
    data = comm_res.model_dump()
    _assert_valid_result(data, expected_height=3.2, target_width=24.0, min_walls=4, max_walls=80)

    names_upper = [r["name"].upper() for r in data["rooms"]]
    for expected in ("CONFERENCE", "SERVER", "HALLWAY", "EXIT", "CORRIDOR"):
        assert any(expected in n for n in names_upper), f"Missing {expected} in {names_upper}"

    wall_polys = [np.asarray(p["outer"], dtype=np.float32) for p in data["polygons"]["wall"]]
    all_xs = [float(x) for p in data["polygons"]["wall"] for x, _ in p["outer"]]
    all_ys = [float(y) for p in data["polygons"]["wall"] for _, y in p["outer"]]
    mx_min, mx_max = min(all_xs), max(all_xs)
    my_min, my_max = min(all_ys), max(all_ys)

    covered = 0
    for px, py in part_mids:
        ux = (px - 80.0) / (1840.0 - 80.0)
        uy = (py - 90.0) / (990.0 - 90.0)
        pt = (mx_min + ux * (mx_max - mx_min), my_min + uy * (my_max - my_min))
        if max(cv2.pointPolygonTest(poly, pt, True) for poly in wall_polys) >= -0.25:
            covered += 1
    assert covered == len(part_mids), f"Only {covered}/{len(part_mids)} interior partitions recovered"

    total_edges = 0
    ortho_edges = 0
    for p in data["polygons"]["wall"]:
        ring = p["outer"]
        n = len(ring)
        for i in range(n):
            x1, y1 = ring[i]
            x2, y2 = ring[(i + 1) % n]
            if math.hypot(x2 - x1, y2 - y1) < 0.05:
                continue
            ang = abs(math.degrees(math.atan2(y2 - y1, x2 - x1)))
            total_edges += 1
            if ang <= 1.5 or abs(ang - 180.0) <= 1.5 or abs(ang - 90.0) <= 1.5:
                ortho_edges += 1
    ortho_ratio = ortho_edges / max(1, total_edges)
    assert ortho_ratio >= 0.90, f"Expected >=90% ortho edges, got {ortho_ratio * 100:.1f}%"

    print(
        f"16:9 commercial: rooms={[r['name'] for r in data['rooms']]} "
        f"partitions={covered}/{len(part_mids)} ortho={ortho_edges}/{total_edges} ({ortho_ratio * 100:.1f}%) "
        f"infer={data['inference_ms']}ms"
    )


def test_fastapi_extract_endpoint_all_presets() -> None:
    client = TestClient(app)
    health = client.get("/api/v1/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    sample_resp = client.get("/api/v1/floorplan/samples/solid_dark")
    assert sample_resp.status_code == 200
    indian_png = _make_indian_cad_text_plan()
    wide_png, _ = _make_wide_16_9_commercial_plan()

    # Default (no detail_level -> "standard")
    r_def = client.post(
        "/api/v1/floorplan/extract",
        files={"file": ("solid_dark.png", sample_resp.content, "image/png")},
        data={"wall_height_m": "3.0", "target_width_m": "12.0"},
    )
    assert r_def.status_code == 200, r_def.text
    d_def = r_def.json()
    assert d_def["detail_level"] == "standard"
    _assert_valid_result(d_def, expected_height=3.0, target_width=12.0)

    # Explicit standard & large
    for level in ("standard", "large"):
        resp = client.post(
            "/api/v1/floorplan/extract",
            files={"file": ("indian_cad.png", indian_png, "image/png")},
            data={"detail_level": level, "wall_height_m": "3.0", "target_width_m": "12.0"},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["detail_level"] == level
        _assert_valid_result(body, expected_height=3.0, target_width=12.0)
        print(
            f"kelpod_hybrid {level}: device={body['device_used']} infer={body['inference_ms']}ms "
            f"polys={{w:{len(body['polygons']['wall'])}, d:{len(body['polygons']['door'])}, win:{len(body['polygons']['window'])}}} "
            f"walls={len(body['walls'])} rooms={[r['name'] for r in body['rooms']]}"
        )

    # Explicit ultra (2x2 tiled + relaxed opening fusion)
    r_ultra = client.post(
        "/api/v1/floorplan/extract",
        files={"file": ("wide_16_9.png", wide_png, "image/png")},
        data={"detail_level": "ultra", "wall_height_m": "3.2", "target_width_m": "24.0"},
    )
    assert r_ultra.status_code == 200, r_ultra.text
    d_ultra = r_ultra.json()
    assert d_ultra["detail_level"] == "ultra"
    _assert_valid_result(d_ultra, expected_height=3.2, target_width=24.0, min_walls=4, max_walls=80)

    door_polys = [
        ShapelyPolygon(p["outer"]).buffer(0)
        for p in d_ultra["polygons"]["door"]
        if len(p["outer"]) >= 3
    ]
    for i in range(len(door_polys)):
        for j in range(i + 1, len(door_polys)):
            pi, pj = door_polys[i], door_polys[j]
            ua = pi.union(pj).area
            if ua > 1e-6:
                assert pi.intersection(pj).area / ua < 0.70

    print(
        f"kelpod_hybrid ultra (2x2 tiled): device={d_ultra['device_used']} infer={d_ultra['inference_ms']}ms "
        f"polys={{w:{len(d_ultra['polygons']['wall'])}, d:{len(d_ultra['polygons']['door'])}, win:{len(d_ultra['polygons']['window'])}}} "
        f"walls={len(d_ultra['walls'])}"
    )

    bad = client.post(
        "/api/v1/floorplan/extract",
        files={"file": ("broken.png", b"not-an-image", "image/png")},
    )
    assert bad.status_code == 400

    loaded_cairo = [m for m in sys.modules if "cairo" in m.lower()]
    assert not loaded_cairo, f"Unexpected cairo imports: {loaded_cairo}"
    loaded_legacy = [
        m for m in sys.modules
        if any(tok in m for tok in ("rivox_unet_extractor", "unet_extractor", "opencv_extractor"))
    ]
    assert not loaded_legacy, f"Unexpected legacy extractor imports: {loaded_legacy}"


if __name__ == "__main__":
    test_preprocessing_filters()
    test_wall_island_pruning()
    test_double_door_stub_bridging_and_tiled_nms()
    test_is_ultra_fuse_openings_and_opening_symbol()
    test_kelpod_ocr_colored_and_16_9_commercial()
    test_fastapi_extract_endpoint_all_presets()
    print("ALL BACKEND TESTS PASSED")

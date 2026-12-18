"""FastAPI entrypoint for RIVOX 2.0 floor plan extraction service."""

from __future__ import annotations

from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from app.extractors import BaseFloorPlanExtractor, KelpodHybridExtractor
from app.samples import generate_sample_floorplan
from app.schemas import CanonicalBuildingResponse, DetailLevel

app = FastAPI(
    title="RIVOX 2.0 Floor Plan Extractor API",
    version="2.0.0",
    description="Extracts 2D architectural floor plans into Canonical Building JSON for 3D rendering using Kelpod + FloorCAD Hybrid.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Sole active extractor singleton (Kelpod ONNX + FloorCAD YOLOv8n + RapidOCR).
extractor: BaseFloorPlanExtractor = KelpodHybridExtractor()


@app.get("/api/v1/health")
def health() -> dict[str, str]:
    """Liveness check endpoint."""
    return {"status": "ok", "service": "rivox-2.0-extractor"}


@app.get("/api/v1/floorplan/samples/{style}")
def get_sample_floorplan(style: str) -> Response:
    """Return a built-in synthetic floor plan PNG for testing all 3 CAD styles."""
    if style not in {"solid_dark", "filled_grey", "double_line_cad"}:
        raise HTTPException(
            status_code=404,
            detail="Sample style must be one of: solid_dark, filled_grey, double_line_cad.",
        )
    png_bytes = generate_sample_floorplan(style)
    return Response(content=png_bytes, media_type="image/png")


@app.post("/api/v1/floorplan/extract", response_model=CanonicalBuildingResponse)
async def extract_floorplan(
    file: UploadFile = File(..., description="2D floor plan image (PNG/JPG/WEBP)"),
    strip_colored_cad: bool = Form(True),
    ocr_clean_text: bool = Form(True),
    prune_wall_islands: bool = Form(True),
    detail_level: DetailLevel = Form("standard"),
    wall_height_m: float = Form(3.0, gt=0.2, le=20.0),
    target_width_m: float = Form(12.0, gt=1.0, le=200.0),
) -> CanonicalBuildingResponse:
    """Extract Canonical Building JSON from a single uploaded 2D floor plan image."""
    image_bytes = await file.read()
    if not image_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    try:
        return extractor.extract(
            image_bytes,
            wall_height_m=wall_height_m,
            target_width_m=target_width_m,
            strip_colored_cad=strip_colored_cad,
            ocr_clean_text=ocr_clean_text,
            prune_wall_islands=prune_wall_islands,
            detail_level=detail_level,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Floor plan extraction failed: {exc}") from exc

"""Pydantic schemas for the Canonical Building JSON contract."""

from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field

EngineType = Literal["kelpod_hybrid"]
DetailLevel = Literal["standard", "large", "ultra"]


class BoundsM(BaseModel):
    """Physical bounding box of the extracted floor plan in metres."""

    width: float = Field(..., gt=0, description="Floor plan width along X axis in metres")
    depth: float = Field(..., gt=0, description="Floor plan depth along Y/Z axis in metres")


class WallSegment(BaseModel):
    """Single straight wall segment centred around (0, 0) in metres."""

    id: str = Field(..., description="Unique wall identifier (e.g. w_1)")
    x1: float = Field(..., description="Start X coordinate in metres")
    y1: float = Field(..., description="Start Y coordinate in metres")
    x2: float = Field(..., description="End X coordinate in metres")
    y2: float = Field(..., description="End Y coordinate in metres")
    thickness_m: float = Field(..., gt=0, description="Estimated wall thickness in metres")


class Polygon2D(BaseModel):
    """Closed 2D polygon (outer ring + optional holes) centred around (0, 0) in metres."""

    id: str = Field(..., description="Unique polygon identifier (e.g. wall_1, door_1)")
    outer: list[list[float]] = Field(..., description="Outer ring vertices [[x, y], ...] in metres")
    holes: list[list[list[float]]] = Field(
        default_factory=list,
        description="Interior hole rings [[[x, y], ...], ...] in metres",
    )


class BuildingPolygons(BaseModel):
    """Structural polygons segmented by the ResNet-34 UNet extractor."""

    wall: list[Polygon2D] = Field(default_factory=list)
    door: list[Polygon2D] = Field(default_factory=list)
    window: list[Polygon2D] = Field(default_factory=list)


class RoomLabel(BaseModel):
    """Detected architectural room label centred around (0, 0) in metres."""

    id: str = Field(..., description="Unique room identifier (e.g. room_1)")
    name: str = Field(..., description="Normalized display name (e.g. Living Room)")
    x_m: float = Field(..., description="Room label centre X coordinate in metres")
    y_m: float = Field(..., description="Room label centre Y coordinate in metres")
    confidence: float = Field(default=1.0, ge=0.0, le=1.0, description="OCR confidence score")
    ocr_raw: str = Field(default="", description="Raw OCR string before normalization")


class CanonicalBuildingResponse(BaseModel):
    """Canonical Building JSON returned by the floor plan extraction endpoint."""

    floor_id: str = Field(default="F1", description="Floor identifier")
    floor_height_m: float = Field(..., gt=0, description="Extruded wall height in metres")
    bounds_m: BoundsM
    walls: list[WallSegment]
    polygons: BuildingPolygons | None = Field(
        default=None,
        description="Exact segmented wall/door/window polygons in centred metres",
    )
    rooms: list[RoomLabel] = Field(
        default_factory=list,
        description="Detected architectural room tags centred around (0, 0) in metres",
    )
    ocr_boxes_erased: int = Field(
        default=0,
        ge=0,
        description="Count of OCR text bounding boxes erased on the temporary inference image",
    )
    preview_overlay_base64: str = Field(
        ...,
        description="Data URI PNG showing detected walls (blue), doors (amber), and windows (cyan)",
    )
    preview_base_base64: str | None = Field(
        default=None,
        description="Data URI PNG of the un-overlaid aligned base floor plan for the 2D cleanup editor",
    )
    detected_style: str | None = Field(
        default=None,
        description="Extraction pipeline identifier",
    )
    engine_used: EngineType = Field(
        default="kelpod_hybrid",
        description="Extraction engine that generated this response",
    )
    device_used: str = Field(
        default="CPU",
        description="Compute device used for inference (CUDA / MPS / CPU)",
    )
    inference_ms: float = Field(
        default=0.0,
        ge=0.0,
        description="Extraction / inference wall-clock duration in milliseconds",
    )
    detail_level: DetailLevel | None = Field(
        default=None,
        description="Resolution/imgsz preset used by kelpod_hybrid (standard / large / ultra)",
    )

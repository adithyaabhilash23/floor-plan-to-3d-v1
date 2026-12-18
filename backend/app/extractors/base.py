"""Abstract base class for floor plan extractors."""

from __future__ import annotations

from abc import ABC, abstractmethod

from app.schemas import CanonicalBuildingResponse, DetailLevel


class BaseFloorPlanExtractor(ABC):
    """Interface for extracting Canonical Building JSON from a 2D floor plan image."""

    @abstractmethod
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
        """Extract wall/opening geometry, room labels, and overlay preview from raw image bytes."""
        raise NotImplementedError

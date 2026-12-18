export type EngineType = "kelpod_hybrid";
export type DetailLevel = "standard" | "large" | "ultra";
export type PolygonClass = "wall" | "door" | "window";

export interface BoundsM {
  width: number;
  depth: number;
}

export interface WallSegment {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness_m: number;
}

export interface Polygon2D {
  id: string;
  outer: [number, number][];
  holes: [number, number][][];
}

export interface BuildingPolygons {
  wall: Polygon2D[];
  door: Polygon2D[];
  window: Polygon2D[];
}

export interface RoomLabel {
  id: string;
  name: string;
  x_m: number;
  y_m: number;
  confidence: number;
  ocr_raw: string;
}

export interface CanonicalBuildingJSON {
  floor_id: string;
  floor_height_m: number;
  bounds_m: BoundsM;
  walls: WallSegment[];
  polygons?: BuildingPolygons | null;
  rooms?: RoomLabel[];
  ocr_boxes_erased?: number;
  preview_overlay_base64: string;
  preview_base_base64?: string | null;
  detected_style?: string | null;
  engine_used?: EngineType;
  device_used?: string;
  inference_ms?: number;
  detail_level?: DetailLevel | null;
}

export interface ExtractFloorPlanParams {
  file: File;
  detailLevel: DetailLevel;
  wallHeightM: number;
  targetWidthM: number;
}

export interface SelectedElementRef {
  kind: PolygonClass;
  id: string;
}

import type { CanonicalBuildingJSON, ExtractFloorPlanParams } from "../types/building";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";

export async function extractFloorPlan(
  params: ExtractFloorPlanParams,
  signal?: AbortSignal,
): Promise<CanonicalBuildingJSON> {
  const formData = new FormData();
  formData.append("file", params.file);
  formData.append("detail_level", params.detailLevel);
  formData.append("wall_height_m", params.wallHeightM.toString());
  formData.append("target_width_m", params.targetWidthM.toString());

  const response = await fetch(`${API_BASE}/api/v1/floorplan/extract`, {
    method: "POST",
    body: formData,
    signal,
  });

  if (!response.ok) {
    let detail = `Extraction failed (${response.status})`;
    try {
      const payload = (await response.json()) as { detail?: string };
      if (payload?.detail) detail = payload.detail;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new Error(detail);
  }

  return (await response.json()) as CanonicalBuildingJSON;
}

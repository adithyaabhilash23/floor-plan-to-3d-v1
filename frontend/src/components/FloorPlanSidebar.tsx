import { useId, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Crosshair,
  Download,
  FileImage,
  GripVertical,
  Layers,
  Loader2,
  PencilRuler,
  Sparkles,
  Trash2,
  Upload,
  Video,
} from "lucide-react";
import type { CameraPlacement, CanonicalBuildingJSON, DetailLevel, RoomLabel } from "../types/building";
import { FloorPlanEditorDialog } from "./FloorPlanEditorDialog";

interface FloorPlanSidebarProps {
  selectedFile: File | null;
  originalPreviewUrl: string | null;
  detailLevel: DetailLevel;
  wallHeightM: number;
  targetWidthM: number;
  isExtracting: boolean;
  errorMessage: string | null;
  statusMessage: string | null;
  building: CanonicalBuildingJSON | null;
  selectedCameraId: string | null;
  isPlacingCamera: boolean;
  onFileSelect: (file: File) => void;
  onDetailLevelChange: (level: DetailLevel) => void;
  onWallHeightChange: (value: number) => void;
  onTargetWidthChange: (value: number) => void;
  onExtractSubmit: () => void;
  onApplyCleanup: (updated: {
    walls: CanonicalBuildingJSON["walls"];
    polygons: NonNullable<CanonicalBuildingJSON["polygons"]> | null;
    rooms: RoomLabel[];
  }) => void;
  onTogglePlaceCamera: () => void;
  onSelectCamera: (id: string | null) => void;
  onFocusCamera: (id: string) => void;
  onUpdateCamera: (id: string, patch: Partial<CameraPlacement>) => void;
  onDeleteCamera: (id: string) => void;
  onBackToHome?: () => void;
  onExportedJson?: (floorId: string) => void;
}

export function FloorPlanSidebar({
  selectedFile,
  originalPreviewUrl,
  detailLevel,
  wallHeightM,
  targetWidthM,
  isExtracting,
  errorMessage,
  statusMessage,
  building,
  selectedCameraId,
  isPlacingCamera,
  onFileSelect,
  onDetailLevelChange,
  onWallHeightChange,
  onTargetWidthChange,
  onExtractSubmit,
  onApplyCleanup,
  onTogglePlaceCamera,
  onSelectCamera,
  onFocusCamera,
  onUpdateCamera,
  onDeleteCamera,
  onBackToHome,
  onExportedJson,
}: FloorPlanSidebarProps) {
  const fileInputId = useId();
  const heightId = useId();
  const widthId = useId();
  const formHeadingId = useId();

  const [isDragOver, setIsDragOver] = useState(false);
  const [previewMode, setPreviewMode] = useState<"overlay" | "original">("overlay");
  const [copiedJson, setCopiedJson] = useState(false);
  const [showJsonInspector, setShowJsonInspector] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);

  const activePreviewSrc =
    previewMode === "overlay" && building?.preview_overlay_base64
      ? building.preview_overlay_base64
      : originalPreviewUrl;

  const hasPolygons = Boolean(building?.polygons);
  const wallCount = building?.polygons ? building.polygons.wall.length : (building?.walls.length ?? 0);
  const doorCount = building?.polygons ? building.polygons.door.length : 0;
  const windowCount = building?.polygons ? building.polygons.window.length : 0;

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith("image/")) {
      onFileSelect(file);
    }
  };

  const handleCopyJson = async () => {
    if (!building) return;
    const {
      preview_overlay_base64: _ov,
      preview_base_base64: _base,
      ...compact
    } = building;
    const formatted = JSON.stringify(
      { ...compact, preview_overlay_base64: "<data:image/png;base64,...>" },
      null,
      2,
    );
    await navigator.clipboard.writeText(formatted);
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1800);
  };

  const handleDownloadJson = () => {
    if (!building) return;
    const blob = new Blob([JSON.stringify(building, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `rivox-${building.floor_id.toLowerCase()}-building.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    onExportedJson?.(building.floor_id);
  };

  return (
    <aside className="flex h-full w-full flex-col border-r border-slate-800/80 bg-slate-950/95 text-slate-100 lg:w-[400px] lg:shrink-0">
      {/* Header */}
      <header className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-5 py-4">
        <div className="flex items-center gap-3">
          {onBackToHome && (
            <button
              type="button"
              onClick={onBackToHome}
              title="Back to Home"
              aria-label="Back to Home"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#1c2538] bg-[#0d1322] text-slate-300 transition-colors hover:border-[#3b82f6]/50 hover:text-white"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
            <Layers className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-white">RIVOX 2.0</h1>
            <p className="text-xs text-slate-400">2D Floor Plan to 3D Mesh</p>
          </div>
        </div>
        <span className="rounded-full bg-slate-800/90 px-2.5 py-0.5 text-[11px] font-medium text-sky-300 ring-1 ring-slate-700">
          Kelpod + FloorCAD
        </span>
      </header>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <form
          aria-labelledby={formHeadingId}
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            onExtractSubmit();
          }}
        >
          <h2 id={formHeadingId} className="visually-hidden">
            Floor plan extraction parameters
          </h2>

          {/* Upload Zone */}
          <div className="space-y-2.5">
            <label htmlFor={fileInputId} className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
              Floor Plan Image (PNG / JPG)
            </label>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={handleDrop}
              className={`rounded-xl border-2 border-dashed p-3.5 transition-colors ${
                isDragOver
                  ? "border-sky-400 bg-sky-500/10"
                  : "border-slate-700/90 bg-slate-900/60 hover:border-slate-600"
              }`}
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5 rounded-lg bg-slate-800 p-2 text-sky-400">
                  <Upload className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <input
                    id={fileInputId}
                    name="file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) onFileSelect(file);
                    }}
                    className="block w-full text-xs text-slate-300"
                  />
                  <p className="text-[11px] text-slate-400">
                    {selectedFile
                      ? `Selected: ${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)`
                      : "Drop a 2D floor plan image here or choose a file."}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Active Engine Card + Always-Visible Detection Detail Presets */}
          <fieldset className="space-y-3 rounded-xl border border-slate-800/90 bg-slate-900/40 p-3.5">
            <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Extractor Engine
            </legend>

            <div className="flex items-start gap-2.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold leading-tight text-white">
                  Kelpod + FloorCAD Hybrid
                </div>
                <div className="mt-0.5 text-[11px] text-slate-300">
                  White-BG segmenter + YOLOv8n CAD opening boost
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Detection Detail
              </span>
              <div
                role="radiogroup"
                aria-label="Detection Detail"
                className="grid grid-cols-3 gap-1 rounded-lg bg-slate-950 p-1 ring-1 ring-slate-800"
              >
                {(
                  [
                    { value: "standard" as DetailLevel, label: "Standard", sub: "640px" },
                    { value: "large" as DetailLevel, label: "Large", sub: "1280px" },
                    { value: "ultra" as DetailLevel, label: "Ultra", sub: "1600px" },
                  ] as const
                ).map((opt) => {
                  const checked = detailLevel === opt.value;
                  return (
                    <label
                      key={opt.value}
                      className={`flex cursor-pointer flex-col items-center justify-center rounded-md px-1.5 py-1.5 text-center transition ${
                        checked
                          ? "bg-sky-500 text-slate-950 shadow-sm"
                          : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      <input
                        type="radio"
                        name="detail_level"
                        value={opt.value}
                        checked={checked}
                        onChange={() => onDetailLevelChange(opt.value)}
                        className="visually-hidden"
                      />
                      <span className="text-[11px] font-semibold leading-tight">{opt.label}</span>
                      <span
                        className={`font-mono text-[10px] leading-tight ${
                          checked ? "text-slate-900/80" : "text-slate-400"
                        }`}
                      >
                        {opt.sub}
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="text-[11px] leading-snug text-slate-400">
                Increase if small doors are missed on large multi-wing plans.
              </p>
            </div>

            {building && (
              <div className="flex items-center justify-between rounded-lg bg-slate-950/90 px-2.5 py-1.5 ring-1 ring-slate-800">
                <span className="text-[11px] text-slate-400">Last Hybrid Run</span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/30">
                  <span>{building.device_used ?? "CPU"}</span>
                  <span aria-hidden="true">·</span>
                  <span>{(building.inference_ms ?? 0).toFixed(1)} ms</span>
                </span>
              </div>
            )}
          </fieldset>

          {/* Real-World Scale */}
          <div className="rounded-xl border border-slate-800/90 bg-slate-900/40 p-3.5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={heightId} className="mb-1 block text-xs font-medium text-slate-300">
                  Wall Height (m)
                </label>
                <input
                  id={heightId}
                  name="wall_height_m"
                  type="number"
                  min={0.5}
                  max={15}
                  step={0.1}
                  required
                  value={wallHeightM}
                  onChange={(e) => onWallHeightChange(parseFloat(e.target.value) || 3.0)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white"
                />
              </div>
              <div>
                <label htmlFor={widthId} className="mb-1 block text-xs font-medium text-slate-300">
                  Longest Axis (m)
                </label>
                <input
                  id={widthId}
                  name="target_width_m"
                  type="number"
                  min={2}
                  max={150}
                  step={0.5}
                  required
                  value={targetWidthM}
                  onChange={(e) => onTargetWidthChange(parseFloat(e.target.value) || 12.0)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white"
                />
              </div>
            </div>
          </div>

          {/* Primary Submit */}
          <button
            type="submit"
            disabled={isExtracting}
            aria-busy={isExtracting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-sky-500/20 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isExtracting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Running Kelpod + FloorCAD Hybrid…
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                Extract & Build 3D Mesh
              </>
            )}
          </button>
        </form>

        {/* Live Status / Error Region */}
        <div role="status" aria-live="polite" className="min-h-0">
          {errorMessage && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {errorMessage}
            </div>
          )}
          {!errorMessage && statusMessage && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
              {statusMessage}
            </div>
          )}
        </div>

        {/* 2D Detection Overlay Preview */}
        {activePreviewSrc && (
          <section className="space-y-2 rounded-xl border border-slate-800/90 bg-slate-900/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <FileImage className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                <span>2D Overlay</span>
              </div>
              <div className="flex items-center gap-1">
                {building?.preview_overlay_base64 && originalPreviewUrl && (
                  <div className="inline-flex rounded-lg bg-slate-950 p-0.5 ring-1 ring-slate-800">
                    <button
                      type="button"
                      onClick={() => setPreviewMode("overlay")}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                        previewMode === "overlay"
                          ? "bg-sky-500 text-slate-950"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      Overlay
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewMode("original")}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                        previewMode === "original"
                          ? "bg-sky-500 text-slate-950"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      Original
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-slate-800 bg-white">
              <img
                src={activePreviewSrc}
                alt={
                  previewMode === "overlay" && building
                    ? "Detected architectural walls (blue), doors (amber), and windows (cyan) overlaid on floor plan"
                    : "Uploaded 2D floor plan"
                }
                className="max-h-52 w-full object-contain"
              />
            </div>

            {hasPolygons && (
              <div className="flex items-center justify-center gap-4 text-[11px] text-slate-400">
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-blue-500" aria-hidden="true" />
                  Walls
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" aria-hidden="true" />
                  Doors
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-cyan-500" aria-hidden="true" />
                  Windows
                </span>
              </div>
            )}

            {building && (
              <button
                type="button"
                onClick={() => setEditorOpen(true)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-200 transition hover:bg-sky-500/20"
              >
                <PencilRuler className="h-3.5 w-3.5" aria-hidden="true" />
                Open 2D Cleanup Editor (Delete / Draw Walls)
              </button>
            )}
          </section>
        )}

        {/* CCTV Camera Placement Controls */}
        {building && (
          <section className="space-y-2.5 rounded-xl border border-[#1c2538] bg-[#0d1322] p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                CCTV Cameras
              </h3>
              <span className="font-mono text-[11px] text-cyan-300">
                {building.cameras?.length ?? 0} placed
              </span>
            </div>

            <div
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("application/x-rivox-camera", JSON.stringify({ type: "cctv" }));
                e.dataTransfer.setData("text/plain", "rivox-camera");
                e.dataTransfer.effectAllowed = "copy";
              }}
              className="flex cursor-grab items-center gap-2.5 rounded-lg border border-[#1c2538] bg-[#141c2e] px-3 py-2.5 transition-colors hover:border-[#06b6d4]/60 hover:bg-[#192338] active:cursor-grabbing"
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#06b6d4]/15 text-[#06b6d4]">
                <Video className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-100">CCTV Camera</div>
                <div className="text-[11px] text-slate-400">
                  Drag onto 3D floor or click Add Camera
                </div>
              </div>
              <GripVertical className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            </div>

            <button
              type="button"
              aria-pressed={isPlacingCamera}
              onClick={onTogglePlaceCamera}
              className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                isPlacingCamera
                  ? "border-[#06b6d4] bg-[#06b6d4] text-[#080c14]"
                  : "border-[#06b6d4]/40 bg-[#06b6d4]/10 text-cyan-200 hover:bg-[#06b6d4]/20"
              }`}
            >
              <Video className="h-3.5 w-3.5" aria-hidden="true" />
              {isPlacingCamera ? "Cancel Placement (Esc)" : "Add Camera"}
            </button>

            {/* Placed Cameras List */}
            {(() => {
              const cameras = building.cameras ?? [];
              const selectedCamera = cameras.find((c) => c.id === selectedCameraId) ?? null;

              return (
                <div className="space-y-2.5 pt-1">
                  {cameras.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[#1c2538] bg-[#080c14]/60 px-3 py-3 text-center text-[11px] text-slate-500">
                      No cameras placed yet.
                    </div>
                  ) : (
                    <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-0.5" aria-label="Placed cameras">
                      {cameras.map((cam) => {
                        const isActive = cam.id === selectedCameraId;
                        return (
                          <li
                            key={cam.id}
                            className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
                              isActive
                                ? "border-[#3b82f6]/70 bg-[#3b82f6]/12"
                                : "border-[#1c2538] bg-[#080c14]/70 hover:border-[#2a3650] hover:bg-[#141c2e]/70"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => onSelectCamera(cam.id)}
                              className="min-w-0 flex-1 cursor-pointer text-left"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    isActive ? "bg-[#3b82f6]" : "bg-[#06b6d4]"
                                  }`}
                                />
                                <span className="font-mono text-[11px] font-semibold text-white">
                                  {cam.id}
                                </span>
                                <span className="truncate text-[11px] text-slate-300">
                                  {cam.name}
                                </span>
                              </div>
                              <div className="mt-0.5 flex items-center gap-1.5 pl-3 text-[10px] text-slate-400">
                                <span className="truncate">{cam.room_name || "Unassigned"}</span>
                                <span className="text-slate-600">·</span>
                                <span className="font-mono text-cyan-300/90">
                                  {cam.stream_id || "—"}
                                </span>
                              </div>
                            </button>

                            <button
                              type="button"
                              onClick={() => onFocusCamera(cam.id)}
                              title={`Locate ${cam.id} in 3D`}
                              aria-label={`Locate ${cam.id} in 3D`}
                              className="cursor-pointer rounded-md p-1.5 text-slate-400 transition-colors hover:bg-[#141c2e] hover:text-cyan-300"
                            >
                              <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteCamera(cam.id)}
                              title={`Delete ${cam.id}`}
                              aria-label={`Delete ${cam.id}`}
                              className="cursor-pointer rounded-md p-1.5 text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  {/* Full Camera Detail Inspector */}
                  {selectedCamera && (
                    <div className="space-y-2.5 rounded-lg border border-[#3b82f6]/40 bg-[#080c14]/90 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-[#93c5fd]">
                          {selectedCamera.id} Details
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          ({selectedCamera.x.toFixed(2)}, {selectedCamera.y.toFixed(2)}) m
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[10px] text-slate-400">Name</span>
                          <input
                            type="text"
                            value={selectedCamera.name}
                            onChange={(e) =>
                              onUpdateCamera(selectedCamera.id, { name: e.target.value })
                            }
                            className="w-full rounded-md border border-[#1c2538] bg-[#0d1322] px-2 py-1 text-[11px] text-slate-100 focus:border-[#3b82f6] focus:outline-none"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[10px] text-slate-400">Stream ID</span>
                          <input
                            type="text"
                            value={selectedCamera.stream_id ?? ""}
                            onChange={(e) =>
                              onUpdateCamera(selectedCamera.id, { stream_id: e.target.value })
                            }
                            placeholder="cam1"
                            className="w-full rounded-md border border-[#1c2538] bg-[#0d1322] px-2 py-1 font-mono text-[11px] text-cyan-200 focus:border-[#06b6d4] focus:outline-none"
                          />
                        </label>
                      </div>

                      <label className="block space-y-1">
                        <span className="text-[10px] text-slate-400">Room Binding</span>
                        <select
                          value={selectedCamera.room_name ?? ""}
                          onChange={(e) =>
                            onUpdateCamera(selectedCamera.id, {
                              room_name: e.target.value || undefined,
                            })
                          }
                          className="w-full rounded-md border border-[#1c2538] bg-[#0d1322] px-2 py-1 text-[11px] text-slate-100 focus:border-[#3b82f6] focus:outline-none"
                        >
                          <option value="">Unassigned</option>
                          {(building.rooms ?? []).map((r) => (
                            <option key={r.id} value={r.name}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="space-y-2 text-[11px]">
                        <label className="block space-y-0.5">
                          <div className="flex justify-between text-slate-400">
                            <span>Height</span>
                            <span className="font-mono text-slate-200">
                              {selectedCamera.height_m.toFixed(1)}m
                            </span>
                          </div>
                          <input
                            type="range"
                            min={1.2}
                            max={Math.max(2.5, building.floor_height_m)}
                            step={0.1}
                            value={selectedCamera.height_m}
                            onChange={(e) =>
                              onUpdateCamera(selectedCamera.id, {
                                height_m: Number(e.target.value),
                              })
                            }
                            className="w-full cursor-pointer accent-[#3b82f6]"
                          />
                        </label>

                        <label className="block space-y-0.5">
                          <div className="flex justify-between text-slate-400">
                            <span>FOV</span>
                            <span className="font-mono text-slate-200">
                              {Math.round(selectedCamera.fov_deg)}°
                            </span>
                          </div>
                          <input
                            type="range"
                            min={45}
                            max={120}
                            step={1}
                            value={selectedCamera.fov_deg}
                            onChange={(e) =>
                              onUpdateCamera(selectedCamera.id, {
                                fov_deg: Number(e.target.value),
                              })
                            }
                            className="w-full cursor-pointer accent-[#06b6d4]"
                          />
                        </label>

                        <label className="block space-y-0.5">
                          <div className="flex justify-between text-slate-400">
                            <span>Aim (Yaw)</span>
                            <span className="font-mono text-slate-200">
                              {Math.round(selectedCamera.yaw_deg)}°
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={360}
                            step={1}
                            value={selectedCamera.yaw_deg}
                            onChange={(e) =>
                              onUpdateCamera(selectedCamera.id, {
                                yaw_deg: Number(e.target.value),
                              })
                            }
                            className="w-full cursor-pointer accent-[#3b82f6]"
                          />
                        </label>

                        <label className="block space-y-0.5">
                          <div className="flex justify-between text-slate-400">
                            <span>Tilt (Pitch)</span>
                            <span className="font-mono text-slate-200">
                              {Math.round(selectedCamera.pitch_deg)}°
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-60}
                            max={0}
                            step={1}
                            value={selectedCamera.pitch_deg}
                            onChange={(e) =>
                              onUpdateCamera(selectedCamera.id, {
                                pitch_deg: Number(e.target.value),
                              })
                            }
                            className="w-full cursor-pointer accent-[#3b82f6]"
                          />
                        </label>

                        <label className="block space-y-0.5">
                          <div className="flex justify-between text-slate-400">
                            <span>Range</span>
                            <span className="font-mono text-slate-200">
                              {selectedCamera.range_m.toFixed(1)}m
                            </span>
                          </div>
                          <input
                            type="range"
                            min={3}
                            max={15}
                            step={0.5}
                            value={selectedCamera.range_m}
                            onChange={(e) =>
                              onUpdateCamera(selectedCamera.id, {
                                range_m: Number(e.target.value),
                              })
                            }
                            className="w-full cursor-pointer accent-[#06b6d4]"
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </section>
        )}

        {/* Canonical Building JSON Metrics & Export */}
        {building && (
          <section className="space-y-2.5 rounded-xl border border-slate-800/90 bg-slate-900/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Canonical Building ({building.floor_id})
              </h3>
              <div className="flex items-center gap-1">
                {building.detail_level && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-300">
                    {building.detail_level.toUpperCase()}
                  </span>
                )}
                {building.detected_style && (
                  <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                    {building.detected_style}
                  </span>
                )}
              </div>
            </div>

            {hasPolygons ? (
              <dl className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-slate-950/80 px-2 py-1.5 ring-1 ring-slate-800">
                  <dt className="text-[10px] text-blue-400">Walls</dt>
                  <dd className="font-mono text-sm font-semibold text-white">{wallCount}</dd>
                </div>
                <div className="rounded-lg bg-slate-950/80 px-2 py-1.5 ring-1 ring-slate-800">
                  <dt className="text-[10px] text-amber-400">Doors</dt>
                  <dd className="font-mono text-sm font-semibold text-white">{doorCount}</dd>
                </div>
                <div className="rounded-lg bg-slate-950/80 px-2 py-1.5 ring-1 ring-slate-800">
                  <dt className="text-[10px] text-cyan-400">Windows</dt>
                  <dd className="font-mono text-sm font-semibold text-white">{windowCount}</dd>
                </div>
              </dl>
            ) : null}

            <dl className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-slate-950/80 px-2 py-1.5 ring-1 ring-slate-800">
                <dt className="text-[10px] text-slate-400">Footprint</dt>
                <dd className="font-mono text-xs font-semibold text-white">
                  {building.bounds_m.width.toFixed(1)}×{building.bounds_m.depth.toFixed(1)}m
                </dd>
              </div>
              <div className="rounded-lg bg-slate-950/80 px-2 py-1.5 ring-1 ring-slate-800">
                <dt className="text-[10px] text-slate-400">Height</dt>
                <dd className="font-mono text-sm font-semibold text-white">
                  {building.floor_height_m.toFixed(1)}m
                </dd>
              </div>
              <div className="rounded-lg bg-slate-950/80 px-2 py-1.5 ring-1 ring-slate-800">
                <dt className="text-[10px] text-slate-400">Segments</dt>
                <dd className="font-mono text-sm font-semibold text-white">
                  {building.walls.length}
                </dd>
              </div>
            </dl>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCopyJson}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                {copiedJson ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy JSON
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Download .json
              </button>
            </div>

            <button
              type="button"
              aria-expanded={showJsonInspector}
              onClick={() => setShowJsonInspector((v) => !v)}
              className="w-full text-left text-[11px] font-medium text-sky-400 hover:text-sky-300"
            >
              {showJsonInspector ? "▾ Hide Canonical JSON" : "▸ Inspect Canonical JSON"}
            </button>

            {showJsonInspector && (
              <pre className="max-h-44 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-slate-300">
                {JSON.stringify(
                  {
                    floor_id: building.floor_id,
                    floor_height_m: building.floor_height_m,
                    engine_used: building.engine_used,
                    device_used: building.device_used,
                    inference_ms: building.inference_ms,
                    ...(building.detail_level ? { detail_level: building.detail_level } : {}),
                    ocr_boxes_erased: building.ocr_boxes_erased ?? 0,
                    bounds_m: building.bounds_m,
                    rooms: building.rooms ?? [],
                    cameras: building.cameras ?? [],
                    walls: building.walls,
                    ...(building.polygons ? { polygons: building.polygons } : {}),
                  },
                  null,
                  2,
                )}
              </pre>
            )}
          </section>
        )}
      </div>

      {/* Interactive 2D Overlay Cleanup Lightbox */}
      <FloorPlanEditorDialog
        open={editorOpen}
        building={building}
        originalPreviewUrl={originalPreviewUrl}
        onClose={() => setEditorOpen(false)}
        onApply={onApplyCleanup}
      />
    </aside>
  );
}

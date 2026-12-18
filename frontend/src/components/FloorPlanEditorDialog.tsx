import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Check,
  MapPin,
  MousePointerClick,
  PenLine,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import type {
  BuildingPolygons,
  CanonicalBuildingJSON,
  Polygon2D,
  PolygonClass,
  RoomLabel,
  WallSegment,
} from "../types/building";
import {
  medianWallThickness,
  nextElementId,
  polygonToSvgPath,
  segmentToRectPolygon,
  snapSegmentOrtho,
} from "../utils/polygonGeometry";

type EditorTool = "delete" | "draw" | "room";

interface EditorDraft {
  walls: WallSegment[];
  polygons: BuildingPolygons | null;
  rooms: RoomLabel[];
}

interface FloorPlanEditorDialogProps {
  open: boolean;
  building: CanonicalBuildingJSON | null;
  originalPreviewUrl: string | null;
  onClose: () => void;
  onApply: (updated: {
    walls: WallSegment[];
    polygons: BuildingPolygons | null;
    rooms: RoomLabel[];
  }) => void;
}

function cloneDraft(building: CanonicalBuildingJSON): EditorDraft {
  return {
    walls: building.walls.map((w) => ({ ...w })),
    polygons: building.polygons
      ? {
          wall: building.polygons.wall.map((p) => ({
            ...p,
            outer: p.outer.map(([x, y]) => [x, y] as [number, number]),
            holes: p.holes.map((h) => h.map(([x, y]) => [x, y] as [number, number])),
          })),
          door: building.polygons.door.map((p) => ({
            ...p,
            outer: p.outer.map(([x, y]) => [x, y] as [number, number]),
            holes: p.holes.map((h) => h.map(([x, y]) => [x, y] as [number, number])),
          })),
          window: building.polygons.window.map((p) => ({
            ...p,
            outer: p.outer.map(([x, y]) => [x, y] as [number, number]),
            holes: p.holes.map((h) => h.map(([x, y]) => [x, y] as [number, number])),
          })),
        }
      : null,
    rooms: (building.rooms ?? []).map((r) => ({ ...r })),
  };
}

const POLY_STYLE: Record<
  PolygonClass,
  { fill: string; stroke: string; label: string; dotClass: string }
> = {
  wall: {
    fill: "rgba(37, 99, 235, 0.36)",
    stroke: "#2563eb",
    label: "Wall",
    dotClass: "bg-blue-500",
  },
  door: {
    fill: "rgba(245, 158, 11, 0.48)",
    stroke: "#d97706",
    label: "Door",
    dotClass: "bg-amber-500",
  },
  window: {
    fill: "rgba(6, 182, 212, 0.48)",
    stroke: "#0891b2",
    label: "Window",
    dotClass: "bg-cyan-500",
  },
};

export function FloorPlanEditorDialog({
  open,
  building,
  originalPreviewUrl,
  onClose,
  onApply,
}: FloorPlanEditorDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const roomInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const thicknessId = useId();
  const roomNameId = useId();

  const [tool, setTool] = useState<EditorTool>("delete");
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [draftHistory, setDraftHistory] = useState<EditorDraft[]>([]);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [drawThickness, setDrawThickness] = useState<number>(0.2);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [roomNameInput, setRoomNameInput] = useState<string>("");
  const [dragState, setDragState] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    snapped: boolean;
  } | null>(null);
  const [hasChanges, setHasChanges] = useState(false);

  // Sync native <dialog> open/close state with prop.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && building) {
      setDraft(cloneDraft(building));
      setDraftHistory([]);
      setHoveredKey(null);
      setDragState(null);
      setSelectedRoomId(null);
      setRoomNameInput("");
      setHasChanges(false);
      setDrawThickness(medianWallThickness(building.walls));
      setTool("delete");
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, building]);

  // Focus inline room-name input whenever a room pin is selected or added.
  useEffect(() => {
    if (selectedRoomId && open) {
      roomInputRef.current?.focus();
      roomInputRef.current?.select();
    }
  }, [selectedRoomId, open]);

  const handleDraftUndo = () => {
    setDraftHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setDraft(last);
      setSelectedRoomId(null);
      setRoomNameInput("");
      setHasChanges(prev.length > 1);
      return prev.slice(0, -1);
    });
  };

  // Handle Ctrl+Z / Cmd+Z while the modal dialog is open.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.stopPropagation();
        handleDraftUndo();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  const baseImgSrc =
    building?.preview_base_base64 ?? originalPreviewUrl ?? building?.preview_overlay_base64 ?? null;

  const bounds = building?.bounds_m ?? { width: 12, depth: 10 };
  const viewBox = `${-bounds.width / 2} ${-bounds.depth / 2} ${bounds.width} ${bounds.depth}`;
  const pinUnit = Math.max(bounds.width, bounds.depth) / 100;

  const clientToSvgCoords = (clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const mapped = pt.matrixTransform(ctm.inverse());
    const x = Math.min(bounds.width / 2, Math.max(-bounds.width / 2, mapped.x));
    const y = Math.min(bounds.depth / 2, Math.max(-bounds.depth / 2, mapped.y));
    return [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
  };

  const pushHistory = (current: EditorDraft) => {
    setDraftHistory((prev) => [...prev.slice(-39), current]);
    setHasChanges(true);
  };

  const handleDeletePolygon = (kind: PolygonClass, id: string) => {
    if (!draft?.polygons) return;
    pushHistory(draft);
    setDraft({
      ...draft,
      polygons: {
        ...draft.polygons,
        [kind]: draft.polygons[kind].filter((p) => p.id !== id),
      },
    });
    setHoveredKey(null);
  };

  const handleDeleteWallSegment = (id: string) => {
    if (!draft) return;
    pushHistory(draft);
    setDraft({
      ...draft,
      walls: draft.walls.filter((w) => w.id !== id),
    });
    setHoveredKey(null);
  };

  const handleSelectRoomPin = (room: RoomLabel) => {
    setSelectedRoomId(room.id);
    setRoomNameInput(room.name);
  };

  const handleCommitRoomRename = () => {
    if (!draft || !selectedRoomId) return;
    const trimmed = roomNameInput.trim();
    if (!trimmed) return;
    const target = draft.rooms.find((r) => r.id === selectedRoomId);
    if (!target) return;
    if (target.name !== trimmed) {
      pushHistory(draft);
      setDraft({
        ...draft,
        rooms: draft.rooms.map((r) => (r.id === selectedRoomId ? { ...r, name: trimmed } : r)),
      });
    }
    setSelectedRoomId(null);
    setRoomNameInput("");
  };

  const handleDeleteRoom = (id: string) => {
    if (!draft) return;
    pushHistory(draft);
    setDraft({
      ...draft,
      rooms: draft.rooms.filter((r) => r.id !== id),
    });
    if (selectedRoomId === id) {
      setSelectedRoomId(null);
      setRoomNameInput("");
    }
  };

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (tool !== "room" || !draft) return;
    const coords = clientToSvgCoords(e.clientX, e.clientY);
    if (!coords) return;
    const newId = nextElementId(
      "room",
      draft.rooms.map((r) => r.id),
    );
    const defaultName = `Room ${draft.rooms.length + 1}`;
    const newRoom: RoomLabel = {
      id: newId,
      name: defaultName,
      x_m: coords[0],
      y_m: coords[1],
      confidence: 1.0,
      ocr_raw: "manual",
    };
    pushHistory(draft);
    setDraft({
      ...draft,
      rooms: [...draft.rooms, newRoom],
    });
    setSelectedRoomId(newId);
    setRoomNameInput(defaultName);
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (tool !== "draw" || e.button !== 0 || !draft) return;
    const coords = clientToSvgCoords(e.clientX, e.clientY);
    if (!coords) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({
      x1: coords[0],
      y1: coords[1],
      x2: coords[0],
      y2: coords[1],
      snapped: e.shiftKey,
    });
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragState) return;
    const raw = clientToSvgCoords(e.clientX, e.clientY);
    if (!raw) return;
    const [tx, ty] = e.shiftKey
      ? snapSegmentOrtho(dragState.x1, dragState.y1, raw[0], raw[1])
      : raw;
    setDragState({ ...dragState, x2: tx, y2: ty, snapped: e.shiftKey });
  };

  const handleSvgPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragState || !draft) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if capture was already released
    }

    const raw = clientToSvgCoords(e.clientX, e.clientY);
    const [tx, ty] = raw
      ? e.shiftKey
        ? snapSegmentOrtho(dragState.x1, dragState.y1, raw[0], raw[1])
        : raw
      : [dragState.x2, dragState.y2];

    const len = Math.hypot(tx - dragState.x1, ty - dragState.y1);
    setDragState(null);
    if (len < 0.08) return;

    const thick = Math.min(0.6, Math.max(0.08, drawThickness || 0.2));
    const wallSegId = nextElementId(
      "w",
      draft.walls.map((w) => w.id),
    );
    const newSeg: WallSegment = {
      id: wallSegId,
      x1: dragState.x1,
      y1: dragState.y1,
      x2: tx,
      y2: ty,
      thickness_m: thick,
    };

    let nextPolygons = draft.polygons;
    if (draft.polygons) {
      const polyId = nextElementId(
        "wall",
        draft.polygons.wall.map((p) => p.id),
      );
      const newPoly = segmentToRectPolygon(polyId, dragState.x1, dragState.y1, tx, ty, thick);
      if (newPoly) {
        nextPolygons = {
          ...draft.polygons,
          wall: [...draft.polygons.wall, newPoly],
        };
      }
    }

    pushHistory(draft);
    setDraft({
      ...draft,
      walls: [...draft.walls, newSeg],
      polygons: nextPolygons,
    });
  };

  const handleResetDraft = () => {
    if (!building) return;
    setDraft(cloneDraft(building));
    setDraftHistory([]);
    setHoveredKey(null);
    setDragState(null);
    setSelectedRoomId(null);
    setRoomNameInput("");
    setHasChanges(false);
  };

  const handleApplyClick = () => {
    if (!draft) return;
    onApply(draft);
    onClose();
  };

  const counts = useMemo(() => {
    if (!draft) return { walls: 0, doors: 0, windows: 0, rooms: 0 };
    if (draft.polygons) {
      return {
        walls: draft.polygons.wall.length,
        doors: draft.polygons.door.length,
        windows: draft.polygons.window.length,
        rooms: draft.rooms.length,
      };
    }
    return { walls: draft.walls.length, doors: 0, windows: 0, rooms: draft.rooms.length };
  }, [draft]);

  const dragLength = dragState
    ? Math.hypot(dragState.x2 - dragState.x1, dragState.y2 - dragState.y1)
    : 0;

  return (
    <dialog
      ref={dialogRef}
      closedby="closerequest"
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-[min(94vw,1120px)] max-w-[94vw] rounded-2xl border border-slate-700 bg-slate-950 p-0 text-slate-100 shadow-2xl backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm"
    >
      <div className="flex max-h-[92vh] flex-col">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3">
          <div className="min-w-0">
            <h1 id={titleId} className="text-sm font-semibold text-white">
              2D Overlay & Room Label Cleanup Editor
            </h1>
            <p className="text-[11px] text-slate-400">
              {tool === "delete"
                ? "Click any wall, door, or window to delete it, or click a room pin to rename/remove it."
                : tool === "draw"
                  ? "Click and drag to draw a missing wall segment. Hold Shift to snap 0°/90°."
                  : "Click anywhere on the floor plan to add a room label (e.g. Main Exit, Corridor), or click an existing pin to rename/delete."}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close 2D editor"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/60 px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg bg-slate-950 p-0.5 ring-1 ring-slate-800">
              <button
                type="button"
                autoFocus
                aria-pressed={tool === "delete"}
                onClick={() => {
                  setTool("delete");
                  setDragState(null);
                }}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                  tool === "delete"
                    ? "bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/40"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <MousePointerClick className="h-3.5 w-3.5" aria-hidden="true" />
                Delete Element
              </button>
              <button
                type="button"
                aria-pressed={tool === "draw"}
                onClick={() => {
                  setTool("draw");
                  setSelectedRoomId(null);
                }}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                  tool === "draw"
                    ? "bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/40"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                Draw Wall
              </button>
              <button
                type="button"
                aria-pressed={tool === "room"}
                onClick={() => {
                  setTool("room");
                  setDragState(null);
                }}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                  tool === "room"
                    ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                Add Room Label
              </button>
            </div>

            {tool === "draw" && (
              <label
                htmlFor={thicknessId}
                className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300"
              >
                <span>Thickness (m)</span>
                <input
                  id={thicknessId}
                  type="number"
                  min={0.08}
                  max={0.6}
                  step={0.02}
                  value={drawThickness}
                  onChange={(e) => setDrawThickness(parseFloat(e.target.value) || 0.2)}
                  className="w-16 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-xs text-white"
                />
              </label>
            )}

            <button
              type="button"
              disabled={draftHistory.length === 0}
              onClick={handleDraftUndo}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              Undo{draftHistory.length > 0 ? ` (${draftHistory.length})` : ""}
            </button>

            <button
              type="button"
              disabled={!hasChanges}
              onClick={handleResetDraft}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-blue-500" aria-hidden="true" />
              Walls: <strong className="font-mono text-white">{counts.walls}</strong>
            </span>
            {draft?.polygons && (
              <>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" aria-hidden="true" />
                  Doors: <strong className="font-mono text-white">{counts.doors}</strong>
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-cyan-500" aria-hidden="true" />
                  Windows: <strong className="font-mono text-white">{counts.windows}</strong>
                </span>
              </>
            )}
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" aria-hidden="true" />
              Rooms: <strong className="font-mono text-white">{counts.rooms}</strong>
            </span>
          </div>
        </div>

        {/* Inline Room Label Rename / Delete Bar */}
        {selectedRoomId && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-950/35 px-5 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <MapPin className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <label htmlFor={roomNameId} className="text-xs font-medium text-emerald-100">
                Room Label ({selectedRoomId}):
              </label>
              <input
                ref={roomInputRef}
                id={roomNameId}
                type="text"
                value={roomNameInput}
                placeholder="e.g. Main Exit, Living Room"
                onChange={(e) => setRoomNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleCommitRoomRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedRoomId(null);
                    setRoomNameInput("");
                  }
                }}
                className="w-56 rounded-lg border border-emerald-500/50 bg-slate-950 px-2.5 py-1 text-xs text-white"
              />
              <button
                type="button"
                onClick={handleCommitRoomRename}
                className="flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Save Name
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleDeleteRoom(selectedRoomId)}
                className="flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete Pin
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedRoomId(null);
                  setRoomNameInput("");
                }}
                className="rounded-lg px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Interactive SVG Canvas */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-950 p-4">
          {building && draft && (
            <div
              className="relative w-full max-w-4xl overflow-hidden rounded-xl border border-slate-700 bg-white shadow-inner"
              style={{ aspectRatio: `${bounds.width} / ${bounds.depth}`, maxHeight: "60vh" }}
            >
              <svg
                ref={svgRef}
                viewBox={viewBox}
                preserveAspectRatio="xMidYMid meet"
                className={`h-full w-full touch-none select-none ${
                  tool === "draw" || tool === "room" ? "cursor-crosshair" : "cursor-default"
                }`}
                onClick={handleSvgClick}
                onPointerDown={handleSvgPointerDown}
                onPointerMove={handleSvgPointerMove}
                onPointerUp={handleSvgPointerUp}
                onPointerCancel={() => setDragState(null)}
              >
                {baseImgSrc && (
                  <image
                    href={baseImgSrc}
                    x={-bounds.width / 2}
                    y={-bounds.depth / 2}
                    width={bounds.width}
                    height={bounds.depth}
                    preserveAspectRatio="none"
                  />
                )}

                {/* Polygon Mode (UNet) */}
                {draft.polygons &&
                  (["wall", "door", "window"] as PolygonClass[]).map((kind) => {
                    const style = POLY_STYLE[kind];
                    return draft.polygons![kind].map((poly: Polygon2D) => {
                      const key = `${kind}:${poly.id}`;
                      const isHovered = tool === "delete" && hoveredKey === key;
                      return (
                        <path
                          key={key}
                          d={polygonToSvgPath(poly)}
                          fillRule="evenodd"
                          fill={isHovered ? "rgba(244, 63, 94, 0.55)" : style.fill}
                          stroke={isHovered ? "#e11d48" : style.stroke}
                          strokeWidth={isHovered ? 2.5 : 1.5}
                          vectorEffect="non-scaling-stroke"
                          className={tool === "delete" ? "cursor-pointer transition-colors" : ""}
                          onPointerEnter={() => {
                            if (tool === "delete") setHoveredKey(key);
                          }}
                          onPointerLeave={() => {
                            if (hoveredKey === key) setHoveredKey(null);
                          }}
                          onClick={(e) => {
                            if (tool !== "delete") return;
                            e.stopPropagation();
                            handleDeletePolygon(kind, poly.id);
                          }}
                        >
                          <title>{`${style.label} (${poly.id}) — click to delete`}</title>
                        </path>
                      );
                    });
                  })}

                {/* Segment Mode (OpenCV fallback) */}
                {!draft.polygons &&
                  draft.walls.map((wall) => {
                    const key = `seg:${wall.id}`;
                    const isHovered = tool === "delete" && hoveredKey === key;
                    return (
                      <line
                        key={key}
                        x1={wall.x1}
                        y1={wall.y1}
                        x2={wall.x2}
                        y2={wall.y2}
                        stroke={isHovered ? "#e11d48" : "rgba(37, 99, 235, 0.85)"}
                        strokeWidth={wall.thickness_m}
                        strokeLinecap="round"
                        className={tool === "delete" ? "cursor-pointer transition-colors" : ""}
                        onPointerEnter={() => {
                          if (tool === "delete") setHoveredKey(key);
                        }}
                        onPointerLeave={() => {
                          if (hoveredKey === key) setHoveredKey(null);
                        }}
                        onClick={(e) => {
                          if (tool !== "delete") return;
                          e.stopPropagation();
                          handleDeleteWallSegment(wall.id);
                        }}
                      >
                        <title>{`Wall (${wall.id}) — click to delete`}</title>
                      </line>
                    );
                  })}

                {/* Editable Room Label Pins */}
                {draft.rooms.map((room) => {
                  const isSelected = selectedRoomId === room.id;
                  const labelW = Math.max(pinUnit * 8.5, room.name.length * pinUnit * 1.35 + pinUnit * 3);
                  const labelH = pinUnit * 3.8;
                  return (
                    <g
                      key={room.id}
                      transform={`translate(${room.x_m}, ${room.y_m})`}
                      className="cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectRoomPin(room);
                      }}
                    >
                      <title>{`Room "${room.name}" — click to rename or delete`}</title>
                      <circle
                        r={pinUnit * 1.15}
                        fill={isSelected ? "#38bdf8" : "#10b981"}
                        stroke="#020617"
                        strokeWidth={1.5}
                        vectorEffect="non-scaling-stroke"
                      />
                      <rect
                        x={-labelW / 2}
                        y={-labelH - pinUnit * 1.3}
                        width={labelW}
                        height={labelH}
                        rx={pinUnit * 1.0}
                        fill={isSelected ? "#0284c7" : "rgba(2, 6, 23, 0.88)"}
                        stroke={isSelected ? "#e0f2fe" : "#34d399"}
                        strokeWidth={isSelected ? 2 : 1.2}
                        vectorEffect="non-scaling-stroke"
                      />
                      <text
                        x={0}
                        y={-pinUnit * 2.55}
                        textAnchor="middle"
                        dominantBaseline="middle"
                        fill="#f8fafc"
                        fontSize={pinUnit * 1.95}
                        fontWeight={600}
                        fontFamily="Inter, system-ui, sans-serif"
                      >
                        {room.name}
                      </text>
                    </g>
                  );
                })}

                {/* Live Wall Drawing Preview */}
                {dragState && (
                  <g pointerEvents="none">
                    <line
                      x1={dragState.x1}
                      y1={dragState.y1}
                      x2={dragState.x2}
                      y2={dragState.y2}
                      stroke="#0ea5e9"
                      strokeWidth={Math.max(0.08, drawThickness)}
                      strokeLinecap="round"
                      strokeOpacity={0.7}
                    />
                    <line
                      x1={dragState.x1}
                      y1={dragState.y1}
                      x2={dragState.x2}
                      y2={dragState.y2}
                      stroke="#0369a1"
                      strokeWidth={2}
                      strokeDasharray="6 4"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                )}
              </svg>

              {/* Floating Live Readout */}
              {dragState && (
                <div className="pointer-events-none absolute top-2 left-2 rounded-lg bg-slate-950/90 px-2.5 py-1 font-mono text-[11px] text-sky-300 ring-1 ring-sky-500/40">
                  {dragLength.toFixed(2)} m{dragState.snapped ? " · 0°/90° snap" : ""}
                </div>
              )}
              {tool === "delete" && hoveredKey && (
                <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1.5 rounded-lg bg-rose-950/90 px-2.5 py-1 text-[11px] text-rose-200 ring-1 ring-rose-500/50">
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  <span>Click to delete {hoveredKey.replace(/^(seg:|wall:|door:|window:)/, "")}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-5 py-3">
          <span className="text-[11px] text-slate-400">
            {hasChanges
              ? `${draftHistory.length} edit${draftHistory.length === 1 ? "" : "s"} pending · Ctrl+Z undoes last draft change.`
              : "No changes yet. Delete stray walls, draw missing walls, or edit room pins."}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApplyClick}
              className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 shadow-lg shadow-sky-500/20 hover:bg-sky-400"
            >
              Apply to 3D
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}

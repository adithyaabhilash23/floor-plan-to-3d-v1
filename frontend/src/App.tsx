import { useCallback, useEffect, useRef, useState } from "react";
import { extractFloorPlan } from "./api/floorplan";
import { BuildingScene3D } from "./components/BuildingScene3D";
import { FloorPlanSidebar } from "./components/FloorPlanSidebar";
import type {
  BuildingPolygons,
  CanonicalBuildingJSON,
  DetailLevel,
  RoomLabel,
  SelectedElementRef,
  WallSegment,
} from "./types/building";

export default function App() {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [originalPreviewUrl, setOriginalPreviewUrl] = useState<string | null>(null);

  const [detailLevel, setDetailLevel] = useState<DetailLevel>("standard");

  const [wallHeightM, setWallHeightM] = useState<number>(3.0);
  const [targetWidthM, setTargetWidthM] = useState<number>(12.0);

  const [isExtracting, setIsExtracting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [building, setBuilding] = useState<CanonicalBuildingJSON | null>(null);
  const [history, setHistory] = useState<CanonicalBuildingJSON[]>([]);
  const [isEdited, setIsEdited] = useState(false);
  const [selectedElement, setSelectedElement] = useState<SelectedElementRef | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      if (originalPreviewUrl) {
        URL.revokeObjectURL(originalPreviewUrl);
      }
      abortRef.current?.abort();
    };
  }, [originalPreviewUrl]);

  const setNewFile = (file: File) => {
    setSelectedFile(file);
    setErrorMessage(null);
    setOriginalPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
  };

  const runExtraction = async (fileToExtract: File) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsExtracting(true);
    setErrorMessage(null);
    setStatusMessage("Running Kelpod-seg + FloorCAD YOLOv8n hybrid pipeline…");

    try {
      const result = await extractFloorPlan(
        {
          file: fileToExtract,
          detailLevel,
          wallHeightM,
          targetWidthM,
        },
        controller.signal,
      );
      setBuilding(result);
      setHistory([]);
      setIsEdited(false);
      setSelectedElement(null);

      const roomCount = result.rooms?.length ?? 0;
      const erasedCount = result.ocr_boxes_erased ?? 0;
      const ocrNote = ` · ${roomCount} rooms, ${erasedCount} text boxes cleaned`;

      const w = result.polygons?.wall.length ?? result.walls.length;
      const d = result.polygons?.door.length ?? 0;
      const win = result.polygons?.window.length ?? 0;
      setStatusMessage(
        `Hybrid/${result.detail_level ?? detailLevel} (${result.device_used ?? "CPU"}, ${(result.inference_ms ?? 0).toFixed(0)} ms): ${w} walls, ${d} doors, ${win} windows${ocrNote}.`,
      );
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setErrorMessage(err instanceof Error ? err.message : "Failed to extract floor plan.");
      setStatusMessage(null);
    } finally {
      setIsExtracting(false);
    }
  };

  const handleFileSelect = (file: File) => {
    setNewFile(file);
    void runExtraction(file);
  };

  const handleExtractSubmit = () => {
    if (!selectedFile) {
      setErrorMessage("Please select a floor plan image first.");
      return;
    }
    void runExtraction(selectedFile);
  };

  const handleDeleteElement = useCallback(
    (element: SelectedElementRef) => {
      if (!building) return;
      setHistory((prev) => [...prev.slice(-39), building]);
      setIsEdited(true);

      if (building.polygons) {
        const nextPolygons: BuildingPolygons = {
          ...building.polygons,
          [element.kind]: building.polygons[element.kind].filter((p) => p.id !== element.id),
        };
        setBuilding({ ...building, polygons: nextPolygons });
      } else {
        setBuilding({
          ...building,
          walls: building.walls.filter((w) => w.id !== element.id),
        });
      }
      setSelectedElement(null);
      setStatusMessage(`Deleted ${element.kind} "${element.id}". Press Ctrl+Z to undo.`);
    },
    [building],
  );

  const handleApplyCleanup = useCallback(
    (updated: { walls: WallSegment[]; polygons: BuildingPolygons | null; rooms: RoomLabel[] }) => {
      if (!building) return;
      setHistory((prev) => [...prev.slice(-39), building]);
      setIsEdited(true);
      setBuilding({
        ...building,
        walls: updated.walls,
        polygons: updated.polygons,
        rooms: updated.rooms,
      });
      setSelectedElement(null);
      setStatusMessage("Applied 2D wall & room label edits to 3D scene and Canonical JSON.");
    },
    [building],
  );

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      setBuilding(previous);
      setSelectedElement(null);
      setIsEdited(prev.length > 1);
      setStatusMessage("Undid last geometry edit.");
      return prev.slice(0, -1);
    });
  }, []);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 lg:flex-row">
      <FloorPlanSidebar
        selectedFile={selectedFile}
        originalPreviewUrl={originalPreviewUrl}
        detailLevel={detailLevel}
        wallHeightM={wallHeightM}
        targetWidthM={targetWidthM}
        isExtracting={isExtracting}
        errorMessage={errorMessage}
        statusMessage={statusMessage}
        building={building}
        onFileSelect={handleFileSelect}
        onDetailLevelChange={setDetailLevel}
        onWallHeightChange={setWallHeightM}
        onTargetWidthChange={setTargetWidthM}
        onExtractSubmit={handleExtractSubmit}
        onApplyCleanup={handleApplyCleanup}
      />
      <BuildingScene3D
        building={building}
        originalPreviewUrl={originalPreviewUrl}
        isEdited={isEdited}
        canUndo={history.length > 0}
        undoCount={history.length}
        selectedElement={selectedElement}
        onSelectElement={setSelectedElement}
        onDeleteElement={handleDeleteElement}
        onUndo={handleUndo}
      />
    </div>
  );
}

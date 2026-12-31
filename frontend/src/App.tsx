import { useCallback, useEffect, useRef, useState } from "react";
import { extractFloorPlan } from "./api/floorplan";
import {
  AppShell,
  OnboardingGate,
  type AppSettings,
  type SessionFloorPlan,
  type SessionHistoryEvent,
  type ShellTab,
} from "./components/AppShell";
import { BuildingScene3D } from "./components/BuildingScene3D";
import { FloorPlanSidebar } from "./components/FloorPlanSidebar";

const HAS_FLOOR_PLAN_KEY = "rivox_has_floor_plan";

function readHasFloorPlan(): boolean {
  try {
    return localStorage.getItem(HAS_FLOOR_PLAN_KEY) === "true";
  } catch {
    return false;
  }
}

function writeHasFloorPlan(value: boolean) {
  try {
    localStorage.setItem(HAS_FLOOR_PLAN_KEY, value ? "true" : "false");
  } catch {
    // ignore storage errors
  }
}

function formatTime(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
import type {
  BuildingPolygons,
  CameraPlacement,
  CanonicalBuildingJSON,
  DetailLevel,
  RoomLabel,
  SelectedElementRef,
  WallSegment,
} from "./types/building";

function findNearestRoomName(x: number, y: number, rooms: RoomLabel[] = []): string | undefined {
  if (rooms.length === 0) return undefined;
  let best = rooms[0];
  let bestDistSq = (best.x_m - x) ** 2 + (best.y_m - y) ** 2;
  for (let i = 1; i < rooms.length; i++) {
    const r = rooms[i];
    const dSq = (r.x_m - x) ** 2 + (r.y_m - y) ** 2;
    if (dSq < bestDistSq) {
      best = r;
      bestDistSq = dSq;
    }
  }
  return best.name;
}

function getNextCameraIndex(existing: CameraPlacement[]): number {
  let maxNum = 0;
  for (const cam of existing) {
    const m = /^CAM-(\d+)$/i.exec(cam.id);
    if (m) {
      maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
  }
  return maxNum + 1;
}

export default function App() {
  const [hasAddedFloorPlan, setHasAddedFloorPlan] = useState<boolean>(() => readHasFloorPlan());
  const [appMode, setAppMode] = useState<"onboarding" | "shell" | "studio">(() =>
    readHasFloorPlan() ? "shell" : "onboarding",
  );
  const [activeTab, setActiveTab] = useState<ShellTab>("home");
  const [sessionPlans, setSessionPlans] = useState<SessionFloorPlan[]>([]);
  const [sessionHistory, setSessionHistory] = useState<SessionHistoryEvent[]>([]);
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    studioUrl:
      (import.meta.env.VITE_STUDIO_URL as string | undefined) || "http://127.0.0.1:5173",
    apiBaseUrl: (import.meta.env.VITE_API_BASE_URL as string | undefined) || "",
    defaultDetailLevel: "standard",
  });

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
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);
  const [isPlacingCamera, setIsPlacingCamera] = useState(false);
  const [focusCameraRequest, setFocusCameraRequest] = useState<{ id: string; nonce: number } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const cameraDragSnapshotRef = useRef<CanonicalBuildingJSON | null>(null);

  const pushHistoryEvent = useCallback(
    (action: SessionHistoryEvent["action"], label: string, detail?: string) => {
      setSessionHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: formatTime(),
          action,
          label,
          detail,
        },
        ...prev.slice(0, 99),
      ]);
    },
    [],
  );

  const upsertSessionPlan = useCallback(
    (b: CanonicalBuildingJSON, nameOverride?: string, previewOverride?: string | null) => {
      const planId = activePlanId ?? `${b.floor_id}-${Date.now()}`;
      setActivePlanId(planId);
      const entry: SessionFloorPlan = {
        id: planId,
        name: nameOverride || selectedFile?.name || `${b.floor_id} Floor Plan`,
        floor_id: b.floor_id,
        createdAt: formatTime(),
        roomCount: b.rooms?.length ?? 0,
        wallCount: b.polygons ? b.polygons.wall.length : b.walls.length,
        doorCount: b.polygons ? b.polygons.door.length : 0,
        windowCount: b.polygons ? b.polygons.window.length : 0,
        cameraCount: b.cameras?.length ?? 0,
        building: b,
        previewUrl: previewOverride ?? b.preview_overlay_base64 ?? null,
      };
      setSessionPlans((prev) => {
        const idx = prev.findIndex((p) => p.id === planId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = entry;
          return next;
        }
        return [entry, ...prev];
      });
    },
    [activePlanId, selectedFile],
  );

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
      const nextBuilding = { ...result, cameras: result.cameras ?? [] };
      const nextPlanId = `${nextBuilding.floor_id}-${Date.now()}`;
      setActivePlanId(nextPlanId);
      setBuilding(nextBuilding);
      setHistory([]);
      setIsEdited(false);
      setSelectedElement(null);
      setSelectedCameraId(null);
      setIsPlacingCamera(false);

      const roomCount = result.rooms?.length ?? 0;
      const erasedCount = result.ocr_boxes_erased ?? 0;
      const ocrNote = ` · ${roomCount} rooms, ${erasedCount} text boxes cleaned`;

      const w = result.polygons?.wall.length ?? result.walls.length;
      const d = result.polygons?.door.length ?? 0;
      const win = result.polygons?.window.length ?? 0;
      setStatusMessage(
        `Hybrid/${result.detail_level ?? detailLevel} (${result.device_used ?? "CPU"}, ${(result.inference_ms ?? 0).toFixed(0)} ms): ${w} walls, ${d} doors, ${win} windows${ocrNote}.`,
      );
      setSessionPlans((prev) => [
        {
          id: nextPlanId,
          name: fileToExtract.name,
          floor_id: nextBuilding.floor_id,
          createdAt: formatTime(),
          roomCount,
          wallCount: w,
          doorCount: d,
          windowCount: win,
          cameraCount: 0,
          building: nextBuilding,
          previewUrl: nextBuilding.preview_overlay_base64 ?? null,
        },
        ...prev,
      ]);
      pushHistoryEvent(
        "extraction",
        `Extracted ${fileToExtract.name}`,
        `${roomCount} rooms · ${w} walls · ${d} doors · ${win} windows`,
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

  const handleSelectElement = useCallback((element: SelectedElementRef | null) => {
    setSelectedElement(element);
    if (element) {
      setSelectedCameraId(null);
    }
  }, []);

  const handleSelectCamera = useCallback((id: string | null) => {
    setSelectedCameraId(id);
    if (id) {
      setSelectedElement(null);
      setIsPlacingCamera(false);
    }
  }, []);

  const handleFocusCamera = useCallback((id: string) => {
    setSelectedCameraId(id);
    setSelectedElement(null);
    setIsPlacingCamera(false);
    setFocusCameraRequest((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const handleAddCamera = useCallback(
    (x: number, y: number) => {
      if (!building) return;
      const existing = building.cameras ?? [];
      const nextNum = getNextCameraIndex(existing);
      const id = `CAM-${String(nextNum).padStart(2, "0")}`;
      const roomName = findNearestRoomName(x, y, building.rooms);
      const defaultHeight = Number(Math.min(2.5, Math.max(1.2, building.floor_height_m - 0.2)).toFixed(2));

      const newCam: CameraPlacement = {
        id,
        name: roomName ? `${roomName} Cam ${nextNum}` : `Camera ${nextNum}`,
        x: Number(x.toFixed(2)),
        y: Number(y.toFixed(2)),
        height_m: defaultHeight,
        yaw_deg: 0,
        pitch_deg: -20,
        fov_deg: 75,
        range_m: 6.5,
        room_name: roomName,
        stream_id: `cam${nextNum}`,
      };

      setHistory((prev) => [...prev.slice(-39), building]);
      setBuilding({ ...building, cameras: [...existing, newCam] });
      setSelectedElement(null);
      setSelectedCameraId(id);
      setIsPlacingCamera(false);
      pushHistoryEvent("camera", `Added ${id}`, roomName ? `Bound to ${roomName}` : "Unassigned");
    },
    [building, pushHistoryEvent],
  );

  const handleUpdateCamera = useCallback(
    (id: string, patch: Partial<CameraPlacement>) => {
      setBuilding((prev) => {
        if (!prev) return prev;
        const cameras = (prev.cameras ?? []).map((cam) =>
          cam.id === id ? { ...cam, ...patch } : cam,
        );
        return { ...prev, cameras };
      });
    },
    [],
  );

  const handleStartCameraDrag = useCallback(() => {
    setBuilding((prev) => {
      cameraDragSnapshotRef.current = prev;
      return prev;
    });
  }, []);

  const handleMoveCamera = useCallback((id: string, x: number, y: number) => {
    setBuilding((prev) => {
      if (!prev) return prev;
      const roomName = findNearestRoomName(x, y, prev.rooms);
      const cameras = (prev.cameras ?? []).map((cam) =>
        cam.id === id
          ? {
              ...cam,
              x: Number(x.toFixed(2)),
              y: Number(y.toFixed(2)),
              room_name: roomName,
            }
          : cam,
      );
      return { ...prev, cameras };
    });
  }, []);

  const handleEndCameraDrag = useCallback((id: string, x: number, y: number) => {
    const snapshot = cameraDragSnapshotRef.current;
    cameraDragSnapshotRef.current = null;
    if (!snapshot) return;

    const prevCam = snapshot.cameras?.find((c) => c.id === id);
    const nextX = Number(x.toFixed(2));
    const nextY = Number(y.toFixed(2));
    if (!prevCam || (prevCam.x === nextX && prevCam.y === nextY)) {
      return;
    }

    const roomName = findNearestRoomName(nextX, nextY, snapshot.rooms);
    setHistory((prev) => [...prev.slice(-39), snapshot]);
    setBuilding((prev) => {
      if (!prev) return prev;
      const cameras = (prev.cameras ?? []).map((cam) =>
        cam.id === id ? { ...cam, x: nextX, y: nextY, room_name: roomName } : cam,
      );
      return { ...prev, cameras };
    });
  }, []);

  const handleDeleteCamera = useCallback(
    (id: string) => {
      if (!building) return;
      setHistory((prev) => [...prev.slice(-39), building]);
      setBuilding({
        ...building,
        cameras: (building.cameras ?? []).filter((cam) => cam.id !== id),
      });
      setSelectedCameraId(null);
      pushHistoryEvent("camera", `Removed ${id}`);
    },
    [building, pushHistoryEvent],
  );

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
      pushHistoryEvent("edit", "Applied 2D plan edits", `${updated.rooms.length} rooms`);
    },
    [building, pushHistoryEvent],
  );

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      setBuilding(previous);
      setSelectedElement(null);
      setSelectedCameraId(null);
      setIsEdited(prev.length > 1);
      setStatusMessage("Undid last geometry edit.");
      return prev.slice(0, -1);
    });
  }, []);

  const handleOpenAddFloorPlan = useCallback(() => {
    setDetailLevel(settings.defaultDetailLevel);
    setAppMode("studio");
  }, [settings.defaultDetailLevel]);

  const handleBackToHome = useCallback(() => {
    if (building) {
      writeHasFloorPlan(true);
      setHasAddedFloorPlan(true);
      upsertSessionPlan(building);
    }
    setAppMode("shell");
    setActiveTab("home");
  }, [building, upsertSessionPlan]);

  const handleOpenPlanInStudio = useCallback((plan: SessionFloorPlan) => {
    setActivePlanId(plan.id);
    setBuilding(plan.building);
    setHistory([]);
    setSelectedElement(null);
    setSelectedCameraId(null);
    setIsPlacingCamera(false);
    setAppMode("studio");
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    if (patch.defaultDetailLevel) {
      setDetailLevel(patch.defaultDetailLevel);
    }
  }, []);

  const handleResetOnboarding = useCallback(() => {
    writeHasFloorPlan(false);
    setHasAddedFloorPlan(false);
    pushHistoryEvent("settings", "Reset onboarding flag", "rivox_has_floor_plan = false");
  }, [pushHistoryEvent]);

  const handleLogout = useCallback(() => {
    setAppMode(hasAddedFloorPlan ? "shell" : "onboarding");
    setActiveTab("home");
    pushHistoryEvent("settings", "Operator logged out");
  }, [hasAddedFloorPlan, pushHistoryEvent]);

  if (appMode === "onboarding") {
    return (
      <OnboardingGate
        onAddFloorPlan={handleOpenAddFloorPlan}
        onSkipToHome={() => {
          setAppMode("shell");
          setActiveTab("home");
        }}
      />
    );
  }

  if (appMode === "shell") {
    return (
      <AppShell
        activeTab={activeTab}
        onTabChange={setActiveTab}
        hasAddedFloorPlan={hasAddedFloorPlan}
        sessionPlans={sessionPlans}
        sessionHistory={sessionHistory}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onResetOnboarding={handleResetOnboarding}
        onAddFloorPlan={handleOpenAddFloorPlan}
        onOpenPlanInStudio={handleOpenPlanInStudio}
        onLogout={handleLogout}
      />
    );
  }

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
        selectedCameraId={selectedCameraId}
        isPlacingCamera={isPlacingCamera}
        onFileSelect={handleFileSelect}
        onDetailLevelChange={setDetailLevel}
        onWallHeightChange={setWallHeightM}
        onTargetWidthChange={setTargetWidthM}
        onExtractSubmit={handleExtractSubmit}
        onApplyCleanup={handleApplyCleanup}
        onTogglePlaceCamera={() => setIsPlacingCamera((v) => !v)}
        onSelectCamera={handleSelectCamera}
        onFocusCamera={handleFocusCamera}
        onUpdateCamera={handleUpdateCamera}
        onDeleteCamera={handleDeleteCamera}
        onBackToHome={handleBackToHome}
        onExportedJson={(floorId) =>
          pushHistoryEvent("export", `Exported ${floorId} JSON`, "Canonical Building JSON downloaded")
        }
      />
      <BuildingScene3D
        building={building}
        originalPreviewUrl={originalPreviewUrl}
        isEdited={isEdited}
        canUndo={history.length > 0}
        undoCount={history.length}
        selectedElement={selectedElement}
        selectedCameraId={selectedCameraId}
        isPlacingCamera={isPlacingCamera}
        focusCameraRequest={focusCameraRequest}
        onSelectElement={handleSelectElement}
        onDeleteElement={handleDeleteElement}
        onSelectCamera={handleSelectCamera}
        onTogglePlaceCamera={() => setIsPlacingCamera((v) => !v)}
        onAddCamera={handleAddCamera}
        onUpdateCamera={handleUpdateCamera}
        onStartCameraDrag={handleStartCameraDrag}
        onMoveCamera={handleMoveCamera}
        onEndCameraDrag={handleEndCameraDrag}
        onDeleteCamera={handleDeleteCamera}
        onUndo={handleUndo}
      />
    </div>
  );
}

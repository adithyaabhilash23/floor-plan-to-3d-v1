import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Edges, Grid, Html, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { Box, Compass, Eye, EyeOff, MapPin, Maximize2, Move, RotateCcw, Trash2, Undo2, Video, X } from "lucide-react";
import type {
  CameraPlacement,
  CanonicalBuildingJSON,
  Polygon2D,
  PolygonClass,
  RoomLabel,
  SelectedElementRef,
} from "../types/building";
import { buildWallMeshTransforms } from "../utils/wallGeometry";
import { computePolygonMetrics, polygonToThreeShape } from "../utils/polygonGeometry";
import { CameraMarkers3D } from "./CameraMarkers3D";

type CameraPreset = "perspective" | "isometric" | "top";
type MaterialTheme = "plaster" | "clay" | "slate";

interface BuildingScene3DProps {
  building: CanonicalBuildingJSON | null;
  originalPreviewUrl: string | null;
  isEdited: boolean;
  canUndo: boolean;
  undoCount: number;
  selectedElement: SelectedElementRef | null;
  selectedCameraId: string | null;
  isPlacingCamera: boolean;
  focusCameraRequest: { id: string; nonce: number } | null;
  onSelectElement: (element: SelectedElementRef | null) => void;
  onDeleteElement: (element: SelectedElementRef) => void;
  onSelectCamera: (id: string | null) => void;
  onTogglePlaceCamera: () => void;
  onAddCamera: (x: number, y: number) => void;
  onUpdateCamera: (id: string, patch: Partial<CameraPlacement>) => void;
  onStartCameraDrag: () => void;
  onMoveCamera: (id: string, x: number, y: number) => void;
  onEndCameraDrag: (id: string, x: number, y: number) => void;
  onDeleteCamera: (id: string) => void;
  onUndo: () => void;
}

const MATERIAL_THEMES: Record<
  MaterialTheme,
  { label: string; wall: string; selected: string; edge: string; floor: string }
> = {
  plaster: {
    label: "Architectural White",
    wall: "#f1f5f9",
    selected: "#38bdf8",
    edge: "#64748b",
    floor: "#cbd5e1",
  },
  clay: {
    label: "Studio Clay",
    wall: "#e7dcd0",
    selected: "#38bdf8",
    edge: "#8c7a6b",
    floor: "#c2b6a8",
  },
  slate: {
    label: "Slate Concrete",
    wall: "#475569",
    selected: "#38bdf8",
    edge: "#94a3b8",
    floor: "#1e293b",
  },
};

function isTypingOrModalOpen(target: EventTarget | null): boolean {
  if (document.querySelector("dialog[open]")) return true;
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

function FloorRaycastBridge({
  raycastRef,
}: {
  raycastRef: React.MutableRefObject<((clientX: number, clientY: number) => THREE.Vector3 | null) | null>;
}) {
  const { camera, gl } = useThree();
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const floorPlane = useMemo(() => new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), []);
  const ndc = useMemo(() => new THREE.Vector2(), []);

  useEffect(() => {
    raycastRef.current = (clientX: number, clientY: number) => {
      const rect = gl.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const hit = new THREE.Vector3();
      return raycaster.ray.intersectPlane(floorPlane, hit) ? hit : null;
    };
    return () => {
      raycastRef.current = null;
    };
  }, [camera, gl, raycastRef, raycaster, floorPlane, ndc]);

  return null;
}

function CameraController({
  bounds,
  presetRequest,
  focusTarget,
  orbitEnabled,
}: {
  bounds: { width: number; depth: number };
  presetRequest: { preset: CameraPreset; nonce: number } | null;
  focusTarget: { x: number; y: number; z: number; nonce: number } | null;
  orbitEnabled: boolean;
}) {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const { camera } = useThree();
  const keysPressed = useRef<Set<string>>(new Set());

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingOrModalOpen(e.target)) return;
      keysPressed.current.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keysPressed.current.delete(e.code);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  useEffect(() => {
    if (!presetRequest) return;
    const span = Math.max(bounds.width, bounds.depth, 8);
    const controls = controlsRef.current;
    if (!controls) return;

    controls.target.set(0, 0.8, 0);
    if (presetRequest.preset === "top") {
      camera.position.set(0, span * 1.45, 0.01);
      controls.target.set(0, 0, 0);
    } else if (presetRequest.preset === "isometric") {
      camera.position.set(span * 0.92, span * 0.92, span * 0.92);
    } else {
      camera.position.set(span * 0.82, span * 0.68, span * 0.98);
    }
    controls.update();
  }, [presetRequest, bounds.width, bounds.depth, camera]);

  useEffect(() => {
    if (!focusTarget) return;
    const controls = controlsRef.current;
    if (!controls) return;
    controls.target.set(focusTarget.x, focusTarget.y * 0.6, focusTarget.z);
    camera.position.set(focusTarget.x + 5.5, Math.max(4.5, focusTarget.y + 3.8), focusTarget.z + 5.5);
    controls.update();
  }, [focusTarget, camera]);

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!controls || keysPressed.current.size === 0) return;

    const speed = Math.max(bounds.width, bounds.depth, 10) * 0.65 * Math.min(delta, 0.1);
    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() > 1e-6) forward.normalize();

    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
    const move = new THREE.Vector3();

    if (keysPressed.current.has("KeyW") || keysPressed.current.has("ArrowUp")) move.add(forward);
    if (keysPressed.current.has("KeyS") || keysPressed.current.has("ArrowDown")) move.sub(forward);
    if (keysPressed.current.has("KeyD") || keysPressed.current.has("ArrowRight")) move.add(right);
    if (keysPressed.current.has("KeyA") || keysPressed.current.has("ArrowLeft")) move.sub(right);

    if (move.lengthSq() > 0) {
      move.normalize().multiplyScalar(speed);
      camera.position.add(move);
      controls.target.add(move);
      controls.update();
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enabled={orbitEnabled}
      enableDamping
      dampingFactor={0.07}
      enableZoom
      enablePan
      enableRotate
      screenSpacePanning={false}
      minDistance={1.5}
      maxDistance={90}
      maxPolarAngle={Math.PI / 2 - 0.02}
      target={[0, 0.8, 0]}
    />
  );
}

function FloorUnderlay({
  width,
  depth,
  imageSrc,
  opacity,
  floorColor,
}: {
  width: number;
  depth: number;
  imageSrc: string | null;
  opacity: number;
  floorColor: string;
}) {
  const [texture, setTexture] = useState<THREE.Texture | null>(null);

  useEffect(() => {
    if (!imageSrc) {
      setTexture(null);
      return;
    }
    let cancelled = false;
    const loader = new THREE.TextureLoader();
    loader.load(
      imageSrc,
      (loaded) => {
        if (cancelled) {
          loaded.dispose();
          return;
        }
        loaded.colorSpace = THREE.SRGBColorSpace;
        loaded.anisotropy = 4;
        setTexture((prev) => {
          prev?.dispose();
          return loaded;
        });
      },
      undefined,
      () => {
        if (!cancelled) setTexture(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [imageSrc]);

  useEffect(() => {
    return () => {
      texture?.dispose();
    };
  }, [texture]);

  return (
    <group>
      <mesh position={[0, -0.06, 0]} receiveShadow>
        <boxGeometry args={[width + 0.6, 0.12, depth + 0.6]} />
        <meshStandardMaterial color={floorColor} roughness={0.85} metalness={0.05} />
      </mesh>

      {texture && opacity > 0.01 && (
        <mesh position={[0, 0.005, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <planeGeometry args={[width, depth]} />
          <meshBasicMaterial map={texture} transparent opacity={opacity} toneMapped={false} />
        </mesh>
      )}
    </group>
  );
}

function ExtrudedPolygonSlice({
  poly,
  yBottom,
  yTop,
  color,
  edgeColor,
  showEdges,
  roughness = 0.62,
  metalness = 0.08,
  transparent = false,
  opacity = 1,
  castShadow = true,
  receiveShadow = true,
  onClick,
  onHoverChange,
}: {
  poly: Polygon2D;
  yBottom: number;
  yTop: number;
  color: string;
  edgeColor: string;
  showEdges: boolean;
  roughness?: number;
  metalness?: number;
  transparent?: boolean;
  opacity?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  onClick: () => void;
  onHoverChange: (hovered: boolean) => void;
}) {
  const depth = yTop - yBottom;
  const geometry = useMemo(() => {
    if (depth <= 0.01) return null;
    const shape = polygonToThreeShape(poly);
    if (!shape) return null;
    return new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: false,
      curveSegments: 1,
    });
  }, [poly, depth]);

  useEffect(() => {
    return () => {
      geometry?.dispose();
    };
  }, [geometry]);

  if (!geometry) return null;

  return (
    <mesh
      geometry={geometry}
      position={[0, yBottom, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      castShadow={castShadow}
      receiveShadow={receiveShadow}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHoverChange(true);
        document.body.style.cursor = "pointer";
      }}
      onPointerOut={() => {
        onHoverChange(false);
        document.body.style.cursor = "auto";
      }}
    >
      <meshStandardMaterial
        color={color}
        roughness={roughness}
        metalness={metalness}
        transparent={transparent}
        opacity={opacity}
        depthWrite={!transparent}
      />
      {showEdges && <Edges threshold={18} color={edgeColor} />}
    </mesh>
  );
}

function BuildingPolygonsMesh({
  building,
  theme,
  showEdges,
  selectedElement,
  onSelectElement,
}: {
  building: CanonicalBuildingJSON;
  theme: MaterialTheme;
  showEdges: boolean;
  selectedElement: SelectedElementRef | null;
  onSelectElement: (element: SelectedElementRef | null) => void;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const palette = MATERIAL_THEMES[theme];
  const polygons = building.polygons!;
  const wallHeight = building.floor_height_m;

  // Architectural opening heights clamped safely for low floor heights.
  const doorHeight = Math.min(2.1, wallHeight * 0.9);
  const sillHeight = Math.min(0.9, wallHeight * 0.3);
  const windowLintelY = Math.min(2.2, Math.max(sillHeight + 0.15, wallHeight * 0.85));

  const isSelected = (kind: PolygonClass, id: string) =>
    selectedElement?.kind === kind && selectedElement?.id === id;

  const toggleSelect = (kind: PolygonClass, id: string) => {
    onSelectElement(isSelected(kind, id) ? null : { kind, id });
  };

  return (
    <group>
      {/* Solid Wall Polygons (respecting holes) */}
      {polygons.wall.map((poly) => {
        const key = `wall:${poly.id}`;
        const selected = isSelected("wall", poly.id);
        const hovered = hoveredKey === key;
        return (
          <ExtrudedPolygonSlice
            key={key}
            poly={poly}
            yBottom={0}
            yTop={wallHeight}
            color={selected ? palette.selected : hovered ? "#7dd3fc" : palette.wall}
            edgeColor={selected ? "#0284c7" : palette.edge}
            showEdges={showEdges}
            onClick={() => toggleSelect("wall", poly.id)}
            onHoverChange={(h) => setHoveredKey(h ? key : null)}
          />
        );
      })}

      {/* Doors: warm-wood/amber frame/panel up to ~2.1m + wall lintel header above */}
      {polygons.door.map((poly) => {
        const key = `door:${poly.id}`;
        const selected = isSelected("door", poly.id);
        const hovered = hoveredKey === key;
        return (
          <group key={key}>
            <ExtrudedPolygonSlice
              poly={poly}
              yBottom={0}
              yTop={doorHeight}
              color={selected ? "#38bdf8" : hovered ? "#fbbf24" : "#c77d36"}
              edgeColor={selected ? "#0284c7" : "#78350f"}
              showEdges={showEdges}
              roughness={0.55}
              metalness={0.05}
              onClick={() => toggleSelect("door", poly.id)}
              onHoverChange={(h) => setHoveredKey(h ? key : null)}
            />
            {wallHeight > doorHeight + 0.02 && (
              <ExtrudedPolygonSlice
                poly={poly}
                yBottom={doorHeight}
                yTop={wallHeight}
                color={selected ? palette.selected : hovered ? "#7dd3fc" : palette.wall}
                edgeColor={selected ? "#0284c7" : palette.edge}
                showEdges={showEdges}
                onClick={() => toggleSelect("door", poly.id)}
                onHoverChange={(h) => setHoveredKey(h ? key : null)}
              />
            )}
          </group>
        );
      })}

      {/* Windows: solid sill wall (0..~0.9m) + translucent cyan glass (~0.9..~2.2m) + lintel */}
      {polygons.window.map((poly) => {
        const key = `window:${poly.id}`;
        const selected = isSelected("window", poly.id);
        const hovered = hoveredKey === key;
        return (
          <group key={key}>
            <ExtrudedPolygonSlice
              poly={poly}
              yBottom={0}
              yTop={sillHeight}
              color={selected ? palette.selected : hovered ? "#7dd3fc" : palette.wall}
              edgeColor={selected ? "#0284c7" : palette.edge}
              showEdges={showEdges}
              onClick={() => toggleSelect("window", poly.id)}
              onHoverChange={(h) => setHoveredKey(h ? key : null)}
            />
            <ExtrudedPolygonSlice
              poly={poly}
              yBottom={sillHeight}
              yTop={windowLintelY}
              color={selected ? "#38bdf8" : hovered ? "#67e8f9" : "#22d3ee"}
              edgeColor={selected ? "#0284c7" : "#0891b2"}
              showEdges={true}
              roughness={0.1}
              metalness={0.25}
              transparent
              opacity={selected ? 0.72 : 0.42}
              castShadow={false}
              receiveShadow={false}
              onClick={() => toggleSelect("window", poly.id)}
              onHoverChange={(h) => setHoveredKey(h ? key : null)}
            />
            {wallHeight > windowLintelY + 0.02 && (
              <ExtrudedPolygonSlice
                poly={poly}
                yBottom={windowLintelY}
                yTop={wallHeight}
                color={selected ? palette.selected : hovered ? "#7dd3fc" : palette.wall}
                edgeColor={selected ? "#0284c7" : palette.edge}
                showEdges={showEdges}
                onClick={() => toggleSelect("window", poly.id)}
                onHoverChange={(h) => setHoveredKey(h ? key : null)}
              />
            )}
          </group>
        );
      })}
    </group>
  );
}

function BuildingWallsMesh({
  building,
  theme,
  showEdges,
  selectedElement,
  onSelectElement,
}: {
  building: CanonicalBuildingJSON;
  theme: MaterialTheme;
  showEdges: boolean;
  selectedElement: SelectedElementRef | null;
  onSelectElement: (element: SelectedElementRef | null) => void;
}) {
  const [hoveredWallId, setHoveredWallId] = useState<string | null>(null);
  const transforms = useMemo(() => buildWallMeshTransforms(building.walls), [building.walls]);
  const palette = MATERIAL_THEMES[theme];
  const wallHeight = building.floor_height_m;

  return (
    <group>
      {transforms.map((wall) => {
        const isSelected = selectedElement?.kind === "wall" && selectedElement.id === wall.id;
        const isHovered = hoveredWallId === wall.id;
        const color = isSelected
          ? palette.selected
          : isHovered
            ? "#7dd3fc"
            : palette.wall;

        return (
          <mesh
            key={wall.id}
            position={[wall.centerX, wallHeight / 2, wall.centerZ]}
            rotation={[0, wall.rotationY, 0]}
            castShadow
            receiveShadow
            onClick={(e) => {
              e.stopPropagation();
              onSelectElement(isSelected ? null : { kind: "wall", id: wall.id });
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              setHoveredWallId(wall.id);
              document.body.style.cursor = "pointer";
            }}
            onPointerOut={() => {
              setHoveredWallId(null);
              document.body.style.cursor = "auto";
            }}
          >
            <boxGeometry args={[wall.length, wallHeight, wall.thickness]} />
            <meshStandardMaterial color={color} roughness={0.62} metalness={0.08} />
            {showEdges && <Edges threshold={15} color={isSelected ? "#0284c7" : palette.edge} />}
          </mesh>
        );
      })}
    </group>
  );
}

function BuildingRoomLabels({ rooms }: { rooms: RoomLabel[] }) {
  return (
    <group>
      {rooms.map((room) => (
        <Html
          key={room.id}
          position={[room.x_m, 0.35, room.y_m]}
          center
          zIndexRange={[10, 0]}
          style={{ pointerEvents: "none" }}
        >
          <div className="whitespace-nowrap rounded-full border border-sky-400/50 bg-slate-950/88 px-2.5 py-0.5 text-[11px] font-semibold tracking-wide text-sky-100 shadow-lg shadow-black/50 backdrop-blur-sm">
            {room.name}
          </div>
        </Html>
      ))}
    </group>
  );
}

export function BuildingScene3D({
  building,
  originalPreviewUrl,
  isEdited,
  canUndo,
  undoCount,
  selectedElement,
  selectedCameraId,
  isPlacingCamera,
  focusCameraRequest,
  onSelectElement,
  onDeleteElement,
  onSelectCamera,
  onTogglePlaceCamera,
  onAddCamera,
  onUpdateCamera,
  onStartCameraDrag,
  onMoveCamera,
  onEndCameraDrag,
  onDeleteCamera,
  onUndo,
}: BuildingScene3DProps) {
  const [theme, setTheme] = useState<MaterialTheme>("plaster");
  const [showEdges, setShowEdges] = useState(true);
  const [showUnderlay, setShowUnderlay] = useState(true);
  const [showRoomLabels, setShowRoomLabels] = useState(true);
  const [underlayOpacity, setUnderlayOpacity] = useState(0.55);
  const [hoverPoint, setHoverPoint] = useState<[number, number] | null>(null);
  const [isExternalDragOver, setIsExternalDragOver] = useState(false);
  const [draggingCameraId, setDraggingCameraId] = useState<string | null>(null);
  const [presetRequest, setPresetRequest] = useState<{
    preset: CameraPreset;
    nonce: number;
  } | null>(null);

  const floorRaycastRef = useRef<((clientX: number, clientY: number) => THREE.Vector3 | null) | null>(null);
  const lastDragPosRef = useRef<{ x: number; y: number } | null>(null);

  const isCameraDragEvent = (e: React.DragEvent<HTMLElement>) => {
    const types = Array.from(e.dataTransfer.types);
    return types.includes("application/x-rivox-camera") || types.includes("text/plain");
  };

  // Window-level pointer tracking for smooth in-scene camera dragging
  useEffect(() => {
    if (!draggingCameraId) return;

    document.body.style.cursor = "grabbing";

    const onPointerMove = (e: PointerEvent) => {
      const hit = floorRaycastRef.current?.(e.clientX, e.clientY);
      if (!hit) return;
      lastDragPosRef.current = { x: hit.x, y: hit.z };
      onMoveCamera(draggingCameraId, hit.x, hit.z);
    };

    const finishDrag = () => {
      const pos = lastDragPosRef.current;
      if (pos) {
        onEndCameraDrag(draggingCameraId, pos.x, pos.y);
      }
      lastDragPosRef.current = null;
      setDraggingCameraId(null);
      document.body.style.cursor = "auto";
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);
      document.body.style.cursor = "auto";
    };
  }, [draggingCameraId, onMoveCamera, onEndCameraDrag]);

  const handleStartDrag = (id: string) => {
    const cam = cameras.find((c) => c.id === id);
    if (!cam) return;
    lastDragPosRef.current = { x: cam.x, y: cam.y };
    onStartCameraDrag();
    setDraggingCameraId(id);
  };

  const cameras = building?.cameras ?? [];
  const selectedCamera = useMemo(
    () => cameras.find((c) => c.id === selectedCameraId) ?? null,
    [cameras, selectedCameraId],
  );

  const focusTarget = useMemo(() => {
    if (!focusCameraRequest) return null;
    const cam = cameras.find((c) => c.id === focusCameraRequest.id);
    if (!cam) return null;
    return { x: cam.x, y: cam.height_m, z: cam.y, nonce: focusCameraRequest.nonce };
  }, [focusCameraRequest, cameras]);

  // Re-frame camera only when a fresh extraction arrives (not on deletes/undos).
  const extractionKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!building) {
      extractionKeyRef.current = null;
      return;
    }
    const key = `${building.engine_used ?? "opencv"}:${building.preview_overlay_base64.slice(-48)}:${building.bounds_m.width}x${building.bounds_m.depth}`;
    if (extractionKeyRef.current !== key) {
      extractionKeyRef.current = key;
      setPresetRequest((prev) => ({ preset: "perspective", nonce: (prev?.nonce ?? 0) + 1 }));
    }
  }, [building]);

  useEffect(() => {
    if (!isPlacingCamera) {
      setHoverPoint(null);
    }
  }, [isPlacingCamera]);

  // Global keyboard shortcuts: Delete/Backspace deletes selected element or camera; Ctrl+Z/Cmd+Z undoes.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingOrModalOpen(e.target)) return;

      if (e.key === "Escape" && isPlacingCamera) {
        e.preventDefault();
        onTogglePlaceCamera();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (canUndo) {
          e.preventDefault();
          onUndo();
        }
        return;
      }

      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedCameraId) {
          e.preventDefault();
          onDeleteCamera(selectedCameraId);
        } else if (selectedElement) {
          e.preventDefault();
          onDeleteElement(selectedElement);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectedElement,
    selectedCameraId,
    isPlacingCamera,
    canUndo,
    onDeleteElement,
    onDeleteCamera,
    onTogglePlaceCamera,
    onUndo,
  ]);

  const selectedInfo = useMemo(() => {
    if (!building || !selectedElement) return null;

    if (building.polygons) {
      const poly = building.polygons[selectedElement.kind].find(
        (item) => item.id === selectedElement.id,
      );
      if (!poly) return null;
      const metrics = computePolygonMetrics(poly);
      return {
        kind: selectedElement.kind,
        id: poly.id,
        detail: `${metrics.widthM.toFixed(2)}×${metrics.depthM.toFixed(2)} m · Area: ${metrics.areaM2.toFixed(2)} m² · Height: ${building.floor_height_m.toFixed(2)} m`,
      };
    }

    const w = building.walls.find((item) => item.id === selectedElement.id);
    if (!w) return null;
    const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
    return {
      kind: "wall" as PolygonClass,
      id: w.id,
      detail: `Length: ${len.toFixed(2)} m · Thickness: ${w.thickness_m.toFixed(2)} m · Height: ${building.floor_height_m.toFixed(2)} m`,
    };
  }, [building, selectedElement]);

  const bounds = building?.bounds_m ?? { width: 12, depth: 10 };
  const palette = MATERIAL_THEMES[theme];
  const hasPolygons = Boolean(
    building?.polygons &&
      (building.polygons.wall.length > 0 ||
        building.polygons.door.length > 0 ||
        building.polygons.window.length > 0),
  );
  // Once the user deletes/adds geometry, show the clean un-overlaid plan so removed blue masks don't ghost.
  const underlaySrc = showUnderlay
    ? isEdited
      ? (building?.preview_base_base64 ?? originalPreviewUrl ?? building?.preview_overlay_base64 ?? null)
      : (building?.preview_overlay_base64 ?? originalPreviewUrl)
    : null;

  return (
    <main
      className={`relative flex-1 overflow-hidden bg-gradient-to-b from-slate-900 via-slate-950 to-black ${
        isExternalDragOver ? "ring-2 ring-inset ring-[#06b6d4]/70" : ""
      }`}
      onDragOver={(e) => {
        if (!building || !isCameraDragEvent(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!isExternalDragOver) setIsExternalDragOver(true);
        const hit = floorRaycastRef.current?.(e.clientX, e.clientY);
        if (hit) {
          setHoverPoint([hit.x, hit.z]);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsExternalDragOver(false);
          setHoverPoint(null);
        }
      }}
      onDrop={(e) => {
        if (!building) return;
        const customPayload = e.dataTransfer.getData("application/x-rivox-camera");
        const textPayload = e.dataTransfer.getData("text/plain");
        if (!customPayload && textPayload !== "rivox-camera") return;
        e.preventDefault();
        const hit = floorRaycastRef.current?.(e.clientX, e.clientY);
        if (hit) {
          onAddCamera(hit.x, hit.z);
        }
        setIsExternalDragOver(false);
        setHoverPoint(null);
      }}
    >
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ position: [10, 8.5, 12], fov: 42, near: 0.1, far: 300 }}
        onPointerMissed={() => {
          if (draggingCameraId) return;
          onSelectElement(null);
          onSelectCamera(null);
        }}
      >
        <FloorRaycastBridge raycastRef={floorRaycastRef} />
        <color attach="background" args={["#0b1120"]} />
        <fog attach="fog" args={["#0b1120", 35, 110]} />

        <hemisphereLight args={["#e2e8f0", "#1e293b", 0.72]} />
        <directionalLight
          position={[14, 22, 12]}
          intensity={1.35}
          castShadow
          shadow-mapSize-width={2048}
          shadow-mapSize-height={2048}
          shadow-camera-near={1}
          shadow-camera-far={70}
          shadow-camera-left={-18}
          shadow-camera-right={18}
          shadow-camera-top={18}
          shadow-camera-bottom={-18}
          shadow-bias={-0.0004}
        />
        <directionalLight position={[-12, 10, -10]} intensity={0.4} color="#93c5fd" />

        <Grid
          position={[0, -0.125, 0]}
          args={[60, 60]}
          cellSize={1}
          cellThickness={0.5}
          cellColor="#1e293b"
          sectionSize={5}
          sectionThickness={1}
          sectionColor="#334155"
          fadeDistance={55}
          fadeStrength={1.5}
          infiniteGrid
        />

        {building && (
          <group>
            <FloorUnderlay
              width={bounds.width}
              depth={bounds.depth}
              imageSrc={underlaySrc}
              opacity={underlayOpacity}
              floorColor={palette.floor}
            />
            {hasPolygons ? (
              <BuildingPolygonsMesh
                building={building}
                theme={theme}
                showEdges={showEdges}
                selectedElement={selectedElement}
                onSelectElement={onSelectElement}
              />
            ) : (
              <BuildingWallsMesh
                building={building}
                theme={theme}
                showEdges={showEdges}
                selectedElement={selectedElement}
                onSelectElement={onSelectElement}
              />
            )}
            {showRoomLabels && building.rooms && building.rooms.length > 0 && (
              <BuildingRoomLabels rooms={building.rooms} />
            )}

            <CameraMarkers3D
              cameras={cameras}
              selectedCameraId={selectedCameraId}
              draggingCameraId={draggingCameraId}
              showLabels={showRoomLabels}
              onSelectCamera={(id) => onSelectCamera(id)}
              onStartCameraDrag={handleStartDrag}
            />

            {isPlacingCamera && (
              <mesh
                position={[0, 0.02, 0]}
                rotation={[-Math.PI / 2, 0, 0]}
                onPointerMove={(e) => {
                  e.stopPropagation();
                  setHoverPoint([e.point.x, e.point.z]);
                  document.body.style.cursor = "crosshair";
                }}
                onPointerOut={() => {
                  setHoverPoint(null);
                  document.body.style.cursor = "auto";
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onAddCamera(e.point.x, e.point.z);
                  document.body.style.cursor = "auto";
                }}
              >
                <planeGeometry args={[bounds.width + 2, bounds.depth + 2]} />
                <meshBasicMaterial transparent opacity={0} depthWrite={false} />
              </mesh>
            )}

            {(isPlacingCamera || isExternalDragOver) && hoverPoint && (
              <group position={[hoverPoint[0], 0.04, hoverPoint[1]]}>
                <mesh rotation={[-Math.PI / 2, 0, 0]}>
                  <ringGeometry args={[0.25, 0.36, 28]} />
                  <meshBasicMaterial color="#06b6d4" transparent opacity={0.85} depthWrite={false} />
                </mesh>
                <mesh position={[0, 1.1, 0]}>
                  <cylinderGeometry args={[0.02, 0.02, 2.2, 8]} />
                  <meshBasicMaterial color="#06b6d4" transparent opacity={0.5} depthWrite={false} />
                </mesh>
              </group>
            )}
          </group>
        )}

        <CameraController
          bounds={bounds}
          presetRequest={presetRequest}
          focusTarget={focusTarget}
          orbitEnabled={!draggingCameraId}
        />
      </Canvas>

      {/* Top Floating Viewport Controls Bar */}
      <div className="pointer-events-none absolute inset-x-4 top-4 flex flex-wrap items-center justify-between gap-2">
        <div className="pointer-events-auto flex items-center gap-1 rounded-xl border border-slate-800/90 bg-slate-950/85 p-1 backdrop-blur-md">
          <button
            type="button"
            onClick={() =>
              setPresetRequest((p) => ({ preset: "perspective", nonce: (p?.nonce ?? 0) + 1 }))
            }
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Box className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            Perspective
          </button>
          <button
            type="button"
            onClick={() =>
              setPresetRequest((p) => ({ preset: "isometric", nonce: (p?.nonce ?? 0) + 1 }))
            }
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Compass className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            Isometric
          </button>
          <button
            type="button"
            onClick={() =>
              setPresetRequest((p) => ({ preset: "top", nonce: (p?.nonce ?? 0) + 1 }))
            }
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Maximize2 className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            Top-Down
          </button>
          <button
            type="button"
            aria-label="Reset camera view"
            onClick={() =>
              setPresetRequest((p) => ({ preset: "perspective", nonce: (p?.nonce ?? 0) + 1 }))
            }
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {canUndo && (
            <>
              <span className="mx-0.5 h-4 w-px bg-slate-800" aria-hidden="true" />
              <button
                type="button"
                onClick={onUndo}
                title="Undo last edit (Ctrl+Z)"
                className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-slate-800"
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                Undo ({undoCount})
              </button>
            </>
          )}
        </div>

        {/* Visual Style & Blueprint Underlay Controls */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-slate-800/90 bg-slate-950/85 px-2.5 py-1.5 backdrop-blur-md">
          <div className="flex items-center gap-1">
            {(Object.keys(MATERIAL_THEMES) as MaterialTheme[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setTheme(key)}
                className={`rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                  theme === key
                    ? "bg-sky-500 text-slate-950"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                {MATERIAL_THEMES[key].label}
              </button>
            ))}
          </div>

          <span className="h-4 w-px bg-slate-800" aria-hidden="true" />

          <button
            type="button"
            aria-pressed={showEdges}
            onClick={() => setShowEdges((v) => !v)}
            className={`rounded-lg px-2 py-1 text-[11px] font-medium transition ${
              showEdges ? "bg-slate-800 text-sky-300" : "text-slate-400 hover:bg-slate-800"
            }`}
          >
            Edges
          </button>

          <button
            type="button"
            aria-pressed={showRoomLabels}
            onClick={() => setShowRoomLabels((v) => !v)}
            className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
              showRoomLabels ? "bg-slate-800 text-sky-300" : "text-slate-400 hover:bg-slate-800"
            }`}
          >
            <MapPin className="h-3 w-3" aria-hidden="true" />
            Room Labels
          </button>

          <button
            type="button"
            aria-pressed={showUnderlay}
            onClick={() => setShowUnderlay((v) => !v)}
            className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
              showUnderlay ? "bg-slate-800 text-sky-300" : "text-slate-400 hover:bg-slate-800"
            }`}
          >
            {showUnderlay ? (
              <Eye className="h-3 w-3" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3 w-3" aria-hidden="true" />
            )}
            2D Plan
          </button>

          {building && (
            <>
              <span className="h-4 w-px bg-slate-800" aria-hidden="true" />
              <button
                type="button"
                aria-pressed={isPlacingCamera}
                onClick={onTogglePlaceCamera}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  isPlacingCamera
                    ? "bg-[#06b6d4] text-[#080c14]"
                    : "bg-[#141c2e] text-cyan-300 hover:bg-[#1c2538]"
                }`}
              >
                <Video className="h-3 w-3" aria-hidden="true" />
                {isPlacingCamera ? "Cancel" : "Add Camera"}
              </button>
            </>
          )}

          {showUnderlay && (
            <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span>Opacity</span>
              <input
                type="range"
                min={0.1}
                max={1.0}
                step={0.05}
                value={underlayOpacity}
                onChange={(e) => setUnderlayOpacity(parseFloat(e.target.value))}
                className="w-16 cursor-pointer"
              />
            </label>
          )}
        </div>
      </div>

      {/* Empty State Overlay */}
      {!building && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <div className="max-w-md rounded-2xl border border-slate-800/90 bg-slate-950/85 p-6 text-center shadow-2xl backdrop-blur-md">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
              <Box className="h-6 w-6" aria-hidden="true" />
            </div>
            <h2 className="text-base font-semibold text-white">Interactive 3D Architectural Viewport</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Upload any 2D floor plan image (or click a sample blueprint on the left) to segment
              walls, doors, and windows with ResNet-34 UNet or OpenCV and inspect the 3D building.
            </p>
          </div>
        </div>
      )}

      {/* Subtle Placement / Drop Mode Banner */}
      {(isPlacingCamera || isExternalDragOver) && building && (
        <div className="pointer-events-none absolute inset-x-0 bottom-16 flex justify-center px-4">
          <div className="rounded-full border border-[#06b6d4]/40 bg-[#0d1322]/90 px-3.5 py-1 text-xs font-medium text-cyan-200 shadow-lg backdrop-blur-md">
            {isExternalDragOver
              ? "Drop to place camera on floor plan"
              : "Click anywhere on the floor plan to place camera"}
          </div>
        </div>
      )}

      {/* Selected Camera Inspector (Bottom-Left) */}
      {selectedCamera && building && (
        <div className="absolute bottom-16 left-4 z-20 w-64 space-y-3 rounded-2xl border border-[#1c2538] bg-[#0d1322]/92 p-4 shadow-2xl shadow-black/60 backdrop-blur-xl">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#3b82f6]" />
              <span className="font-mono text-xs font-semibold text-white">
                {selectedCamera.id}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onSelectCamera(null)}
              aria-label="Close camera inspector"
              className="cursor-pointer rounded-md p-1 text-slate-400 hover:bg-[#141c2e] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <input
            type="text"
            value={selectedCamera.name}
            onChange={(e) => onUpdateCamera(selectedCamera.id, { name: e.target.value })}
            aria-label="Camera name"
            className="w-full rounded-lg border border-[#1c2538] bg-[#080c14] px-2.5 py-1.5 text-xs text-slate-100 focus:border-[#3b82f6] focus:outline-none"
          />

          {building.rooms && building.rooms.length > 0 && (
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">Room</span>
              <select
                value={selectedCamera.room_name ?? ""}
                onChange={(e) =>
                  onUpdateCamera(selectedCamera.id, {
                    room_name: e.target.value || undefined,
                  })
                }
                className="w-full rounded-lg border border-[#1c2538] bg-[#080c14] px-2.5 py-1.5 text-xs text-slate-100 focus:border-[#3b82f6] focus:outline-none"
              >
                <option value="">Unassigned</option>
                {building.rooms.map((r) => (
                  <option key={r.id} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="space-y-2.5 text-[11px]">
            <label className="block space-y-1">
              <div className="flex justify-between text-slate-400">
                <span>Aim</span>
                <span className="font-mono text-slate-200">{Math.round(selectedCamera.yaw_deg)}°</span>
              </div>
              <input
                type="range"
                min={0}
                max={360}
                step={1}
                value={selectedCamera.yaw_deg}
                onChange={(e) =>
                  onUpdateCamera(selectedCamera.id, { yaw_deg: Number(e.target.value) })
                }
                className="w-full cursor-pointer accent-[#3b82f6]"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-slate-400">
                <span>Tilt</span>
                <span className="font-mono text-slate-200">{Math.round(selectedCamera.pitch_deg)}°</span>
              </div>
              <input
                type="range"
                min={-60}
                max={0}
                step={1}
                value={selectedCamera.pitch_deg}
                onChange={(e) =>
                  onUpdateCamera(selectedCamera.id, { pitch_deg: Number(e.target.value) })
                }
                className="w-full cursor-pointer accent-[#3b82f6]"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-slate-400">
                <span>FOV</span>
                <span className="font-mono text-slate-200">{Math.round(selectedCamera.fov_deg)}°</span>
              </div>
              <input
                type="range"
                min={45}
                max={120}
                step={1}
                value={selectedCamera.fov_deg}
                onChange={(e) =>
                  onUpdateCamera(selectedCamera.id, { fov_deg: Number(e.target.value) })
                }
                className="w-full cursor-pointer accent-[#06b6d4]"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-slate-400">
                <span>Range</span>
                <span className="font-mono text-slate-200">{selectedCamera.range_m.toFixed(1)}m</span>
              </div>
              <input
                type="range"
                min={3}
                max={15}
                step={0.5}
                value={selectedCamera.range_m}
                onChange={(e) =>
                  onUpdateCamera(selectedCamera.id, { range_m: Number(e.target.value) })
                }
                className="w-full cursor-pointer accent-[#06b6d4]"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-slate-400">
                <span>Height</span>
                <span className="font-mono text-slate-200">{selectedCamera.height_m.toFixed(1)}m</span>
              </div>
              <input
                type="range"
                min={1.2}
                max={Math.max(2.5, building.floor_height_m)}
                step={0.1}
                value={selectedCamera.height_m}
                onChange={(e) =>
                  onUpdateCamera(selectedCamera.id, { height_m: Number(e.target.value) })
                }
                className="w-full cursor-pointer accent-[#3b82f6]"
              />
            </label>
          </div>

          <button
            type="button"
            onClick={() => onDeleteCamera(selectedCamera.id)}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 py-1.5 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Delete Camera</span>
          </button>
        </div>
      )}

      {/* Bottom HUD: Selected Element Inspector + Delete / Undo & Navigation Hint */}
      <div className="pointer-events-none absolute inset-x-4 bottom-4 flex flex-wrap items-end justify-between gap-3">
        {selectedInfo && selectedElement ? (
          <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-xl border border-sky-500/40 bg-slate-950/92 px-3.5 py-2 text-xs text-slate-100 shadow-lg backdrop-blur-md">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                  selectedInfo.kind === "door"
                    ? "bg-amber-500/20 text-amber-300"
                    : selectedInfo.kind === "window"
                      ? "bg-cyan-500/20 text-cyan-300"
                      : "bg-sky-500/20 text-sky-300"
                }`}
              >
                {selectedInfo.kind}
              </span>
              <span className="font-mono font-semibold text-white">{selectedInfo.id}</span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-300">{selectedInfo.detail}</span>
            </div>
            <button
              type="button"
              onClick={() => onDeleteElement(selectedElement)}
              className="flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/25"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete Selected
            </button>
          </div>
        ) : (
          <div />
        )}

        <div className="flex items-center gap-2 rounded-xl border border-slate-800/80 bg-slate-950/80 px-3 py-1.5 text-[11px] text-slate-400 backdrop-blur-md">
          <Move className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
          <span>
            Click mesh: Select · Del: Delete · Ctrl+Z: Undo · Drag: Rotate · Scroll: Zoom · WASD: Move
          </span>
        </div>
      </div>
    </main>
  );
}

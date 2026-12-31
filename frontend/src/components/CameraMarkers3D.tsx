import { useEffect, useMemo, useState } from "react";
import { Html } from "@react-three/drei";
import * as THREE from "three";
import type { CameraPlacement } from "../types/building";

interface CameraMarkers3DProps {
  cameras: CameraPlacement[];
  selectedCameraId: string | null;
  draggingCameraId: string | null;
  showLabels: boolean;
  onSelectCamera: (id: string) => void;
  onStartCameraDrag: (id: string) => void;
}

function createFovFrustumGeometry(fovDeg: number, rangeM: number, aspect = 16 / 9) {
  const halfH = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(fovDeg, 20, 150)) / 2;
  const halfW = Math.tan(halfH) * rangeM;
  const halfY = halfW / aspect;

  // Apex at origin (0,0,0), pointing along +X
  const apex: [number, number, number] = [0, 0, 0];
  const tl: [number, number, number] = [rangeM, halfY, -halfW];
  const tr: [number, number, number] = [rangeM, halfY, halfW];
  const br: [number, number, number] = [rangeM, -halfY, halfW];
  const bl: [number, number, number] = [rangeM, -halfY, -halfW];

  const positions = new Float32Array([
    ...apex, ...tl, ...tr,
    ...apex, ...tr, ...br,
    ...apex, ...br, ...bl,
    ...apex, ...bl, ...tl,
    ...tl, ...bl, ...br,
    ...tl, ...br, ...tr,
  ]);

  const fillGeo = new THREE.BufferGeometry();
  fillGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  fillGeo.computeVertexNormals();

  const edgePositions = new Float32Array([
    ...apex, ...tl,
    ...apex, ...tr,
    ...apex, ...br,
    ...apex, ...bl,
    ...tl, ...tr,
    ...tr, ...br,
    ...br, ...bl,
    ...bl, ...tl,
  ]);

  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute("position", new THREE.BufferAttribute(edgePositions, 3));

  return { fillGeo, edgeGeo };
}

function CameraMarker({
  camera,
  isSelected,
  isDragging,
  showLabels,
  onSelect,
  onStartDrag,
}: {
  camera: CameraPlacement;
  isSelected: boolean;
  isDragging: boolean;
  showLabels: boolean;
  onSelect: () => void;
  onStartDrag: () => void;
}) {
  const [hovered, setHovered] = useState(false);

  const { fillGeo, edgeGeo } = useMemo(
    () => createFovFrustumGeometry(camera.fov_deg, camera.range_m),
    [camera.fov_deg, camera.range_m],
  );

  useEffect(() => {
    return () => {
      fillGeo.dispose();
      edgeGeo.dispose();
    };
  }, [fillGeo, edgeGeo]);

  // 0 deg = +X. Three.js rotation.y rotates CCW around +Y, so -yaw maps clockwise map angles.
  const yawRad = -THREE.MathUtils.degToRad(camera.yaw_deg);
  const pitchRad = THREE.MathUtils.degToRad(camera.pitch_deg);

  const accentColor = isDragging || isSelected ? "#3b82f6" : hovered ? "#22d3ee" : "#06b6d4";
  const coneOpacity = isDragging ? 0.28 : isSelected ? 0.22 : hovered ? 0.16 : 0.11;
  const edgeOpacity = isDragging ? 0.9 : isSelected ? 0.72 : hovered ? 0.52 : 0.35;

  const handlePointerDown = (e: { button: number; stopPropagation: () => void }) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelect();
    onStartDrag();
  };

  return (
    <group position={[camera.x, camera.height_m, camera.y]}>
      {/* Vertical mount post */}
      <mesh
        position={[0, 0.16, 0]}
        onPointerDown={handlePointerDown}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
          if (!isDragging) document.body.style.cursor = "grab";
        }}
        onPointerOut={() => {
          setHovered(false);
          if (!isDragging) document.body.style.cursor = "auto";
        }}
      >
        <cylinderGeometry args={[0.03, 0.03, 0.32, 8]} />
        <meshStandardMaterial color="#334155" metalness={0.6} roughness={0.4} />
      </mesh>
      <mesh
        position={[0, 0.32, 0]}
        onPointerDown={handlePointerDown}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
          if (!isDragging) document.body.style.cursor = "grab";
        }}
        onPointerOut={() => {
          setHovered(false);
          if (!isDragging) document.body.style.cursor = "auto";
        }}
      >
        <cylinderGeometry args={[0.1, 0.1, 0.04, 12]} />
        <meshStandardMaterial color="#1e293b" metalness={0.5} roughness={0.4} />
      </mesh>

      {/* Aimed camera head + volumetric FOV cone */}
      <group rotation={[0, yawRad, 0]}>
        <group rotation={[0, 0, pitchRad]}>
          <mesh
            castShadow
            onPointerDown={handlePointerDown}
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              setHovered(true);
              if (!isDragging) document.body.style.cursor = "grab";
            }}
            onPointerOut={() => {
              setHovered(false);
              if (!isDragging) document.body.style.cursor = "auto";
            }}
          >
            <boxGeometry args={[0.32, 0.16, 0.18]} />
            <meshStandardMaterial
              color={isSelected || isDragging ? "#e2e8f0" : "#cbd5e1"}
              metalness={0.5}
              roughness={0.35}
            />
          </mesh>

          {/* Lens ring */}
          <mesh position={[0.17, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.065, 0.075, 0.05, 14]} />
            <meshStandardMaterial color="#0f172a" metalness={0.7} roughness={0.25} />
          </mesh>

          {/* Status LED */}
          <mesh position={[0.12, 0.095, 0]}>
            <sphereGeometry args={[0.028, 8, 8]} />
            <meshBasicMaterial color={accentColor} />
          </mesh>

          {/* Volumetric FOV Frustum */}
          <group position={[0.18, 0, 0]}>
            <mesh geometry={fillGeo} renderOrder={2}>
              <meshBasicMaterial
                color={accentColor}
                transparent
                opacity={coneOpacity}
                side={THREE.DoubleSide}
                depthWrite={false}
              />
            </mesh>
            <lineSegments geometry={edgeGeo} renderOrder={3}>
              <lineBasicMaterial
                color={accentColor}
                transparent
                opacity={edgeOpacity}
                depthWrite={false}
              />
            </lineSegments>
          </group>
        </group>
      </group>

      {/* Subtle Ground Anchor Ring (draggable handle on floor plane) */}
      <mesh
        position={[0, -camera.height_m + 0.02, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        onPointerDown={handlePointerDown}
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
        }}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
          if (!isDragging) document.body.style.cursor = "grab";
        }}
        onPointerOut={() => {
          setHovered(false);
          if (!isDragging) document.body.style.cursor = "auto";
        }}
      >
        <ringGeometry args={[0.14, 0.3, 24]} />
        <meshBasicMaterial
          color={accentColor}
          transparent
          opacity={isDragging ? 0.95 : isSelected ? 0.85 : 0.45}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>

      {/* Subtle vertical drop guide when selected or dragging */}
      {(isSelected || isDragging) && (
        <mesh position={[0, -camera.height_m / 2, 0]}>
          <cylinderGeometry args={[0.012, 0.012, camera.height_m, 6]} />
          <meshBasicMaterial color={accentColor} transparent opacity={0.45} depthWrite={false} />
        </mesh>
      )}

      {/* Label Pill */}
      {(showLabels || isSelected || isDragging) && (
        <Html
          position={[0, 0.56, 0]}
          center
          zIndexRange={[12, 0]}
          style={{ pointerEvents: "none" }}
        >
          <div
            className={`whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium tracking-wide shadow-md backdrop-blur-sm ${
              isDragging || isSelected
                ? "border-[#3b82f6] bg-[#0d1322]/95 text-[#93c5fd]"
                : "border-[#06b6d4]/45 bg-[#080c14]/85 text-cyan-200"
            }`}
          >
            {camera.id}
            {camera.room_name ? ` · ${camera.room_name}` : ""}
          </div>
        </Html>
      )}
    </group>
  );
}

export function CameraMarkers3D({
  cameras,
  selectedCameraId,
  draggingCameraId,
  showLabels,
  onSelectCamera,
  onStartCameraDrag,
}: CameraMarkers3DProps) {
  if (cameras.length === 0) return null;

  return (
    <group>
      {cameras.map((cam) => (
        <CameraMarker
          key={cam.id}
          camera={cam}
          isSelected={cam.id === selectedCameraId}
          isDragging={cam.id === draggingCameraId}
          showLabels={showLabels}
          onSelect={() => onSelectCamera(cam.id)}
          onStartDrag={() => onStartCameraDrag(cam.id)}
        />
      ))}
    </group>
  );
}

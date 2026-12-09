/**
 * Interactive top-down BSP floorplan for choosing a starting point on any map.
 * Draws walkable floor faces (shaded by elevation) plus player spawn / monster / item dots.
 * Clicking anywhere snaps to a valid player-hull floor position via `findValidStartAtXY` and
 * lets the user launch `/play` directly from that spot.
 */
import * as React from 'react';
import { useNavigate } from 'react-router';
import { ButtonLink } from 'strata-react';
import { Gamepad2, MapPin } from 'lucide-react';
import { collisionModelFromBsp, type BspMap } from '@quake2ts/engine';
import { findValidStartAtXY, formatStartPose, type StartPose } from '@quake2ts/server';

interface Bounds2D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

interface FloorPoly {
  pts: Array<[number, number]>;
  avgZ: number;
}

interface EntityDot {
  x: number;
  y: number;
  kind: 'spawn' | 'monster' | 'item';
}

function extractFloorplan(map: BspMap): { bounds: Bounds2D; floors: FloorPoly[]; dots: EntityDot[] } {
  const floors: FloorPoly[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const { vertices, edges, surfEdges, faces, planes } = map;
  for (let i = 0; i < faces.length; i++) {
    const face = faces[i]!;
    const plane = planes[face.planeIndex];
    if (!plane) continue;
    const nz = face.side ? -plane.normal[2] : plane.normal[2];
    if (nz < 0.5) continue; // Only floor/walkable upward-facing surfaces

    const pts: Array<[number, number]> = [];
    let sumZ = 0;
    for (let e = 0; e < face.numEdges; e++) {
      const se = surfEdges[face.firstEdge + e]!;
      const edge = se >= 0 ? edges[se] : edges[-se];
      if (!edge) continue;
      const vIdx = se >= 0 ? edge.vertices[0] : edge.vertices[1];
      const v = vertices[vIdx];
      if (!v) continue;
      const [vx, vy, vz] = v;
      pts.push([vx, vy]);
      sumZ += vz;
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vy < minY) minY = vy;
      if (vy > maxY) maxY = vy;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }
    if (pts.length >= 3) {
      floors.push({ pts, avgZ: sumZ / pts.length });
    }
  }

  // Draw lower floors first so higher floors paint on top
  floors.sort((a, b) => a.avgZ - b.avgZ);

  const dots: EntityDot[] = [];
  for (const ent of map.entities.entities) {
    const raw = ent.properties.origin;
    if (!raw) continue;
    const [x, y] = raw.trim().split(/\s+/).map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const cls = ent.classname ?? '';
    if (cls.startsWith('info_player_')) dots.push({ x: x!, y: y!, kind: 'spawn' });
    else if (cls.startsWith('monster_')) dots.push({ x: x!, y: y!, kind: 'monster' });
    else if (cls.startsWith('weapon_') || cls.startsWith('item_')) dots.push({ x: x!, y: y!, kind: 'item' });
  }

  if (!Number.isFinite(minX)) {
    minX = -512;
    maxX = 512;
    minY = -512;
    maxY = 512;
    minZ = 0;
    maxZ = 1;
  }

  return { bounds: { minX, maxX, minY, maxY, minZ, maxZ }, floors, dots };
}

const CANVAS_W = 640;
const CANVAS_H = 380;
const PAD = 16;

export function MapStartPicker({
  map,
  mapName,
  gameId,
}: {
  map: BspMap;
  mapName: string;
  gameId?: string;
}) {
  const navigate = useNavigate();
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [picked, setPicked] = React.useState<StartPose | null>(null);
  const [statusMsg, setStatusMsg] = React.useState<string>('Click anywhere on the map to pick a starting spot.');

  const floorplan = React.useMemo(() => extractFloorplan(map), [map]);
  const collisionModel = React.useMemo(() => collisionModelFromBsp(map), [map]);

  // Reset picked point when switching maps
  React.useEffect(() => {
    setPicked(null);
    setStatusMsg('Click anywhere on the map to pick a starting spot.');
  }, [map]);

  const transform = React.useMemo(() => {
    const { minX, maxX, minY, maxY } = floorplan.bounds;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((CANVAS_W - PAD * 2) / spanX, (CANVAS_H - PAD * 2) / spanY);
    const offsetX = (CANVAS_W - spanX * scale) * 0.5 - minX * scale;
    // Flip Y so north (+Y in Quake) is up on the canvas
    const offsetY = (CANVAS_H + spanY * scale) * 0.5 + minY * scale;
    return { scale, offsetX, offsetY };
  }, [floorplan.bounds]);

  const worldToCanvas = React.useCallback(
    (wx: number, wy: number): [number, number] => [
      wx * transform.scale + transform.offsetX,
      transform.offsetY - wy * transform.scale,
    ],
    [transform],
  );

  const canvasToWorld = React.useCallback(
    (cx: number, cy: number): [number, number] => [
      (cx - transform.offsetX) / transform.scale,
      (transform.offsetY - cy) / transform.scale,
    ],
    [transform],
  );

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    const { minZ, maxZ } = floorplan.bounds;
    const zSpan = Math.max(1, maxZ - minZ);

    // Draw walkable floor polygons shaded by elevation
    ctx.lineWidth = 0.75;
    for (const poly of floorplan.floors) {
      const t = (poly.avgZ - minZ) / zSpan;
      const lum = Math.round(22 + t * 34);
      ctx.fillStyle = `hsl(215, 18%, ${lum}%)`;
      ctx.strokeStyle = `hsl(215, 22%, ${Math.min(72, lum + 16)}%)`;
      ctx.beginPath();
      for (let i = 0; i < poly.pts.length; i++) {
        const [x, y] = worldToCanvas(poly.pts[i]![0], poly.pts[i]![1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Draw entity dots
    for (const dot of floorplan.dots) {
      const [x, y] = worldToCanvas(dot.x, dot.y);
      ctx.fillStyle =
        dot.kind === 'spawn' ? '#34d399' : dot.kind === 'monster' ? '#f87171' : '#fbbf24';
      ctx.beginPath();
      ctx.arc(x, y, dot.kind === 'spawn' ? 3.5 : 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw picked start pin + facing arrow
    if (picked) {
      const [px, py] = worldToCanvas(picked.origin.x, picked.origin.y);
      const rad = (picked.yaw * Math.PI) / 180;
      const ax = px + Math.cos(rad) * 16;
      const ay = py - Math.sin(rad) * 16;

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(ax, ay);
      ctx.stroke();

      ctx.fillStyle = '#38bdf8';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }, [floorplan, picked, worldToCanvas]);

  const buildPlayUrl = React.useCallback(
    (pose: StartPose) => {
      const params = new URLSearchParams({ map: mapName, start: formatStartPose(pose) });
      if (gameId) params.set('game', gameId);
      return `/play?${params.toString()}`;
    },
    [mapName, gameId],
  );

  const pickAtEvent = (e: React.MouseEvent<HTMLCanvasElement>): StartPose | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
    const cy = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
    const [wx, wy] = canvasToWorld(cx, cy);
    const pose = findValidStartAtXY(map, wx, wy, { collisionModel });
    if (pose) {
      setPicked(pose);
      setStatusMsg(
        `Start at (${Math.round(pose.origin.x)}, ${Math.round(pose.origin.y)}, ${Math.round(pose.origin.z)}) facing ${Math.round(pose.yaw)}° — click "Play from here" or double-click the map.`,
      );
      return pose;
    }
    setStatusMsg('No walkable floor found at that spot — click inside a room or corridor.');
    return null;
  };

  return (
    <section aria-label="Choose starting point" className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MapPin className="size-4 text-muted-foreground" />
          <h3 className="type-label">Click map to pick a start position</h3>
        </div>
        <div className="flex items-center gap-3 type-body-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2 rounded-full bg-emerald-400" /> Spawns
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2 rounded-full bg-red-400" /> Monsters
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2 rounded-full bg-amber-400" /> Items
          </span>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={CANVAS_W}
        height={CANVAS_H}
        onClick={pickAtEvent}
        onDoubleClick={(e) => {
          const pose = pickAtEvent(e);
          if (pose) navigate(buildPlayUrl(pose));
        }}
        className="w-full max-w-2xl cursor-crosshair rounded border border-border bg-black"
        aria-label={`Top-down map of ${mapName}; click to choose a starting point`}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="type-body-sm text-muted-foreground">{statusMsg}</p>
        {picked ? (
          <ButtonLink to={buildPlayUrl(picked)} size="sm" variant="default" icon={Gamepad2}>
            Play from here
          </ButtonLink>
        ) : null}
      </div>
    </section>
  );
}

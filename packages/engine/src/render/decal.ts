/**
 * Zero-byte procedural persistent surface decals (Enhanced mode only).
 * Shared BSP projection, polygon clipping, ring-buffered DecalPool, and WebGL2 DecalRenderer.
 */
import { TempEntity, type Vec3 } from '@quake2ts/shared';
import type { BspMap } from '../assets/bsp.js';
import { VertexArray, VertexBuffer } from './resources.js';
import { ShaderProgram } from './shaderProgram.js';

const CONTENTS_SOLID = 1;
const SURF_SKY = 0x4;
const SURF_WARP = 0x8;
const SURF_TRANS33 = 0x10;
const SURF_TRANS66 = 0x20;
const SURF_NODRAW = 0x80;
const SKIP_DECAL_SURF_FLAGS = SURF_SKY | SURF_WARP | SURF_TRANS33 | SURF_TRANS66 | SURF_NODRAW;

const FLOATS_PER_VERTEX = 9; // x, y, z, u, v, kind, alpha, heat, seed
const VERTS_PER_TRI = 3;
const FADE_OUT_SECONDS = 8;
const DECAL_LIFT = 0.5;
const SPLIT_EPS = 1e-3;

export enum DecalKind {
  Bullet = 0,
  Scorch = 1,
  Blast = 2,
  Blood = 3,
  GreenBlood = 4,
}

export interface ImpactEvent {
  readonly type: number;
  readonly pos: Vec3;
  readonly dir?: Vec3;
}

export interface DecalPolygonVertex {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly u: number;
  readonly v: number;
}

export interface SurfaceDecal {
  readonly kind: DecalKind;
  readonly center: Vec3;
  readonly normal: Vec3;
  readonly radius: number;
  readonly bornAt: number;
  readonly lifetime: number;
  readonly heatDuration: number;
  readonly seed: number;
  readonly polygon: readonly DecalPolygonVertex[];
}

export interface DecalSource {
  buildVertices(timeSeconds: number): Float32Array<ArrayBuffer>;
}

export interface DecalSpec {
  readonly kind: DecalKind;
  readonly radius: number;
  readonly lifetime: number;
  readonly heatDuration: number;
}

export function mapTempEntityToDecal(type: number): DecalSpec | null {
  switch (type) {
    case TempEntity.GUNSHOT:
    case TempEntity.SHOTGUN:
    case TempEntity.BULLET_SPARKS:
    case TempEntity.FLECHETTE:
      return { kind: DecalKind.Bullet, radius: 5.2, lifetime: 45, heatDuration: 0 };

    case TempEntity.BLASTER:
    case TempEntity.BLASTER2:
    case TempEntity.BLUEHYPERBLASTER:
    case TempEntity.BLUEHYPERBLASTER_KEX:
    case TempEntity.LASER_SPARKS:
    case TempEntity.SPARKS:
    case TempEntity.WELDING_SPARKS:
    case TempEntity.ELECTRIC_SPARKS:
    case TempEntity.HEATBEAM_SPARKS:
      return { kind: DecalKind.Scorch, radius: 8.2, lifetime: 45, heatDuration: 2.8 };

    case TempEntity.EXPLOSION1:
    case TempEntity.EXPLOSION2:
    case TempEntity.EXPLOSION1_BIG:
    case TempEntity.EXPLOSION1_NP:
    case TempEntity.EXPLOSION1_NL:
    case TempEntity.EXPLOSION2_NL:
    case TempEntity.ROCKET_EXPLOSION:
    case TempEntity.GRENADE_EXPLOSION:
    case TempEntity.PLASMA_EXPLOSION:
    case TempEntity.BFG_EXPLOSION:
    case TempEntity.BFG_BIGEXPLOSION:
    case TempEntity.PLAIN_EXPLOSION:
    case TempEntity.TRACKER_EXPLOSION:
      return { kind: DecalKind.Blast, radius: 26, lifetime: 55, heatDuration: 3.5 };

    case TempEntity.BLOOD:
    case TempEntity.MOREBLOOD:
      return { kind: DecalKind.Blood, radius: 13, lifetime: 50, heatDuration: 0 };

    case TempEntity.GREENBLOOD:
      return { kind: DecalKind.GreenBlood, radius: 13, lifetime: 50, heatDuration: 0 };

    default:
      return null;
  }
}

interface Vec2 {
  readonly x: number;
  readonly y: number;
}

function faceVertices(map: BspMap, faceIndex: number): Vec3[] {
  const face = map.faces[faceIndex];
  if (!face) return [];
  const verts: Vec3[] = [];
  for (let i = 0; i < face.numEdges; i++) {
    const eIndex = map.surfEdges[face.firstEdge + i];
    if (eIndex === undefined) continue;
    const edge = eIndex >= 0 ? map.edges[eIndex] : map.edges[-eIndex];
    if (!edge) continue;
    const vIdx = eIndex >= 0 ? edge.vertices[0] : edge.vertices[1];
    const v = map.vertices[vIdx];
    if (!v) continue;
    verts.push({ x: v[0], y: v[1], z: v[2] });
  }
  return verts;
}

function faceNormalAndDist(map: BspMap, faceIndex: number): { normal: Vec3; dist: number; flags: number } | null {
  const face = map.faces[faceIndex];
  if (!face) return null;
  const plane = map.planes[face.planeIndex];
  if (!plane) return null;
  const sign = face.side ? -1 : 1;
  const flags = map.texInfo?.[face.texInfo]?.flags ?? 0;
  return {
    normal: { x: plane.normal[0] * sign, y: plane.normal[1] * sign, z: plane.normal[2] * sign },
    dist: plane.dist * sign,
    flags,
  };
}

function buildTangentFrame(normal: Vec3, rotationRad = 0): { tangent: Vec3; bitangent: Vec3 } {
  const refX = Math.abs(normal.x) < 0.9 ? 1 : 0;
  const refY = Math.abs(normal.x) < 0.9 ? 0 : 1;
  const txRaw = refY * normal.z;
  const tyRaw = -refX * normal.z;
  const tzRaw = refX * normal.y - refY * normal.x;
  const tLen = Math.hypot(txRaw, tyRaw, tzRaw) || 1;
  const t0x = txRaw / tLen;
  const t0y = tyRaw / tLen;
  const t0z = tzRaw / tLen;
  const b0x = normal.y * t0z - normal.z * t0y;
  const b0y = normal.z * t0x - normal.x * t0z;
  const b0z = normal.x * t0y - normal.y * t0x;

  if (rotationRad === 0) {
    return {
      tangent: { x: t0x, y: t0y, z: t0z },
      bitangent: { x: b0x, y: b0y, z: b0z },
    };
  }
  const c = Math.cos(rotationRad);
  const s = Math.sin(rotationRad);
  return {
    tangent: { x: t0x * c + b0x * s, y: t0y * c + b0y * s, z: t0z * c + b0z * s },
    bitangent: { x: b0x * c - t0x * s, y: b0y * c - t0y * s, z: b0z * c - t0z * s },
  };
}

function polygonSignedArea2D(poly: readonly Vec2[]): number {
  let area = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

/**
 * Clips a decal square of half-size `radius` centered at `center` on `(tangent, bitangent)`
 * against a convex BSP face polygon using Sutherland-Hodgman clipping.
 * Works identically for CW and CCW projected face winding.
 */
export function clipDecalPolygonToFace(
  center: Vec3,
  normal: Vec3,
  tangent: Vec3,
  bitangent: Vec3,
  radius: number,
  faceVerts: readonly Vec3[],
): DecalPolygonVertex[] | null {
  if (radius <= 0 || faceVerts.length < 3) return null;

  const face2D: Vec2[] = faceVerts.map((v) => {
    const dx = v.x - center.x;
    const dy = v.y - center.y;
    const dz = v.z - center.z;
    return {
      x: dx * tangent.x + dy * tangent.y + dz * tangent.z,
      y: dx * bitangent.x + dy * bitangent.y + dz * bitangent.z,
    };
  });

  const faceArea = polygonSignedArea2D(face2D);
  if (Math.abs(faceArea) < 1e-2) return null;
  const windingSign = faceArea >= 0 ? 1 : -1;

  let poly: Vec2[] = [
    { x: -radius, y: -radius },
    { x: radius, y: -radius },
    { x: radius, y: radius },
    { x: -radius, y: radius },
  ];

  const faceCount = face2D.length;
  for (let i = 0; i < faceCount; i++) {
    if (poly.length === 0) return null;
    const a = face2D[i]!;
    const b = face2D[(i + 1) % faceCount]!;
    const ex = b.x - a.x;
    const ey = b.y - a.y;

    const side = (p: Vec2) => windingSign * (ex * (p.y - a.y) - ey * (p.x - a.x));
    const next: Vec2[] = [];

    for (let j = 0; j < poly.length; j++) {
      const prev = poly[(j + poly.length - 1) % poly.length]!;
      const curr = poly[j]!;
      const sPrev = side(prev);
      const sCurr = side(curr);
      const prevIn = sPrev >= -SPLIT_EPS;
      const currIn = sCurr >= -SPLIT_EPS;

      if (prevIn !== currIn) {
        const denom = sPrev - sCurr;
        if (Math.abs(denom) > 1e-8) {
          const t = Math.max(0, Math.min(1, sPrev / denom));
          next.push({ x: prev.x + (curr.x - prev.x) * t, y: prev.y + (curr.y - prev.y) * t });
        }
      }
      if (currIn) {
        next.push(curr);
      }
    }
    poly = next;
  }

  if (poly.length < 3) return null;
  const clippedArea = Math.abs(polygonSignedArea2D(poly));
  if (clippedArea < 0.08 * (4 * radius * radius)) return null;

  const liftX = center.x + normal.x * DECAL_LIFT;
  const liftY = center.y + normal.y * DECAL_LIFT;
  const liftZ = center.z + normal.z * DECAL_LIFT;
  return poly.map((p) => ({
    x: liftX + tangent.x * p.x + bitangent.x * p.y,
    y: liftY + tangent.y * p.x + bitangent.y * p.y,
    z: liftZ + tangent.z * p.x + bitangent.z * p.y,
    u: p.x / radius,
    v: p.y / radius,
  }));
}

/**
 * Recursively collects unique face indices from all non-solid BSP leaves intersecting
 * the cube `[center - halfExtent, center + halfExtent]`. Handles single-leaf BSPs (`headNode < 0`).
 */
function collectFacesInBox(map: BspMap, center: Vec3, halfExtent: number): Set<number> {
  const faces = new Set<number>();
  if (!map.models?.length || !map.leafs?.length) return faces;

  const visitedLeaves = new Set<number>();
  const traverse = (nodeIndex: number): void => {
    if (nodeIndex < 0) {
      const leafIndex = -(nodeIndex + 1);
      if (visitedLeaves.has(leafIndex)) return;
      visitedLeaves.add(leafIndex);
      const leaf = map.leafs[leafIndex];
      if (!leaf || (leaf.contents & CONTENTS_SOLID)) return;
      const leafFaces = map.leafLists?.leafFaces?.[leafIndex];
      if (!leafFaces) return;
      for (const fi of leafFaces) faces.add(fi);
      return;
    }

    const node = map.nodes?.[nodeIndex];
    if (!node) return;
    const plane = map.planes[node.planeIndex];
    if (!plane) return;

    const nx = plane.normal[0];
    const ny = plane.normal[1];
    const nz = plane.normal[2];
    const d = nx * center.x + ny * center.y + nz * center.z - plane.dist;
    const r = (Math.abs(nx) + Math.abs(ny) + Math.abs(nz)) * halfExtent;

    if (d > r) {
      traverse(node.children[0]);
    } else if (d < -r) {
      traverse(node.children[1]);
    } else {
      traverse(node.children[0]);
      traverse(node.children[1]);
    }
  };

  traverse(map.models[0]!.headNode);
  return faces;
}

export interface ImpactSurfaceHit {
  readonly center: Vec3;
  readonly normal: Vec3;
  readonly polygon: DecalPolygonVertex[];
}

function normalizeOptional(v?: Vec3): Vec3 | null {
  if (!v) return null;
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= 1e-5) return null;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function searchBestPlaneHit(
  map: BspMap,
  pos: Vec3,
  probeCenter: Vec3,
  boxHalfExtent: number,
  minDist: number,
  maxDist: number,
  normDir: Vec3 | null,
  minDirDot: number,
  radius: number,
  rotationRad: number,
): ImpactSurfaceHit | null {
  const candidates = collectFacesInBox(map, probeCenter, boxHalfExtent);
  let best: (ImpactSurfaceHit & { score: number }) | null = null;

  for (const faceIndex of candidates) {
    const info = faceNormalAndDist(map, faceIndex);
    if (!info || (info.flags & SKIP_DECAL_SURF_FLAGS)) continue;

    const { normal, dist } = info;
    const d = normal.x * pos.x + normal.y * pos.y + normal.z * pos.z - dist;
    if (d < minDist || d > maxDist) continue;

    let dirDot = 0;
    if (normDir) {
      dirDot = normal.x * normDir.x + normal.y * normDir.y + normal.z * normDir.z;
      if (dirDot <= minDirDot) continue;
    }

    const score = Math.abs(d) - dirDot * 4;
    if (best && score >= best.score) continue;

    const hitCenter: Vec3 = {
      x: pos.x - normal.x * d,
      y: pos.y - normal.y * d,
      z: pos.z - normal.z * d,
    };
    const verts = faceVertices(map, faceIndex);
    const { tangent, bitangent } = buildTangentFrame(normal, rotationRad);
    const polygon = clipDecalPolygonToFace(hitCenter, normal, tangent, bitangent, radius, verts);
    if (!polygon) continue;

    best = { center: hitCenter, normal, polygon, score };
  }

  return best ? { center: best.center, normal: best.normal, polygon: best.polygon } : null;
}

function findFloorDecalSurface(
  map: BspMap,
  pos: Vec3,
  radius: number,
  rotationRad: number,
): ImpactSurfaceHit | null {
  const startZ = pos.z + 8;
  const maxDrop = 72;
  const endZ = startZ - maxDrop;
  if (!map.models?.length || !map.leafs?.length) return null;

  let best: (ImpactSurfaceHit & { drop: number }) | null = null;
  const visitedLeaves = new Set<number>();

  const checkLeaf = (leafIndex: number): boolean => {
    const leaf = map.leafs[leafIndex];
    if (!leaf) return false;
    if (leaf.contents & CONTENTS_SOLID) return true;
    if (visitedLeaves.has(leafIndex)) return false;
    visitedLeaves.add(leafIndex);

    const leafFaces = map.leafLists?.leafFaces?.[leafIndex];
    if (!leafFaces) return false;

    for (const faceIndex of leafFaces) {
      const info = faceNormalAndDist(map, faceIndex);
      if (!info || (info.flags & SKIP_DECAL_SURF_FLAGS)) continue;

      const { normal, dist } = info;
      if (normal.z <= 0.7) continue;

      const floorZ = (dist - normal.x * pos.x - normal.y * pos.y) / normal.z;
      const drop = startZ - floorZ;
      if (drop < -4 || drop > maxDrop) continue;
      if (best && drop >= best.drop) continue;

      const hitCenter: Vec3 = { x: pos.x, y: pos.y, z: floorZ };
      const verts = faceVertices(map, faceIndex);
      const { tangent, bitangent } = buildTangentFrame(normal, rotationRad);
      const polygon = clipDecalPolygonToFace(hitCenter, normal, tangent, bitangent, radius, verts);
      if (!polygon) continue;

      best = { center: hitCenter, normal, polygon, drop };
    }
    return false;
  };

  const traverse = (nodeIndex: number, z0: number, z1: number): boolean => {
    if (nodeIndex < 0) return checkLeaf(-(nodeIndex + 1));
    const node = map.nodes?.[nodeIndex];
    if (!node) return false;
    const plane = map.planes[node.planeIndex];
    if (!plane) return false;

    const d0 = plane.normal[0] * pos.x + plane.normal[1] * pos.y + plane.normal[2] * z0 - plane.dist;
    const d1 = plane.normal[0] * pos.x + plane.normal[1] * pos.y + plane.normal[2] * z1 - plane.dist;

    if (d0 >= -SPLIT_EPS && d1 >= -SPLIT_EPS) return traverse(node.children[0], z0, z1);
    if (d0 <= SPLIT_EPS && d1 <= SPLIT_EPS) return traverse(node.children[1], z0, z1);

    const frac = d0 / (d0 - d1);
    const zMid = z0 + (z1 - z0) * frac;
    const firstSide = d0 >= 0 ? 0 : 1;
    if (traverse(node.children[firstSide], z0, zMid)) return true;
    return traverse(node.children[1 - firstSide], zMid, z1);
  };

  traverse(map.models[0]!.headNode, startZ, endZ);
  const found = best as (ImpactSurfaceHit & { drop: number }) | null;
  return found ? { center: found.center, normal: found.normal, polygon: found.polygon } : null;
}

/**
 * Finds the best solid BSP face for an impact decal and clips the decal quad to it.
 */
export function findImpactSurface(
  map: BspMap | undefined,
  pos: Vec3,
  dir: Vec3 | undefined,
  kind: DecalKind,
  radius: number,
  rotationRad = 0,
): ImpactSurfaceHit | null {
  if (!map || radius <= 0) return null;
  const normDir = normalizeOptional(dir);

  if (kind === DecalKind.Blood || kind === DecalKind.GreenBlood) {
    if (normDir) {
      const probePos: Vec3 = {
        x: pos.x - normDir.x * 16,
        y: pos.y - normDir.y * 16,
        z: pos.z - normDir.z * 16,
      };
      const wall = searchBestPlaneHit(map, pos, probePos, 28 + radius, -2, 44, normDir, 0.4, radius, rotationRad);
      if (wall) return wall;
    }
    return findFloorDecalSurface(map, pos, radius, rotationRad);
  }

  const maxDist = kind === DecalKind.Blast ? 36 : 16;
  return searchBestPlaneHit(map, pos, pos, maxDist + radius, -2, maxDist, normDir, 0.35, radius, rotationRad);
}

function hashSeed(pos: Vec3, type: number, seq: number): number {
  let h = (Math.imul(Math.round(pos.x * 10), 374761393) +
    Math.imul(Math.round(pos.y * 10), 668265263) +
    Math.imul(Math.round(pos.z * 10), 2147483647) +
    Math.imul(type + 1, 1274126177) +
    Math.imul(seq + 1, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return ((h >>> 0) % 10000) / 10000;
}

export class DecalPool implements DecalSource {
  private readonly maxDecals: number;
  private decals: SurfaceDecal[] = [];
  private seq = 0;

  constructor(maxDecals = 128) {
    this.maxDecals = Math.max(0, maxDecals);
  }

  addImpact(map: BspMap | undefined, impact: ImpactEvent, timeSeconds: number): boolean {
    if (!map || this.maxDecals <= 0) return false;
    const spec = mapTempEntityToDecal(impact.type);
    if (!spec) return false;

    const seed = hashSeed(impact.pos, impact.type, this.seq++);
    const rotationRad = seed * Math.PI * 2;
    const radius = spec.radius * (0.85 + seed * 0.3);

    const hit = findImpactSurface(map, impact.pos, impact.dir, spec.kind, radius, rotationRad);
    if (!hit) return false;

    // Deduplicate rapid overlapping decals of the same kind on the same plane.
    const dupDistSq = (radius * 0.35) ** 2;
    for (const existing of this.decals) {
      if (existing.kind !== spec.kind) continue;
      if (Math.abs(timeSeconds - existing.bornAt) >= 0.25) continue;
      const dot =
        existing.normal.x * hit.normal.x +
        existing.normal.y * hit.normal.y +
        existing.normal.z * hit.normal.z;
      if (dot <= 0.9) continue;
      const dx = existing.center.x - hit.center.x;
      const dy = existing.center.y - hit.center.y;
      const dz = existing.center.z - hit.center.z;
      if (dx * dx + dy * dy + dz * dz < dupDistSq) return false;
    }

    if (this.decals.length >= this.maxDecals) {
      this.decals.shift();
    }

    this.decals.push({
      kind: spec.kind,
      center: hit.center,
      normal: hit.normal,
      radius,
      bornAt: timeSeconds,
      lifetime: spec.lifetime,
      heatDuration: spec.heatDuration,
      seed,
      polygon: hit.polygon,
    });
    return true;
  }

  buildVertices(timeSeconds: number): Float32Array<ArrayBuffer> {
    if (this.decals.length === 0) {
      return new Float32Array(0);
    }

    const alive: SurfaceDecal[] = [];
    const out: number[] = [];

    for (const d of this.decals) {
      if (timeSeconds < d.bornAt - 1) continue;
      const age = Math.max(0, timeSeconds - d.bornAt);
      if (age >= d.lifetime) continue;
      alive.push(d);

      const remaining = d.lifetime - age;
      const fadeAlpha = remaining < FADE_OUT_SECONDS ? Math.max(0, Math.min(1, remaining / FADE_OUT_SECONDS)) : 1;
      const heatRaw = d.heatDuration > 0 ? Math.max(0, Math.min(1, 1 - age / d.heatDuration)) : 0;
      const heat = heatRaw * heatRaw;

      const poly = d.polygon;
      if (poly.length < 3) continue;
      const v0 = poly[0]!;
      for (let i = 1; i < poly.length - 1; i++) {
        const v1 = poly[i]!;
        const v2 = poly[i + 1]!;
        out.push(
          v0.x, v0.y, v0.z, v0.u, v0.v, d.kind, fadeAlpha, heat, d.seed,
          v1.x, v1.y, v1.z, v1.u, v1.v, d.kind, fadeAlpha, heat, d.seed,
          v2.x, v2.y, v2.z, v2.u, v2.v, d.kind, fadeAlpha, heat, d.seed,
        );
      }
    }

    this.decals = alive;
    return new Float32Array(out);
  }

  count(): number {
    return this.decals.length;
  }

  clear(): void {
    this.decals = [];
  }
}

const DECAL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in vec4 a_meta;
uniform mat4 u_viewProjection;
out vec2 v_uv;
out vec4 v_meta;
void main() {
  v_uv = a_uv;
  v_meta = a_meta;
  gl_Position = u_viewProjection * vec4(a_position, 1.0);
}`;

const DECAL_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
in vec4 v_meta;
out vec4 o_color;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 uv = v_uv;
  float r = length(uv);
  if (r >= 1.0) discard;

  float kind = v_meta.x;
  float alpha = v_meta.y;
  float heat = v_meta.z;
  float seed = v_meta.w;
  float ang = atan(uv.y, uv.x) + seed * 6.2831853;
  float n1 = sin(ang * 5.0 + seed * 19.0) * 0.5 + 0.5;
  float n2 = cos(ang * 11.0 - seed * 31.0) * 0.5 + 0.5;
  float grain = hash21(floor(uv * 22.0) + seed * 73.0);

  vec3 rgb = vec3(0.0);
  float a = 0.0;

  if (kind < 0.5) {
    // 0: Bullet hole (jagged dark core + chipped inner rim + faint dust)
    float jag = r + (n1 * 0.14 + n2 * 0.08 - 0.11);
    float core = 1.0 - smoothstep(0.18, 0.34, jag);
    float rim = smoothstep(0.18, 0.32, jag) * (1.0 - smoothstep(0.32, 0.56, jag));
    float dust = (1.0 - smoothstep(0.45, 0.92, jag)) * (0.55 + 0.45 * grain);
    vec3 rimCol = vec3(0.36, 0.35, 0.33);
    vec3 coreCol = vec3(0.04, 0.04, 0.04);
    rgb = mix(vec3(0.20, 0.19, 0.18), rimCol, rim);
    rgb = mix(rgb, coreCol, core);
    a = clamp(core * 0.95 + rim * 0.48 + dust * 0.28, 0.0, 1.0);
  } else if (kind < 1.5) {
    // 1: Energy scorch (charred soot + cooling molten amber ember center)
    float warp = r + (n1 * 0.18 + n2 * 0.10 - 0.14);
    float soot = (1.0 - smoothstep(0.18, 0.95, warp)) * (0.72 + 0.28 * grain);
    float ember = (1.0 - smoothstep(0.05, 0.42, warp)) * heat;
    rgb = vec3(0.05, 0.04, 0.03) + vec3(1.15, 0.52, 0.12) * ember;
    a = clamp(soot * 0.85 + ember * 0.6, 0.0, 1.0);
  } else if (kind < 2.5) {
    // 2: Explosion blast mark (radial soot rays + hot cooling embers)
    float ray = pow(max(0.0, abs(sin(ang * 7.0 + seed * 13.0))), 2.2) * 0.22;
    float warp = r - ray + (n2 * 0.12 - 0.06);
    float soot = (1.0 - smoothstep(0.22, 0.98, warp)) * (0.75 + 0.25 * grain);
    float ring = smoothstep(0.24, 0.45, warp) * (1.0 - smoothstep(0.45, 0.82, warp));
    float ember = (1.0 - smoothstep(0.05, 0.48, warp)) * (0.65 + 0.35 * grain) * heat;
    rgb = vec3(0.04, 0.035, 0.03) * (0.85 + 0.25 * ring) + vec3(1.2, 0.42, 0.08) * ember;
    a = clamp(soot * 0.82 + ring * 0.22 + ember * 0.55, 0.0, 1.0);
  } else {
    // 3: Blood / 4: Green Strogg blood (organic multi-lobe splatter + satellite droplets)
    float lobes = (n1 * 0.26 + n2 * 0.16 - 0.21);
    float pool = 1.0 - smoothstep(0.28, 0.64, r + lobes);
    float dA = length(uv - vec2(cos(seed * 6.283) * 0.68, sin(seed * 6.283) * 0.68));
    float dB = length(uv - vec2(cos(seed * 6.283 + 2.3) * 0.72, sin(seed * 6.283 + 2.3) * 0.72));
    float dC = length(uv - vec2(cos(seed * 6.283 + 4.4) * 0.62, sin(seed * 6.283 + 4.4) * 0.62));
    float drops = max(
      1.0 - smoothstep(0.06, 0.14, dA),
      max(1.0 - smoothstep(0.05, 0.12, dB), 1.0 - smoothstep(0.04, 0.11, dC))
    );
    float shape = max(pool, drops);
    vec3 bloodCol = kind < 3.5 ? vec3(0.32, 0.025, 0.025) : vec3(0.14, 0.30, 0.04);
    float shade = 0.65 + 0.35 * (1.0 - r);
    rgb = bloodCol * shade;
    a = clamp(shape * (0.82 + 0.14 * grain), 0.0, 1.0);
  }

  float finalAlpha = a * alpha;
  if (finalAlpha <= 0.005) discard;
  o_color = vec4(rgb, finalAlpha);
}`;

/** Batched WebGL2 renderer for persistent procedural surface decals (1 draw call). */
export class DecalRenderer {
  private readonly program: ShaderProgram;
  private readonly vao: VertexArray;
  private readonly vbo: VertexBuffer;
  private readonly uniformVp: WebGLUniformLocation | null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = ShaderProgram.create(
      gl,
      { vertex: DECAL_VS, fragment: DECAL_FS },
      { a_position: 0, a_uv: 1, a_meta: 2 },
    );
    this.uniformVp = this.program.getUniformLocation('u_viewProjection');
    this.vao = new VertexArray(gl);
    this.vbo = new VertexBuffer(gl, gl.DYNAMIC_DRAW);
    const stride = FLOATS_PER_VERTEX * 4;
    this.vao.configureAttributes(
      [
        { index: 0, size: 3, type: gl.FLOAT, stride, offset: 0 },
        { index: 1, size: 2, type: gl.FLOAT, stride, offset: 12 },
        { index: 2, size: 4, type: gl.FLOAT, stride, offset: 20 },
      ],
      this.vbo,
    );
  }

  render(viewProjection: Float32Array, decals: DecalSource, timeSeconds: number): number {
    const verts = decals.buildVertices(timeSeconds);
    const vertCount = verts.length / FLOATS_PER_VERTEX;
    if (vertCount < VERTS_PER_TRI) return 0;

    const gl = this.gl;
    const isEnabled = (cap: number) => (typeof gl.isEnabled === 'function' ? Boolean(gl.isEnabled(cap)) : false);
    const hadBlend = isEnabled(gl.BLEND);
    const hadCull = isEnabled(gl.CULL_FACE);
    const hadDepthTest = isEnabled(gl.DEPTH_TEST);
    const hadOffset = isEnabled(gl.POLYGON_OFFSET_FILL);
    const rawDepthMask = typeof gl.getParameter === 'function' ? gl.getParameter(gl.DEPTH_WRITEMASK) : true;
    const hadDepthMask = rawDepthMask === undefined || rawDepthMask === null ? true : Boolean(rawDepthMask);

    this.program.use();
    gl.uniformMatrix4fv(this.uniformVp, false, viewProjection);
    this.vao.bind();
    this.vbo.upload(verts, gl.DYNAMIC_DRAW);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.disable(gl.CULL_FACE);
    if (typeof gl.polygonOffset === 'function') {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -2);
    }

    gl.drawArrays(gl.TRIANGLES, 0, vertCount);

    if (typeof gl.polygonOffset === 'function') {
      if (!hadOffset) gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(0, 0);
    }
    if (hadCull) gl.enable(gl.CULL_FACE);
    if (!hadBlend) gl.disable(gl.BLEND);
    if (!hadDepthTest) gl.disable(gl.DEPTH_TEST);
    gl.depthMask(hadDepthMask);
    return 1;
  }

  dispose(): void {
    this.vbo.dispose();
    this.vao.dispose();
    this.program.dispose();
  }
}

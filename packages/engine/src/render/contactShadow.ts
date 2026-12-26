/**
 * Soft ground-projected entity contact shadows (Enhanced mode only).
 * Pure floor-finder + single-batch vertex builder shared by WebGL2 and WebGPU,
 * plus the WebGL2 ContactShadowRenderer.
 */
import type { Vec3 } from '@quake2ts/shared';
import type { BspMap } from '../assets/bsp.js';
import { VertexArray, VertexBuffer } from './resources.js';
import type { RenderableEntity, RenderableMd2, RenderableMd3 } from './scene.js';
import { RF } from './sceneEntities.js';
import { ShaderProgram } from './shaderProgram.js';

const CONTENTS_SOLID = 1;
const FLOATS_PER_VERTEX = 6; // x, y, z, u, v, alpha
const VERTS_PER_QUAD = 6;
const SPLIT_EPS = 1e-3;

export interface EntityFloorHit {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly normal: Vec3;
  readonly drop: number;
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

/** Exact convex point-in-polygon check projected onto the face normal (tolerates slight edge noise). */
function pointInsideConvexFace(point: Vec3, verts: readonly Vec3[], normal: Vec3): boolean {
  const n = verts.length;
  if (n < 3) return false;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = verts[i]!;
    const b = verts[(i + 1) % n]!;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const ez = b.z - a.z;
    const px = point.x - a.x;
    const py = point.y - a.y;
    const pz = point.z - a.z;
    const cx = ey * pz - ez * py;
    const cy = ez * px - ex * pz;
    const cz = ex * py - ey * px;
    const d = cx * normal.x + cy * normal.y + cz * normal.z;
    if (Math.abs(d) <= 1e-2) continue;
    const s = d > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Recursively traverses every BSP leaf intersected by the downward segment from `origin` to
 * `(origin.x, origin.y, origin.z - maxDrop)` in front-to-back order so thin empty leaves cannot
 * hide a valid floor face. Stops descending once a solid leaf is reached.
 */
export function findEntityFloor(map: BspMap, origin: Vec3, maxDrop = 96): EntityFloorHit | null {
  if (!map.models?.length || !map.leafs?.length) return null;

  let best: EntityFloorHit | null = null;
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
      const face = map.faces[faceIndex];
      if (!face) continue;
      const plane = map.planes[face.planeIndex];
      if (!plane) continue;
      const nx = face.side ? -plane.normal[0] : plane.normal[0];
      const ny = face.side ? -plane.normal[1] : plane.normal[1];
      const nz = face.side ? -plane.normal[2] : plane.normal[2];
      if (nz <= 0.7) continue;
      const dist = face.side ? -plane.dist : plane.dist;
      const floorZ = (dist - nx * origin.x - ny * origin.y) / nz;
      const drop = origin.z - floorZ;
      if (drop < -4 || drop > maxDrop) continue;
      if (best && drop >= best.drop) continue;

      const hitPt: Vec3 = { x: origin.x, y: origin.y, z: floorZ };
      const verts = faceVertices(map, faceIndex);
      const normal: Vec3 = { x: nx, y: ny, z: nz };
      if (!pointInsideConvexFace(hitPt, verts, normal)) continue;

      best = { x: hitPt.x, y: hitPt.y, z: hitPt.z, normal, drop };
    }
    return false;
  };

  const traverse = (nodeIndex: number, z0: number, z1: number): boolean => {
    if (nodeIndex < 0) {
      return checkLeaf(-(nodeIndex + 1));
    }
    const node = map.nodes?.[nodeIndex];
    if (!node) return false;
    const plane = map.planes[node.planeIndex];
    if (!plane) return false;

    const d0 = plane.normal[0] * origin.x + plane.normal[1] * origin.y + plane.normal[2] * z0 - plane.dist;
    const d1 = plane.normal[0] * origin.x + plane.normal[1] * origin.y + plane.normal[2] * z1 - plane.dist;

    if (d0 >= -SPLIT_EPS && d1 >= -SPLIT_EPS) {
      return traverse(node.children[0], z0, z1);
    }
    if (d0 <= SPLIT_EPS && d1 <= SPLIT_EPS) {
      return traverse(node.children[1], z0, z1);
    }

    const frac = d0 / (d0 - d1);
    const zMid = z0 + (z1 - z0) * frac;
    const firstSide = d0 >= 0 ? 0 : 1;
    const secondSide = 1 - firstSide;
    if (traverse(node.children[firstSide], z0, zMid)) {
      return true;
    }
    return traverse(node.children[secondSide], zMid, z1);
  };

  traverse(map.models[0]!.headNode, origin.z, origin.z - maxDrop);
  return best;
}

/**
 * Builds one batched Float32Array of `(x, y, z, u, v, alpha)` shadow quads for grounded MD2 entities.
 * Skips view/viewer models, fullbright/translucent/beam entities, and tiny projectiles/gibs.
 */
export function buildContactShadowVertices(
  map: BspMap | undefined,
  entities: readonly RenderableEntity[],
  maxShadows = 64,
): Float32Array<ArrayBuffer> {
  if (!map || !entities.length || maxShadows <= 0) {
    return new Float32Array(0);
  }

  const out: number[] = [];
  let emitted = 0;

  for (const entity of entities) {
    if (emitted >= maxShadows) break;
    let frame: { readonly minBounds: Vec3; readonly maxBounds: Vec3 } | undefined;
    let m: RenderableEntity['transform'];

    if (entity.type === 'md2') {
      const md2Entity = entity as RenderableMd2;
      const flags = md2Entity.flags ?? 0;
      if (flags & (RF.WEAPONMODEL | RF.VIEWERMODEL | RF.FULLBRIGHT | RF.TRANSLUCENT | RF.BEAM)) continue;
      if ((md2Entity.alpha ?? 1) < 0.8) continue;
      frame = md2Entity.model.frames[md2Entity.blend.frame0] ?? md2Entity.model.frames[0];
      m = md2Entity.transform;
    } else if (entity.type === 'md3') {
      const md3Entity = entity as RenderableMd3;
      const flags = md3Entity.flags ?? 0;
      if (md3Entity.isViewModel || (flags & (RF.WEAPONMODEL | RF.VIEWERMODEL | RF.FULLBRIGHT | RF.TRANSLUCENT | RF.BEAM))) continue;
      if ((md3Entity.alpha ?? 1) < 0.8) continue;
      const frames = md3Entity.model.frames;
      if (!frames.length) continue;
      frame = frames[md3Entity.blend.frame0 % frames.length] ?? frames[0];
      m = md3Entity.transform;
    } else {
      continue;
    }
    if (!frame) continue;

    const scale = Math.hypot(m[0] ?? 1, m[1] ?? 0, m[2] ?? 0) || 1;
    const halfX = Math.max(Math.abs(frame.maxBounds.x), Math.abs(frame.minBounds.x));
    const halfY = Math.max(Math.abs(frame.maxBounds.y), Math.abs(frame.minBounds.y));
    const rawRadius = Math.max(halfX, halfY) * scale;
    if (rawRadius < 6) continue;

    const radius = Math.max(10, Math.min(28, rawRadius * 0.95));
    const feetZ = (m[14] ?? 0) + frame.minBounds.z * scale;
    const origin: Vec3 = { x: m[12] ?? 0, y: m[13] ?? 0, z: feetZ + 12 };
    const hit = findEntityFloor(map, origin, 84);
    if (!hit) continue;

    const t = Math.max(0, 1 - Math.max(0, hit.drop) / 84);
    const alpha = 0.42 * t * t;
    if (alpha <= 0.01) continue;

    const n = hit.normal;
    // Build orthonormal tangent basis on the floor plane
    const refX = Math.abs(n.x) < 0.9 ? 1 : 0;
    const refY = Math.abs(n.x) < 0.9 ? 0 : 1;
    const txRaw = refY * n.z;
    const tyRaw = -refX * n.z;
    const tzRaw = refX * n.y - refY * n.x;
    const tLen = Math.hypot(txRaw, tyRaw, tzRaw) || 1;
    const tx = txRaw / tLen;
    const ty = tyRaw / tLen;
    const tz = tzRaw / tLen;
    const bx = n.y * tz - n.z * ty;
    const by = n.z * tx - n.x * tz;
    const bz = n.x * ty - n.y * tx;

    const cx = hit.x + n.x * 0.8;
    const cy = hit.y + n.y * 0.8;
    const cz = hit.z + n.z * 0.8;

    const corner = (u: number, v: number) => [
      cx + (tx * u + bx * v) * radius,
      cy + (ty * u + by * v) * radius,
      cz + (tz * u + bz * v) * radius,
      u,
      v,
      alpha,
    ];
    const p00 = corner(-1, -1);
    const p10 = corner(1, -1);
    const p11 = corner(1, 1);
    const p01 = corner(-1, 1);
    out.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
    emitted++;
  }

  return new Float32Array(out);
}

const CONTACT_SHADOW_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in float a_alpha;
uniform mat4 u_viewProjection;
out vec2 v_uv;
out float v_alpha;
void main() {
  v_uv = a_uv;
  v_alpha = a_alpha;
  gl_Position = u_viewProjection * vec4(a_position, 1.0);
}`;

const CONTACT_SHADOW_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
in float v_alpha;
out vec4 o_color;
void main() {
  float r2 = dot(v_uv, v_uv);
  if (r2 >= 1.0) discard;
  float f = 1.0 - r2;
  o_color = vec4(0.0, 0.0, 0.0, f * f * v_alpha);
}`;

/** Batched WebGL2 renderer for soft elliptical entity contact shadows (1 draw call). */
export class ContactShadowRenderer {
  private readonly program: ShaderProgram;
  private readonly vao: VertexArray;
  private readonly vbo: VertexBuffer;
  private readonly uniformVp: WebGLUniformLocation | null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = ShaderProgram.create(
      gl,
      { vertex: CONTACT_SHADOW_VS, fragment: CONTACT_SHADOW_FS },
      { a_position: 0, a_uv: 1, a_alpha: 2 },
    );
    this.uniformVp = this.program.getUniformLocation('u_viewProjection');
    this.vao = new VertexArray(gl);
    this.vbo = new VertexBuffer(gl, gl.DYNAMIC_DRAW);
    const stride = FLOATS_PER_VERTEX * 4;
    this.vao.configureAttributes(
      [
        { index: 0, size: 3, type: gl.FLOAT, stride, offset: 0 },
        { index: 1, size: 2, type: gl.FLOAT, stride, offset: 12 },
        { index: 2, size: 1, type: gl.FLOAT, stride, offset: 20 },
      ],
      this.vbo,
    );
  }

  render(viewProjection: Float32Array, map: BspMap | undefined, entities: readonly RenderableEntity[]): number {
    const verts = buildContactShadowVertices(map, entities);
    const vertCount = verts.length / FLOATS_PER_VERTEX;
    if (vertCount < VERTS_PER_QUAD) return 0;

    const gl = this.gl;
    const hadBlend = gl.isEnabled(gl.BLEND);
    const hadCull = gl.isEnabled(gl.CULL_FACE);
    const hadDepthTest = gl.isEnabled(gl.DEPTH_TEST);
    const hadOffset = gl.isEnabled(gl.POLYGON_OFFSET_FILL);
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
      gl.polygonOffset(-1, -2);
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

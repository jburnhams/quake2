import {
  type Winding,
  type Vec3,
  createWinding,
  windingPlane,
  crossVec3,
  dotVec3,
  subtractVec3,
  copyVec3,
  copyWinding,
  distance,
  removeColinearPoints,
  MASK_OPAQUE,
  hasAnyContents,
  splitWinding,
  SIDE_FRONT,
  SIDE_BACK,
  SIDE_ON,
  windingOnPlaneSide,
  normalizeVec3
} from '@quake2ts/shared';
import type { BspTexInfo } from '../types/bsp.js';
import type { CompileFace, CompilePlane, MapBrush } from '../types/compile.js';
import { type TreeElement, type TreeNode, type TreeLeaf, isLeaf } from './tree.js';

/**
 * Extract renderable faces from BSP tree
 */
export function extractFaces(
  tree: TreeElement,
  planes: CompilePlane[]
): CompileFace[] {
  const faces: CompileFace[] = [];
  const uniqueBrushes = new Set<MapBrush>();

  // 1. Collect all unique MapBrushes from the tree leaves
  collectBrushes(tree, uniqueBrushes);

  // 2. For each brush side, clip against tree to find visible fragments
  for (const brush of uniqueBrushes) {
    for (const side of brush.sides) {
      if (!side.winding || !side.visible) continue;

      // Filter this winding into the tree
      const fragments = filterFaceIntoTree(side.winding, tree, planes);

      for (const w of fragments) {
        faces.push({
          planeNum: side.planeNum,
          texInfo: side.texInfo,
          winding: w,
          contents: brush.contents,
          original: side,
          next: null
        });
      }
    }
  }

  return faces;
}

function collectBrushes(root: TreeElement, result: Set<MapBrush>) {
  const stack: TreeElement[] = [root];

  while (stack.length > 0) {
    const node = stack.pop()!;

    if (isLeaf(node)) {
      for (const b of node.brushes) {
        if (b.original) {
          result.add(b.original);
        }
      }
    } else {
      stack.push(node.children[0]);
      stack.push(node.children[1]);
    }
  }
}

function filterFaceIntoTree(
  w: Winding,
  node: TreeElement,
  planes: CompilePlane[]
): Winding[] {
  if (isLeaf(node)) {
    // Reached a leaf. Check if it's "transparent" (e.g. air, water)
    // If NOT opaque, then the face is visible (bordering void/water).
    if (!hasAnyContents(node.contents, MASK_OPAQUE)) {
      return [copyWinding(w)];
    }
    // Solid/Opaque leaf -> face is hidden
    return [];
  }

  // Node
  const plane = planes[node.planeNum];
  const side = windingOnPlaneSide(w, plane.normal, plane.dist);

  if (side === SIDE_FRONT) {
    return filterFaceIntoTree(w, node.children[0], planes);
  } else if (side === SIDE_BACK) {
    return filterFaceIntoTree(w, node.children[1], planes);
  } else if (side === SIDE_ON) {
    // Face is coplanar with split plane.
    // Check alignment to decide which side to traverse.
    const wp = windingPlane(w);
    const dot = dotVec3(wp.normal, plane.normal);

    if (dot > 0) {
      // Aligned. Front of face is Node Front.
      return filterFaceIntoTree(w, node.children[0], planes);
    } else {
      // Opposed. Front of face is Node Back.
      return filterFaceIntoTree(w, node.children[1], planes);
    }
  } else {
    // SIDE_CROSS -> Split
    const split = splitWinding(w, plane.normal, plane.dist);
    let result: Winding[] = [];
    if (split.front) {
      result = result.concat(filterFaceIntoTree(split.front, node.children[0], planes));
    }
    if (split.back) {
      result = result.concat(filterFaceIntoTree(split.back, node.children[1], planes));
    }
    return result;
  }
}

/**
 * Assign faces to nodes for front-to-back rendering
 */
export function assignFacesToNodes(
  faces: CompileFace[],
  tree: TreeElement,
  planes: CompilePlane[]
): Map<TreeNode, CompileFace[]> {
  const map = new Map<TreeNode, CompileFace[]>();

  for (const face of faces) {
    assignFace(face, tree, planes, map);
  }

  return map;
}

function assignFace(
  face: CompileFace,
  node: TreeElement,
  planes: CompilePlane[],
  map: Map<TreeNode, CompileFace[]>
) {
  if (isLeaf(node)) {
    return;
  }

  const plane = planes[node.planeNum];
  const side = windingOnPlaneSide(face.winding, plane.normal, plane.dist);

  if (side === SIDE_ON) {
    // Found the node!
    if (!map.has(node)) {
      map.set(node, []);
    }
    map.get(node)!.push(face);
  } else if (side === SIDE_FRONT) {
    assignFace(face, node.children[0], planes, map);
  } else if (side === SIDE_BACK) {
    assignFace(face, node.children[1], planes, map);
  } else {
    // Split
    const split = splitWinding(face.winding, plane.normal, plane.dist);
    if (split.front) {
      const fFront = { ...face, winding: split.front };
      assignFace(fFront, node.children[0], planes, map);
    }
    if (split.back) {
      const fBack = { ...face, winding: split.back };
      assignFace(fBack, node.children[1], planes, map);
    }
  }
}

/**
 * Merges adjacent coplanar faces with same texture and contents.
 *
 * @param faces The list of faces to merge.
 * @returns A new list of merged faces.
 */
export function mergeCoplanarFaces(faces: CompileFace[]): CompileFace[] {
  if (faces.length < 2) return faces;

  // Group faces by properties (plane, texture, contents)
  // Key: planeNum_texInfo_contents
  const groups = new Map<string, CompileFace[]>();

  for (const face of faces) {
    const key = `${face.planeNum}_${face.texInfo}_${face.contents}`;
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key)!.push(face);
  }

  const mergedFaces: CompileFace[] = [];

  for (const group of groups.values()) {
    if (group.length === 1) {
      mergedFaces.push(group[0]);
      continue;
    }

    // Iteratively try to merge faces in this group
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < group.length; i++) {
        if (group[i].merged) continue;

        for (let j = i + 1; j < group.length; j++) {
          if (group[j].merged) continue;

          const f1 = group[i];
          const f2 = group[j];

          const plane = windingPlane(f1.winding);

          const newWinding = tryMergeWinding(f1.winding, f2.winding, plane.normal);

          if (newWinding) {
            // Success! Replace f1 with new face, mark f2 as merged
            group[i] = {
              ...f1,
              winding: newWinding,
              merged: false
            };
            group[j].merged = true;
            changed = true;
            break;
          }
        }
        if (changed) break;
      }

      if (changed) {
        // Remove merged faces from active set
        const active: CompileFace[] = [];
        for (const f of group) {
            if (!f.merged) active.push(f);
        }
        group.length = 0;
        for (const f of active) group.push(f);
      }
    }

    for (const face of group) {
      if (!face.merged) {
        mergedFaces.push(face);
      }
    }
  }

  return mergedFaces;
}

/**
 * Tries to merge two windings.
 * Returns the merged winding if they share an edge and the result is convex.
 * Returns null otherwise.
 */
export function tryMergeWinding(
  w1: Winding,
  w2: Winding,
  normal: Vec3
): Winding | null {
  let start1 = -1; // Index of start of shared edge in w1 (p1)
  let start2 = -1; // Index of start of shared edge in w2 (p2)

  // Find shared edge (p1->p2 in w1 matches p2->p1 in w2)
  for (let i = 0; i < w1.numPoints; i++) {
    const p1 = w1.points[i];
    const p2 = w1.points[(i + 1) % w1.numPoints];

    for (let j = 0; j < w2.numPoints; j++) {
      const p3 = w2.points[j];
      const p4 = w2.points[(j + 1) % w2.numPoints];

      // Check if edge (p1, p2) == (p4, p3) (reversed)
      if (pointsMatch(p1, p4) && pointsMatch(p2, p3)) {
        start1 = i;
        start2 = j;
        break;
      }
    }
    if (start1 !== -1) break;
  }

  if (start1 === -1) {
    return null; // No shared edge
  }

  // Construct new point list
  const newPoints: Vec3[] = [];

  // 1. Add points from w1, starting AFTER the shared edge (p2), going around to p1
  // Indices: (start1 + 1) ... start1
  const p2_idx = (start1 + 1) % w1.numPoints;
  for (let k = 0; k < w1.numPoints; k++) {
    newPoints.push(copyVec3(w1.points[(p2_idx + k) % w1.numPoints]));
  }
  // List starts with p2 (B), ends with p1 (A).

  // 2. Add points from w2, EXCLUDING the shared edge points (p1 and p2)
  // Shared edge in w2 is p2(start2) -> p1(start2+1).
  // We want points starting AFTER p1, going around to BEFORE p2.
  // Indices: (start2 + 2) ... (start2 - 1)
  const w2_start_idx = (start2 + 2) % w2.numPoints;
  const w2_count = w2.numPoints - 2;

  for (let k = 0; k < w2_count; k++) {
    newPoints.push(copyVec3(w2.points[(w2_start_idx + k) % w2.numPoints]));
  }

  // Check convexity before creating winding
  // Use a temporary winding or just check points
  // Wait, isConvex expects points, but removeColinearPoints expects winding.
  // We should simplify first? No, simplify removes collinear points which helps convexity check (avoids false concavity on straight lines).
  // But standard convexity check handles collinear (dot product ~0).

  // Create temporary winding
  const tempW = createWinding(newPoints.length);
  tempW.points = newPoints;

  // Simplify
  const simplifiedW = removeColinearPoints(tempW);

  if (!isConvex(simplifiedW.points, normal)) {
    return null;
  }

  return simplifiedW;
}

function pointsMatch(p1: Vec3, p2: Vec3): boolean {
  return distance(p1, p2) < 0.01;
}

function isConvex(points: Vec3[], normal: Vec3): boolean {
  if (points.length < 3) return false;

  for (let i = 0; i < points.length; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % points.length];
    const p2 = points[(i + 2) % points.length];

    const e1 = subtractVec3(p1, p0);
    const e2 = subtractVec3(p2, p1);

    const c = crossVec3(e2, e1); // Quake CW: e2 x e1 points IN (opposite to normal) ?

    // In Quake coordinates (Z up):
    // Standard winding is CW?
    // Let's rely on standard: if dot product with normal is negative, it's a reflex angle (concave).
    // Actually, strictly speaking for CW winding, (p1-p0)x(p2-p0) aligns with normal?
    // Shared windingPlane uses (p2-p0) x (p1-p0).
    // So (p2-p1) x (p1-p0) -> e2 x e1.
    // This should align with normal.
    // So dot > 0 is convex.

    const dot = dotVec3(c, normal);

    // Allow small negative for epsilon errors
    if (dot < -0.01) return false;
  }

  return true;
}

/**
 * Fixes T-Junctions by ensuring all faces sharing an edge also share the vertices on that edge.
 * If a vertex from one face lies on the edge of another face, split the edge to include it.
 *
 * @param faces The list of faces to process.
 * @param epsilon Tolerance for vertex colinearity checking.
 * @returns The modified list of faces (faces are modified in-place, but returned for chaining).
 */
export function fixTJunctions(
  faces: CompileFace[],
  epsilon: number = 0.1
): CompileFace[] {
  const epsSq = epsilon * epsilon;
  let anyChanged = true;

  while (anyChanged) {
    anyChanged = false;

    // Gather all winding vertices sorted by X for fast spatial range queries
    const verts: { x: number; y: number; z: number; faceIdx: number }[] = [];
    for (let fIdx = 0; fIdx < faces.length; fIdx++) {
      const w = faces[fIdx].winding;
      if (!w) continue;
      for (let i = 0; i < w.numPoints; i++) {
        const p = w.points[i];
        verts.push({ x: p.x, y: p.y, z: p.z, faceIdx: fIdx });
      }
    }
    verts.sort((a, b) => a.x - b.x);
    const nVerts = verts.length;

    for (let fIdx = 0; fIdx < faces.length; fIdx++) {
      const face = faces[fIdx];
      if (!face.winding) continue;

      const w = face.winding;
      const newPoints: Vec3[] = [];
      let faceChanged = false;

      for (let i = 0; i < w.numPoints; i++) {
        const p1 = w.points[i];
        const p2 = w.points[(i + 1) % w.numPoints];

        newPoints.push({ x: p1.x, y: p1.y, z: p1.z });

        const ex = p2.x - p1.x;
        const ey = p2.y - p1.y;
        const ez = p2.z - p1.z;
        const edgeLen = Math.sqrt(ex * ex + ey * ey + ez * ez);

        if (edgeLen < epsilon) continue; // Degenerate edge

        const invLen = 1 / edgeLen;
        const dx = ex * invLen;
        const dy = ey * invLen;
        const dz = ez * invLen;

        const minX = (p1.x < p2.x ? p1.x : p2.x) - epsilon;
        const maxX = (p1.x > p2.x ? p1.x : p2.x) + epsilon;
        const minY = (p1.y < p2.y ? p1.y : p2.y) - epsilon;
        const maxY = (p1.y > p2.y ? p1.y : p2.y) + epsilon;
        const minZ = (p1.z < p2.z ? p1.z : p2.z) - epsilon;
        const maxZ = (p1.z > p2.z ? p1.z : p2.z) + epsilon;
        const maxT = edgeLen - epsilon;

        // Binary search lower bound for verts[k].x >= minX
        let lo = 0;
        let hi = nVerts;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (verts[mid].x < minX) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }

        const inserts: { t: number; p: Vec3 }[] = [];

        for (let k = lo; k < nVerts; k++) {
          const v = verts[k];
          if (v.x > maxX) break;
          if (v.faceIdx === fIdx) continue;
          if (v.y < minY || v.y > maxY || v.z < minZ || v.z > maxZ) continue;

          const vx = v.x - p1.x;
          const vy = v.y - p1.y;
          const vz = v.z - p1.z;
          const t = vx * dx + vy * dy + vz * dz;

          if (t > epsilon && t < maxT) {
            const rx = vx - t * dx;
            const ry = vy - t * dy;
            const rz = vz - t * dz;
            if (rx * rx + ry * ry + rz * rz < epsSq) {
              let known = false;
              for (let m = 0; m < inserts.length; m++) {
                if (Math.abs(inserts[m].t - t) < epsilon) {
                  known = true;
                  break;
                }
              }
              if (!known) {
                inserts.push({ t, p: { x: v.x, y: v.y, z: v.z } });
              }
            }
          }
        }

        if (inserts.length > 0) {
          inserts.sort((a, b) => a.t - b.t);
          for (let m = 0; m < inserts.length; m++) {
            const ins = inserts[m].p;
            newPoints.push({ x: ins.x, y: ins.y, z: ins.z });
          }
          faceChanged = true;
        }
      }

      if (faceChanged) {
        face.winding = createWinding(newPoints.length);
        face.winding.points = newPoints;
        anyChanged = true; // Loop again to ensure no cascading T-Junctions
      }
    }
  }

  return faces;
}

const f32 = Math.fround;

function calcAxisExtents(
  w: Winding,
  vec: Vec3,
  offset: number
): { min: number; max: number; extent: number } {
  let min = Infinity;
  let max = -Infinity;
  const vx = f32(vec.x);
  const vy = f32(vec.y);
  const vz = f32(vec.z);
  const vo = f32(offset);

  for (let i = 0; i < w.numPoints; i++) {
    const p = w.points[i];
    const px = f32(p.x);
    const py = f32(p.y);
    const pz = f32(p.z);
    const val = f32(f32(f32(f32(px * vx) + f32(py * vy)) + f32(pz * vz)) + vo);
    if (val < min) min = val;
    if (val > max) max = val;
  }

  if (min === Infinity) {
    return { min: 0, max: 0, extent: 0 };
  }

  const bmin = Math.trunc(Math.floor(f32(min / 16)));
  const bmax = Math.trunc(Math.ceil(f32(max / 16)));
  return { min, max, extent: (bmax - bmin) * 16 };
}

/**
 * Subdivides faces so their lightmap texture-space extents stay within id's
 * Mod_LoadFaces / CalcSurfaceExtents 256-unit limit (matching qbsp3/faces.c:SubdivideFace).
 */
export function subdivideFaces(
  faces: CompileFace[],
  texInfos: readonly BspTexInfo[],
  maxExtent: number = 240
): CompileFace[] {
  const result: CompileFace[] = [];
  const stack: CompileFace[] = [];

  for (let i = faces.length - 1; i >= 0; i--) {
    stack.push(faces[i]);
  }

  while (stack.length > 0) {
    const face = stack.pop()!;
    const texInfo = texInfos[face.texInfo];
    if (!texInfo || !face.winding || face.winding.numPoints < 3) {
      result.push(face);
      continue;
    }

    const sExt = calcAxisExtents(face.winding, texInfo.s, texInfo.sOffset);
    const tExt = calcAxisExtents(face.winding, texInfo.t, texInfo.tOffset);
    const sSpan = sExt.max - sExt.min;
    const tSpan = tExt.max - tExt.min;
    const sExceeds = sExt.extent > 256 || sSpan > maxExtent;
    const tExceeds = tExt.extent > 256 || tSpan > maxExtent;

    if (!sExceeds && !tExceeds) {
      result.push(face);
      continue;
    }

    const splitS = sExceeds && (!tExceeds || sSpan >= tSpan);
    const vec = splitS ? texInfo.s : texInfo.t;
    const offset = splitS ? texInfo.sOffset : texInfo.tOffset;
    const ext = splitS ? sExt : tExt;
    const origSpan = splitS ? sSpan : tSpan;
    const hardLimitExceeded = ext.extent > 256;

    const len = Math.hypot(vec.x, vec.y, vec.z);
    if (len < 1e-8) {
      result.push(face);
      continue;
    }

    const normal: Vec3 = {
      x: vec.x / len,
      y: vec.y / len,
      z: vec.z / len
    };

    const shrinkEps = Math.max(1e-5, 1e-5 * len);
    const trySplit = (splitCoord: number): { front: Winding; back: Winding } | null => {
      if (splitCoord <= ext.min + shrinkEps || splitCoord >= ext.max - shrinkEps) {
        return null;
      }
      const dist = (splitCoord - offset) / len;
      const split = splitWinding(face.winding, normal, dist);
      if (!split.front || !split.back || split.front.numPoints < 3 || split.back.numPoints < 3) {
        return null;
      }
      const fExt = calcAxisExtents(split.front, vec, offset);
      const bExt = calcAxisExtents(split.back, vec, offset);
      if (
        fExt.max - fExt.min >= origSpan - shrinkEps ||
        bExt.max - bExt.min >= origSpan - shrinkEps
      ) {
        return null;
      }
      return { front: split.front, back: split.back };
    };

    let splitCoord = Math.trunc(Math.floor(f32(ext.min / 16))) * 16 + maxExtent;
    let piece = trySplit(splitCoord);
    if (!piece && hardLimitExceeded) {
      splitCoord = (ext.min + ext.max) * 0.5;
      piece = trySplit(splitCoord);
    }

    if (!piece) {
      result.push(face);
      continue;
    }

    stack.push({ ...face, winding: piece.front, next: null });
    stack.push({ ...face, winding: piece.back, next: null });
  }

  return result;
}

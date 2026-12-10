import { CONTENTS_MONSTER, CONTENTS_TRIGGER } from './contents.js';
import type { Vec3 } from '../math/vec3.js';
import { ZERO_VEC3, addVec3, scaleVec3, subtractVec3 } from '../math/vec3.js';
import { createSpatialTree, linkEntityToSpatialTree, querySpatialTree, SpatialNode } from './spatial.js';

export interface CollisionPlane {
  normal: Vec3;
  dist: number;
  type: number;
  signbits: number;
}

export interface CollisionBrushSide {
  plane: CollisionPlane;
  surfaceFlags: number;
}

export interface CollisionBrush {
  contents: number;
  sides: CollisionBrushSide[];
  checkcount?: number;
}

export interface CollisionLeaf {
  contents: number;
  cluster: number;
  area: number;
  firstLeafBrush: number;
  numLeafBrushes: number;
}

export interface CollisionNode {
  plane: CollisionPlane;
  children: [number, number];
}

export interface CollisionBmodel {
  mins: Vec3;
  maxs: Vec3;
  origin: Vec3;
  headnode: number;
}

export interface CollisionArea {
  readonly numAreaPortals: number;
  readonly firstAreaPortal: number;
}

export interface CollisionAreaPortal {
  readonly portalNumber: number;
  readonly otherArea: number;
}

export interface CollisionAreaState {
  portalOpen: Uint8Array;
  floodNum: Int32Array;
  floodValid: number;
}

export interface CollisionModel {
  planes: CollisionPlane[];
  nodes: CollisionNode[];
  leaves: CollisionLeaf[];
  brushes: CollisionBrush[];
  leafBrushes: number[];
  bmodels: CollisionBmodel[];
  visibility?: CollisionVisibility;
  areas?: readonly CollisionArea[];
  areaPortals?: readonly CollisionAreaPortal[];
  areaState?: CollisionAreaState;
}

export interface CollisionVisibilityCluster {
  pvs: Uint8Array;
  phs: Uint8Array;
}

export interface CollisionVisibility {
  numClusters: number;
  clusters: readonly CollisionVisibilityCluster[];
}

export interface CollisionLumpData {
  planes: Array<{ normal: Vec3; dist: number; type: number }>;
  nodes: Array<{ planenum: number; children: [number, number] }>;
  leaves: Array<{ contents: number; cluster: number; area: number; firstLeafBrush: number; numLeafBrushes: number }>;
  brushes: Array<{ firstSide: number; numSides: number; contents: number }>;
  brushSides: Array<{ planenum: number; surfaceFlags: number }>;
  leafBrushes: number[];
  bmodels: Array<{ mins: Vec3; maxs: Vec3; origin: Vec3; headnode: number }>;
  visibility?: CollisionVisibility;
  areas?: readonly CollisionArea[];
  areaPortals?: readonly CollisionAreaPortal[];
}

export interface TraceResult {
  fraction: number;
  plane: CollisionPlane | null;
  contents: number;
  surfaceFlags: number;
  startsolid: boolean;
  allsolid: boolean;
}

export interface CollisionTraceResult {
  fraction: number;
  endpos: Vec3;
  plane: CollisionPlane | null;
  planeNormal?: Vec3;
  contents?: number;
  surfaceFlags?: number;
  startsolid: boolean;
  allsolid: boolean;
}

export enum PlaneSide {
  FRONT = 1,
  BACK = 2,
  CROSS = 3,
}

export interface TraceDebugInfo {
  nodesTraversed: number;
  leafsReached: number;
  brushesTested: number;
}

export let traceDebugInfo: TraceDebugInfo | null = null;

export function enableTraceDebug(): void {
  traceDebugInfo = { nodesTraversed: 0, leafsReached: 0, brushesTested: 0 };
  // console.log('DEBUG: Trace debug enabled');
}

export function disableTraceDebug(): void {
  traceDebugInfo = null;
}

export const DIST_EPSILON = 0.03125;

const MAX_CHECKCOUNT = Number.MAX_SAFE_INTEGER - 1;
let globalBrushCheckCount = 1;

export function buildCollisionModel(lumps: CollisionLumpData): CollisionModel {
  const planes: CollisionPlane[] = lumps.planes.map((plane) => ({
    ...plane,
    signbits: computePlaneSignBits(plane.normal),
  }));

  const nodes: CollisionNode[] = lumps.nodes.map((node) => ({
    plane: planes[node.planenum],
    children: node.children,
  }));

  const brushes: CollisionBrush[] = lumps.brushes.map((brush) => {
    const sides = lumps.brushSides.slice(brush.firstSide, brush.firstSide + brush.numSides).map((side) => ({
      plane: planes[side.planenum],
      surfaceFlags: side.surfaceFlags,
    }));

    return {
      contents: brush.contents,
      sides,
      checkcount: 0,
    };
  });

  const leaves: CollisionLeaf[] = lumps.leaves.map((leaf) => ({
    contents: leaf.contents,
    cluster: leaf.cluster,
    area: leaf.area,
    firstLeafBrush: leaf.firstLeafBrush,
    numLeafBrushes: leaf.numLeafBrushes,
  }));

  const bmodels: CollisionBmodel[] = lumps.bmodels.map((model) => ({
    mins: model.mins,
    maxs: model.maxs,
    origin: model.origin,
    headnode: model.headnode,
  }));

  const model: CollisionModel = {
    planes,
    nodes,
    leaves,
    brushes,
    leafBrushes: lumps.leafBrushes,
    bmodels,
    visibility: lumps.visibility,
    areas: lumps.areas,
    areaPortals: lumps.areaPortals,
  };
  if (lumps.areas && lumps.areas.length > 0 && lumps.areaPortals) {
    let maxPortal = 0;
    for (const p of lumps.areaPortals) {
      if (p.portalNumber > maxPortal) maxPortal = p.portalNumber;
    }
    model.areaState = {
      portalOpen: new Uint8Array(Math.max(maxPortal + 1, 1024)),
      floodNum: new Int32Array(lumps.areas.length),
      floodValid: 0,
    };
    floodAreaConnections(model);
  }
  return model;
}

export function computePlaneSignBits(normal: Vec3): number {
  let bits = 0;
  if (normal.x < 0) bits |= 1;
  if (normal.y < 0) bits |= 2;
  if (normal.z < 0) bits |= 4;
  return bits;
}

export function planeDistanceToPoint(plane: CollisionPlane, point: Vec3): number {
  return plane.normal.x * point.x + plane.normal.y * point.y + plane.normal.z * point.z - plane.dist;
}

export function pointOnPlaneSide(plane: CollisionPlane, point: Vec3, epsilon = 0): PlaneSide.FRONT | PlaneSide.BACK | PlaneSide.CROSS {
  const dist = planeDistanceToPoint(plane, point);
  if (dist > epsilon) {
    return PlaneSide.FRONT;
  }
  if (dist < -epsilon) {
    return PlaneSide.BACK;
  }
  return PlaneSide.CROSS;
}

export function boxOnPlaneSide(mins: Vec3, maxs: Vec3, plane: CollisionPlane, epsilon = 0): PlaneSide {
  let dist1: number;
  let dist2: number;

  switch (plane.signbits) {
    case 0:
      dist1 = plane.normal.x * maxs.x + plane.normal.y * maxs.y + plane.normal.z * maxs.z;
      dist2 = plane.normal.x * mins.x + plane.normal.y * mins.y + plane.normal.z * mins.z;
      break;
    case 1:
      dist1 = plane.normal.x * mins.x + plane.normal.y * maxs.y + plane.normal.z * maxs.z;
      dist2 = plane.normal.x * maxs.x + plane.normal.y * mins.y + plane.normal.z * mins.z;
      break;
    case 2:
      dist1 = plane.normal.x * maxs.x + plane.normal.y * mins.y + plane.normal.z * maxs.z;
      dist2 = plane.normal.x * mins.x + plane.normal.y * maxs.y + plane.normal.z * mins.z;
      break;
    case 3:
      dist1 = plane.normal.x * mins.x + plane.normal.y * mins.y + plane.normal.z * maxs.z;
      dist2 = plane.normal.x * maxs.x + plane.normal.y * maxs.y + plane.normal.z * mins.z;
      break;
    case 4:
      dist1 = plane.normal.x * maxs.x + plane.normal.y * maxs.y + plane.normal.z * mins.z;
      dist2 = plane.normal.x * mins.x + plane.normal.y * mins.y + plane.normal.z * maxs.z;
      break;
    case 5:
      dist1 = plane.normal.x * mins.x + plane.normal.y * maxs.y + plane.normal.z * mins.z;
      dist2 = plane.normal.x * maxs.x + plane.normal.y * mins.y + plane.normal.z * maxs.z;
      break;
    case 6:
      dist1 = plane.normal.x * maxs.x + plane.normal.y * mins.y + plane.normal.z * mins.z;
      dist2 = plane.normal.x * mins.x + plane.normal.y * maxs.y + plane.normal.z * maxs.z;
      break;
    default:
      dist1 = plane.normal.x * mins.x + plane.normal.y * mins.y + plane.normal.z * mins.z;
      dist2 = plane.normal.x * maxs.x + plane.normal.y * maxs.y + plane.normal.z * maxs.z;
      break;
  }

  let sides = 0;
  if (dist1 - plane.dist >= -epsilon) sides = PlaneSide.FRONT;
  if (dist2 - plane.dist <= epsilon) sides |= PlaneSide.BACK;
  return sides as PlaneSide;
}

export function pointInsideBrush(point: Vec3, brush: CollisionBrush, epsilon = DIST_EPSILON): boolean {
  for (const side of brush.sides) {
    const dist = planeDistanceToPoint(side.plane, point);
    if (dist > epsilon) {
      return false;
    }
  }
  return true;
}

export interface BoxBrushTestResult {
  startsolid: boolean;
  allsolid: boolean;
  contents: number;
}

export function testBoxInBrush(origin: Vec3, mins: Vec3, maxs: Vec3, brush: CollisionBrush): BoxBrushTestResult {
  // In the C's 32-bit floats (CM_TestBoxInBrush): a box resting exactly on a sloped face is inside
  // or not by the float rounding of these sums, and pmove's PM_GoodPosition turns on it.
  const f = Math.fround;
  for (const side of brush.sides) {
    const n = side.plane.normal;
    const ox = n.x < 0 ? maxs.x : mins.x;
    const oy = n.y < 0 ? maxs.y : mins.y;
    const oz = n.z < 0 ? maxs.z : mins.z;
    const offset = f(f(f(ox * n.x) + f(oy * n.y)) + f(oz * n.z));

    const dist = f(side.plane.dist - offset);
    const d1 = f(f(f(f(origin.x * n.x) + f(origin.y * n.y)) + f(origin.z * n.z)) - dist);

    if (d1 > 0) {
      return { startsolid: false, allsolid: false, contents: 0 };
    }
  }

  return { startsolid: true, allsolid: true, contents: brush.contents };
}

export interface ClipBoxParams {
  start: Vec3;
  end: Vec3;
  mins: Vec3;
  maxs: Vec3;
  brush: CollisionBrush;
  trace: TraceResult;
}

/**
 * Clips a movement box against a brush using the Liang-Barsky algorithm.
 *
 * This function determines if and where the swept box (from start to end) intersects the brush.
 * It works by clipping the movement line segment against the infinite planes defined by the brush sides.
 *
 * Algorithm Overview (Liang-Barsky):
 * The movement is treated as a parameterized line P(t) = Start + t * (End - Start), for t in [0, 1].
 * We maintain an interval [enterfrac, leavefrac] (initially [-1, 1]) representing the portion of the
 * line that is potentially inside the brush.
 * For each plane:
 * 1. We determine the distance of Start (d1) and End (d2) from the plane.
 *    - For box traces, planes are expanded by the box extents, effectively treating the box as a point.
 * 2. If both points are in front (outside), the line is outside the brush.
 * 3. If the line crosses the plane:
 *    - If entering (d1 > d2), we update `enterfrac` (max of entry times).
 *    - If leaving (d1 < d2), we update `leavefrac` (min of exit times).
 * 4. If at any point enterfrac > leavefrac, the line misses the brush.
 *
 * @see CM_ClipBoxToBrush in qcommon/cm_trace.c:145-220
 *
 * @param params ClipBoxParams containing start/end vectors, box mins/maxs, target brush, and trace result to update.
 */
export function clipBoxToBrush({ start, end, mins, maxs, brush, trace }: ClipBoxParams): void {
  clipBoxToBrushRaw(start, end, mins, maxs, brush, trace, isPointBounds(mins, maxs));
}

function clipBoxToBrushRaw(
  start: Vec3,
  end: Vec3,
  mins: Vec3,
  maxs: Vec3,
  brush: CollisionBrush,
  trace: TraceResult,
  isPoint: boolean,
): void {
  const sides = brush.sides;
  const sideCount = sides.length;
  if (sideCount === 0) return;

  // enterfrac: The fraction of movement where the box FIRST fully enters the brush volume (intersection start).
  // leavefrac: The fraction of movement where the box STARTS to leave the brush volume (intersection end).
  // Initialized to -1 and 1 to cover the full potential range + buffers.
  let enterfrac = -1;
  let leavefrac = 1;
  let clipplane: CollisionPlane | null = null;
  let leadside: CollisionBrushSide | null = null;

  let getout = false; // True if the end point is outside at least one plane (not trapped in brush)
  let startout = false; // True if the start point is outside at least one plane (not starting stuck)

  // The arithmetic is cmodel.c's, in 32-bit floats (Math.fround after each operation, as SSE
  // does), because the answer turns on exact ties: a start inside the DIST_EPSILON band that
  // moves along a wall gives f = -1 exactly in floats (no hit) and -0.99996 in doubles (a hit
  // at fraction 0), which stopped a player sliding along a wall (oracle/tests/pmove).
  const F = Math.fround;
  const sx = F(start.x);
  const sy = F(start.y);
  const sz = F(start.z);
  const ex = F(end.x);
  const ey = F(end.y);
  const ez = F(end.z);
  const minX = F(mins.x);
  const minY = F(mins.y);
  const minZ = F(mins.z);
  const maxX = F(maxs.x);
  const maxY = F(maxs.y);
  const maxZ = F(maxs.z);

  for (let i = 0; i < sideCount; i += 1) {
    const side = sides[i]!;
    const plane = side.plane;
    const n = plane.normal;
    const nx = n.x;
    const ny = n.y;
    const nz = n.z;
    let dist = plane.dist;

    // Expand the plane by the box extents to perform a point-plane test.
    // This reduces the AABB sweep vs convex brush problem to a line segment vs expanded planes problem.
    if (!isPoint) {
      const ox = nx < 0 ? maxX : minX;
      const oy = ny < 0 ? maxY : minY;
      const oz = nz < 0 ? maxZ : minZ;
      dist = F(dist - F(F(F(ox * nx) + F(oy * ny)) + F(oz * nz)));
    }

    // d1: Distance of start point from the (expanded) plane. Positive = in front (outside).
    // d2: Distance of end point from the (expanded) plane.
    const d1 = F(F(F(F(sx * nx) + F(sy * ny)) + F(sz * nz)) - dist);
    const d2 = F(F(F(F(ex * nx) + F(ey * ny)) + F(ez * nz)) - dist);

    if (d2 > 0) getout = true;
    if (d1 > 0) startout = true;

    // Entirely in front of this plane (or moving away from it): outside the convex brush.
    if (d1 > 0 && d2 >= d1) {
      return;
    }

    // Entirely behind this plane: does not narrow the interval.
    if (d1 <= 0 && d2 <= 0) {
      continue;
    }

    // Crosses the plane. DIST_EPSILON stops the box short of it on the way in and lets it
    // go past on the way out.
    if (d1 > d2) {
      const f = F((d1 - DIST_EPSILON) / F(d1 - d2)); // DIST_EPSILON is a double literal
      if (f > enterfrac) {
        enterfrac = f;
        clipplane = plane;
        leadside = side;
      }
    } else {
      const f = F((d1 + DIST_EPSILON) / F(d1 - d2));
      if (f < leavefrac) leavefrac = f;
    }
  }

  // If we never started outside any plane, we started inside the brush.
  if (!startout) {
    trace.startsolid = true;
    // If we also never got out of any plane (meaning we stayed behind all planes),
    // then the entire movement is inside the brush (allsolid).
    if (!getout) {
      trace.allsolid = true;
    }
    // cmodel.c leaves the fraction alone here; only CM_TestBoxInBrush zeroes it.
    return;
  }

  // If the entry fraction is less than the exit fraction, we have a valid intersection interval.
  if (enterfrac < leavefrac && enterfrac > -1 && enterfrac < trace.fraction) {
    if (enterfrac < 0) enterfrac = 0;
    trace.fraction = enterfrac;
    trace.plane = clipplane;
    trace.contents = brush.contents;
    trace.surfaceFlags = leadside?.surfaceFlags ?? 0;
  }
}

export function createDefaultTrace(): TraceResult {
  return {
    fraction: 1,
    plane: null,
    contents: 0,
    surfaceFlags: 0,
    startsolid: false,
    allsolid: false,
  };
}

function findLeafIndex(point: Vec3, model: CollisionModel, headnode: number): number {
  let nodeIndex = headnode;

  while (nodeIndex >= 0) {
    const node = model.nodes[nodeIndex];
    const dist = planeDistanceToPoint(node.plane, point);
    nodeIndex = dist >= 0 ? node.children[0] : node.children[1];
  }

  return -1 - nodeIndex;
}

function nextBrushCheckCount(): number {
  const count = globalBrushCheckCount;
  globalBrushCheckCount += 1;
  if (globalBrushCheckCount >= MAX_CHECKCOUNT) {
    globalBrushCheckCount = 1;
  }
  return count;
}

function isPointBounds(mins: Vec3, maxs: Vec3): boolean {
  return mins.x === 0 && mins.y === 0 && mins.z === 0 && maxs.x === 0 && maxs.y === 0 && maxs.z === 0;
}

function lerpPoint(start: Vec3, end: Vec3, t: number): Vec3 {
  return addVec3(start, scaleVec3(subtractVec3(end, start), t));
}

function finalizeTrace(trace: TraceResult, start: Vec3, end: Vec3): CollisionTraceResult {
  // CM_BoxTrace: endpos is the end point when nothing was hit, else start + fraction * (end - start).
  // The fraction is not clamped for allsolid; callers check allsolid/startsolid themselves.
  const endpos = trace.fraction === 1 ? { x: end.x, y: end.y, z: end.z } : lerpPointF(start, end, trace.fraction);

  return {
    fraction: trace.fraction,
    endpos,
    plane: trace.plane,
    planeNormal: trace.plane?.normal,
    contents: trace.contents,
    surfaceFlags: trace.surfaceFlags,
    startsolid: trace.startsolid,
    allsolid: trace.allsolid,
  };
}

function clusterForPoint(point: Vec3, model: CollisionModel, headnode: number): number {
  const leafIndex = findLeafIndex(point, model, headnode);
  return model.leaves[leafIndex]?.cluster ?? -1;
}

function clusterVisible(
  visibility: CollisionVisibility,
  from: number,
  to: number,
  usePhs: boolean,
): boolean {
  if (!visibility || visibility.numClusters === 0) return true;
  if (from < 0 || to < 0) return false;
  if (from >= visibility.clusters.length || to >= visibility.numClusters) return false;

  const cluster = visibility.clusters[from];
  const set = usePhs ? cluster.phs : cluster.pvs;
  const byte = set[to >> 3];
  if (byte === undefined) return false;

  return (byte & (1 << (to & 7))) !== 0;
}

interface HullTraceState {
  readonly model: CollisionModel;
  readonly traceStart: Vec3;
  readonly traceEnd: Vec3;
  readonly mins: Vec3;
  readonly maxs: Vec3;
  readonly contentMask: number;
  readonly trace: TraceResult;
  readonly brushCheckCount: number;
  readonly isPoint: boolean;
  /** Per-axis half-size of the box, the larger of -mins and maxs (trace_extents in cmodel.c). */
  readonly extents: Vec3;
}

/** CM_TraceToLeaf: clips the swept box against every brush in one leaf. */
function traceToLeaf(state: HullTraceState, leafIndex: number): void {
  const { model, trace, contentMask, brushCheckCount } = state;
  const leaf = model.leaves[leafIndex];
  // cmodel.c also skips the leaf when (leaf.contents & mask) is 0. On compiled maps that never
  // changes the answer (checked by the oracle on demo1), and hand-built test models leave leaf
  // contents at 0, so the check is left out here and in testInLeaf.

  const end = leaf.firstLeafBrush + leaf.numLeafBrushes;
  for (let i = leaf.firstLeafBrush; i < end; i += 1) {
    const brush = model.brushes[model.leafBrushes[i]];
    if (brush.checkcount === brushCheckCount) continue; // already checked in another leaf
    brush.checkcount = brushCheckCount;
    if ((brush.contents & contentMask) === 0) continue;

    if (traceDebugInfo) traceDebugInfo.brushesTested++;
    clipBoxToBrushRaw(state.traceStart, state.traceEnd, state.mins, state.maxs, brush, trace, state.isPoint);
    if (trace.fraction === 0) return;
  }
}

/** CM_TestInLeaf: position test of the box against every brush in one leaf. */
function testInLeaf(state: HullTraceState, leafIndex: number): void {
  const { model, trace, contentMask, brushCheckCount } = state;
  const leaf = model.leaves[leafIndex];

  const end = leaf.firstLeafBrush + leaf.numLeafBrushes;
  for (let i = leaf.firstLeafBrush; i < end; i += 1) {
    const brush = model.brushes[model.leafBrushes[i]];
    if (brush.checkcount === brushCheckCount) continue;
    brush.checkcount = brushCheckCount;
    if ((brush.contents & contentMask) === 0) continue;
    if (brush.sides.length === 0) continue;

    const result = testBoxInBrush(state.traceStart, state.mins, state.maxs, brush);
    if (result.startsolid) {
      trace.startsolid = true;
      trace.allsolid = true;
      trace.fraction = 0;
      trace.contents = brush.contents;
      return;
    }
  }
}

/**
 * BOX_ON_PLANE_SIDE from q_shared.h: 1 = in front, 2 = behind, 3 = crossing.
 * Kept separate from boxOnPlaneSide because cmodel.c's comparisons are strict in one direction.
 */
function boxOnPlaneSideC(mins: Vec3, maxs: Vec3, plane: CollisionPlane): number {
  if (plane.type < 3) {
    const lo = plane.type === 0 ? mins.x : plane.type === 1 ? mins.y : mins.z;
    const hi = plane.type === 0 ? maxs.x : plane.type === 1 ? maxs.y : maxs.z;
    if (plane.dist <= lo) return 1;
    if (plane.dist >= hi) return 2;
    return 3;
  }
  const n = plane.normal;
  const dist1 = n.x * (n.x < 0 ? mins.x : maxs.x) + n.y * (n.y < 0 ? mins.y : maxs.y) + n.z * (n.z < 0 ? mins.z : maxs.z);
  const dist2 = n.x * (n.x < 0 ? maxs.x : mins.x) + n.y * (n.y < 0 ? maxs.y : mins.y) + n.z * (n.z < 0 ? maxs.z : mins.z);
  let sides = 0;
  if (dist1 >= plane.dist) sides = 1;
  if (dist2 < plane.dist) sides |= 2;
  return sides;
}

/** CM_BoxLeafnums_headnode: every leaf the box touches, below headnode. */
export function boxLeafnums(model: CollisionModel, mins: Vec3, maxs: Vec3, headnode = 0, maxCount = 1024): number[] {
  const leaves: number[] = [];
  const walk = (nodeIndex: number): void => {
    let num = nodeIndex;
    for (;;) {
      if (num < 0) {
        if (leaves.length < maxCount) leaves.push(-1 - num);
        return;
      }
      const node = model.nodes[num];
      const side = boxOnPlaneSideC(mins, maxs, node.plane);
      if (side === 1) num = node.children[0];
      else if (side === 2) num = node.children[1];
      else {
        walk(node.children[0]);
        num = node.children[1];
      }
    }
  };
  walk(headnode);
  return leaves;
}

/**
 * CM_RecursiveHullCheck from full/qcommon/cmodel.c, line for line: walks the segment
 * p1..p2 (fractions p1f..p2f of the whole move) down the BSP and clips against the
 * brushes in every leaf it reaches. Scalar coordinates avoid Vec3 allocations on splits.
 */
function recursiveHullCheck(
  state: HullTraceState,
  num: number,
  p1f: number,
  p2f: number,
  p1x: number,
  p1y: number,
  p1z: number,
  p2x: number,
  p2y: number,
  p2z: number,
): void {
  const { trace, model, extents, isPoint } = state;
  const F = Math.fround;
  for (;;) {
    if (trace.fraction <= p1f) return; // already hit something nearer

    if (num < 0) {
      if (traceDebugInfo) traceDebugInfo.leafsReached++;
      traceToLeaf(state, -1 - num);
      return;
    }
    if (traceDebugInfo) traceDebugInfo.nodesTraversed++;

    const node = model.nodes[num];
    const plane = node.plane;
    const children = node.children;
    let t1: number;
    let t2: number;
    let offset: number;

    // In 32-bit floats as cmodel.c computes it (see clipBoxToBrush); DIST_EPSILON and 1.0 are
    // double literals there, so those sums and the division are rounded once.
    const ptype = plane.type;
    if (ptype === 0) {
      t1 = F(p1x - plane.dist);
      t2 = F(p2x - plane.dist);
      offset = extents.x;
    } else if (ptype === 1) {
      t1 = F(p1y - plane.dist);
      t2 = F(p2y - plane.dist);
      offset = extents.y;
    } else if (ptype === 2) {
      t1 = F(p1z - plane.dist);
      t2 = F(p2z - plane.dist);
      offset = extents.z;
    } else {
      const n = plane.normal;
      t1 = F(F(F(F(n.x * p1x) + F(n.y * p1y)) + F(n.z * p1z)) - plane.dist);
      t2 = F(F(F(F(n.x * p2x) + F(n.y * p2y)) + F(n.z * p2z)) - plane.dist);
      offset = isPoint
        ? 0
        : F(Math.abs(F(extents.x * n.x)) + Math.abs(F(extents.y * n.y)) + Math.abs(F(extents.z * n.z)));
    }

    // see which sides we need to consider (tail-loop avoids stack frames on single-side descent)
    if (t1 >= offset && t2 >= offset) {
      num = children[0];
      continue;
    }
    if (t1 < -offset && t2 < -offset) {
      num = children[1];
      continue;
    }

    // put the crosspoint DIST_EPSILON pixels on the near side
    let side: 0 | 1;
    let frac: number;
    let frac2: number;
    if (t1 < t2) {
      const idist = F(1 / F(t1 - t2));
      side = 1;
      frac2 = F((F(t1 + offset) + DIST_EPSILON) * idist);
      frac = F((F(t1 - offset) + DIST_EPSILON) * idist);
    } else if (t1 > t2) {
      const idist = F(1 / F(t1 - t2));
      side = 0;
      frac2 = F((F(t1 - offset) - DIST_EPSILON) * idist);
      frac = F((F(t1 + offset) + DIST_EPSILON) * idist);
    } else {
      side = 0;
      frac = 1;
      frac2 = 0;
    }

    const dx = F(p2x - p1x);
    const dy = F(p2y - p1y);
    const dz = F(p2z - p1z);

    // move up to the node
    if (frac < 0) frac = 0;
    if (frac > 1) frac = 1;
    let midf = F(p1f + F(F(p2f - p1f) * frac));
    recursiveHullCheck(
      state,
      children[side],
      p1f,
      midf,
      p1x,
      p1y,
      p1z,
      F(p1x + F(frac * dx)),
      F(p1y + F(frac * dy)),
      F(p1z + F(frac * dz)),
    );

    // go past the node (tail-loop into the far child)
    if (frac2 < 0) frac2 = 0;
    if (frac2 > 1) frac2 = 1;
    midf = F(p1f + F(F(p2f - p1f) * frac2));
    p1x = F(p1x + F(frac2 * dx));
    p1y = F(p1y + F(frac2 * dy));
    p1z = F(p1z + F(frac2 * dz));
    p1f = midf;
    num = children[side ^ 1];
  }
}

/** p1 + frac * (p2 - p1) per axis, in 32-bit floats as cmodel.c does it. */
function lerpPointF(p1: Vec3, p2: Vec3, frac: number): Vec3 {
  const F = Math.fround;
  return {
    x: F(p1.x + F(frac * F(p2.x - p1.x))),
    y: F(p1.y + F(frac * F(p2.y - p1.y))),
    z: F(p1.z + F(frac * F(p2.z - p1.z))),
  };
}

export interface CollisionTraceParams {
  readonly model: CollisionModel;
  readonly start: Vec3;
  readonly end: Vec3;
  readonly mins?: Vec3;
  readonly maxs?: Vec3;
  readonly headnode?: number;
  readonly contentMask?: number;
}

/** CM_BoxTrace: sweeps a box from start to end through the BSP below headnode. */
export function traceBox(params: CollisionTraceParams): CollisionTraceResult {
  const { model, start, end } = params;
  const mins = params.mins ?? ZERO_VEC3;
  const maxs = params.maxs ?? ZERO_VEC3;
  const contentMask = params.contentMask ?? 0xffffffff;
  const headnode = params.headnode ?? 0;

  const trace = createDefaultTrace();
  if (model.leaves.length === 0) return finalizeTrace(trace, start, end); // map not loaded

  const isPoint = isPointBounds(mins, maxs);
  const state: HullTraceState = {
    model,
    traceStart: start,
    traceEnd: end,
    mins,
    maxs,
    contentMask,
    trace,
    brushCheckCount: nextBrushCheckCount(),
    isPoint,
    extents: isPoint
      ? ZERO_VEC3
      : {
          x: -mins.x > maxs.x ? -mins.x : maxs.x,
          y: -mins.y > maxs.y ? -mins.y : maxs.y,
          z: -mins.z > maxs.z ? -mins.z : maxs.z,
        },
  };

  // position test special case
  if (start.x === end.x && start.y === end.y && start.z === end.z) {
    const c1 = { x: start.x + mins.x - 1, y: start.y + mins.y - 1, z: start.z + mins.z - 1 };
    const c2 = { x: start.x + maxs.x + 1, y: start.y + maxs.y + 1, z: start.z + maxs.z + 1 };
    for (const leaf of boxLeafnums(model, c1, c2, headnode)) {
      testInLeaf(state, leaf);
      if (trace.allsolid) break;
    }
    return { ...finalizeTrace(trace, start, end), endpos: { x: start.x, y: start.y, z: start.z } };
  }

  recursiveHullCheck(state, headnode, 0, 1, start.x, start.y, start.z, end.x, end.y, end.z);
  return finalizeTrace(trace, start, end);
}

/** CM_PointContents: the contents of the leaf the point is in (brush contents are already folded into leaves by the compiler). */
export function pointContents(point: Vec3, model: CollisionModel, headnode = 0): number {
  if (model.leaves.length === 0) return 0;
  return model.leaves[findLeafIndex(point, model, headnode)].contents;
}

export function pointContentsMany(points: readonly Vec3[], model: CollisionModel, headnode = 0): number[] {
  return points.map((point) => pointContents(point, model, headnode));
}

export function boxContents(origin: Vec3, mins: Vec3, maxs: Vec3, model: CollisionModel, headnode = 0): number {
  const brushCheckCount = nextBrushCheckCount();
  let contents = 0;

  function traverse(nodeIndex: number) {
    if (nodeIndex < 0) {
    if (traceDebugInfo) {
      traceDebugInfo.leafsReached++;
    }
      const leafIndex = -1 - nodeIndex;
      const leaf = model.leaves[leafIndex];

      contents |= leaf.contents;

      const brushStart = leaf.firstLeafBrush;
      const brushEnd = brushStart + leaf.numLeafBrushes;

      for (let i = brushStart; i < brushEnd; i += 1) {
        const brushIndex = model.leafBrushes[i];
        const brush = model.brushes[brushIndex];

        if (brush.checkcount === brushCheckCount) continue;
        brush.checkcount = brushCheckCount;

        if (brush.sides.length === 0) continue;

        const result = testBoxInBrush(origin, mins, maxs, brush);
        if (result.startsolid) {
          contents |= result.contents;
        }
      }
      return;
    }

    const node = model.nodes[nodeIndex];
    const plane = node.plane;
    // Symmetric box extents, as cmodel.c uses for its hull checks.
    const offset =
      Math.abs(Math.max(-mins.x, maxs.x) * plane.normal.x) +
      Math.abs(Math.max(-mins.y, maxs.y) * plane.normal.y) +
      Math.abs(Math.max(-mins.z, maxs.z) * plane.normal.z);
    const dist = planeDistanceToPoint(plane, origin);

    if (offset === 0) {
      traverse(dist >= 0 ? node.children[0] : node.children[1]);
      return;
    }

    if (dist > offset) {
      traverse(node.children[0]);
      return;
    }

    if (dist < -offset) {
      traverse(node.children[1]);
      return;
    }

    traverse(node.children[0]);
    traverse(node.children[1]);
  }

  traverse(headnode);

  return contents;
}

interface BoxHull {
  readonly headnode: number;
  readonly planes: CollisionPlane[];
  readonly brush: CollisionBrush;
  readonly leaf: number;
}

const boxHulls = new WeakMap<CollisionModel, BoxHull>();

/**
 * CM_InitBoxHull: appends a six-node tree with one CONTENTS_MONSTER brush to the model,
 * once per model, so a bounding box can be traced exactly like BSP geometry.
 */
function boxHullFor(model: CollisionModel): BoxHull {
  const existing = boxHulls.get(model);
  if (existing) return existing;

  // cmodel.c's emptyleaf: the first leaf after the solid leaf 0 with no contents.
  let emptyLeaf = -1;
  for (let i = 1; i < model.leaves.length; i += 1) {
    if (model.leaves[i].contents === 0) {
      emptyLeaf = i;
      break;
    }
  }
  if (emptyLeaf === -1) {
    emptyLeaf = model.leaves.length;
    model.leaves.push({ contents: 0, cluster: -1, area: 0, firstLeafBrush: 0, numLeafBrushes: 0 });
  }

  const headnode = model.nodes.length;
  const planes: CollisionPlane[] = [];
  for (let i = 0; i < 6; i += 1) {
    const axis = i >> 1;
    const pos = { x: 0, y: 0, z: 0 };
    const neg = { x: 0, y: 0, z: 0 };
    (pos as { x: number; y: number; z: number })[axis === 0 ? 'x' : axis === 1 ? 'y' : 'z'] = 1;
    (neg as { x: number; y: number; z: number })[axis === 0 ? 'x' : axis === 1 ? 'y' : 'z'] = -1;
    // cmodel.c leaves signbits at 0 for these planes, negative normals included.
    planes.push({ normal: pos, dist: 0, type: axis, signbits: 0 });
    planes.push({ normal: neg, dist: 0, type: 3 + axis, signbits: 0 });
  }

  const brush: CollisionBrush = { contents: CONTENTS_MONSTER, sides: [], checkcount: 0 };
  const boxLeaf = model.leaves.length;
  model.leaves.push({ contents: CONTENTS_MONSTER, cluster: -1, area: 0, firstLeafBrush: model.leafBrushes.length, numLeafBrushes: 1 });
  model.leafBrushes.push(model.brushes.length);
  model.brushes.push(brush);

  for (let i = 0; i < 6; i += 1) {
    const side = i & 1;
    brush.sides.push({ plane: planes[i * 2 + side], surfaceFlags: 0 });
    const children: [number, number] = [0, 0];
    children[side] = -1 - emptyLeaf;
    children[side ^ 1] = i !== 5 ? headnode + i + 1 : -1 - boxLeaf;
    model.nodes.push({ plane: planes[i * 2], children });
  }

  const hull = { headnode, planes, brush, leaf: boxLeaf };
  boxHulls.set(model, hull);
  return hull;
}

/**
 * CM_HeadnodeForBox: points the model's box hull at mins/maxs and returns its headnode.
 * Like the C original there is one hull per model, so use the result before the next call.
 * The rerelease's takes the box's contents too (a player, a projectile, a dead monster).
 */
export function headnodeForBox(model: CollisionModel, mins: Vec3, maxs: Vec3, contents: number = CONTENTS_MONSTER): number {
  const { headnode, planes, brush, leaf } = boxHullFor(model);
  brush.contents = contents;
  (model.leaves[leaf] as { contents: number }).contents = contents;
  planes[0].dist = maxs.x;
  planes[1].dist = -maxs.x;
  planes[2].dist = mins.x;
  planes[3].dist = -mins.x;
  planes[4].dist = maxs.y;
  planes[5].dist = -maxs.y;
  planes[6].dist = mins.y;
  planes[7].dist = -mins.y;
  planes[8].dist = maxs.z;
  planes[9].dist = -maxs.z;
  planes[10].dist = mins.z;
  planes[11].dist = -mins.z;
  return headnode;
}

function isBoxHeadnode(model: CollisionModel, headnode: number): boolean {
  return boxHulls.get(model)?.headnode === headnode;
}

function isRotated(angles: Vec3 | undefined): angles is Vec3 {
  return !!angles && (angles.x !== 0 || angles.y !== 0 || angles.z !== 0);
}

const F = Math.fround;
const DEG2RAD_D = (Math.PI * 2) / 360;

/**
 * q_shared.c's AngleVectors in 32-bit floats: the angle is a float made from a double product,
 * sin and cos run in double and are stored as floats, and the products are float.
 */
function angleVectorsF(angles: Vec3): { forward: Vec3; right: Vec3; up: Vec3 } {
  let a = F(angles.y * DEG2RAD_D);
  const sy = F(Math.sin(a));
  const cy = F(Math.cos(a));
  a = F(angles.x * DEG2RAD_D);
  const sp = F(Math.sin(a));
  const cp = F(Math.cos(a));
  a = F(angles.z * DEG2RAD_D);
  const sr = F(Math.sin(a));
  const cr = F(Math.cos(a));
  return {
    forward: { x: F(cp * cy), y: F(cp * sy), z: -sp },
    right: {
      x: F(F(F(-sr * sp) * cy) + F(-cr * -sy)),
      y: F(F(F(-sr * sp) * sy) + F(-cr * cy)),
      z: F(-sr * cp),
    },
    up: {
      x: F(F(F(cr * sp) * cy) + F(-sr * -sy)),
      y: F(F(F(cr * sp) * sy) + F(-sr * cy)),
      z: F(cr * cp),
    },
  };
}

/** DotProduct in floats, summed left to right as the macro is. */
const dotF = (a: Vec3, b: Vec3) => F(F(F(a.x * b.x) + F(a.y * b.y)) + F(a.z * b.z));
const subF = (a: Vec3, b: Vec3): Vec3 => ({ x: F(a.x - b.x), y: F(a.y - b.y), z: F(a.z - b.z) });

/** Into a model's frame: dot with forward, minus dot with right, dot with up (cmodel.c's convention). */
function rotateInto(v: Vec3, forward: Vec3, right: Vec3, up: Vec3): Vec3 {
  return { x: dotF(v, forward), y: -dotF(v, right), z: dotF(v, up) };
}

export interface TransformedTraceParams extends CollisionTraceParams {
  readonly headnode: number;
  readonly origin: Vec3;
  readonly angles?: Vec3;
}

/** CM_TransformedBoxTrace: traces against a moved and rotated submodel (a door, a plat) or a box hull. */
export function transformedBoxTrace(params: TransformedTraceParams): CollisionTraceResult {
  const { model, start, end, headnode, origin, angles } = params;
  let startL = subF(start, origin);
  let endL = subF(end, origin);

  const rotated = !isBoxHeadnode(model, headnode) && isRotated(angles);
  if (rotated) {
    const { forward, right, up } = angleVectorsF(angles);
    startL = rotateInto(startL, forward, right, up);
    endL = rotateInto(endL, forward, right, up);
  }

  const trace = traceBox({ ...params, start: startL, end: endL, headnode });

  let plane = trace.plane;
  if (rotated && trace.fraction !== 1 && plane) {
    const back = angleVectorsF({ x: -angles.x, y: -angles.y, z: -angles.z });
    plane = { ...plane, normal: rotateInto(plane.normal, back.forward, back.right, back.up) };
  }

  return {
    ...trace,
    plane,
    planeNormal: plane?.normal,
    endpos: {
      x: F(start.x + F(trace.fraction * F(end.x - start.x))),
      y: F(start.y + F(trace.fraction * F(end.y - start.y))),
      z: F(start.z + F(trace.fraction * F(end.z - start.z))),
    },
  };
}

/** CM_TransformedPointContents. */
export function transformedPointContents(point: Vec3, model: CollisionModel, headnode: number, origin: Vec3, angles?: Vec3): number {
  let p = subF(point, origin);
  if (!isBoxHeadnode(model, headnode) && isRotated(angles)) {
    const { forward, right, up } = angleVectorsF(angles);
    p = rotateInto(p, forward, right, up);
  }
  return model.leaves[findLeafIndex(p, model, headnode)].contents;
}

export function inPVS(p1: Vec3, p2: Vec3, model: CollisionModel, headnode = 0): boolean {
  const { visibility } = model;
  if (!visibility) return true;

  const cluster1 = clusterForPoint(p1, model, headnode);
  const cluster2 = clusterForPoint(p2, model, headnode);

  return clusterVisible(visibility, cluster1, cluster2, false);
}

export function inPHS(p1: Vec3, p2: Vec3, model: CollisionModel, headnode = 0): boolean {
  const { visibility } = model;
  if (!visibility) return true;

  const cluster1 = clusterForPoint(p1, model, headnode);
  const cluster2 = clusterForPoint(p2, model, headnode);

  return clusterVisible(visibility, cluster1, cluster2, true);
}

/** CM_FloodArea_r + CM_FloodAreaConnections (qcommon/cmodel.c). */
function floodAreaConnections(model: CollisionModel): void {
  const { areas, areaPortals, areaState } = model;
  if (!areas || !areaPortals || !areaState) return;
  areaState.floodValid++;
  areaState.floodNum.fill(0);
  let floodNum = 0;

  for (let i = 1; i < areas.length; i++) {
    if (areaState.floodNum[i] !== 0) continue;
    floodNum++;
    const stack = [i];
    areaState.floodNum[i] = floodNum;
    while (stack.length > 0) {
      const areaIdx = stack.pop()!;
      const area: CollisionArea | undefined = areas[areaIdx];
      if (!area) continue;
      for (let j = 0; j < area.numAreaPortals; j++) {
        const portal: CollisionAreaPortal | undefined = areaPortals[area.firstAreaPortal + j];
        if (!portal) continue;
        if (portal.portalNumber > 0 && !areaState.portalOpen[portal.portalNumber]) continue;
        const other = portal.otherArea;
        if (other > 0 && other < areas.length && areaState.floodNum[other] === 0) {
          areaState.floodNum[other] = floodNum;
          stack.push(other);
        }
      }
    }
  }
}

/** CM_SetAreaPortalState (qcommon/cmodel.c): open or close an area portal and recompute flood connectivity. */
export function setAreaPortalState(model: CollisionModel, portalNum: number, open: boolean): void {
  const { areaState } = model;
  if (!areaState || portalNum < 0 || portalNum >= areaState.portalOpen.length) return;
  const next = open ? 1 : 0;
  if (areaState.portalOpen[portalNum] === next) return;
  areaState.portalOpen[portalNum] = next;
  floodAreaConnections(model);
}

/** CM_AreasConnected (qcommon/cmodel.c): whether two BSP area indices are connected through open portals. */
export function areasConnected(model: CollisionModel, area1: number, area2: number): boolean {
  const { areas, areaState } = model;
  if (!areas || !areaState || areas.length === 0) return true;
  if (area1 === area2) return true;
  if (area1 <= 0 || area2 <= 0 || area1 >= areas.length || area2 >= areas.length) return false;
  return areaState.floodNum[area1] !== 0 && areaState.floodNum[area1] === areaState.floodNum[area2];
}

/** Point-based wrapper around CM_AreasConnected using leaf area indices. */
export function areasConnectedPoints(p1: Vec3, p2: Vec3, model: CollisionModel, headnode = 0): boolean {
  if (!model.areas || !model.areaState || model.areas.length === 0) return true;
  const leaf1 = model.leaves[findLeafIndex(p1, model, headnode)];
  const leaf2 = model.leaves[findLeafIndex(p2, model, headnode)];
  if (!leaf1 || !leaf2) return true;
  return areasConnected(model, leaf1.area, leaf2.area);
}

export interface CollisionEntityLink {
  readonly id: number;
  readonly origin: Vec3;
  readonly mins: Vec3;
  readonly maxs: Vec3;
  readonly contents: number;
  readonly surfaceFlags?: number;
}

interface CollisionEntityState extends CollisionEntityLink {
  readonly brush: CollisionBrush;
  readonly bounds: { readonly mins: Vec3; readonly maxs: Vec3 };
}

function axisAlignedPlane(normal: Vec3, dist: number, type: number): CollisionPlane {
  return { normal, dist, type, signbits: computePlaneSignBits(normal) };
}

function makeEntityBrush(link: CollisionEntityLink): CollisionBrush {
  const sx = link.surfaceFlags ?? 0;
  const xMax = link.origin.x + link.maxs.x;
  const xMin = link.origin.x + link.mins.x;
  const yMax = link.origin.y + link.maxs.y;
  const yMin = link.origin.y + link.mins.y;
  const zMax = link.origin.z + link.maxs.z;
  const zMin = link.origin.z + link.mins.z;

  const planes: CollisionPlane[] = [
    axisAlignedPlane({ x: 1, y: 0, z: 0 }, xMax, 0),
    axisAlignedPlane({ x: -1, y: 0, z: 0 }, -xMin, 0),
    axisAlignedPlane({ x: 0, y: 1, z: 0 }, yMax, 1),
    axisAlignedPlane({ x: 0, y: -1, z: 0 }, -yMin, 1),
    axisAlignedPlane({ x: 0, y: 0, z: 1 }, zMax, 2),
    axisAlignedPlane({ x: 0, y: 0, z: -1 }, -zMin, 2),
  ];

  const sides: CollisionBrushSide[] = planes.map((plane) => ({ plane, surfaceFlags: sx }));

  return { contents: link.contents, sides, checkcount: 0 };
}

function makeEntityState(link: CollisionEntityLink): CollisionEntityState {
  const brush = makeEntityBrush(link);
  return {
    ...link,
    brush,
    bounds: {
      mins: {
        x: link.origin.x + link.mins.x,
        y: link.origin.y + link.mins.y,
        z: link.origin.z + link.mins.z,
      },
      maxs: {
        x: link.origin.x + link.maxs.x,
        y: link.origin.y + link.maxs.y,
        z: link.origin.z + link.maxs.z,
      },
    },
  };
}

function boundsIntersect(a: { mins: Vec3; maxs: Vec3 }, b: { mins: Vec3; maxs: Vec3 }): boolean {
  return !(
    a.mins.x > b.maxs.x ||
    a.maxs.x < b.mins.x ||
    a.mins.y > b.maxs.y ||
    a.maxs.y < b.mins.y ||
    a.mins.z > b.maxs.z ||
    a.maxs.z < b.mins.z
  );
}

function pickBetterTrace(
  best: CollisionTraceResult,
  candidate: CollisionTraceResult,
): boolean {
  if (candidate.allsolid && !best.allsolid) return true;
  if (candidate.startsolid && !best.startsolid) return true;
  return candidate.fraction < best.fraction;
}

export interface CollisionEntityTraceParams extends CollisionTraceParams {
  readonly passId?: number;
}

export interface CollisionEntityTraceResult extends CollisionTraceResult {
  readonly entityId: number | null;
}

export class CollisionEntityIndex {
  private readonly entities = new Map<number, CollisionEntityState>();
  private readonly entityNodes = new Map<number, SpatialNode>();
  private readonly rootNode = createSpatialTree();

  link(entity: CollisionEntityLink): void {
    const state = makeEntityState(entity);
    this.entities.set(entity.id, state);

    // Update spatial index
    const existingNode = this.entityNodes.get(entity.id);
    if (existingNode) {
      existingNode.items.delete(entity.id);
    }

    const newNode = linkEntityToSpatialTree(
      this.rootNode,
      entity.id,
      state.bounds.mins,
      state.bounds.maxs
    );
    this.entityNodes.set(entity.id, newNode);
  }

  unlink(entityId: number): void {
    this.entities.delete(entityId);

    const node = this.entityNodes.get(entityId);
    if (node) {
      node.items.delete(entityId);
      this.entityNodes.delete(entityId);
    }
  }

  trace(params: CollisionEntityTraceParams): CollisionEntityTraceResult {
    const { passId } = params;
    const mins = params.mins ?? ZERO_VEC3;
    const maxs = params.maxs ?? ZERO_VEC3;
    const contentMask = params.contentMask ?? 0xffffffff;

    let bestTrace: CollisionTraceResult;
    let bestEntity: number | null = null;

    if (params.model) {
      bestTrace = traceBox(params);
    } else {
      bestTrace = finalizeTrace(createDefaultTrace(), params.start, params.end);
    }

    // Determine query bounds for spatial lookup
    const traceAbsMin = {
      x: Math.min(params.start.x, params.end.x) + mins.x,
      y: Math.min(params.start.y, params.end.y) + mins.y,
      z: Math.min(params.start.z, params.end.z) + mins.z,
    };
    const traceAbsMax = {
      x: Math.max(params.start.x, params.end.x) + maxs.x,
      y: Math.max(params.start.y, params.end.y) + maxs.y,
      z: Math.max(params.start.z, params.end.z) + maxs.z,
    };

    const candidates = new Set<number>();
    querySpatialTree(this.rootNode, traceAbsMin, traceAbsMax, candidates);

    for (const entityId of candidates) {
      if (entityId === passId) continue;

      const entity = this.entities.get(entityId);
      if (!entity) continue;
      if ((entity.contents & contentMask) === 0) continue;

      const trace = createDefaultTrace();
      clipBoxToBrush({ start: params.start, end: params.end, mins, maxs, brush: entity.brush, trace });

      if (trace.contents === 0) {
        trace.contents = entity.contents;
      }

      if (trace.startsolid || trace.allsolid || trace.fraction < bestTrace.fraction) {
         const candidate = finalizeTrace(trace, params.start, params.end);
         if (pickBetterTrace(bestTrace, candidate)) {
           bestTrace = candidate;
           bestEntity = entity.id;
         }
      }
    }

    return { ...bestTrace, entityId: bestEntity };
  }

  gatherTriggerTouches(origin: Vec3, mins: Vec3, maxs: Vec3, mask = CONTENTS_TRIGGER): number[] {
    const results: number[] = [];
    const queryBounds = {
      mins: addVec3(origin, mins),
      maxs: addVec3(origin, maxs),
    };

    const candidates = new Set<number>();
    querySpatialTree(this.rootNode, queryBounds.mins, queryBounds.maxs, candidates);

    for (const entityId of candidates) {
      const entity = this.entities.get(entityId);
      if (!entity) continue;

      if ((entity.contents & mask) === 0) continue;
      if (boundsIntersect(queryBounds, entity.bounds)) {
        results.push(entity.id);
      }
    }

    return results;
  }
}

import { rPushDlights } from './light.js';
import {
  angleVectors,
  boxOnPlaneSide,
  dotProduct,
  rConcatRotations,
  vectorAdd,
  vectorCopy,
  vectorMA,
  vectorScale,
  vectorSubtract,
  type Vec3,
} from './math.js';
import {
  CONTENTS_NODE,
  CONTENTS_SOLID,
  SURF_PLANEBACK,
  TEX_SURF_TRANS33,
  TEX_SURF_TRANS66,
  type SoftModel,
  type SoftNode,
  type SoftSurface,
  type SoftVertex,
} from './model.js';
import { rRenderBmodelFace, rRenderFace, type SoftBEdge } from './rast.js';
import {
  BACKFACE_EPSILON,
  BMODEL_FULLY_CLIPPED,
  RDF_NOWORLDMODEL,
  RF_BEAM,
  type SoftClipPlane,
  type SoftState,
} from './state.js';

const f = Math.fround;
const bmodelMinmaxs = new Float32Array(6);

const PITCH = 0;
const YAW = 1;
const ROLL = 2;

const PLANE_X = 0;
const PLANE_Y = 1;
const PLANE_Z = 2;

const MAX_BMODEL_VERTS = 500;
const MAX_BMODEL_EDGES = 1000;

const DUMMY_VERT: SoftVertex = { position: [0, 0, 0] };

// Reusable bmodel clip pools (mirrors r_bsp.c statics)
const pbverts: SoftVertex[] = Array.from({ length: MAX_BMODEL_VERTS }, () => ({
  position: [0, 0, 0],
}));
const pbedges: SoftBEdge[] = Array.from({ length: MAX_BMODEL_EDGES }, () => ({
  v: [DUMMY_VERT, DUMMY_VERT],
  pnext: null,
}));
let numbverts = 0;
let numbedges = 0;

export let c_drawnode = 0;

const scratchTvec: Vec3 = [0, 0, 0];
const scratchReject: Vec3 = [0, 0, 0];
const scratchAccept: Vec3 = [0, 0, 0];
const scratchTemp1: [Vec3, Vec3, Vec3] = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
const scratchTemp2: [Vec3, Vec3, Vec3] = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
const scratchTemp3: [Vec3, Vec3, Vec3] = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];

/**
 * Port of ref_soft/r_bsp.c:R_EntityRotate.
 */
export function rEntityRotate(state: SoftState, vec: Vec3): void {
  scratchTvec[0] = vec[0];
  scratchTvec[1] = vec[1];
  scratchTvec[2] = vec[2];
  vec[0] = dotProduct(state.entity_rotation[0], scratchTvec);
  vec[1] = dotProduct(state.entity_rotation[1], scratchTvec);
  vec[2] = dotProduct(state.entity_rotation[2], scratchTvec);
}

/**
 * Port of ref_soft/r_bsp.c:R_RotateBmodel.
 */
export function rRotateBmodel(state: SoftState): void {
  const ent = state.currententity!;

  // yaw
  let angle = f((ent.angles[YAW] * Math.PI * 2) / 360);
  let s = f(Math.sin(angle));
  let c = f(Math.cos(angle));

  scratchTemp1[0][0] = c;
  scratchTemp1[0][1] = s;
  scratchTemp1[0][2] = 0;
  scratchTemp1[1][0] = f(-s);
  scratchTemp1[1][1] = c;
  scratchTemp1[1][2] = 0;
  scratchTemp1[2][0] = 0;
  scratchTemp1[2][1] = 0;
  scratchTemp1[2][2] = 1;

  // pitch
  angle = f((ent.angles[PITCH] * Math.PI * 2) / 360);
  s = f(Math.sin(angle));
  c = f(Math.cos(angle));

  scratchTemp2[0][0] = c;
  scratchTemp2[0][1] = 0;
  scratchTemp2[0][2] = f(-s);
  scratchTemp2[1][0] = 0;
  scratchTemp2[1][1] = 1;
  scratchTemp2[1][2] = 0;
  scratchTemp2[2][0] = s;
  scratchTemp2[2][1] = 0;
  scratchTemp2[2][2] = c;

  rConcatRotations(scratchTemp2, scratchTemp1, scratchTemp3);

  // roll
  angle = f((ent.angles[ROLL] * Math.PI * 2) / 360);
  s = f(Math.sin(angle));
  c = f(Math.cos(angle));

  scratchTemp1[0][0] = 1;
  scratchTemp1[0][1] = 0;
  scratchTemp1[0][2] = 0;
  scratchTemp1[1][0] = 0;
  scratchTemp1[1][1] = c;
  scratchTemp1[1][2] = s;
  scratchTemp1[2][0] = 0;
  scratchTemp1[2][1] = f(-s);
  scratchTemp1[2][2] = c;

  rConcatRotations(scratchTemp1, scratchTemp3, state.entity_rotation);

  // rotate modelorg and the transformation matrix
  rEntityRotate(state, state.modelorg);
  rEntityRotate(state, state.vpn);
  rEntityRotate(state, state.vright);
  rEntityRotate(state, state.vup);

  state.rTransformFrustum();
}

/**
 * Port of ref_soft/r_bsp.c:R_RecursiveClipBPoly.
 * Clip a bmodel poly down the world bsp tree.
 */
export function rRecursiveClipBPoly(
  state: SoftState,
  pedges: SoftBEdge | null,
  pnode: SoftNode,
  psurf: SoftSurface,
): void {
  const psideedges: [SoftBEdge | null, SoftBEdge | null] = [null, null];
  let makeclippededge = false;
  let pfrontenter: SoftVertex = DUMMY_VERT;
  let pfrontexit: SoftVertex = DUMMY_VERT;

  // transform the BSP plane into model space
  const splitplane = pnode.plane!;
  const tplaneDist = f(splitplane.dist - dotProduct(state.r_entorigin, splitplane.normal));
  const tplaneNormal: Vec3 = [
    dotProduct(state.entity_rotation[0], splitplane.normal),
    dotProduct(state.entity_rotation[1], splitplane.normal),
    dotProduct(state.entity_rotation[2], splitplane.normal),
  ];

  // clip edges to BSP plane
  let cur = pedges;
  while (cur) {
    const pnextedge = cur.pnext;

    const plastvert = cur.v[0];
    const lastdist = f(dotProduct(plastvert.position, tplaneNormal) - tplaneDist);
    const lastside = lastdist > 0 ? 0 : 1;

    const pvert = cur.v[1];
    const dist = f(dotProduct(pvert.position, tplaneNormal) - tplaneDist);
    const side = dist > 0 ? 0 : 1;

    if (side !== lastside) {
      // clipped
      if (numbverts >= MAX_BMODEL_VERTS) {
        return;
      }

      // generate the clipped vertex
      const frac = f(lastdist / f(lastdist - dist));
      const ptvert = pbverts[numbverts++]!;
      ptvert.position[0] = f(
        plastvert.position[0] + f(frac * f(pvert.position[0] - plastvert.position[0])),
      );
      ptvert.position[1] = f(
        plastvert.position[1] + f(frac * f(pvert.position[1] - plastvert.position[1])),
      );
      ptvert.position[2] = f(
        plastvert.position[2] + f(frac * f(pvert.position[2] - plastvert.position[2])),
      );

      // split into two edges, one on each side, and remember entering and exiting points
      if (numbedges >= MAX_BMODEL_EDGES - 1) {
        return;
      }

      const e0 = pbedges[numbedges]!;
      e0.pnext = psideedges[lastside]!;
      psideedges[lastside] = e0;
      e0.v[0] = plastvert;
      e0.v[1] = ptvert;

      const e1 = pbedges[numbedges + 1]!;
      e1.pnext = psideedges[side]!;
      psideedges[side] = e1;
      e1.v[0] = ptvert;
      e1.v[1] = pvert;

      numbedges += 2;

      if (side === 0) {
        // entering for front, exiting for back
        pfrontenter = ptvert;
        makeclippededge = true;
      } else {
        pfrontexit = ptvert;
        makeclippededge = true;
      }
    } else {
      // add the edge to the appropriate side
      cur.pnext = psideedges[side]!;
      psideedges[side] = cur;
    }

    cur = pnextedge;
  }

  // if anything was clipped, reconstitute and add the edges along the clip
  // plane to both sides (but in opposite directions)
  if (makeclippededge) {
    if (numbedges >= MAX_BMODEL_EDGES - 2) {
      return;
    }

    const e0 = pbedges[numbedges]!;
    e0.pnext = psideedges[0];
    psideedges[0] = e0;
    e0.v[0] = pfrontexit;
    e0.v[1] = pfrontenter;

    const e1 = pbedges[numbedges + 1]!;
    e1.pnext = psideedges[1];
    psideedges[1] = e1;
    e1.v[0] = pfrontenter;
    e1.v[1] = pfrontexit;

    numbedges += 2;
  }

  // draw or recurse further
  const areabits = state.r_newrefdef.areabits;
  for (let i = 0; i < 2; i++) {
    const sideEdges = psideedges[i]!;
    if (!sideEdges) {
      continue;
    }

    const pn = pnode.children[i]!;
    if (pn.visframe === state.r_visframecount) {
      if (pn.contents !== CONTENTS_NODE) {
        if (pn.contents !== CONTENTS_SOLID) {
          if (areabits) {
            const area = pn.area;
            if ((areabits[area >> 3]! & (1 << (area & 7))) === 0) {
              continue; // not visible
            }
          }

          state.r_currentbkey = pn.key;
          rRenderBmodelFace(state, sideEdges, psurf);
        }
      } else {
        rRecursiveClipBPoly(state, sideEdges, pn, psurf);
      }
    }
  }
}

/**
 * Port of ref_soft/r_bsp.c:R_DrawSolidClippedSubmodelPolygons.
 * Bmodel crosses multiple leafs.
 */
export function rDrawSolidClippedSubmodelPolygons(
  state: SoftState,
  pmodel: SoftModel,
  topnode: SoftNode,
): void {
  const firstSurf = pmodel.firstmodelsurface;
  const numsurfaces = pmodel.nummodelsurfaces;
  const pedges = pmodel.edges;
  const surfedges = pmodel.surfedges;
  const vertbase = state.r_pcurrentvertbase;

  for (let i = 0; i < numsurfaces; i++) {
    const psurf = pmodel.surfaces[firstSurf + i]!;
    const pplane = psurf.plane;

    const dot = f(dotProduct(state.modelorg, pplane.normal) - pplane.dist);

    // draw the polygon
    if (
      ((psurf.flags & SURF_PLANEBACK) === 0 && dot < -BACKFACE_EPSILON) ||
      ((psurf.flags & SURF_PLANEBACK) !== 0 && dot > BACKFACE_EPSILON)
    ) {
      continue;
    }

    if (psurf.numedges <= 0) {
      continue;
    }

    // copy the edges to bedges, flipping if necessary so always clockwise winding
    numbverts = 0;
    numbedges = psurf.numedges;

    for (let j = 0; j < psurf.numedges; j++) {
      let lindex = surfedges[psurf.firstedge + j]!;
      const be = pbedges[j]!;
      if (lindex > 0) {
        const pedge = pedges[lindex]!;
        be.v[0] = vertbase[pedge.v0]!;
        be.v[1] = vertbase[pedge.v1]!;
      } else {
        lindex = -lindex;
        const pedge = pedges[lindex]!;
        be.v[0] = vertbase[pedge.v1]!;
        be.v[1] = vertbase[pedge.v0]!;
      }

      be.pnext = j + 1 < psurf.numedges ? pbedges[j + 1]! : null;
    }

    const head = pbedges[0]!;
    if (!(psurf.texinfo.flags & (TEX_SURF_TRANS66 | TEX_SURF_TRANS33))) {
      rRecursiveClipBPoly(state, head, topnode, psurf);
    } else {
      rRenderBmodelFace(state, head, psurf);
    }
  }
}

/**
 * Port of ref_soft/r_bsp.c:R_DrawSubmodelPolygons.
 * All in one leaf.
 */
export function rDrawSubmodelPolygons(
  state: SoftState,
  pmodel: SoftModel,
  clipflags: number,
  topnode: SoftNode,
): void {
  const firstSurf = pmodel.firstmodelsurface;
  const numsurfaces = pmodel.nummodelsurfaces;

  for (let i = 0; i < numsurfaces; i++) {
    const psurf = pmodel.surfaces[firstSurf + i]!;
    const pplane = psurf.plane;

    const dot = f(dotProduct(state.modelorg, pplane.normal) - pplane.dist);

    // draw the polygon
    if (
      ((psurf.flags & SURF_PLANEBACK) !== 0 && dot < -BACKFACE_EPSILON) ||
      ((psurf.flags & SURF_PLANEBACK) === 0 && dot > BACKFACE_EPSILON)
    ) {
      state.r_currentkey = topnode.key;
      rRenderFace(state, psurf, clipflags);
    }
  }
}

let wVisframe = 0;
let wFramecount = 0;
let wSurfaces: SoftSurface[] = [];
let wMarksurfaces: SoftSurface[] = [];
let wAreabits: Uint8Array | null = null;
let wIdxs: Int32Array | number[] = [];
let wPidxs: Int32Array | number[] = [];
let wCps: SoftClipPlane[] = [];
let wM0 = 0;
let wM1 = 0;
let wM2 = 0;

function recursiveWorldNodeFast(
  state: SoftState,
  node: SoftNode,
  clipflags: number,
): void {
  if (node.contents === CONTENTS_SOLID || node.visframe !== wVisframe) {
    return;
  }

  let flags = clipflags;
  if (flags !== 0) {
    const mm = node.minmaxs;
    for (let i = 0; i < 4; i++) {
      const bit = 1 << i;
      if ((flags & bit) === 0) {
        continue;
      }

      const pindex = wPidxs[i]!;
      const cp = wCps[i]!;
      const cn = cp.normal;
      const nx = cn[0], ny = cn[1], nz = cn[2];
      const cdist = cp.dist;

      const rx = mm[wIdxs[pindex]!]!;
      const ry = mm[wIdxs[pindex + 1]!]!;
      const rz = mm[wIdxs[pindex + 2]!]!;
      if (f(f(f(f(rx * nx) + f(ry * ny)) + f(rz * nz)) - cdist) <= 0) {
        return;
      }

      const ax = mm[wIdxs[pindex + 3]!]!;
      const ay = mm[wIdxs[pindex + 4]!]!;
      const az = mm[wIdxs[pindex + 5]!]!;
      if (f(f(f(f(ax * nx) + f(ay * ny)) + f(az * nz)) - cdist) >= 0) {
        flags &= ~bit;
      }
    }
  }

  c_drawnode = (c_drawnode + 1) | 0;

  if (node.contents !== CONTENTS_NODE) {
    if (wAreabits) {
      if ((wAreabits[node.area >> 3]! & (1 << (node.area & 7))) === 0) {
        return;
      }
    }

    const c = node.nummarksurfaces;
    if (c > 0) {
      const start = node.firstmarksurface;
      for (let i = 0; i < c; i++) {
        wMarksurfaces[start + i]!.visframe = wFramecount;
      }
    }

    node.key = state.r_currentkey;
    state.r_currentkey = (state.r_currentkey + 1) | 0;
  } else {
    const plane = node.plane!;
    let dot: number;

    switch (plane.type) {
      case PLANE_X:
        dot = f(wM0 - plane.dist);
        break;
      case PLANE_Y:
        dot = f(wM1 - plane.dist);
        break;
      case PLANE_Z:
        dot = f(wM2 - plane.dist);
        break;
      default: {
        const pn = plane.normal;
        dot = f(f(f(f(wM0 * pn[0]) + f(wM1 * pn[1])) + f(wM2 * pn[2])) - plane.dist);
        break;
      }
    }

    const side = dot >= 0 ? 0 : 1;

    recursiveWorldNodeFast(state, node.children[side]!, flags);

    const c = node.numsurfaces;
    if (c > 0) {
      const start = node.firstsurface;

      if (dot < -BACKFACE_EPSILON) {
        for (let i = 0; i < c; i++) {
          const surf = wSurfaces[start + i]!;
          if ((surf.flags & SURF_PLANEBACK) !== 0 && surf.visframe === wFramecount) {
            rRenderFace(state, surf, flags);
          }
        }
      } else if (dot > BACKFACE_EPSILON) {
        for (let i = 0; i < c; i++) {
          const surf = wSurfaces[start + i]!;
          if ((surf.flags & SURF_PLANEBACK) === 0 && surf.visframe === wFramecount) {
            rRenderFace(state, surf, flags);
          }
        }
      }

      state.r_currentkey = (state.r_currentkey + 1) | 0;
    }

    recursiveWorldNodeFast(state, node.children[side ^ 1]!, flags);
  }
}

/**
 * Port of ref_soft/r_bsp.c:R_RecursiveWorldNode.
 */
export function rRecursiveWorldNode(
  state: SoftState,
  node: SoftNode,
  clipflags: number,
): void {
  const world = state.r_worldmodel!;
  const morg = state.modelorg;
  wVisframe = state.r_visframecount;
  wFramecount = state.r_framecount;
  wSurfaces = world.surfaces;
  wMarksurfaces = world.marksurfaces;
  wAreabits = state.r_newrefdef.areabits;
  wIdxs = state.r_frustum_indexes;
  wPidxs = state.pfrustum_indexes;
  wCps = state.view_clipplanes;
  wM0 = morg[0];
  wM1 = morg[1];
  wM2 = morg[2];
  recursiveWorldNodeFast(state, node, clipflags);
}

/**
 * Port of ref_soft/r_bsp.c:R_RenderWorld.
 */
export function rRenderWorld(state: SoftState): void {
  if (state.cvars.r_drawworld === 0) {
    return;
  }
  if (state.r_newrefdef.rdflags & RDF_NOWORLDMODEL) {
    return;
  }
  const world = state.r_worldmodel;
  if (!world || world.nodes.length === 0) {
    return;
  }

  c_drawnode = 0;

  // auto cycle the world frame for texture animation
  state.r_worldentity.frame = Math.trunc(f(state.r_newrefdef.time * 2)) | 0;
  state.currententity = state.r_worldentity;

  vectorCopy(state.r_origin, state.modelorg);
  state.currentmodel = world;
  state.r_pcurrentvertbase = world.vertexes;

  rRecursiveWorldNode(state, world.nodes[0]!, 15);
}

/**
 * Port of ref_soft/r_main.c:R_BmodelCheckBBox.
 */
export function rBmodelCheckBBox(state: SoftState, minmaxs: Float32Array | number[]): number {
  let clipflags = 0;
  const idxs = state.r_frustum_indexes;

  for (let i = 0; i < 4; i++) {
    const pindex = state.pfrustum_indexes[i]!;
    const cp = state.view_clipplanes[i]!;

    scratchReject[0] = minmaxs[idxs[pindex]!]!;
    scratchReject[1] = minmaxs[idxs[pindex + 1]!]!;
    scratchReject[2] = minmaxs[idxs[pindex + 2]!]!;

    let d = f(dotProduct(scratchReject, cp.normal) - cp.dist);
    if (d <= 0) {
      return BMODEL_FULLY_CLIPPED;
    }

    scratchAccept[0] = minmaxs[idxs[pindex + 3]!]!;
    scratchAccept[1] = minmaxs[idxs[pindex + 4]!]!;
    scratchAccept[2] = minmaxs[idxs[pindex + 5]!]!;

    d = f(dotProduct(scratchAccept, cp.normal) - cp.dist);
    if (d <= 0) {
      clipflags |= 1 << i;
    }
  }

  return clipflags;
}

/**
 * Port of ref_soft/r_main.c:R_FindTopnode.
 * Find the first node that splits the given box.
 */
export function rFindTopnode(state: SoftState, mins: Vec3, maxs: Vec3): SoftNode | null {
  const world = state.r_worldmodel;
  if (!world || world.nodes.length === 0) {
    return null;
  }

  let node: SoftNode = world.nodes[0]!;

  while (true) {
    if (node.visframe !== state.r_visframecount) {
      return null; // not visible at all
    }

    if (node.contents !== CONTENTS_NODE) {
      if (node.contents !== CONTENTS_SOLID) {
        return node; // non-solid leaf: visible and not BSP clipped
      }
      return null; // in solid, so not visible
    }

    const sides = boxOnPlaneSide(mins, maxs, node.plane!);
    if (sides === 3) {
      return node; // this is the splitter
    }

    // not split yet; recurse down the contacted side
    node = sides & 1 ? node.children[0]! : node.children[1]!;
  }
}

/**
 * Port of ref_soft/r_main.c:RotatedBBox.
 * Returns an axially aligned box that contains the input box at the given rotation.
 */
export function rotatedBBox(
  mins: Vec3,
  maxs: Vec3,
  angles: Vec3,
  tmins: Vec3,
  tmaxs: Vec3,
): void {
  if (!angles[0] && !angles[1] && !angles[2]) {
    vectorCopy(mins, tmins);
    vectorCopy(maxs, tmaxs);
    return;
  }

  for (let i = 0; i < 3; i++) {
    tmins[i] = 99999;
    tmaxs[i] = -99999;
  }

  const forward: Vec3 = [0, 0, 0];
  const right: Vec3 = [0, 0, 0];
  const up: Vec3 = [0, 0, 0];
  angleVectors(angles, forward, right, up);

  const tmp: Vec3 = [0, 0, 0];
  const v: Vec3 = [0, 0, 0];

  for (let i = 0; i < 8; i++) {
    tmp[0] = i & 1 ? mins[0] : maxs[0];
    tmp[1] = i & 2 ? mins[1] : maxs[1];
    tmp[2] = i & 4 ? mins[2] : maxs[2];

    vectorScale(forward, tmp[0], v);
    vectorMA(v, f(-tmp[1]), right, v);
    vectorMA(v, tmp[2], up, v);

    for (let j = 0; j < 3; j++) {
      if (v[j]! < tmins[j]!) {
        tmins[j] = v[j]!;
      }
      if (v[j]! > tmaxs[j]!) {
        tmaxs[j] = v[j]!;
      }
    }
  }
}

/**
 * Port of ref_soft/r_main.c:R_DrawBEntitiesOnList.
 */
export function rDrawBEntitiesOnList(state: SoftState): void {
  if (state.cvars.r_drawentities === 0) {
    return;
  }

  const oldorigin: Vec3 = [state.modelorg[0], state.modelorg[1], state.modelorg[2]];
  const mins: Vec3 = [0, 0, 0];
  const maxs: Vec3 = [0, 0, 0];
  const wmins: Vec3 = [0, 0, 0];
  const wmaxs: Vec3 = [0, 0, 0];
  const minmaxs = bmodelMinmaxs;

  state.insubmodel = true;
  state.r_dlightframecount = state.r_framecount;

  const entities = state.r_newrefdef.entities;
  for (let i = 0; i < entities.length; i++) {
    const ent = entities[i]!;
    state.currententity = ent;
    const model = ent.model;
    state.currentmodel = model;
    if (!model) {
      continue;
    }
    if (model.nummodelsurfaces === 0) {
      continue; // clip brush only
    }
    if (ent.flags & RF_BEAM) {
      continue;
    }
    if (model.type !== 'brush') {
      continue;
    }

    // see if the bounding box lets us trivially reject, also sets trivial accept status
    rotatedBBox(model.mins, model.maxs, ent.angles, mins, maxs);
    vectorAdd(mins, ent.origin, wmins);
    vectorAdd(maxs, ent.origin, wmaxs);
    minmaxs[0] = wmins[0];
    minmaxs[1] = wmins[1];
    minmaxs[2] = wmins[2];
    minmaxs[3] = wmaxs[0];
    minmaxs[4] = wmaxs[1];
    minmaxs[5] = wmaxs[2];

    const clipflags = rBmodelCheckBBox(state, minmaxs);
    if (clipflags === BMODEL_FULLY_CLIPPED) {
      continue; // off the edge of the screen
    }

    const topnode = rFindTopnode(state, wmins, wmaxs);
    if (!topnode) {
      continue; // no part in a visible leaf
    }

    vectorCopy(ent.origin, state.r_entorigin);
    vectorSubtract(state.r_origin, state.r_entorigin, state.modelorg);

    state.r_pcurrentvertbase = model.vertexes;

    rRotateBmodel(state);

    // calculate dynamic lighting for bmodel
    rPushDlights(state, model);

    if (topnode.contents === CONTENTS_NODE) {
      // not a leaf; has to be clipped to the world BSP
      state.r_clipflags = clipflags;
      rDrawSolidClippedSubmodelPolygons(state, model, topnode);
    } else {
      // falls entirely in one leaf; let 1/z sorting handle drawing order
      rDrawSubmodelPolygons(state, model, clipflags, topnode);
    }

    // put back world rotation and frustum clipping
    vectorCopy(state.base_vpn, state.vpn);
    vectorCopy(state.base_vup, state.vup);
    vectorCopy(state.base_vright, state.vright);
    vectorCopy(oldorigin, state.modelorg);
    state.rTransformFrustum();
  }

  state.insubmodel = false;
}

import { dotProduct, f, transformVector, type Vec3 } from './math.js';
import {
  TEX_SURF_SKY,
  TEX_SURF_TRANS33,
  TEX_SURF_TRANS66,
  type SoftEdgeRec,
  type SoftSurface,
  type SoftVertex,
} from './model.js';
import {
  BOX_VERTS,
  NEAR_CLIP,
  SKYBOX_PLANES,
  type SoftClipPlane,
  type SoftState,
} from './state.js';

// ref_soft/r_rast.c constants
const FRAMECOUNT_MASK = 0x7fffffff;

// Internal cache outcome matching C cacheoffset semantics:
// - CACHE_INDEX: cacheable edge index in state.r_edges
// - CACHE_UNCACHEABLE: 0x7FFFFFFF (partially clipped)
// - CACHE_FULLY_CLIPPED: FULLY_CLIPPED_CACHED | (r_framecount & FRAMECOUNT_MASK)
const CACHE_INDEX = 0;
const CACHE_UNCACHEABLE = 1;
const CACHE_FULLY_CLIPPED = 2;

export interface SoftBEdge {
  v: [SoftVertex, SoftVertex];
  pnext: SoftBEdge | null;
}

// Module-level rasterizer scratch state (mirrors r_rast.c globals)
let cacheIndex = 0;
let cacheMode = CACHE_INDEX;

let r_pedge: SoftEdgeRec | null = null;
let r_leftclipped = false;
let r_rightclipped = false;
let makeleftedge = false;
let makerightedge = false;
let r_nearzionly = false;

let r_leftenter: SoftVertex = { position: [0, 0, 0] };
let r_leftexit: SoftVertex = { position: [0, 0, 0] };
let r_rightenter: SoftVertex = { position: [0, 0, 0] };
let r_rightexit: SoftVertex = { position: [0, 0, 0] };

let r_emitted = 0;
let r_nearzi = 0;
let r_u1 = 0;
let r_v1 = 0;
let r_lzi1 = 0;
let r_ceilv1 = 0;

let r_lastvertvalid = false;

// Reusable scratch vectors to avoid per-edge / per-face allocations
const scratchLocal: Vec3 = [0, 0, 0];
const scratchTransformed: Vec3 = [0, 0, 0];
const scratchNormal: Vec3 = [0, 0, 0];

function copyVertex(src: SoftVertex): SoftVertex {
  return { position: [src.position[0], src.position[1], src.position[2]] };
}

function createDummyEdgeRec(): SoftEdgeRec {
  return {
    v0: 0,
    v1: 0,
    cachedEdgeIndex: -1,
    cachedEdgeReversed: false,
    cachedClipFrame: 0,
  };
}

/**
 * Port of ref_soft/r_rast.c:R_EmitSkyBox.
 */
export function rEmitSkyBox(state: SoftState): void {
  if (state.insubmodel) {
    return; // submodels should never have skies
  }
  if (state.r_skyframe === state.r_framecount) {
    return; // already set this frame
  }
  if (state.r_skyfaces.length < 6 || state.r_skyverts.length < 8) {
    return;
  }

  state.r_skyframe = state.r_framecount;

  // set the eight fake vertexes
  for (let i = 0; i < 8; i++) {
    const vert = state.r_skyverts[i]!;
    const bv = BOX_VERTS[i]!;
    for (let j = 0; j < 3; j++) {
      vert.position[j] = f(state.r_origin[j]! + f(bv[j]! * 128));
    }
  }

  // set the six fake planes
  for (let i = 0; i < 6; i++) {
    const axis = SKYBOX_PLANES[i * 2]!;
    const offset = SKYBOX_PLANES[i * 2 + 1]!;
    const plane = state.r_skyplanes[i]!;
    if (offset > 0) {
      plane.dist = f(state.r_origin[axis]! + 128);
    } else {
      plane.dist = f(state.r_origin[axis]! - 128);
    }
  }

  // fix texture offsets
  for (let i = 0; i < 6; i++) {
    const tex = state.r_skytexinfo[i]!;
    const v0 = tex.vecs[0];
    const v1 = tex.vecs[1];
    tex.vecs[0][3] = f(-dotProduct(state.r_origin, [v0[0], v0[1], v0[2]]));
    tex.vecs[1][3] = f(-dotProduct(state.r_origin, [v1[0], v1[1], v1[2]]));
  }

  // emit the six faces
  const oldkey = state.r_currentkey;
  state.r_currentkey = 0x7ffffff0;
  for (let i = 0; i < 6; i++) {
    rRenderFace(state, state.r_skyfaces[i]!, 15);
  }
  state.r_currentkey = oldkey; // bsp sorting order
}

/**
 * Port of ref_soft/r_rast.c:R_EmitEdge (!id386 portable path).
 */
export function rEmitEdge(state: SoftState, pv0: SoftVertex, pv1: SoftVertex): void {
  let u0: number;
  let v0: number;
  let lzi0: number;
  let ceilv0: number;

  const refdef = state.r_refdef;

  if (r_lastvertvalid) {
    u0 = r_u1;
    v0 = r_v1;
    lzi0 = r_lzi1;
    ceilv0 = r_ceilv1;
  } else {
    const world = pv0.position;

    // transform and project
    scratchLocal[0] = f(world[0] - state.modelorg[0]);
    scratchLocal[1] = f(world[1] - state.modelorg[1]);
    scratchLocal[2] = f(world[2] - state.modelorg[2]);
    transformVector(scratchLocal, scratchTransformed, state.vright, state.vup, state.vpn);

    if (scratchTransformed[2] < NEAR_CLIP) {
      scratchTransformed[2] = f(NEAR_CLIP);
    }

    lzi0 = f(1.0 / scratchTransformed[2]);

    let scale = f(state.xscale * lzi0);
    u0 = f(state.xcenter + f(scale * scratchTransformed[0]));
    if (u0 < refdef.fvrectx_adj) {
      u0 = refdef.fvrectx_adj;
    }
    if (u0 > refdef.fvrectright_adj) {
      u0 = refdef.fvrectright_adj;
    }

    scale = f(state.yscale * lzi0);
    v0 = f(state.ycenter - f(scale * scratchTransformed[1]));
    if (v0 < refdef.fvrecty_adj) {
      v0 = refdef.fvrecty_adj;
    }
    if (v0 > refdef.fvrectbottom_adj) {
      v0 = refdef.fvrectbottom_adj;
    }

    ceilv0 = Math.trunc(Math.ceil(v0)) | 0;
  }

  const world1 = pv1.position;

  // transform and project
  scratchLocal[0] = f(world1[0] - state.modelorg[0]);
  scratchLocal[1] = f(world1[1] - state.modelorg[1]);
  scratchLocal[2] = f(world1[2] - state.modelorg[2]);
  transformVector(scratchLocal, scratchTransformed, state.vright, state.vup, state.vpn);

  if (scratchTransformed[2] < NEAR_CLIP) {
    scratchTransformed[2] = f(NEAR_CLIP);
  }

  r_lzi1 = f(1.0 / scratchTransformed[2]);

  let scale = f(state.xscale * r_lzi1);
  r_u1 = f(state.xcenter + f(scale * scratchTransformed[0]));
  if (r_u1 < refdef.fvrectx_adj) {
    r_u1 = refdef.fvrectx_adj;
  }
  if (r_u1 > refdef.fvrectright_adj) {
    r_u1 = refdef.fvrectright_adj;
  }

  scale = f(state.yscale * r_lzi1);
  r_v1 = f(state.ycenter - f(scale * scratchTransformed[1]));
  if (r_v1 < refdef.fvrecty_adj) {
    r_v1 = refdef.fvrecty_adj;
  }
  if (r_v1 > refdef.fvrectbottom_adj) {
    r_v1 = refdef.fvrectbottom_adj;
  }

  if (r_lzi1 > lzi0) {
    lzi0 = r_lzi1;
  }

  if (lzi0 > r_nearzi) {
    // for mipmap finding
    r_nearzi = lzi0;
  }

  // for right edges, all we want is the effect on 1/z
  if (r_nearzionly) {
    return;
  }

  r_emitted = 1;

  r_ceilv1 = Math.trunc(Math.ceil(r_v1)) | 0;

  // create the edge
  if (ceilv0 === r_ceilv1) {
    // we cache unclipped horizontal edges as fully clipped
    if (cacheMode !== CACHE_UNCACHEABLE) {
      cacheMode = CACHE_FULLY_CLIPPED;
    }
    return; // horizontal edge
  }

  const side = ceilv0 > r_ceilv1 ? 1 : 0;

  const edgeIdx = state.edge_p;
  state.edge_p = (state.edge_p + 1) | 0;
  const edge = state.r_edges[edgeIdx]!;

  edge.owner = r_pedge;
  edge.nearzi = lzi0;
  edge.prev = null;
  edge.next = null;
  edge.nextremove = null;

  const surfIndex = state.surfaces[state.surface_p]!.index;
  let v: number;
  let v2: number;
  let u: number;
  let u_step: number;

  if (side === 0) {
    // trailing edge (go from p1 to p2)
    v = ceilv0;
    v2 = (r_ceilv1 - 1) | 0;

    edge.surfs[0] = surfIndex;
    edge.surfs[1] = 0;

    u_step = f(f(r_u1 - u0) / f(r_v1 - v0));
    u = f(u0 + f(f(f(v) - v0) * u_step));
  } else {
    // leading edge (go from p2 to p1)
    v2 = (ceilv0 - 1) | 0;
    v = r_ceilv1;

    edge.surfs[0] = 0;
    edge.surfs[1] = surfIndex;

    u_step = f(f(u0 - r_u1) / f(v0 - r_v1));
    u = f(r_u1 + f(f(f(v) - r_v1) * u_step));
  }

  edge.u_step = Math.trunc(f(u_step * 0x100000)) | 0;
  edge.u = Math.trunc(f(f(u * 0x100000) + 0xfffff)) | 0;

  // Avoid stepping off the screen edges due to nearly-horizontal edge rounding
  if (edge.u < refdef.vrect_x_adj_shift20) {
    edge.u = refdef.vrect_x_adj_shift20;
  }
  if (edge.u > refdef.vrectright_adj_shift20) {
    edge.u = refdef.vrectright_adj_shift20;
  }

  // sort the edge in normally
  let u_check = edge.u;
  if (edge.surfs[0] !== 0) {
    u_check = (u_check + 1) | 0; // sort trailers after leaders
  }

  const head = state.newedges[v];
  if (!head || head.u >= u_check) {
    edge.next = head ?? null;
    state.newedges[v] = edge;
  } else {
    let pcheck = head;
    while (pcheck.next && pcheck.next.u < u_check) {
      pcheck = pcheck.next;
    }
    edge.next = pcheck.next;
    pcheck.next = edge;
  }

  edge.nextremove = state.removeedges[v2] ?? null;
  state.removeedges[v2] = edge;
}

/**
 * Port of ref_soft/r_rast.c:R_ClipEdge (!id386 portable path).
 */
export function rClipEdge(
  state: SoftState,
  pv0: SoftVertex,
  pv1: SoftVertex,
  clip: SoftClipPlane | null,
): void {
  let cur: SoftClipPlane | null = clip;
  while (cur) {
    const d0 = f(dotProduct(pv0.position, cur.normal) - cur.dist);
    const d1 = f(dotProduct(pv1.position, cur.normal) - cur.dist);

    if (d0 >= 0) {
      // point 0 is unclipped
      if (d1 >= 0) {
        // both points are unclipped
        cur = cur.next;
        continue;
      }

      // only point 1 is clipped; don't cache clipped edges
      cacheMode = CACHE_UNCACHEABLE;

      const frac = f(d0 / f(d0 - d1));
      const clipvert: SoftVertex = {
        position: [
          f(pv0.position[0] + f(frac * f(pv1.position[0] - pv0.position[0]))),
          f(pv0.position[1] + f(frac * f(pv1.position[1] - pv0.position[1]))),
          f(pv0.position[2] + f(frac * f(pv1.position[2] - pv0.position[2]))),
        ],
      };

      if (cur.leftedge) {
        r_leftclipped = true;
        r_leftexit = copyVertex(clipvert);
      } else if (cur.rightedge) {
        r_rightclipped = true;
        r_rightexit = copyVertex(clipvert);
      }

      rClipEdge(state, pv0, clipvert, cur.next);
      return;
    } else {
      // point 0 is clipped
      if (d1 < 0) {
        // both points are clipped; cache fully clipped edges
        if (!r_leftclipped) {
          cacheMode = CACHE_FULLY_CLIPPED;
        }
        return;
      }

      // only point 0 is clipped
      r_lastvertvalid = false;

      // don't cache partially clipped edges
      cacheMode = CACHE_UNCACHEABLE;

      const frac = f(d0 / f(d0 - d1));
      const clipvert: SoftVertex = {
        position: [
          f(pv0.position[0] + f(frac * f(pv1.position[0] - pv0.position[0]))),
          f(pv0.position[1] + f(frac * f(pv1.position[1] - pv0.position[1]))),
          f(pv0.position[2] + f(frac * f(pv1.position[2] - pv0.position[2]))),
        ],
      };

      if (cur.leftedge) {
        r_leftclipped = true;
        r_leftenter = copyVertex(clipvert);
      } else if (cur.rightedge) {
        r_rightclipped = true;
        r_rightenter = copyVertex(clipvert);
      }

      rClipEdge(state, clipvert, pv1, cur.next);
      return;
    }
  }

  // add the edge
  rEmitEdge(state, pv0, pv1);
}

/**
 * Port of ref_soft/r_rast.c:R_EmitCachedEdge.
 */
export function rEmitCachedEdge(state: SoftState): void {
  const pedge_t = state.r_edges[r_pedge!.cachedEdgeIndex]!;
  const surfIndex = state.surfaces[state.surface_p]!.index;

  if (pedge_t.surfs[0] === 0) {
    pedge_t.surfs[0] = surfIndex;
  } else {
    pedge_t.surfs[1] = surfIndex;
  }

  if (pedge_t.nearzi > r_nearzi) {
    // for mipmap finding
    r_nearzi = pedge_t.nearzi;
  }

  r_emitted = 1;
}

/**
 * Port of ref_soft/r_rast.c:R_RenderFace.
 */
export function rRenderFace(state: SoftState, fa: SoftSurface, clipflags: number): void {
  // translucent surfaces are not drawn by the edge renderer
  if (fa.texinfo.flags & (TEX_SURF_TRANS33 | TEX_SURF_TRANS66)) {
    fa.nextalphasurface = state.r_alpha_surfaces;
    state.r_alpha_surfaces = fa;
    return;
  }

  // sky surfaces encountered in the world will cause the
  // environment box surfaces to be emitted
  if (fa.texinfo.flags & TEX_SURF_SKY) {
    rEmitSkyBox(state);
    return;
  }

  // skip out if no more surfs
  if (state.surface_p >= state.surf_max) {
    state.r_outofsurfaces = (state.r_outofsurfaces + 1) | 0;
    return;
  }

  // ditto if not enough edges left
  if (state.edge_p + fa.numedges + 4 >= state.edge_max) {
    state.r_outofedges = (state.r_outofedges + fa.numedges) | 0;
    return;
  }

  state.c_faceclip = (state.c_faceclip + 1) | 0;

  // set up clip planes
  let pclip: SoftClipPlane | null = null;
  for (let i = 3, mask = 0x08; i >= 0; i--, mask >>= 1) {
    if (clipflags & mask) {
      const cp = state.view_clipplanes[i]!;
      cp.next = pclip;
      pclip = cp;
    }
  }

  // push the edges through
  r_emitted = 0;
  r_nearzi = 0;
  r_nearzionly = false;
  makeleftedge = false;
  makerightedge = false;
  const model = state.currentmodel!;
  const pedges = model.edges;
  const surfedges = model.surfedges;
  const vertbase = state.r_pcurrentvertbase;
  const frameMasked = state.r_framecount & FRAMECOUNT_MASK;
  r_lastvertvalid = false;

  for (let i = 0; i < fa.numedges; i++) {
    let lindex = surfedges[fa.firstedge + i]!;
    const reversed = lindex <= 0;
    if (reversed) {
      lindex = -lindex;
    }

    const edgeRec = pedges[lindex]!;
    r_pedge = edgeRec;

    // if the edge is cached, we can just reuse the edge
    if (!state.insubmodel) {
      if (edgeRec.cachedClipFrame !== 0 && edgeRec.cachedClipFrame === frameMasked) {
        r_lastvertvalid = false;
        continue;
      }

      if (
        edgeRec.cachedEdgeIndex >= 0 &&
        state.edge_p > edgeRec.cachedEdgeIndex &&
        state.r_edges[edgeRec.cachedEdgeIndex]!.owner === edgeRec
      ) {
        rEmitCachedEdge(state);
        r_lastvertvalid = false;
        continue;
      }
    }

    // assume it's cacheable
    cacheIndex = state.edge_p;
    cacheMode = CACHE_INDEX;
    r_leftclipped = false;
    r_rightclipped = false;
    if (!reversed) {
      rClipEdge(state, vertbase[edgeRec.v0]!, vertbase[edgeRec.v1]!, pclip);
    } else {
      rClipEdge(state, vertbase[edgeRec.v1]!, vertbase[edgeRec.v0]!, pclip);
    }

    if (cacheMode === CACHE_FULLY_CLIPPED) {
      edgeRec.cachedEdgeIndex = -1;
      edgeRec.cachedEdgeReversed = reversed;
      edgeRec.cachedClipFrame = frameMasked;
    } else if (cacheMode === CACHE_UNCACHEABLE) {
      edgeRec.cachedEdgeIndex = -1;
      edgeRec.cachedEdgeReversed = false;
      edgeRec.cachedClipFrame = 0;
    } else {
      edgeRec.cachedEdgeIndex = cacheIndex;
      edgeRec.cachedEdgeReversed = reversed;
      edgeRec.cachedClipFrame = 0;
    }

    if (r_leftclipped) {
      makeleftedge = true;
    }
    if (r_rightclipped) {
      makerightedge = true;
    }
    r_lastvertvalid = true;
  }

  // if there was a clip off the left edge, add that edge too
  if (makeleftedge) {
    r_pedge = createDummyEdgeRec();
    r_lastvertvalid = false;
    rClipEdge(state, r_leftexit, r_leftenter, pclip ? pclip.next : null);
  }

  // if there was a clip off the right edge, get the right r_nearzi
  if (makerightedge) {
    r_pedge = createDummyEdgeRec();
    r_lastvertvalid = false;
    r_nearzionly = true;
    rClipEdge(state, r_rightexit, r_rightenter, state.view_clipplanes[1]!.next);
  }

  // if no edges made it out, return without posting the surface
  if (r_emitted === 0) {
    return;
  }

  state.r_polycount = (state.r_polycount + 1) | 0;

  const surf = state.surfaces[state.surface_p]!;
  surf.msurf = fa;
  surf.nearzi = r_nearzi;
  surf.flags = fa.flags;
  surf.insubmodel = state.insubmodel;
  surf.spanstate = 0;
  surf.entity = state.currententity;
  surf.key = state.r_currentkey;
  state.r_currentkey = (state.r_currentkey + 1) | 0;
  surf.spans = null;

  const pplane = fa.plane;
  transformVector(pplane.normal, scratchNormal, state.vright, state.vup, state.vpn);
  const distinv = f(1.0 / f(pplane.dist - dotProduct(state.modelorg, pplane.normal)));

  surf.d_zistepu = f(f(scratchNormal[0] * state.xscaleinv) * distinv);
  surf.d_zistepv = f(f(-scratchNormal[1] * state.yscaleinv) * distinv);
  surf.d_ziorigin = f(
    f(f(scratchNormal[2] * distinv) - f(state.xcenter * surf.d_zistepu)) -
      f(state.ycenter * surf.d_zistepv),
  );

  state.surface_p = (state.surface_p + 1) | 0;
}

/**
 * Port of ref_soft/r_rast.c:R_RenderBmodelFace.
 */
export function rRenderBmodelFace(
  state: SoftState,
  pedges: SoftBEdge | null,
  psurf: SoftSurface,
): void {
  if (psurf.texinfo.flags & (TEX_SURF_TRANS33 | TEX_SURF_TRANS66)) {
    psurf.nextalphasurface = state.r_alpha_surfaces;
    state.r_alpha_surfaces = psurf;
    return;
  }

  // skip out if no more surfs
  if (state.surface_p >= state.surf_max) {
    state.r_outofsurfaces = (state.r_outofsurfaces + 1) | 0;
    return;
  }

  // ditto if not enough edges left
  if (state.edge_p + psurf.numedges + 4 >= state.edge_max) {
    state.r_outofedges = (state.r_outofedges + psurf.numedges) | 0;
    return;
  }

  state.c_faceclip = (state.c_faceclip + 1) | 0;

  // dummy edge rec to give the caching mechanism someplace to write to
  const tedge = createDummyEdgeRec();
  r_pedge = tedge;

  // set up clip planes
  let pclip: SoftClipPlane | null = null;
  for (let i = 3, mask = 0x08; i >= 0; i--, mask >>= 1) {
    if (state.r_clipflags & mask) {
      const cp = state.view_clipplanes[i]!;
      cp.next = pclip;
      pclip = cp;
    }
  }

  // push the edges through
  r_emitted = 0;
  r_nearzi = 0;
  r_nearzionly = false;
  makeleftedge = false;
  makerightedge = false;
  r_lastvertvalid = false;

  for (let cur = pedges; cur; cur = cur.pnext) {
    r_leftclipped = false;
    r_rightclipped = false;
    rClipEdge(state, cur.v[0], cur.v[1], pclip);

    if (r_leftclipped) {
      makeleftedge = true;
    }
    if (r_rightclipped) {
      makerightedge = true;
    }
  }

  // if there was a clip off the left edge, add that edge too
  if (makeleftedge) {
    r_pedge = tedge;
    rClipEdge(state, r_leftexit, r_leftenter, pclip ? pclip.next : null);
  }

  // if there was a clip off the right edge, get the right r_nearzi
  if (makerightedge) {
    r_pedge = tedge;
    r_nearzionly = true;
    rClipEdge(state, r_rightexit, r_rightenter, state.view_clipplanes[1]!.next);
  }

  // if no edges made it out, return without posting the surface
  if (r_emitted === 0) {
    return;
  }

  state.r_polycount = (state.r_polycount + 1) | 0;

  const surf = state.surfaces[state.surface_p]!;
  surf.msurf = psurf;
  surf.nearzi = r_nearzi;
  surf.flags = psurf.flags;
  surf.insubmodel = true;
  surf.spanstate = 0;
  surf.entity = state.currententity;
  surf.key = state.r_currentbkey;
  surf.spans = null;

  const pplane = psurf.plane;
  transformVector(pplane.normal, scratchNormal, state.vright, state.vup, state.vpn);
  const distinv = f(1.0 / f(pplane.dist - dotProduct(state.modelorg, pplane.normal)));

  surf.d_zistepu = f(f(scratchNormal[0] * state.xscaleinv) * distinv);
  surf.d_zistepv = f(f(-scratchNormal[1] * state.yscaleinv) * distinv);
  surf.d_ziorigin = f(
    f(f(scratchNormal[2] * distinv) - f(state.xcenter * surf.d_zistepu)) -
      f(state.ycenter * surf.d_zistepv),
  );

  state.surface_p = (state.surface_p + 1) | 0;
}

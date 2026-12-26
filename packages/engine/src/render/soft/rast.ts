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

const f = Math.fround;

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

const clipVertPool: SoftVertex[] = Array.from({ length: 16 }, () => ({
  position: [0, 0, 0],
}));
const DUMMY_EDGE_REC: SoftEdgeRec = {
  v0: 0,
  v1: 0,
  cachedEdgeIndex: -1,
  cachedEdgeReversed: false,
  cachedClipFrame: 0,
};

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
  const rorg = state.r_origin;
  const rorg0 = rorg[0], rorg1 = rorg[1], rorg2 = rorg[2];
  for (let i = 0; i < 6; i++) {
    const tex = state.r_skytexinfo[i]!;
    const v0 = tex.vecs[0];
    const v1 = tex.vecs[1];
    tex.vecs[0][3] = f(-f(f(f(rorg0 * v0[0]) + f(rorg1 * v0[1])) + f(rorg2 * v0[2])));
    tex.vecs[1][3] = f(-f(f(f(rorg0 * v1[0]) + f(rorg1 * v1[1])) + f(rorg2 * v1[2])));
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
  const morg = state.modelorg;
  const m0 = morg[0], m1 = morg[1], m2 = morg[2];
  const vr = state.vright;
  const vu = state.vup;
  const vn = state.vpn;
  const xscale = state.xscale;
  const yscale = state.yscale;
  const xcenter = state.xcenter;
  const ycenter = state.ycenter;
  const fvrectx_adj = refdef.fvrectx_adj;
  const fvrectright_adj = refdef.fvrectright_adj;
  const fvrecty_adj = refdef.fvrecty_adj;
  const fvrectbottom_adj = refdef.fvrectbottom_adj;
  const nearClip = f(NEAR_CLIP);

  if (r_lastvertvalid) {
    u0 = r_u1;
    v0 = r_v1;
    lzi0 = r_lzi1;
    ceilv0 = r_ceilv1;
  } else {
    const world = pv0.position;
    const lx = f(world[0] - m0);
    const ly = f(world[1] - m1);
    const lz = f(world[2] - m2);
    const tx = f(f(f(lx * vr[0]) + f(ly * vr[1])) + f(lz * vr[2]));
    const ty = f(f(f(lx * vu[0]) + f(ly * vu[1])) + f(lz * vu[2]));
    let tz = f(f(f(lx * vn[0]) + f(ly * vn[1])) + f(lz * vn[2]));

    if (tz < nearClip) {
      tz = nearClip;
    }

    lzi0 = f(1.0 / tz);

    u0 = f(xcenter + f(f(xscale * lzi0) * tx));
    if (u0 < fvrectx_adj) {
      u0 = fvrectx_adj;
    }
    if (u0 > fvrectright_adj) {
      u0 = fvrectright_adj;
    }

    v0 = f(ycenter - f(f(yscale * lzi0) * ty));
    if (v0 < fvrecty_adj) {
      v0 = fvrecty_adj;
    }
    if (v0 > fvrectbottom_adj) {
      v0 = fvrectbottom_adj;
    }

    ceilv0 = Math.trunc(Math.ceil(v0)) | 0;
  }

  const world1 = pv1.position;
  const lx1 = f(world1[0] - m0);
  const ly1 = f(world1[1] - m1);
  const lz1 = f(world1[2] - m2);
  const tx1 = f(f(f(lx1 * vr[0]) + f(ly1 * vr[1])) + f(lz1 * vr[2]));
  const ty1 = f(f(f(lx1 * vu[0]) + f(ly1 * vu[1])) + f(lz1 * vu[2]));
  let tz1 = f(f(f(lx1 * vn[0]) + f(ly1 * vn[1])) + f(lz1 * vn[2]));

  if (tz1 < nearClip) {
    tz1 = nearClip;
  }

  const lzi1 = f(1.0 / tz1);
  r_lzi1 = lzi1;

  let u1 = f(xcenter + f(f(xscale * lzi1) * tx1));
  if (u1 < fvrectx_adj) {
    u1 = fvrectx_adj;
  }
  if (u1 > fvrectright_adj) {
    u1 = fvrectright_adj;
  }
  r_u1 = u1;

  let v1 = f(ycenter - f(f(yscale * lzi1) * ty1));
  if (v1 < fvrecty_adj) {
    v1 = fvrecty_adj;
  }
  if (v1 > fvrectbottom_adj) {
    v1 = fvrectbottom_adj;
  }
  r_v1 = v1;

  if (lzi1 > lzi0) {
    lzi0 = lzi1;
  }

  if (lzi0 > r_nearzi) {
    r_nearzi = lzi0;
  }

  if (r_nearzionly) {
    return;
  }

  r_emitted = 1;

  const ceilv1 = Math.trunc(Math.ceil(v1)) | 0;
  r_ceilv1 = ceilv1;

  if (ceilv0 === ceilv1) {
    if (cacheMode !== CACHE_UNCACHEABLE) {
      cacheMode = CACHE_FULLY_CLIPPED;
    }
    return;
  }

  const side = ceilv0 > ceilv1 ? 1 : 0;

  const edgeIdx = state.edge_p;
  state.edge_p = (edgeIdx + 1) | 0;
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
    v = ceilv0;
    v2 = (ceilv1 - 1) | 0;

    edge.surfs[0] = surfIndex;
    edge.surfs[1] = 0;

    u_step = f(f(u1 - u0) / f(v1 - v0));
    u = f(u0 + f(f(f(v) - v0) * u_step));
  } else {
    v2 = (ceilv0 - 1) | 0;
    v = ceilv1;

    edge.surfs[0] = 0;
    edge.surfs[1] = surfIndex;

    u_step = f(f(u0 - u1) / f(v0 - v1));
    u = f(u1 + f(f(f(v) - v1) * u_step));
  }

  edge.u_step = Math.trunc(f(u_step * 0x100000)) | 0;
  edge.u = Math.trunc(f(f(u * 0x100000) + 0xfffff)) | 0;

  if (edge.u < refdef.vrect_x_adj_shift20) {
    edge.u = refdef.vrect_x_adj_shift20;
  }
  if (edge.u > refdef.vrectright_adj_shift20) {
    edge.u = refdef.vrectright_adj_shift20;
  }

  let u_check = edge.u;
  if (edge.surfs[0] !== 0) {
    u_check = (u_check + 1) | 0;
  }

  const newedges = state.newedges;
  const head = newedges[v];
  if (!head || head.u >= u_check) {
    edge.next = head ?? null;
    newedges[v] = edge;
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

function clipEdgeAt(
  state: SoftState,
  pv0: SoftVertex,
  pv1: SoftVertex,
  clip: SoftClipPlane | null,
  depth: number,
): void {
  let cur: SoftClipPlane | null = clip;
  const p0 = pv0.position;
  const p1 = pv1.position;
  const p0x = p0[0], p0y = p0[1], p0z = p0[2];
  const p1x = p1[0], p1y = p1[1], p1z = p1[2];

  while (cur) {
    const cn = cur.normal;
    const cdist = cur.dist;
    const d0 = f(f(f(f(p0x * cn[0]) + f(p0y * cn[1])) + f(p0z * cn[2])) - cdist);
    const d1 = f(f(f(f(p1x * cn[0]) + f(p1y * cn[1])) + f(p1z * cn[2])) - cdist);

    if (d0 >= 0) {
      if (d1 >= 0) {
        cur = cur.next;
        continue;
      }

      cacheMode = CACHE_UNCACHEABLE;

      const frac = f(d0 / f(d0 - d1));
      const clipvert = clipVertPool[depth]!;
      const cx = f(p0x + f(frac * f(p1x - p0x)));
      const cy = f(p0y + f(frac * f(p1y - p0y)));
      const cz = f(p0z + f(frac * f(p1z - p0z)));
      clipvert.position[0] = cx;
      clipvert.position[1] = cy;
      clipvert.position[2] = cz;

      if (cur.leftedge) {
        r_leftclipped = true;
        r_leftexit.position[0] = cx;
        r_leftexit.position[1] = cy;
        r_leftexit.position[2] = cz;
      } else if (cur.rightedge) {
        r_rightclipped = true;
        r_rightexit.position[0] = cx;
        r_rightexit.position[1] = cy;
        r_rightexit.position[2] = cz;
      }

      clipEdgeAt(state, pv0, clipvert, cur.next, depth + 1);
      return;
    } else {
      if (d1 < 0) {
        if (!r_leftclipped) {
          cacheMode = CACHE_FULLY_CLIPPED;
        }
        return;
      }

      r_lastvertvalid = false;
      cacheMode = CACHE_UNCACHEABLE;

      const frac = f(d0 / f(d0 - d1));
      const clipvert = clipVertPool[depth]!;
      const cx = f(p0x + f(frac * f(p1x - p0x)));
      const cy = f(p0y + f(frac * f(p1y - p0y)));
      const cz = f(p0z + f(frac * f(p1z - p0z)));
      clipvert.position[0] = cx;
      clipvert.position[1] = cy;
      clipvert.position[2] = cz;

      if (cur.leftedge) {
        r_leftclipped = true;
        r_leftenter.position[0] = cx;
        r_leftenter.position[1] = cy;
        r_leftenter.position[2] = cz;
      } else if (cur.rightedge) {
        r_rightclipped = true;
        r_rightenter.position[0] = cx;
        r_rightenter.position[1] = cy;
        r_rightenter.position[2] = cz;
      }

      clipEdgeAt(state, clipvert, pv1, cur.next, depth + 1);
      return;
    }
  }

  rEmitEdge(state, pv0, pv1);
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
  clipEdgeAt(state, pv0, pv1, clip, 0);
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
    r_pedge = DUMMY_EDGE_REC;
    r_lastvertvalid = false;
    rClipEdge(state, r_leftexit, r_leftenter, pclip ? pclip.next : null);
  }

  // if there was a clip off the right edge, get the right r_nearzi
  if (makerightedge) {
    r_pedge = DUMMY_EDGE_REC;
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
  const pn = pplane.normal;
  const vr = state.vright;
  const vu = state.vup;
  const vn = state.vpn;
  const morg = state.modelorg;
  const nx = f(f(f(pn[0] * vr[0]) + f(pn[1] * vr[1])) + f(pn[2] * vr[2]));
  const ny = f(f(f(pn[0] * vu[0]) + f(pn[1] * vu[1])) + f(pn[2] * vu[2]));
  const nz = f(f(f(pn[0] * vn[0]) + f(pn[1] * vn[1])) + f(pn[2] * vn[2]));
  const mdot = f(f(f(morg[0] * pn[0]) + f(morg[1] * pn[1])) + f(morg[2] * pn[2]));
  const distinv = f(1.0 / f(pplane.dist - mdot));

  surf.d_zistepu = f(f(nx * state.xscaleinv) * distinv);
  surf.d_zistepv = f(f(-ny * state.yscaleinv) * distinv);
  surf.d_ziorigin = f(
    f(f(nz * distinv) - f(state.xcenter * surf.d_zistepu)) -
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
  r_pedge = DUMMY_EDGE_REC;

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
    r_pedge = DUMMY_EDGE_REC;
    rClipEdge(state, r_leftexit, r_leftenter, pclip ? pclip.next : null);
  }

  // if there was a clip off the right edge, get the right r_nearzi
  if (makerightedge) {
    r_pedge = DUMMY_EDGE_REC;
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
  const pn = pplane.normal;
  const vr = state.vright;
  const vu = state.vup;
  const vn = state.vpn;
  const morg = state.modelorg;
  const nx = f(f(f(pn[0] * vr[0]) + f(pn[1] * vr[1])) + f(pn[2] * vr[2]));
  const ny = f(f(f(pn[0] * vu[0]) + f(pn[1] * vu[1])) + f(pn[2] * vu[2]));
  const nz = f(f(f(pn[0] * vn[0]) + f(pn[1] * vn[1])) + f(pn[2] * vn[2]));
  const mdot = f(f(f(morg[0] * pn[0]) + f(morg[1] * pn[1])) + f(morg[2] * pn[2]));
  const distinv = f(1.0 / f(pplane.dist - mdot));

  surf.d_zistepu = f(f(nx * state.xscaleinv) * distinv);
  surf.d_zistepv = f(f(-ny * state.yscaleinv) * distinv);
  surf.d_ziorigin = f(
    f(f(nz * distinv) - f(state.xcenter * surf.d_zistepu)) -
      f(state.ycenter * surf.d_zistepv),
  );

  state.surface_p = (state.surface_p + 1) | 0;
}

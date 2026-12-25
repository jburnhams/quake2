import { rDrawBEntitiesOnList, rRenderWorld, rRotateBmodel } from './bsp.js';
import { vectorCopy, vectorScale, vectorSubtract, type Vec3 } from './math.js';
import {
  SURF_DRAWBACKGROUND,
  SURF_DRAWSKYBOX,
  SURF_DRAWTURB,
  TEX_SURF_FLOWING,
  TEX_SURF_WARP,
  type SoftSurface,
} from './model.js';
import { dDrawSpans16, dDrawZSpans, nonTurbulent8, turbulent8 } from './scan.js';
import {
  MAXSPANS,
  RDF_NOWORLDMODEL,
  type SoftEdge,
  type SoftSpan,
  type SoftState,
  type SoftSurf,
} from './state.js';
import { dCacheSurface, dMipLevelForScale } from './surf.js';

const f = Math.fround;

// Module-level span scanning & surface filling state (mirrors r_edge.c statics/globals)
let pdrawfunc: (state: SoftState) => void = rGenerateSpans;
let miplevel = 0;

let spanPool: SoftSpan[] = [];
let span_p = 0;
let max_span_p = 0;

let pface: SoftSurface | null = null;
const transformed_modelorg: Vec3 = [0, 0, 0];
const world_transformed_modelorg: Vec3 = [0, 0, 0];
const local_modelorg: Vec3 = [0, 0, 0];
const scratchTemp1: Vec3 = [0, 0, 0];
const scratchSaxis: Vec3 = [0, 0, 0];
const scratchTaxis: Vec3 = [0, 0, 0];

function allocSpan(): SoftSpan {
  if (span_p >= spanPool.length) {
    const span: SoftSpan = { u: 0, v: 0, count: 0, pnext: null };
    spanPool.push(span);
    span_p++;
    return span;
  }
  return spanPool[span_p++]!;
}

function ensureSpanPool(minSize: number): void {
  while (spanPool.length < minSize) {
    spanPool.push({ u: 0, v: 0, count: 0, pnext: null });
  }
}

/**
 * Port of ref_soft/r_edge.c:R_BeginEdgeFrame.
 */
export function rBeginEdgeFrame(state: SoftState): void {
  state.edge_p = 0;
  state.edge_max = state.r_numallocatededges;

  state.surface_p = 2; // background is surface 1, surface 0 is a dummy
  const bg = state.surfaces[1]!;
  bg.spans = null; // no background spans yet
  bg.flags = SURF_DRAWBACKGROUND;

  // put the background behind everything in the world
  if (state.cvars.sw_draworder !== 0) {
    pdrawfunc = rGenerateSpansBackward;
    bg.key = 0;
    state.r_currentkey = 1;
  } else {
    pdrawfunc = rGenerateSpans;
    bg.key = 0x7fffffff;
    state.r_currentkey = 0;
  }

  for (let v = state.r_refdef.vrect.y; v < state.r_refdef.vrectbottom; v++) {
    state.newedges[v] = null;
    state.removeedges[v] = null;
  }
}

/**
 * Port of ref_soft/r_edge.c:R_InsertNewEdges (!id386 portable path).
 */
function rInsertNewEdges(edgestoadd: SoftEdge, edgelist: SoftEdge): void {
  let toAdd: SoftEdge | null = edgestoadd;
  let list: SoftEdge = edgelist;

  while (toAdd) {
    const next_edge: SoftEdge | null = toAdd.next;

    while (list.u < toAdd.u) {
      list = list.next!;
    }

    // insert toAdd before list
    toAdd.next = list;
    toAdd.prev = list.prev;
    list.prev!.next = toAdd;
    list.prev = toAdd;

    toAdd = next_edge;
  }
}

/**
 * Port of ref_soft/r_edge.c:R_RemoveEdges (!id386 portable path).
 */
function rRemoveEdges(pedge: SoftEdge): void {
  let cur: SoftEdge | null = pedge;
  while (cur) {
    cur.next!.prev = cur.prev;
    cur.prev!.next = cur.next;
    cur = cur.nextremove;
  }
}

/**
 * Port of ref_soft/r_edge.c:R_StepActiveU (!id386 portable path).
 */
function rStepActiveU(state: SoftState, startEdge: SoftEdge): void {
  let pedge: SoftEdge = startEdge;
  const edge_aftertail = state.edge_aftertail;
  const edge_tail = state.edge_tail;

  while (true) {
    pedge.u = (pedge.u + pedge.u_step) | 0;
    if (pedge.u < pedge.prev!.u) {
      if (pedge === edge_aftertail) {
        return;
      }

      // push it back to keep it sorted
      const pnext_edge = pedge.next!;

      // pull the edge out of the edge list
      pedge.next!.prev = pedge.prev;
      pedge.prev!.next = pedge.next;

      // find out where the edge goes in the edge list
      let pwedge = pedge.prev!.prev!;
      while (pwedge.prev && pwedge.u > pedge.u) {
        pwedge = pwedge.prev;
      }

      // put the edge back into the edge list
      pedge.next = pwedge.next;
      pedge.prev = pwedge;
      pedge.next!.prev = pedge;
      pwedge.next = pedge;

      pedge = pnext_edge;
      if (pedge === edge_tail) {
        return;
      }
      continue;
    }

    pedge = pedge.next!;
  }
}

/**
 * Port of ref_soft/r_edge.c:R_CleanupSpan.
 */
function rCleanupSpan(state: SoftState): void {
  const bg = state.surfaces[1]!;
  let surf = bg.next!;
  const iu = state.edge_tail_u_shift20;

  if (iu > surf.last_u) {
    const span = allocSpan();
    span.u = surf.last_u;
    span.count = (iu - span.u) | 0;
    span.v = state.current_iv;
    span.pnext = surf.spans;
    surf.spans = span;
  }

  // reset spanstate for all surfaces in the surface stack
  do {
    surf.spanstate = 0;
    surf = surf.next!;
  } while (surf !== bg);
}

/**
 * Port of ref_soft/r_edge.c:R_LeadingEdgeBackwards.
 */
function rLeadingEdgeBackwards(state: SoftState, edge: SoftEdge): void {
  const surf = state.surfaces[edge.surfs[1]]!;

  surf.spanstate = (surf.spanstate + 1) | 0;
  if (surf.spanstate !== 1) {
    return;
  }

  let surf2 = state.surfaces[1]!.next!;
  let isNewTop = false;

  if (surf.key > surf2.key) {
    isNewTop = true;
  } else if (surf.insubmodel && surf.key === surf2.key) {
    // two bmodels in the same leaf
    isNewTop = true;
  }

  if (!isNewTop) {
    while (true) {
      do {
        surf2 = surf2.next!;
      } while (surf.key < surf2.key);

      if (surf.key === surf2.key && !surf.insubmodel) {
        continue;
      }
      break;
    }
  } else {
    // emit a span (obscures current top)
    const iu = edge.u >> 20;
    if (iu > surf2.last_u) {
      const span = allocSpan();
      span.u = surf2.last_u;
      span.count = (iu - span.u) | 0;
      span.v = state.current_iv;
      span.pnext = surf2.spans;
      surf2.spans = span;
    }

    // set last_u on the new span
    surf.last_u = iu;
  }

  // insert before surf2
  surf.next = surf2;
  surf.prev = surf2.prev;
  surf2.prev!.next = surf;
  surf2.prev = surf;
}

/**
 * Port of ref_soft/r_edge.c:R_TrailingEdge.
 */
function rTrailingEdge(state: SoftState, surf: SoftSurf, edge: SoftEdge): void {
  surf.spanstate = (surf.spanstate - 1) | 0;
  if (surf.spanstate !== 0) {
    return;
  }

  if (surf === state.surfaces[1]!.next) {
    // emit a span (current top going away)
    const iu = edge.u >> 20;
    if (iu > surf.last_u) {
      const span = allocSpan();
      span.u = surf.last_u;
      span.count = (iu - span.u) | 0;
      span.v = state.current_iv;
      span.pnext = surf.spans;
      surf.spans = span;
    }

    // set last_u on the surface below
    surf.next!.last_u = iu;
  }

  surf.prev!.next = surf.next;
  surf.next!.prev = surf.prev;
}

/**
 * Port of ref_soft/r_edge.c:R_LeadingEdge (!id386 portable path).
 */
function rLeadingEdge(state: SoftState, edge: SoftEdge): void {
  if (edge.surfs[1] === 0) {
    return;
  }

  const surf = state.surfaces[edge.surfs[1]]!;
  surf.spanstate = (surf.spanstate + 1) | 0;
  if (surf.spanstate !== 1) {
    return;
  }

  let surf2 = state.surfaces[1]!.next!;
  let isNewTop = false;

  if (surf.key < surf2.key) {
    isNewTop = true;
  } else if (surf.insubmodel && surf.key === surf2.key) {
    // two bmodels in the same leaf; sort on 1/z
    const fu = f(f((edge.u - 0xfffff) | 0) * (1.0 / 0x100000));
    const newzi = f(f(surf.d_ziorigin + f(state.fv * surf.d_zistepv)) + f(fu * surf.d_zistepu));
    const newzibottom = f(newzi * f(0.99));
    const testzi = f(
      f(surf2.d_ziorigin + f(state.fv * surf2.d_zistepv)) + f(fu * surf2.d_zistepu),
    );

    if (newzibottom >= testzi) {
      isNewTop = true;
    } else {
      const newzitop = f(newzi * f(1.01));
      if (newzitop >= testzi && surf.d_zistepu >= surf2.d_zistepu) {
        isNewTop = true;
      }
    }
  }

  if (!isNewTop) {
    while (true) {
      do {
        surf2 = surf2.next!;
      } while (surf.key > surf2.key);

      if (surf.key === surf2.key) {
        if (!surf.insubmodel) {
          continue;
        }

        // two bmodels in the same leaf; sort on 1/z
        const fu = f(f((edge.u - 0xfffff) | 0) * (1.0 / 0x100000));
        const newzi = f(
          f(surf.d_ziorigin + f(state.fv * surf.d_zistepv)) + f(fu * surf.d_zistepu),
        );
        const newzibottom = f(newzi * f(0.99));
        const testzi = f(
          f(surf2.d_ziorigin + f(state.fv * surf2.d_zistepv)) + f(fu * surf2.d_zistepu),
        );

        if (newzibottom >= testzi) {
          break;
        }

        const newzitop = f(newzi * f(1.01));
        if (newzitop >= testzi && surf.d_zistepu >= surf2.d_zistepu) {
          break;
        }

        continue;
      }

      break;
    }
  } else {
    // emit a span (obscures current top)
    const iu = edge.u >> 20;
    if (iu > surf2.last_u) {
      const span = allocSpan();
      span.u = surf2.last_u;
      span.count = (iu - span.u) | 0;
      span.v = state.current_iv;
      span.pnext = surf2.spans;
      surf2.spans = span;
    }

    // set last_u on the new span
    surf.last_u = iu;
  }

  // insert before surf2
  surf.next = surf2;
  surf.prev = surf2.prev;
  surf2.prev!.next = surf;
  surf2.prev = surf;
}

/**
 * Port of ref_soft/r_edge.c:R_GenerateSpans (!id386 portable path).
 */
function rGenerateSpans(state: SoftState): void {
  const surfaces = state.surfaces;
  const bg = surfaces[1]!;
  bg.next = bg;
  bg.prev = bg;
  bg.last_u = state.edge_head_u_shift20;

  const edge_tail = state.edge_tail;
  const current_iv = state.current_iv;
  const fv = state.fv;
  const f99 = f(0.99);
  const f101 = f(1.01);
  const invShift20 = 1.0 / 0x100000;

  for (let edge = state.edge_head.next!; edge !== edge_tail; edge = edge.next!) {
    const s0 = edge.surfs[0];
    const s1 = edge.surfs[1];

    if (s0 !== 0) {
      const surf = surfaces[s0]!;
      const ns = (surf.spanstate - 1) | 0;
      surf.spanstate = ns;
      if (ns === 0) {
        if (surf === bg.next) {
          const iu = edge.u >> 20;
          if (iu > surf.last_u) {
            const span = span_p < spanPool.length ? spanPool[span_p++]! : allocSpan();
            span.u = surf.last_u;
            span.count = (iu - span.u) | 0;
            span.v = current_iv;
            span.pnext = surf.spans;
            surf.spans = span;
          }
          surf.next!.last_u = iu;
        }
        surf.prev!.next = surf.next;
        surf.next!.prev = surf.prev;
      }
      if (s1 === 0) {
        continue;
      }
    }

    if (s1 === 0) {
      continue;
    }

    const surf = surfaces[s1]!;
    const ns = (surf.spanstate + 1) | 0;
    surf.spanstate = ns;
    if (ns !== 1) {
      continue;
    }

    let surf2 = bg.next!;
    let isNewTop = false;
    const surfKey = surf.key;

    if (surfKey < surf2.key) {
      isNewTop = true;
    } else if (surf.insubmodel && surfKey === surf2.key) {
      const fu = f(f((edge.u - 0xfffff) | 0) * invShift20);
      const newzi = f(f(surf.d_ziorigin + f(fv * surf.d_zistepv)) + f(fu * surf.d_zistepu));
      const newzibottom = f(newzi * f99);
      const testzi = f(
        f(surf2.d_ziorigin + f(fv * surf2.d_zistepv)) + f(fu * surf2.d_zistepu),
      );
      if (newzibottom >= testzi) {
        isNewTop = true;
      } else {
        const newzitop = f(newzi * f101);
        if (newzitop >= testzi && surf.d_zistepu >= surf2.d_zistepu) {
          isNewTop = true;
        }
      }
    }

    if (!isNewTop) {
      while (true) {
        do {
          surf2 = surf2.next!;
        } while (surfKey > surf2.key);

        if (surfKey === surf2.key) {
          if (!surf.insubmodel) {
            continue;
          }
          const fu = f(f((edge.u - 0xfffff) | 0) * invShift20);
          const newzi = f(
            f(surf.d_ziorigin + f(fv * surf.d_zistepv)) + f(fu * surf.d_zistepu),
          );
          const newzibottom = f(newzi * f99);
          const testzi = f(
            f(surf2.d_ziorigin + f(fv * surf2.d_zistepv)) + f(fu * surf2.d_zistepu),
          );
          if (newzibottom >= testzi) {
            break;
          }
          const newzitop = f(newzi * f101);
          if (newzitop >= testzi && surf.d_zistepu >= surf2.d_zistepu) {
            break;
          }
          continue;
        }
        break;
      }
    } else {
      const iu = edge.u >> 20;
      if (iu > surf2.last_u) {
        const span = span_p < spanPool.length ? spanPool[span_p++]! : allocSpan();
        span.u = surf2.last_u;
        span.count = (iu - span.u) | 0;
        span.v = current_iv;
        span.pnext = surf2.spans;
        surf2.spans = span;
      }
      surf.last_u = iu;
    }

    surf.next = surf2;
    surf.prev = surf2.prev;
    surf2.prev!.next = surf;
    surf2.prev = surf;
  }

  rCleanupSpan(state);
}

/**
 * Port of ref_soft/r_edge.c:R_GenerateSpansBackward.
 */
function rGenerateSpansBackward(state: SoftState): void {
  const bg = state.surfaces[1]!;
  bg.next = bg;
  bg.prev = bg;
  bg.last_u = state.edge_head_u_shift20;

  const edge_tail = state.edge_tail;
  for (let edge = state.edge_head.next!; edge !== edge_tail; edge = edge.next!) {
    if (edge.surfs[0] !== 0) {
      rTrailingEdge(state, state.surfaces[edge.surfs[0]]!, edge);
    }

    if (edge.surfs[1] !== 0) {
      rLeadingEdgeBackwards(state, edge);
    }
  }

  rCleanupSpan(state);
}

/**
 * Port of ref_soft/r_edge.c:R_ScanEdges.
 */
export function rScanEdges(state: SoftState): void {
  const refdef = state.r_refdef;
  const minPool = Math.max(MAXSPANS, refdef.vrect.width + 1024);
  ensureSpanPool(minPool);
  max_span_p = Math.max(1024, MAXSPANS - refdef.vrect.width);
  span_p = 0;

  const edge_head = state.edge_head;
  const edge_tail = state.edge_tail;
  const edge_aftertail = state.edge_aftertail;
  const edge_sentinel = state.edge_sentinel;

  // clear active edges to just the background edges around the whole screen
  edge_head.u = (refdef.vrect.x << 20) | 0;
  state.edge_head_u_shift20 = edge_head.u >> 20;
  edge_head.u_step = 0;
  edge_head.prev = null;
  edge_head.next = edge_tail;
  edge_head.surfs[0] = 0;
  edge_head.surfs[1] = 1;

  edge_tail.u = ((refdef.vrectright << 20) + 0xfffff) | 0;
  state.edge_tail_u_shift20 = edge_tail.u >> 20;
  edge_tail.u_step = 0;
  edge_tail.prev = edge_head;
  edge_tail.next = edge_aftertail;
  edge_tail.surfs[0] = 1;
  edge_tail.surfs[1] = 0;

  edge_aftertail.u = -1; // force a move
  edge_aftertail.u_step = 0;
  edge_aftertail.next = edge_sentinel;
  edge_aftertail.prev = edge_tail;

  // Use positive INT32_MAX so nothing can sort past edge_sentinel
  // (C wrote `2000 << 24`, which overflows signed 32-bit int to -805306368).
  edge_sentinel.u = 0x7fffffff;
  edge_sentinel.prev = edge_aftertail;

  const bg = state.surfaces[1]!;
  const bottom = (refdef.vrectbottom - 1) | 0;
  let iv = refdef.vrect.y;

  for (; iv < bottom; iv++) {
    state.current_iv = iv;
    state.fv = f(iv);

    // mark that the head (background start) span is pre-included
    bg.spanstate = 1;

    const addEdge = state.newedges[iv];
    if (addEdge) {
      rInsertNewEdges(addEdge, edge_head.next!);
    }

    if (pdrawfunc === rGenerateSpans) {
      rGenerateSpans(state);
    } else {
      rGenerateSpansBackward(state);
    }

    // flush the span list if we can't be sure we have enough spans left for the next scan
    if (span_p > max_span_p) {
      dDrawSurfaces(state);

      // clear the surface span pointers
      for (let i = 1; i < state.surface_p; i++) {
        state.surfaces[i]!.spans = null;
      }

      span_p = 0;
    }

    const remEdge = state.removeedges[iv];
    if (remEdge) {
      rRemoveEdges(remEdge);
    }

    if (edge_head.next !== edge_tail) {
      rStepActiveU(state, edge_head.next!);
    }
  }

  // do the last scan (no need to step or sort or remove on the last scan)
  state.current_iv = iv;
  state.fv = f(iv);

  bg.spanstate = 1;

  const lastAdd = state.newedges[iv];
  if (lastAdd) {
    rInsertNewEdges(lastAdd, edge_head.next!);
  }

  pdrawfunc(state);

  // draw whatever's left in the span list
  dDrawSurfaces(state);
}

/**
 * Port of ref_soft/r_edge.c:D_FlatFillSurface.
 */
function dFlatFillSurface(state: SoftState, surf: SoftSurf, color: number): void {
  const buf = state.d_viewbuffer;
  const scantable = state.d_scantable;
  const fill = color & 0xff;

  for (let span = surf.spans; span; span = span.pnext) {
    const row = scantable[span.v]!;
    let u = span.u;
    const u2 = span.u + span.count - 1;
    for (; u <= u2; u++) {
      buf[row + u] = fill;
    }
  }
}

/**
 * Port of ref_soft/r_edge.c:D_CalcGradients.
 */
function dCalcGradients(state: SoftState, face: SoftSurface): void {
  const mipscale = f(1.0 / f(1 << miplevel));

  const v0 = face.texinfo.vecs[0];
  const v1 = face.texinfo.vecs[1];
  const vr = state.vright;
  const vu = state.vup;
  const vn = state.vpn;
  const sx = f(f(f(v0[0] * vr[0]) + f(v0[1] * vr[1])) + f(v0[2] * vr[2]));
  const sy = f(f(f(v0[0] * vu[0]) + f(v0[1] * vu[1])) + f(v0[2] * vu[2]));
  const sz = f(f(f(v0[0] * vn[0]) + f(v0[1] * vn[1])) + f(v0[2] * vn[2]));
  const tx = f(f(f(v1[0] * vr[0]) + f(v1[1] * vr[1])) + f(v1[2] * vr[2]));
  const ty = f(f(f(v1[0] * vu[0]) + f(v1[1] * vu[1])) + f(v1[2] * vu[2]));
  const tz = f(f(f(v1[0] * vn[0]) + f(v1[1] * vn[1])) + f(v1[2] * vn[2]));

  let t = f(state.xscaleinv * mipscale);
  const sdivzstepu = f(sx * t);
  const tdivzstepu = f(tx * t);
  state.d_sdivzstepu = sdivzstepu;
  state.d_tdivzstepu = tdivzstepu;

  t = f(state.yscaleinv * mipscale);
  const sdivzstepv = f(-sy * t);
  const tdivzstepv = f(-ty * t);
  state.d_sdivzstepv = sdivzstepv;
  state.d_tdivzstepv = tdivzstepv;

  state.d_sdivzorigin = f(
    f(f(sz * mipscale) - f(state.xcenter * sdivzstepu)) -
      f(state.ycenter * sdivzstepv),
  );
  state.d_tdivzorigin = f(
    f(f(tz * mipscale) - f(state.xcenter * tdivzstepu)) -
      f(state.ycenter * tdivzstepv),
  );

  const t0 = f(transformed_modelorg[0] * mipscale);
  const t1 = f(transformed_modelorg[1] * mipscale);
  const t2 = f(transformed_modelorg[2] * mipscale);

  t = f(0x10000 * mipscale);
  // In C, `+ 0.5` promotes DotProduct * 0x10000 to double before truncating to fixed16_t.
  const sdot = Math.trunc(f(f(f(t0 * sx) + f(t1 * sy)) + f(t2 * sz)) * 0x10000 + 0.5) | 0;
  const tdot = Math.trunc(f(f(f(t0 * tx) + f(t1 * ty)) + f(t2 * tz)) * 0x10000 + 0.5) | 0;

  const sbase = (sdot - ((face.texturemins[0] << 16) >> miplevel)) | 0;
  const tbase = (tdot - ((face.texturemins[1] << 16) >> miplevel)) | 0;
  state.sadjust = Math.trunc(f(f(sbase) + f(v0[3] * t))) | 0;
  state.tadjust = Math.trunc(f(f(tbase) + f(v1[3] * t))) | 0;

  // PGM - changing flow speed for non-warping textures.
  if (face.texinfo.flags & TEX_SURF_FLOWING) {
    // In C, `0.25` and `0.77` are double constants and `sadjust += ...` converts to double before truncating.
    const speed = face.texinfo.flags & TEX_SURF_WARP ? 0.25 : 0.77;
    const prod = state.r_newrefdef.time * speed;
    state.sadjust =
      Math.trunc(state.sadjust + 0x10000 * (-128 * (prod - Math.trunc(prod)))) | 0;
  }

  // -1 (-epsilon) so we never wander off the edge of the texture
  state.bbextents = (((face.extents[0] << 16) >> miplevel) - 1) | 0;
  state.bbextentt = (((face.extents[1] << 16) >> miplevel) - 1) | 0;
}

/**
 * Port of ref_soft/r_edge.c:D_BackgroundSurf.
 */
function dBackgroundSurf(state: SoftState, s: SoftSurf): void {
  // place background effectively at infinity distance from the viewpoint
  state.d_zistepu = 0;
  state.d_zistepv = 0;
  state.d_ziorigin = f(-0.9);

  dFlatFillSurface(state, s, Math.trunc(state.cvars.sw_clearcolor) & 0xff);
  dDrawZSpans(state, s.spans);
}

/**
 * Port of ref_soft/r_edge.c:D_TurbulentSurf.
 */
function dTurbulentSurf(state: SoftState, s: SoftSurf): void {
  state.d_zistepu = s.d_zistepu;
  state.d_zistepv = s.d_zistepv;
  state.d_ziorigin = s.d_ziorigin;

  pface = s.msurf;
  if (!pface || !pface.texinfo.image) {
    return;
  }
  miplevel = 0;
  state.cacheblock = pface.texinfo.image.pixels[0] ?? null;
  state.cachewidth = 64;

  if (s.insubmodel && s.entity) {
    state.currententity = s.entity;
    vectorSubtract(state.r_origin, state.currententity.origin, local_modelorg);
    state.transformVector(local_modelorg, transformed_modelorg);

    rRotateBmodel(state);
  }

  dCalcGradients(state, pface);

  // textures that aren't warping are just flowing. Use NonTurbulent8 instead.
  if (!(pface.texinfo.flags & TEX_SURF_WARP)) {
    nonTurbulent8(state, s.spans);
  } else {
    turbulent8(state, s.spans);
  }

  dDrawZSpans(state, s.spans);

  if (s.insubmodel) {
    state.currententity = null;
    vectorCopy(world_transformed_modelorg, transformed_modelorg);
    vectorCopy(state.base_vpn, state.vpn);
    vectorCopy(state.base_vup, state.vup);
    vectorCopy(state.base_vright, state.vright);
    state.rTransformFrustum();
  }
}

/**
 * Port of ref_soft/r_edge.c:D_SkySurf.
 */
function dSkySurf(state: SoftState, s: SoftSurf): void {
  pface = s.msurf;
  miplevel = 0;
  if (!pface || !pface.texinfo.image) {
    return;
  }
  state.cacheblock = pface.texinfo.image.pixels[0] ?? null;
  state.cachewidth = 256;

  state.d_zistepu = s.d_zistepu;
  state.d_zistepv = s.d_zistepv;
  state.d_ziorigin = s.d_ziorigin;

  dCalcGradients(state, pface);

  dDrawSpans16(state, s.spans);

  // place sky effectively at infinity distance from the viewpoint
  state.d_zistepu = 0;
  state.d_zistepv = 0;
  state.d_ziorigin = f(-0.9);

  dDrawZSpans(state, s.spans);
}

/**
 * Port of ref_soft/r_edge.c:D_SolidSurf.
 */
function dSolidSurf(state: SoftState, s: SoftSurf): void {
  pface = s.msurf;
  if (!pface) {
    return;
  }

  state.d_zistepu = s.d_zistepu;
  state.d_zistepv = s.d_zistepv;
  state.d_ziorigin = s.d_ziorigin;

  if (s.insubmodel && s.entity) {
    state.currententity = s.entity;
    vectorSubtract(state.r_origin, state.currententity.origin, local_modelorg);
    state.transformVector(local_modelorg, transformed_modelorg);

    rRotateBmodel(state);
  } else {
    state.currententity = state.r_worldentity;
  }

  miplevel = dMipLevelForScale(
    state,
    f(f(s.nearzi * state.scale_for_mip) * pface.texinfo.mipadjust),
  );

  const pcurrentcache = dCacheSurface(state, pface, miplevel);

  state.cacheblock = pcurrentcache.data;
  state.cachewidth = pcurrentcache.width;

  dCalcGradients(state, pface);

  dDrawSpans16(state, s.spans);

  dDrawZSpans(state, s.spans);

  if (s.insubmodel) {
    vectorCopy(world_transformed_modelorg, transformed_modelorg);
    vectorCopy(state.base_vpn, state.vpn);
    vectorCopy(state.base_vup, state.vup);
    vectorCopy(state.base_vright, state.vright);
    state.rTransformFrustum();
    state.currententity = null;
  }
}

/**
 * Port of ref_soft/r_edge.c:D_DrawflatSurfaces.
 */
function dDrawflatSurfaces(state: SoftState): void {
  for (let i = 1; i < state.surface_p; i++) {
    const s = state.surfaces[i]!;
    if (!s.spans) {
      continue;
    }

    state.d_zistepu = s.d_zistepu;
    state.d_zistepv = s.d_zistepv;
    state.d_ziorigin = s.d_ziorigin;

    // stable color per surface slot (mirrors `(int)s->msurf & 0xFF`)
    dFlatFillSurface(state, s, s.index & 0xff);
    dDrawZSpans(state, s.spans);
  }
}

/**
 * Port of ref_soft/r_edge.c:D_DrawSurfaces.
 */
export function dDrawSurfaces(state: SoftState): void {
  vectorCopy(state.r_origin, state.modelorg);
  state.transformVector(state.modelorg, transformed_modelorg);
  vectorCopy(transformed_modelorg, world_transformed_modelorg);

  if (state.cvars.sw_drawflat === 0) {
    for (let i = 1; i < state.surface_p; i++) {
      const s = state.surfaces[i]!;
      if (!s.spans) {
        continue;
      }

      state.r_drawnpolycount = (state.r_drawnpolycount + 1) | 0;

      if (!(s.flags & (SURF_DRAWSKYBOX | SURF_DRAWBACKGROUND | SURF_DRAWTURB))) {
        dSolidSurf(state, s);
      } else if (s.flags & SURF_DRAWSKYBOX) {
        dSkySurf(state, s);
      } else if (s.flags & SURF_DRAWBACKGROUND) {
        dBackgroundSurf(state, s);
      } else if (s.flags & SURF_DRAWTURB) {
        dTurbulentSurf(state, s);
      }
    }
  } else {
    dDrawflatSurfaces(state);
  }

  state.currententity = null;
  vectorCopy(state.r_origin, state.modelorg);
  state.rTransformFrustum();
}

/**
 * Port of ref_soft/r_main.c:R_EdgeDrawing.
 */
export function rEdgeDrawing(state: SoftState): void {
  if (state.r_newrefdef.rdflags & RDF_NOWORLDMODEL) {
    return;
  }

  rBeginEdgeFrame(state);
  rRenderWorld(state);
  rDrawBEntitiesOnList(state);
  rScanEdges(state);
}

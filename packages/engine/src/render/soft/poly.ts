import {
  cFloatToInt32,
  crossProduct,
  dotProduct,
  f,
  vectorCopy,
  vectorNormalize,
  vectorSubtract,
  type Vec3,
} from './math.js';
import {
  SURF_PLANEBACK,
  TEX_SURF_FLOWING,
  TEX_SURF_TRANS66,
  TEX_SURF_WARP,
  type SoftSurfCache,
  type SoftSurface,
} from './model.js';
import {
  CYCLE,
  MAXHEIGHT,
  MAXWORKINGVERTS,
  NEAR_CLIP,
  SPEED,
  type SoftClipPlane,
  type SoftEmitPoint,
  type SoftSpan,
  type SoftState,
} from './state.js';
import { TRANSPARENT_COLOR } from './types.js';

const AFFINE_SPANLET_SIZE = 16;
const AFFINE_SPANLET_SIZE_BITS = 4;
const DS_SPAN_LIST_END = -128;

export type Vec5 = [number, number, number, number, number];
export type CacheSurfaceFn = (
  state: SoftState,
  surface: SoftSurface,
  miplevel: number,
) => SoftSurfCache;

interface SpanletVars {
  pbase: Uint8Array | null;
  pdest: number;
  pz: number;
  s: number;
  t: number;
  sstep: number;
  tstep: number;
  izi: number;
  izistep: number;
  izistep_times_2: number;
  spancount: number;
  u: number;
  v: number;
}

const sSpanletVars: SpanletVars = {
  pbase: null,
  pdest: 0,
  pz: 0,
  s: 0,
  t: 0,
  sstep: 0,
  tstep: 0,
  izi: 0,
  izistep: 0,
  izistep_times_2: 0,
  spancount: 0,
  u: 0,
  v: 0,
};

let rPolyBlendColor = 0;
let sPolygonSpans: SoftSpan[] = [];
let rTurbOffset = 0;
let clipCurrent = 0;
let sMinIndex = 0;
let sMaxIndex = 0;
let activeState: SoftState | null = null;
let registeredCacheSurface: CacheSurfaceFn | null = null;

/**
 * Shared polygon clipping vertex buffers (r_poly.c:r_clip_verts).
 * Also written directly by r_sprite.c:R_DrawSprite.
 */
export const rClipVerts: [Vec5[], Vec5[]] = [
  Array.from({ length: MAXWORKINGVERTS + 2 }, (): Vec5 => [0, 0, 0, 0, 0]),
  Array.from({ length: MAXWORKINGVERTS + 2 }, (): Vec5 => [0, 0, 0, 0, 0]),
];

const clipDists = new Float32Array(MAXWORKINGVERTS + 3);
const outVertsPool: SoftEmitPoint[] = Array.from(
  { length: MAXWORKINGVERTS + 3 },
  (): SoftEmitPoint => ({ u: 0, v: 0, s: 0, t: 0, zi: 0 }),
);
const spansPool: SoftSpan[] = Array.from(
  { length: MAXHEIGHT + 1 },
  (): SoftSpan => ({ u: 0, v: 0, count: 0, pnext: null }),
);

const gradNormal: Vec3 = [0, 0, 0];
const gradSaxis: Vec3 = [0, 0, 0];
const gradTaxis: Vec3 = [0, 0, 0];
const clipLocal: Vec3 = [0, 0, 0];
const clipTransformed: Vec3 = [0, 0, 0];
const quadS0: Vec3 = [0, 0, 0];
const quadS1: Vec3 = [0, 0, 0];

/**
 * Register the D_CacheSurface provider used by R_BuildPolygonFromSurface
 * for non-warp alpha brush surfaces (wired once surf.ts is available).
 */
export function setPolyCacheSurface(fn: CacheSurfaceFn | null): void {
  registeredCacheSurface = fn;
}

function advanceSpanletEndIzi(): void {
  if (sSpanletVars.spancount === AFFINE_SPANLET_SIZE) {
    sSpanletVars.izi = (sSpanletVars.izi + (sSpanletVars.izistep << AFFINE_SPANLET_SIZE_BITS)) | 0;
  } else {
    // Matches original r_poly.c quirk: izistep * izistep (dead on final spanlet)
    sSpanletVars.izi =
      (sSpanletVars.izi + Math.imul(sSpanletVars.izistep, sSpanletVars.izistep)) | 0;
  }
}

/*
** R_DrawSpanletOpaque
*/
function rDrawSpanletOpaque(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const cachewidth = state.cachewidth;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;

  do {
    const ts = sSpanletVars.s >> 16;
    const tt = sSpanletVars.t >> 16;

    const btemp = pbase[ts + Math.imul(tt, cachewidth)]!;
    if (btemp !== TRANSPARENT_COLOR) {
      const z = sSpanletVars.izi >> 16;
      if (zbuf[sSpanletVars.pz]! <= z) {
        zbuf[sSpanletVars.pz] = z;
        viewbuf[sSpanletVars.pdest] = btemp;
      }
    }

    sSpanletVars.izi = (sSpanletVars.izi + sSpanletVars.izistep) | 0;
    sSpanletVars.pdest++;
    sSpanletVars.pz++;
    sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
    sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;
  } while (--sSpanletVars.spancount > 0);
}

/*
** R_DrawSpanletTurbulentStipple33
*/
function rDrawSpanletTurbulentStipple33(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const sintable = state.sintable;
  let pdest = sSpanletVars.pdest;
  let pz = sSpanletVars.pz;
  let izi = sSpanletVars.izi;

  if ((sSpanletVars.v & 1) !== 0) {
    sSpanletVars.pdest += sSpanletVars.spancount;
    sSpanletVars.pz += sSpanletVars.spancount;

    advanceSpanletEndIzi();

    if ((sSpanletVars.u & 1) !== 0) {
      izi = (izi + sSpanletVars.izistep) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest++;
      pz++;
      sSpanletVars.spancount--;
    }

    sSpanletVars.sstep = Math.imul(sSpanletVars.sstep, 2);
    sSpanletVars.tstep = Math.imul(sSpanletVars.tstep, 2);

    while (sSpanletVars.spancount > 0) {
      const sturb =
        (((sSpanletVars.s + sintable[rTurbOffset + ((sSpanletVars.t >> 16) & (CYCLE - 1))]!) | 0) >>
          16) &
        63;
      const tturb =
        (((sSpanletVars.t + sintable[rTurbOffset + ((sSpanletVars.s >> 16) & (CYCLE - 1))]!) | 0) >>
          16) &
        63;

      const btemp = pbase[sturb + (tturb << 6)] ?? 0;

      if (zbuf[pz]! <= izi >> 16) {
        viewbuf[pdest] = btemp;
      }

      izi = (izi + sSpanletVars.izistep_times_2) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest += 2;
      pz += 2;

      sSpanletVars.spancount -= 2;
    }
  }
}

/*
** R_DrawSpanletTurbulentStipple66
*/
function rDrawSpanletTurbulentStipple66(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const sintable = state.sintable;
  let pdest = sSpanletVars.pdest;
  let pz = sSpanletVars.pz;
  let izi = sSpanletVars.izi;

  if ((sSpanletVars.v & 1) === 0) {
    sSpanletVars.pdest += sSpanletVars.spancount;
    sSpanletVars.pz += sSpanletVars.spancount;

    advanceSpanletEndIzi();

    if ((sSpanletVars.u & 1) !== 0) {
      izi = (izi + sSpanletVars.izistep) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest++;
      pz++;
      sSpanletVars.spancount--;
    }

    sSpanletVars.sstep = Math.imul(sSpanletVars.sstep, 2);
    sSpanletVars.tstep = Math.imul(sSpanletVars.tstep, 2);

    while (sSpanletVars.spancount > 0) {
      const sturb =
        (((sSpanletVars.s + sintable[rTurbOffset + ((sSpanletVars.t >> 16) & (CYCLE - 1))]!) | 0) >>
          16) &
        63;
      const tturb =
        (((sSpanletVars.t + sintable[rTurbOffset + ((sSpanletVars.s >> 16) & (CYCLE - 1))]!) | 0) >>
          16) &
        63;

      const btemp = pbase[sturb + (tturb << 6)] ?? 0;

      if (zbuf[pz]! <= izi >> 16) {
        viewbuf[pdest] = btemp;
      }

      izi = (izi + sSpanletVars.izistep_times_2) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest += 2;
      pz += 2;

      sSpanletVars.spancount -= 2;
    }
  } else {
    sSpanletVars.pdest += sSpanletVars.spancount;
    sSpanletVars.pz += sSpanletVars.spancount;

    advanceSpanletEndIzi();

    while (sSpanletVars.spancount > 0) {
      const sturb =
        (((sSpanletVars.s + sintable[rTurbOffset + ((sSpanletVars.t >> 16) & (CYCLE - 1))]!) | 0) >>
          16) &
        63;
      const tturb =
        (((sSpanletVars.t + sintable[rTurbOffset + ((sSpanletVars.s >> 16) & (CYCLE - 1))]!) | 0) >>
          16) &
        63;

      const btemp = pbase[sturb + (tturb << 6)] ?? 0;

      if (zbuf[pz]! <= izi >> 16) {
        viewbuf[pdest] = btemp;
      }

      izi = (izi + sSpanletVars.izistep) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest++;
      pz++;

      sSpanletVars.spancount--;
    }
  }
}

/*
** R_DrawSpanletTurbulentBlended66
*/
function rDrawSpanletTurbulentBlended66(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const alphamap = state.vid.alphamap;
  const sintable = state.sintable;

  do {
    const sturb =
      (((sSpanletVars.s + sintable[rTurbOffset + ((sSpanletVars.t >> 16) & (CYCLE - 1))]!) | 0) >>
        16) &
      63;
    const tturb =
      (((sSpanletVars.t + sintable[rTurbOffset + ((sSpanletVars.s >> 16) & (CYCLE - 1))]!) | 0) >>
        16) &
      63;

    const btemp = pbase[sturb + (tturb << 6)] ?? 0;

    if (zbuf[sSpanletVars.pz]! <= sSpanletVars.izi >> 16) {
      viewbuf[sSpanletVars.pdest] = alphamap[btemp * 256 + viewbuf[sSpanletVars.pdest]!]!;
    }

    sSpanletVars.izi = (sSpanletVars.izi + sSpanletVars.izistep) | 0;
    sSpanletVars.pdest++;
    sSpanletVars.pz++;
    sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
    sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;
  } while (--sSpanletVars.spancount > 0);
}

/*
** R_DrawSpanletTurbulentBlended33
*/
function rDrawSpanletTurbulentBlended33(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const alphamap = state.vid.alphamap;
  const sintable = state.sintable;

  do {
    const sturb =
      (((sSpanletVars.s + sintable[rTurbOffset + ((sSpanletVars.t >> 16) & (CYCLE - 1))]!) | 0) >>
        16) &
      63;
    const tturb =
      (((sSpanletVars.t + sintable[rTurbOffset + ((sSpanletVars.s >> 16) & (CYCLE - 1))]!) | 0) >>
        16) &
      63;

    const btemp = pbase[sturb + (tturb << 6)] ?? 0;

    if (zbuf[sSpanletVars.pz]! <= sSpanletVars.izi >> 16) {
      viewbuf[sSpanletVars.pdest] = alphamap[btemp + viewbuf[sSpanletVars.pdest]! * 256]!;
    }

    sSpanletVars.izi = (sSpanletVars.izi + sSpanletVars.izistep) | 0;
    sSpanletVars.pdest++;
    sSpanletVars.pz++;
    sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
    sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;
  } while (--sSpanletVars.spancount > 0);
}

/*
** R_DrawSpanlet33
*/
function rDrawSpanlet33(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const cachewidth = state.cachewidth;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const alphamap = state.vid.alphamap;

  do {
    const ts = sSpanletVars.s >> 16;
    const tt = sSpanletVars.t >> 16;

    const btemp = pbase[ts + Math.imul(tt, cachewidth)]!;

    if (btemp !== TRANSPARENT_COLOR) {
      if (zbuf[sSpanletVars.pz]! <= sSpanletVars.izi >> 16) {
        viewbuf[sSpanletVars.pdest] = alphamap[btemp + viewbuf[sSpanletVars.pdest]! * 256]!;
      }
    }

    sSpanletVars.izi = (sSpanletVars.izi + sSpanletVars.izistep) | 0;
    sSpanletVars.pdest++;
    sSpanletVars.pz++;
    sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
    sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;
  } while (--sSpanletVars.spancount > 0);
}

/*
** R_DrawSpanletConstant33
*/
function rDrawSpanletConstant33(): void {
  const state = activeState!;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const alphamap = state.vid.alphamap;

  do {
    if (zbuf[sSpanletVars.pz]! <= sSpanletVars.izi >> 16) {
      viewbuf[sSpanletVars.pdest] =
        alphamap[rPolyBlendColor + viewbuf[sSpanletVars.pdest]! * 256]!;
    }

    sSpanletVars.izi = (sSpanletVars.izi + sSpanletVars.izistep) | 0;
    sSpanletVars.pdest++;
    sSpanletVars.pz++;
  } while (--sSpanletVars.spancount > 0);
}

/*
** R_DrawSpanlet66
*/
function rDrawSpanlet66(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const cachewidth = state.cachewidth;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const alphamap = state.vid.alphamap;

  do {
    const ts = sSpanletVars.s >> 16;
    const tt = sSpanletVars.t >> 16;

    const btemp = pbase[ts + Math.imul(tt, cachewidth)]!;

    if (btemp !== TRANSPARENT_COLOR) {
      if (zbuf[sSpanletVars.pz]! <= sSpanletVars.izi >> 16) {
        viewbuf[sSpanletVars.pdest] = alphamap[btemp * 256 + viewbuf[sSpanletVars.pdest]!]!;
      }
    }

    sSpanletVars.izi = (sSpanletVars.izi + sSpanletVars.izistep) | 0;
    sSpanletVars.pdest++;
    sSpanletVars.pz++;
    sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
    sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;
  } while (--sSpanletVars.spancount > 0);
}

/*
** R_DrawSpanlet33Stipple
*/
function rDrawSpanlet33Stipple(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const cachewidth = state.cachewidth;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const parity = state.r_polydesc.stipple_parity;
  let pdest = sSpanletVars.pdest;
  let pz = sSpanletVars.pz;
  let izi = sSpanletVars.izi;

  if ((parity ^ (sSpanletVars.v & 1)) !== 0) {
    sSpanletVars.pdest += sSpanletVars.spancount;
    sSpanletVars.pz += sSpanletVars.spancount;

    advanceSpanletEndIzi();

    if ((parity ^ (sSpanletVars.u & 1)) !== 0) {
      izi = (izi + sSpanletVars.izistep) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest++;
      pz++;
      sSpanletVars.spancount--;
    }

    sSpanletVars.sstep = Math.imul(sSpanletVars.sstep, 2);
    sSpanletVars.tstep = Math.imul(sSpanletVars.tstep, 2);

    while (sSpanletVars.spancount > 0) {
      const s = sSpanletVars.s >> 16;
      const t = sSpanletVars.t >> 16;

      const btemp = pbase[s + Math.imul(t, cachewidth)]!;

      if (btemp !== TRANSPARENT_COLOR) {
        if (zbuf[pz]! <= izi >> 16) {
          viewbuf[pdest] = btemp;
        }
      }

      izi = (izi + sSpanletVars.izistep_times_2) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest += 2;
      pz += 2;

      sSpanletVars.spancount -= 2;
    }
  }
}

/*
** R_DrawSpanlet66Stipple
*/
function rDrawSpanlet66Stipple(): void {
  const state = activeState!;
  const pbase = sSpanletVars.pbase!;
  const cachewidth = state.cachewidth;
  const viewbuf = state.d_viewbuffer;
  const zbuf = state.d_pzbuffer;
  const parity = state.r_polydesc.stipple_parity;
  let pdest = sSpanletVars.pdest;
  let pz = sSpanletVars.pz;
  let izi = sSpanletVars.izi;

  sSpanletVars.pdest += sSpanletVars.spancount;
  sSpanletVars.pz += sSpanletVars.spancount;

  advanceSpanletEndIzi();

  if ((parity ^ (sSpanletVars.v & 1)) !== 0) {
    if ((parity ^ (sSpanletVars.u & 1)) !== 0) {
      izi = (izi + sSpanletVars.izistep) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest++;
      pz++;
      sSpanletVars.spancount--;
    }

    sSpanletVars.sstep = Math.imul(sSpanletVars.sstep, 2);
    sSpanletVars.tstep = Math.imul(sSpanletVars.tstep, 2);

    while (sSpanletVars.spancount > 0) {
      const s = sSpanletVars.s >> 16;
      const t = sSpanletVars.t >> 16;

      const btemp = pbase[s + Math.imul(t, cachewidth)]!;

      if (btemp !== TRANSPARENT_COLOR) {
        if (zbuf[pz]! <= izi >> 16) {
          viewbuf[pdest] = btemp;
        }
      }

      izi = (izi + sSpanletVars.izistep_times_2) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest += 2;
      pz += 2;

      sSpanletVars.spancount -= 2;
    }
  } else {
    while (sSpanletVars.spancount > 0) {
      const s = sSpanletVars.s >> 16;
      const t = sSpanletVars.t >> 16;

      const btemp = pbase[s + Math.imul(t, cachewidth)]!;

      if (btemp !== TRANSPARENT_COLOR) {
        if (zbuf[pz]! <= izi >> 16) {
          viewbuf[pdest] = btemp;
        }
      }

      izi = (izi + sSpanletVars.izistep) | 0;
      sSpanletVars.s = (sSpanletVars.s + sSpanletVars.sstep) | 0;
      sSpanletVars.t = (sSpanletVars.t + sSpanletVars.tstep) | 0;

      pdest++;
      pz++;

      sSpanletVars.spancount--;
    }
  }
}

/*
** R_ClipPolyFace
**
** Clips the winding at clip_verts[clip_current] and changes clip_current
** Throws out the back side
*/
function rClipPolyFace(nump: number, pclipplane: SoftClipPlane): number {
  const clipdist = pclipplane.dist;
  const n = pclipplane.normal;

  let inVerts: Vec5[];
  let outVerts: Vec5[];
  if (clipCurrent !== 0) {
    inVerts = rClipVerts[1];
    outVerts = rClipVerts[0];
    clipCurrent = 0;
  } else {
    inVerts = rClipVerts[0];
    outVerts = rClipVerts[1];
    clipCurrent = 1;
  }

  for (let i = 0; i < nump; i++) {
    const v = inVerts[i]!;
    clipDists[i] = f(f(f(f(v[0] * n[0]) + f(v[1] * n[1])) + f(v[2] * n[2])) - clipdist);
  }

  // handle wraparound case
  clipDists[nump] = clipDists[0]!;
  const first = inVerts[0]!;
  const wrap = inVerts[nump]!;
  wrap[0] = first[0];
  wrap[1] = first[1];
  wrap[2] = first[2];
  wrap[3] = first[3];
  wrap[4] = first[4];

  // clip the winding
  let outcount = 0;

  for (let i = 0; i < nump; i++) {
    const v1 = inVerts[i]!;
    const d1 = clipDists[i]!;
    const d2 = clipDists[i + 1]!;

    if (d1 >= 0) {
      const dst = outVerts[outcount]!;
      dst[0] = v1[0];
      dst[1] = v1[1];
      dst[2] = v1[2];
      dst[3] = v1[3];
      dst[4] = v1[4];
      outcount++;
    }

    if (d1 === 0 || d2 === 0) {
      continue;
    }

    if (d1 > 0 === d2 > 0) {
      continue;
    }

    // split it into a new vertex
    const frac = f(d1 / f(d1 - d2));
    const v2 = inVerts[i + 1]!;
    const dst = outVerts[outcount]!;

    dst[0] = f(v1[0] + f(frac * f(v2[0] - v1[0])));
    dst[1] = f(v1[1] + f(frac * f(v2[1] - v1[1])));
    dst[2] = f(v1[2] + f(frac * f(v2[2] - v1[2])));
    dst[3] = f(v1[3] + f(frac * f(v2[3] - v1[3])));
    dst[4] = f(v1[4] + f(frac * f(v2[4] - v1[4])));

    outcount++;
  }

  return outcount;
}

/*
** R_PolygonDrawSpans
*/
function rPolygonDrawSpans(state: SoftState, iswater: boolean): void {
  sSpanletVars.pbase = state.cacheblock;

  if (iswater) {
    rTurbOffset = Math.trunc(f(state.r_newrefdef.time * SPEED)) & (CYCLE - 1);
  }

  const sdivzspanletstepu = f(state.d_sdivzstepu * AFFINE_SPANLET_SIZE);
  const tdivzspanletstepu = f(state.d_tdivzstepu * AFFINE_SPANLET_SIZE);
  const zispanletstepu = f(state.d_zistepu * AFFINE_SPANLET_SIZE);

  sSpanletVars.izistep = cFloatToInt32(f(f(state.d_zistepu * 0x8000) * 0x10000));
  sSpanletVars.izistep_times_2 = Math.imul(sSpanletVars.izistep, 2);

  sSpanletVars.pz = 0;

  const drawspanlet = state.r_polydesc.drawspanlet!;
  const bbextents = state.bbextents;
  const bbextentt = state.bbextentt;
  const sadjust = state.sadjust;
  const tadjust = state.tadjust;

  let spanIdx = 0;

  do {
    const pspan = sPolygonSpans[spanIdx]!;
    sSpanletVars.pdest = (state.d_scantable[pspan.v]! + pspan.u) | 0;
    sSpanletVars.pz = (state.zspantable[pspan.v]! + pspan.u) | 0;
    sSpanletVars.u = pspan.u;
    sSpanletVars.v = pspan.v;

    let count = pspan.count;

    if (count > 0) {
      // calculate the initial s/z, t/z, 1/z, s, and t and clamp
      const du = f(pspan.u);
      const dv = f(pspan.v);

      let sdivz = f(
        f(state.d_sdivzorigin + f(dv * state.d_sdivzstepv)) + f(du * state.d_sdivzstepu),
      );
      let tdivz = f(
        f(state.d_tdivzorigin + f(dv * state.d_tdivzstepv)) + f(du * state.d_tdivzstepu),
      );

      let zi = f(f(state.d_ziorigin + f(dv * state.d_zistepv)) + f(du * state.d_zistepu));
      let z = f(0x10000 / zi); // prescale to 16.16 fixed-point
      sSpanletVars.izi = cFloatToInt32(f(f(zi * 0x8000) * 0x10000));

      sSpanletVars.s = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
      sSpanletVars.t = (Math.trunc(f(tdivz * z)) + tadjust) | 0;

      if (!iswater) {
        if (sSpanletVars.s > bbextents) {
          sSpanletVars.s = bbextents;
        } else if (sSpanletVars.s < 0) {
          sSpanletVars.s = 0;
        }

        if (sSpanletVars.t > bbextentt) {
          sSpanletVars.t = bbextentt;
        } else if (sSpanletVars.t < 0) {
          sSpanletVars.t = 0;
        }
      }

      do {
        // calculate s and t at the far end of the span
        if (count >= AFFINE_SPANLET_SIZE) {
          sSpanletVars.spancount = AFFINE_SPANLET_SIZE;
        } else {
          sSpanletVars.spancount = count;
        }

        count -= sSpanletVars.spancount;

        let snext: number;
        let tnext: number;

        if (count !== 0) {
          sdivz = f(sdivz + sdivzspanletstepu);
          tdivz = f(tdivz + tdivzspanletstepu);
          zi = f(zi + zispanletstepu);
          z = f(0x10000 / zi);

          snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
          tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;

          if (!iswater) {
            if (snext > bbextents) {
              snext = bbextents;
            } else if (snext < AFFINE_SPANLET_SIZE) {
              snext = AFFINE_SPANLET_SIZE;
            }

            if (tnext > bbextentt) {
              tnext = bbextentt;
            } else if (tnext < AFFINE_SPANLET_SIZE) {
              tnext = AFFINE_SPANLET_SIZE;
            }
          }

          sSpanletVars.sstep = ((snext - sSpanletVars.s) | 0) >> AFFINE_SPANLET_SIZE_BITS;
          sSpanletVars.tstep = ((tnext - sSpanletVars.t) | 0) >> AFFINE_SPANLET_SIZE_BITS;
        } else {
          const spancountminus1 = f(sSpanletVars.spancount - 1);
          sdivz = f(sdivz + f(state.d_sdivzstepu * spancountminus1));
          tdivz = f(tdivz + f(state.d_tdivzstepu * spancountminus1));
          zi = f(zi + f(state.d_zistepu * spancountminus1));
          z = f(0x10000 / zi);
          snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
          tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;

          if (!iswater) {
            if (snext > bbextents) {
              snext = bbextents;
            } else if (snext < AFFINE_SPANLET_SIZE) {
              snext = AFFINE_SPANLET_SIZE;
            }

            if (tnext > bbextentt) {
              tnext = bbextentt;
            } else if (tnext < AFFINE_SPANLET_SIZE) {
              tnext = AFFINE_SPANLET_SIZE;
            }
          }

          if (sSpanletVars.spancount > 1) {
            sSpanletVars.sstep =
              Math.trunc(((snext - sSpanletVars.s) | 0) / (sSpanletVars.spancount - 1)) | 0;
            sSpanletVars.tstep =
              Math.trunc(((tnext - sSpanletVars.t) | 0) / (sSpanletVars.spancount - 1)) | 0;
          }
        }

        if (iswater) {
          sSpanletVars.s = sSpanletVars.s & ((CYCLE << 16) - 1);
          sSpanletVars.t = sSpanletVars.t & ((CYCLE << 16) - 1);
        }

        drawspanlet();

        sSpanletVars.s = snext;
        sSpanletVars.t = tnext;
      } while (count > 0);
    }

    spanIdx++;
  } while (sPolygonSpans[spanIdx]!.count !== DS_SPAN_LIST_END);
}

/*
** R_PolygonScanLeftEdge
*/
function rPolygonScanLeftEdge(state: SoftState): void {
  const rPolydesc = state.r_polydesc;
  const pverts = rPolydesc.pverts;
  let spanIdx = 0;
  let i = sMinIndex;
  if (i === 0) {
    i = rPolydesc.nump;
  }

  let lmaxindex = sMaxIndex;
  if (lmaxindex === 0) {
    lmaxindex = rPolydesc.nump;
  }

  let vtop = f(Math.ceil(pverts[i]!.v));

  do {
    const pvert = pverts[i]!;
    const pnext = pverts[i - 1]!;

    const vbottom = f(Math.ceil(pnext.v));

    if (vtop < vbottom) {
      const du = f(pnext.u - pvert.u);
      const dv = f(pnext.v - pvert.v);

      const slope = f(du / dv);
      const uStep = Math.trunc(f(slope * 0x10000)) | 0;
      // adjust u to ceil the integer portion
      let u =
        (Math.trunc(f(f(pvert.u + f(slope * f(vtop - pvert.v))) * 0x10000)) + (0x10000 - 1)) | 0;
      const itop = Math.trunc(vtop) | 0;
      const ibottom = Math.trunc(vbottom) | 0;

      for (let v = itop; v < ibottom; v++) {
        const pspan = sPolygonSpans[spanIdx]!;
        pspan.u = u >> 16;
        pspan.v = v;
        u = (u + uStep) | 0;
        spanIdx++;
      }
    }

    vtop = vbottom;

    i--;
    if (i === 0) {
      i = rPolydesc.nump;
    }
  } while (i !== lmaxindex);
}

/*
** R_PolygonScanRightEdge
*/
function rPolygonScanRightEdge(state: SoftState): void {
  const rPolydesc = state.r_polydesc;
  const pverts = rPolydesc.pverts;
  const refdef = state.r_refdef;
  let spanIdx = 0;
  let i = sMinIndex;

  let vvert = pverts[i]!.v;
  if (vvert < refdef.fvrecty_adj) {
    vvert = refdef.fvrecty_adj;
  }
  if (vvert > refdef.fvrectbottom_adj) {
    vvert = refdef.fvrectbottom_adj;
  }

  let vtop = f(Math.ceil(vvert));

  do {
    const pvert = pverts[i]!;
    const pnext = pverts[i + 1]!;

    let vnext = pnext.v;
    if (vnext < refdef.fvrecty_adj) {
      vnext = refdef.fvrecty_adj;
    }
    if (vnext > refdef.fvrectbottom_adj) {
      vnext = refdef.fvrectbottom_adj;
    }

    const vbottom = f(Math.ceil(vnext));

    if (vtop < vbottom) {
      let uvert = pvert.u;
      if (uvert < refdef.fvrectx_adj) {
        uvert = refdef.fvrectx_adj;
      }
      if (uvert > refdef.fvrectright_adj) {
        uvert = refdef.fvrectright_adj;
      }

      let unext = pnext.u;
      if (unext < refdef.fvrectx_adj) {
        unext = refdef.fvrectx_adj;
      }
      if (unext > refdef.fvrectright_adj) {
        unext = refdef.fvrectright_adj;
      }

      const du = f(unext - uvert);
      const dv = f(vnext - vvert);
      const slope = f(du / dv);
      const uStep = Math.trunc(f(slope * 0x10000)) | 0;
      // adjust u to ceil the integer portion
      let u =
        (Math.trunc(f(f(uvert + f(slope * f(vtop - vvert))) * 0x10000)) + (0x10000 - 1)) | 0;
      const itop = Math.trunc(vtop) | 0;
      const ibottom = Math.trunc(vbottom) | 0;

      for (let v = itop; v < ibottom; v++) {
        const pspan = sPolygonSpans[spanIdx]!;
        pspan.count = ((u >> 16) - pspan.u) | 0;
        u = (u + uStep) | 0;
        spanIdx++;
      }
    }

    vtop = vbottom;
    vvert = vnext;

    i++;
    if (i === rPolydesc.nump) {
      i = 0;
    }
  } while (i !== sMaxIndex);

  sPolygonSpans[spanIdx]!.count = DS_SPAN_LIST_END;
}

/*
** R_PolygonCalculateGradients
*/
export function rPolygonCalculateGradients(state: SoftState): void {
  const rPolydesc = state.r_polydesc;

  state.transformVector(rPolydesc.vpn, gradNormal);
  state.transformVector(rPolydesc.vright, gradSaxis);
  state.transformVector(rPolydesc.vup, gradTaxis);

  const distinv = f(
    1.0 / f(f(-dotProduct(rPolydesc.viewer_position, rPolydesc.vpn)) + rPolydesc.dist),
  );

  state.d_sdivzstepu = f(gradSaxis[0] * state.xscaleinv);
  state.d_sdivzstepv = f(f(-gradSaxis[1]) * state.yscaleinv);
  state.d_sdivzorigin = f(
    f(gradSaxis[2] - f(state.xcenter * state.d_sdivzstepu)) -
      f(state.ycenter * state.d_sdivzstepv),
  );

  state.d_tdivzstepu = f(gradTaxis[0] * state.xscaleinv);
  state.d_tdivzstepv = f(f(-gradTaxis[1]) * state.yscaleinv);
  state.d_tdivzorigin = f(
    f(gradTaxis[2] - f(state.xcenter * state.d_tdivzstepu)) -
      f(state.ycenter * state.d_tdivzstepv),
  );

  state.d_zistepu = f(f(gradNormal[0] * state.xscaleinv) * distinv);
  state.d_zistepv = f(f(f(-gradNormal[1]) * state.yscaleinv) * distinv);
  state.d_ziorigin = f(
    f(f(gradNormal[2] * distinv) - f(state.xcenter * state.d_zistepu)) -
      f(state.ycenter * state.d_zistepv),
  );

  state.sadjust =
    Math.trunc(
      f(f(dotProduct(rPolydesc.viewer_position, rPolydesc.vright) + rPolydesc.s_offset) * 0x10000),
    ) | 0;
  state.tadjust =
    Math.trunc(
      f(f(dotProduct(rPolydesc.viewer_position, rPolydesc.vup) + rPolydesc.t_offset) * 0x10000),
    ) | 0;

  // -1 (-epsilon) so we never wander off the edge of the texture
  state.bbextents = ((rPolydesc.pixel_width << 16) - 1) | 0;
  state.bbextentt = ((rPolydesc.pixel_height << 16) - 1) | 0;
}

/*
** R_DrawPoly
*/
function rDrawPoly(state: SoftState, iswater: boolean): void {
  const rPolydesc = state.r_polydesc;
  sPolygonSpans = spansPool;

  // find the top and bottom vertices, and make sure there's at least one scan to draw
  let ymin = f(999999.9);
  let ymax = f(-999999.9);
  const pverts = rPolydesc.pverts;
  const nump = rPolydesc.nump;

  for (let i = 0; i < nump; i++) {
    const pv = pverts[i]!;
    if (pv.v < ymin) {
      ymin = pv.v;
      sMinIndex = i;
    }

    if (pv.v > ymax) {
      ymax = pv.v;
      sMaxIndex = i;
    }
  }

  ymin = f(Math.ceil(ymin));
  ymax = f(Math.ceil(ymax));

  if (ymin >= ymax) {
    return; // doesn't cross any scans at all
  }

  state.cachewidth = rPolydesc.pixel_width;
  state.cacheblock = rPolydesc.pixels;

  // copy the first vertex to the last vertex, so we don't have to deal with wrapping
  const first = pverts[0]!;
  const wrap = pverts[nump]!;
  wrap.u = first.u;
  wrap.v = first.v;
  wrap.s = first.s;
  wrap.t = first.t;
  wrap.zi = first.zi;

  rPolygonCalculateGradients(state);
  rPolygonScanLeftEdge(state);
  rPolygonScanRightEdge(state);

  rPolygonDrawSpans(state, iswater);
}

/*
** R_ClipAndDrawPoly
*/
export function rClipAndDrawPoly(
  state: SoftState,
  alpha: number,
  isturbulent: boolean,
  textured: boolean,
): void {
  const rPolydesc = state.r_polydesc;
  const fAlpha = f(alpha);

  if (!textured) {
    rPolydesc.drawspanlet = rDrawSpanletConstant33;
  } else if (fAlpha === 1) {
    // isturbulent is ignored because turbulent surfaces can't be opaque
    rPolydesc.drawspanlet = rDrawSpanletOpaque;
  } else if (state.cvars.sw_stipplealpha !== 0) {
    if (isturbulent) {
      rPolydesc.drawspanlet =
        fAlpha > 0.33 ? rDrawSpanletTurbulentStipple66 : rDrawSpanletTurbulentStipple33;
    } else {
      rPolydesc.drawspanlet = fAlpha > 0.33 ? rDrawSpanlet66Stipple : rDrawSpanlet33Stipple;
    }
  } else if (isturbulent) {
    rPolydesc.drawspanlet =
      fAlpha > 0.33 ? rDrawSpanletTurbulentBlended66 : rDrawSpanletTurbulentBlended33;
  } else {
    rPolydesc.drawspanlet = fAlpha > 0.33 ? rDrawSpanlet66 : rDrawSpanlet33;
  }

  // clip to the frustum in worldspace
  let nump = rPolydesc.nump;
  clipCurrent = 0;

  for (let i = 0; i < 4; i++) {
    nump = rClipPolyFace(nump, state.view_clipplanes[i]!);
    if (nump < 3) {
      return;
    }
    if (nump > MAXWORKINGVERTS) {
      throw new Error(`R_ClipAndDrawPoly: too many points: ${nump}`);
    }
  }

  // transform vertices into viewspace and project
  const srcVerts = rClipVerts[clipCurrent]!;
  for (let i = 0; i < nump; i++) {
    const pv = srcVerts[i]!;
    clipLocal[0] = f(pv[0] - state.r_origin[0]);
    clipLocal[1] = f(pv[1] - state.r_origin[1]);
    clipLocal[2] = f(pv[2] - state.r_origin[2]);
    state.transformVector(clipLocal, clipTransformed);

    if (clipTransformed[2] < NEAR_CLIP) {
      clipTransformed[2] = NEAR_CLIP;
    }

    const pout = outVertsPool[i]!;
    pout.zi = f(1.0 / clipTransformed[2]);

    pout.s = pv[3];
    pout.t = pv[4];

    let scale = f(state.xscale * pout.zi);
    pout.u = f(state.xcenter + f(scale * clipTransformed[0]));

    scale = f(state.yscale * pout.zi);
    pout.v = f(state.ycenter - f(scale * clipTransformed[1]));
  }

  // draw it
  rPolydesc.nump = nump;
  rPolydesc.pverts = outVertsPool;

  const prevState = activeState;
  activeState = state;
  try {
    rDrawPoly(state, isturbulent);
  } finally {
    activeState = prevState;
  }
}

/*
** R_BuildPolygonFromSurface
*/
function rBuildPolygonFromSurface(
  state: SoftState,
  fa: SoftSurface,
  cacheSurface?: CacheSurfaceFn,
): void {
  const rPolydesc = state.r_polydesc;
  const currentmodel = state.currentmodel;
  if (!currentmodel) {
    return;
  }

  rPolydesc.nump = 0;

  // reconstruct the polygon
  const pedges = currentmodel.edges;
  const lnumverts = fa.numedges;
  const pverts = rClipVerts[0];

  for (let i = 0; i < lnumverts; i++) {
    const lindex = currentmodel.surfedges[fa.firstedge + i]!;
    let vec: Vec3;
    if (lindex > 0) {
      const rPedge = pedges[lindex]!;
      vec = currentmodel.vertexes[rPedge.v0]!.position;
    } else {
      const rPedge = pedges[-lindex]!;
      vec = currentmodel.vertexes[rPedge.v1]!.position;
    }

    const dst = pverts[i]!;
    dst[0] = vec[0];
    dst[1] = vec[1];
    dst[2] = vec[2];
  }

  const tv0 = fa.texinfo.vecs[0];
  const tv1 = fa.texinfo.vecs[1];
  rPolydesc.vright[0] = tv0[0];
  rPolydesc.vright[1] = tv0[1];
  rPolydesc.vright[2] = tv0[2];
  rPolydesc.vup[0] = tv1[0];
  rPolydesc.vup[1] = tv1[1];
  rPolydesc.vup[2] = tv1[2];
  vectorCopy(fa.plane.normal, rPolydesc.vpn);
  vectorCopy(state.r_origin, rPolydesc.viewer_position);

  if ((fa.flags & SURF_PLANEBACK) !== 0) {
    rPolydesc.vpn[0] = f(0 - rPolydesc.vpn[0]);
    rPolydesc.vpn[1] = f(0 - rPolydesc.vpn[1]);
    rPolydesc.vpn[2] = f(0 - rPolydesc.vpn[2]);
  }

  let tmin0 = 0;
  let tmin1 = 0;

  if ((fa.texinfo.flags & TEX_SURF_WARP) !== 0) {
    const image = fa.texinfo.image;
    if (!image || !image.pixels[0]) {
      throw new Error('R_BuildPolygonFromSurface: missing warp texture image');
    }
    rPolydesc.pixels = image.pixels[0];
    rPolydesc.pixel_width = image.width;
    rPolydesc.pixel_height = image.height;
  } else {
    const fn = cacheSurface ?? registeredCacheSurface;
    const scache = fn ? fn(state, fa, 0) : fa.cachespots[0];
    if (!scache) {
      throw new Error('R_BuildPolygonFromSurface: D_CacheSurface provider not set');
    }

    rPolydesc.pixels = scache.data;
    rPolydesc.pixel_width = scache.width;
    rPolydesc.pixel_height = scache.height;

    tmin0 = f(fa.texturemins[0]);
    tmin1 = f(fa.texturemins[1]);
  }

  const pv0 = pverts[0]!;
  rPolydesc.dist = f(
    f(f(rPolydesc.vpn[0] * pv0[0]) + f(rPolydesc.vpn[1] * pv0[1])) +
      f(rPolydesc.vpn[2] * pv0[2]),
  );

  rPolydesc.s_offset = f(tv0[3] - tmin0);
  rPolydesc.t_offset = f(tv1[3] - tmin1);

  // scrolling texture addition
  if ((fa.texinfo.flags & TEX_SURF_FLOWING) !== 0) {
    const flowTime = state.r_newrefdef.time * 0.25;
    rPolydesc.s_offset = f(rPolydesc.s_offset + -128 * (flowTime - Math.trunc(flowTime)));
  }

  rPolydesc.nump = lnumverts;
}

/*
** R_DrawAlphaSurfaces
*/
export function rDrawAlphaSurfaces(state: SoftState, cacheSurface?: CacheSurfaceFn): void {
  let s = state.r_alpha_surfaces;

  state.currentmodel = state.r_worldmodel;

  state.modelorg[0] = f(-state.r_origin[0]);
  state.modelorg[1] = f(-state.r_origin[1]);
  state.modelorg[2] = f(-state.r_origin[2]);

  while (s) {
    rBuildPolygonFromSurface(state, s, cacheSurface);

    const isWarp = (s.texinfo.flags & TEX_SURF_WARP) !== 0;
    if ((s.texinfo.flags & TEX_SURF_TRANS66) !== 0) {
      rClipAndDrawPoly(state, f(0.6), isWarp, true);
    } else {
      rClipAndDrawPoly(state, f(0.3), isWarp, true);
    }

    s = s.nextalphasurface;
  }

  state.r_alpha_surfaces = null;
}

/*
** R_IMFlatShadedQuad
*/
export function rIMFlatShadedQuad(
  state: SoftState,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  d: Vec3,
  color: number,
  alpha: number,
): void {
  const rPolydesc = state.r_polydesc;

  rPolydesc.nump = 4;
  vectorCopy(state.r_origin, rPolydesc.viewer_position);

  const pverts = rClipVerts[0];
  pverts[0]![0] = a[0];
  pverts[0]![1] = a[1];
  pverts[0]![2] = a[2];
  pverts[0]![3] = 0;
  pverts[0]![4] = 0;

  pverts[1]![0] = b[0];
  pverts[1]![1] = b[1];
  pverts[1]![2] = b[2];
  pverts[1]![3] = 0;
  pverts[1]![4] = 0;

  pverts[2]![0] = c[0];
  pverts[2]![1] = c[1];
  pverts[2]![2] = c[2];
  pverts[2]![3] = 0;
  pverts[2]![4] = 0;

  pverts[3]![0] = d[0];
  pverts[3]![1] = d[1];
  pverts[3]![2] = d[2];
  pverts[3]![3] = 0;
  pverts[3]![4] = 0;

  vectorSubtract(d, c, quadS0);
  vectorSubtract(c, b, quadS1);
  crossProduct(quadS0, quadS1, rPolydesc.vpn);
  vectorNormalize(rPolydesc.vpn);

  rPolydesc.dist = dotProduct(rPolydesc.vpn, a);

  rPolyBlendColor = color | 0;

  rClipAndDrawPoly(state, f(alpha), false, false);
}

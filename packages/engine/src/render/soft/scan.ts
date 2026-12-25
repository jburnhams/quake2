import { cFloatToInt32, f } from './math.js';
import {
  AMP2,
  CYCLE,
  MAXHEIGHT,
  MAXWIDTH,
  SPEED,
  WARP_WIDTH,
  type SoftSpan,
  type SoftState,
} from './state.js';

interface WarpCache {
  cachedWidth: number;
  cachedHeight: number;
  cachedVrectWidth: number;
  cachedVrectHeight: number;
  rowptr: Int32Array;
  column: Int32Array;
}

const warpCaches = new WeakMap<SoftState, WarpCache>();

function getWarpCache(state: SoftState): WarpCache {
  let wc = warpCaches.get(state);
  if (!wc) {
    wc = {
      cachedWidth: 0,
      cachedHeight: 0,
      cachedVrectWidth: 0,
      cachedVrectHeight: 0,
      rowptr: new Int32Array(MAXHEIGHT + AMP2 * 2),
      column: new Int32Array(MAXWIDTH + AMP2 * 2),
    };
    warpCaches.set(state, wc);
  }
  return wc;
}

/**
 * Port of ref_soft/r_scan.c:D_WarpScreen.
 * Performs a slight compression of the screen at the same time as the sine
 * warp, to keep the edges from wrapping.
 */
export function dWarpScreen(state: SoftState): void {
  const w = state.r_newrefdef.width;
  const h = state.r_newrefdef.height;
  const vrectW = state.r_refdef.vrect.width;
  const vrectH = state.r_refdef.vrect.height;
  const wc = getWarpCache(state);

  if (
    w !== wc.cachedWidth ||
    h !== wc.cachedHeight ||
    vrectW !== wc.cachedVrectWidth ||
    vrectH !== wc.cachedVrectHeight
  ) {
    wc.cachedWidth = w;
    wc.cachedHeight = h;
    wc.cachedVrectWidth = vrectW;
    wc.cachedVrectHeight = vrectH;

    const hDenom = h + AMP2 * 2;
    for (let v = 0; v < hDenom; v++) {
      const v2 = Math.trunc(f(f(f(v) / hDenom) * vrectH)) | 0;
      wc.rowptr[v] = Math.imul(WARP_WIDTH, v2);
    }

    const wDenom = w + AMP2 * 2;
    for (let u = 0; u < wDenom; u++) {
      const u2 = Math.trunc(f(f(f(u) / wDenom) * vrectW)) | 0;
      wc.column[u] = u2;
    }
  }

  const turbOffset = Math.trunc(f(state.r_newrefdef.time * SPEED)) & (CYCLE - 1);
  const intsintable = state.intsintable;
  const warpbuffer = state.r_warpbuffer;
  const destBuf = state.vid.buffer;
  const rowbytes = state.vid.rowbytes;
  const rowptr = wc.rowptr;
  const column = wc.column;

  let dest = (Math.imul(state.r_newrefdef.y, rowbytes) + state.r_newrefdef.x) | 0;

  for (let v = 0; v < h; v++, dest = (dest + rowbytes) | 0) {
    const colBase = intsintable[turbOffset + v]!;
    let u = 0;
    for (; u + 3 < w; u += 4) {
      destBuf[dest + u + 0] =
        warpbuffer[
          rowptr[v + intsintable[turbOffset + u + 0]!]! +
            column[colBase + u + 0]!
        ]!;
      destBuf[dest + u + 1] =
        warpbuffer[
          rowptr[v + intsintable[turbOffset + u + 1]!]! +
            column[colBase + u + 1]!
        ]!;
      destBuf[dest + u + 2] =
        warpbuffer[
          rowptr[v + intsintable[turbOffset + u + 2]!]! +
            column[colBase + u + 2]!
        ]!;
      destBuf[dest + u + 3] =
        warpbuffer[
          rowptr[v + intsintable[turbOffset + u + 3]!]! +
            column[colBase + u + 3]!
        ]!;
    }
    for (; u < w; u++) {
      destBuf[dest + u] =
        warpbuffer[
          rowptr[v + intsintable[turbOffset + u]!]! + column[colBase + u]!
        ]!;
    }
  }
}

/**
 * Shared implementation of ref_soft/r_scan.c:Turbulent8, NonTurbulent8, and
 * D_DrawTurbulent8Span (16-pixel subdivision).
 */
function drawTurbSpans(
  state: SoftState,
  pspan: SoftSpan | null,
  turbTable: Int32Array,
  turbOffset: number,
): void {
  const pbase = state.cacheblock;
  if (!pspan || !pbase) {
    return;
  }

  const viewBuf = state.d_viewbuffer;
  const screenwidth = state.r_screenwidth;
  const sadjust = state.sadjust;
  const tadjust = state.tadjust;
  const bbextents = state.bbextents;
  const bbextentt = state.bbextentt;
  const d_sdivzstepu = state.d_sdivzstepu;
  const d_tdivzstepu = state.d_tdivzstepu;
  const d_zistepu = state.d_zistepu;
  const d_sdivzstepv = state.d_sdivzstepv;
  const d_tdivzstepv = state.d_tdivzstepv;
  const d_zistepv = state.d_zistepv;
  const d_sdivzorigin = state.d_sdivzorigin;
  const d_tdivzorigin = state.d_tdivzorigin;
  const d_ziorigin = state.d_ziorigin;

  const sdivz16stepu = f(d_sdivzstepu * 16);
  const tdivz16stepu = f(d_tdivzstepu * 16);
  const zi16stepu = f(d_zistepu * 16);
  const cycleMask = CYCLE - 1;
  const turbWrapMask = (CYCLE << 16) - 1;

  let sstep = 0;
  let tstep = 0;
  let cur: SoftSpan | null = pspan;

  while (cur) {
    let pdest = (Math.imul(screenwidth, cur.v) + cur.u) | 0;
    let count = cur.count;
    if (count <= 0) {
      cur = cur.pnext;
      continue;
    }

    const du = f(cur.u);
    const dv = f(cur.v);

    let sdivz = f(f(d_sdivzorigin + f(dv * d_sdivzstepv)) + f(du * d_sdivzstepu));
    let tdivz = f(f(d_tdivzorigin + f(dv * d_tdivzstepv)) + f(du * d_tdivzstepu));
    let zi = f(f(d_ziorigin + f(dv * d_zistepv)) + f(du * d_zistepu));
    let z = f(f(0x10000) / zi);

    let s = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
    if (s > bbextents) {
      s = bbextents;
    } else if (s < 0) {
      s = 0;
    }

    let t = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
    if (t > bbextentt) {
      t = bbextentt;
    } else if (t < 0) {
      t = 0;
    }

    do {
      let spancount = count >= 16 ? 16 : count;
      count -= spancount;

      let snext: number;
      let tnext: number;

      if (count !== 0) {
        sdivz = f(sdivz + sdivz16stepu);
        tdivz = f(tdivz + tdivz16stepu);
        zi = f(zi + zi16stepu);
        z = f(f(0x10000) / zi);

        snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
        if (snext > bbextents) {
          snext = bbextents;
        } else if (snext < 16) {
          snext = 16;
        }

        tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
        if (tnext > bbextentt) {
          tnext = bbextentt;
        } else if (tnext < 16) {
          tnext = 16;
        }

        sstep = ((snext - s) | 0) >> 4;
        tstep = ((tnext - t) | 0) >> 4;
      } else {
        const spancountminus1 = f(spancount - 1);
        sdivz = f(sdivz + f(d_sdivzstepu * spancountminus1));
        tdivz = f(tdivz + f(d_tdivzstepu * spancountminus1));
        zi = f(zi + f(d_zistepu * spancountminus1));
        z = f(f(0x10000) / zi);

        snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
        if (snext > bbextents) {
          snext = bbextents;
        } else if (snext < 16) {
          snext = 16;
        }

        tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
        if (tnext > bbextentt) {
          tnext = bbextentt;
        } else if (tnext < 16) {
          tnext = 16;
        }

        if (spancount > 1) {
          sstep = Math.trunc(((snext - s) | 0) / (spancount - 1)) | 0;
          tstep = Math.trunc(((tnext - t) | 0) / (spancount - 1)) | 0;
        }
      }

      s &= turbWrapMask;
      t &= turbWrapMask;

      // D_DrawTurbulent8Span
      do {
        const sturb =
          ((s + turbTable[turbOffset + ((t >> 16) & cycleMask)]!) >> 16) & 63;
        const tturb =
          ((t + turbTable[turbOffset + ((s >> 16) & cycleMask)]!) >> 16) & 63;
        viewBuf[pdest++] = pbase[(tturb << 6) + sturb]!;
        s = (s + sstep) | 0;
        t = (t + tstep) | 0;
      } while (--spancount > 0);

      s = snext;
      t = tnext;
    } while (count > 0);

    cur = cur.pnext;
  }
}

/**
 * Port of ref_soft/r_scan.c:Turbulent8.
 */
export function turbulent8(state: SoftState, pspan: SoftSpan | null): void {
  const turbOffset = Math.trunc(f(state.r_newrefdef.time * SPEED)) & (CYCLE - 1);
  drawTurbSpans(state, pspan, state.sintable, turbOffset);
}

/**
 * Port of ref_soft/r_scan.c:NonTurbulent8.
 * Used for scrolling water textures without sine turbulence.
 */
export function nonTurbulent8(state: SoftState, pspan: SoftSpan | null): void {
  drawTurbSpans(state, pspan, state.blanktable, 0);
}

/**
 * Port of ref_soft/r_scan.c:D_DrawSpans16.
 * Portable C version subdivides by 8 (matching ref_soft/r_scan.c:412-525).
 */
export function dDrawSpans16(state: SoftState, pspan: SoftSpan | null): void {
  const pbase = state.cacheblock;
  if (!pspan || !pbase) {
    return;
  }

  const viewBuf = state.d_viewbuffer;
  const screenwidth = state.r_screenwidth;
  const cachewidth = state.cachewidth;
  const sadjust = state.sadjust;
  const tadjust = state.tadjust;
  const bbextents = state.bbextents;
  const bbextentt = state.bbextentt;
  const d_sdivzstepu = state.d_sdivzstepu;
  const d_tdivzstepu = state.d_tdivzstepu;
  const d_zistepu = state.d_zistepu;
  const d_sdivzstepv = state.d_sdivzstepv;
  const d_tdivzstepv = state.d_tdivzstepv;
  const d_zistepv = state.d_zistepv;
  const d_sdivzorigin = state.d_sdivzorigin;
  const d_tdivzorigin = state.d_tdivzorigin;
  const d_ziorigin = state.d_ziorigin;

  const sdivz8stepu = f(d_sdivzstepu * 8);
  const tdivz8stepu = f(d_tdivzstepu * 8);
  const zi8stepu = f(d_zistepu * 8);

  let sstep = 0;
  let tstep = 0;
  let cur: SoftSpan | null = pspan;

  while (cur) {
    let pdest = (Math.imul(screenwidth, cur.v) + cur.u) | 0;
    let count = cur.count;
    if (count <= 0) {
      cur = cur.pnext;
      continue;
    }

    const du = f(cur.u);
    const dv = f(cur.v);

    let sdivz = f(f(d_sdivzorigin + f(dv * d_sdivzstepv)) + f(du * d_sdivzstepu));
    let tdivz = f(f(d_tdivzorigin + f(dv * d_tdivzstepv)) + f(du * d_tdivzstepu));
    let zi = f(f(d_ziorigin + f(dv * d_zistepv)) + f(du * d_zistepu));
    let z = f(f(0x10000) / zi);

    let s = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
    if (s > bbextents) {
      s = bbextents;
    } else if (s < 0) {
      s = 0;
    }

    let t = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
    if (t > bbextentt) {
      t = bbextentt;
    } else if (t < 0) {
      t = 0;
    }

    do {
      let spancount = count >= 8 ? 8 : count;
      count -= spancount;

      let snext: number;
      let tnext: number;

      if (count !== 0) {
        sdivz = f(sdivz + sdivz8stepu);
        tdivz = f(tdivz + tdivz8stepu);
        zi = f(zi + zi8stepu);
        z = f(f(0x10000) / zi);

        snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
        if (snext > bbextents) {
          snext = bbextents;
        } else if (snext < 8) {
          snext = 8;
        }

        tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
        if (tnext > bbextentt) {
          tnext = bbextentt;
        } else if (tnext < 8) {
          tnext = 8;
        }

        sstep = ((snext - s) | 0) >> 3;
        tstep = ((tnext - t) | 0) >> 3;
      } else {
        const spancountminus1 = f(spancount - 1);
        sdivz = f(sdivz + f(d_sdivzstepu * spancountminus1));
        tdivz = f(tdivz + f(d_tdivzstepu * spancountminus1));
        zi = f(zi + f(d_zistepu * spancountminus1));
        z = f(f(0x10000) / zi);

        snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
        if (snext > bbextents) {
          snext = bbextents;
        } else if (snext < 8) {
          snext = 8;
        }

        tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
        if (tnext > bbextentt) {
          tnext = bbextentt;
        } else if (tnext < 8) {
          tnext = 8;
        }

        if (spancount > 1) {
          sstep = Math.trunc(((snext - s) | 0) / (spancount - 1)) | 0;
          tstep = Math.trunc(((tnext - t) | 0) / (spancount - 1)) | 0;
        }
      }

      do {
        viewBuf[pdest++] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
        s = (s + sstep) | 0;
        t = (t + tstep) | 0;
      } while (--spancount > 0);

      s = snext;
      t = tnext;
    } while (count > 0);

    cur = cur.pnext;
  }
}

/**
 * Port of ref_soft/r_scan.c:D_DrawZSpans.
 */
export function dDrawZSpans(state: SoftState, pspan: SoftSpan | null): void {
  if (!pspan) {
    return;
  }

  const zbuf = state.d_pzbuffer;
  const zspantable = state.zspantable;
  const d_ziorigin = state.d_ziorigin;
  const d_zistepv = state.d_zistepv;
  const d_zistepu = state.d_zistepu;

  const izistep = cFloatToInt32(f(f(d_zistepu * 0x8000) * 0x10000));
  let cur: SoftSpan | null = pspan;

  while (cur) {
    let pdest = (zspantable[cur.v]! + cur.u) | 0;
    let count = cur.count;

    const du = f(cur.u);
    const dv = f(cur.v);
    const zi = f(f(d_ziorigin + f(dv * d_zistepv)) + f(du * d_zistepu));
    let izi = cFloatToInt32(f(f(zi * 0x8000) * 0x10000));

    if ((pdest & 1) !== 0) {
      zbuf[pdest++] = izi >> 16;
      izi = (izi + izistep) | 0;
      count--;
    }

    let doublecount = count >> 1;
    if (doublecount > 0) {
      do {
        let ltemp = izi >> 16;
        izi = (izi + izistep) | 0;
        ltemp |= izi & ~0xffff;
        izi = (izi + izistep) | 0;
        zbuf[pdest] = (ltemp << 16) >> 16;
        zbuf[pdest + 1] = ltemp >> 16;
        pdest += 2;
      } while (--doublecount > 0);
    }

    if ((count & 1) !== 0) {
      zbuf[pdest] = izi >> 16;
    }

    cur = cur.pnext;
  }
}

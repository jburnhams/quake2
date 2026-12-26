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

const f = Math.fround;
const IS_LITTLE_ENDIAN = new Uint16Array(new Uint32Array([1]).buffer)[0] === 1;
let cachedZbufRef: Int16Array | null = null;
let cachedZbuf32: Int32Array | null = null;

function getZbuf32(zbuf: Int16Array): Int32Array | null {
  if (!IS_LITTLE_ENDIAN || (zbuf.byteOffset & 3) !== 0) {
    return null;
  }
  if (zbuf !== cachedZbufRef) {
    cachedZbufRef = zbuf;
    cachedZbuf32 = new Int32Array(zbuf.buffer, zbuf.byteOffset, zbuf.length >> 1);
  }
  return cachedZbuf32;
}

function cFloatToInt32(v: number): number {
  if (!(v >= -2147483648 && v < 2147483648)) {
    return -2147483648;
  }
  return Math.trunc(v) | 0;
}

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
        viewBuf[pdest++] = pbase[(tturb << 6) + sturb] ?? 0;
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
function drawSpans16Pow2(
  viewBuf: Uint8Array,
  pbase: Uint8Array,
  screenwidth: number,
  cwShift: number,
  sadjust: number,
  tadjust: number,
  bbextents: number,
  bbextentt: number,
  d_sdivzstepu: number,
  d_tdivzstepu: number,
  d_zistepu: number,
  d_sdivzstepv: number,
  d_tdivzstepv: number,
  d_zistepv: number,
  d_sdivzorigin: number,
  d_tdivzorigin: number,
  d_ziorigin: number,
  pspan: SoftSpan,
): void {
  const sdivz8stepu = f(d_sdivzstepu * 8);
  const tdivz8stepu = f(d_tdivzstepu * 8);
  const zi8stepu = f(d_zistepu * 8);

  let sstep = 0;
  let tstep = 0;
  let cur: SoftSpan | null = pspan;

  while (cur) {
    let count = cur.count | 0;
    if (count <= 0) {
      cur = cur.pnext;
      continue;
    }

    const cu = cur.u | 0;
    const cv = cur.v | 0;
    let pdest = (Math.imul(screenwidth, cv) + cu) | 0;
    const du = f(cu);
    const dv = f(cv);

    let sdivz = f(f(d_sdivzorigin + f(dv * d_sdivzstepv)) + f(du * d_sdivzstepu));
    let tdivz = f(f(d_tdivzorigin + f(dv * d_tdivzstepv)) + f(du * d_tdivzstepu));
    let zi = f(f(d_ziorigin + f(dv * d_zistepv)) + f(du * d_zistepu));
    let z = f(65536.0 / zi);

    let s = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
    if (s > bbextents) s = bbextents;
    else if (s < 0) s = 0;

    let t = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
    if (t > bbextentt) t = bbextentt;
    else if (t < 0) t = 0;

    while (count > 8) {
      count -= 8;
      sdivz = f(sdivz + sdivz8stepu);
      tdivz = f(tdivz + tdivz8stepu);
      zi = f(zi + zi8stepu);
      z = f(65536.0 / zi);

      let snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
      if (snext > bbextents) snext = bbextents;
      else if (snext < 8) snext = 8;

      let tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
      if (tnext > bbextentt) tnext = bbextentt;
      else if (tnext < 8) tnext = 8;

      sstep = ((snext - s) | 0) >> 3;
      tstep = ((tnext - t) | 0) >> 3;

      viewBuf[pdest] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 1] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 2] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 3] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 4] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 5] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 6] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 7] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      pdest += 8;

      s = snext;
      t = tnext;
    }

    const spancountminus1 = f(count - 1);
    sdivz = f(sdivz + f(d_sdivzstepu * spancountminus1));
    tdivz = f(tdivz + f(d_tdivzstepu * spancountminus1));
    zi = f(zi + f(d_zistepu * spancountminus1));
    z = f(65536.0 / zi);

    let snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
    if (snext > bbextents) snext = bbextents;
    else if (snext < 8) snext = 8;

    let tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
    if (tnext > bbextentt) tnext = bbextentt;
    else if (tnext < 8) tnext = 8;

    if (count > 1) {
      sstep = Math.trunc(((snext - s) | 0) / (count - 1)) | 0;
      tstep = Math.trunc(((tnext - t) | 0) / (count - 1)) | 0;
    }

    do {
      viewBuf[pdest++] = pbase[(s >> 16) + ((t >> 16) << cwShift)]!;
      s = (s + sstep) | 0;
      t = (t + tstep) | 0;
    } while (--count > 0);

    cur = cur.pnext;
  }
}

function drawSpans16Generic(
  viewBuf: Uint8Array,
  pbase: Uint8Array,
  screenwidth: number,
  cachewidth: number,
  sadjust: number,
  tadjust: number,
  bbextents: number,
  bbextentt: number,
  d_sdivzstepu: number,
  d_tdivzstepu: number,
  d_zistepu: number,
  d_sdivzstepv: number,
  d_tdivzstepv: number,
  d_zistepv: number,
  d_sdivzorigin: number,
  d_tdivzorigin: number,
  d_ziorigin: number,
  pspan: SoftSpan,
): void {
  const sdivz8stepu = f(d_sdivzstepu * 8);
  const tdivz8stepu = f(d_tdivzstepu * 8);
  const zi8stepu = f(d_zistepu * 8);

  let sstep = 0;
  let tstep = 0;
  let cur: SoftSpan | null = pspan;

  while (cur) {
    let count = cur.count | 0;
    if (count <= 0) {
      cur = cur.pnext;
      continue;
    }

    const cu = cur.u | 0;
    const cv = cur.v | 0;
    let pdest = (Math.imul(screenwidth, cv) + cu) | 0;
    const du = f(cu);
    const dv = f(cv);

    let sdivz = f(f(d_sdivzorigin + f(dv * d_sdivzstepv)) + f(du * d_sdivzstepu));
    let tdivz = f(f(d_tdivzorigin + f(dv * d_tdivzstepv)) + f(du * d_tdivzstepu));
    let zi = f(f(d_ziorigin + f(dv * d_zistepv)) + f(du * d_zistepu));
    let z = f(65536.0 / zi);

    let s = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
    if (s > bbextents) s = bbextents;
    else if (s < 0) s = 0;

    let t = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
    if (t > bbextentt) t = bbextentt;
    else if (t < 0) t = 0;

    while (count > 8) {
      count -= 8;
      sdivz = f(sdivz + sdivz8stepu);
      tdivz = f(tdivz + tdivz8stepu);
      zi = f(zi + zi8stepu);
      z = f(65536.0 / zi);

      let snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
      if (snext > bbextents) snext = bbextents;
      else if (snext < 8) snext = 8;

      let tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
      if (tnext > bbextentt) tnext = bbextentt;
      else if (tnext < 8) tnext = 8;

      sstep = ((snext - s) | 0) >> 3;
      tstep = ((tnext - t) | 0) >> 3;

      viewBuf[pdest] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 1] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 2] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 3] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 4] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 5] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 6] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      s = (s + sstep) | 0; t = (t + tstep) | 0;
      viewBuf[pdest + 7] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      pdest += 8;

      s = snext;
      t = tnext;
    }

    const spancountminus1 = f(count - 1);
    sdivz = f(sdivz + f(d_sdivzstepu * spancountminus1));
    tdivz = f(tdivz + f(d_tdivzstepu * spancountminus1));
    zi = f(zi + f(d_zistepu * spancountminus1));
    z = f(65536.0 / zi);

    let snext = (Math.trunc(f(sdivz * z)) + sadjust) | 0;
    if (snext > bbextents) snext = bbextents;
    else if (snext < 8) snext = 8;

    let tnext = (Math.trunc(f(tdivz * z)) + tadjust) | 0;
    if (tnext > bbextentt) tnext = bbextentt;
    else if (tnext < 8) tnext = 8;

    if (count > 1) {
      sstep = Math.trunc(((snext - s) | 0) / (count - 1)) | 0;
      tstep = Math.trunc(((tnext - t) | 0) / (count - 1)) | 0;
    }

    do {
      viewBuf[pdest++] = pbase[(s >> 16) + Math.imul(t >> 16, cachewidth)]!;
      s = (s + sstep) | 0;
      t = (t + tstep) | 0;
    } while (--count > 0);

    cur = cur.pnext;
  }
}

export function dDrawSpans16(state: SoftState, pspan: SoftSpan | null): void {
  const pbase = state.cacheblock;
  if (!pspan || !pbase) {
    return;
  }
  const cachewidth = state.cachewidth | 0;
  if (cachewidth > 0 && (cachewidth & (cachewidth - 1)) === 0) {
    drawSpans16Pow2(
      state.d_viewbuffer, pbase, state.r_screenwidth | 0, 31 - Math.clz32(cachewidth),
      state.sadjust | 0, state.tadjust | 0, state.bbextents | 0, state.bbextentt | 0,
      state.d_sdivzstepu, state.d_tdivzstepu, state.d_zistepu,
      state.d_sdivzstepv, state.d_tdivzstepv, state.d_zistepv,
      state.d_sdivzorigin, state.d_tdivzorigin, state.d_ziorigin,
      pspan,
    );
  } else {
    drawSpans16Generic(
      state.d_viewbuffer, pbase, state.r_screenwidth | 0, cachewidth,
      state.sadjust | 0, state.tadjust | 0, state.bbextents | 0, state.bbextentt | 0,
      state.d_sdivzstepu, state.d_tdivzstepu, state.d_zistepu,
      state.d_sdivzstepv, state.d_tdivzstepv, state.d_zistepv,
      state.d_sdivzorigin, state.d_tdivzorigin, state.d_ziorigin,
      pspan,
    );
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
  const zbuf32 = getZbuf32(zbuf);
  const zspantable = state.zspantable;
  const d_ziorigin = state.d_ziorigin;
  const d_zistepv = state.d_zistepv;
  const d_zistepu = state.d_zistepu;

  const izistep = cFloatToInt32(f(f(d_zistepu * 0x8000) * 0x10000));
  let cur: SoftSpan | null = pspan;

  if (zbuf32) {
    while (cur) {
      const cu = cur.u | 0;
      const cv = cur.v | 0;
      let pdest = (zspantable[cv]! + cu) | 0;
      let count = cur.count | 0;

      const du = f(cu);
      const dv = f(cv);
      const zi = f(f(d_ziorigin + f(dv * d_zistepv)) + f(du * d_zistepu));
      let izi = cFloatToInt32(f(f(zi * 0x8000) * 0x10000));

      if ((pdest & 1) !== 0) {
        zbuf[pdest++] = izi >> 16;
        izi = (izi + izistep) | 0;
        count--;
      }

      let doublecount = count >> 1;
      if (doublecount > 0) {
        let idx32 = pdest >> 1;
        do {
          // Match ref_soft/r_scan.c:575 signed `int izi >> 16` (sign-extends on izi < 0 / overflow).
          let ltemp = izi >> 16;
          izi = (izi + izistep) | 0;
          ltemp |= izi & ~0xffff;
          izi = (izi + izistep) | 0;
          zbuf32[idx32++] = ltemp;
        } while (--doublecount > 0);
        pdest = idx32 << 1;
      }

      if ((count & 1) !== 0) {
        zbuf[pdest] = izi >> 16;
      }

      cur = cur.pnext;
    }
    return;
  }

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
        // Match ref_soft/r_scan.c:575 signed `int izi >> 16` (sign-extends on izi < 0 / overflow).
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

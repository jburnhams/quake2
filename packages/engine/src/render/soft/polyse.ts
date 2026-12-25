import { floorDivMod, f } from './math.js';
import { MAX_LBM_HEIGHT } from './model.js';
import {
  MAXHEIGHT,
  RDF_IRGOGGLES,
  RF_IR_VISIBLE,
  type SoftFinalVert,
  type SoftState,
} from './state.js';
import { ADIVTAB, RAND1K, RAND1K_MASK } from './tables.js';

const DPS_MAXSPANS = MAXHEIGHT + 1;

// Port of ref_soft/r_polyse.c:irtable (PGM IR goggles palette remapping, 256 bytes)
const IRTABLE = new Uint8Array([
  79, 78, 77, 76, 75, 74, 73, 72, // black/white
  71, 70, 69, 68, 67, 66, 65, 64,
  64, 65, 66, 67, 68, 69, 70, 71, // dark taupe
  72, 73, 74, 75, 76, 77, 78, 79,

  64, 65, 66, 67, 68, 69, 70, 71, // slate grey
  72, 73, 74, 75, 76, 77, 78, 79,
  208, 208, 208, 208, 208, 208, 208, 208, // unused?'
  64, 66, 68, 70, 72, 74, 76, 78, // dark yellow

  64, 65, 66, 67, 68, 69, 70, 71, // dark red
  72, 73, 74, 75, 76, 77, 78, 79,
  64, 65, 66, 67, 68, 69, 70, 71, // grey/tan
  72, 73, 74, 75, 76, 77, 78, 79,

  64, 66, 68, 70, 72, 74, 76, 78, // chocolate
  68, 67, 66, 65, 64, 65, 66, 67, // mauve / teal
  68, 69, 70, 71, 72, 73, 74, 75,
  76, 76, 77, 77, 78, 78, 79, 79,

  64, 65, 66, 67, 68, 69, 70, 71, // more mauve
  72, 73, 74, 75, 76, 77, 78, 79,
  64, 65, 66, 67, 68, 69, 70, 71, // olive
  72, 73, 74, 75, 76, 77, 78, 79,

  64, 65, 66, 67, 68, 69, 70, 71, // maroon
  72, 73, 74, 75, 76, 77, 78, 79,
  64, 65, 66, 67, 68, 69, 70, 71, // sky blue
  72, 73, 74, 75, 76, 77, 78, 79,

  64, 65, 66, 67, 68, 69, 70, 71, // olive again
  72, 73, 74, 75, 76, 77, 78, 79,
  64, 65, 66, 67, 68, 69, 70, 71, // nuclear green
  64, 65, 66, 67, 68, 69, 70, 71, // bright yellow

  64, 65, 66, 67, 68, 69, 70, 71, // fire colors
  72, 73, 74, 75, 76, 77, 78, 79,
  208, 208, 64, 64, 70, 71, 72, 64, // mishmash1
  66, 68, 70, 64, 65, 66, 67, 68, // mishmash2
]);

interface SpanPackage {
  pdest: number;
  pz: number;
  count: number;
  ptex: number;
  sfrac: number;
  tfrac: number;
  light: number;
  zi: number;
}

interface EdgeTable {
  readonly isflattop: number;
  readonly numleftedges: number;
  readonly pleftedgevert0: number;
  readonly pleftedgevert1: number;
  readonly pleftedgevert2: number;
  readonly numrightedges: number;
  readonly prightedgevert0: number;
  readonly prightedgevert1: number;
  readonly prightedgevert2: number;
}

// Vertex indices: 0 = r_p0, 1 = r_p1, 2 = r_p2, -1 = NULL
const EDGETABLES: readonly EdgeTable[] = [
  { isflattop: 0, numleftedges: 1, pleftedgevert0: 0, pleftedgevert1: 2, pleftedgevert2: -1, numrightedges: 2, prightedgevert0: 0, prightedgevert1: 1, prightedgevert2: 2 },
  { isflattop: 0, numleftedges: 2, pleftedgevert0: 1, pleftedgevert1: 0, pleftedgevert2: 2, numrightedges: 1, prightedgevert0: 1, prightedgevert1: 2, prightedgevert2: -1 },
  { isflattop: 1, numleftedges: 1, pleftedgevert0: 0, pleftedgevert1: 2, pleftedgevert2: -1, numrightedges: 1, prightedgevert0: 1, prightedgevert1: 2, prightedgevert2: -1 },
  { isflattop: 0, numleftedges: 1, pleftedgevert0: 1, pleftedgevert1: 0, pleftedgevert2: -1, numrightedges: 2, prightedgevert0: 1, prightedgevert1: 2, prightedgevert2: 0 },
  { isflattop: 0, numleftedges: 2, pleftedgevert0: 0, pleftedgevert1: 2, pleftedgevert2: 1, numrightedges: 1, prightedgevert0: 0, prightedgevert1: 1, prightedgevert2: -1 },
  { isflattop: 0, numleftedges: 1, pleftedgevert0: 2, pleftedgevert1: 1, pleftedgevert2: -1, numrightedges: 1, prightedgevert0: 2, prightedgevert1: 0, prightedgevert2: -1 },
  { isflattop: 0, numleftedges: 1, pleftedgevert0: 2, pleftedgevert1: 1, pleftedgevert2: -1, numrightedges: 2, prightedgevert0: 2, prightedgevert1: 0, prightedgevert2: 1 },
  { isflattop: 0, numleftedges: 2, pleftedgevert0: 2, pleftedgevert1: 1, pleftedgevert2: 0, numrightedges: 1, prightedgevert0: 2, prightedgevert1: 0, prightedgevert2: -1 },
  { isflattop: 0, numleftedges: 1, pleftedgevert0: 1, pleftedgevert1: 0, pleftedgevert2: -1, numrightedges: 1, prightedgevert0: 1, prightedgevert1: 2, prightedgevert2: -1 },
  { isflattop: 1, numleftedges: 1, pleftedgevert0: 2, pleftedgevert1: 1, pleftedgevert2: -1, numrightedges: 1, prightedgevert0: 0, prightedgevert1: 1, prightedgevert2: -1 },
  { isflattop: 1, numleftedges: 1, pleftedgevert0: 1, pleftedgevert1: 0, pleftedgevert2: -1, numrightedges: 1, prightedgevert0: 2, prightedgevert1: 0, prightedgevert2: -1 },
  { isflattop: 0, numleftedges: 1, pleftedgevert0: 0, pleftedgevert1: 2, pleftedgevert2: -1, numrightedges: 1, prightedgevert0: 0, prightedgevert1: 1, prightedgevert2: -1 },
];

export type PolysetSpanDrawer = (state: SoftState, startIdx: number) => void;

export interface PolysetState {
  rand1k_index: number;
  iractive: number;
  aliastriangleparms: {
    a: SoftFinalVert | null;
    b: SoftFinalVert | null;
    c: SoftFinalVert | null;
  };
  r_p: [Int32Array, Int32Array, Int32Array];
  d_xdenom: number;
  pedgetable: EdgeTable;
  a_sstepxfrac: number;
  a_tstepxfrac: number;
  r_lstepx: number;
  a_ststepxwhole: number;
  r_sstepx: number;
  r_tstepx: number;
  r_lstepy: number;
  r_sstepy: number;
  r_tstepy: number;
  r_zistepx: number;
  r_zistepy: number;
  d_aspancount: number;
  d_countextrastep: number;
  ubasestep: number;
  errorterm: number;
  erroradjustup: number;
  erroradjustdown: number;
  a_spans: SpanPackage[];
  d_pedgespanpackage: number;
  ystart: number;
  d_pdest: number;
  d_ptex: number;
  d_pz: number;
  d_sfrac: number;
  d_tfrac: number;
  d_light: number;
  d_zi: number;
  d_ptexextrastep: number;
  d_sfracextrastep: number;
  d_tfracextrastep: number;
  d_lightextrastep: number;
  d_pdestextrastep: number;
  d_lightbasestep: number;
  d_pdestbasestep: number;
  d_ptexbasestep: number;
  d_sfracbasestep: number;
  d_tfracbasestep: number;
  d_ziextrastep: number;
  d_zibasestep: number;
  d_pzextrastep: number;
  d_pzbasestep: number;
  skintable: Int32Array;
  skinwidth: number;
  skinstart: Uint8Array | null;
  d_pdrawspans: PolysetSpanDrawer;
}

const polysetStates = new WeakMap<SoftState, PolysetState>();

function createEmptySpanPackage(): SpanPackage {
  return {
    pdest: 0,
    pz: 0,
    count: 0,
    ptex: 0,
    sfrac: 0,
    tfrac: 0,
    light: 0,
    zi: 0,
  };
}

export function getPolysetState(state: SoftState): PolysetState {
  let p = polysetStates.get(state);
  if (!p) {
    const a_spans = new Array<SpanPackage>(DPS_MAXSPANS);
    for (let i = 0; i < DPS_MAXSPANS; i++) {
      a_spans[i] = createEmptySpanPackage();
    }
    p = {
      rand1k_index: 0,
      iractive: 0,
      aliastriangleparms: { a: null, b: null, c: null },
      r_p: [new Int32Array(6), new Int32Array(6), new Int32Array(6)],
      d_xdenom: 0,
      pedgetable: EDGETABLES[0]!,
      a_sstepxfrac: 0,
      a_tstepxfrac: 0,
      r_lstepx: 0,
      a_ststepxwhole: 0,
      r_sstepx: 0,
      r_tstepx: 0,
      r_lstepy: 0,
      r_sstepy: 0,
      r_tstepy: 0,
      r_zistepx: 0,
      r_zistepy: 0,
      d_aspancount: 0,
      d_countextrastep: 0,
      ubasestep: 0,
      errorterm: 0,
      erroradjustup: 0,
      erroradjustdown: 0,
      a_spans,
      d_pedgespanpackage: 0,
      ystart: 0,
      d_pdest: 0,
      d_ptex: 0,
      d_pz: 0,
      d_sfrac: 0,
      d_tfrac: 0,
      d_light: 0,
      d_zi: 0,
      d_ptexextrastep: 0,
      d_sfracextrastep: 0,
      d_tfracextrastep: 0,
      d_lightextrastep: 0,
      d_pdestextrastep: 0,
      d_lightbasestep: 0,
      d_pdestbasestep: 0,
      d_ptexbasestep: 0,
      d_sfracbasestep: 0,
      d_tfracbasestep: 0,
      d_ziextrastep: 0,
      d_zibasestep: 0,
      d_pzextrastep: 0,
      d_pzbasestep: 0,
      skintable: new Int32Array(MAX_LBM_HEIGHT),
      skinwidth: 0,
      skinstart: null,
      d_pdrawspans: rPolysetDrawSpans8Opaque,
    };
    polysetStates.set(state, p);
  }
  return p;
}

export function setAliasTriangleParms(
  state: SoftState,
  a: SoftFinalVert,
  b: SoftFinalVert,
  c: SoftFinalVert,
): void {
  const p = getPolysetState(state);
  p.aliastriangleparms.a = a;
  p.aliastriangleparms.b = b;
  p.aliastriangleparms.c = c;
}

export function setPolysetDrawSpans(
  state: SoftState,
  fn: PolysetSpanDrawer,
): void {
  getPolysetState(state).d_pdrawspans = fn;
}

export function setPolysetIrActive(state: SoftState, active: number): void {
  getPolysetState(state).iractive = active | 0;
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetUpdateTables.
 */
export function rPolysetUpdateTables(state: SoftState): void {
  const p = getPolysetState(state);
  const desc = state.r_affinetridesc;

  if (desc.skinwidth !== p.skinwidth || desc.pskin !== p.skinstart) {
    p.skinwidth = desc.skinwidth | 0;
    p.skinstart = desc.pskin;
    let s = 0;
    for (let i = 0; i < MAX_LBM_HEIGHT; i++, s = (s + p.skinwidth) | 0) {
      p.skintable[i] = s;
    }
  }
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetScanLeftEdge_C.
 */
function rPolysetScanLeftEdgeC(state: SoftState, p: PolysetState, height: number): void {
  const skinwidth = state.r_affinetridesc.skinwidth | 0;
  let remaining = height | 0;

  while (remaining > 0) {
    const sp = p.a_spans[p.d_pedgespanpackage]!;
    sp.pdest = p.d_pdest;
    sp.pz = p.d_pz;
    sp.count = p.d_aspancount;
    sp.ptex = p.d_ptex;
    sp.sfrac = p.d_sfrac;
    sp.tfrac = p.d_tfrac;
    // FIXME: need to clamp l, s, t, at both ends?
    sp.light = p.d_light;
    sp.zi = p.d_zi;

    p.d_pedgespanpackage = (p.d_pedgespanpackage + 1) | 0;

    p.errorterm = (p.errorterm + p.erroradjustup) | 0;
    if (p.errorterm >= 0) {
      p.d_pdest = (p.d_pdest + p.d_pdestextrastep) | 0;
      p.d_pz = (p.d_pz + p.d_pzextrastep) | 0;
      p.d_aspancount = (p.d_aspancount + p.d_countextrastep) | 0;
      p.d_ptex = (p.d_ptex + p.d_ptexextrastep) | 0;
      p.d_sfrac = (p.d_sfrac + p.d_sfracextrastep) | 0;
      p.d_ptex = (p.d_ptex + (p.d_sfrac >> 16)) | 0;

      p.d_sfrac &= 0xffff;
      p.d_tfrac = (p.d_tfrac + p.d_tfracextrastep) | 0;
      if (p.d_tfrac & 0x10000) {
        p.d_ptex = (p.d_ptex + skinwidth) | 0;
        p.d_tfrac &= 0xffff;
      }
      p.d_light = (p.d_light + p.d_lightextrastep) | 0;
      p.d_zi = (p.d_zi + p.d_ziextrastep) | 0;
      p.errorterm = (p.errorterm - p.erroradjustdown) | 0;
    } else {
      p.d_pdest = (p.d_pdest + p.d_pdestbasestep) | 0;
      p.d_pz = (p.d_pz + p.d_pzbasestep) | 0;
      p.d_aspancount = (p.d_aspancount + p.ubasestep) | 0;
      p.d_ptex = (p.d_ptex + p.d_ptexbasestep) | 0;
      p.d_sfrac = (p.d_sfrac + p.d_sfracbasestep) | 0;
      p.d_ptex = (p.d_ptex + (p.d_sfrac >> 16)) | 0;
      p.d_sfrac &= 0xffff;
      p.d_tfrac = (p.d_tfrac + p.d_tfracbasestep) | 0;
      if (p.d_tfrac & 0x10000) {
        p.d_ptex = (p.d_ptex + skinwidth) | 0;
        p.d_tfrac &= 0xffff;
      }
      p.d_light = (p.d_light + p.d_lightbasestep) | 0;
      p.d_zi = (p.d_zi + p.d_zibasestep) | 0;
    }

    remaining = (remaining - 1) | 0;
  }
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetSetUpForLineScan.
 */
function rPolysetSetUpForLineScan(
  p: PolysetState,
  startvertu: number,
  startvertv: number,
  endvertu: number,
  endvertv: number,
): void {
  p.errorterm = -1;

  const tm = ((endvertu | 0) - (startvertu | 0)) | 0;
  const tn = ((endvertv | 0) - (startvertv | 0)) | 0;

  if (tm <= 16 && tm >= -15 && tn <= 16 && tn >= -15) {
    const idx = (((tm + 15) << 5) + (tn + 15)) << 1;
    p.ubasestep = ADIVTAB[idx]!;
    p.erroradjustup = ADIVTAB[idx + 1]!;
    p.erroradjustdown = tn;
  } else {
    const dm = f(tm);
    const dn = f(tn);
    const [q, r] = floorDivMod(dm, dn);
    p.ubasestep = q;
    p.erroradjustup = r;
    p.erroradjustdown = Math.trunc(dn) | 0;
  }
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetCalcGradients (portable #if !id386 path).
 */
function rPolysetCalcGradients(p: PolysetState, skinwidth: number): void {
  const r_p0 = p.r_p[0];
  const r_p1 = p.r_p[1];
  const r_p2 = p.r_p[2];

  const p00_minus_p20 = f((r_p0[0]! - r_p2[0]!) | 0);
  const p01_minus_p21 = f((r_p0[1]! - r_p2[1]!) | 0);
  const p10_minus_p20 = f((r_p1[0]! - r_p2[0]!) | 0);
  const p11_minus_p21 = f((r_p1[1]! - r_p2[1]!) | 0);

  const xstepdenominv = f(1.0 / f(p.d_xdenom));
  const ystepdenominv = f(-xstepdenominv);

  // ceil() for light so positive steps are exaggerated, negative steps
  // diminished, pushing us away from underflow toward overflow.
  let t0 = f((r_p0[4]! - r_p2[4]!) | 0);
  let t1 = f((r_p1[4]! - r_p2[4]!) | 0);
  p.r_lstepx = Math.trunc(
    Math.ceil(f(f(f(t1 * p01_minus_p21) - f(t0 * p11_minus_p21)) * xstepdenominv)),
  ) | 0;
  p.r_lstepy = Math.trunc(
    Math.ceil(f(f(f(t1 * p00_minus_p20) - f(t0 * p10_minus_p20)) * ystepdenominv)),
  ) | 0;

  t0 = f((r_p0[2]! - r_p2[2]!) | 0);
  t1 = f((r_p1[2]! - r_p2[2]!) | 0);
  p.r_sstepx = Math.trunc(
    f(f(f(t1 * p01_minus_p21) - f(t0 * p11_minus_p21)) * xstepdenominv),
  ) | 0;
  p.r_sstepy = Math.trunc(
    f(f(f(t1 * p00_minus_p20) - f(t0 * p10_minus_p20)) * ystepdenominv),
  ) | 0;

  t0 = f((r_p0[3]! - r_p2[3]!) | 0);
  t1 = f((r_p1[3]! - r_p2[3]!) | 0);
  p.r_tstepx = Math.trunc(
    f(f(f(t1 * p01_minus_p21) - f(t0 * p11_minus_p21)) * xstepdenominv),
  ) | 0;
  p.r_tstepy = Math.trunc(
    f(f(f(t1 * p00_minus_p20) - f(t0 * p10_minus_p20)) * ystepdenominv),
  ) | 0;

  t0 = f((r_p0[5]! - r_p2[5]!) | 0);
  t1 = f((r_p1[5]! - r_p2[5]!) | 0);
  p.r_zistepx = Math.trunc(
    f(f(f(t1 * p01_minus_p21) - f(t0 * p11_minus_p21)) * xstepdenominv),
  ) | 0;
  p.r_zistepy = Math.trunc(
    f(f(f(t1 * p00_minus_p20) - f(t0 * p10_minus_p20)) * ystepdenominv),
  ) | 0;

  p.a_sstepxfrac = p.r_sstepx & 0xffff;
  p.a_tstepxfrac = p.r_tstepx & 0xffff;
  p.a_ststepxwhole = (Math.imul(skinwidth, p.r_tstepx >> 16) + (p.r_sstepx >> 16)) | 0;
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetDrawThreshSpans8.
 * Random fizzle fade rasterizer.
 */
export function rPolysetDrawThreshSpans8(state: SoftState, startIdx: number): void {
  const p = getPolysetState(state);
  const pskin = state.r_affinetridesc.pskin;
  if (!pskin) {
    return;
  }
  const skinwidth = state.r_affinetridesc.skinwidth | 0;
  const visThresh = state.r_affinetridesc.vis_thresh | 0;
  const dest = state.d_viewbuffer;
  const pz = state.d_pzbuffer;
  const colormap = state.vid.colormap;
  const a_spans = p.a_spans;

  let idx = startIdx | 0;
  while (true) {
    const sp = a_spans[idx]!;
    let lcount = (p.d_aspancount - sp.count) | 0;

    p.errorterm = (p.errorterm + p.erroradjustup) | 0;
    if (p.errorterm >= 0) {
      p.d_aspancount = (p.d_aspancount + p.d_countextrastep) | 0;
      p.errorterm = (p.errorterm - p.erroradjustdown) | 0;
    } else {
      p.d_aspancount = (p.d_aspancount + p.ubasestep) | 0;
    }

    if (lcount > 0) {
      let lpdest = sp.pdest;
      let lptex = sp.ptex;
      let lpz = sp.pz;
      let lsfrac = sp.sfrac;
      let ltfrac = sp.tfrac;
      let llight = sp.light;
      let lzi = sp.zi;

      do {
        if ((lzi >> 16) >= pz[lpz]!) {
          p.rand1k_index = (p.rand1k_index + 1) & RAND1K_MASK;
          if (RAND1K[p.rand1k_index]! <= visThresh) {
            dest[lpdest] = colormap[(pskin[lptex] ?? 0) + (llight & 0xff00)]!;
            pz[lpz] = lzi >> 16;
          }
        }

        lpdest = (lpdest + 1) | 0;
        lzi = (lzi + p.r_zistepx) | 0;
        lpz = (lpz + 1) | 0;
        llight = (llight + p.r_lstepx) | 0;
        lptex = (lptex + p.a_ststepxwhole) | 0;
        lsfrac = (lsfrac + p.a_sstepxfrac) | 0;
        lptex = (lptex + (lsfrac >> 16)) | 0;
        lsfrac &= 0xffff;
        ltfrac = (ltfrac + p.a_tstepxfrac) | 0;
        if (ltfrac & 0x10000) {
          lptex = (lptex + skinwidth) | 0;
          ltfrac &= 0xffff;
        }
        lcount = (lcount - 1) | 0;
      } while (lcount !== 0);
    }

    idx = (idx + 1) | 0;
    if (a_spans[idx]!.count === -999999) {
      break;
    }
  }
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetDrawSpans8_33.
 */
export function rPolysetDrawSpans8_33(state: SoftState, startIdx: number): void {
  const p = getPolysetState(state);
  const pskin = state.r_affinetridesc.pskin;
  if (!pskin) {
    return;
  }
  const skinwidth = state.r_affinetridesc.skinwidth | 0;
  const dest = state.d_viewbuffer;
  const pz = state.d_pzbuffer;
  const colormap = state.vid.colormap;
  const alphamap = state.vid.alphamap;
  const a_spans = p.a_spans;
  const r_zistepx = p.r_zistepx | 0;
  const r_lstepx = p.r_lstepx | 0;
  const a_ststepxwhole = p.a_ststepxwhole | 0;
  const a_sstepxfrac = p.a_sstepxfrac | 0;
  const a_tstepxfrac = p.a_tstepxfrac | 0;
  const erroradjustup = p.erroradjustup | 0;
  const erroradjustdown = p.erroradjustdown | 0;
  const d_countextrastep = p.d_countextrastep | 0;
  const ubasestep = p.ubasestep | 0;
  let d_aspancount = p.d_aspancount | 0;
  let errorterm = p.errorterm | 0;

  let idx = startIdx | 0;
  while (true) {
    const sp = a_spans[idx]!;
    let lcount = (d_aspancount - sp.count) | 0;

    errorterm = (errorterm + erroradjustup) | 0;
    if (errorterm >= 0) {
      d_aspancount = (d_aspancount + d_countextrastep) | 0;
      errorterm = (errorterm - erroradjustdown) | 0;
    } else {
      d_aspancount = (d_aspancount + ubasestep) | 0;
    }

    if (lcount > 0) {
      let lpdest = sp.pdest;
      let lptex = sp.ptex;
      let lpz = sp.pz;
      let lsfrac = sp.sfrac;
      let ltfrac = sp.tfrac;
      let llight = sp.light;
      let lzi = sp.zi;

      do {
        if ((lzi >> 16) >= pz[lpz]!) {
          const temp = colormap[(pskin[lptex] ?? 0) + (llight & 0xff00)]!;
          dest[lpdest] = alphamap[temp + (dest[lpdest]! << 8)]!;
        }

        lpdest = (lpdest + 1) | 0;
        lzi = (lzi + r_zistepx) | 0;
        lpz = (lpz + 1) | 0;
        llight = (llight + r_lstepx) | 0;
        lptex = (lptex + a_ststepxwhole) | 0;
        lsfrac = (lsfrac + a_sstepxfrac) | 0;
        lptex = (lptex + (lsfrac >> 16)) | 0;
        lsfrac &= 0xffff;
        ltfrac = (ltfrac + a_tstepxfrac) | 0;
        if (ltfrac & 0x10000) {
          lptex = (lptex + skinwidth) | 0;
          ltfrac &= 0xffff;
        }
        lcount = (lcount - 1) | 0;
      } while (lcount !== 0);
    }

    idx = (idx + 1) | 0;
    if (a_spans[idx]!.count === -999999) {
      break;
    }
  }
  p.d_aspancount = d_aspancount;
  p.errorterm = errorterm;
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetDrawSpansConstant8_33.
 */
export function rPolysetDrawSpansConstant8_33(state: SoftState, startIdx: number): void {
  const p = getPolysetState(state);
  const dest = state.d_viewbuffer;
  const pz = state.d_pzbuffer;
  const alphamap = state.vid.alphamap;
  const blendColor = state.r_aliasblendcolor | 0;
  const a_spans = p.a_spans;

  let idx = startIdx | 0;
  while (true) {
    const sp = a_spans[idx]!;
    let lcount = (p.d_aspancount - sp.count) | 0;

    p.errorterm = (p.errorterm + p.erroradjustup) | 0;
    if (p.errorterm >= 0) {
      p.d_aspancount = (p.d_aspancount + p.d_countextrastep) | 0;
      p.errorterm = (p.errorterm - p.erroradjustdown) | 0;
    } else {
      p.d_aspancount = (p.d_aspancount + p.ubasestep) | 0;
    }

    if (lcount > 0) {
      let lpdest = sp.pdest;
      let lpz = sp.pz;
      let lzi = sp.zi;

      do {
        if ((lzi >> 16) >= pz[lpz]!) {
          dest[lpdest] = alphamap[blendColor + dest[lpdest]! * 256]!;
        }
        lpdest = (lpdest + 1) | 0;
        lzi = (lzi + p.r_zistepx) | 0;
        lpz = (lpz + 1) | 0;
        lcount = (lcount - 1) | 0;
      } while (lcount !== 0);
    }

    idx = (idx + 1) | 0;
    if (a_spans[idx]!.count === -999999) {
      break;
    }
  }
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetDrawSpans8_66.
 */
export function rPolysetDrawSpans8_66(state: SoftState, startIdx: number): void {
  const p = getPolysetState(state);
  const pskin = state.r_affinetridesc.pskin;
  if (!pskin) {
    return;
  }
  const skinwidth = state.r_affinetridesc.skinwidth | 0;
  const dest = state.d_viewbuffer;
  const pz = state.d_pzbuffer;
  const colormap = state.vid.colormap;
  const alphamap = state.vid.alphamap;
  const a_spans = p.a_spans;
  const r_zistepx = p.r_zistepx | 0;
  const r_lstepx = p.r_lstepx | 0;
  const a_ststepxwhole = p.a_ststepxwhole | 0;
  const a_sstepxfrac = p.a_sstepxfrac | 0;
  const a_tstepxfrac = p.a_tstepxfrac | 0;
  const erroradjustup = p.erroradjustup | 0;
  const erroradjustdown = p.erroradjustdown | 0;
  const d_countextrastep = p.d_countextrastep | 0;
  const ubasestep = p.ubasestep | 0;
  let d_aspancount = p.d_aspancount | 0;
  let errorterm = p.errorterm | 0;

  let idx = startIdx | 0;
  while (true) {
    const sp = a_spans[idx]!;
    let lcount = (d_aspancount - sp.count) | 0;

    errorterm = (errorterm + erroradjustup) | 0;
    if (errorterm >= 0) {
      d_aspancount = (d_aspancount + d_countextrastep) | 0;
      errorterm = (errorterm - erroradjustdown) | 0;
    } else {
      d_aspancount = (d_aspancount + ubasestep) | 0;
    }

    if (lcount > 0) {
      let lpdest = sp.pdest;
      let lptex = sp.ptex;
      let lpz = sp.pz;
      let lsfrac = sp.sfrac;
      let ltfrac = sp.tfrac;
      let llight = sp.light;
      let lzi = sp.zi;

      do {
        if ((lzi >> 16) >= pz[lpz]!) {
          const temp = colormap[(pskin[lptex] ?? 0) + (llight & 0xff00)]!;
          dest[lpdest] = alphamap[(temp << 8) + dest[lpdest]!]!;
          pz[lpz] = lzi >> 16;
        }

        lpdest = (lpdest + 1) | 0;
        lzi = (lzi + r_zistepx) | 0;
        lpz = (lpz + 1) | 0;
        llight = (llight + r_lstepx) | 0;
        lptex = (lptex + a_ststepxwhole) | 0;
        lsfrac = (lsfrac + a_sstepxfrac) | 0;
        lptex = (lptex + (lsfrac >> 16)) | 0;
        lsfrac &= 0xffff;
        ltfrac = (ltfrac + a_tstepxfrac) | 0;
        if (ltfrac & 0x10000) {
          lptex = (lptex + skinwidth) | 0;
          ltfrac &= 0xffff;
        }
        lcount = (lcount - 1) | 0;
      } while (lcount !== 0);
    }

    idx = (idx + 1) | 0;
    if (a_spans[idx]!.count === -999999) {
      break;
    }
  }
  p.d_aspancount = d_aspancount;
  p.errorterm = errorterm;
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetDrawSpansConstant8_66.
 */
export function rPolysetDrawSpansConstant8_66(state: SoftState, startIdx: number): void {
  const p = getPolysetState(state);
  const dest = state.d_viewbuffer;
  const pz = state.d_pzbuffer;
  const alphamap = state.vid.alphamap;
  const blendColor = (state.r_aliasblendcolor | 0) * 256;
  const a_spans = p.a_spans;

  let idx = startIdx | 0;
  while (true) {
    const sp = a_spans[idx]!;
    let lcount = (p.d_aspancount - sp.count) | 0;

    p.errorterm = (p.errorterm + p.erroradjustup) | 0;
    if (p.errorterm >= 0) {
      p.d_aspancount = (p.d_aspancount + p.d_countextrastep) | 0;
      p.errorterm = (p.errorterm - p.erroradjustdown) | 0;
    } else {
      p.d_aspancount = (p.d_aspancount + p.ubasestep) | 0;
    }

    if (lcount > 0) {
      let lpdest = sp.pdest;
      let lpz = sp.pz;
      let lzi = sp.zi;

      do {
        if ((lzi >> 16) >= pz[lpz]!) {
          dest[lpdest] = alphamap[blendColor + dest[lpdest]!]!;
        }
        lpdest = (lpdest + 1) | 0;
        lzi = (lzi + p.r_zistepx) | 0;
        lpz = (lpz + 1) | 0;
        lcount = (lcount - 1) | 0;
      } while (lcount !== 0);
    }

    idx = (idx + 1) | 0;
    if (a_spans[idx]!.count === -999999) {
      break;
    }
  }
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetDrawSpans8_Opaque (portable #if !id386 path).
 */
export function rPolysetDrawSpans8Opaque(state: SoftState, startIdx: number): void {
  const p = getPolysetState(state);
  const pskin = state.r_affinetridesc.pskin;
  if (!pskin) {
    return;
  }
  const skinwidth = state.r_affinetridesc.skinwidth | 0;
  const dest = state.d_viewbuffer;
  const pz = state.d_pzbuffer;
  const colormap = state.vid.colormap;
  const useIr =
    (state.r_newrefdef.rdflags & RDF_IRGOGGLES) !== 0 &&
    state.currententity !== null &&
    (state.currententity.flags & RF_IR_VISIBLE) !== 0;
  const a_spans = p.a_spans;
  const r_zistepx = p.r_zistepx | 0;
  const r_lstepx = p.r_lstepx | 0;
  const a_ststepxwhole = p.a_ststepxwhole | 0;
  const a_sstepxfrac = p.a_sstepxfrac | 0;
  const a_tstepxfrac = p.a_tstepxfrac | 0;
  const erroradjustup = p.erroradjustup | 0;
  const erroradjustdown = p.erroradjustdown | 0;
  const d_countextrastep = p.d_countextrastep | 0;
  const ubasestep = p.ubasestep | 0;
  let d_aspancount = p.d_aspancount | 0;
  let errorterm = p.errorterm | 0;

  let idx = startIdx | 0;
  if (!useIr) {
    while (true) {
      const sp = a_spans[idx]!;
      let lcount = (d_aspancount - sp.count) | 0;

      errorterm = (errorterm + erroradjustup) | 0;
      if (errorterm >= 0) {
        d_aspancount = (d_aspancount + d_countextrastep) | 0;
        errorterm = (errorterm - erroradjustdown) | 0;
      } else {
        d_aspancount = (d_aspancount + ubasestep) | 0;
      }

      if (lcount > 0) {
        let lpdest = sp.pdest;
        let lptex = sp.ptex;
        let lpz = sp.pz;
        let lsfrac = sp.sfrac;
        let ltfrac = sp.tfrac;
        let llight = sp.light;
        let lzi = sp.zi;

        do {
          const izi16 = lzi >> 16;
          if (izi16 >= pz[lpz]!) {
            dest[lpdest] = colormap[(pskin[lptex]! | 0) + (llight & 0xff00)]!;
            pz[lpz] = izi16;
          }

          lpdest = (lpdest + 1) | 0;
          lzi = (lzi + r_zistepx) | 0;
          lpz = (lpz + 1) | 0;
          llight = (llight + r_lstepx) | 0;
          lptex = (lptex + a_ststepxwhole) | 0;
          lsfrac = (lsfrac + a_sstepxfrac) | 0;
          lptex = (lptex + (lsfrac >> 16)) | 0;
          lsfrac &= 0xffff;
          ltfrac = (ltfrac + a_tstepxfrac) | 0;
          lptex = (lptex + Math.imul(ltfrac >> 16, skinwidth)) | 0;
          ltfrac &= 0xffff;
          lcount = (lcount - 1) | 0;
        } while (lcount !== 0);
      }

      idx = (idx + 1) | 0;
      if (a_spans[idx]!.count === -999999) {
        break;
      }
    }
  } else {
    while (true) {
      const sp = a_spans[idx]!;
      let lcount = (d_aspancount - sp.count) | 0;

      errorterm = (errorterm + erroradjustup) | 0;
      if (errorterm >= 0) {
        d_aspancount = (d_aspancount + d_countextrastep) | 0;
        errorterm = (errorterm - erroradjustdown) | 0;
      } else {
        d_aspancount = (d_aspancount + ubasestep) | 0;
      }

      if (lcount > 0) {
        let lpdest = sp.pdest;
        let lptex = sp.ptex;
        let lpz = sp.pz;
        let lsfrac = sp.sfrac;
        let ltfrac = sp.tfrac;
        let lzi = sp.zi;

        do {
          const izi16 = lzi >> 16;
          if (izi16 >= pz[lpz]!) {
            dest[lpdest] = colormap[IRTABLE[pskin[lptex] ?? 0]!]!;
            pz[lpz] = izi16;
          }

          lpdest = (lpdest + 1) | 0;
          lzi = (lzi + r_zistepx) | 0;
          lpz = (lpz + 1) | 0;
          lptex = (lptex + a_ststepxwhole) | 0;
          lsfrac = (lsfrac + a_sstepxfrac) | 0;
          lptex = (lptex + (lsfrac >> 16)) | 0;
          lsfrac &= 0xffff;
          ltfrac = (ltfrac + a_tstepxfrac) | 0;
          if (ltfrac & 0x10000) {
            lptex = (lptex + skinwidth) | 0;
            ltfrac &= 0xffff;
          }
          lcount = (lcount - 1) | 0;
        } while (lcount !== 0);
      }

      idx = (idx + 1) | 0;
      if (a_spans[idx]!.count === -999999) {
        break;
      }
    }
  }
  p.d_aspancount = d_aspancount;
  p.errorterm = errorterm;
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetFillSpans8.
 */
export function rPolysetFillSpans8(state: SoftState, startIdx: number): void {
  const p = getPolysetState(state);
  const dest = state.d_viewbuffer;
  const a_spans = p.a_spans;

  const color = state.d_aflatcolor & 0xff;
  state.d_aflatcolor = (state.d_aflatcolor + 1) | 0;

  let idx = startIdx | 0;
  while (true) {
    const sp = a_spans[idx]!;
    let lcount = sp.count | 0;
    if (lcount === -1) {
      return;
    }
    if (lcount > 0) {
      let lpdest = sp.pdest;
      do {
        dest[lpdest++] = color;
        lcount = (lcount - 1) | 0;
      } while (lcount !== 0);
    }
    idx = (idx + 1) | 0;
  }
}

/**
 * Port of ref_soft/r_polyse.c:R_PolysetSetEdgeTable.
 */
function rPolysetSetEdgeTable(p: PolysetState): void {
  const r_p0 = p.r_p[0];
  const r_p1 = p.r_p[1];
  const r_p2 = p.r_p[2];
  let edgetableindex = 0;

  if (r_p0[1]! >= r_p1[1]!) {
    if (r_p0[1]! === r_p1[1]!) {
      if (r_p0[1]! < r_p2[1]!) {
        p.pedgetable = EDGETABLES[2]!;
      } else {
        p.pedgetable = EDGETABLES[5]!;
      }
      return;
    } else {
      edgetableindex = 1;
    }
  }

  if (r_p0[1]! === r_p2[1]!) {
    if (edgetableindex) {
      p.pedgetable = EDGETABLES[8]!;
    } else {
      p.pedgetable = EDGETABLES[9]!;
    }
    return;
  } else if (r_p1[1]! === r_p2[1]!) {
    if (edgetableindex) {
      p.pedgetable = EDGETABLES[10]!;
    } else {
      p.pedgetable = EDGETABLES[11]!;
    }
    return;
  }

  if (r_p0[1]! > r_p2[1]!) {
    edgetableindex += 2;
  }
  if (r_p1[1]! > r_p2[1]!) {
    edgetableindex += 4;
  }

  p.pedgetable = EDGETABLES[edgetableindex]!;
}

/**
 * Port of ref_soft/r_polyse.c:R_RasterizeAliasPolySmooth (portable #if !id386 path).
 */
function rRasterizeAliasPolySmooth(state: SoftState, p: PolysetState): void {
  const skinwidth = state.r_affinetridesc.skinwidth | 0;
  const r_screenwidth = state.r_screenwidth | 0;
  const d_zwidth = state.d_zwidth | 0;

  let plefttop = p.r_p[p.pedgetable.pleftedgevert0]!;
  let prighttop = p.r_p[p.pedgetable.prightedgevert0]!;
  let pleftbottom = p.r_p[p.pedgetable.pleftedgevert1]!;
  let prightbottom = p.r_p[p.pedgetable.prightedgevert1]!;

  const initialleftheight = (pleftbottom[1]! - plefttop[1]!) | 0;
  const initialrightheight = (prightbottom[1]! - prighttop[1]!) | 0;

  rPolysetCalcGradients(p, skinwidth);

  // scan out the top (and possibly only) part of the left edge
  p.d_pedgespanpackage = 0;

  p.ystart = plefttop[1]!;
  p.d_aspancount = (plefttop[0]! - prighttop[0]!) | 0;

  p.d_ptex = ((plefttop[2]! >> 16) + Math.imul(plefttop[3]! >> 16, skinwidth)) | 0;
  p.d_sfrac = plefttop[2]! & 0xffff;
  p.d_tfrac = plefttop[3]! & 0xffff;
  p.d_light = plefttop[4]!;
  p.d_zi = plefttop[5]!;

  p.d_pdest = (Math.imul(p.ystart, r_screenwidth) + plefttop[0]!) | 0;
  p.d_pz = (Math.imul(p.ystart, d_zwidth) + plefttop[0]!) | 0;

  if (initialleftheight === 1) {
    const sp = p.a_spans[p.d_pedgespanpackage]!;
    sp.pdest = p.d_pdest;
    sp.pz = p.d_pz;
    sp.count = p.d_aspancount;
    sp.ptex = p.d_ptex;
    sp.sfrac = p.d_sfrac;
    sp.tfrac = p.d_tfrac;
    sp.light = p.d_light;
    sp.zi = p.d_zi;
    p.d_pedgespanpackage = (p.d_pedgespanpackage + 1) | 0;
  } else {
    rPolysetSetUpForLineScan(p, plefttop[0]!, plefttop[1]!, pleftbottom[0]!, pleftbottom[1]!);

    p.d_pzbasestep = (d_zwidth + p.ubasestep) | 0;
    p.d_pzextrastep = (p.d_pzbasestep + 1) | 0;

    p.d_pdestbasestep = (r_screenwidth + p.ubasestep) | 0;
    p.d_pdestextrastep = (p.d_pdestbasestep + 1) | 0;

    // for negative steps in x along left edge, bias toward overflow rather than underflow
    const working_lstepx = p.ubasestep < 0 ? (p.r_lstepx - 1) | 0 : p.r_lstepx;

    p.d_countextrastep = (p.ubasestep + 1) | 0;
    p.d_ptexbasestep = (
      ((p.r_sstepy + Math.imul(p.r_sstepx, p.ubasestep)) >> 16) +
      Math.imul((p.r_tstepy + Math.imul(p.r_tstepx, p.ubasestep)) >> 16, skinwidth)
    ) | 0;
    p.d_sfracbasestep = (p.r_sstepy + Math.imul(p.r_sstepx, p.ubasestep)) & 0xffff;
    p.d_tfracbasestep = (p.r_tstepy + Math.imul(p.r_tstepx, p.ubasestep)) & 0xffff;
    p.d_lightbasestep = (p.r_lstepy + Math.imul(working_lstepx, p.ubasestep)) | 0;
    p.d_zibasestep = (p.r_zistepy + Math.imul(p.r_zistepx, p.ubasestep)) | 0;

    p.d_ptexextrastep = (
      ((p.r_sstepy + Math.imul(p.r_sstepx, p.d_countextrastep)) >> 16) +
      Math.imul((p.r_tstepy + Math.imul(p.r_tstepx, p.d_countextrastep)) >> 16, skinwidth)
    ) | 0;
    p.d_sfracextrastep = (p.r_sstepy + Math.imul(p.r_sstepx, p.d_countextrastep)) & 0xffff;
    p.d_tfracextrastep = (p.r_tstepy + Math.imul(p.r_tstepx, p.d_countextrastep)) & 0xffff;
    p.d_lightextrastep = (p.d_lightbasestep + working_lstepx) | 0;
    p.d_ziextrastep = (p.d_zibasestep + p.r_zistepx) | 0;

    rPolysetScanLeftEdgeC(state, p, initialleftheight);
  }

  // scan out the bottom part of the left edge, if it exists
  if (p.pedgetable.numleftedges === 2) {
    plefttop = pleftbottom;
    pleftbottom = p.r_p[p.pedgetable.pleftedgevert2]!;

    const height = (pleftbottom[1]! - plefttop[1]!) | 0;

    p.ystart = plefttop[1]!;
    p.d_aspancount = (plefttop[0]! - prighttop[0]!) | 0;
    p.d_ptex = ((plefttop[2]! >> 16) + Math.imul(plefttop[3]! >> 16, skinwidth)) | 0;
    p.d_sfrac = 0;
    p.d_tfrac = 0;
    p.d_light = plefttop[4]!;
    p.d_zi = plefttop[5]!;

    p.d_pdest = (Math.imul(p.ystart, r_screenwidth) + plefttop[0]!) | 0;
    p.d_pz = (Math.imul(p.ystart, d_zwidth) + plefttop[0]!) | 0;

    if (height === 1) {
      const sp = p.a_spans[p.d_pedgespanpackage]!;
      sp.pdest = p.d_pdest;
      sp.pz = p.d_pz;
      sp.count = p.d_aspancount;
      sp.ptex = p.d_ptex;
      sp.sfrac = p.d_sfrac;
      sp.tfrac = p.d_tfrac;
      sp.light = p.d_light;
      sp.zi = p.d_zi;
      p.d_pedgespanpackage = (p.d_pedgespanpackage + 1) | 0;
    } else {
      rPolysetSetUpForLineScan(p, plefttop[0]!, plefttop[1]!, pleftbottom[0]!, pleftbottom[1]!);

      p.d_pdestbasestep = (r_screenwidth + p.ubasestep) | 0;
      p.d_pdestextrastep = (p.d_pdestbasestep + 1) | 0;

      p.d_pzbasestep = (d_zwidth + p.ubasestep) | 0;
      p.d_pzextrastep = (p.d_pzbasestep + 1) | 0;

      const working_lstepx = p.ubasestep < 0 ? (p.r_lstepx - 1) | 0 : p.r_lstepx;

      p.d_countextrastep = (p.ubasestep + 1) | 0;
      p.d_ptexbasestep = (
        ((p.r_sstepy + Math.imul(p.r_sstepx, p.ubasestep)) >> 16) +
        Math.imul((p.r_tstepy + Math.imul(p.r_tstepx, p.ubasestep)) >> 16, skinwidth)
      ) | 0;
      p.d_sfracbasestep = (p.r_sstepy + Math.imul(p.r_sstepx, p.ubasestep)) & 0xffff;
      p.d_tfracbasestep = (p.r_tstepy + Math.imul(p.r_tstepx, p.ubasestep)) & 0xffff;
      p.d_lightbasestep = (p.r_lstepy + Math.imul(working_lstepx, p.ubasestep)) | 0;
      p.d_zibasestep = (p.r_zistepy + Math.imul(p.r_zistepx, p.ubasestep)) | 0;

      p.d_ptexextrastep = (
        ((p.r_sstepy + Math.imul(p.r_sstepx, p.d_countextrastep)) >> 16) +
        Math.imul((p.r_tstepy + Math.imul(p.r_tstepx, p.d_countextrastep)) >> 16, skinwidth)
      ) | 0;
      p.d_sfracextrastep = (p.r_sstepy + Math.imul(p.r_sstepx, p.d_countextrastep)) & 0xffff;
      p.d_tfracextrastep = (p.r_tstepy + Math.imul(p.r_tstepx, p.d_countextrastep)) & 0xffff;
      p.d_lightextrastep = (p.d_lightbasestep + working_lstepx) | 0;
      p.d_ziextrastep = (p.d_zibasestep + p.r_zistepx) | 0;

      rPolysetScanLeftEdgeC(state, p, height);
    }
  }

  // scan out the top (and possibly only) part of the right edge, updating the count field
  p.d_pedgespanpackage = 0;

  rPolysetSetUpForLineScan(p, prighttop[0]!, prighttop[1]!, prightbottom[0]!, prightbottom[1]!);
  p.d_aspancount = 0;
  p.d_countextrastep = (p.ubasestep + 1) | 0;
  const originalcount = p.a_spans[initialrightheight]!.count;
  p.a_spans[initialrightheight]!.count = -999999; // mark end of the spanpackages
  p.d_pdrawspans(state, 0);

  // scan out the bottom part of the right edge, if it exists
  if (p.pedgetable.numrightedges === 2) {
    const pstart = initialrightheight;
    p.a_spans[pstart]!.count = originalcount;

    p.d_aspancount = (prightbottom[0]! - prighttop[0]!) | 0;

    prighttop = prightbottom;
    prightbottom = p.r_p[p.pedgetable.prightedgevert2]!;

    const height = (prightbottom[1]! - prighttop[1]!) | 0;

    rPolysetSetUpForLineScan(p, prighttop[0]!, prighttop[1]!, prightbottom[0]!, prightbottom[1]!);

    p.d_countextrastep = (p.ubasestep + 1) | 0;
    p.a_spans[initialrightheight + height]!.count = -999999; // mark end of the spanpackages
    p.d_pdrawspans(state, pstart);
  }
}

/**
 * Port of ref_soft/r_polyse.c:R_DrawTriangle.
 */
export function rDrawTriangle(state: SoftState): void {
  const p = getPolysetState(state);
  const a = p.aliastriangleparms.a;
  const b = p.aliastriangleparms.b;
  const c = p.aliastriangleparms.c;
  if (!a || !b || !c) {
    return;
  }

  const dv0_ab = ((a.u | 0) - (b.u | 0)) | 0;
  const dv1_ab = ((a.v | 0) - (b.v | 0)) | 0;
  if ((dv0_ab | dv1_ab) === 0) {
    return;
  }

  const dv0_ac = ((a.u | 0) - (c.u | 0)) | 0;
  const dv1_ac = ((a.v | 0) - (c.v | 0)) | 0;
  if ((dv0_ac | dv1_ac) === 0) {
    return;
  }

  p.d_xdenom = (Math.imul(dv0_ac, dv1_ab) - Math.imul(dv0_ab, dv1_ac)) | 0;

  if (p.d_xdenom < 0) {
    const r_p0 = p.r_p[0];
    r_p0[0] = a.u | 0;
    r_p0[1] = a.v | 0;
    r_p0[2] = a.s | 0;
    r_p0[3] = a.t | 0;
    r_p0[4] = a.l | 0;
    r_p0[5] = a.zi | 0;

    const r_p1 = p.r_p[1];
    r_p1[0] = b.u | 0;
    r_p1[1] = b.v | 0;
    r_p1[2] = b.s | 0;
    r_p1[3] = b.t | 0;
    r_p1[4] = b.l | 0;
    r_p1[5] = b.zi | 0;

    const r_p2 = p.r_p[2];
    r_p2[0] = c.u | 0;
    r_p2[1] = c.v | 0;
    r_p2[2] = c.s | 0;
    r_p2[3] = c.t | 0;
    r_p2[4] = c.l | 0;
    r_p2[5] = c.zi | 0;

    rPolysetSetEdgeTable(p);
    rRasterizeAliasPolySmooth(state, p);
  }
}

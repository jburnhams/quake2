import { rAliasProjectAndClipTestFinalVert } from './alias.js';
import { f } from './math.js';
import { rDrawTriangle, setAliasTriangleParms } from './polyse.js';
import {
  ALIAS_BOTTOM_CLIP,
  ALIAS_LEFT_CLIP,
  ALIAS_RIGHT_CLIP,
  ALIAS_TOP_CLIP,
  ALIAS_Z_CLIP,
  ALIAS_Z_CLIP_PLANE,
  type SoftFinalVert,
  type SoftState,
} from './state.js';

function createEmptyFinalVert(): SoftFinalVert {
  return { u: 0, v: 0, s: 0, t: 0, l: 0, zi: 0, flags: 0, xyz: [0, 0, 0] };
}

function copyFinalVert(src: SoftFinalVert, dst: SoftFinalVert): void {
  dst.u = src.u;
  dst.v = src.v;
  dst.s = src.s;
  dst.t = src.t;
  dst.l = src.l;
  dst.zi = src.zi;
  dst.flags = src.flags;
  dst.xyz[0] = src.xyz[0];
  dst.xyz[1] = src.xyz[1];
  dst.xyz[2] = src.xyz[2];
}

const fv: [SoftFinalVert[], SoftFinalVert[]] = [
  Array.from({ length: 8 }, createEmptyFinalVert),
  Array.from({ length: 8 }, createEmptyFinalVert),
];

type ClipFn = (
  state: SoftState,
  pfv0: SoftFinalVert,
  pfv1: SoftFinalVert,
  out: SoftFinalVert,
) => void;

/**
 * Port of ref_soft/r_aclip.c:R_Alias_clip_z.
 * pfv0 is the unclipped vertex, pfv1 is the z-clipped vertex.
 */
function rAliasClipZ(
  state: SoftState,
  pfv0: SoftFinalVert,
  pfv1: SoftFinalVert,
  out: SoftFinalVert,
): void {
  const scale = f(f(ALIAS_Z_CLIP_PLANE - pfv0.xyz[2]) / f(pfv1.xyz[2] - pfv0.xyz[2]));

  out.xyz[0] = f(pfv0.xyz[0] + f(f(pfv1.xyz[0] - pfv0.xyz[0]) * scale));
  out.xyz[1] = f(pfv0.xyz[1] + f(f(pfv1.xyz[1] - pfv0.xyz[1]) * scale));
  out.xyz[2] = ALIAS_Z_CLIP_PLANE;

  out.s = Math.trunc(f(f(pfv0.s) + f(f((pfv1.s - pfv0.s) | 0) * scale))) | 0;
  out.t = Math.trunc(f(f(pfv0.t) + f(f((pfv1.t - pfv0.t) | 0) * scale))) | 0;
  out.l = Math.trunc(f(f(pfv0.l) + f(f((pfv1.l - pfv0.l) | 0) * scale))) | 0;

  rAliasProjectAndClipTestFinalVert(state, out);
}

function interpClipVert(
  a: SoftFinalVert,
  b: SoftFinalVert,
  scale: number,
  out: SoftFinalVert,
): void {
  out.u = Math.trunc(f(f(a.u) + f(f((b.u - a.u) | 0) * scale)) + 0.5) | 0;
  out.v = Math.trunc(f(f(a.v) + f(f((b.v - a.v) | 0) * scale)) + 0.5) | 0;
  out.s = Math.trunc(f(f(a.s) + f(f((b.s - a.s) | 0) * scale)) + 0.5) | 0;
  out.t = Math.trunc(f(f(a.t) + f(f((b.t - a.t) | 0) * scale)) + 0.5) | 0;
  out.l = Math.trunc(f(f(a.l) + f(f((b.l - a.l) | 0) * scale)) + 0.5) | 0;
  out.zi = Math.trunc(f(f(a.zi) + f(f((b.zi - a.zi) | 0) * scale)) + 0.5) | 0;
}

/**
 * Port of ref_soft/r_aclip.c:R_Alias_clip_left (portable #if !id386 path).
 */
function rAliasClipLeft(
  state: SoftState,
  pfv0: SoftFinalVert,
  pfv1: SoftFinalVert,
  out: SoftFinalVert,
): void {
  if (pfv0.v >= pfv1.v) {
    const scale = f(f((state.r_refdef.aliasvrect.x - pfv0.u) | 0) / f((pfv1.u - pfv0.u) | 0));
    interpClipVert(pfv0, pfv1, scale, out);
  } else {
    const scale = f(f((state.r_refdef.aliasvrect.x - pfv1.u) | 0) / f((pfv0.u - pfv1.u) | 0));
    interpClipVert(pfv1, pfv0, scale, out);
  }
}

/**
 * Port of ref_soft/r_aclip.c:R_Alias_clip_right (portable #if !id386 path).
 */
function rAliasClipRight(
  state: SoftState,
  pfv0: SoftFinalVert,
  pfv1: SoftFinalVert,
  out: SoftFinalVert,
): void {
  if (pfv0.v >= pfv1.v) {
    const scale = f(f((state.r_refdef.aliasvrectright - pfv0.u) | 0) / f((pfv1.u - pfv0.u) | 0));
    interpClipVert(pfv0, pfv1, scale, out);
  } else {
    const scale = f(f((state.r_refdef.aliasvrectright - pfv1.u) | 0) / f((pfv0.u - pfv1.u) | 0));
    interpClipVert(pfv1, pfv0, scale, out);
  }
}

/**
 * Port of ref_soft/r_aclip.c:R_Alias_clip_top (portable #if !id386 path).
 */
function rAliasClipTop(
  state: SoftState,
  pfv0: SoftFinalVert,
  pfv1: SoftFinalVert,
  out: SoftFinalVert,
): void {
  if (pfv0.v >= pfv1.v) {
    const scale = f(f((state.r_refdef.aliasvrect.y - pfv0.v) | 0) / f((pfv1.v - pfv0.v) | 0));
    interpClipVert(pfv0, pfv1, scale, out);
  } else {
    const scale = f(f((state.r_refdef.aliasvrect.y - pfv1.v) | 0) / f((pfv0.v - pfv1.v) | 0));
    interpClipVert(pfv1, pfv0, scale, out);
  }
}

/**
 * Port of ref_soft/r_aclip.c:R_Alias_clip_bottom (portable #if !id386 path).
 */
function rAliasClipBottom(
  state: SoftState,
  pfv0: SoftFinalVert,
  pfv1: SoftFinalVert,
  out: SoftFinalVert,
): void {
  if (pfv0.v >= pfv1.v) {
    const scale = f(f((state.r_refdef.aliasvrectbottom - pfv0.v) | 0) / f((pfv1.v - pfv0.v) | 0));
    interpClipVert(pfv0, pfv1, scale, out);
  } else {
    const scale = f(f((state.r_refdef.aliasvrectbottom - pfv1.v) | 0) / f((pfv0.v - pfv1.v) | 0));
    interpClipVert(pfv1, pfv0, scale, out);
  }
}

/**
 * Port of ref_soft/r_aclip.c:R_AliasClip.
 */
function rAliasClip(
  state: SoftState,
  inVerts: SoftFinalVert[],
  outVerts: SoftFinalVert[],
  flag: number,
  count: number,
  clip: ClipFn,
): number {
  const vx = state.r_refdef.aliasvrect.x;
  const vy = state.r_refdef.aliasvrect.y;
  const vright = state.r_refdef.aliasvrectright;
  const vbottom = state.r_refdef.aliasvrectbottom;

  let j = count - 1;
  let k = 0;
  for (let i = 0; i < count; j = i, i++) {
    const oldflags = inVerts[j]!.flags & flag;
    const flags = inVerts[i]!.flags & flag;

    if (flags && oldflags) {
      continue;
    }
    if (oldflags ^ flags) {
      const out = outVerts[k]!;
      clip(state, inVerts[j]!, inVerts[i]!, out);
      out.flags = 0;
      if (out.u < vx) {
        out.flags |= ALIAS_LEFT_CLIP;
      }
      if (out.v < vy) {
        out.flags |= ALIAS_TOP_CLIP;
      }
      if (out.u > vright) {
        out.flags |= ALIAS_RIGHT_CLIP;
      }
      if (out.v > vbottom) {
        out.flags |= ALIAS_BOTTOM_CLIP;
      }
      k++;
    }
    if (!flags) {
      copyFinalVert(inVerts[i]!, outVerts[k]!);
      k++;
    }
  }

  return k;
}

/**
 * Port of ref_soft/r_aclip.c:R_AliasClipTriangle.
 */
export function rAliasClipTriangle(
  state: SoftState,
  index0: SoftFinalVert,
  index1: SoftFinalVert,
  index2: SoftFinalVert,
): void {
  const fv0 = fv[0];
  const fv1 = fv[1];

  // copy vertexes
  copyFinalVert(index0, fv0[0]!);
  copyFinalVert(index1, fv0[1]!);
  copyFinalVert(index2, fv0[2]!);

  // clip
  let clipflags = fv0[0]!.flags | fv0[1]!.flags | fv0[2]!.flags;
  let pingpong: number;
  let k: number;

  if (clipflags & ALIAS_Z_CLIP) {
    k = rAliasClip(state, fv0, fv1, ALIAS_Z_CLIP, 3, rAliasClipZ);
    if (k === 0) {
      return;
    }
    pingpong = 1;
    clipflags = fv1[0]!.flags | fv1[1]!.flags | fv1[2]!.flags;
  } else {
    pingpong = 0;
    k = 3;
  }

  if (clipflags & ALIAS_LEFT_CLIP) {
    k = rAliasClip(state, fv[pingpong]!, fv[pingpong ^ 1]!, ALIAS_LEFT_CLIP, k, rAliasClipLeft);
    if (k === 0) {
      return;
    }
    pingpong ^= 1;
  }

  if (clipflags & ALIAS_RIGHT_CLIP) {
    k = rAliasClip(state, fv[pingpong]!, fv[pingpong ^ 1]!, ALIAS_RIGHT_CLIP, k, rAliasClipRight);
    if (k === 0) {
      return;
    }
    pingpong ^= 1;
  }

  if (clipflags & ALIAS_BOTTOM_CLIP) {
    k = rAliasClip(state, fv[pingpong]!, fv[pingpong ^ 1]!, ALIAS_BOTTOM_CLIP, k, rAliasClipBottom);
    if (k === 0) {
      return;
    }
    pingpong ^= 1;
  }

  if (clipflags & ALIAS_TOP_CLIP) {
    k = rAliasClip(state, fv[pingpong]!, fv[pingpong ^ 1]!, ALIAS_TOP_CLIP, k, rAliasClipTop);
    if (k === 0) {
      return;
    }
    pingpong ^= 1;
  }

  const outVerts = fv[pingpong]!;
  const vx = state.r_refdef.aliasvrect.x;
  const vy = state.r_refdef.aliasvrect.y;
  const vright = state.r_refdef.aliasvrectright;
  const vbottom = state.r_refdef.aliasvrectbottom;

  for (let i = 0; i < k; i++) {
    const v = outVerts[i]!;
    if (v.u < vx) {
      v.u = vx;
    } else if (v.u > vright) {
      v.u = vright;
    }

    if (v.v < vy) {
      v.v = vy;
    } else if (v.v > vbottom) {
      v.v = vbottom;
    }

    v.flags = 0;
  }

  // draw triangles
  const v0 = outVerts[0]!;
  for (let i = 1; i < k - 1; i++) {
    setAliasTriangleParms(state, v0, outVerts[i]!, outVerts[i + 1]!);
    rDrawTriangle(state);
  }
}

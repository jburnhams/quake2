import { rAliasClipTriangle } from './aclip.js';
import { rLightPoint } from './light.js';
import {
  angleVectors,
  cFloatToInt32,
  dotProduct,
  rConcatTransforms,
  vectorAdd,
  vectorSubtract,
  type Mat3x4,
  type Vec3,
} from './math.js';

const f = Math.fround;
import type { SoftMd2Data, SoftMd2Frame } from './model.js';
import {
  rDrawTriangle,
  rPolysetDrawSpans8Opaque,
  rPolysetDrawSpans8_33,
  rPolysetDrawSpans8_66,
  rPolysetDrawSpansConstant8_33,
  rPolysetDrawSpansConstant8_66,
  rPolysetUpdateTables,
  setAliasTriangleParms,
  setPolysetDrawSpans,
  setPolysetIrActive,
} from './polyse.js';
import {
  ALIAS_BOTTOM_CLIP,
  ALIAS_LEFT_CLIP,
  ALIAS_RIGHT_CLIP,
  ALIAS_TOP_CLIP,
  ALIAS_Z_CLIP,
  ALIAS_Z_CLIP_PLANE,
  MAXALIASVERTS,
  RDF_IRGOGGLES,
  RF_DEPTHHACK,
  RF_FULLBRIGHT,
  RF_GLOW,
  RF_IR_VISIBLE,
  RF_MINLIGHT,
  RF_SHELL_BLUE,
  RF_SHELL_DOUBLE,
  RF_SHELL_GREEN,
  RF_SHELL_HALF_DAM,
  RF_SHELL_RED,
  RF_TRANSLUCENT,
  RF_WEAPONMODEL,
  SHELL_BLUE_COLOR,
  SHELL_CYAN_COLOR,
  SHELL_DOUBLE_COLOR,
  SHELL_GREEN_COLOR,
  SHELL_HALF_DAM_COLOR,
  SHELL_RB_COLOR,
  SHELL_RED_COLOR,
  SHELL_WHITE_COLOR,
  type SoftFinalVert,
  type SoftState,
} from './state.js';
import { R_AVERTEXNORMALS } from './tables.js';
import { VID_CBITS, VID_GRADES } from './types.js';

const LIGHT_MIN = 5;
const POWERSUIT_SCALE = f(4.0);

const BBOX_TRIVIAL_ACCEPT = 0;
const BBOX_MUST_CLIP_XY = 1;
const BBOX_TRIVIAL_REJECT = 8;

const RF_SHELL_MASK =
  RF_SHELL_RED | RF_SHELL_GREEN | RF_SHELL_BLUE | RF_SHELL_DOUBLE | RF_SHELL_HALF_DAM;

interface AliasState {
  r_plightvec: Vec3;
  r_lerp_frontv: Vec3;
  r_lerp_backv: Vec3;
  r_lerp_move: Vec3;
  r_ambientlight: number;
  r_shadelight: number;
  r_thisframe: SoftMd2Frame | null;
  r_lastframe: SoftMd2Frame | null;
  s_pmdl: SoftMd2Data | null;
  s_ziscale: number;
  s_alias_forward: Vec3;
  s_alias_right: Vec3;
  s_alias_up: Vec3;
  finalverts: SoftFinalVert[];
}

const aliasStates = new WeakMap<SoftState, AliasState>();

function createEmptyFinalVert(): SoftFinalVert {
  return { u: 0, v: 0, s: 0, t: 0, l: 0, zi: 0, flags: 0, xyz: [0, 0, 0] };
}

function getAliasState(state: SoftState): AliasState {
  let a = aliasStates.get(state);
  if (!a) {
    const finalverts = new Array<SoftFinalVert>(MAXALIASVERTS);
    for (let i = 0; i < MAXALIASVERTS; i++) {
      finalverts[i] = createEmptyFinalVert();
    }
    a = {
      r_plightvec: [0, 0, 0],
      r_lerp_frontv: [0, 0, 0],
      r_lerp_backv: [0, 0, 0],
      r_lerp_move: [0, 0, 0],
      r_ambientlight: 0,
      r_shadelight: 0,
      r_thisframe: null,
      r_lastframe: null,
      s_pmdl: null,
      s_ziscale: 0,
      s_alias_forward: [0, 0, 0],
      s_alias_right: [0, 0, 0],
      s_alias_up: [0, 0, 0],
      finalverts,
    };
    aliasStates.set(state, a);
  }
  return a;
}

/**
 * Port of ref_soft/r_alias.c:R_AliasTransformVector.
 */
function rAliasTransformVector(
  inp: readonly [number, number, number],
  out: Vec3,
  xf: Mat3x4,
): void {
  const x0 = xf[0], x1 = xf[1], x2 = xf[2];
  const i0 = inp[0], i1 = inp[1], i2 = inp[2];
  out[0] = f(f(f(f(i0 * x0[0]) + f(i1 * x0[1])) + f(i2 * x0[2])) + x0[3]);
  out[1] = f(f(f(f(i0 * x1[0]) + f(i1 * x1[1])) + f(i2 * x1[2])) + x1[3]);
  out[2] = f(f(f(f(i0 * x2[0]) + f(i1 * x2[1])) + f(i2 * x2[2])) + x2[3]);
}

/**
 * Port of ref_soft/r_alias.c:R_AliasCheckFrameBBox.
 */
function rAliasCheckFrameBBox(
  state: SoftState,
  frame: SoftMd2Frame,
  worldxf: Mat3x4,
): number {
  let aggregateAndClipcode = ~0;
  let aggregateOrClipcode = 0;
  const mins: Vec3 = [0, 0, 0];
  const maxs: Vec3 = [0, 0, 0];
  const transformedMin: Vec3 = [0, 0, 0];
  const transformedMax: Vec3 = [0, 0, 0];
  let zfullyclipped = true;

  for (let i = 0; i < 3; i++) {
    mins[i] = frame.translate[i]!;
    maxs[i] = f(mins[i]! + f(frame.scale[i]! * 255));
  }

  rAliasTransformVector(mins, transformedMin, state.aliastransform);
  rAliasTransformVector(maxs, transformedMax, state.aliastransform);

  if (transformedMin[2] >= ALIAS_Z_CLIP_PLANE) {
    zfullyclipped = false;
  }
  if (transformedMax[2] >= ALIAS_Z_CLIP_PLANE) {
    zfullyclipped = false;
  }

  if (zfullyclipped) {
    return BBOX_TRIVIAL_REJECT;
  }

  const tmp: Vec3 = [0, 0, 0];
  const transformed: Vec3 = [0, 0, 0];

  for (let i = 0; i < 8; i++) {
    let clipcode = 0;
    tmp[0] = (i & 1) !== 0 ? mins[0] : maxs[0];
    tmp[1] = (i & 2) !== 0 ? mins[1] : maxs[1];
    tmp[2] = (i & 4) !== 0 ? mins[2] : maxs[2];

    rAliasTransformVector(tmp, transformed, worldxf);

    for (let j = 0; j < 4; j++) {
      const cp = state.view_clipplanes[j]!;
      const dp = dotProduct(transformed, cp.normal);
      if (f(dp - cp.dist) < 0.0) {
        clipcode |= 1 << j;
      }
    }

    aggregateAndClipcode &= clipcode;
    aggregateOrClipcode |= clipcode;
  }

  if (aggregateAndClipcode !== 0) {
    return BBOX_TRIVIAL_REJECT;
  }
  if (aggregateOrClipcode === 0) {
    return BBOX_TRIVIAL_ACCEPT;
  }

  return BBOX_MUST_CLIP_XY;
}

/**
 * Port of ref_soft/r_alias.c:R_AliasCheckBBox.
 */
function rAliasCheckBBox(state: SoftState, a: AliasState): number {
  const c0 = rAliasCheckFrameBBox(state, a.r_thisframe!, state.aliasworldtransform);

  if (state.currententity!.backlerp === 0) {
    if (c0 === BBOX_TRIVIAL_ACCEPT) {
      return BBOX_TRIVIAL_ACCEPT;
    } else if (c0 & BBOX_TRIVIAL_REJECT) {
      return BBOX_TRIVIAL_REJECT;
    } else {
      return c0 & ~BBOX_TRIVIAL_REJECT;
    }
  }

  const c1 = rAliasCheckFrameBBox(state, a.r_lastframe!, state.aliasoldworldtransform);

  if ((c0 | c1) === BBOX_TRIVIAL_ACCEPT) {
    return BBOX_TRIVIAL_ACCEPT;
  } else if ((c0 & c1) & BBOX_TRIVIAL_REJECT) {
    return BBOX_TRIVIAL_REJECT;
  } else {
    return (c0 | c1) & ~BBOX_TRIVIAL_REJECT;
  }
}

/**
 * Port of ref_soft/r_alias.c:R_AliasProjectAndClipTestFinalVert.
 */
export function rAliasProjectAndClipTestFinalVert(
  state: SoftState,
  fv: SoftFinalVert,
): void {
  const a = getAliasState(state);
  const x = fv.xyz[0];
  const y = fv.xyz[1];
  const z = fv.xyz[2];
  const zi = f(1.0 / z);

  fv.zi = cFloatToInt32(f(zi * a.s_ziscale));
  fv.u = Math.trunc(f(f(f(x * state.aliasxscale) * zi) + state.aliasxcenter)) | 0;
  fv.v = Math.trunc(f(f(f(y * state.aliasyscale) * zi) + state.aliasycenter)) | 0;

  if (fv.u < state.r_refdef.aliasvrect.x) {
    fv.flags |= ALIAS_LEFT_CLIP;
  }
  if (fv.v < state.r_refdef.aliasvrect.y) {
    fv.flags |= ALIAS_TOP_CLIP;
  }
  if (fv.u > state.r_refdef.aliasvrectright) {
    fv.flags |= ALIAS_RIGHT_CLIP;
  }
  if (fv.v > state.r_refdef.aliasvrectbottom) {
    fv.flags |= ALIAS_BOTTOM_CLIP;
  }
}

/**
 * Port of ref_soft/r_alias.c:R_AliasTransformFinalVerts (portable #if !id386 path).
 */
function rAliasTransformFinalVerts(
  state: SoftState,
  a: AliasState,
  numpoints: number,
  fvs: SoftFinalVert[],
  oldv: Uint8Array,
  newv: Uint8Array,
): void {
  const lerpMove = a.r_lerp_move;
  const lm0 = lerpMove[0], lm1 = lerpMove[1], lm2 = lerpMove[2];
  const lerpBackv = a.r_lerp_backv;
  const lb0 = lerpBackv[0], lb1 = lerpBackv[1], lb2 = lerpBackv[2];
  const lerpFrontv = a.r_lerp_frontv;
  const lf0 = lerpFrontv[0], lf1 = lerpFrontv[1], lf2 = lerpFrontv[2];
  const at = state.aliastransform;
  const at0 = at[0], at1 = at[1], at2 = at[2];
  const at00 = at0[0], at01 = at0[1], at02 = at0[2], at03 = at0[3];
  const at10 = at1[0], at11 = at1[1], at12 = at1[2], at13 = at1[3];
  const at20 = at2[0], at21 = at2[1], at22 = at2[2], at23 = at2[3];
  const isShell = (state.currententity!.flags & RF_SHELL_MASK) !== 0;
  const plightvec = a.r_plightvec;
  const pv0 = plightvec[0], pv1 = plightvec[1], pv2 = plightvec[2];
  const ambientlight = a.r_ambientlight | 0;
  const shadelight = a.r_shadelight;
  const ziscale = a.s_ziscale;
  const xscale = state.aliasxscale;
  const yscale = state.aliasyscale;
  const xcenter = state.aliasxcenter;
  const ycenter = state.aliasycenter;
  const vrectx = state.r_refdef.aliasvrect.x;
  const vrecty = state.r_refdef.aliasvrect.y;
  const vrectright = state.r_refdef.aliasvrectright;
  const vrectbottom = state.r_refdef.aliasvrectbottom;

  for (let i = 0; i < numpoints; i++) {
    const fv = fvs[i]!;
    const ofs = i << 2;

    let lx = f(f(lm0 + f(oldv[ofs]! * lb0)) + f(newv[ofs]! * lf0));
    let ly = f(f(lm1 + f(oldv[ofs + 1]! * lb1)) + f(newv[ofs + 1]! * lf1));
    let lz = f(f(lm2 + f(oldv[ofs + 2]! * lb2)) + f(newv[ofs + 2]! * lf2));

    const nOfs = newv[ofs + 3]! * 3;
    const nx = R_AVERTEXNORMALS[nOfs]!;
    const ny = R_AVERTEXNORMALS[nOfs + 1]!;
    const nz = R_AVERTEXNORMALS[nOfs + 2]!;

    if (isShell) {
      lx = f(lx + f(nx * POWERSUIT_SCALE));
      ly = f(ly + f(ny * POWERSUIT_SCALE));
      lz = f(lz + f(nz * POWERSUIT_SCALE));
    }

    const fx = f(f(f(f(lx * at00) + f(ly * at01)) + f(lz * at02)) + at03);
    const fy = f(f(f(f(lx * at10) + f(ly * at11)) + f(lz * at12)) + at13);
    const fz = f(f(f(f(lx * at20) + f(ly * at21)) + f(lz * at22)) + at23);
    const xyz = fv.xyz;
    xyz[0] = fx;
    xyz[1] = fy;
    xyz[2] = fz;

    let flags = 0;

    // lighting
    const lightcos = f(f(f(nx * pv0) + f(ny * pv1)) + f(nz * pv2));
    let temp = ambientlight;

    if (lightcos < 0) {
      temp = (temp + (Math.trunc(f(shadelight * lightcos)) | 0)) | 0;
      if (temp < 0) {
        temp = 0;
      }
    }

    fv.l = temp;

    if (fz < ALIAS_Z_CLIP_PLANE) {
      flags |= ALIAS_Z_CLIP;
    } else {
      const zi = f(1.0 / fz);
      fv.zi = cFloatToInt32(f(zi * ziscale));
      const u = Math.trunc(f(f(f(fx * xscale) * zi) + xcenter)) | 0;
      const v = Math.trunc(f(f(f(fy * yscale) * zi) + ycenter)) | 0;
      fv.u = u;
      fv.v = v;
      if (u < vrectx) flags |= ALIAS_LEFT_CLIP;
      if (v < vrecty) flags |= ALIAS_TOP_CLIP;
      if (u > vrectright) flags |= ALIAS_RIGHT_CLIP;
      if (v > vrectbottom) flags |= ALIAS_BOTTOM_CLIP;
    }

    fv.flags = flags;
  }
}

/**
 * Port of ref_soft/r_alias.c:R_AliasPreparePoints.
 */
function rAliasPreparePoints(state: SoftState, a: AliasState): void {
  const ent = state.currententity!;
  const pmdl = a.s_pmdl!;

  setPolysetIrActive(
    state,
    (state.r_newrefdef.rdflags & RDF_IRGOGGLES) !== 0 &&
      (ent.flags & RF_IR_VISIBLE) !== 0
      ? 1
      : 0,
  );

  while (a.finalverts.length < pmdl.numXyz) {
    a.finalverts.push(createEmptyFinalVert());
  }

  const pfinalverts = a.finalverts;
  rAliasTransformFinalVerts(
    state,
    a,
    pmdl.numXyz,
    pfinalverts,
    a.r_lastframe!.verts,
    a.r_thisframe!.verts,
  );

  const stS = pmdl.stS;
  const stT = pmdl.stT;
  const triXyz = pmdl.triXyz;
  const triSt = pmdl.triSt;
  const numTris = pmdl.numTris;
  const lefthandFlip =
    (ent.flags & RF_WEAPONMODEL) !== 0 && f(state.cvars.r_lefthand) === 1.0;

  if (lefthandFlip) {
    for (let i = 0; i < numTris; i++) {
      const base = i * 3;
      const v0 = pfinalverts[triXyz[base]!]!;
      const v1 = pfinalverts[triXyz[base + 1]!]!;
      const v2 = pfinalverts[triXyz[base + 2]!]!;

      if ((v0.flags & v1.flags & v2.flags) !== 0) {
        continue; // completely clipped
      }

      const st0 = triSt[base]!;
      const st1 = triSt[base + 1]!;
      const st2 = triSt[base + 2]!;
      v0.s = stS[st0]! << 16;
      v0.t = stT[st0]! << 16;
      v1.s = stS[st1]! << 16;
      v1.t = stT[st1]! << 16;
      v2.s = stS[st2]! << 16;
      v2.t = stT[st2]! << 16;

      if ((v0.flags | v1.flags | v2.flags) === 0) {
        // totally unclipped
        setAliasTriangleParms(state, v2, v1, v0);
        rDrawTriangle(state);
      } else {
        rAliasClipTriangle(state, v2, v1, v0);
      }
    }
  } else {
    for (let i = 0; i < numTris; i++) {
      const base = i * 3;
      const v0 = pfinalverts[triXyz[base]!]!;
      const v1 = pfinalverts[triXyz[base + 1]!]!;
      const v2 = pfinalverts[triXyz[base + 2]!]!;

      if ((v0.flags & v1.flags & v2.flags) !== 0) {
        continue; // completely clipped
      }

      const st0 = triSt[base]!;
      const st1 = triSt[base + 1]!;
      const st2 = triSt[base + 2]!;
      v0.s = stS[st0]! << 16;
      v0.t = stT[st0]! << 16;
      v1.s = stS[st1]! << 16;
      v1.t = stT[st1]! << 16;
      v2.s = stS[st2]! << 16;
      v2.t = stT[st2]! << 16;

      if ((v0.flags | v1.flags | v2.flags) === 0) {
        // totally unclipped
        setAliasTriangleParms(state, v0, v1, v2);
        rDrawTriangle(state);
      } else {
        // partially clipped
        rAliasClipTriangle(state, v0, v1, v2);
      }
    }
  }
}

/**
 * Port of ref_soft/r_alias.c:R_AliasSetUpTransform.
 */
function rAliasSetUpTransform(state: SoftState, a: AliasState): void {
  const ent = state.currententity!;
  const angles: Vec3 = [ent.angles[0], ent.angles[1], ent.angles[2]];
  angleVectors(angles, a.s_alias_forward, a.s_alias_right, a.s_alias_up);

  const aw = state.aliasworldtransform;
  const aow = state.aliasoldworldtransform;
  for (let i = 0; i < 3; i++) {
    aw[i]![0] = 0;
    aw[i]![1] = 0;
    aw[i]![2] = 0;
    aw[i]![3] = 0;
    aow[i]![0] = 0;
    aow[i]![1] = 0;
    aow[i]![2] = 0;
    aow[i]![3] = 0;
  }

  for (let i = 0; i < 3; i++) {
    // Matches ref_soft/r_alias.c:371-373 verbatim (including original [i][0] overwrite on aliasoldworldtransform)
    aw[i]![0] = a.s_alias_forward[i]!;
    aow[i]![0] = aw[i]![0];
    aw[i]![1] = f(-a.s_alias_right[i]!);
    aow[i]![0] = aw[i]![1];
    aw[i]![2] = a.s_alias_up[i]!;
    aow[i]![0] = aw[i]![2];
  }

  aw[0][3] = f(ent.origin[0] - state.r_origin[0]);
  aw[1][3] = f(ent.origin[1] - state.r_origin[1]);
  aw[2][3] = f(ent.origin[2] - state.r_origin[2]);

  aow[0][3] = f(ent.oldorigin[0] - state.r_origin[0]);
  aow[1][3] = f(ent.oldorigin[1] - state.r_origin[1]);
  aow[2][3] = f(ent.oldorigin[2] - state.r_origin[2]);

  const viewmatrix: Mat3x4 = [
    [state.vright[0], state.vright[1], state.vright[2], 0],
    [f(-state.vup[0]), f(-state.vup[1]), f(-state.vup[2]), 0],
    [state.vpn[0], state.vpn[1], state.vpn[2], 0],
  ];

  rConcatTransforms(viewmatrix, aw, state.aliastransform);

  aw[0][3] = ent.origin[0];
  aw[1][3] = ent.origin[1];
  aw[2][3] = ent.origin[2];

  aow[0][3] = ent.oldorigin[0];
  aow[1][3] = ent.oldorigin[1];
  aow[2][3] = ent.oldorigin[2];
}

/**
 * Port of ref_soft/r_alias.c:R_AliasSetupSkin.
 */
function rAliasSetupSkin(state: SoftState, a: AliasState): boolean {
  const ent = state.currententity!;
  const model = state.currentmodel!;
  const pmdl = a.s_pmdl!;

  let pskindesc = ent.skin;
  if (!pskindesc) {
    let skinnum = ent.skinnum | 0;
    if (skinnum >= pmdl.numSkins || skinnum < 0) {
      skinnum = 0;
    }
    pskindesc = model.skins[skinnum] ?? null;
  }

  if (!pskindesc) {
    return false;
  }

  state.r_affinetridesc.pskin = pskindesc.pixels[0] ?? null;
  state.r_affinetridesc.skinwidth = pskindesc.width;
  state.r_affinetridesc.skinheight = pskindesc.height;

  rPolysetUpdateTables(state);
  return true;
}

/**
 * Port of ref_soft/r_alias.c:R_AliasSetupLighting.
 */
function rAliasSetupLighting(state: SoftState, a: AliasState): void {
  const ent = state.currententity!;
  const lightvec: Vec3 = [-1, 0, 0];
  const light: Vec3 = [0, 0, 0];

  // all components of light should be identical in software
  if ((ent.flags & RF_FULLBRIGHT) !== 0) {
    light[0] = 1.0;
    light[1] = 1.0;
    light[2] = 1.0;
  } else {
    rLightPoint(state, ent.origin, light);
  }

  // save off light value for server to look at (BIG HACK!)
  if ((ent.flags & RF_WEAPONMODEL) !== 0) {
    state.cvars.r_lightlevel = f(150.0 * light[0]);
  }

  if ((ent.flags & RF_MINLIGHT) !== 0) {
    for (let i = 0; i < 3; i++) {
      if (light[i]! < 0.1) {
        light[i] = f(0.1);
      }
    }
  }

  if ((ent.flags & RF_GLOW) !== 0) {
    // bonus items will pulse with time
    const scale = f(0.1 * Math.sin(f(state.r_newrefdef.time * 7)));
    for (let i = 0; i < 3; i++) {
      const min = f(light[i]! * 0.8);
      light[i] = f(light[i]! + scale);
      if (light[i]! < min) {
        light[i] = min;
      }
    }
  }

  const j = Math.trunc(f(f(light[0] + light[1]) + light[2]) * 0.3333 * 255) | 0;

  let ambientlight = j;
  let shadelight = j;

  // clamp lighting so it doesn't overbright as much
  if (ambientlight > 128) {
    ambientlight = 128;
  }
  if (ambientlight + shadelight > 192) {
    shadelight = (192 - ambientlight) | 0;
  }

  // guarantee that no vertex will ever be lit below LIGHT_MIN, so we don't have
  // to clamp off the bottom
  let r_ambientlight = ambientlight | 0;
  if (r_ambientlight < LIGHT_MIN) {
    r_ambientlight = LIGHT_MIN;
  }
  r_ambientlight = ((255 - r_ambientlight) << VID_CBITS) | 0;
  if (r_ambientlight < LIGHT_MIN) {
    r_ambientlight = LIGHT_MIN;
  }

  let r_shadelight = f(shadelight);
  if (r_shadelight < 0) {
    r_shadelight = 0;
  }
  r_shadelight = f(r_shadelight * VID_GRADES);

  a.r_ambientlight = r_ambientlight;
  a.r_shadelight = r_shadelight;

  // rotate the lighting vector into the model's frame of reference
  a.r_plightvec[0] = dotProduct(lightvec, a.s_alias_forward);
  a.r_plightvec[1] = f(-dotProduct(lightvec, a.s_alias_right));
  a.r_plightvec[2] = dotProduct(lightvec, a.s_alias_up);
}

/**
 * Port of ref_soft/r_alias.c:R_AliasSetupFrames.
 */
function rAliasSetupFrames(a: AliasState, pmdl: SoftMd2Data, entFlags: { frame: number; oldframe: number }): void {
  let thisframe = entFlags.frame | 0;
  let lastframe = entFlags.oldframe | 0;

  if (thisframe >= pmdl.numFrames || thisframe < 0) {
    thisframe = 0;
  }
  if (lastframe >= pmdl.numFrames || lastframe < 0) {
    lastframe = 0;
  }

  a.r_thisframe = pmdl.frames[thisframe]!;
  a.r_lastframe = pmdl.frames[lastframe]!;
}

/**
 * Port of ref_soft/r_alias.c:R_AliasSetUpLerpData.
 */
function rAliasSetUpLerpData(state: SoftState, a: AliasState, backlerp: number): void {
  const ent = state.currententity!;
  const bl = f(backlerp);
  const frontlerp = f(1.0 - bl);

  const forward: Vec3 = [0, 0, 0];
  const right: Vec3 = [0, 0, 0];
  const up: Vec3 = [0, 0, 0];
  const translation: Vec3 = [0, 0, 0];

  angleVectors(ent.angles, forward, right, up);
  vectorSubtract(ent.oldorigin, ent.origin, translation);

  a.r_lerp_move[0] = dotProduct(translation, forward);
  a.r_lerp_move[1] = f(-dotProduct(translation, right));
  a.r_lerp_move[2] = dotProduct(translation, up);

  vectorAdd(a.r_lerp_move, a.r_lastframe!.translate, a.r_lerp_move);

  for (let i = 0; i < 3; i++) {
    a.r_lerp_move[i] = f(
      f(bl * a.r_lerp_move[i]!) + f(frontlerp * a.r_thisframe!.translate[i]!),
    );
  }

  for (let i = 0; i < 3; i++) {
    a.r_lerp_frontv[i] = f(frontlerp * a.r_thisframe!.scale[i]!);
    a.r_lerp_backv[i] = f(bl * a.r_lastframe!.scale[i]!);
  }
}

/**
 * Port of ref_soft/r_alias.c:R_AliasDrawModel.
 */
export function rAliasDrawModel(state: SoftState): void {
  const ent = state.currententity;
  const model = state.currentmodel;
  if (!ent || !model || !model.md2) {
    return;
  }

  const a = getAliasState(state);
  const pmdl = model.md2;
  a.s_pmdl = pmdl;

  if (state.cvars.r_lerpmodels === 0) {
    ent.backlerp = 0;
  }

  const isWeapon = (ent.flags & RF_WEAPONMODEL) !== 0;
  const leftHand = f(state.cvars.r_lefthand);
  if (isWeapon) {
    if (leftHand === 1.0) {
      state.aliasxscale = f(-state.aliasxscale);
    } else if (leftHand === 2.0) {
      return;
    }
  }

  const flipXscale = isWeapon && leftHand === 1.0;

  rAliasSetupFrames(a, pmdl, ent);
  rAliasSetUpTransform(state, a);

  // see if the bounding box lets us trivially reject, also sets trivial accept status
  if (rAliasCheckBBox(state, a) === BBOX_TRIVIAL_REJECT) {
    if (flipXscale) {
      state.aliasxscale = f(-state.aliasxscale);
    }
    return;
  }

  // set up the skin and verify it exists
  if (!rAliasSetupSkin(state, a)) {
    if (flipXscale) {
      state.aliasxscale = f(-state.aliasxscale);
    }
    return;
  }

  state.r_amodels_drawn = (state.r_amodels_drawn + 1) | 0;
  rAliasSetupLighting(state, a);

  // select the proper span routine based on translucency
  if ((ent.flags & RF_SHELL_MASK) !== 0) {
    const color = ent.flags & RF_SHELL_MASK;

    if (color & RF_SHELL_RED) {
      if ((color & RF_SHELL_BLUE) && (color & RF_SHELL_GREEN)) {
        state.r_aliasblendcolor = SHELL_WHITE_COLOR;
      } else if (color & (RF_SHELL_BLUE | RF_SHELL_DOUBLE)) {
        state.r_aliasblendcolor = SHELL_RB_COLOR;
      } else {
        state.r_aliasblendcolor = SHELL_RED_COLOR;
      }
    } else if (color & RF_SHELL_BLUE) {
      if (color & RF_SHELL_DOUBLE) {
        state.r_aliasblendcolor = SHELL_CYAN_COLOR;
      } else {
        state.r_aliasblendcolor = SHELL_BLUE_COLOR;
      }
    } else if (color & RF_SHELL_DOUBLE) {
      state.r_aliasblendcolor = SHELL_DOUBLE_COLOR;
    } else if (color & RF_SHELL_HALF_DAM) {
      state.r_aliasblendcolor = SHELL_HALF_DAM_COLOR;
    } else if (color & RF_SHELL_GREEN) {
      state.r_aliasblendcolor = SHELL_GREEN_COLOR;
    } else {
      state.r_aliasblendcolor = SHELL_WHITE_COLOR;
    }

    if (f(ent.alpha) > 0.33) {
      setPolysetDrawSpans(state, rPolysetDrawSpansConstant8_66);
    } else {
      setPolysetDrawSpans(state, rPolysetDrawSpansConstant8_33);
    }
  } else if ((ent.flags & RF_TRANSLUCENT) !== 0) {
    const alpha = f(ent.alpha);
    if (alpha > 0.66) {
      setPolysetDrawSpans(state, rPolysetDrawSpans8Opaque);
    } else if (alpha > 0.33) {
      setPolysetDrawSpans(state, rPolysetDrawSpans8_66);
    } else {
      setPolysetDrawSpans(state, rPolysetDrawSpans8_33);
    }
  } else {
    setPolysetDrawSpans(state, rPolysetDrawSpans8Opaque);
  }

  rAliasSetUpLerpData(state, a, ent.backlerp);

  if ((ent.flags & RF_DEPTHHACK) !== 0) {
    a.s_ziscale = f(f(f(0x8000) * f(0x10000)) * 3.0);
  } else {
    a.s_ziscale = f(f(0x8000) * f(0x10000));
  }

  rAliasPreparePoints(state, a);

  if (flipXscale) {
    state.aliasxscale = f(-state.aliasxscale);
  }
}

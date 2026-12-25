export const f = Math.fround;

/**
 * Port of x86/x86_64 C `(int)float` conversion with FP exceptions masked (cvttss2si):
 * returns -2147483648 (0x80000000) when `v` is NaN or outside [-2147483648, 2147483648).
 */
export function cFloatToInt32(v: number): number {
  if (!(v >= -2147483648 && v < 2147483648)) {
    return -2147483648;
  }
  return Math.trunc(v) | 0;
}

export type Vec3 = [number, number, number];

export const vec3Origin: Vec3 = [0, 0, 0];

const PITCH = 0;
const YAW = 1;
const ROLL = 2;

export function dotProduct(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  return f(f(f(a[0] * b[0]) + f(a[1] * b[1])) + f(a[2] * b[2]));
}

export function vectorAdd(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  out: Vec3,
): void {
  out[0] = f(a[0] + b[0]);
  out[1] = f(a[1] + b[1]);
  out[2] = f(a[2] + b[2]);
}

export function vectorSubtract(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  out: Vec3,
): void {
  out[0] = f(a[0] - b[0]);
  out[1] = f(a[1] - b[1]);
  out[2] = f(a[2] - b[2]);
}

export function vectorScale(
  inp: readonly [number, number, number],
  scale: number,
  out: Vec3,
): void {
  const s = f(scale);
  out[0] = f(inp[0] * s);
  out[1] = f(inp[1] * s);
  out[2] = f(inp[2] * s);
}

export function vectorMA(
  veca: readonly [number, number, number],
  scale: number,
  vecb: readonly [number, number, number],
  out: Vec3,
): void {
  const s = f(scale);
  out[0] = f(veca[0] + f(s * vecb[0]));
  out[1] = f(veca[1] + f(s * vecb[1]));
  out[2] = f(veca[2] + f(s * vecb[2]));
}

export function vectorCopy(src: readonly [number, number, number], dst: Vec3): void {
  dst[0] = src[0];
  dst[1] = src[1];
  dst[2] = src[2];
}

/**
 * Port of game/q_shared.c:VectorLength.
 */
export function vectorLength(v: readonly [number, number, number]): number {
  let length = 0;
  for (let i = 0; i < 3; i++) {
    length = f(length + f(v[i]! * v[i]!));
  }
  return f(Math.sqrt(length));
}

/**
 * Port of game/q_shared.c:VectorNormalize.
 */
export function vectorNormalize(v: Vec3): number {
  let length = f(f(f(v[0] * v[0]) + f(v[1] * v[1])) + f(v[2] * v[2]));
  length = f(Math.sqrt(length));

  if (length !== 0) {
    const ilength = f(1 / length);
    v[0] = f(v[0] * ilength);
    v[1] = f(v[1] * ilength);
    v[2] = f(v[2] * ilength);
  }

  return length;
}

/**
 * Port of game/q_shared.c:CrossProduct.
 */
export function crossProduct(
  v1: readonly [number, number, number],
  v2: readonly [number, number, number],
  cross: Vec3,
): void {
  const c0 = f(f(v1[1] * v2[2]) - f(v1[2] * v2[1]));
  const c1 = f(f(v1[2] * v2[0]) - f(v1[0] * v2[2]));
  const c2 = f(f(v1[0] * v2[1]) - f(v1[1] * v2[0]));
  cross[0] = c0;
  cross[1] = c1;
  cross[2] = c2;
}

/**
 * Port of game/q_shared.c:AngleVectors.
 */
export function angleVectors(
  angles: readonly [number, number, number],
  forward: Vec3 | null,
  right: Vec3 | null,
  up: Vec3 | null,
): void {
  const degToRad = (Math.PI * 2) / 360;

  let angle = f(angles[YAW] * degToRad);
  const sy = f(Math.sin(angle));
  const cy = f(Math.cos(angle));

  angle = f(angles[PITCH] * degToRad);
  const sp = f(Math.sin(angle));
  const cp = f(Math.cos(angle));

  angle = f(angles[ROLL] * degToRad);
  const sr = f(Math.sin(angle));
  const cr = f(Math.cos(angle));

  if (forward) {
    forward[0] = f(cp * cy);
    forward[1] = f(cp * sy);
    forward[2] = f(-sp);
  }
  if (right) {
    right[0] = f(f(f(f(-1 * sr) * sp) * cy) + f(f(-1 * cr) * -sy));
    right[1] = f(f(f(f(-1 * sr) * sp) * sy) + f(f(-1 * cr) * cy));
    right[2] = f(f(-1 * sr) * cp);
  }
  if (up) {
    up[0] = f(f(f(cr * sp) * cy) + f(-sr * -sy));
    up[1] = f(f(f(cr * sp) * sy) + f(-sr * cy));
    up[2] = f(cr * cp);
  }
}

/**
 * Port of game/q_shared.c:R_ConcatRotations.
 */
export function rConcatRotations(
  in1: readonly [readonly number[], readonly number[], readonly number[]],
  in2: readonly [readonly number[], readonly number[], readonly number[]],
  out: [Vec3, Vec3, Vec3],
): void {
  const o00 = f(f(f(in1[0][0]! * in2[0][0]!) + f(in1[0][1]! * in2[1][0]!)) + f(in1[0][2]! * in2[2][0]!));
  const o01 = f(f(f(in1[0][0]! * in2[0][1]!) + f(in1[0][1]! * in2[1][1]!)) + f(in1[0][2]! * in2[2][1]!));
  const o02 = f(f(f(in1[0][0]! * in2[0][2]!) + f(in1[0][1]! * in2[1][2]!)) + f(in1[0][2]! * in2[2][2]!));

  const o10 = f(f(f(in1[1][0]! * in2[0][0]!) + f(in1[1][1]! * in2[1][0]!)) + f(in1[1][2]! * in2[2][0]!));
  const o11 = f(f(f(in1[1][0]! * in2[0][1]!) + f(in1[1][1]! * in2[1][1]!)) + f(in1[1][2]! * in2[2][1]!));
  const o12 = f(f(f(in1[1][0]! * in2[0][2]!) + f(in1[1][1]! * in2[1][2]!)) + f(in1[1][2]! * in2[2][2]!));

  const o20 = f(f(f(in1[2][0]! * in2[0][0]!) + f(in1[2][1]! * in2[1][0]!)) + f(in1[2][2]! * in2[2][0]!));
  const o21 = f(f(f(in1[2][0]! * in2[0][1]!) + f(in1[2][1]! * in2[1][1]!)) + f(in1[2][2]! * in2[2][1]!));
  const o22 = f(f(f(in1[2][0]! * in2[0][2]!) + f(in1[2][1]! * in2[1][2]!)) + f(in1[2][2]! * in2[2][2]!));

  out[0][0] = o00;
  out[0][1] = o01;
  out[0][2] = o02;
  out[1][0] = o10;
  out[1][1] = o11;
  out[1][2] = o12;
  out[2][0] = o20;
  out[2][1] = o21;
  out[2][2] = o22;
}

export type Mat3x4 = [
  [number, number, number, number],
  [number, number, number, number],
  [number, number, number, number],
];

/**
 * Port of game/q_shared.c:R_ConcatTransforms.
 */
export function rConcatTransforms(
  in1: readonly [readonly number[], readonly number[], readonly number[]],
  in2: readonly [readonly number[], readonly number[], readonly number[]],
  out: Mat3x4,
): void {
  const o00 = f(f(f(in1[0][0]! * in2[0][0]!) + f(in1[0][1]! * in2[1][0]!)) + f(in1[0][2]! * in2[2][0]!));
  const o01 = f(f(f(in1[0][0]! * in2[0][1]!) + f(in1[0][1]! * in2[1][1]!)) + f(in1[0][2]! * in2[2][1]!));
  const o02 = f(f(f(in1[0][0]! * in2[0][2]!) + f(in1[0][1]! * in2[1][2]!)) + f(in1[0][2]! * in2[2][2]!));
  const o03 = f(
    f(f(f(in1[0][0]! * in2[0][3]!) + f(in1[0][1]! * in2[1][3]!)) + f(in1[0][2]! * in2[2][3]!)) +
      in1[0][3]!,
  );

  const o10 = f(f(f(in1[1][0]! * in2[0][0]!) + f(in1[1][1]! * in2[1][0]!)) + f(in1[1][2]! * in2[2][0]!));
  const o11 = f(f(f(in1[1][0]! * in2[0][1]!) + f(in1[1][1]! * in2[1][1]!)) + f(in1[1][2]! * in2[2][1]!));
  const o12 = f(f(f(in1[1][0]! * in2[0][2]!) + f(in1[1][1]! * in2[1][2]!)) + f(in1[1][2]! * in2[2][2]!));
  const o13 = f(
    f(f(f(in1[1][0]! * in2[0][3]!) + f(in1[1][1]! * in2[1][3]!)) + f(in1[1][2]! * in2[2][3]!)) +
      in1[1][3]!,
  );

  const o20 = f(f(f(in1[2][0]! * in2[0][0]!) + f(in1[2][1]! * in2[1][0]!)) + f(in1[2][2]! * in2[2][0]!));
  const o21 = f(f(f(in1[2][0]! * in2[0][1]!) + f(in1[2][1]! * in2[1][1]!)) + f(in1[2][2]! * in2[2][1]!));
  const o22 = f(f(f(in1[2][0]! * in2[0][2]!) + f(in1[2][1]! * in2[1][2]!)) + f(in1[2][2]! * in2[2][2]!));
  const o23 = f(
    f(f(f(in1[2][0]! * in2[0][3]!) + f(in1[2][1]! * in2[1][3]!)) + f(in1[2][2]! * in2[2][3]!)) +
      in1[2][3]!,
  );

  out[0][0] = o00;
  out[0][1] = o01;
  out[0][2] = o02;
  out[0][3] = o03;
  out[1][0] = o10;
  out[1][1] = o11;
  out[1][2] = o12;
  out[1][3] = o13;
  out[2][0] = o20;
  out[2][1] = o21;
  out[2][2] = o22;
  out[2][3] = o23;
}

/**
 * Port of game/q_shared.c:ProjectPointOnPlane.
 */
function projectPointOnPlane(
  dst: Vec3,
  p: readonly [number, number, number],
  normal: readonly [number, number, number],
): void {
  const invDenom = f(1.0 / dotProduct(normal, normal));
  const d = f(dotProduct(normal, p) * invDenom);
  const n0 = f(normal[0] * invDenom);
  const n1 = f(normal[1] * invDenom);
  const n2 = f(normal[2] * invDenom);

  dst[0] = f(p[0] - f(d * n0));
  dst[1] = f(p[1] - f(d * n1));
  dst[2] = f(p[2] - f(d * n2));
}

/**
 * Port of game/q_shared.c:PerpendicularVector.
 * Assumes `src` is normalized.
 */
export function perpendicularVector(
  dst: Vec3,
  src: readonly [number, number, number],
): void {
  let pos = 0;
  let minelem = 1.0;

  for (let i = 0; i < 3; i++) {
    const a = f(Math.abs(src[i]!));
    if (a < minelem) {
      pos = i;
      minelem = a;
    }
  }

  const tempvec: Vec3 = [0.0, 0.0, 0.0];
  tempvec[pos] = 1.0;

  projectPointOnPlane(dst, tempvec, src);
  vectorNormalize(dst);
}

/**
 * Port of game/q_shared.c:RotatePointAroundVector.
 */
export function rotatePointAroundVector(
  dst: Vec3,
  dir: readonly [number, number, number],
  point: readonly [number, number, number],
  degrees: number,
): void {
  const vf: Vec3 = [dir[0], dir[1], dir[2]];
  const vr: Vec3 = [0, 0, 0];
  const vup: Vec3 = [0, 0, 0];

  perpendicularVector(vr, dir);
  crossProduct(vr, vf, vup);

  const m: [Vec3, Vec3, Vec3] = [
    [vr[0], vup[0], vf[0]],
    [vr[1], vup[1], vf[1]],
    [vr[2], vup[2], vf[2]],
  ];

  const im: [Vec3, Vec3, Vec3] = [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ];

  const rad = (f(degrees) * Math.PI) / 180.0;
  const c = f(Math.cos(rad));
  const s = f(Math.sin(rad));

  const zrot: [Vec3, Vec3, Vec3] = [
    [c, s, 0],
    [f(-s), c, 0],
    [0, 0, 1],
  ];

  const tmpmat: [Vec3, Vec3, Vec3] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const rot: [Vec3, Vec3, Vec3] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];

  rConcatRotations(m, zrot, tmpmat);
  rConcatRotations(tmpmat, im, rot);

  for (let i = 0; i < 3; i++) {
    const row = rot[i]!;
    dst[i] = f(f(f(row[0] * point[0]) + f(row[1] * point[1])) + f(row[2] * point[2]));
  }
}

/**
 * Port of game/q_shared.c:BoxOnPlaneSide.
 * Returns 1 (front), 2 (back), or 3 (both).
 */
export function boxOnPlaneSide(
  emins: readonly [number, number, number],
  emaxs: readonly [number, number, number],
  p: { normal: readonly [number, number, number]; dist: number; type: number; signbits: number },
): number {
  if (p.type < 3) {
    if (p.dist <= emins[p.type]!) {
      return 1;
    }
    if (p.dist >= emaxs[p.type]!) {
      return 2;
    }
    return 3;
  }

  let dist1: number;
  let dist2: number;

  switch (p.signbits) {
    case 0:
      dist1 = f(f(f(p.normal[0] * emaxs[0]) + f(p.normal[1] * emaxs[1])) + f(p.normal[2] * emaxs[2]));
      dist2 = f(f(f(p.normal[0] * emins[0]) + f(p.normal[1] * emins[1])) + f(p.normal[2] * emins[2]));
      break;
    case 1:
      dist1 = f(f(f(p.normal[0] * emins[0]) + f(p.normal[1] * emaxs[1])) + f(p.normal[2] * emaxs[2]));
      dist2 = f(f(f(p.normal[0] * emaxs[0]) + f(p.normal[1] * emins[1])) + f(p.normal[2] * emins[2]));
      break;
    case 2:
      dist1 = f(f(f(p.normal[0] * emaxs[0]) + f(p.normal[1] * emins[1])) + f(p.normal[2] * emaxs[2]));
      dist2 = f(f(f(p.normal[0] * emins[0]) + f(p.normal[1] * emaxs[1])) + f(p.normal[2] * emins[2]));
      break;
    case 3:
      dist1 = f(f(f(p.normal[0] * emins[0]) + f(p.normal[1] * emins[1])) + f(p.normal[2] * emaxs[2]));
      dist2 = f(f(f(p.normal[0] * emaxs[0]) + f(p.normal[1] * emaxs[1])) + f(p.normal[2] * emins[2]));
      break;
    case 4:
      dist1 = f(f(f(p.normal[0] * emaxs[0]) + f(p.normal[1] * emaxs[1])) + f(p.normal[2] * emins[2]));
      dist2 = f(f(f(p.normal[0] * emins[0]) + f(p.normal[1] * emins[1])) + f(p.normal[2] * emaxs[2]));
      break;
    case 5:
      dist1 = f(f(f(p.normal[0] * emins[0]) + f(p.normal[1] * emaxs[1])) + f(p.normal[2] * emins[2]));
      dist2 = f(f(f(p.normal[0] * emaxs[0]) + f(p.normal[1] * emins[1])) + f(p.normal[2] * emaxs[2]));
      break;
    case 6:
      dist1 = f(f(f(p.normal[0] * emaxs[0]) + f(p.normal[1] * emins[1])) + f(p.normal[2] * emins[2]));
      dist2 = f(f(f(p.normal[0] * emins[0]) + f(p.normal[1] * emaxs[1])) + f(p.normal[2] * emaxs[2]));
      break;
    case 7:
      dist1 = f(f(f(p.normal[0] * emins[0]) + f(p.normal[1] * emins[1])) + f(p.normal[2] * emins[2]));
      dist2 = f(f(f(p.normal[0] * emaxs[0]) + f(p.normal[1] * emaxs[1])) + f(p.normal[2] * emaxs[2]));
      break;
    default:
      throw new Error(`BoxOnPlaneSide: bad signbits ${p.signbits}`);
  }

  let sides = 0;
  if (dist1 >= p.dist) {
    sides = 1;
  }
  if (dist2 < p.dist) {
    sides |= 2;
  }
  return sides;
}

/**
 * Port of ref_soft/r_misc.c:TransformVector.
 */
export function transformVector(
  inp: readonly [number, number, number],
  out: Vec3,
  vright: readonly [number, number, number],
  vup: readonly [number, number, number],
  vpn: readonly [number, number, number],
): void {
  const x = dotProduct(inp, vright);
  const y = dotProduct(inp, vup);
  const z = dotProduct(inp, vpn);
  out[0] = x;
  out[1] = y;
  out[2] = z;
}

/**
 * Port of ref_soft/r_misc.c:R_TransformPlane.
 * Writes the transformed plane normal to `normalOut` and returns the transformed `dist`.
 */
export function rTransformPlane(
  p: { normal: readonly [number, number, number]; dist: number },
  rOrigin: readonly [number, number, number],
  vright: readonly [number, number, number],
  vup: readonly [number, number, number],
  vpn: readonly [number, number, number],
  normalOut: Vec3,
): number {
  const d = dotProduct(rOrigin, p.normal);
  const dist = f(p.dist - d);
  transformVector(p.normal, normalOut, vright, vup, vpn);
  return dist;
}

/**
 * Port of ref_soft/r_polyse.c:FloorDivMod.
 * Returns [quotient, remainder].
 */
export function floorDivMod(numer: number, denom: number): [number, number] {
  const n = f(numer);
  const d = f(denom);
  let q: number;
  let r: number;

  if (n >= 0.0) {
    const x = f(Math.floor(f(n / d)));
    q = Math.trunc(x) | 0;
    r = Math.trunc(Math.floor(f(n - f(x * d)))) | 0;
  } else {
    const negN = f(-n);
    const x = f(Math.floor(f(negN / d)));
    q = -(Math.trunc(x) | 0) | 0;
    r = Math.trunc(Math.floor(f(negN - f(x * d)))) | 0;
    if (r !== 0) {
      q = (q - 1) | 0;
      r = ((Math.trunc(d) | 0) - r) | 0;
    }
  }

  return [q, r];
}

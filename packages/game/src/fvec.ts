/**
 * q_vec3.h's vec3_t arithmetic in float: each operation rounds to float as the C's does, so ports
 * that feed positions, aims and damage from these stay in step with the rerelease.
 */
import type { Vec3 } from '@quake2ts/shared';
import { saveables } from './save/saveable.js';

const f = Math.fround;

export const fadd = (a: Vec3, b: Vec3): Vec3 => ({ x: f(a.x + b.x), y: f(a.y + b.y), z: f(a.z + b.z) });
export const fsub = (a: Vec3, b: Vec3): Vec3 => ({ x: f(a.x - b.x), y: f(a.y - b.y), z: f(a.z - b.z) });
export const fscale = (a: Vec3, s: number): Vec3 => ({ x: f(a.x * s), y: f(a.y * s), z: f(a.z * s) });
/** a + b * s, as `a + (b * s)`. */
export const fma3 = (a: Vec3, b: Vec3, s: number): Vec3 => fadd(a, fscale(b, s));
export const fdot = (a: Vec3, b: Vec3): number => f(f(f(a.x * b.x) + f(a.y * b.y)) + f(a.z * b.z));
export const flength = (a: Vec3): number => f(Math.sqrt(fdot(a, a)));
/** vec3_t::normalized: times the float reciprocal of the length; a zero vector stays as it is. */
export function fnormalized(a: Vec3): Vec3 {
  const len = flength(a);
  return len ? fscale(a, f(1 / len)) : { ...a };
}

const RAD_PER_DEG = f(f(f(Math.PI) * 2) / 360);
// 3.21's M_PI is math.h's double, and only the product with it is narrowed to float
const RAD_PER_DEG_321 = (Math.PI * 2) / 360;
let radPerDeg = RAD_PER_DEG;
/** Which id build fAngleVectors follows; the entity system sets it with its ruleset and before each frame. */
export function setClassicAngles(classic: boolean): void {
  radPerDeg = classic ? RAD_PER_DEG_321 : RAD_PER_DEG;
}
const DEG_PER_RAD = f(180 / f(Math.PI));

/** AngleVectors in float (sinf and cosf of the float angle), with the current ruleset's degree constant. */
export function fAngleVectors(angles: Vec3): { forward: Vec3; right: Vec3; up: Vec3 } {
  let a = f(angles.y * radPerDeg);
  const sy = f(Math.sin(a));
  const cy = f(Math.cos(a));
  a = f(angles.x * radPerDeg);
  const sp = f(Math.sin(a));
  const cp = f(Math.cos(a));
  a = f(angles.z * radPerDeg);
  const sr = f(Math.sin(a));
  const cr = f(Math.cos(a));
  const srsp = f(f(-sr) * sp);
  const crsp = f(cr * sp);
  return {
    forward: { x: f(cp * cy), y: f(cp * sy), z: -sp },
    right: { x: f(f(srsp * cy) + f(f(-cr) * f(-sy))), y: f(f(srsp * sy) + f(f(-cr) * cy)), z: f(f(-sr) * cp) },
    up: { x: f(f(crsp * cy) + f(f(-sr) * f(-sy))), y: f(f(crsp * sy) + f(f(-sr) * cy)), z: f(cr * cp) },
  };
}

/**
 * vectoangles (q_vec3.h): the unqualified atan2 of two floats is the double atan2 (checked against the rerelease DLL:
 * 14200 fuzz seed bolt yaw 180.812714, not the 180.812698 atan2f gives), times the float 180.f / PIf, stored as a float.
 */
export function fvectoangles(vec: Vec3): Vec3 {
  const v = { x: f(vec.x), y: f(vec.y), z: f(vec.z) }; // a vec3_t is floats
  if (v.y === 0 && v.x === 0) return { x: v.z > 0 ? -90 : -270, y: 0, z: 0 };
  let yaw: number;
  if (v.x) yaw = f(Math.atan2(v.y, v.x) * DEG_PER_RAD);
  else yaw = v.y > 0 ? 90 : 270;
  if (yaw < 0) yaw = f(yaw + 360);
  const forward = f(Math.sqrt(f(f(v.x * v.x) + f(v.y * v.y))));
  let pitch = f(Math.atan2(v.z, forward) * DEG_PER_RAD);
  if (pitch < 0) pitch = f(pitch + 360);
  return { x: -pitch, y: yaw, z: 0 };
}

/** vectoangles (3.21 g_utils.c): whole degrees, as the C truncates the double atan2 to an int. */
export function vectoangles321(vec: Vec3): Vec3 {
  const v = { x: f(vec.x), y: f(vec.y), z: f(vec.z) };
  let yaw: number;
  let pitch: number;
  if (v.y === 0 && v.x === 0) {
    yaw = 0;
    pitch = v.z > 0 ? 90 : 270;
  } else {
    if (v.x) yaw = Math.trunc((Math.atan2(v.y, v.x) * 180) / Math.PI);
    else yaw = v.y > 0 ? 90 : -90;
    if (yaw < 0) yaw += 360;
    const forward = f(Math.sqrt(f(f(v.x * v.x) + f(v.y * v.y))));
    pitch = Math.trunc((Math.atan2(v.z, forward) * 180) / Math.PI);
    if (pitch < 0) pitch += 360;
  }
  return { x: -pitch, y: yaw, z: 0 };
}

const STOP_EPSILON = f(0.1);

/** The rerelease's ClipVelocity: the velocity reflected off the plane, scaled by overbounce - 1. */
export function fClipVelocity(v: Vec3, normal: Vec3, overbounce: number): Vec3 {
  const dot = fdot(v, normal);
  const out = fscale(fadd(v, fscale(normal, f(-2 * dot))), f(overbounce - 1));
  return fdot(out, out) < f(STOP_EPSILON * STOP_EPSILON) ? { x: 0, y: 0, z: 0 } : out;
}

/** distance_between_boxes (q_vec3.h): the squares and the sum are floats. */
export function distanceBetweenBoxes(amin: Vec3, amax: Vec3, bmin: Vec3, bmax: Vec3): number {
  const f = Math.fround;
  let d = 0;
  for (const k of ['x', 'y', 'z'] as const) {
    // The bounds are vec3_t floats in C: round them before comparing and subtracting.
    const alo = f(amin[k]), ahi = f(amax[k]), blo = f(bmin[k]), bhi = f(bmax[k]);
    if (ahi < blo) {
      const e = f(ahi - blo);
      d = f(d + f(e * e));
    } else if (alo > bhi) {
      const e = f(alo - bhi);
      d = f(d + f(e * e));
    }
  }
  return f(Math.sqrt(d));
}

saveables('fvec', { fadd, fsub, fscale, flength });

/** Moving a camera through a level: a small box that stops at walls and slides along them. */
import type { LocalHost } from '@quake2ts/server';
import { MASK_SOLID, type Vec3 } from '@quake2ts/shared';
import type { Entity } from '@quake2ts/game';

const BOX = 6;
export const CAMERA_MINS = { x: -BOX, y: -BOX, z: -BOX };
export const CAMERA_MAXS = { x: BOX, y: BOX, z: BOX };

/** The nearest place along `step` from inside something solid where the camera fits. */
function wayOut(host: LocalHost, from: Vec3, step: Vec3, pass: Entity | null): Vec3 | null {
  const far = Math.hypot(step.x, step.y, step.z);
  // as far as a door is thick
  for (let gone = far; far > 0 && gone <= Math.max(far, 96); gone += 8) {
    const to = { x: from.x + (step.x * gone) / far, y: from.y + (step.y * gone) / far, z: from.z + (step.z * gone) / far };
    if (!host.map.game.trace(to, CAMERA_MINS, CAMERA_MAXS, to, pass, MASK_SOLID).startsolid) return to;
  }
  return null;
}

/** As far from `from` towards `to` as a camera fits, without sliding. */
export function clipMove(host: LocalHost, from: Vec3, to: Vec3, pass: Entity | null): Vec3 {
  return host.map.game.trace(from, CAMERA_MINS, CAMERA_MAXS, to, pass, MASK_SOLID).endpos;
}

export function slideMove(host: LocalHost, from: Vec3, to: Vec3, pass: Entity | null): Vec3 {
  let at = from;
  let left = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
  // twice along the planes met, once more for a corner
  for (let i = 0; i < 3; i++) {
    const end = { x: at.x + left.x, y: at.y + left.y, z: at.z + left.z };
    const tr = host.map.game.trace(at, CAMERA_MINS, CAMERA_MAXS, end, pass, MASK_SOLID);
    // a door or lift has closed over it: let it out, but only to somewhere it fits
    if (tr.startsolid) return wayOut(host, at, left, pass) ?? at;
    at = tr.endpos;
    if (tr.fraction === 1 || !tr.plane) break;
    const n = tr.plane.normal;
    const rest = 1 - tr.fraction;
    const into = (left.x * n.x + left.y * n.y + left.z * n.z) * rest;
    // a hair off the surface, so the next move does not start on it
    left = { x: left.x * rest - n.x * (into - 0.05), y: left.y * rest - n.y * (into - 0.05), z: left.z * rest - n.z * (into - 0.05) };
  }
  return at;
}

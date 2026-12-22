import type { Vec3 } from '@quake2ts/shared';
import {
  addVec3,
  scaleVec3,
  copyVec3,
  subtractVec3,
  normalizeVec3,
  MASK_SOLID,
  MASK_PROJECTILE,
  CONTENTS_DEADMONSTER,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  angleVectors,
} from '@quake2ts/shared';
import { angleVectors321, angleVectorsF } from '../../player/view.js';
import type { Entity } from '../../entities/entity.js';
import type { GameExports } from '../../index.js';

// From g_local.h
export const VIEW_HEIGHT = 22;

/** pers.hand: which side the gun is held (userinfo "hand"). */
export const RIGHT_HANDED = 0;
export const LEFT_HANDED = 1;
export const CENTER_HANDED = 2;

const f = Math.fround;

/**
 * The gun's spot: G_ProjectSource2 from the eye (origin plus viewheight) along the view, `offset`
 * forward, right and up, with the right offset flipped or dropped for a left or centre hand. In
 * floats, as the rerelease's vec3_t. There is no wall check: the shot's own trace deals with a
 * muzzle inside a wall (fire_blaster, fire_rocket...).
 */
export function P_ProjectSource(_game: GameExports, ent: Entity, offset: Vec3, forward: Vec3, right: Vec3, up: Vec3): Vec3 {
  const hand = (ent.client?.pers as { hand?: number } | undefined)?.hand ?? RIGHT_HANDED;
  const d = { x: offset.x, y: hand === LEFT_HANDED ? -offset.y : hand === CENTER_HANDED ? 0 : offset.y, z: offset.z };
  const eye = eyePosition(ent);
  return {
    x: f(f(f(eye.x + f(forward.x * d.x)) + f(right.x * d.y)) + f(up.x * d.z)),
    y: f(f(f(eye.y + f(forward.y * d.x)) + f(right.y * d.y)) + f(up.y * d.z)),
    z: f(f(f(eye.z + f(forward.z * d.x)) + f(right.z * d.y)) + f(up.z * d.z)),
  };
}

/** ent->s.origin + { 0, 0, (float) ent->viewheight }. */
function eyePosition(ent: Entity): Vec3 {
  return { x: ent.origin.x, y: ent.origin.y, z: f(ent.origin.z + (ent.viewheight ?? VIEW_HEIGHT)) };
}

/** vec3_t::normalized(): times 1 / length, in floats. */
function normalizedF(v: Vec3): Vec3 {
  const len = f(Math.sqrt(f(f(f(v.x * v.x) + f(v.y * v.y)) + f(v.z * v.z))));
  if (!len) return v;
  const inv = f(1 / len);
  return { x: f(v.x * inv), y: f(v.y * inv), z: f(v.z * inv) };
}

export type ProjectedShot = { start: Vec3; dir: Vec3; forward: Vec3; right: Vec3; up: Vec3 };

/**
 * The rerelease's P_ProjectSource (p_weapon.cpp): the shot starts at the gun (the eye plus
 * `offset` along the view) but flies at what the crosshair is on, a trace from the eye 8192
 * units along the view, so a gun held 8 units right and below still hits the centre of the
 * screen whichever way the player looks. Point blank at a monster or player (under 128 units),
 * or with the eye inside something solid, it flies straight along the view, as there.
 * `angles` is usually client.v_angle; the super shotgun turns it 5 degrees each way.
 */
export function P_ProjectShot(game: GameExports, ent: Entity, angles: Vec3, offset: Vec3): ProjectedShot {
  const isV321 = (game as unknown as { ruleset?: string }).ruleset === 'v321';
  const { forward, right, up } = isV321 ? angleVectors321(angles) : angleVectorsF(angles);
  if (isV321) {
    // 3.21 P_ProjectSource + G_ProjectSource: from the origin (not the eye; the offset's z already holds
    // viewheight - 8, so the rerelease's eye-relative z is turned back), no `up` term, and the shot flies
    // along the view, not at what the crosshair is on.
    const hand = (ent.client?.pers as { hand?: number } | undefined)?.hand ?? RIGHT_HANDED;
    const dy = hand === LEFT_HANDED ? -offset.y : hand === CENTER_HANDED ? 0 : offset.y;
    const dz = f((ent.viewheight ?? VIEW_HEIGHT) + offset.z);
    const o = ent.origin;
    const start = {
      x: f(f(o.x + f(forward.x * offset.x)) + f(right.x * dy)),
      y: f(f(o.y + f(forward.y * offset.x)) + f(right.y * dy)),
      z: f(f(f(o.z + f(forward.z * offset.x)) + f(right.z * dy)) + dz),
    };
    return { start, dir: forward, forward, right, up };
  }
  const start = P_ProjectSource(game, ent, offset, forward, right, up);
  const eye = eyePosition(ent);
  const end = { x: f(eye.x + f(forward.x * 8192)), y: f(eye.y + f(forward.y * 8192)), z: f(eye.z + f(forward.z * 8192)) };
  // [Paril-KEX] players collide with player shots unless player collision is off (not in single player)
  const tr = game.trace(eye, null, null, end, ent, MASK_PROJECTILE & ~CONTENTS_DEADMONSTER);
  // if the point was a monster & close to us, use raw forward so railgun pierces properly
  if (!tr || tr.startsolid || ((tr.contents & (CONTENTS_MONSTER | CONTENTS_PLAYER)) && f(tr.fraction * 8192) < 128)) {
    return { start, dir: forward, forward, right, up };
  }
  const dir = normalizedF({ x: f(tr.endpos.x - start.x), y: f(tr.endpos.y - start.y), z: f(tr.endpos.z - start.z) });
  return { start, dir, forward, right, up };
}

// Helper wrapper that calculates angle vectors automatically
export function getProjectileOrigin(game: GameExports, ent: Entity, offset: Vec3 = { x: 8, y: 8, z: 8 }): Vec3 {
  const { forward, right, up } = angleVectors(ent.client?.v_angle || ent.angles);
  return P_ProjectSource(game, ent, offset, forward, right, up);
}

// Helper to get weapon firing vectors (legacy helper, might be useful)
export function getWeaponVectors(ent: Entity, angleVectorsFn: (angles: Vec3) => { forward: Vec3, right: Vec3, up: Vec3 }): { forward: Vec3, right: Vec3, up: Vec3, origin: Vec3 } {
  const { forward, right, up } = angleVectorsFn(ent.client?.v_angle || ent.angles);
  return { forward, right, up, origin: ent.origin };
}

import {
  Entity,
  MoveType,
  Solid,
  DeadFlag,
  EntityFlags,
  AiFlags,
  MonsterMove
} from '../entities/entity.js';
import {
  Vec3,
  ZERO_VEC3,
  addVec3,
  scaleVec3,
  subtractVec3,
  normalizeVec3,
  vectorToAngles,
  angleVectors,
  lengthVec3,
  copyVec3,
  dotVec3,
  crossVec3,
  MASK_SHOT,
  MASK_PROJECTILE,
  MASK_SOLID,
  MASK_MONSTERSOLID,
  MASK_WATER,
  CONTENTS_WATER,
  CONTENTS_SOLID,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_DEADMONSTER,
  RAD2DEG
} from '@quake2ts/shared';
import { EntitySystem } from '../entities/system.js';
import { M_ChangeYaw } from './m_move.js';
import { categorizePosition } from './monsterStart.js';

const WATER_WAIST = 2;
import { SURF_SKY } from '@quake2ts/shared';
import { fAngleVectors, fClipVelocity, fadd, fdot, flength, fnormalized, fscale, fsub, fvectoangles } from '../fvec.js';
import { M_CheckBottom, CheckGround, walkMove, changeYaw, facingIdeal } from './movement.js';
import { visible, rangeTo } from './perception.js';
import { M_SetAnimation, monster_done_dodge } from '../entities/monsters/common.js';
// Removed checkWater import as it is not readily available or needed for basic logic yet

const STEPSIZE = 18;
const MONSTER_TICK = 0.1;

// ============================================================================
// PredictAim
// ============================================================================

/**
 * Predictive calculator
 * target is who you want to shoot
 * start is where the shot comes from
 * bolt_speed is how fast the shot is (or 0 for hitscan)
 * eye_height is a boolean to say whether or not to adjust to targets eye_height
 * offset is how much time to miss by
 * aimdir is the resulting aim direction
 * aimpoint is the resulting aimpoint
 */
export function PredictAim(
  context: EntitySystem,
  self: Entity,
  target: Entity,
  start: Vec3,
  bolt_speed: number,
  eye_height: boolean,
  offset: number
): { aimdir: Vec3, aimpoint: Vec3 } {
  const f = Math.fround;
  if (!target || !target.inUse) {
    return { aimdir: { ...ZERO_VEC3 }, aimpoint: { ...ZERO_VEC3 } };
  }

  const aimAt = (eye: boolean) => {
    const d = fsub(target.origin, start);
    return eye ? { ...d, z: f(d.z + (target.viewheight || 0)) } : d;
  };
  let dir = aimAt(eye_height);
  let dist = flength(dir);

  // [Paril-KEX] if our current attempt is blocked, try the opposite one
  const tr = context.trace(start, null, null, fadd(start, dir), self, MASK_PROJECTILE);
  if (tr.ent !== target) {
    eye_height = !eye_height;
    dir = aimAt(eye_height);
    dist = flength(dir);
  }

  const time = bolt_speed ? f(dist / bolt_speed) : 0;
  let vec = fadd(target.origin, fscale(target.velocity, f(time - offset)));

  // went backwards...
  if (fdot(fnormalized(dir), fnormalized(fsub(vec, start))) < 0) {
    vec = { ...target.origin };
  } else if (context.trace(start, null, null, vec, null, MASK_SOLID).fraction < f(0.9)) {
    // if the shot is going to impact a nearby wall from our prediction, just fire it straight.
    vec = { ...target.origin };
  }

  if (eye_height) vec = { ...vec, z: f(vec.z + (target.viewheight || 0)) };

  return { aimdir: fnormalized(fsub(vec, start)), aimpoint: vec };
}

/**
 * [Paril-KEX] M_CalculatePitchToFire (g_rogue_newai.cpp): find a pitch that will at some point land
 * on or near the player, by flying the shot in tenths of a second, bouncing. Very approximate.
 * Returns the aim at the best pitch (the given aim's yaw), or null if none lands near.
 */
export function M_CalculatePitchToFire(
  context: EntitySystem,
  self: Entity,
  target: Vec3,
  start: Vec3,
  aim: Vec3,
  speed: number,
  time_remaining: number,
  mortar: boolean,
  destroy_on_touch: boolean = false,
): { aimDir: Vec3 } | null {
  const f = Math.fround;
  const pitches = [-80, -70, -60, -50, -40, -30, -20, -10, -5];
  let best_pitch = 0;
  let best_dist = Infinity;
  const sim_time = f(0.1);
  const pitched_aim: { x: number; y: number; z: number } = { ...fvectoangles(aim) };
  const gravityStep = f(f(-1 * context.levelGravity) * sim_time);

  for (const pitch of pitches) {
    if (mortar && pitch >= -30) break;
    pitched_aim.x = pitch;
    const fwd = fAngleVectors(pitched_aim).forward;
    let velocity = fscale(fwd, speed);
    let origin = { ...start };
    let t = f(time_remaining);

    while (t > 0) {
      // velocity += vec3_t{ 0, 0, -1 } * level.gravity * sim_time
      velocity = fadd(velocity, { x: f(f(0 * context.levelGravity) * sim_time), y: f(f(0 * context.levelGravity) * sim_time), z: gravityStep });
      const end = fadd(origin, fscale(velocity, sim_time));
      const tr = context.trace(origin, null, null, end, null, MASK_SHOT);
      origin = { ...tr.endpos };

      if (tr.fraction < 1) {
        if (tr.surfaceFlags & SURF_SKY) break;
        const normal = tr.plane?.normal ?? ZERO_VEC3;
        origin = fadd(origin, normal);
        velocity = fClipVelocity(velocity, normal, f(1.6));
        const d = fsub(origin, target);
        const dist = fdot(d, d);
        const hit = tr.ent as Entity | null;
        if ((hit && hit === self.enemy) || hit?.client || (normal.z >= f(0.7) && dist < 128 * 128 && dist < best_dist)) {
          best_pitch = pitch;
          best_dist = dist;
        }
        if (destroy_on_touch || (tr.contents & (CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_DEADMONSTER))) break;
      }
      t = f(t - sim_time);
    }
  }

  if (best_dist !== Infinity) {
    pitched_aim.x = best_pitch;
    return { aimDir: fAngleVectors(pitched_aim).forward };
  }
  return null;
}

// ============================================================================
// Blocked Logic (Jumping & Plats)
// ============================================================================

export enum BlockedJumpResult {
  NO_JUMP = 0,
  JUMP_TURN = 1,
  JUMP_JUMP_UP = 2,
  JUMP_JUMP_DOWN = 3
}

export function blocked_checkplat(context: EntitySystem, self: Entity, dist: number): boolean {
  if (!self.enemy) return false;

  let playerPosition = 0;
  if (self.enemy.absmin.z >= self.absmax.z) playerPosition = 1;
  else if (self.enemy.absmax.z <= self.absmin.z) playerPosition = -1;
  else playerPosition = 0;

  if (playerPosition === 0) return false;

  let plat: Entity | null = null;

  // see if we're already standing on a plat.
  if (self.groundentity && self.groundentity !== context.world) {
    if (self.groundentity.classname && self.groundentity.classname.startsWith('func_plat')) {
      plat = self.groundentity;
    }
  }

  // if we're not, check to see if we'll step onto one with this move
  if (!plat) {
    const { forward } = fAngleVectors(self.angles);
    const pt1 = fadd(self.origin, fscale(forward, dist));
    const pt2 = { ...pt1, z: Math.fround(pt1.z - 384) };

    const trace = context.trace(pt1, null, null, pt2, self, MASK_MONSTERSOLID);
    if (trace.fraction < 1 && !trace.allsolid && !trace.startsolid && trace.ent) {
      if (trace.ent.classname && trace.ent.classname.startsWith('func_plat')) {
        plat = trace.ent;
      }
    }
  }

  // if we've found a plat, trigger it.
  if (plat && plat.use) {
    const STATE_TOP = 0;
    const STATE_BOTTOM = 1;
    const STATE_UP = 2;
    const STATE_DOWN = 3;

    // We assume plat has moveinfo.state. In TS port this might be on plat directly or moveinfo object.
    // Assuming plat.moveinfo exists.
    const platState = (plat as any).moveinfo?.state;

    if (playerPosition === 1) { // Player is above
      if ((self.groundentity === plat && platState === STATE_BOTTOM) ||
          (self.groundentity !== plat && platState === STATE_TOP)) {
          plat.use(plat, self, self);
          return true;
      }
    } else if (playerPosition === -1) { // Player is below
      if ((self.groundentity === plat && platState === STATE_TOP) ||
          (self.groundentity !== plat && platState === STATE_BOTTOM)) {
          plat.use(plat, self, self);
          return true;
      }
    }
  }

  return false;
}

export function monster_jump_start(context: EntitySystem, self: Entity): void {
  monster_done_dodge(self);
  self.monsterinfo.jump_time = Math.round((context.timeSeconds + 3.0) * 1000) / 1000;
}

export function monster_jump_finished(context: EntitySystem, self: Entity): boolean {
  // if we lost our forward velocity, give us more
  const f = Math.fround;
  const { forward } = fAngleVectors(self.angles);
  // velocity.scaled(forward): each axis times forward's, then its length
  const fv = { x: f(self.velocity.x * forward.x), y: f(self.velocity.y * forward.y), z: f(self.velocity.z * forward.z) };
  if (flength(fv) < 150) {
    const z_velocity = self.velocity.z;
    self.velocity = { x: f(forward.x * 150), y: f(forward.y * 150), z: z_velocity };
  }
  return (self.monsterinfo.jump_time || 0) < context.timeSeconds;
}

/** face_wall: turn toward the wall 64 units ahead, if there is one. */
function face_wall(context: EntitySystem, self: Entity): boolean {
  const { forward } = fAngleVectors(self.angles);
  const pt = fadd(self.origin, fscale(forward, 64));
  const tr = context.trace(self.origin, null, null, pt, self, MASK_MONSTERSOLID);
  if (tr.fraction < 1 && !tr.allsolid && !tr.startsolid) {
    const ang = fvectoangles(tr.plane?.normal ?? ZERO_VEC3);
    self.ideal_yaw = Math.fround(ang.y + 180);
    if (self.ideal_yaw > 360) self.ideal_yaw = Math.fround(self.ideal_yaw - 360);
    M_ChangeYaw(self, context);
    return true;
  }
  return false;
}

/**
 * blocked_checkjump (rerelease g_rogue_newai.cpp): when a monster that can jump is blocked, jump
 * down to an enemy below (a floor within drop_height, flat, not deep water, not too far under
 * the enemy) or up to one above (a ledge within jump_height ahead). The C's nav-path branch is
 * not ported (no nav data). The two height arguments override the monsterinfo's, for the
 * older ports that pass them.
 */
export function blocked_checkjump(context: EntitySystem, self: Entity, dist: number, dropHeightInput?: number, jumpHeightInput?: number): BlockedJumpResult {
  const mi = self.monsterinfo;
  const explicit = dropHeightInput !== undefined || jumpHeightInput !== undefined;
  // can't jump even if we physically can
  if (!mi.can_jump && !explicit) return BlockedJumpResult.NO_JUMP;
  // no enemy to path to
  if (!self.enemy) return BlockedJumpResult.NO_JUMP;
  // we just jumped recently, don't try again
  if ((mi.jump_time ?? 0) > context.timeSeconds) return BlockedJumpResult.NO_JUMP;

  const jumpHeight = jumpHeightInput ?? (mi.jump_height || 0);
  const dropHeight = dropHeightInput ?? (mi.drop_height || 0);
  const f = Math.fround;
  const { forward } = fAngleVectors(self.angles);

  let playerPosition: number;
  if (self.enemy.absmin.z > f(self.absmin.z + STEPSIZE)) playerPosition = 1;
  else if (self.enemy.absmin.z < f(self.absmin.z - STEPSIZE)) playerPosition = -1;
  else playerPosition = 0;

  if (playerPosition === -1 && dropHeight) {
    // check to make sure we can even get to the spot we're going to "fall" from
    const pt1 = fadd(self.origin, fscale(forward, 48));
    let trace = context.trace(self.origin, self.mins, self.maxs, pt1, self, MASK_MONSTERSOLID);
    if (trace.fraction < 1) return BlockedJumpResult.NO_JUMP;

    const pt2 = { ...pt1, z: f(f(f(self.absmin.z) - dropHeight) - 1) };
    trace = context.trace(pt1, null, null, pt2, self, MASK_MONSTERSOLID | MASK_WATER);
    if (trace.fraction < 1 && !trace.allsolid && !trace.startsolid) {
      // check how deep the water is
      if (trace.contents & CONTENTS_WATER) {
        const deep = context.trace(trace.endpos, null, null, pt2, self, MASK_MONSTERSOLID);
        const { waterlevel } = categorizePosition(self, deep.endpos, context);
        if (waterlevel > WATER_WAIST) return BlockedJumpResult.NO_JUMP;
      }

      if (f(self.absmin.z - trace.endpos.z) >= 24 && trace.contents & (MASK_SOLID | CONTENTS_WATER)) {
        if (f(self.enemy.absmin.z - trace.endpos.z) > 32) return BlockedJumpResult.NO_JUMP;
        if ((trace.plane?.normal.z ?? 0) < f(0.9)) return BlockedJumpResult.NO_JUMP;
        monster_jump_start(context, self);
        return BlockedJumpResult.JUMP_JUMP_DOWN;
      }
    }
  } else if (playerPosition === 1 && jumpHeight) {
    const pt2 = fadd(self.origin, fscale(forward, 48));
    const pt1 = { ...pt2, z: f(self.absmax.z + jumpHeight) };
    const trace = context.trace(pt1, null, null, pt2, self, MASK_MONSTERSOLID | MASK_WATER);
    if (trace.fraction < 1 && !trace.allsolid && !trace.startsolid) {
      if (f(trace.endpos.z - self.absmin.z) <= jumpHeight && trace.contents & (MASK_SOLID | CONTENTS_WATER)) {
        face_wall(context, self);
        monster_jump_start(context, self);
        return BlockedJumpResult.JUMP_JUMP_UP;
      }
    }
  }

  return BlockedJumpResult.NO_JUMP;
}

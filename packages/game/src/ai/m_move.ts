/**
 * Monster movement, ported from the rerelease m_move.cpp: M_CheckBottom, SV_movestep,
 * M_ChangeYaw, SV_StepDirection, SV_NewChaseDir, SV_CloseEnough, M_MoveToGoal and
 * M_walkmove. Monsters move in discrete steps: each step is traced up a stair height, across
 * and down again, and refused if it would leave the floor (except down stairs), wade deeper
 * than the waist, or go into slime or lava.
 *
 * Not ported: Rogue's bad areas (tesla mines, CheckForBadArea) and nav-node path finding
 * (M_NavPathToGoal; the port has no nav data, as id's host with no nav file), so M_MoveToPath
 * never moves a monster itself, but keeps id's bookkeeping: a monster that would have taken a
 * path stands still while attacking, and waits 10 s after a failed request.
 */
import { CheckForBadArea, IsBadAhead, TargetTesla } from './badarea.js';
import {
  CONTENTS_LAVA,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  MASK_MONSTERSOLID,
  MASK_SOLID,
  MASK_WATER,
  RenderFx,
  angleMod,
  angleVectors,
  clipVelocityVec3,
  type Vec3,
} from '@quake2ts/shared';
import { Entity, EntityFlags, ServerFlags, Solid } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import type { GameTraceResult } from '../imports.js';
import { getClipMask } from '../physics/pusher.js';
import { AIFlags, AttackState, RANGE_NEAR } from './constants.js';
import { FoundTarget, range_to, visible } from './g_ai.js';
import { M_CheckGround, SPAWNFLAG_MONSTER_SUPER_STEP, categorizePosition } from './monsterStart.js';
import { MASK_MONSTERSOLID_321 } from './m_move321.js';
import { SV_flystep } from './movement.js';
import { G_TouchProjectiles } from '../physics/toss.js';
import { fAngleVectors, fadd, fdot, flength, fnormalized, fscale, fsub } from '../fvec.js';

/** SlideClipVelocity (q_vec3.h) in float32: slide along a plane, zeroing components under STOP_EPSILON (0.1f). */
function slideClipVelocityF(v: Vec3, normal: Vec3, overbounce: number): Vec3 {
  const backoff = Math.fround(fdot(v, normal) * overbounce);
  const out = fsub(v, fscale(normal, backoff));
  const eps = Math.fround(0.1);
  const z = (n: number) => (n > -eps && n < eps ? 0 : n);
  return { x: z(out.x), y: z(out.y), z: z(out.z) };
}

export const STEPSIZE = 18;
const WATER_WAIST = 2;
const DI_NODIR = -1;

// float, as the C
const add = fadd;
const sub = fsub;
const scale = fscale;
const length = flength;

/**
 * vectoyaw, as the rerelease computes it: the angle is the double atan2 times the float 180/PIf,
 * stored as a float (so straight back is 179.999985, not 180), and a vector with no x is 0, 90 or 270.
 */
export function vectoyaw(v: Vec3, classic = false): number {
  if (classic) {
    // 3.21 g_utils.c: whole degrees ((int) of the double atan2), -90 straight along -y, and no x at all is 0 / 90 / -90
    if (v.x === 0) return v.y > 0 ? 90 : v.y < 0 ? -90 : 0;
    const yaw = Math.trunc((Math.atan2(v.y, v.x) * 180) / Math.PI);
    return yaw < 0 ? yaw + 360 : yaw;
  }
  // the argument is a vec3_t of floats: callers subtract in doubles, and a difference not rounded to
  // float32 moves the double atan2 by an ulp of the result (fuzz seed 14108: a berserk's yaw)
  const x = Math.fround(v.x);
  const y = Math.fround(v.y);
  if (x === 0) {
    if (y === 0) return 0;
    return y > 0 ? 90 : 270;
  }
  let yaw = Math.fround(Math.atan2(y, x) * YAW_PER_RADIAN);
  if (yaw < 0) yaw = Math.fround(yaw + 360);
  return yaw;
}
const YAW_PER_RADIAN = Math.fround(180 / Math.fround(Math.PI));

/** The 10 Hz design rate's share of a server frame (gi.tick_rate / 10). */
const tickScale = (sys: EntitySystem) => 1 / ((sys.frameTimeSeconds || 0.025) * 10);

/** G_Impact for a trace from a monster's step. */
function impact(e1: Entity, tr: GameTraceResult): void {
  const e2 = tr.ent;
  if (!e2) return;
  if (e1.touch && (e1.solid !== Solid.Not || e1.flags & EntityFlags.AlwaysTouch)) e1.touch(e1, e2, tr.plane, null, false);
  if (e2.touch && (e2.solid !== Solid.Not || e2.flags & EntityFlags.AlwaysTouch)) e2.touch(e2, e1, tr.plane, null, true);
}

/** M_CheckBottom_Fast_Generic: every corner under the box is solid world. */
export function checkBottomFast(absmins: Vec3, absmaxs: Vec3, ceiling: boolean, sys: EntitySystem): boolean {
  const z = ceiling ? absmaxs.z + 1 : absmins.z - 1;
  for (let x = 0; x <= 1; x++)
    for (let y = 0; y <= 1; y++) {
      const start = { x: x ? absmaxs.x : absmins.x, y: y ? absmaxs.y : absmins.y, z };
      if (sys.pointcontents(start) !== CONTENTS_SOLID) return false;
    }
  return true;
}

/** M_CheckBottom_Slow_Generic: the corners of the floor are within a step of its middle. */
export function checkBottomSlow(
  origin: Vec3,
  mins: Vec3,
  maxs: Vec3,
  ignore: Entity,
  mask: number,
  ceiling: boolean,
  allowAnyStepHeight: boolean,
  sys: EntitySystem,
): boolean {
  const quadrant = { x: (maxs.x - mins.x) * 0.5, y: (maxs.y - mins.y) * 0.5, z: 0 };
  const half = scale(quadrant, 0.5);
  const halfMins = scale(half, -1);

  const startZ = ceiling ? origin.z + maxs.z : origin.z + mins.z;
  const stopZ = ceiling ? startZ + STEPSIZE * 2 : startZ - STEPSIZE * 2;
  const minsNoZ = { ...mins, z: 0 };
  const maxsNoZ = { ...maxs, z: 0 };

  let trace = sys.trace({ x: origin.x, y: origin.y, z: startZ }, minsNoZ, maxsNoZ, { x: origin.x, y: origin.y, z: stopZ }, ignore, mask);
  if (trace.fraction === 1) return false;
  // [Paril-KEX]
  if (allowAnyStepHeight) return true;

  const cx = origin.x + (mins.x + maxs.x) * 0.5;
  const cy = origin.y + (mins.y + maxs.y) * 0.5;
  const mid = trace.endpos.z;

  // The corners must be within a step of the midpoint.
  for (let x = 0; x <= 1; x++)
    for (let y = 0; y <= 1; y++) {
      const qs = { x: cx + (x ? half.x : -half.x), y: cy + (y ? half.y : -half.y), z: startZ };
      const qe = { ...qs, z: stopZ };
      trace = sys.trace(qs, halfMins, half, qe, ignore, mask);
      if (ceiling) {
        if (trace.fraction === 1 || trace.endpos.z - mid > STEPSIZE) return false;
      } else if (trace.fraction === 1 || mid - trace.endpos.z > STEPSIZE) {
        return false;
      }
    }
  return true;
}

/** M_CheckBottom (3.21 m_move.c): corner pointcontents, then a midpoint trace and four corner traces, all points. */
function M_CheckBottom321(ent: Entity, sys: EntitySystem): boolean {
  const f = Math.fround;
  const mins = { x: f(ent.origin.x + ent.mins.x), y: f(ent.origin.y + ent.mins.y), z: f(ent.origin.z + ent.mins.z) };
  const maxs = { x: f(ent.origin.x + ent.maxs.x), y: f(ent.origin.y + ent.maxs.y), z: f(ent.origin.z + ent.maxs.z) };
  let easy = true;
  for (let x = 0; x <= 1 && easy; x++)
    for (let y = 0; y <= 1; y++) {
      const start = { x: x ? maxs.x : mins.x, y: y ? maxs.y : mins.y, z: f(mins.z - 1) };
      if (sys.pointcontents(start) !== CONTENTS_SOLID) {
        easy = false;
        break;
      }
    }
  if (easy) return true; // we got out easy
  // check it for real: the midpoint must be within 16 of the bottom
  const zero = { x: 0, y: 0, z: 0 };
  const midX = f(f(mins.x + maxs.x) * 0.5);
  const midY = f(f(mins.y + maxs.y) * 0.5);
  let trace = sys.trace({ x: midX, y: midY, z: mins.z }, zero, zero, { x: midX, y: midY, z: f(mins.z - f(2 * STEPSIZE)) }, ent, MASK_MONSTERSOLID_321);
  if (trace.fraction === 1) return false;
  const mid = trace.endpos.z;
  // the corners must be within 16 of the midpoint
  for (let x = 0; x <= 1; x++)
    for (let y = 0; y <= 1; y++) {
      const cx = x ? maxs.x : mins.x;
      const cy = y ? maxs.y : mins.y;
      trace = sys.trace({ x: cx, y: cy, z: mins.z }, zero, zero, { x: cx, y: cy, z: f(mins.z - f(2 * STEPSIZE)) }, ent, MASK_MONSTERSOLID_321);
      if (trace.fraction === 1 || f(mid - trace.endpos.z) > STEPSIZE) return false;
    }
  return true;
}

/** SV_movestep (3.21 m_move.c): flying/swimming monsters move in 3D, walkers step up/down and check corners. */
function SV_movestep321(ent: Entity, move: Vec3, relink: boolean, sys: EntitySystem): boolean {
  const f = Math.fround;
  if (ent.flags & (EntityFlags.Swim | EntityFlags.Fly)) {
    // 1998 m_move.c:127-200: try one move with vertical motion toward goal, then one without.
    for (let i = 0; i < 2; i++) {
      const neworg = { x: f(ent.origin.x + move.x), y: f(ent.origin.y + move.y), z: f(ent.origin.z + move.z) };
      if (i === 0 && ent.enemy) {
        if (!ent.goalentity) ent.goalentity = ent.enemy;
        const dz = f(ent.origin.z - ent.goalentity.origin.z);
        if (ent.goalentity.client) {
          if (dz > 40) neworg.z = f(neworg.z - 8);
          if (!((ent.flags & EntityFlags.Swim) && ent.waterlevel < 2)) {
            if (dz < 30) neworg.z = f(neworg.z + 8);
          }
        } else {
          if (dz > 8) neworg.z = f(neworg.z - 8);
          else if (dz > 0) neworg.z = f(neworg.z - dz);
          else if (dz < -8) neworg.z = f(neworg.z + 8);
          else neworg.z = f(neworg.z + dz);
        }
      }
      const trace = sys.trace(ent.origin, ent.mins, ent.maxs, neworg, ent, MASK_MONSTERSOLID_321);
      if (ent.flags & EntityFlags.Fly) {
        if (!ent.waterlevel) {
          const test = { x: trace.endpos.x, y: trace.endpos.y, z: f(f(trace.endpos.z + ent.mins.z) + 1) };
          if (sys.pointcontents(test) & MASK_WATER) return false;
        }
      }
      if (ent.flags & EntityFlags.Swim) {
        if (ent.waterlevel < 2) {
          const test = { x: trace.endpos.x, y: trace.endpos.y, z: f(f(trace.endpos.z + ent.mins.z) + 1) };
          if (!(sys.pointcontents(test) & MASK_WATER)) return false;
        }
      }
      if (trace.fraction === 1) {
        ent.origin = { ...trace.endpos };
        if (relink) {
          sys.linkentity(ent);
          sys.touchTriggers(ent);
        }
        return true;
      }
      if (!ent.enemy) break;
    }
    return false;
  }
  const oldorg = { ...ent.origin };
  const neworg = { x: f(ent.origin.x + move.x), y: f(ent.origin.y + move.y), z: f(ent.origin.z + move.z) };
  const stepsize = ent.monsterinfo.aiflags & AIFlags.NoStep ? 1 : STEPSIZE;
  neworg.z = f(neworg.z + stepsize);
  const end = { x: neworg.x, y: neworg.y, z: f(neworg.z - f(stepsize * 2)) };
  let trace = sys.trace(neworg, ent.mins, ent.maxs, end, ent, MASK_MONSTERSOLID_321);
  if (trace.allsolid) return false;
  if (trace.startsolid) {
    neworg.z = f(neworg.z - stepsize);
    trace = sys.trace(neworg, ent.mins, ent.maxs, end, ent, MASK_MONSTERSOLID_321);
    if (trace.allsolid || trace.startsolid) return false;
  }
  // don't go in to water
  if (ent.waterlevel === 0) {
    const test = { x: trace.endpos.x, y: trace.endpos.y, z: f(f(trace.endpos.z + ent.mins.z) + 1) };
    if (sys.pointcontents(test) & MASK_WATER) return false;
  }
  if (trace.fraction === 1) {
    // if monster had the ground pulled out, go ahead and fall
    if (ent.flags & EntityFlags.PartialGround) {
      ent.origin = { x: f(ent.origin.x + move.x), y: f(ent.origin.y + move.y), z: f(ent.origin.z + move.z) };
      if (relink) {
        sys.linkentity(ent);
        sys.touchTriggers(ent);
      }
      ent.groundentity = null;
      return true;
    }
    return false; // walked off an edge
  }
  // check point traces down for dangling corners
  ent.origin = { ...trace.endpos };
  if (!M_CheckBottom321(ent, sys)) {
    if (ent.flags & EntityFlags.PartialGround) {
      // entity had floor mostly pulled out from underneath it and is trying to correct
      if (relink) {
        sys.linkentity(ent);
        sys.touchTriggers(ent);
      }
      return true;
    }
    ent.origin = oldorg;
    return false;
  }
  if (ent.flags & EntityFlags.PartialGround) ent.flags &= ~EntityFlags.PartialGround;
  ent.groundentity = (trace.ent as Entity | null) ?? sys.world;
  ent.groundentity_linkcount = ent.groundentity.linkcount;
  // the move is ok
  if (relink) {
    sys.linkentity(ent);
    sys.touchTriggers(ent);
  }
  return true;
}

/** M_CheckBottom: false if any part of the bottom is off an edge that is not a staircase. */
export function M_CheckBottom(ent: Entity, sys: EntitySystem): boolean {
  if (sys.ruleset === 'v321') return M_CheckBottom321(ent, sys);
  const ceiling = ent.gravityVector.z > 0;
  if (checkBottomFast(add(ent.origin, ent.mins), add(ent.origin, ent.maxs), ceiling, sys)) return true;
  const mask = ent.svflags & ServerFlags.Monster ? MASK_MONSTERSOLID : MASK_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER;
  return checkBottomSlow(ent.origin, ent.mins, ent.maxs, ent, mask, ceiling, !!(ent.spawnflags & SPAWNFLAG_MONSTER_SUPER_STEP), sys);
}

/**
 * SV_movestep: called by monster programs to move. The move is up a step, across, and down
 * again; it fails (and the monster does not move) if it leaves the floor or is blocked.
 */
export function SV_movestep(ent: Entity, move: Vec3, relink: boolean, sys: EntitySystem): boolean {
  if (sys.ruleset === 'v321') return SV_movestep321(ent, move, relink, sys);
  // ROGUE: who cares about bad areas if you're dead?
  let currentBad: Entity | null = null;
  if (ent.health > 0) {
    currentBad = CheckForBadArea(ent, sys);
    if (currentBad) {
      ent.bad_area = currentBad;
      // if the tesla is in front of us, back up...
      if (ent.enemy?.classname === 'tesla_mine' && IsBadAhead(ent, currentBad, move)) move = scale(move, -1);
    } else if (ent.bad_area) {
      // if we're no longer in a bad area, get back to business
      ent.bad_area = null;
      if (ent.oldenemy) {
        ent.enemy = ent.oldenemy;
        ent.goalentity = ent.oldenemy;
        FoundTarget(ent, sys);
      }
    }
  }

  // Flying monsters don't step up.
  if (ent.flags & (EntityFlags.Swim | EntityFlags.Fly)) return SV_flystep(ent, move, relink, sys, currentBad);

  const oldorg = { ...ent.origin };

  // Push down from a step height above the wished position.
  let stepsize: number;
  if (ent.spawnflags & SPAWNFLAG_MONSTER_SUPER_STEP && ent.health > 0) stepsize = 64;
  else if (!(ent.monsterinfo.aiflags & AIFlags.NoStep)) stepsize = STEPSIZE;
  else stepsize = 1;
  stepsize += 0.75;

  const mask = ent.svflags & ServerFlags.Monster ? MASK_MONSTERSOLID : MASK_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER;
  const up = scale(ent.gravityVector, -stepsize);

  let startUp = sys.trace(oldorg, ent.mins, ent.maxs, add(oldorg, up), ent, mask).endpos;
  const endUp = add(startUp, move);
  let upTrace = sys.trace(startUp, ent.mins, ent.maxs, endUp, ent, mask);
  if (upTrace.startsolid) {
    startUp = add(startUp, up);
    upTrace = sys.trace(startUp, ent.mins, ent.maxs, endUp, ent, mask);
  }

  const startFwd = oldorg;
  const endFwd = add(startFwd, move);
  let fwdTrace = sys.trace(startFwd, ent.mins, ent.maxs, endFwd, ent, mask);
  if (fwdTrace.startsolid) {
    startUp = add(startUp, up);
    fwdTrace = sys.trace(startFwd, ent.mins, ent.maxs, endFwd, ent, mask);
  }

  // Pick the one that went farther.
  const chosen = upTrace.fraction > fwdTrace.fraction ? upTrace : fwdTrace;
  if (chosen.startsolid || chosen.allsolid) return false;

  const steps = upTrace.fraction > fwdTrace.fraction ? 2 : 1;

  // Step us down.
  const end = add(chosen.endpos, scale(ent.gravityVector, steps * stepsize));
  const trace = sys.trace(chosen.endpos, ent.mins, ent.maxs, end, ent, mask);
  const stepped = Math.abs(ent.origin.z - trace.endpos.z) > 8;

  // Paril: monsters are okay with stepping into water up to their waist, but don't go into
  // deep liquids or slime and lava voluntarily.
  if (ent.waterlevel <= WATER_WAIST) {
    const at = categorizePosition(ent, trace.endpos, sys);
    if (at.watertype & (CONTENTS_SLIME | CONTENTS_LAVA) || at.waterlevel > WATER_WAIST) return false;
  }

  if (trace.fraction === 1) {
    // If the monster had the ground pulled out, go ahead and fall.
    if (ent.flags & EntityFlags.PartialGround) {
      ent.origin = add(ent.origin, move);
      if (relink) {
        sys.linkentity(ent);
        sys.touchTriggers(ent);
      }
      ent.groundentity = null;
      return true;
    }
    // [Paril-KEX] allow dead monsters to "fall" off of edges in their death animation
    if (!(ent.spawnflags & SPAWNFLAG_MONSTER_SUPER_STEP) && ent.health > 0) return false; // walked off an edge
  }

  // [Paril-KEX] if we didn't move at all (or barely moved), don't count it.
  if (length(sub(trace.endpos, oldorg)) < Math.fround(length(move) * Math.fround(0.05))) {
    ent.monsterinfo.bad_move_time = Math.round((sys.timeSeconds + 1) * 1000) / 1000;
    if ((ent.monsterinfo.bump_time ?? 0) < sys.timeSeconds && chosen.fraction < 1 && chosen.plane) {
      // Adjust ideal_yaw to move against the object we hit and try again.
      const forward = fAngleVectors({ x: 0, y: ent.ideal_yaw, z: 0 }).forward;
      const dir = slideClipVelocityF(forward, chosen.plane.normal, 1);
      const newYaw = vectoyaw(dir);
      if (fdot(dir, dir) > Math.fround(0.1) && ent.ideal_yaw !== newYaw) {
        ent.ideal_yaw = newYaw;
        ent.monsterinfo.random_change_time = Math.round((sys.timeSeconds + 0.1) * 1000) / 1000;
        ent.monsterinfo.bump_time = Math.round((sys.timeSeconds + 0.2) * 1000) / 1000;
        return true;
      }
    }
    return false;
  }

  // Check point traces down for dangling corners.
  ent.origin = { ...trace.endpos };

  // ROGUE: AI_BLOCKED tells the caller that we're now mad at a tesla
  if (ent.health > 0) {
    const newBad = CheckForBadArea(ent, sys);
    if (!currentBad && newBad) {
      const owner = newBad.owner;
      if (owner?.classname === 'tesla_mine') {
        const enemy = ent.enemy;
        if (!enemy?.inUse || (enemy.classname !== 'tesla_mine' && (!enemy.client || !visible(ent, enemy, sys)))) {
          TargetTesla(ent, owner, sys);
          ent.monsterinfo.aiflags |= AIFlags.Blocked;
        }
      }
      ent.origin = oldorg;
      return false;
    }
  }

  if (!M_CheckBottom(ent, sys)) {
    if (ent.flags & EntityFlags.PartialGround) {
      // The entity had its floor mostly pulled out from underneath it and is trying to correct.
      if (relink) {
        sys.linkentity(ent);
        sys.touchTriggers(ent);
      }
      return true;
    }
    // Walked off an edge that wasn't a stairway.
    ent.origin = oldorg;
    return false;
  }

  if (ent.spawnflags & SPAWNFLAG_MONSTER_SUPER_STEP && ent.health > 0) {
    if (!ent.groundentity || ent.groundentity.solid === Solid.Bsp) {
      if (!trace.ent || trace.ent.solid !== Solid.Bsp) {
        ent.origin = oldorg;
        M_CheckGround(ent, getClipMask(ent), sys);
        return false;
      }
    }
  }

  // [Paril-KEX]
  M_CheckGround(ent, getClipMask(ent), sys);
  if (!ent.groundentity) {
    // Walked off an edge.
    ent.origin = oldorg;
    M_CheckGround(ent, getClipMask(ent), sys);
    return false;
  }

  ent.flags &= ~EntityFlags.PartialGround;
  ent.groundentity = trace.ent ?? sys.world;
  ent.groundentity_linkcount = ent.groundentity.linkcount;

  // The move is ok.
  if (relink) {
    sys.linkentity(ent);
    sys.touchTriggers(ent);
  }

  if (stepped) ent.renderfx |= RenderFx.StairStep;
  if (trace.fraction < 1) impact(ent, trace);
  return true;
}

/** M_ChangeYaw: turns toward ideal_yaw at yaw_speed degrees per 10 Hz frame. */
export function M_ChangeYaw(ent: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const mod = sys.ruleset === 'v321' ? anglemod321 : anglemodf;
  const current = mod(ent.angles.y);
  const ideal = ent.ideal_yaw;
  if (current === ideal) return;

  let move = f(ideal - current);
  // [Paril-KEX] high tick rate
  const speed = f(ent.yaw_speed / tickScale(sys));
  if (ideal > current) {
    if (move >= 180) move = f(move - 360);
  } else if (move <= -180) {
    move = f(move + 360);
  }
  if (move > 0) {
    if (move > speed) move = speed;
  } else if (move < -speed) {
    move = -speed;
  }
  ent.angles = { ...ent.angles, y: mod(f(current + move)) };
}

/** 3.21 q_shared.c anglemod: 16-bit quantized `(360.0/65536) * ((int)(a*(65536/360.0)) & 65535)`. */
export function anglemod321(a: number): number {
  return Math.fround((360.0 / 65536) * (Math.trunc(Math.fround(a) * (65536 / 360.0)) & 65535));
}

/** anglemod on floats, as q_std.h has it: fmod (exact), then 360.f + v for a negative angle. */
export function anglemodf(a: number): number {
  const v = Math.fround(Math.fround(a) % 360);
  return v < 0 ? Math.fround(360 + v) : v;
}

/** FacingIdeal */
export function FacingIdeal(self: Entity, sys?: EntitySystem): boolean {
  const mod = sys?.ruleset === 'v321' ? anglemod321 : anglemodf;
  const delta = mod(Math.fround(self.angles.y - self.ideal_yaw));
  if (self.monsterinfo.aiflags & AIFlags.Pathing) return !(delta > 5 && delta < 355);
  return !(delta > 45 && delta < 315);
}

/** SV_StepDirection: turns to the movement direction, and walks the distance if facing it. */
export function SV_StepDirection(ent: Entity, yaw: number, dist: number, allowNoTurns: boolean, sys: EntitySystem): boolean {
  if (!ent.inUse) return true; // PGM g_touchtrigger free problem

  const f = Math.fround;
  if (sys.ruleset === 'v321') {
    // 3.21 m_move.c SV_StepDirection: unwrapped `delta = angles[YAW] - ideal_yaw`,
    // double cos/sin, and unconditional linkentity + G_TouchTriggers.
    ent.ideal_yaw = yaw;
    M_ChangeYaw(ent, sys);
    const rad = f((f(yaw) * Math.PI * 2) / 360);
    const move = { x: f(Math.cos(rad) * f(dist)), y: f(Math.sin(rad) * f(dist)), z: 0 };
    const oldorigin = { ...ent.origin };
    if (SV_movestep(ent, move, false, sys)) {
      const delta = f(f(ent.angles.y) - f(ent.ideal_yaw));
      if (delta > 45 && delta < 315) {
        ent.origin = oldorigin;
      }
      sys.linkentity(ent);
      sys.touchTriggers(ent);
      return true;
    }
    sys.linkentity(ent);
    sys.touchTriggers(ent);
    return false;
  }

  const oldIdealYaw = ent.ideal_yaw;
  const oldCurrentYaw = ent.angles.y;

  ent.ideal_yaw = yaw;
  M_ChangeYaw(ent, sys);

  // float: yaw * PIf * 2 / 360, then cosf(yaw) * dist
  const rad = f(f(f(f(yaw) * f(Math.PI)) * 2) / 360);
  const move = { x: f(f(Math.cos(rad)) * dist), y: f(f(Math.sin(rad)) * dist), z: 0 };

  const oldorigin = { ...ent.origin };
  if (SV_movestep(ent, move, false, sys)) {
    ent.monsterinfo.aiflags &= ~AIFlags.Blocked;
    if (!ent.inUse) return true;
    if (!ent.classname?.startsWith('monster_widow')) {
      if (!FacingIdeal(ent, sys)) {
        // Not turned far enough, so don't take the step, but still turn.
        ent.origin = oldorigin;
        M_CheckGround(ent, getClipMask(ent), sys);
        return allowNoTurns; // [Paril-KEX]
      }
    }
    sys.linkentity(ent);
    sys.touchTriggers(ent);
    G_TouchProjectiles(ent, oldorigin, sys);
    return true;
  }
  sys.linkentity(ent);
  sys.touchTriggers(ent);
  ent.ideal_yaw = oldIdealYaw;
  ent.angles = { ...ent.angles, y: oldCurrentYaw };
  return false;
}

/** SV_FixCheckBottom */
function SV_FixCheckBottom(ent: Entity): void {
  ent.flags |= EntityFlags.PartialGround;
}

/** SV_NewChaseDir: picks a new direction toward pos when the straight one is blocked. */
export function SV_NewChaseDir(actor: Entity, pos: Vec3, dist: number, sys: EntitySystem): boolean {
  const mod = sys.ruleset === 'v321' ? anglemod321 : anglemodf;
  const olddir = mod(Math.trunc(actor.ideal_yaw / 45) * 45);
  const turnaround = mod(Math.fround(olddir - 180));

  const deltax = pos.x - actor.origin.x;
  const deltay = pos.y - actor.origin.y;
  const d = [0, deltax > 10 ? 0 : deltax < -10 ? 180 : DI_NODIR, deltay < -10 ? 270 : deltay > 10 ? 90 : DI_NODIR];

  // Try the direct route.
  if (d[1] !== DI_NODIR && d[2] !== DI_NODIR) {
    const tdir = d[1] === 0 ? (d[2] === 90 ? 45 : 315) : d[2] === 90 ? 135 : 215;
    if (tdir !== turnaround && SV_StepDirection(actor, tdir, dist, false, sys)) return true;
  }

  // Try other directions.
  const v321 = sys.ruleset === 'v321';
  const swapOther = v321
    ? ((sys.rng.irandomUint32() & 3) & 1) !== 0 || Math.abs(Math.trunc(deltay)) > Math.abs(Math.trunc(deltax))
    : sys.rng.irandom(2) === 0 /* brandom */ || Math.abs(deltay) > Math.abs(deltax);
  if (swapOther) {
    const t = d[1];
    d[1] = d[2];
    d[2] = t;
  }
  if (d[1] !== DI_NODIR && d[1] !== turnaround && SV_StepDirection(actor, d[1], dist, false, sys)) return true;
  if (d[2] !== DI_NODIR && d[2] !== turnaround && SV_StepDirection(actor, d[2], dist, false, sys)) return true;

  // ROGUE (not in 3.21)
  const blocked = v321 ? undefined : actor.monsterinfo.blocked;
  if (blocked && actor.inUse && actor.health > 0 && !(actor.monsterinfo.aiflags & AIFlags.TargetAnger)) {
    // If the block "succeeds", the actor will not move or turn.
    if (blocked(actor, dist, sys)) {
      actor.monsterinfo.move_block_counter = -2;
      return true;
    }
    // We couldn't step; the C switches to node navigation for a while here.
    const navBlocked = AIFlags.LostSight | AIFlags.CombatPoint | AIFlags.TargetAnger | AIFlags.Pathing | AIFlags.TempMeleeCombat;
    if (!(actor.monsterinfo.aiflags & navBlocked)) {
      actor.monsterinfo.move_block_counter = (actor.monsterinfo.move_block_counter ?? 0) + 1;
      if (actor.monsterinfo.move_block_counter > 2) {
        actor.monsterinfo.aiflags |= AIFlags.TempMeleeCombat;
        actor.monsterinfo.move_block_change_time = Math.round((sys.timeSeconds + 3) * 1000) / 1000;
        actor.monsterinfo.move_block_counter = 0;
      }
    }
  }

  // There is no direct path to the player, so pick another direction.
  if (olddir !== DI_NODIR && SV_StepDirection(actor, olddir, dist, false, sys)) return true;

  // Randomly determine the direction of the search.
  const searchUp = v321 ? (sys.rng.irandomUint32() & 1) !== 0 : sys.rng.irandom(2) === 0;
  if (searchUp) {
    // randomly determine direction of search
    for (let tdir = 0; tdir <= 315; tdir += 45)
      if (tdir !== turnaround && SV_StepDirection(actor, tdir, dist, false, sys)) return true;
  } else {
    for (let tdir = 315; tdir >= 0; tdir -= 45)
      if (tdir !== turnaround && SV_StepDirection(actor, tdir, dist, false, sys)) return true;
  }

  if (turnaround !== DI_NODIR && SV_StepDirection(actor, turnaround, dist, false, sys)) return true;

  // 3.21 m_move.c:480 keeps olddir without consuming RNG.
  actor.ideal_yaw = v321 ? olddir : sys.rng.frandomRange(0, 360); // can't move; pick a random yaw...

  // If a bridge was pulled out from underneath a monster, it may not have a valid standing
  // position at all.
  if (!M_CheckBottom(actor, sys)) SV_FixCheckBottom(actor);
  return false;
}

/** SV_CloseEnough: the boxes are within dist of each other on every axis. */
export function SV_CloseEnough(ent: Entity, goal: Entity, dist: number): boolean {
  for (const k of ['x', 'y', 'z'] as const) {
    if (goal.absmin[k] > ent.absmax[k] + dist) return false;
    if (goal.absmax[k] < ent.absmin[k] - dist) return false;
  }
  return true;
}

const boxesIntersect = (amin: Vec3, amax: Vec3, bmin: Vec3, bmax: Vec3) =>
  amin.x <= bmax.x && amax.x >= bmin.x && amin.y <= bmax.y && amax.y >= bmin.y && amin.z <= bmax.z && amax.z >= bmin.z;

/**
 * M_MoveToPath with no nav data: gi.GetPathToGoal fails with NoNavAvailable, so a request marks
 * the monster as never pathing and the call ends in the error branch (10 s wait, false).
 */
function M_MoveToPath(self: Entity, sys: EntitySystem): boolean {
  const mi = self.monsterinfo;
  const now = sys.timeSeconds;
  const enemy = self.enemy;
  if (self.flags & EntityFlags.Stationary) return false;
  if (mi.no_path_finding) return false;
  if ((mi.path_wait_time ?? 0) > now) return false;
  if (!enemy) return false;
  const cl = enemy.client as { invisible_time?: number; invisibility_fade_time?: number } | undefined;
  if (cl && (cl.invisible_time ?? 0) > now && (cl.invisibility_fade_time ?? 0) <= now) return false;
  if ((mi.attack_state ?? 0) >= AttackState.Missile) return true;

  let style = mi.combat_style ?? 0;
  if (mi.aiflags & AIFlags.TempMeleeCombat) style = 1;
  let request = false;
  if (visible(self, enemy, sys, false)) {
    if (self.flags & (EntityFlags.Swim | EntityFlags.Fly) || style === 3) return false;
    if (style === 1) {
      if (range_to(self, enemy) > 240 || Math.abs(self.origin.z - enemy.origin.z) > Math.max(self.maxs.z, -self.mins.z)) {
        request = true;
        mi.aiflags &= ~AIFlags.TempMeleeCombat;
      } else {
        mi.aiflags &= ~AIFlags.TempMeleeCombat;
        return false;
      }
    } else if (style === 2) {
      if (range_to(self, enemy) > RANGE_NEAR || Math.abs(self.origin.z - enemy.origin.z) > Math.max(self.maxs.z, -self.mins.z) * 2) request = true;
      else return false;
    }
  } else request = true;
  if (request) {
    mi.aiflags |= AIFlags.Pathing;
    mi.no_path_finding = true;
  }
  mi.path_wait_time = now + 10;
  return false;
}

/** M_MoveToGoal: steps toward goalentity, going round what is in the way. */
export function M_MoveToGoal(ent: Entity, dist: number, sys: EntitySystem): void {
  if (sys.aiMovementDisabled) {
    // mal: don't move, but still face toward target
    if (!FacingIdeal(ent, sys)) M_ChangeYaw(ent, sys);
    return;
  }
  const goal = ent.goalentity;
  if (!ent.groundentity && !(ent.flags & (EntityFlags.Fly | EntityFlags.Swim))) return;

  if (sys.ruleset === 'v321') {
    // 3.21 m_move.c M_MoveToGoal: no Paril-KEX straight-line or pathfinding shortcuts.
    if (ent.enemy && SV_CloseEnough(ent, ent.enemy, dist)) return;
    if ((sys.rng.irandomUint32() & 3) === 1 || !SV_StepDirection(ent, ent.ideal_yaw, dist, true, sys)) {
      if (ent.inUse && goal) SV_NewChaseDir(ent, goal.origin, dist, sys);
    }
    return;
  }

  if (!goal) return;

  // [Paril-KEX] try paths if we can't see the enemy
  if (!(ent.monsterinfo.aiflags & AIFlags.CombatPoint) && (ent.monsterinfo.attack_state ?? 0) < AttackState.Missile) {
    if (M_MoveToPath(ent, sys)) {
      ent.monsterinfo.path_blocked_counter = Math.max(0, (ent.monsterinfo.path_blocked_counter ?? 0) - 0.025);
      return;
    }
  }
  ent.monsterinfo.aiflags &= ~AIFlags.Pathing;

  // [Paril-KEX] in some n64 maps the corners are too high; drop them to the monster's level.
  if (
    !(goal.flags & EntityFlags.PartialGround) &&
    !(ent.flags & (EntityFlags.Fly | EntityFlags.Swim)) &&
    (goal.classname === 'path_corner' || goal.classname === 'point_combat')
  ) {
    const p = { ...goal.origin, z: ent.origin.z };
    if (boxesIntersect(ent.absmin, ent.absmax, p, p)) {
      goal.flags |= EntityFlags.PartialGround;
      if (!boxesIntersect(ent.absmin, ent.absmax, goal.origin, goal.origin)) {
        goal.origin = { ...goal.origin, z: p.z };
        sys.linkentity(goal);
      }
    }
  }

  const now = sys.timeSeconds;

  // [Paril-KEX] with a straight shot to the target, just move straight instead of sticking
  // to invisible guide lines.
  if ((ent.monsterinfo.bad_move_time ?? 0) <= now || ent.monsterinfo.aiflags & AIFlags.Charging) {
    if (!FacingIdeal(ent, sys)) {
      M_ChangeYaw(ent, sys);
      return;
    }
    const tr = sys.trace(ent.origin, null, null, goal.origin, ent, MASK_MONSTERSOLID);
    if (tr.fraction === 1 || tr.ent === goal) {
      if (SV_StepDirection(ent, vectoyaw(fnormalized(fsub(goal.origin, ent.origin))), dist, false, sys)) return;
    }
    // We didn't make a step, so don't try this for a while, unless going to a path corner.
    if (goal.classname !== 'path_corner' && goal.classname !== 'point_combat') {
      ent.monsterinfo.bad_move_time = Math.round((now + 5) * 1000) / 1000; // whole milliseconds, as id's time type
      ent.monsterinfo.aiflags &= ~AIFlags.Charging;
    }
  }

  // Bump around...
  const randomBump =
    (ent.monsterinfo.random_change_time ?? 0) <= now &&
    sys.rng.irandom(4) === 1 &&
    !(ent.monsterinfo.aiflags & AIFlags.Charging) &&
    !(ent.monsterinfo.aiflags & AIFlags.AlternateFly && ent.enemy && !(ent.monsterinfo.aiflags & AIFlags.LostSight));
  if (randomBump || !SV_StepDirection(ent, ent.ideal_yaw, dist, (ent.monsterinfo.bad_move_time ?? 0) > now, sys)) {
    if (ent.monsterinfo.aiflags & AIFlags.Blocked) {
      ent.monsterinfo.aiflags &= ~AIFlags.Blocked;
      return;
    }
    ent.monsterinfo.random_change_time = Math.round(now * 1000 + sys.rng.randomTimeRange(500, 1000)) / 1000;
    SV_NewChaseDir(ent, goal.origin, dist, sys);
    ent.monsterinfo.move_block_counter = 0;
  } else {
    ent.monsterinfo.bad_move_time = Math.round(((ent.monsterinfo.bad_move_time ?? 0) - 0.25) * 1000) / 1000;
  }
}

/** M_walkmove: one step along a yaw, if the monster is on the ground (or flies or swims). */
export function M_walkmove(ent: Entity, yaw: number, dist: number, sys: EntitySystem): boolean {
  if (sys.aiMovementDisabled) return false;
  if (!ent.groundentity && !(ent.flags & (EntityFlags.Fly | EntityFlags.Swim))) return false;
  // float: yaw * PIf * 2 / 360, then cosf(yaw) * dist
  const f = Math.fround;
  let move: Vec3;
  if (sys.ruleset === 'v321') {
    // 3.21 m_move.c: yaw*M_PI*2/360 in double, kept as a float; cos() and sin() are double, times dist, stored as float
    const rad = f(f(yaw) * Math.PI * 2 / 360);
    move = { x: f(Math.cos(rad) * f(dist)), y: f(Math.sin(rad) * f(dist)), z: 0 };
  } else {
    const rad = f(f(f(f(yaw) * f(Math.PI)) * 2) / 360);
    move = { x: f(f(Math.cos(rad)) * dist), y: f(f(Math.sin(rad)) * dist), z: 0 };
  }
  const retval = SV_movestep(ent, move, true, sys);
  ent.monsterinfo.aiflags &= ~AIFlags.Blocked;
  return retval;
}

export { AttackState };

/** ai_check_move: could the monster step dist forward? Puts it back either way. */
export function ai_check_move(self: Entity, dist: number, sys: EntitySystem): boolean {
  if (sys.aiMovementDisabled) return false;
  const f = Math.fround;
  const yaw = f(f(f(f(self.angles.y) * f(Math.PI)) * 2) / 360);
  const move = { x: f(f(Math.cos(yaw)) * dist), y: f(f(Math.sin(yaw)) * dist), z: 0 };
  const oldOrigin = { ...self.origin };
  if (!SV_movestep(self, move, false, sys)) return false;
  self.origin = oldOrigin;
  sys.linkentity(self);
  return true;
}

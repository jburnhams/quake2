/**
 * id's original 3.21 m_move.c: M_CheckBottom and SV_movestep, for `ruleset: 'v321'`. The rerelease
 * versions in m_move.ts differ in ways a barrel shows: 3.21 traces with MASK_MONSTERSOLID, which has
 * no CONTENTS_PLAYER (so a barrel is pushed into the player that pushes it, where the rerelease's
 * mask makes that a start-solid refusal), steps up with a bare trace of `stepsize` (1 for AI_NOSTEP, a
 * barrel) rather than the rerelease's two traces and 0.75 extra, and checks the bottom with
 * point traces rather than box traces. Source: .id-source/full/game/m_move.c.
 */
import { CONTENTS_MONSTER, CONTENTS_MONSTERCLIP, CONTENTS_SOLID, CONTENTS_WINDOW, MASK_WATER, type Vec3 } from '@quake2ts/shared';
import { Entity, EntityFlags } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { AIFlags } from './constants.js';

const f = Math.fround;
const STEPSIZE = 18;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

/** q_shared.h's MASK_MONSTERSOLID in 3.21: no CONTENTS_PLAYER (the port's shared constant is the rerelease's). */
export const MASK_MONSTERSOLID_321 = CONTENTS_SOLID | CONTENTS_MONSTERCLIP | CONTENTS_WINDOW | CONTENTS_MONSTER;

/** M_CheckBottom: false if any part of the bottom of the entity is off an edge that is not a staircase. */
export function M_CheckBottom321(ent: Entity, sys: EntitySystem): boolean {
  const mins = { x: f(ent.origin.x + ent.mins.x), y: f(ent.origin.y + ent.mins.y), z: f(ent.origin.z + ent.mins.z) };
  const maxs = { x: f(ent.origin.x + ent.maxs.x), y: f(ent.origin.y + ent.maxs.y), z: f(ent.origin.z + ent.maxs.z) };

  // if all of the points under the corners are solid world, don't bother with the tougher checks
  let easy = true;
  for (let x = 0; x <= 1 && easy; x++)
    for (let y = 0; y <= 1; y++) {
      const start = { x: x ? maxs.x : mins.x, y: y ? maxs.y : mins.y, z: f(mins.z - 1) };
      if (sys.pointcontents(start) !== CONTENTS_SOLID) {
        easy = false;
        break;
      }
    }
  if (easy) return true;

  // check it for real: the midpoint must be within 16 of the bottom
  const startZ = mins.z;
  const mx = f(f(mins.x + maxs.x) * 0.5);
  const my = f(f(mins.y + maxs.y) * 0.5);
  const stopZ = f(startZ - 2 * STEPSIZE);
  let trace = sys.trace({ x: mx, y: my, z: startZ }, ZERO, ZERO, { x: mx, y: my, z: stopZ }, ent, MASK_MONSTERSOLID_321);
  if (trace.fraction === 1) return false;
  const mid = trace.endpos.z;
  let bottom = mid;

  // the corners must be within 16 of the midpoint
  for (let x = 0; x <= 1; x++)
    for (let y = 0; y <= 1; y++) {
      const cx = x ? maxs.x : mins.x;
      const cy = y ? maxs.y : mins.y;
      trace = sys.trace({ x: cx, y: cy, z: startZ }, ZERO, ZERO, { x: cx, y: cy, z: stopZ }, ent, MASK_MONSTERSOLID_321);
      if (trace.fraction !== 1 && trace.endpos.z > bottom) bottom = trace.endpos.z;
      if (trace.fraction === 1 || f(mid - trace.endpos.z) > STEPSIZE) return false;
    }
  return true;
}

/** SV_movestep: the move is up a step, across, and down again; it fails (and the entity does not move) if it leaves the floor or is blocked. */
export function SV_movestep321(ent: Entity, move: Vec3, relink: boolean, sys: EntitySystem): boolean {
  const oldorg = { ...ent.origin };
  const neworg: { x: number; y: number; z: number } = { x: f(ent.origin.x + move.x), y: f(ent.origin.y + move.y), z: f(ent.origin.z + move.z) };

  // flying monsters don't step up
  if (ent.flags & (EntityFlags.Swim | EntityFlags.Fly)) {
    // try one move with vertical motion, then one without
    for (let i = 0; i < 2; i++) {
      neworg.x = f(ent.origin.x + move.x);
      neworg.y = f(ent.origin.y + move.y);
      neworg.z = f(ent.origin.z + move.z);
      if (i === 0 && ent.enemy) {
        if (!ent.goalentity) ent.goalentity = ent.enemy;
        const dz = f(ent.origin.z - ent.goalentity.origin.z);
        if (ent.goalentity.client) {
          if (dz > 40) neworg.z = f(neworg.z - 8);
          if (!(ent.flags & EntityFlags.Swim && ent.waterlevel < 2)) if (dz < 30) neworg.z = f(neworg.z + 8);
        } else if (dz > 8) neworg.z = f(neworg.z - 8);
        else if (dz > 0) neworg.z = f(neworg.z - dz);
        else if (dz < -8) neworg.z = f(neworg.z + 8);
        else neworg.z = f(neworg.z + dz);
      }
      const trace = sys.trace(ent.origin, ent.mins, ent.maxs, neworg, ent, MASK_MONSTERSOLID_321);

      // fly monsters don't enter water voluntarily
      if (ent.flags & EntityFlags.Fly && !ent.waterlevel) {
        const test = { x: trace.endpos.x, y: trace.endpos.y, z: f(f(trace.endpos.z + ent.mins.z) + 1) };
        if (sys.pointcontents(test) & MASK_WATER) return false;
      }
      // swim monsters don't exit water voluntarily
      if (ent.flags & EntityFlags.Swim && ent.waterlevel < 2) {
        const test = { x: trace.endpos.x, y: trace.endpos.y, z: f(f(trace.endpos.z + ent.mins.z) + 1) };
        if (!(sys.pointcontents(test) & MASK_WATER)) return false;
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

  // push down from a step height above the wished position
  const stepsize = ent.monsterinfo.aiflags & AIFlags.NoStep ? 1 : STEPSIZE;
  neworg.z = f(neworg.z + stepsize);
  const end = { x: neworg.x, y: neworg.y, z: f(neworg.z - stepsize * 2) };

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
  ent.groundentity = trace.ent ?? sys.world;
  ent.groundentity_linkcount = ent.groundentity.linkcount;

  // the move is ok
  if (relink) {
    sys.linkentity(ent);
    sys.touchTriggers(ent);
  }
  return true;
}

/**
 * MOVETYPE_TOSS, BOUNCE, FLY, FLYMISSILE and WALLBOUNCE: SV_PushEntity, G_Impact and
 * SV_Physics_Toss from the rerelease g_phys.cpp. Projectiles fly until they hit something,
 * run their touch (and what they hit runs its own), and set off triggers on the way; gibs and
 * grenades fall, bounce and come to rest.
 */
import {
  CONTENTS_LAVA,
  CONTENTS_PROJECTILE,
  CONTENTS_SLIME,
  MASK_WATER,
  clipVelocityVec3,
  slideClipVelocityVec3,
  vectorToAngles,
  type Vec3,
} from '@quake2ts/shared';
import { Entity, MoveType, ServerFlags, Solid } from '../entities/entity.js';
import { EntityFlags } from '../entities/enums.js';
import type { EntitySystem } from '../entities/system.js';
import type { GameTraceResult } from '../imports.js';
import { M_CatagorizePosition, M_WorldEffects } from '../ai/monsterStart.js';
import { addGravity, checkVelocity } from './step.js';
import { getClipMask } from './pusher.js';
import { fClipVelocity, fadd, flength, fscale } from '../fvec.js';

const f = Math.fround;

/** The rerelease's SlideClipVelocity, in float. */
function fSlideClipVelocity(v: Vec3, normal: Vec3, overbounce: number): Vec3 {
  const backoff = f(f(f(f(v.x * normal.x) + f(v.y * normal.y)) + f(v.z * normal.z)) * overbounce);
  const e = f(0.1);
  const clip = (x: number) => (x > -e && x < e ? 0 : x);
  return {
    x: clip(f(v.x - f(normal.x * backoff))),
    y: clip(f(v.y - f(normal.y * backoff))),
    z: clip(f(v.z - f(normal.z * backoff))),
  };
}

const WATER_NONE = 0;
const WATER_FEET = 1;

/** G_Impact: both entities' touch functions, the mover's first. */
export function G_Impact(e1: Entity, trace: GameTraceResult, sys: EntitySystem): void {
  const e2 = (trace.ent as Entity | null) ?? sys.world;
  const surf = trace.surfaceFlags ? { name: '', flags: trace.surfaceFlags, value: 0 } : null;
  if (e1.touch && (e1.solid !== Solid.Not || e1.flags & EntityFlags.AlwaysTouch)) e1.touch(e1, e2, trace.plane, surf, false, trace);
  if (e2.touch && (e2.solid !== Solid.Not || e2.flags & EntityFlags.AlwaysTouch)) e2.touch(e2, e1, trace.plane, surf, true, trace);
}

/** SV_PushEntity: move the entity by push, clipped, touching what it hits and the triggers it ends in. */
export function SV_PushEntity(ent: Entity, push: Vec3, sys: EntitySystem): GameTraceResult {
  for (;;) {
    const start = { ...ent.origin };
    const end = fadd(start, push);
    const trace = sys.trace(start, ent.mins, ent.maxs, end, ent, getClipMask(ent));
    const n = trace.plane?.normal ?? { x: 0, y: 0, z: 0 };
    ent.origin = fadd(trace.endpos, fscale(n, 0.5));
    sys.linkentity(ent);

    if (trace.fraction !== 1 || trace.startsolid) {
      G_Impact(ent, trace, sys);
      // If the pushed entity went away and the pusher is still there, move back and try again.
      const hit = trace.ent as Entity | null;
      if (hit && !hit.inUse && ent.inUse) {
        ent.origin = start;
        sys.linkentity(ent);
        continue;
      }
    }

    ent.gravity = 1;
    if (ent.inUse) sys.touchTriggers(ent);
    return trace;
  }
}

/** SV_Physics_Toss, after its SV_RunThink (the entity system runs the think). */
export function SV_Physics_Toss(ent: Entity, sys: EntitySystem, levelGravity: number): void {
  // A team slave is moved by its captain.
  if (ent.flags & EntityFlags.TeamSlave) return;

  if (ent.velocity.z > 0) ent.groundentity = null;
  if (ent.groundentity && !ent.groundentity.inUse) ent.groundentity = null;

  // On the ground: don't move.
  if (ent.groundentity && ent.gravity > 0) {
    if (ent.svflags & ServerFlags.Monster) {
      M_CatagorizePosition(ent, ent.origin, sys);
      M_WorldEffects(ent, sys);
    }
    return;
  }

  const oldOrigin = { ...ent.origin };
  checkVelocity(ent);

  // gi.frame_time_s, a float; the whole move is float, as the C
  const frametime = f(sys.frameTimeSeconds);
  if (ent.movetype !== MoveType.Fly && ent.movetype !== MoveType.FlyMissile && ent.movetype !== MoveType.WallBounce) {
    addGravity(ent, levelGravity, frametime);
  }

  ent.angles = fadd(ent.angles, fscale(ent.avelocity, frametime));

  let tries = 5;
  let timeLeft = frametime;
  while (timeLeft) {
    if (tries === 0) break;
    tries--;
    const move = fscale(ent.velocity, timeLeft);
    const trace = SV_PushEntity(ent, move, sys);
    if (!ent.inUse) return;
    if (trace.fraction === 1) break;
    const hit = (trace.ent as Entity | null) ?? sys.world;
    // [Paril-KEX] don't build up velocity if stuck: take what was hit as the ground.
    if (trace.allsolid) {
      ent.groundentity = hit;
      ent.groundentity_linkcount = hit.linkcount;
      ent.velocity = { x: 0, y: 0, z: 0 };
      ent.avelocity = { x: 0, y: 0, z: 0 };
      break;
    }

    timeLeft = f(timeLeft - f(timeLeft * trace.fraction));
    const normal = trace.plane?.normal ?? { x: 0, y: 0, z: 0 };

    if (ent.movetype === MoveType.Toss) ent.velocity = fSlideClipVelocity(ent.velocity, normal, 0.5);
    else ent.velocity = fClipVelocity(ent.velocity, normal, ent.movetype === MoveType.WallBounce ? 2 : f(1.6));

    if (ent.movetype === MoveType.WallBounce) {
      ent.angles = vectorToAngles(ent.velocity);
    } else if (normal.z > 0.7) {
      // Stop if on ground.
      const v = ent.velocity;
      const along = ent.movetype === MoveType.Toss
        ? flength(v)
        : flength({ x: f(v.x * normal.x), y: f(v.y * normal.y), z: f(v.z * normal.z) });
      if (along < 60) {
        if (!(ent.flags & EntityFlags.NoStanding) || hit.solid === Solid.Bsp) {
          ent.groundentity = hit;
          ent.groundentity_linkcount = hit.linkcount;
        }
        ent.velocity = { x: 0, y: 0, z: 0 };
        ent.avelocity = { x: 0, y: 0, z: 0 };
        break;
      }
      // Friction for tossed things (gibs and the like).
      if (ent.movetype === MoveType.Toss) {
        ent.velocity = fscale(ent.velocity, 0.75);
        ent.avelocity = fscale(ent.avelocity, 0.75);
      }
    }

    // Only toss slides more than once.
    if (ent.movetype !== MoveType.Toss) break;
  }

  // Water transitions.
  const wasInWater = (ent.watertype & MASK_WATER) !== 0;
  ent.watertype = sys.pointcontents(ent.origin);
  const isInWater = (ent.watertype & MASK_WATER) !== 0;
  ent.waterlevel = isInWater ? WATER_FEET : WATER_NONE;

  if (ent.svflags & ServerFlags.Monster) {
    M_CatagorizePosition(ent, ent.origin, sys);
    M_WorldEffects(ent, sys);
  } else if (wasInWater !== isInWater) {
    // at the point it went in, or where it came out, on the world's channel
    sys.positionedSound(isInWater ? oldOrigin : ent.origin, sys.world, 0, 'misc/h2ohit1.wav', 1, 1, 0);
  }

  // A key dropped into slime or lava is thrown back out, so the level can't be lost.
  if (isInWater && ent.watertype & (CONTENTS_SLIME | CONTENTS_LAVA) && ent.item?.startsWith('key_') && ent.spawnflags & 0x00010000) {
    ent.velocity = { x: sys.rng.crandomOpen() * 300, y: sys.rng.crandomOpen() * 300, z: 300 + sys.rng.crandomOpen() * 300 };
  }

  for (let slave = ent.teamchain; slave; slave = slave.teamchain) {
    slave.origin = { ...ent.origin };
    sys.linkentity(slave);
  }
}

/**
 * G_TouchProjectiles (rerelease g_utils.cpp): a player's move passes through projectiles, so
 * after it the game sweeps the player's box from where it was and touches each one it meets.
 */
export function G_TouchProjectiles(ent: Entity, previousOrigin: Vec3, sys: EntitySystem): void {
  const skipped: { projectile: Entity; spawnCount: number }[] = [];
  for (;;) {
    const tr = sys.trace(previousOrigin, ent.mins, ent.maxs, ent.origin, ent, (ent.clipmask | CONTENTS_PROJECTILE) | 0);
    if (tr.fraction === 1) break;
    const hit = tr.ent as Entity | null;
    if (!hit || !(hit.svflags & ServerFlags.Projectile)) break;

    // always skip this projectile since certain conditions may cause the projectile
    // to not disappear immediately
    hit.svflags &= ~ServerFlags.Projectile;
    skipped.push({ projectile: hit, spawnCount: hit.spawn_count });

    // if we're both players and it's coop, allow the projectile to "pass" through
    if (ent.client && hit.owner?.client && sys.coop) continue;

    G_Impact(ent, tr, sys);
  }

  for (const skip of skipped) {
    if (skip.projectile.inUse && skip.projectile.spawn_count === skip.spawnCount) skip.projectile.svflags |= ServerFlags.Projectile;
  }
}

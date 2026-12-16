/**
 * MOVETYPE_STEP: monsters and objects that rest on the ground, ported from the rerelease
 * g_phys.cpp (SV_CheckVelocity, SV_FlyMove, SV_AddGravity, SV_AddRotationalFriction,
 * SV_Physics_Step). Monsters freefall when they have no ground entity; otherwise their
 * movement is done in discrete steps by the AI (M_MoveStep), and this only applies friction,
 * keeps them on the ground and runs their think.
 */
import { SV_Physics_Step321 } from './step321.js';
import { type Vec3 } from '@quake2ts/shared';
import type { GameTraceResult } from '../imports.js';
import { Entity, EntityFlags, ServerFlags } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { AIFlags } from '../ai/constants.js';
import { M_CatagorizePosition, M_CheckGround, M_WorldEffects } from '../ai/monsterStart.js';
import { getClipMask } from './pusher.js';
import { G_Impact, G_TouchProjectiles } from './toss.js';

/** EV_FOOTSTEP: a monster that falls and lands. */
const EV_FOOTSTEP = 2;

const SV_MAXVELOCITY = 2000;
const SV_STOPSPEED = 100;
const SV_FRICTION = 6;
const SV_WATERFRICTION = 1;
const STOP_EPSILON_OVERCLIP = 1.01;
const WATER_WAIST = 2;
const WATER_UNDER = 3;

const isZero = (v: Vec3) => !v.x && !v.y && !v.z;

/** SV_CheckVelocity: bound velocity to sv_maxvelocity. */
export function checkVelocity(ent: Entity): void {
  const v = ent.velocity;
  const speed = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  if (speed > SV_MAXVELOCITY) {
    const s = SV_MAXVELOCITY / speed;
    ent.velocity = { x: v.x * s, y: v.y * s, z: v.z * s };
  }
}

const F = Math.fround;
type V3 = { x: number; y: number; z: number };
const fdot3 = (a: V3, b: V3) => F(F(F(a.x * b.x) + F(a.y * b.y)) + F(a.z * b.z));
/** PM_ClipVelocity */
function pmClipVelocity(v: V3, normal: V3, overbounce: number): V3 {
  const backoff = F(fdot3(v, normal) * F(overbounce)); // 1.01f, not the double 1.01
  const c = (x: number) => (x > -0.1 && x < 0.1 ? 0 : x);
  return { x: c(F(v.x - F(normal.x * backoff))), y: c(F(v.y - F(normal.y * backoff))), z: c(F(v.z - F(normal.z * backoff))) };
}
/** MAXTOUCH */
const MAX_TOUCH = 32;
const MAX_CLIP_PLANES = 5;

/**
 * PM_StepSlideMove_Generic (p_move.cpp) as SV_FlyMove calls it, in float as the C: up to four
 * bumps, sliding along each plane hit and along the crease of two. The C's nudge for a plane it
 * already has moves the last player move's origin (a global), not this one, so it does nothing
 * here. Returns the traces that hit something, once per entity.
 */
function stepSlideMoveGeneric(ent: Entity, time: number, mask: number, sys: EntitySystem): GameTraceResult[] {
  const touch: GameTraceResult[] = [];
  const record = (tr: GameTraceResult) => {
    if (touch.length === MAX_TOUCH) return;
    const e = tr.ent ?? sys.world;
    for (const t of touch) if ((t.ent ?? sys.world) === e) return;
    touch.push(tr);
  };
  let origin: V3 = { ...ent.origin };
  let vel: V3 = { ...ent.velocity };
  const primal: V3 = { ...vel };
  const planes: V3[] = [];
  let timeLeft = F(time);

  for (let bump = 0; bump < 4; bump++) {
    const end = { x: F(origin.x + F(timeLeft * vel.x)), y: F(origin.y + F(timeLeft * vel.y)), z: F(origin.z + F(timeLeft * vel.z)) };
    const tr = sys.trace(origin, ent.mins, ent.maxs, end, ent, mask);

    if (tr.allsolid) {
      vel = { ...vel, z: 0 }; // don't build up falling damage
      record(tr);
      break;
    }

    if (tr.fraction > 0) {
      origin = { ...tr.endpos };
      planes.length = 0;
    }

    if (tr.fraction === 1) break;

    record(tr);
    timeLeft = F(timeLeft - F(timeLeft * tr.fraction));

    if (planes.length >= MAX_CLIP_PLANES) {
      vel = { x: 0, y: 0, z: 0 };
      break;
    }

    const normal = tr.plane?.normal ?? { x: 0, y: 0, z: 0 };
    let i: number;
    for (i = 0; i < planes.length; i++) if (fdot3(normal, planes[i]!) > 0.99) break;
    if (i < planes.length) continue;

    planes.push({ ...normal });

    let j = 0;
    for (i = 0; i < planes.length; i++) {
      vel = pmClipVelocity(vel, planes[i]!, 1.01);
      for (j = 0; j < planes.length; j++) if (j !== i && fdot3(vel, planes[j]!) < 0) break;
      if (j === planes.length) break;
    }

    if (i === planes.length) {
      // go along the crease
      if (planes.length !== 2) {
        vel = { x: 0, y: 0, z: 0 };
        break;
      }
      const a = planes[0]!;
      const b = planes[1]!;
      const dir = { x: F(F(a.y * b.z) - F(a.z * b.y)), y: F(F(a.z * b.x) - F(a.x * b.z)), z: F(F(a.x * b.y) - F(a.y * b.x)) };
      const d = fdot3(dir, vel);
      vel = { x: F(dir.x * d), y: F(dir.y * d), z: F(dir.z * d) };
    }

    if (fdot3(vel, primal) <= 0) {
      vel = { x: 0, y: 0, z: 0 };
      break;
    }
  }

  ent.origin = origin;
  ent.velocity = vel;
  return touch;
}

/** SV_FlyMove: the basic solid body movement clip that slides along multiple planes. */
export function flyMove(ent: Entity, time: number, mask: number, sys: EntitySystem): void {
  ent.groundentity = null;

  for (const tr of stepSlideMoveGeneric(ent, time, mask, sys)) {
    const other = (tr.ent as Entity | null) ?? sys.world;
    if ((tr.plane?.normal.z ?? 0) > F(0.7)) {
      ent.groundentity = other;
      ent.groundentity_linkcount = other.linkcount;
    }
    // run the impact function
    G_Impact(ent, tr, sys);
    // impact func requested velocity kill
    if (ent.flags & EntityFlags.KillVelocity) {
      ent.flags &= ~EntityFlags.KillVelocity;
      ent.velocity = { x: 0, y: 0, z: 0 };
    }
  }
}

/** SV_AddGravity */
export function addGravity(ent: Entity, levelGravity: number, frametime: number): void {
  // float, as the C: velocity += gravityVector * (gravity * level.gravity * frame_time_s)
  const f = Math.fround;
  const s = f(f(f(ent.gravity) * f(levelGravity)) * f(frametime));
  ent.velocity = {
    x: f(ent.velocity.x + f(ent.gravityVector.x * s)),
    y: f(ent.velocity.y + f(ent.gravityVector.y * s)),
    z: f(ent.velocity.z + f(ent.gravityVector.z * s)),
  };
}

/** SV_AddRotationalFriction */
function addRotationalFriction(ent: Entity, frametime: number): void {
  const ft = F(frametime);
  ent.angles = {
    x: F(ent.angles.x + F(ent.avelocity.x * ft)),
    y: F(ent.angles.y + F(ent.avelocity.y * ft)),
    z: F(ent.angles.z + F(ent.avelocity.z * ft)),
  };
  const adjustment = F(F(ft * SV_STOPSPEED) * SV_FRICTION);
  const damp = (v: number) => (v > 0 ? Math.max(0, F(v - adjustment)) : Math.min(0, F(v + adjustment)));
  ent.avelocity = { x: damp(ent.avelocity.x), y: damp(ent.avelocity.y), z: damp(ent.avelocity.z) };
}

/** Scales one axis of speed down by friction, as SV_Physics_Step does for each case. */
function damped(speed: number, frametime: number, friction: number): number {
  // float, as the C: speed - frame_time_s * control * friction, over speed
  const control = speed < SV_STOPSPEED ? SV_STOPSPEED : speed;
  const newspeed = Math.max(0, F(speed - F(F(F(frametime) * control) * friction)));
  return F(newspeed / speed);
}

/** SV_Physics_Step */
export function physicsStep(ent: Entity, sys: EntitySystem, levelGravity: number): void {
  if (sys.ruleset === 'v321') return SV_Physics_Step321(ent, sys, levelGravity);
  const frametime = sys.frameTimeSeconds;
  const mask = getClipMask(ent);

  // Airborne monsters should always check for ground.
  if (!ent.groundentity) M_CheckGround(ent, mask, sys);

  const wasonground = !!ent.groundentity;

  checkVelocity(ent);

  if (!isZero(ent.avelocity)) addRotationalFriction(ent, frametime);

  if (Number.isNaN(ent.velocity.x) || Number.isNaN(ent.velocity.y) || Number.isNaN(ent.velocity.z))
    ent.velocity = { x: 0, y: 0, z: 0 };

  // Add gravity except for flying monsters and swimming monsters who are in the water.
  let hitsound = false;
  if (!wasonground && !(ent.flags & EntityFlags.Fly) && !(ent.flags & EntityFlags.Swim && ent.waterlevel > WATER_WAIST)) {
    if (ent.velocity.z < Math.fround(levelGravity * Math.fround(-0.1))) hitsound = true;
    if (ent.waterlevel !== WATER_UNDER) addGravity(ent, levelGravity, frametime);
  }

  const alternateFly = (ent.monsterinfo?.aiflags ?? 0) & AIFlags.AlternateFly;

  // Friction for flying monsters that have been given vertical velocity.
  if (ent.flags & EntityFlags.Fly && ent.velocity.z !== 0 && !alternateFly) {
    ent.velocity = { ...ent.velocity, z: F(ent.velocity.z * damped(Math.abs(ent.velocity.z), frametime, SV_FRICTION / 3)) };
  }

  // Friction for swimming monsters that have been given vertical velocity.
  if (ent.flags & EntityFlags.Swim && ent.velocity.z !== 0 && !alternateFly) {
    const f = SV_WATERFRICTION * ent.waterlevel;
    ent.velocity = { ...ent.velocity, z: F(ent.velocity.z * damped(Math.abs(ent.velocity.z), frametime, f)) };
  }

  if (!isZero(ent.velocity)) {
    // Apply friction.
    if ((wasonground || ent.flags & (EntityFlags.Swim | EntityFlags.Fly)) && !alternateFly) {
      const v = ent.velocity;
      const speed = F(Math.sqrt(F(F(v.x * v.x) + F(v.y * v.y))));
      if (speed) {
        // Paril: lower friction for dead monsters
        const friction = ent.deadflag ? SV_FRICTION * 0.5 : SV_FRICTION;
        const s = damped(speed, frametime, friction);
        ent.velocity = { x: F(v.x * s), y: F(v.y * s), z: v.z };
      }
    }

    const oldOrigin = { ...ent.origin };
    flyMove(ent, F(frametime), mask, sys);
    G_TouchProjectiles(ent, oldOrigin, sys);
    M_CheckGround(ent, mask, sys);
    sys.linkentity(ent);

    // PGM: reset this every time they move; G_TouchTriggers sets it back if appropriate.
    ent.gravity = 1;

    sys.touchTriggers(ent);
    if (!ent.inUse) return;

    if (ent.groundentity && !wasonground && hitsound) ent.event = EV_FOOTSTEP;
  }

  if (!ent.inUse) return;

  if (ent.svflags & ServerFlags.Monster) {
    M_CatagorizePosition(ent, ent.origin, sys);
    M_WorldEffects(ent, sys);
    // [Paril-KEX] last minute hack to fix Stalker upside down gravity
    if (wasonground !== !!ent.groundentity) ent.monsterinfo.physics_change?.(ent, sys);
  }

  // Regular thinking.
  sys.runThink(ent);
}

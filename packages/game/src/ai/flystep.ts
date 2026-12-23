/**
 * [Paril-KEX] The rerelease's alternate flying (m_move.cpp G_IdealHoverPosition and
 * SV_alternate_flystep): an AI_ALTERNATE_FLY monster steers its velocity toward a point hovering
 * around its enemy, turning and speeding up by its fly_* parameters, and leaves the moving to
 * its physics. Every float and random draw is the C's.
 */
import { CONTENTS_MONSTERCLIP, CONTENTS_WATER, MASK_SOLID, type Vec3 } from '@quake2ts/shared';
import { EntityFlags, type Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { fAngleVectors, fadd, fdot, flength, fscale, fsub, fvectoangles } from '../fvec.js';
import { AIFlags } from './constants.js';
import { visible } from './g_ai.js';
import { vectoyaw } from './m_move.js';

const f = Math.fround;
const WATER_UNDER = 3;
const MASK = MASK_SOLID | CONTENTS_MONSTERCLIP;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

/** vec3_t's operator bool: any part not zero. */
const nonzero = (v: Vec3) => !!(v.x || v.y || v.z);

/** normalized(len): the unit vector and the float length. */
function normalizedLen(v: Vec3): { dir: Vec3; len: number } {
  const len = flength(v);
  return { dir: len ? fscale(v, f(1 / len)) : { ...v }, len };
}

/** q_vec3.h slerp, in float with the double acos and sins. */
export function slerp(from: Vec3, to: Vec3, t: number): Vec3 {
  const dot = fdot(from, to);
  let a: number;
  let b: number;
  if (Math.abs(dot) > f(0.9995)) {
    a = f(1 - t);
    b = t;
  } else {
    const ang = f(Math.acos(dot));
    const sinOmega = f(Math.sin(ang));
    const sinA = f(Math.sin(f(f(1 - t) * ang)));
    const sinB = f(Math.sin(f(t * ang)));
    a = f(sinA / sinOmega);
    b = f(sinB / sinOmega);
  }
  return fadd(fscale(from, a), fscale(to, b));
}

/** q_std.h LerpAngle */
function LerpAngle(a2: number, a1: number, frac: number): number {
  if (f(a1 - a2) > 180) a1 = f(a1 - 360);
  if (f(a1 - a2) < -180) a1 = f(a1 + 360);
  return f(a2 + f(frac * f(a1 - a2)));
}

/** G_IdealHoverPosition: a random point around the enemy (a half sphere above it for buzzards). */
export function G_IdealHoverPosition(ent: Entity, sys: EntitySystem): Vec3 {
  const mi = ent.monsterinfo;
  if ((!ent.enemy && !(mi.aiflags & AIFlags.Medic)) || mi.aiflags & (AIFlags.CombatPoint | AIFlags.SoundTarget | AIFlags.HintPath | AIFlags.Pathing)) {
    return { x: 0, y: 0, z: 0 }; // go right for the center
  }

  // pick random direction
  const theta = sys.rng.frandomMax(f(2 * f(Math.PI)));
  let phi: number;
  // buzzards pick half sphere
  if (mi.fly_above) phi = f(Math.acos(f(f(0.7) + sys.rng.frandomMax(f(0.3)))));
  else if (mi.fly_buzzard || mi.aiflags & AIFlags.Medic) phi = f(Math.acos(sys.rng.frandom()));
  // non-buzzards pick a level around the center
  else phi = f(Math.acos(f(sys.rng.crandom() * f(0.06))));

  const d = {
    x: f(Math.sin(phi) * Math.cos(theta)),
    y: f(Math.sin(phi) * Math.sin(theta)),
    z: f(Math.cos(phi)),
  };
  return fscale(d, sys.rng.frandomRange(mi.fly_min_distance ?? 0, mi.fly_max_distance ?? 0));
}

function testvisposition(start: Vec3, end: Vec3, starta: Vec3, startb: Vec3, ent: Entity, sys: EntitySystem): boolean {
  if (sys.trace(start, null, null, end, ent, MASK).fraction === 1) {
    if (sys.trace(starta, ent.mins, ent.maxs, startb, ent, MASK).fraction === 1) return true;
  }
  return false;
}

/** SV_alternate_flystep: steer the velocity; the move itself is the physics'. */
export function SV_alternate_flystep(ent: Entity, sys: EntitySystem): boolean {
  const mi = ent.monsterinfo;
  // swimming monsters just follow their velocity in the air
  if (ent.flags & EntityFlags.Swim && ent.waterlevel < WATER_UNDER) return true;

  if ((mi.fly_position_time ?? 0) <= sys.timeSeconds || (ent.enemy && mi.fly_pinned && !visible(ent, ent.enemy, sys))) {
    mi.fly_pinned = false;
    mi.fly_position_time = Math.round(sys.timeSeconds * 1000 + sys.rng.randomTimeRange(3000, 10000)) / 1000;
    mi.fly_ideal_position = G_IdealHoverPosition(ent, sys);
  }

  let towards_origin: Vec3;
  let towards_velocity: Vec3 = ZERO;

  const { dir, len } = normalizedLen(ent.velocity);
  let current_speed = len;
  const accelBase = f(mi.fly_acceleration ?? 0);
  const flySpeed = f(mi.fly_speed ?? 0);

  if (mi.aiflags & AIFlags.Pathing && mi.nav_path) {
    towards_origin = mi.nav_path.firstMovePoint;
  } else if (ent.enemy && !(mi.aiflags & (AIFlags.CombatPoint | AIFlags.SoundTarget | AIFlags.LostSight))) {
    towards_origin = ent.enemy.origin;
    towards_velocity = ent.enemy.velocity;
  } else if (ent.goalentity) {
    towards_origin = ent.goalentity.origin;
  } else {
    // what we're going towards probably died or something: change speed
    if (current_speed) {
      if (current_speed > 0) current_speed = Math.max(0, f(current_speed - accelBase));
      else if (current_speed < 0) current_speed = Math.min(0, f(current_speed + accelBase));
      ent.velocity = fscale(dir, current_speed);
    }
    return true;
  }

  const ideal = mi.fly_ideal_position ?? ZERO;
  let wanted_pos: Vec3;
  if (mi.fly_pinned) wanted_pos = ideal;
  else if (mi.aiflags & (AIFlags.Pathing | AIFlags.CombatPoint | AIFlags.SoundTarget | AIFlags.LostSight)) wanted_pos = towards_origin;
  else wanted_pos = fadd(fadd(towards_origin, fscale(towards_velocity, f(0.25))), ideal);

  // find a place we can fit in from here
  let tr = sys.trace(towards_origin, { x: -8, y: -8, z: -8 }, { x: 8, y: 8, z: 8 }, wanted_pos, ent, MASK);
  if (!tr.allsolid) wanted_pos = { ...tr.endpos };

  let dest_diff = fsub(wanted_pos, ent.origin);
  if (dest_diff.z > ent.mins.z && dest_diff.z < ent.maxs.z) dest_diff = { ...dest_diff, z: 0 };
  const w = normalizedLen(dest_diff);
  let wanted_dir = w.dir;
  const dist_to_wanted = w.len;

  if (!(mi.aiflags & AIFlags.ManualSteering)) ent.ideal_yaw = vectoyaw(normalizedLen(fsub(towards_origin, ent.origin)).dir);

  // check if we're blocked from moving this way from where we are
  tr = sys.trace(ent.origin, ent.mins, ent.maxs, fadd(ent.origin, fscale(wanted_dir, accelBase)), ent, MASK);

  const { forward: aim_fwd, right: aim_rgt, up: aim_up } = fAngleVectors({ x: 0, y: ent.angles.y, z: 0 });

  // it's a fairly close block, so we may want to shift more dramatically
  if (tr.fraction < f(0.25)) {
    const o = ent.origin;
    const bottom_visible = testvisposition(fadd(o, { x: 0, y: 0, z: ent.mins.z }), wanted_pos, o,
      fadd(o, { x: 0, y: 0, z: f(ent.mins.z - accelBase) }), ent, sys);
    const top_visible = testvisposition(fadd(o, { x: 0, y: 0, z: ent.maxs.z }), wanted_pos, o,
      fadd(o, { x: 0, y: 0, z: f(ent.maxs.z + accelBase) }), ent, sys);

    // top & bottom are same, so we need to try right/left
    if (bottom_visible === top_visible) {
      const scaled = (a: Vec3, b: Vec3) => ({ x: f(a.x * b.x), y: f(a.y * b.y), z: f(a.z * b.z) });
      const front = fadd(o, scaled(aim_fwd, ent.maxs));
      const left_visible = sys.trace(fsub(front, scaled(aim_rgt, ent.maxs)), null, null, wanted_pos, ent, MASK).fraction === 1;
      const right_visible = sys.trace(fadd(front, scaled(aim_rgt, ent.maxs)), null, null, wanted_pos, ent, MASK).fraction === 1;
      if (left_visible !== right_visible) {
        if (right_visible) wanted_dir = fadd(wanted_dir, aim_rgt);
        else wanted_dir = fsub(wanted_dir, aim_rgt);
      } else {
        // we're probably stuck, push us directly away
        wanted_dir = { ...(tr.plane?.normal ?? ZERO) };
      }
    } else if (top_visible) {
      wanted_dir = fadd(wanted_dir, aim_up);
    } else {
      wanted_dir = fsub(wanted_dir, aim_up);
    }
    wanted_dir = normalizedLen(wanted_dir).dir;
  }

  // the closer we are to zero, the more we can change dir. if we're pushed past our max speed we shouldn't turn at all.
  let turn_factor: number;
  if (((mi.fly_thrusters && !mi.fly_pinned) || mi.aiflags & (AIFlags.Pathing | AIFlags.CombatPoint | AIFlags.LostSight)) && fdot(dir, wanted_dir) > 0) {
    turn_factor = f(0.45);
  } else {
    turn_factor = Math.min(1, f(f(0.84) + f(f(0.08) * f(current_speed / flySpeed))));
  }

  let final_dir = nonzero(dir) ? dir : wanted_dir;

  // swimming monsters don't exit water voluntarily, and flying monsters don't enter water voluntarily (but will try to leave it)
  let bad_movement_direction = false;
  if (ent.flags & EntityFlags.Swim) {
    bad_movement_direction = !(sys.pointcontents(fadd(ent.origin, fscale(wanted_dir, current_speed))) & CONTENTS_WATER);
  } else if (ent.flags & EntityFlags.Fly && ent.waterlevel < WATER_UNDER) {
    bad_movement_direction = !!(sys.pointcontents(fadd(ent.origin, fscale(wanted_dir, current_speed))) & CONTENTS_WATER);
  }

  if (bad_movement_direction) {
    if ((mi.fly_recovery_time ?? 0) < sys.timeSeconds) {
      const x = sys.rng.crandom();
      const y = sys.rng.crandom();
      const z = sys.rng.crandom();
      mi.fly_recovery_dir = normalizedLen({ x, y, z }).dir;
      mi.fly_recovery_time = Math.round((sys.timeSeconds + 1) * 1000) / 1000;
    }
    wanted_dir = mi.fly_recovery_dir ?? ZERO;
  }

  if (nonzero(dir) && turn_factor > 0) final_dir = normalizedLen(slerp(dir, wanted_dir, f(1 - turn_factor))).dir;

  // the closer we are to the wanted position, we want to slow down so we don't fly past it.
  let speed_factor: number;
  if (!ent.enemy || (mi.fly_thrusters && !mi.fly_pinned) || mi.aiflags & (AIFlags.Pathing | AIFlags.CombatPoint | AIFlags.LostSight)) speed_factor = 1;
  else if (fdot(aim_fwd, wanted_dir) < -0.25 && nonzero(dir)) speed_factor = 0;
  else speed_factor = Math.min(1, f(dist_to_wanted / flySpeed));

  if (bad_movement_direction) speed_factor = -speed_factor;

  let accel = accelBase;
  // if we're flying away from our destination, apply reverse thrusters
  if (fdot(final_dir, wanted_dir) < f(0.25)) accel = f(accel * 2);

  let wanted_speed = f(flySpeed * speed_factor);
  if (mi.aiflags & AIFlags.ManualSteering) wanted_speed = 0;

  // change speed
  if (current_speed > wanted_speed) current_speed = Math.max(wanted_speed, f(current_speed - accel));
  else if (current_speed < wanted_speed) current_speed = Math.min(wanted_speed, f(current_speed + accel));

  // commit
  ent.velocity = fscale(final_dir, current_speed);

  // for buzzards, set their pitch
  if (ent.enemy && (mi.fly_buzzard || mi.aiflags & AIFlags.Medic)) {
    const d = fvectoangles(normalizedLen(fsub(ent.origin, towards_origin)).dir);
    ent.angles = { ...ent.angles, x: LerpAngle(ent.angles.x, -d.x, f(f(sys.frameTimeSeconds) * 4)) };
  } else {
    ent.angles = { ...ent.angles, x: 0 };
  }
  return true;
}

/**
 * Support routines for movers, ported from the rerelease g_func.cpp: Move_Calc moves an
 * entity's origin to a point by setting its velocity for whole frames (the pusher physics
 * does the moving), with the rerelease's 40 Hz acceleration curve; AngleMove_Calc does the
 * same for angles. Doors, plats, buttons and trains are built on these.
 */
import { bound } from '../save/saveable.js';
import type { Vec3 } from '@quake2ts/shared';
import { fadd, flength, fnormalized, fscale, fsub } from '../fvec.js';
import { Entity, EntityFlags, type MoveInfo } from './entity.js';
import type { EntitySystem } from './system.js';

export const STATE_TOP = 0;
export const STATE_BOTTOM = 1;
export const STATE_UP = 2;
export const STATE_DOWN = 3;

// The C works in 32-bit floats, so this does too (a door 2.5 units a tick moves 2.49999976).
const f = Math.fround;
const add = fadd;
const sub = fsub;
const scale = fscale;
const length = flength;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

export function moveinfo(ent: Entity): MoveInfo {
  if (!ent.moveinfo) ent.moveinfo = {};
  return ent.moveinfo;
}

/** gi.frame_time_s, a float. */
const frameTime = (sys: EntitySystem) => f(sys.frameTimeSeconds || 0.025);
/** FRAME_TIME_S, for times (the game's clock is whole milliseconds). */
const tickTime = (sys: EntitySystem) => sys.frameTimeSeconds || 0.025;
/** level.time + FRAME_TIME_S * frames. */
const afterFrames = (sys: EntitySystem, frames: number) => Math.round(sys.timeSeconds * 1000 + Math.round(tickTime(sys) * 1000) * frames) / 1000;

function moveDone(ent: Entity): void {
  ent.velocity = { ...ZERO };
  ent.moveinfo?.endfunc?.(ent);
}

function moveFinal(ent: Entity, sys: EntitySystem): void {
  const mi = moveinfo(ent);
  if (mi.remaining_distance === 0) {
    moveDone(ent);
    return;
  }
  // [Paril-KEX] use exact remaining distance (3.21: dir * remaining_distance / FRAMETIME)
  ent.velocity =
    sys.ruleset === 'v321'
      ? scale(mi.dir!, f(f(mi.remaining_distance ?? 0) / frameTime(sys)))
      : scale(sub(mi.dest!, ent.origin), f(1 / frameTime(sys)));
  ent.think = moveDoneThink(sys);
  ent.nextthink = sys.timeSeconds + tickTime(sys);
}

function moveBegin(ent: Entity, sys: EntitySystem): void {
  const mi = moveinfo(ent);
  const ft = frameTime(sys);
  const speed = mi.speed ?? 0;
  const remaining = mi.remaining_distance ?? 0;
  if (f(speed * ft) >= remaining) {
    moveFinal(ent, sys);
    return;
  }
  ent.velocity = scale(mi.dir!, speed);
  const frames = Math.floor(f(f(remaining / speed) / ft));
  mi.remaining_distance = f(remaining - f(f(frames * speed) * ft));
  ent.nextthink = afterFrames(sys, frames);
  ent.think = moveFinalThink(sys);
}

/** The entity G_RunFrame is running now is this mover's team captain. */
function isCurrent(ent: Entity, sys: EntitySystem): boolean {
  return sys.currentEntity === (ent.flags & EntityFlags.TeamSlave ? ent.teammaster : ent);
}

function accelerationDistance(target: number, rate: number): number {
  return f(f(target * f(f(target / rate) + 1)) / 2);
}

/** plat_CalcAcceleratedMove */
export function calcAcceleratedMove(mi: MoveInfo): void {
  const speed = mi.speed ?? 0;
  const accel = mi.accel ?? 0;
  const decel = mi.decel ?? 0;
  const remaining = mi.remaining_distance ?? 0;
  if (remaining < accel) {
    mi.move_speed = speed;
    mi.current_speed = remaining;
    return;
  }
  const accelDist = accelerationDistance(speed, accel);
  let decelDist = accelerationDistance(speed, decel);
  if (f(f(remaining - accelDist) - decelDist) < 0) {
    const k = f(f(accel + decel) / f(accel * decel));
    mi.move_speed = mi.current_speed = f(f(-2 + f(Math.sqrt(f(4 - f(f(4 * k) * f(-2 * remaining)))))) / f(2 * k));
    decelDist = accelerationDistance(mi.move_speed, decel);
  } else {
    mi.move_speed = speed;
  }
  mi.decel_distance = decelDist;
}

/** plat_Accelerate */
export function accelerate(mi: MoveInfo): void {
  const remaining = mi.remaining_distance ?? 0;
  const decelDistance = mi.decel_distance ?? 0;
  const decel = mi.decel ?? 0;
  const moveSpeed = mi.move_speed ?? 0;
  let current = mi.current_speed ?? 0;

  // Decelerating?
  if (remaining <= decelDistance) {
    if (remaining < decelDistance) {
      if (mi.next_speed) {
        mi.current_speed = mi.next_speed;
        mi.next_speed = 0;
        return;
      }
      if (current > decel) {
        current = f(current - decel);
        // [Paril-KEX] fix platforms in xdm6, etc
        if (Math.abs(current) < f(0.01)) current = f(remaining + 1);
        mi.current_speed = current;
      }
    }
    return;
  }

  // At full speed and due to start slowing during this move?
  if (current === moveSpeed && f(remaining - current) < decelDistance) {
    const p1 = f(remaining - decelDistance);
    const p2 = f(moveSpeed * f(1 - f(p1 / moveSpeed)));
    const distance = f(p1 + p2);
    mi.current_speed = moveSpeed;
    mi.next_speed = f(moveSpeed - f(decel * f(p2 / distance)));
    return;
  }

  // Accelerating?
  const speed = mi.speed ?? 0;
  if (current < speed) {
    const oldSpeed = current;
    current = f(current + (mi.accel ?? 0));
    if (current > speed) current = speed;
    mi.current_speed = current;

    // Accelerating through the whole move?
    if (f(remaining - current) >= decelDistance) return;

    // This move speeds up to move_speed and crosses decel_distance: average the two parts.
    const p1 = f(remaining - decelDistance);
    const p1Speed = f(f(oldSpeed + moveSpeed) / 2);
    const p2 = f(moveSpeed * f(1 - f(p1 / p1Speed)));
    const distance = f(p1 + p2);
    mi.current_speed = f(f(p1Speed * f(p1 / distance)) + f(moveSpeed * f(p2 / distance)));
    mi.next_speed = f(moveSpeed - f(decel * f(p2 / distance)));
  }
  // Otherwise at constant velocity.
}

/** 3.21 plat_CalcAcceleratedMove */
function calcAcceleratedMove321(mi: MoveInfo): void {
  const speed = mi.speed ?? 0;
  const accel = mi.accel ?? 0;
  const decel = mi.decel ?? 0;
  const remaining = mi.remaining_distance ?? 0;
  mi.move_speed = speed;
  if (remaining < accel) {
    mi.current_speed = remaining;
    return;
  }
  const accelDist = accelerationDistance(speed, accel);
  let decelDist = accelerationDistance(speed, decel);
  if (f(f(remaining - accelDist) - decelDist) < 0) {
    const k = f(f(accel + decel) / f(accel * decel));
    // sqrt() is double in C: one rounding, at the assignment
    mi.move_speed = f((-2 + Math.sqrt(f(4 - f(f(4 * k) * f(-2 * remaining))))) / f(2 * k));
    decelDist = accelerationDistance(mi.move_speed, decel);
  }
  mi.decel_distance = decelDist;
}

/** 3.21 plat_Accelerate */
function accelerate321(mi: MoveInfo): void {
  const remaining = mi.remaining_distance ?? 0;
  const decelDistance = mi.decel_distance ?? 0;
  const decel = mi.decel ?? 0;
  const moveSpeed = mi.move_speed ?? 0;
  const current = mi.current_speed ?? 0;
  if (remaining <= decelDistance) {
    if (remaining < decelDistance) {
      if (mi.next_speed) {
        mi.current_speed = mi.next_speed;
        mi.next_speed = 0;
        return;
      }
      if (current > decel) mi.current_speed = f(current - decel);
    }
    return;
  }
  if (current === moveSpeed && f(remaining - current) < decelDistance) {
    const p1 = f(remaining - decelDistance);
    // 1.0 is a double constant in C
    const p2 = f(moveSpeed * (1 - f(p1 / moveSpeed)));
    const distance = f(p1 + p2);
    mi.current_speed = moveSpeed;
    mi.next_speed = f(moveSpeed - f(decel * f(p2 / distance)));
    return;
  }
  const speed = mi.speed ?? 0;
  if (current < speed) {
    const oldSpeed = current;
    let cur = f(current + (mi.accel ?? 0));
    if (cur > speed) cur = speed;
    mi.current_speed = cur;
    if (f(remaining - cur) >= decelDistance) return;
    const p1 = f(remaining - decelDistance);
    const p1Speed = f(f(oldSpeed + moveSpeed) / 2);
    const p2 = f(moveSpeed * (1 - f(p1 / p1Speed)));
    const distance = f(p1 + p2);
    mi.current_speed = f(f(p1Speed * f(p1 / distance)) + f(moveSpeed * f(p2 / distance)));
    mi.next_speed = f(moveSpeed - f(decel * f(p2 / distance)));
  }
}

/** 3.21 Think_AccelMove */
function thinkAccelMove321(ent: Entity, sys: EntitySystem): void {
  const mi = moveinfo(ent);
  mi.remaining_distance = f((mi.remaining_distance ?? 0) - (mi.current_speed ?? 0));
  if (!mi.current_speed) calcAcceleratedMove321(mi);
  accelerate321(mi);
  if ((mi.remaining_distance ?? 0) <= (mi.current_speed ?? 0)) {
    moveFinal(ent, sys);
    return;
  }
  ent.velocity = scale(mi.dir!, f((mi.current_speed ?? 0) * 10));
  ent.nextthink = sys.timeSeconds + tickTime(sys);
  ent.think = thinkAccelMove321Think(sys);
}

/** Think_AccelMove_MoveInfo: steps the 10 Hz acceleration; false when the move ends next step. */
function accelMoveInfo(mi: MoveInfo): boolean {
  if (!mi.current_speed) calcAcceleratedMove(mi); // starting or blocked
  accelerate(mi);
  return (mi.remaining_distance ?? 0) > (mi.current_speed ?? 0);
}

/** Think_AccelMove_New: follows the precomputed 10 Hz curve, interpolating between its frames. */
function accelMoveNew(ent: Entity, sys: EntitySystem): void {
  const mi = moveinfo(ent);
  const positions = mi.curve_positions ?? [];
  let targetDist: number;
  if (mi.num_subframes) {
    if (mi.subframe === mi.num_subframes + 1) {
      mi.subframe = 0;
      mi.curve_frame = (mi.curve_frame ?? 0) + 1;
      if (mi.curve_frame === positions.length) {
        moveFinal(ent, sys);
        return;
      }
    }
    const t = f(((mi.subframe ?? 0) + 1) / f(mi.num_subframes + 1));
    const frame = mi.curve_frame ?? 0;
    // lerp(a, b, t): a * (1 - t) + b * t
    targetDist = f(f(positions[frame - 1] * f(1 - t)) + f(positions[frame] * t));
    mi.subframe = (mi.subframe ?? 0) + 1;
  } else {
    if (mi.curve_frame === positions.length) {
      moveFinal(ent, sys);
      return;
    }
    targetDist = positions[mi.curve_frame ?? 0];
    mi.curve_frame = (mi.curve_frame ?? 0) + 1;
  }
  mi.num_frames_done = (mi.num_frames_done ?? 0) + 1;
  const target = add(mi.curve_ref!, scale(mi.dir!, targetDist));
  ent.velocity = scale(sub(target, ent.origin), f(1 / frameTime(sys)));
  ent.nextthink = sys.timeSeconds + tickTime(sys);
}

/**
 * Move_Calc: moves ent to dest at moveinfo.speed (accelerating and slowing by
 * moveinfo.accel and decel when they differ from the speed), then calls endfunc.
 */
export function moveCalc(ent: Entity, dest: Vec3, endfunc: (ent: Entity) => void, sys: EntitySystem): void {
  const mi = moveinfo(ent);
  ent.velocity = { ...ZERO };
  mi.dest = { ...dest };
  const dir = sub(dest, ent.origin);
  const len = length(dir);
  mi.dir = fnormalized(dir);
  mi.remaining_distance = len;
  mi.endfunc = endfunc;

  if (mi.speed === mi.accel && mi.speed === mi.decel) {
    // Move_Regular
    if (isCurrent(ent, sys)) {
      moveBegin(ent, sys);
    } else {
      ent.nextthink = sys.timeSeconds + tickTime(sys);
      ent.think = moveBeginThink(sys);
    }
    return;
  }

  if (sys.ruleset === 'v321') {
    // 3.21 accelerative: Think_AccelMove every FRAMETIME.
    mi.current_speed = 0;
    ent.think = thinkAccelMove321Think(sys);
    ent.nextthink = sys.timeSeconds + tickTime(sys);
    return;
  }

  // Accelerative: simulate the 10 Hz movement once, then follow it at the tick rate.
  mi.current_speed = 0;
  mi.num_subframes = Math.trunc(f(f(0.1) / frameTime(sys)) - 1);
  const total = len;
  const distances: number[] = [];
  if (mi.num_subframes) {
    distances.push(0);
    mi.curve_frame = 1;
  } else {
    mi.curve_frame = 0;
  }
  while (mi.remaining_distance) {
    if (!accelMoveInfo(mi)) break;
    mi.remaining_distance = f(mi.remaining_distance - (mi.current_speed ?? 0));
    distances.push(f(total - mi.remaining_distance));
  }
  if (mi.num_subframes) distances.push(total);

  mi.subframe = 0;
  mi.curve_ref = { ...ent.origin };
  mi.curve_positions = distances;
  mi.num_frames_done = 0;
  ent.think = accelMoveNewThink(sys);
  ent.nextthink = sys.timeSeconds + tickTime(sys);
}

function angleMoveDone(ent: Entity): void {
  ent.avelocity = { ...ZERO };
  ent.moveinfo?.endfunc?.(ent);
}

function angleTarget(ent: Entity): Vec3 {
  const mi = moveinfo(ent);
  if (mi.state === STATE_UP) return mi.reversing ? mi.end_angles_reversed! : mi.end_angles!;
  return mi.start_angles!;
}

function angleMoveFinal(ent: Entity, sys: EntitySystem): void {
  const move = sub(angleTarget(ent), ent.angles);
  if (!move.x && !move.y && !move.z) {
    angleMoveDone(ent);
    return;
  }
  ent.avelocity = scale(move, f(1 / frameTime(sys)));
  ent.think = angleMoveDoneThink(sys);
  ent.nextthink = sys.timeSeconds + tickTime(sys);
}

function angleMoveBegin(ent: Entity, sys: EntitySystem): void {
  const mi = moveinfo(ent);
  const ft = frameTime(sys);
  // PGM: accelerate as needed
  if ((mi.speed ?? 0) < ent.speed) {
    mi.speed = f((mi.speed ?? 0) + ent.accel);
    if (mi.speed > ent.speed) mi.speed = ent.speed;
  }
  const destdelta = sub(angleTarget(ent), ent.angles);
  const len = length(destdelta);
  const traveltime = f(len / (mi.speed ?? 0));
  if (traveltime < ft) {
    angleMoveFinal(ent, sys);
    return;
  }
  const frames = Math.floor(f(traveltime / ft));
  ent.avelocity = scale(destdelta, f(1 / traveltime));
  if ((mi.speed ?? 0) >= ent.speed) {
    ent.nextthink = afterFrames(sys, frames);
    ent.think = angleMoveFinalThink(sys);
  } else {
    ent.nextthink = sys.timeSeconds + tickTime(sys);
    ent.think = angleMoveBeginThink(sys);
  }
}

/** AngleMove_Calc: turns ent to the angles its moveinfo.state points at, then calls endfunc. */
export function angleMoveCalc(ent: Entity, endfunc: (ent: Entity) => void, sys: EntitySystem): void {
  const mi = moveinfo(ent);
  ent.avelocity = { ...ZERO };
  mi.endfunc = endfunc;
  // PGM: if we're supposed to accelerate, this tells angleMoveBegin to.
  if (ent.accel !== ent.speed) mi.speed = 0;
  if (isCurrent(ent, sys)) {
    angleMoveBegin(ent, sys);
  } else {
    ent.nextthink = sys.timeSeconds + tickTime(sys);
    ent.think = angleMoveBeginThink(sys);
  }
}

// Thinks, named so a save can restore them.
const moveDoneThink = bound('entities/movers:moveDone', (_sys: EntitySystem) => (e: Entity) => moveDone(e));
const moveFinalThink = bound('entities/movers:moveFinal', (sys: EntitySystem) => (e: Entity) => moveFinal(e, sys));
const moveBeginThink = bound('entities/movers:moveBegin', (sys: EntitySystem) => (e: Entity) => moveBegin(e, sys));
const thinkAccelMove321Think = bound('entities/movers:thinkAccelMove321', (sys: EntitySystem) => (e: Entity) => thinkAccelMove321(e, sys));
const accelMoveNewThink = bound('entities/movers:accelMoveNew', (sys: EntitySystem) => (e: Entity) => accelMoveNew(e, sys));
const angleMoveDoneThink = bound('entities/movers:angleMoveDone', (_sys: EntitySystem) => (e: Entity) => angleMoveDone(e));
const angleMoveFinalThink = bound('entities/movers:angleMoveFinal', (sys: EntitySystem) => (e: Entity) => angleMoveFinal(e, sys));
const angleMoveBeginThink = bound('entities/movers:angleMoveBegin', (sys: EntitySystem) => (e: Entity) => angleMoveBegin(e, sys));

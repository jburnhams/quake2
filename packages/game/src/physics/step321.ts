/**
 * MOVETYPE_STEP as id's 3.21 g_phys.c has it (SV_Physics_Step, SV_FlyMove) and g_monster.c's
 * M_CheckGround: what a barrel does once something has given it a velocity. The rerelease's step
 * physics settle the entity on the ground after the move and zero the sliding differently, so a
 * barrel shot or splashed up into the air lands at another height and slides another distance.
 */
import { MASK_MONSTERSOLID, MASK_SOLID, type Vec3 } from '@quake2ts/shared';
import { Entity, ServerFlags, Solid } from '../entities/entity.js';
import { EntityFlags } from '../entities/enums.js';
import type { EntitySystem } from '../entities/system.js';
import { M_CheckBottom } from '../ai/m_move.js';
import { G_Impact, classicClipVelocity } from './toss.js';

const f = Math.fround;

/** M_CheckGround (3.21 g_monster.c): the hull a quarter unit down, and the entity is on it if solid. */
export function M_CheckGround321(ent: Entity, sys: EntitySystem): void {
  if (ent.flags & (EntityFlags.Swim | EntityFlags.Fly)) return;
  if (ent.velocity.z > 100) {
    ent.groundentity = null;
    return;
  }
  const point = { x: ent.origin.x, y: ent.origin.y, z: f(ent.origin.z - 0.25) };
  const trace = sys.trace(ent.origin, ent.mins, ent.maxs, point, ent, MASK_MONSTERSOLID);
  // check steepness
  if ((trace.plane?.normal.z ?? 0) < 0.7 && !trace.startsolid) {
    ent.groundentity = null;
    return;
  }
  if (!trace.startsolid && !trace.allsolid) {
    ent.origin = { ...trace.endpos };
    ent.groundentity = (trace.ent as Entity | null) ?? sys.world;
    ent.groundentity_linkcount = ent.groundentity.linkcount;
    ent.velocity = { ...ent.velocity, z: 0 };
  }
}

const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: f(f(a.y * b.z) - f(a.z * b.y)),
  y: f(f(a.z * b.x) - f(a.x * b.z)),
  z: f(f(a.x * b.y) - f(a.y * b.x)),
});
const dot = (a: Vec3, b: Vec3) => f(f(f(a.x * b.x) + f(a.y * b.y)) + f(a.z * b.z));

/** SV_FlyMove (3.21 g_phys.c): slide along up to four planes. */
function SV_FlyMove321(ent: Entity, time: number, mask: number, sys: EntitySystem): number {
  const numbumps = 4;
  let blocked = 0;
  let originalVelocity = { ...ent.velocity };
  const primalVelocity = { ...ent.velocity };
  const planes: Vec3[] = [];
  let timeLeft = f(time);
  ent.groundentity = null;
  for (let bump = 0; bump < numbumps; bump++) {
    const v = ent.velocity;
    const end = { x: f(ent.origin.x + f(timeLeft * v.x)), y: f(ent.origin.y + f(timeLeft * v.y)), z: f(ent.origin.z + f(timeLeft * v.z)) };
    const trace = sys.trace(ent.origin, ent.mins, ent.maxs, end, ent, mask);
    if (trace.allsolid) {
      // entity is trapped in another solid
      ent.velocity = { x: 0, y: 0, z: 0 };
      return 3;
    }
    if (trace.fraction > 0) {
      // actually covered some distance
      ent.origin = { ...trace.endpos };
      originalVelocity = { ...ent.velocity };
      planes.length = 0;
    }
    if (trace.fraction === 1) break; // moved the entire distance
    const hit = (trace.ent as Entity | null) ?? sys.world;
    const normal = trace.plane?.normal ?? { x: 0, y: 0, z: 0 };
    if (normal.z > 0.7) {
      blocked |= 1; // floor
      if (hit.solid === Solid.Bsp) {
        ent.groundentity = hit;
        ent.groundentity_linkcount = hit.linkcount;
      }
    }
    if (!normal.z) blocked |= 2; // step

    // run the impact function
    G_Impact(ent, trace, sys);
    if (!ent.inUse) break; // removed by the impact function

    timeLeft = f(timeLeft - f(timeLeft * trace.fraction));

    // clipped to another plane
    if (planes.length >= 5) {
      ent.velocity = { x: 0, y: 0, z: 0 };
      return 3;
    }
    planes.push({ ...normal });

    // modify original_velocity so it parallels all of the clip planes
    let i: number;
    let newVelocity = ent.velocity;
    for (i = 0; i < planes.length; i++) {
      newVelocity = classicClipVelocity(originalVelocity, planes[i]!, 1);
      let j: number;
      for (j = 0; j < planes.length; j++) {
        if (j !== i && !(planes[i]!.x === planes[j]!.x && planes[i]!.y === planes[j]!.y && planes[i]!.z === planes[j]!.z)) {
          if (dot(newVelocity, planes[j]!) < 0) break; // not ok
        }
      }
      if (j === planes.length) break;
    }
    if (i !== planes.length) {
      // go along this plane
      ent.velocity = newVelocity;
    } else {
      // go along the crease
      if (planes.length !== 2) {
        ent.velocity = { x: 0, y: 0, z: 0 };
        return 7;
      }
      const dir = cross(planes[0]!, planes[1]!);
      const d = dot(dir, ent.velocity);
      ent.velocity = { x: f(dir.x * d), y: f(dir.y * d), z: f(dir.z * d) };
    }

    // if original velocity is against the original velocity, stop dead
    if (dot(ent.velocity, primalVelocity) <= 0) {
      ent.velocity = { x: 0, y: 0, z: 0 };
      return blocked;
    }
  }
  return blocked;
}

/** SV_Physics_Step (3.21 g_phys.c): gravity unless on the ground, friction on the ground, one fly move, then the think. */
export function SV_Physics_Step321(ent: Entity, sys: EntitySystem, levelGravity: number): void {
  // airborne monsters should always check for ground
  if (!ent.groundentity) M_CheckGround321(ent, sys);
  const wasonground = !!ent.groundentity;

  // SV_CheckVelocity
  const clamp = (x: number) => (Number.isNaN(x) ? 0 : x > 2000 ? 2000 : x < -2000 ? -2000 : x);
  ent.velocity = { x: clamp(ent.velocity.x), y: clamp(ent.velocity.y), z: clamp(ent.velocity.z) };

  if (ent.avelocity.x || ent.avelocity.y || ent.avelocity.z) {
    // SV_AddRotationalFriction
    ent.angles = {
      x: f(ent.angles.x + f(f(0.1) * ent.avelocity.x)),
      y: f(ent.angles.y + f(f(0.1) * ent.avelocity.y)),
      z: f(ent.angles.z + f(f(0.1) * ent.avelocity.z)),
    };
    const adjustment = f(0.1 * 100 * 6);
    const av = { ...ent.avelocity };
    for (const n of ['x', 'y', 'z'] as const) {
      if (av[n] > 0) {
        av[n] = f(av[n] - adjustment);
        if (av[n] < 0) av[n] = 0;
      } else {
        av[n] = f(av[n] + adjustment);
        if (av[n] > 0) av[n] = 0;
      }
    }
    ent.avelocity = av;
  }

  // add gravity except for flying monsters and swimming monsters who are in the water
  let hitsound = false;
  if (!wasonground && !(ent.flags & EntityFlags.Fly) && !(ent.flags & EntityFlags.Swim && ent.waterlevel > 2)) {
    if (ent.velocity.z < f(levelGravity * -0.1)) hitsound = true;
    if (ent.waterlevel === 0) ent.velocity = { ...ent.velocity, z: f(ent.velocity.z - f(f(ent.gravity) * f(levelGravity)) * 0.1) };
  }

  // friction for flying and swimming monsters that have been given vertical velocity
  if (ent.flags & EntityFlags.Fly && ent.velocity.z !== 0) {
    const speed = f(Math.abs(ent.velocity.z));
    const control = speed < 100 ? 100 : speed;
    let newspeed = f(speed - 0.1 * control * (6 / 3));
    if (newspeed < 0) newspeed = 0;
    newspeed = f(newspeed / speed);
    ent.velocity = { ...ent.velocity, z: f(ent.velocity.z * newspeed) };
  }
  if (ent.flags & EntityFlags.Swim && ent.velocity.z !== 0) {
    const speed = f(Math.abs(ent.velocity.z));
    const control = speed < 100 ? 100 : speed;
    let newspeed = f(speed - 0.1 * control * 1 * ent.waterlevel);
    if (newspeed < 0) newspeed = 0;
    newspeed = f(newspeed / speed);
    ent.velocity = { ...ent.velocity, z: f(ent.velocity.z * newspeed) };
  }

  if (ent.velocity.z || ent.velocity.y || ent.velocity.x) {
    // apply friction; let dead monsters who aren't completely onground slide
    if (wasonground || ent.flags & (EntityFlags.Swim | EntityFlags.Fly)) {
      if (!(ent.health <= 0 && !M_CheckBottom(ent, sys))) {
        const vel = ent.velocity;
        const speed = f(Math.sqrt(f(f(vel.x * vel.x) + f(vel.y * vel.y))));
        if (speed) {
          const control = speed < 100 ? 100 : speed;
          let newspeed = f(speed - 0.1 * control * 6);
          if (newspeed < 0) newspeed = 0;
          newspeed = f(newspeed / speed);
          ent.velocity = { x: f(vel.x * newspeed), y: f(vel.y * newspeed), z: vel.z };
        }
      }
    }
    const mask = ent.svflags & ServerFlags.Monster ? MASK_MONSTERSOLID : MASK_SOLID;
    SV_FlyMove321(ent, f(0.1), mask, sys);
    sys.linkentity(ent);
    sys.touchTriggers(ent);
    if (!ent.inUse) return;
    if (ent.groundentity && !wasonground && hitsound) sys.sound(ent, 0, 'world/land.wav', 1, 1, 0);
  }

  // regular thinking
  sys.runThink(ent);
}

/**
 * The trap, ported from the rerelease xatrix/g_xatrix_weapon.cpp (fire_trap, Trap_Think, trap_die,
 * Trap_Gib_Think). The CTF team check (CheckTeamDamage) is not ported: there are no teams outside
 * CTF; FL_TRAP is past the port's 32-bit flags (tesla.ts names the entities that carry it).
 */
import { CONTENTS_DEADMONSTER, CONTENTS_PLAYER, MASK_PROJECTILE, MASK_SOLID, MASK_WATER, ZERO_VEC3, type Vec3 } from '@quake2ts/shared';
import { visible } from '../../ai/g_ai.js';
import { M_ProcessPain } from '../../ai/monsterPain.js';
import { T_Damage } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { findradius } from '../../combat/radius.js';
import { fadd, fAngleVectors, flength, fnormalized, fscale, fsub, fvectoangles } from '../../fvec.js';
import { Entity, EntityEffects, MoveType, ServerFlags, Solid } from '../entity.js';
import { EntityFlags } from '../enums.js';
import { SP_item_foodcube } from '../items/foodcube.js';
import { becomeExplosion1 } from '../train.js';
import type { EntitySystem } from '../system.js';
import { bound } from '../../save/saveable.js';

const f = Math.fround;
const PIf = f(Math.PI);
const CHAN_AUTO = 0;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

const at = (now: number, t: number) => Math.round((now + t) * 1000) / 1000;

const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: f(f(a.y * b.z) - f(a.z * b.y)),
  y: f(f(a.z * b.x) - f(a.x * b.z)),
  z: f(f(a.x * b.y) - f(a.y * b.x)),
});

/** PerpendicularVector (q_vec3.h): the smallest axis, projected onto the plane of `src`. */
function perpendicular(src: Vec3): Vec3 {
  const s = [src.x, src.y, src.z];
  let pos = 0;
  let minelem = 1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(s[i]!) < minelem) {
      pos = i;
      minelem = Math.abs(s[i]!);
    }
  }
  const axis = { x: pos === 0 ? 1 : 0, y: pos === 1 ? 1 : 0, z: pos === 2 ? 1 : 0 };
  const dot = (a: Vec3, b: Vec3) => f(f(f(a.x * b.x) + f(a.y * b.y)) + f(a.z * b.z));
  const inv = f(1 / dot(src, src));
  const d = f(dot(src, axis) * inv);
  return fnormalized(fsub(axis, fscale(fscale(src, inv), d)));
}

/** RotatePointAroundVector (q_vec3.h), in float. */
function rotatePointAroundVector(dir: Vec3, point: Vec3, degrees: number): Vec3 {
  const vr = perpendicular(dir);
  const vup = cross(vr, dir);
  const m = [[vr.x, vup.x, dir.x], [vr.y, vup.y, dir.y], [vr.z, vup.z, dir.z]];
  const im = [[vr.x, vr.y, vr.z], [vup.x, vup.y, vup.z], [dir.x, dir.y, dir.z]];
  const rad = f(f(degrees * PIf) / 180);
  const c = f(Math.cos(rad));
  const s = f(Math.sin(rad));
  const zrot = [[c, s, 0], [-s, c, 0], [0, 0, 1]];
  const concat = (a: number[][], b: number[][]) =>
    a.map((row) => [0, 1, 2].map((j) => f(f(f(row[0]! * b[0]![j]!) + f(row[1]! * b[1]![j]!)) + f(row[2]! * b[2]![j]!))));
  const [x, y, z] = concat(concat(m, zrot), im).map((r) => f(f(f(r[0]! * point.x) + f(r[1]! * point.y)) + f(r[2]! * point.z)));
  return { x: x!, y: y!, z: z! };
}

/** Trap_Gib_Think: a victim's gib circles the trap, closing in, while the trap is chewing (frame 5). */
export function Trap_Gib_Think(ent: Entity, sys: EntitySystem): void {
  const owner = ent.owner;
  if (!owner || !owner.inUse || owner.frame !== 5) {
    sys.free(ent);
    return;
  }

  const { up } = fAngleVectors(owner.angles);
  const frameTime = f(sys.frameTimeSeconds);

  // rotate us around the center
  const degrees = f(f(150 * frameTime) + owner.delay);
  let diff = fsub(owner.origin, ent.origin);
  const vec = rotatePointAroundVector(up, diff, degrees);
  ent.angles = { x: ent.angles.x, y: f(ent.angles.y + degrees), z: ent.angles.z };

  const tr = sys.trace(ent.origin, null, null, fsub(owner.origin, vec), ent, MASK_SOLID);

  // pull us towards the trap's center
  diff = fnormalized(diff);
  ent.origin = fadd(tr.endpos, fscale(diff, f(15 * frameTime)));

  ent.watertype = sys.pointcontents(ent.origin);
  if (ent.watertype & MASK_WATER) ent.waterlevel = 1;

  sys.scheduleThink(ent, at(sys.timeSeconds, sys.frameTimeSeconds));
  sys.linkentity(ent);
}

/** Trap_Think: opens over four frames, drags in the nearest monster within reach, eats it and leaves a food cube. */
export function Trap_Think(ent: Entity, sys: EntitySystem): void {
  if (ent.timestamp < sys.timeSeconds) {
    becomeExplosion1(ent, sys);
    return;
  }

  sys.scheduleThink(ent, at(sys.timeSeconds, 0.1));

  if (!ent.groundentity) return;

  if (ent.frame > 4) {
    if (ent.frame === 5) {
      const spawn = ent.wait === 64;
      ent.wait -= 2;
      if (spawn) sys.sound(ent, CHAN_VOICE, 'weapons/trapdown.wav', 1, ATTN_IDLE, 0);
      ent.delay = f(ent.delay + 2);
      if (ent.wait < 19) ent.frame++;
      return;
    }
    ent.frame++;
    if (ent.frame === 8) {
      sys.scheduleThink(ent, at(sys.timeSeconds, 1));
      ent.think = Trap_Think_think(sys);
      ent.effects &= ~EntityEffects.Trap;

      const cube = sys.spawn();
      cube.count = ent.mass;
      cube.scale = f(1 + f(f((ent.accel! - 100) / 300) * 1));
      SP_item_foodcube(cube, sys);
      if (!cube.inUse) return;
      cube.origin = { x: ent.origin.x, y: ent.origin.y, z: f(ent.origin.z + f(24 * cube.scale)) };
      cube.angles = { ...cube.angles, y: f(sys.rng.frandom() * 360) };
      cube.velocity = { ...cube.velocity, z: 400 };
      cube.think!(cube, sys);
      cube.nextthink = 0;
      cube.old_origin = { ...cube.origin };
      sys.linkentity(cube);

      sys.sound(cube, CHAN_AUTO, 'misc/fhit3.wav', 1, ATTN_NORM, 0);
    }
    return;
  }

  ent.effects &= ~EntityEffects.Trap;
  if (ent.frame >= 4) {
    ent.effects |= EntityEffects.Trap;
    // clear the owner if in deathmatch
    if (sys.deathmatch) ent.owner = null;
  }

  if (ent.frame < 4) {
    ent.frame++;
    return;
  }

  let best: Entity | null = null;
  let oldlen = 8000;
  for (const target of findradius(ent.origin, 256, sys)) {
    if (target === ent) continue;

    const cn = target.classname;
    if (cn && sys.deathmatch && (cn.startsWith('info_player_') || cn === 'misc_teleporter_dest' || cn.startsWith('item_flag_')) &&
      visible(target, ent, sys)) {
      becomeExplosion1(ent, sys);
      return;
    }

    if (!(target.svflags & ServerFlags.Monster) && !target.client) continue;
    // [Paril-KEX]
    if (!sys.deathmatch && target.client) continue;
    if (target.health <= 0) continue;
    if (!visible(ent, target, sys)) continue;
    const len = flength(fsub(ent.origin, target.origin));
    if (!best || len < oldlen) {
      oldlen = len;
      best = target;
    }
  }

  // pull the enemy in
  if (!best) return;

  if (best.groundentity) {
    best.origin = { x: best.origin.x, y: best.origin.y, z: f(best.origin.z + 1) };
    best.groundentity = null;
  }
  const delta = fsub(ent.origin, best.origin);
  const len = flength(delta);
  const maxSpeed = best.client ? 290 : 150;
  best.velocity = fadd(best.velocity, fscale(fnormalized(delta), Math.min(maxSpeed, Math.max(64, f(maxSpeed - len)))));

  ent.sound = sys.soundIndex('weapons/trapsuck.wav');

  if (len >= 48) return;

  if (best.mass >= 400) {
    becomeExplosion1(ent, sys);
    return;
  }

  ent.takedamage = false;
  ent.solid = Solid.Not;
  ent.die = undefined;

  T_Damage(best as any, ent as any, ent.teammaster as any, ZERO_VEC3, best.origin, ZERO_VEC3, 100000, 1,
    DamageFlags.NONE, DamageMod.TRAP, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);

  if (best.svflags & ServerFlags.Monster) M_ProcessPain(best, sys);

  ent.enemy = best;
  ent.wait = 64;
  ent.old_origin = { ...ent.origin };
  ent.timestamp = at(sys.timeSeconds, 30);
  ent.accel = best.mass;
  ent.mass = Math.trunc(best.mass / (sys.deathmatch ? 4 : 10));
  // ok spawn the food cube
  ent.frame = 5;

  // link up any gibs that this monster may have spawned
  const gibs: Entity[] = [];
  sys.forEachEntity((e) => {
    if (e.classname === 'gib') gibs.push(e);
  });
  for (const gib of gibs) {
    if (!gib.inUse || flength(fsub(gib.origin, ent.origin)) > 128) continue;
    gib.movetype = MoveType.None;
    gib.think = Trap_Think_think2(sys);
    gib.owner = ent;
    Trap_Gib_Think(gib, sys);
  }
}

/** fire_trap: lob the trap; it starts to open a second later. */
export function fire_trap(self: Entity, start: Vec3, aimdir: Vec3, speed: number, sys: EntitySystem): Entity {
  const { right, up } = fAngleVectors(fvectoangles(aimdir));

  const trap = sys.spawn();
  trap.origin = { ...start };
  trap.velocity = fscale(aimdir, speed);

  const gravityAdjustment = f(sys.levelGravity / 800);
  trap.velocity = fadd(trap.velocity, fscale(fscale(up, f(200 + f(sys.rng.crandom() * 10))), gravityAdjustment));
  trap.velocity = fadd(trap.velocity, fscale(right, f(sys.rng.crandom() * 10)));

  trap.avelocity = { x: 0, y: 300, z: 0 };
  trap.movetype = MoveType.Bounce;
  trap.solid = Solid.BoundingBox;
  trap.takedamage = true;
  trap.mins = { x: -4, y: -4, z: 0 };
  trap.maxs = { x: 4, y: 4, z: 8 };
  trap.die = fire_trap_die(sys);
  trap.health = 20;
  trap.modelindex = sys.modelIndex('models/weapons/z_trap/tris.md2');
  trap.owner = self;
  trap.teammaster = self;
  trap.think = fire_trap_think(sys);
  sys.scheduleThink(trap, at(sys.timeSeconds, 1));
  trap.classname = 'food_cube_trap';
  trap.sound = sys.soundIndex('weapons/traploop.wav');
  trap.flags |= EntityFlags.Damageable | EntityFlags.Mechanical;
  trap.clipmask = MASK_PROJECTILE & ~CONTENTS_DEADMONSTER;
  // [Paril-KEX] G_ShouldPlayersCollide
  if (self.client && sys.coop) trap.clipmask &= ~CONTENTS_PLAYER;

  sys.linkentity(trap);
  trap.timestamp = at(sys.timeSeconds, 30);
  return trap;
}

// Callbacks entities hold, named so a save can restore them.
const Trap_Think_think = bound('entities/projectiles/trap:Trap_Think_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => sys.free(self));
const Trap_Think_think2 = bound('entities/projectiles/trap:Trap_Think_think2', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => Trap_Gib_Think(self, sys));
const fire_trap_die = bound('entities/projectiles/trap:fire_trap_die', (sys: EntitySystem): NonNullable<Entity['die']> => (e) => becomeExplosion1(e, sys));
const fire_trap_think = bound('entities/projectiles/trap:fire_trap_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => Trap_Think(e, sys));

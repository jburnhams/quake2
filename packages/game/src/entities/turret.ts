/**
 * Brush turret entities (`turret_breach`, `turret_base`, `turret_driver`), ported from
 * `.id-source/full/game/g_turret.c`.
 */
import {
  ATTN_NORM,
  MASK_MONSTERSOLID,
  MASK_SHOT,
  RenderFx,
  SoundChannel,
  type Vec3,
} from '@quake2ts/shared';
import { AIFlags } from '../ai/constants.js';
import { FindTarget, visible } from '../ai/g_ai.js';
import { MASK_MONSTERSOLID_321 } from '../ai/m_move321.js';
import { monsterThinkFor } from '../ai/monster.js';
import { monster_use } from '../ai/monsterStart.js';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageMod } from '../combat/damageMods.js';
import { fAngleVectors, fma3, fsub, fvectoangles, vectoangles321 } from '../fvec.js';
import { Entity, EntityFlags, MoveType, ServerFlags, Solid } from './entity.js';
import { findItemByClassname } from './items/spawnItem.js';
import { infantry_die, infantry_stand } from './monsters/infantry.js';
import { fire_rocket } from './projectiles.js';
import type { SpawnContext, SpawnRegistry } from './spawn.js';
import type { EntitySystem } from './system.js';
import { G_PickTarget } from './utils.js';
import { saveables, bound, saveableState } from '../save/saveable.js';
import type { MonsterInfo } from './entity.js';

const TURRET_FIRE_FLAG = 65536;
const SPAWNFLAG_TURRET_BRAIN_IGNORE_SIGHT = 1;
const ZERO_VEC: Vec3 = { x: 0, y: 0, z: 0 };
const brainTargetSpawnCounts = new WeakMap<EntitySystem, Map<Entity, number>>();

saveableState({
  name: 'entities/turret:brainTargetSpawnCounts',
  get: (sys) => {
    const map = brainTargetSpawnCounts.get(sys);
    if (!map || map.size === 0) return undefined;
    const live = new Map<Entity, number>();
    for (const [brain, count] of map) {
      if (brain.inUse && brain.target_ent) live.set(brain, count);
    }
    return live.size > 0 ? live : undefined;
  },
  set: (sys, value) => {
    if (!(value instanceof Map)) {
      brainTargetSpawnCounts.delete(sys);
      return;
    }
    const restored = new Map<Entity, number>();
    for (const [brain, count] of value) {
      if (brain instanceof Entity && typeof count === 'number') {
        restored.set(brain, count);
      }
    }
    if (restored.size > 0) brainTargetSpawnCounts.set(sys, restored);
    else brainTargetSpawnCounts.delete(sys);
  },
});

type MutableVec3 = { x: number; y: number; z: number };

/** Returns the entity's mutable `move_angles` vector (stored on `Entity` so snapshots persist it). */
export function getMoveAngles(ent: Entity): MutableVec3 {
  if (!ent.move_angles) {
    ent.move_angles = { x: 0, y: 0, z: 0 };
  }
  return ent.move_angles;
}

function frameTime(sys: EntitySystem): number {
  return sys.ruleset === 'v321' ? 0.1 : sys.frameTimeSeconds || 0.1;
}

function roundTime(time: number): number {
  return Math.round(time * 1000) / 1000;
}

function toAngles(vec: Vec3, sys: EntitySystem): Vec3 {
  return sys.ruleset === 'v321' ? vectoangles321(vec) : fvectoangles(vec);
}

function parseSpawnFloat(kv: Record<string, string> | undefined, key: string): number {
  if (!kv) return 0;
  const raw = kv[key] ?? kv[key.toLowerCase()];
  if (raw === undefined) return 0;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? Math.fround(parsed) : 0;
}

function normalizeAngle(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value === 360) return 360;
  const mod = value % 360;
  if (mod < 0) return mod + 360;
  return mod === 0 ? 0 : mod;
}

export function AnglesNormalize(vec: MutableVec3): void {
  vec.x = normalizeAngle(vec.x);
  vec.y = normalizeAngle(vec.y);
}

export function SnapToEights(x: number): number {
  let v = x * 8.0;
  if (v > 0.0) v += 0.5;
  else v -= 0.5;
  const snapped = 0.125 * Math.trunc(v);
  return snapped === 0 ? 0 : snapped;
}

export function turret_blocked(self: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other || !other.takedamage) return;
  const master = self.teammaster ?? self;
  const attacker = master.owner ?? master;
  T_Damage(
    other as Damageable,
    self as Damageable,
    attacker as Damageable,
    ZERO_VEC,
    other.origin,
    ZERO_VEC,
    master.dmg,
    10,
    0,
    DamageMod.CRUSH,
    sys.timeSeconds,
    sys.multicast.bind(sys),
    undefined,
    sys,
  );
}

export function turret_breach_fire(self: Entity, sys: EntitySystem): void {
  const { forward: f, right: r, up: u } = fAngleVectors(self.angles);
  let start = fma3(self.origin, f, self.move_origin.x);
  start = fma3(start, r, self.move_origin.y);
  start = fma3(start, u, self.move_origin.z);

  const damage = Math.trunc(100 + sys.rng.frandom() * 50);
  const speed = Math.trunc(550 + 50 * sys.skill);
  const turretOwner = (self.teammaster ?? self).owner;
  const owner = (sys.ruleset !== 'v321' ? turretOwner?.activator : null) ?? turretOwner ?? self;
  fire_rocket(owner, start, f, damage, speed, 150, damage, sys);
  sys.positionedSound(start, self, SoundChannel.Weapon, 'weapons/rocklf1a.wav', 1, ATTN_NORM, 0);
}

export function turret_breach_think(self: Entity, sys: EntitySystem): void {
  const dt = frameTime(sys);
  const currentAngles: MutableVec3 = { x: self.angles.x, y: self.angles.y, z: self.angles.z };
  AnglesNormalize(currentAngles);

  const moveAngles = getMoveAngles(self);
  AnglesNormalize(moveAngles);
  if (moveAngles.x > 180) {
    moveAngles.x -= 360;
  }

  // clamp angles to mins & maxs
  if (moveAngles.x > self.pos1.x) {
    moveAngles.x = self.pos1.x;
  } else if (moveAngles.x < self.pos2.x) {
    moveAngles.x = self.pos2.x;
  }

  if (moveAngles.y < self.pos1.y || moveAngles.y > self.pos2.y) {
    let dmin = Math.abs(self.pos1.y - moveAngles.y);
    if (dmin < -180) dmin += 360;
    else if (dmin > 180) dmin -= 360;

    let dmax = Math.abs(self.pos2.y - moveAngles.y);
    if (dmax < -180) dmax += 360;
    else if (dmax > 180) dmax -= 360;

    if (Math.abs(dmin) < Math.abs(dmax)) {
      moveAngles.y = self.pos1.y;
    } else {
      moveAngles.y = self.pos2.y;
    }
  }

  const delta: MutableVec3 = {
    x: moveAngles.x - currentAngles.x,
    y: moveAngles.y - currentAngles.y,
    z: 0,
  };
  if (delta.x < -180) delta.x += 360;
  else if (delta.x > 180) delta.x -= 360;
  if (delta.y < -180) delta.y += 360;
  else if (delta.y > 180) delta.y -= 360;

  const maxStep = self.speed * dt;
  if (delta.x > maxStep) delta.x = maxStep;
  if (delta.x < -maxStep) delta.x = -maxStep;
  if (delta.y > maxStep) delta.y = maxStep;
  if (delta.y < -maxStep) delta.y = -maxStep;

  self.avelocity = {
    x: delta.x / dt,
    y: delta.y / dt,
    z: 0,
  };

  self.nextthink = roundTime(sys.timeSeconds + dt);

  for (let ent: Entity | null = self.teammaster ?? self; ent; ent = ent.teamchain) {
    ent.avelocity = { ...ent.avelocity, y: self.avelocity.y };
  }

  // if we have a driver, adjust his velocities
  if (self.owner) {
    const driver = self.owner;

    // angular is easy, just copy ours
    driver.avelocity = {
      x: self.avelocity.x,
      y: self.avelocity.y,
      z: driver.avelocity.z,
    };

    if (sys.ruleset === 'v321') {
      // x & y
      const yawRad = (self.angles.y + driver.move_origin.y) * ((Math.PI * 2) / 360);
      const targetX = SnapToEights(self.origin.x + Math.cos(yawRad) * driver.move_origin.x);
      const targetY = SnapToEights(self.origin.y + Math.sin(yawRad) * driver.move_origin.x);

      // z
      const pitchRad = self.angles.x * ((Math.PI * 2) / 360);
      const targetZ = SnapToEights(
        self.origin.z + driver.move_origin.x * Math.tan(pitchRad) + driver.move_origin.z,
      );

      driver.velocity = {
        x: (targetX - driver.origin.x) / dt,
        y: (targetY - driver.origin.y) / dt,
        z: (targetZ - driver.origin.z) / dt,
      };
    } else {
      // Rerelease g_turret.cpp:168-184 drops SnapToEights.
      const deg2rad = Math.fround((Math.PI * 2) / 360);
      const yawRad = Math.fround(Math.fround(self.angles.y + driver.move_origin.y) * deg2rad);
      const targetX = Math.fround(self.origin.x + Math.fround(Math.fround(Math.cos(yawRad)) * driver.move_origin.x));
      const targetY = Math.fround(self.origin.y + Math.fround(Math.fround(Math.sin(yawRad)) * driver.move_origin.x));

      const pitchRad = Math.fround(self.angles.x * deg2rad);
      const targetZ = Math.fround(
        self.origin.z + driver.move_origin.x * Math.tan(pitchRad) + driver.move_origin.z,
      );

      const fdt = Math.fround(dt);
      driver.velocity = {
        x: Math.fround(Math.fround(targetX - driver.origin.x) / fdt),
        y: Math.fround(Math.fround(targetY - driver.origin.y) / fdt),
        z: Math.fround(Math.fround(targetZ - driver.origin.z) / fdt),
      };
    }

    if (self.spawnflags & TURRET_FIRE_FLAG) {
      turret_breach_fire(self, sys);
      self.spawnflags &= ~TURRET_FIRE_FLAG;
    }
  }
}

export function turret_breach_finish_init(self: Entity, sys: EntitySystem): void {
  // get and save info for muzzle location
  if (self.target) {
    self.target_ent = G_PickTarget(self.target, sys);
    if (self.target_ent) {
      self.move_origin = fsub(self.target_ent.origin, self.origin);
      // g_turret.c:71 — only consume disposable info_notnull muzzle markers.
      if (self.target_ent.classname === 'info_notnull') {
        sys.free(self.target_ent);
      }
    }
  }

  (self.teammaster ?? self).dmg = self.dmg;
  self.think = turret_breach_finish_init_think(sys);
  self.think(self, sys);
}

export function SP_turret_breach(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.solid = Solid.Bsp;
  self.movetype = MoveType.Push;
  if (self.model) sys.setModel(self, self.model);

  if (!self.speed) self.speed = 50;
  if (!self.dmg) self.dmg = 10;

  let minpitch = parseSpawnFloat(context.keyValues, 'minpitch');
  let maxpitch = parseSpawnFloat(context.keyValues, 'maxpitch');
  const minyaw = parseSpawnFloat(context.keyValues, 'minyaw');
  let maxyaw = parseSpawnFloat(context.keyValues, 'maxyaw');

  if (!minpitch) minpitch = -30;
  if (!maxpitch) maxpitch = 30;
  if (!maxyaw) maxyaw = 360;

  self.pos1 = { x: -1 * minpitch, y: minyaw, z: 0 };
  self.pos2 = { x: -1 * maxpitch, y: maxyaw, z: 0 };

  self.ideal_yaw = self.angles.y;
  self.move_angles = { x: 0, y: self.ideal_yaw, z: 0 };

  self.blocked = SP_turret_breach_blocked(sys);

  self.think = SP_turret_breach_think(sys);
  self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));
  sys.linkentity(self);
}

export function SP_turret_base(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.solid = Solid.Bsp;
  self.movetype = MoveType.Push;
  if (self.model) sys.setModel(self, self.model);
  self.blocked = SP_turret_base_blocked(sys);
  sys.linkentity(self);
}

export function turret_driver_die(
  self: Entity,
  inflictor: Entity | null,
  attacker: Entity | null,
  damage: number,
  point: Vec3,
  _mod: DamageMod,
  sys: EntitySystem,
): void {
  const targetEnt = self.target_ent;
  if (targetEnt) {
    const master = targetEnt.teammaster;
    // Only reset aim and owner when this driver still owns the breach.
    if (targetEnt.owner === self) {
      getMoveAngles(targetEnt).x = 0;
      targetEnt.owner = null;
    }

    // Remove only this driver from the team chain without truncating later drivers.
    const chainRoot = master ?? targetEnt;
    if (master && master.owner === self) {
      master.owner = null;
    }
    let ent: Entity | null = chainRoot;
    while (ent && ent.teamchain !== self) {
      ent = ent.teamchain;
    }
    if (ent) {
      ent.teamchain = self.teamchain;
    }
  }

  self.teamchain = null;
  self.teammaster = null;
  self.flags &= ~EntityFlags.TeamSlave;

  if (sys.ruleset !== 'v321' && !self.deadflag) {
    // Match rerelease g_turret.cpp:308-315: switch normal deaths to the monster_think lifecycle.
    self.angles = { ...self.angles, x: 0 };
    self.movetype = MoveType.Step;
    self.think = monsterThinkFor(sys);
    self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));
  }

  infantry_die(self, inflictor, attacker, damage, point, DamageMod.UNKNOWN, sys);
}

export function turret_driver_think(self: Entity, sys: EntitySystem): void {
  self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));

  if (self.enemy && (!self.enemy.inUse || self.enemy.health <= 0)) {
    self.enemy = null;
  }

  if (!self.enemy) {
    if (!FindTarget(self, sys)) return;
    self.monsterinfo.trail_time = sys.timeSeconds;
    self.monsterinfo.aiflags &= ~AIFlags.LostSight;
  } else if (visible(self, self.enemy, sys)) {
    if (self.monsterinfo.aiflags & AIFlags.LostSight) {
      self.monsterinfo.trail_time = sys.timeSeconds;
      self.monsterinfo.aiflags &= ~AIFlags.LostSight;
    }
  } else {
    self.monsterinfo.aiflags |= AIFlags.LostSight;
    return;
  }

  const targetEnt = self.target_ent;
  if (!targetEnt || !self.enemy) return;

  // let the turret know where we want it to aim
  const target: Vec3 = {
    x: self.enemy.origin.x,
    y: self.enemy.origin.y,
    z: self.enemy.origin.z + self.enemy.viewheight,
  };
  const dir = fsub(target, targetEnt.origin);
  const angles = toAngles(dir, sys);
  const moveAngles = getMoveAngles(targetEnt);
  moveAngles.x = angles.x;
  moveAngles.y = angles.y;
  moveAngles.z = angles.z;

  // decide if we should shoot
  if (sys.timeSeconds < (self.monsterinfo.attack_finished ?? 0)) return;

  const reactionTime = (3 - sys.skill) * 1.0;
  if (sys.timeSeconds - self.monsterinfo.trail_time < reactionTime) return;

  self.monsterinfo.attack_finished = roundTime(sys.timeSeconds + reactionTime + 1.0);
  targetEnt.spawnflags |= TURRET_FIRE_FLAG;
}

export function turret_driver_link(self: Entity, sys: EntitySystem): void {
  self.think = turret_driver_link_think(sys);
  self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));

  const targetEnt = G_PickTarget(self.target, sys);
  self.target_ent = targetEnt;
  if (!targetEnt) return;

  const master = targetEnt.teammaster ?? targetEnt;
  // Do not let a second live driver clobber an already-assigned breach owner.
  if (targetEnt.owner && targetEnt.owner !== self && targetEnt.owner.inUse && targetEnt.owner.health > 0) {
    return;
  }
  targetEnt.owner = self;
  master.owner = self;
  self.angles = { ...targetEnt.angles };

  const dx = Math.fround(targetEnt.origin.x - self.origin.x);
  const dy = Math.fround(targetEnt.origin.y - self.origin.y);
  const distXY = Math.fround(Math.sqrt(Math.fround(Math.fround(dx * dx) + Math.fround(dy * dy))));

  const rel = fsub(self.origin, targetEnt.origin);
  const relAngles: MutableVec3 = { ...toAngles(rel, sys) };
  AnglesNormalize(relAngles);

  self.move_origin = {
    x: distXY,
    y: relAngles.y,
    z: Math.fround(self.origin.z - targetEnt.origin.z),
  };

  // add the driver to the end of the team chain
  let ent = master;
  while (ent.teamchain) {
    ent = ent.teamchain;
  }
  ent.teamchain = self;
  self.teammaster = master;
  self.flags |= EntityFlags.TeamSlave;
}

export function SP_turret_driver(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.deathmatch) {
    sys.free(self);
    return;
  }

  self.movetype = MoveType.Push;
  self.solid = Solid.BoundingBox;
  self.modelindex = sys.modelIndex('models/monsters/infantry/tris.md2');
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: 32 };

  const isV321 = sys.ruleset === 'v321';
  self.health = 100;
  self.max_health = 100;
  self.gib_health = isV321 ? 0 : -40;
  self.mass = 200;
  self.viewheight = 24;

  self.die = SP_turret_driver_die(sys);
  self.monsterinfo.stand = SP_turret_driver_stand(sys);

  self.flags |= EntityFlags.NoKnockback;

  const level = sys.level as { total_monsters?: number } | undefined;
  if (level) level.total_monsters = (level.total_monsters ?? 0) + 1;

  self.svflags |= ServerFlags.Monster;
  if (isV321) self.renderfx |= RenderFx.FrameLerp;
  self.takedamage = true;
  self.use = SP_turret_driver_use(sys);
  self.clipmask = isV321 ? MASK_MONSTERSOLID_321 : MASK_MONSTERSOLID;
  self.old_origin = { ...self.origin };
  self.monsterinfo.aiflags |= isV321 ? AIFlags.StandGround | AIFlags.Ducked : AIFlags.StandGround;

  if (self.item) {
    const itemDef = findItemByClassname(self.item, sys);
    if (itemDef) {
      self.gitem = itemDef;
    } else {
      context.warn?.(
        `${self.classname} at (${self.origin.x} ${self.origin.y} ${self.origin.z}) has bad item: ${self.item}`,
      );
    }
  }

  self.think = SP_turret_driver_think(sys);
  self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));

  sys.linkentity(self);
}

// ============================================================================
// TURRET INVISIBLE BRAIN (rerelease g_turret.cpp:469-661)
// ============================================================================

export function turret_brain_think(self: Entity, sys: EntitySystem): void {
  const targetEnt = self.target_ent;
  const spawnCounts = brainTargetSpawnCounts.get(sys);
  const expectedSpawnCount = spawnCounts?.get(self);
  if (
    !targetEnt ||
    !targetEnt.inUse ||
    (expectedSpawnCount !== undefined && targetEnt.spawn_count !== expectedSpawnCount)
  ) {
    self.target_ent = null;
    if (spawnCounts) {
      spawnCounts.delete(self);
      if (spawnCounts.size === 0) brainTargetSpawnCounts.delete(sys);
    }
    self.think = undefined;
    self.nextthink = 0;
    return;
  }

  self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));

  if (self.enemy) {
    if (!self.enemy.inUse) {
      self.enemy = null;
    } else if (self.enemy.takedamage && self.enemy.health <= 0) {
      self.enemy = null;
    }
  }

  if (!self.enemy) {
    if (!FindTarget(self, sys)) return;
    self.monsterinfo.trail_time = sys.timeSeconds;
    self.monsterinfo.aiflags &= ~AIFlags.LostSight;
  }

  if (!self.enemy) return;

  const endpos: Vec3 = {
    x: Math.fround(Math.fround(self.enemy.absmax.x + self.enemy.absmin.x) * 0.5),
    y: Math.fround(Math.fround(self.enemy.absmax.y + self.enemy.absmin.y) * 0.5),
    z: Math.fround(Math.fround(self.enemy.absmax.z + self.enemy.absmin.z) * 0.5),
  };

  if (!(self.spawnflags & SPAWNFLAG_TURRET_BRAIN_IGNORE_SIGHT)) {
    const tr = sys.trace(targetEnt.origin, null, null, endpos, targetEnt, MASK_SHOT);
    if (tr.fraction === 1 || tr.ent === self.enemy) {
      if (self.monsterinfo.aiflags & AIFlags.LostSight) {
        self.monsterinfo.trail_time = sys.timeSeconds;
        self.monsterinfo.aiflags &= ~AIFlags.LostSight;
      }
    } else {
      self.monsterinfo.aiflags |= AIFlags.LostSight;
      return;
    }
  }

  const dir = fsub(endpos, targetEnt.origin);
  const angles = toAngles(dir, sys);
  const moveAngles = getMoveAngles(targetEnt);
  moveAngles.x = angles.x;
  moveAngles.y = angles.y;
  moveAngles.z = angles.z;

  if (sys.timeSeconds < (self.monsterinfo.attack_finished ?? 0)) return;

  const reactionTime = self.delay ? self.delay : 3 - sys.skill;
  if (sys.timeSeconds - self.monsterinfo.trail_time < reactionTime) return;

  self.monsterinfo.attack_finished = roundTime(sys.timeSeconds + reactionTime + 1.0);
  targetEnt.spawnflags |= TURRET_FIRE_FLAG;
}

export function turret_brain_link(self: Entity, sys: EntitySystem): void {
  if (self.killtarget) {
    self.enemy = G_PickTarget(self.killtarget, sys);
  }

  self.think = turret_brain_link_think(sys);
  self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));

  const targetEnt = G_PickTarget(self.target, sys);
  self.target_ent = targetEnt;
  let spawnCounts = brainTargetSpawnCounts.get(sys);
  if (!targetEnt) {
    if (spawnCounts) {
      spawnCounts.delete(self);
      if (spawnCounts.size === 0) brainTargetSpawnCounts.delete(sys);
    }
    return;
  }
  if (!spawnCounts) {
    spawnCounts = new Map<Entity, number>();
    brainTargetSpawnCounts.set(sys, spawnCounts);
  }
  spawnCounts.set(self, targetEnt.spawn_count);

  const master = targetEnt.teammaster ?? targetEnt;
  targetEnt.owner = self;
  master.owner = self;
  self.angles = { ...targetEnt.angles };

  const dx = Math.fround(targetEnt.origin.x - self.origin.x);
  const dy = Math.fround(targetEnt.origin.y - self.origin.y);
  const distXY = Math.fround(Math.sqrt(Math.fround(Math.fround(dx * dx) + Math.fround(dy * dy))));

  const rel = fsub(self.origin, targetEnt.origin);
  const relAngles: MutableVec3 = { ...toAngles(rel, sys) };
  AnglesNormalize(relAngles);

  self.move_origin = {
    x: distXY,
    y: relAngles.y,
    z: Math.fround(self.origin.z - targetEnt.origin.z),
  };

  let ent = master;
  while (ent.teamchain) {
    ent.activator = self.activator;
    ent = ent.teamchain;
  }
  ent.teamchain = self;
  self.teammaster = master;
  self.flags |= EntityFlags.TeamSlave;
}

export function turret_brain_deactivate(self: Entity): void {
  self.think = undefined;
  self.nextthink = 0;
}

export function turret_brain_activate(self: Entity, activator: Entity | null, sys: EntitySystem): void {
  if (!self.enemy) self.enemy = activator;

  self.monsterinfo.attack_finished = roundTime(sys.timeSeconds + (self.wait ? self.wait : 3));
  self.use = turret_brain_deactivate_use(sys);
  self.activator = activator;

  self.think = turret_brain_activate_think(sys);
  self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));
}

export function SP_turret_invisible_brain(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!self.killtarget) {
    context.warn?.('turret_invisible_brain with no killtarget!');
    sys.free(self);
    return;
  }
  if (!self.target) {
    context.warn?.('turret_invisible_brain with no target!');
    sys.free(self);
    return;
  }

  if (self.targetname) {
    self.use = SP_turret_invisible_brain_use(sys);
  } else {
    self.think = turret_brain_activate_think(sys);
    self.nextthink = roundTime(sys.timeSeconds + frameTime(sys));
  }

  self.movetype = MoveType.Push;
  sys.linkentity(self);
}

export function registerTurretBrushSpawns(registry: SpawnRegistry): void {
  registry.register('turret_breach', SP_turret_breach);
  registry.register('turret_base', SP_turret_base);
  registry.register('turret_driver', SP_turret_driver);
  registry.register('turret_invisible_brain', SP_turret_invisible_brain);
}

// Callbacks entities hold, named so a save can restore them.
const turret_breach_finish_init_think = bound('entities/turret:turret_breach_finish_init_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e, s) => turret_breach_think(e, s ?? sys));
const SP_turret_breach_blocked = bound('entities/turret:SP_turret_breach_blocked', (sys: EntitySystem): NonNullable<Entity['blocked']> => (s, other) => turret_blocked(s, other, sys));
const SP_turret_breach_think = bound('entities/turret:SP_turret_breach_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e, s) => turret_breach_finish_init(e, s ?? sys));
const SP_turret_base_blocked = bound('entities/turret:SP_turret_base_blocked', (sys: EntitySystem): NonNullable<Entity['blocked']> => (s, other) => turret_blocked(s, other, sys));
const turret_driver_link_think = bound('entities/turret:turret_driver_link_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e, s) => turret_driver_think(e, s ?? sys));
const SP_turret_driver_die = bound('entities/turret:SP_turret_driver_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) =>
    turret_driver_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_turret_driver_stand = bound('entities/turret:SP_turret_driver_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s, sSys) => infantry_stand(s, sSys ?? sys));
const SP_turret_driver_use = bound('entities/turret:SP_turret_driver_use', (sys: EntitySystem): NonNullable<Entity['use']> => (s, other, activator) => monster_use(s, other, activator ?? null, sys));
const SP_turret_driver_think = bound('entities/turret:SP_turret_driver_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e, s) => turret_driver_link(e, s ?? sys));
const turret_brain_link_think = bound('entities/turret:turret_brain_link_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e, s) => turret_brain_think(e, s ?? sys));
const turret_brain_activate_think = bound('entities/turret:turret_brain_activate_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e, s) => turret_brain_link(e, s ?? sys));
const turret_brain_deactivate_use = bound('entities/turret:turret_brain_deactivate_use', (): NonNullable<Entity['use']> => (s) => turret_brain_deactivate(s));
const SP_turret_invisible_brain_use = bound('entities/turret:SP_turret_invisible_brain_use', (sys: EntitySystem): NonNullable<Entity['use']> => (s, _other, activator) => turret_brain_activate(s, activator ?? null, sys));

saveables('entities/turret', { SP_turret_breach, SP_turret_base, SP_turret_driver, SP_turret_invisible_brain });

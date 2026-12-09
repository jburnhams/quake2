import {
  AIFlags,
  DamageFlags,
  DamageMod,
  Entity,
  EntityEffects,
  MoveType,
  ServerFlags,
  Solid,
  T_EntityRadiusDamage,
  type SpawnContext,
  type SpawnRegistry,
} from '@quake2ts/game';
import { MASK_SOLID, angleVectors, scaleVec3, addVec3, vectorToAngles } from '@quake2ts/shared';

function setupPushableProp(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.solid = Solid.BoundingBox;
  self.movetype = MoveType.Step;
  if (!self.mass) self.mass = 400;
  self.takedamage = false;
  sys.linkentity(self);
}

/** SP_misc_securitycamera (zaero/item.c) */
function SP_misc_securitycamera(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!self.message) {
    context.warn('misc_securitycamera w/o message');
    context.free(self);
    return;
  }

  self.solid = Solid.BoundingBox;
  self.movetype = MoveType.None;
  sys.setModel(self, 'models/objects/camera/tris.md2');
  self.mins = { x: -16, y: -16, z: -32 };
  self.maxs = { x: 16, y: 16, z: 0 };

  const { forward, up } = angleVectors(self.angles);
  self.move_origin = addVec3(addVec3(self.origin, scaleVec3(forward, 8)), scaleVec3(up, -32));

  if (self.targetname) {
    self.use = (ent) => {
      ent.count = ent.count ? 0 : 1;
    };
    self.count = 0;
  } else {
    self.count = 1;
  }

  self.health = 1;
  self.takedamage = true;
  self.pain = (ent: Entity) => {
    ent.health = 1;
  };
  sys.linkentity(self);
}

/** SP_misc_crate / _medium / _small / SP_misc_seat (zaero/item.c) */
function SP_misc_crate(self: Entity, context: SpawnContext): void {
  context.entities.setModel(self, 'models/objects/crate/crate64.md2');
  self.mins = { x: -32, y: -32, z: 0 };
  self.maxs = { x: 32, y: 32, z: 64 };
  setupPushableProp(self, context);
}

function SP_misc_crate_medium(self: Entity, context: SpawnContext): void {
  context.entities.setModel(self, 'models/objects/crate/crate48.md2');
  self.mins = { x: -24, y: -24, z: 0 };
  self.maxs = { x: 24, y: 24, z: 48 };
  setupPushableProp(self, context);
}

function SP_misc_crate_small(self: Entity, context: SpawnContext): void {
  context.entities.setModel(self, 'models/objects/crate/crate32.md2');
  self.mins = { x: -16, y: -16, z: 0 };
  self.maxs = { x: 16, y: 16, z: 32 };
  setupPushableProp(self, context);
}

function SP_misc_seat(self: Entity, context: SpawnContext): void {
  context.entities.setModel(self, 'models/objects/seat/tris.md2');
  self.mins = { x: -16, y: -16, z: 0 };
  self.maxs = { x: 16, y: 16, z: 40 };
  setupPushableProp(self, context);
}

/** SP_func_barrier (zaero/item.c) */
function SP_func_barrier(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.solid = Solid.BoundingBox;
  self.movetype = MoveType.None;
  sys.setModel(self, 'models/objects/wall/tris.md2');
  self.svflags |= ServerFlags.NoClient;
  self.effects = EntityEffects.Bfg;
  self.health = 1;
  self.takedamage = true;
  self.pain = (ent: Entity) => {
    ent.health = 1;
    ent.svflags &= ~ServerFlags.NoClient;
    ent.timestamp = sys.timeSeconds + 0.5;
  };
  self.think = (ent) => {
    if (ent.timestamp && sys.timeSeconds >= ent.timestamp) {
      ent.svflags |= ServerFlags.NoClient;
      ent.timestamp = 0;
    }
    sys.scheduleThink(ent, sys.timeSeconds + 0.1);
  };
  sys.scheduleThink(self, sys.timeSeconds + 0.1);
  sys.linkentity(self);
}

/** SP_misc_commdish (zaero/trigger.c) */
function SP_misc_commdish(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.deathmatch) {
    context.free(self);
    return;
  }

  self.solid = Solid.BoundingBox;
  self.movetype = MoveType.Step;
  sys.setModel(self, 'models/objects/satdish/tris.md2');
  self.mins = { x: -100, y: -100, z: 0 };
  self.maxs = { x: 100, y: 100, z: 275 };
  self.monsterinfo.aiflags = AIFlags.NoStep;
  self.use = (ent) => {
    ent.use = undefined;
    sys.sound(ent, 0, 'misc/commdish.wav', 1, 1, 0);
    ent.think = (e) => {
      if (e.frame < 98) {
        e.frame += 1;
        sys.scheduleThink(e, sys.timeSeconds + 0.1);
      }
    };
    sys.scheduleThink(ent, sys.timeSeconds + 0.1);
  };
  sys.linkentity(self);
}

/** SP_misc_lasertripbomb / misc_ired (zaero/weapon.c) */
function SP_misc_ired(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  sys.soundIndex('weapons/ired/las_set.wav');
  sys.soundIndex('weapons/ired/las_arm.wav');
  sys.modelIndex('models/objects/shrapnel/tris.md2');
  sys.setModel(self, 'models/objects/ired/tris.md2');

  if (self.spawnflags & 1) {
    const { forward } = angleVectors(self.angles);
    const endPos = addVec3(self.origin, scaleVec3(forward, -64));
    const tr = sys.trace(self.origin, null, null, endPos, self, MASK_SOLID);
    self.origin = { ...tr.endpos };
    if (tr.plane) {
      self.angles = vectorToAngles(tr.plane.normal);
    }
  }

  self.solid = Solid.BoundingBox;
  self.movetype = MoveType.None;
  self.mins = { x: -4, y: -4, z: -4 };
  self.maxs = { x: 4, y: 4, z: 4 };
  self.health = 10;
  self.takedamage = true;
  self.dmg = 150;
  self.dmg_radius = 200;
  self.die = (ent, _infl, attacker) => {
    ent.takedamage = false;
    T_EntityRadiusDamage(ent, attacker ?? ent, ent.dmg, null, ent.dmg_radius, DamageFlags.RADIUS, DamageMod.EXPLOSIVE, sys);
    sys.free(ent);
  };
  sys.linkentity(self);
}

/** SP_target_zboss_target (zaero/monster/boss/boss.c) */
function SP_target_zboss_target(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!self.target) {
    context.warn('target_zboss_target does not have a target');
    context.free(self);
    return;
  }

  self.movetype = MoveType.None;
  self.svflags |= ServerFlags.NoClient;
  self.solid = Solid.Not;
  self.use = (ent) => {
    for (const boss of sys.findByTargetName(ent.target!)) {
      if (boss.health > 0) {
        boss.monsterinfo.attack?.(boss, sys);
      }
    }
  };
  sys.linkentity(self);
}

export function registerZaeroEntities(registry: SpawnRegistry): void {
  registry.register('misc_securitycamera', SP_misc_securitycamera);
  registry.register('misc_crate', SP_misc_crate);
  registry.register('misc_crate_medium', SP_misc_crate_medium);
  registry.register('misc_crate_small', SP_misc_crate_small);
  registry.register('misc_seat', SP_misc_seat);
  registry.register('func_barrier', SP_func_barrier);
  registry.register('misc_commdish', SP_misc_commdish);
  registry.register('misc_ired', SP_misc_ired);
  registry.register('target_zboss_target', SP_target_zboss_target);
}

import {
  Entity,
  EntityEffects,
  funcTrainFind,
  MoveType,
  MulticastType,
  ServerFlags,
  setMovedir,
  Solid,
  throwGibs,
  trainUse,
  type SpawnContext,
  type SpawnRegistry,
} from '@quake2ts/game';
import { EntityEvent, ServerCommand, TempEntity, ZERO_VEC3, type Vec3 } from '@quake2ts/shared';

function parseVec3(raw: string | undefined): Vec3 | null {
  if (!raw) return null;
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
  return { x: parts[0]!, y: parts[1]!, z: parts[2]! };
}

/** SP_model_spawn (smd/g_model.c) */
function SP_model_spawn(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const usermodel = context.keyValues.usermodel;
  const noModel = (self.spawnflags & 8) !== 0;
  const playerModel = (self.spawnflags & 16) !== 0;

  if (!usermodel && !noModel && !playerModel) {
    context.warn(`${self.classname} without a model`);
    context.free(self);
    return;
  }

  const solidstate = Number.parseInt(context.keyValues.solidstate ?? '0', 10) || 0;
  switch (solidstate) {
    case 2:
      self.solid = Solid.BoundingBox;
      self.movetype = MoveType.Toss;
      break;
    case 3:
      self.solid = Solid.BoundingBox;
      self.movetype = MoveType.None;
      break;
    case 4:
      self.solid = Solid.Not;
      self.movetype = MoveType.Toss;
      break;
    default:
      self.solid = Solid.Not;
      self.movetype = MoveType.None;
      break;
  }

  if (usermodel) {
    const modelPath = usermodel.startsWith('models/') || usermodel.startsWith('players/') ? usermodel : `models/${usermodel}`;
    sys.setModel(self, modelPath);
  }

  const bleft = parseVec3(context.keyValues.bleft);
  const tright = parseVec3(context.keyValues.tright);
  if (bleft && tright) {
    self.mins = bleft;
    self.maxs = tright;
  } else if (self.solid !== Solid.Not) {
    self.solid = Solid.Not;
  }

  switch (self.style) {
    case 1:
      self.effects |= EntityEffects.Anim01;
      break;
    case 2:
      self.effects |= EntityEffects.Anim23;
      break;
    case 3:
      self.effects |= EntityEffects.AnimAll;
      break;
    case 4:
      self.effects |= EntityEffects.AnimAllFast;
      break;
  }

  const startFrame = Number.parseInt(context.keyValues.startframe ?? '0', 10) || 0;
  self.frame = Math.max(0, startFrame);

  if (self.solid !== Solid.Not && self.health > 0) {
    self.takedamage = true;
    self.die = (ent, _infl, _att, damage) => {
      throwGibs(sys, ent.origin, damage);
      sys.free(ent);
    };
  }

  sys.linkentity(self);
}

/** SP_model_train (smd/g_mtrain.c) */
function SP_model_train(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  SP_model_spawn(self, context);
  if (!self.inUse) return;
  self.movetype = MoveType.Push;
  if (!self.speed) self.speed = 100;
  if (!self.dmg) self.dmg = 100;
  self.moveinfo = {
    ...(self.moveinfo ?? {}),
    speed: self.speed,
    accel: self.speed,
    decel: self.speed,
  } as any;
  self.use = (ent, _other, activator) => trainUse(ent, activator ?? null, sys);
  if (self.target) {
    self.think = (ent) => funcTrainFind(ent, sys);
    sys.scheduleThink(self, sys.timeSeconds + 0.1);
  }
  sys.linkentity(self);
}

/** SP_func_pushable (smd/g_func.c) */
function SP_func_pushable(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.Push;
  self.solid = Solid.Bsp;
  if (!self.mass) self.mass = 400;
  if (self.health > 0) {
    self.takedamage = true;
    self.die = (ent, _infl, _att, damage) => {
      sys.useTargets(ent, ent);
      throwGibs(sys, ent.origin, damage);
      sys.free(ent);
    };
  }
  sys.linkentity(self);
}

/** SP_func_bobbingwater (smd/g_func.c) */
function SP_func_bobbingwater(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.Push;
  self.solid = Solid.Not;
  sys.linkentity(self);
}

/** SP_func_force_wall (smd/g_func.c) */
function SP_func_force_wall(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.None;
  self.solid = Solid.Not;
  self.svflags |= ServerFlags.NoClient;
  const startOn = (self.spawnflags & 1) !== 0;
  self.count = startOn ? 1 : 0;
  if (startOn) {
    self.solid = Solid.Bsp;
    self.svflags &= ~ServerFlags.NoClient;
  }
  self.use = (ent) => {
    if (ent.count) {
      ent.count = 0;
      ent.solid = Solid.Not;
      ent.svflags |= ServerFlags.NoClient;
    } else {
      ent.count = 1;
      ent.solid = Solid.Bsp;
      ent.svflags &= ~ServerFlags.NoClient;
    }
    sys.linkentity(ent);
  };
  sys.linkentity(self);
}

/** SP_func_monitor / SP_func_clock_screen (smd/g_camera.c, g_misc.c) */
function SP_func_monitor(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.None;
  self.solid = Solid.Bsp;
  self.use = (ent, _other, activator) => {
    if (ent.target) sys.useTargets(ent, activator ?? ent);
  };
  sys.linkentity(self);
}

/** SP_trigger_medibot (smd/g_trigger.c): heals player when touched up to `count` total. */
function SP_trigger_medibot(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.None;
  self.svflags |= ServerFlags.NoClient;
  sys.soundIndex('items/s_health.wav');
  if (!self.health) self.health = 1;
  if (!self.count) self.count = 50;

  const startOff = (self.spawnflags & 1) !== 0 && Boolean(self.targetname);
  self.solid = startOff ? Solid.Not : Solid.Trigger;

  self.touch = (ent, other) => {
    if (!other?.client || ent.count <= 0) return;
    if (sys.timeSeconds < ent.touch_debounce_time) return;
    if (other.health >= other.max_health) return;
    const heal = Math.min(ent.health, ent.count, other.max_health - other.health);
    other.health += heal;
    ent.count -= heal;
    ent.touch_debounce_time = sys.timeSeconds + 0.2;
    sys.sound(other, 3, 'items/s_health.wav', 1, 1, 0);
  };

  if (self.spawnflags & 2) {
    self.use = (ent) => {
      ent.solid = ent.solid === Solid.Trigger ? Solid.Not : Solid.Trigger;
      sys.linkentity(ent);
    };
  }
  sys.linkentity(self);
}

/** SP_trigger_transition / SP_trigger_bbox / SP_trigger_teleporter */
function SP_trigger_volume(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.None;
  self.solid = Solid.Trigger;
  self.svflags |= ServerFlags.NoClient;
  if (self.classname === 'trigger_bbox') {
    const bleft = parseVec3(context.keyValues.bleft);
    const tright = parseVec3(context.keyValues.tright);
    if (bleft) self.mins = bleft;
    if (tright) self.maxs = tright;
  }
  self.touch = (ent, other) => {
    if (!other?.client) return;
    if (sys.timeSeconds < ent.touch_debounce_time) return;
    ent.touch_debounce_time = sys.timeSeconds + (ent.wait || 0.5);
    if (ent.target) sys.useTargets(ent, other);
  };
  sys.linkentity(self);
}

/** Generic hidden target entity helper for SMD / Lazarus targets. */
function registerHiddenTarget(
  registry: SpawnRegistry,
  classname: string,
  onUse?: (self: Entity, other: Entity | null, activator: Entity | null, context: SpawnContext) => void,
): void {
  registry.register(classname, (entity, context) => {
    entity.movetype = MoveType.None;
    entity.solid = Solid.Not;
    entity.svflags |= ServerFlags.NoClient;
    entity.movedir = setMovedir(entity.angles);
    if (onUse) {
      entity.use = (self, other, activator) => onUse(self, other ?? null, activator ?? null, context);
    }
    context.entities.linkentity(entity);
  });
}

/** SP_trigger_teleporter (smd/g_trigger.c): teleports touching player to its target destination. */
function SP_trigger_teleporter(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.solid = Solid.Trigger;
  self.movetype = MoveType.None;
  self.svflags |= ServerFlags.NoClient;
  self.touch = (ent, other) => {
    if (!other?.client || !ent.target) return;
    const dest = sys.findByTargetName(ent.target)[0];
    if (!dest) return;

    other.event = EntityEvent.PlayerTeleport;
    other.origin = { x: dest.origin.x, y: dest.origin.y, z: dest.origin.z + 10 };
    other.old_origin = { ...other.origin };
    other.velocity = { ...ZERO_VEC3 };
    other.angles = { ...dest.angles };
    if (other.client.ps) {
      other.client.ps.viewangles = { ...dest.angles };
    }
    sys.linkentity(other);
  };
  sys.linkentity(self);
}

/** SP_turret_base / SP_turret_breach / SP_model_turret */
function SP_turret_part(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.movetype = MoveType.Push;
  self.solid = self.model?.startsWith('*') ? Solid.Bsp : Solid.BoundingBox;
  sys.linkentity(self);
}

export function registerSmdEntities(registry: SpawnRegistry): void {
  // Models & brush funcs
  registry.register('model_spawn', SP_model_spawn);
  registry.register('model_train', SP_model_train);
  registry.register('model_turret', SP_turret_part);
  registry.register('turret_base', SP_turret_part);
  registry.register('turret_breach', SP_turret_part);
  registry.register('func_pushable', SP_func_pushable);
  registry.register('func_bobbingwater', SP_func_bobbingwater);
  registry.register('func_force_wall', SP_func_force_wall);
  registry.register('func_monitor', SP_func_monitor);
  registry.register('func_clock_screen', SP_func_monitor);

  // Triggers
  registry.register('trigger_medibot', SP_trigger_medibot);
  registry.register('trigger_transition', SP_trigger_volume);
  registry.register('trigger_bbox', SP_trigger_volume);
  registry.register('trigger_teleporter', SP_trigger_teleporter);

  // Targets
  registerHiddenTarget(registry, 'target_bmodel_spawner');
  registerHiddenTarget(registry, 'target_precipitation');
  registerHiddenTarget(registry, 'target_fountain');
  registerHiddenTarget(registry, 'target_viewshake');
  registerHiddenTarget(registry, 'target_playback');
  registerHiddenTarget(registry, 'target_monitor');
  registerHiddenTarget(registry, 'target_change');
  registerHiddenTarget(registry, 'target_holo');

  registerHiddenTarget(registry, 'target_effect', (self, _other, _activator, context) => {
    const sys = context.entities;
    sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SPARKS, self.origin, self.movedir);
  });

  registerHiddenTarget(registry, 'target_rocks', (self, _other, _activator, context) => {
    throwGibs(context.entities, self.origin, self.speed || 200);
  });

  registerHiddenTarget(registry, 'target_text', (self, _other, activator, context) => {
    if (self.message && activator?.client) {
      context.entities.engine.centerprintf?.(activator, self.message);
    }
  });

  registerHiddenTarget(registry, 'target_failure', (self, _other, activator, context) => {
    if (self.message && activator?.client) {
      context.entities.engine.centerprintf?.(activator, self.message);
    }
  });
}

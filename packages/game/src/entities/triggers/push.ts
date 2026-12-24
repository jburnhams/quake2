import { ServerCommand, TempEntity, ZERO_VEC3 } from '@quake2ts/shared';
import { bound } from '../../save/saveable.js';
import { MulticastType } from '../../imports.js';
import { Entity, MoveType, Solid } from '../entity.js';
import { EntitySystem } from '../system.js';
import { SpawnRegistry } from '../spawn.js';
import { initTrigger } from './common.js';

const PUSH_SPAWNFLAGS = {
  Once: 1 << 0,
  Plus: 1 << 1,
  Silent: 1 << 2,
  StartOff: 1 << 3,
  Clip: 1 << 4,
} as const;

const THINK_INTERVAL = 0.1;

function triggerPushTouch(self: Entity, other: Entity | null, entities: EntitySystem): void {
  if (!other) {
    return;
  }

  // id's trigger_push_touch: the wind sound and the fall-damage reset are for clients only
  if (other.classname === 'grenade' || other.health > 0) {
    const scale = (self.speed || 1000) * 10;
    other.velocity = {
      x: self.movedir.x * scale,
      y: self.movedir.y * scale,
      z: self.movedir.z * scale,
    };

    if (other.classname !== 'grenade' && other.client) {
      // don't take falling damage immediately from this
      other.client.oldvelocity = { ...other.velocity };
      other.client.oldgroundentity = other.groundentity;
      // (3.21 has only PUSH_ONCE: its wind is never silent)
      const silent = entities.ruleset !== 'v321' && (self.spawnflags & PUSH_SPAWNFLAGS.Silent);
      if (!silent && (!other.fly_sound_debounce_time || other.fly_sound_debounce_time < entities.timeSeconds)) {
        other.fly_sound_debounce_time = entities.timeSeconds + 1.5;
        entities.sound(other, 0, 'misc/windfly.wav', 1, 1, 0);
      }
    }
  }

  if (self.spawnflags & PUSH_SPAWNFLAGS.Once) {
    entities.free(self);
  }
}

function toggleSolid(self: Entity): void {
  self.solid = self.solid === Solid.Not ? Solid.Trigger : Solid.Not;
}

function triggerPushInactive(self: Entity, entities: EntitySystem): void {
  if (self.delay > Math.fround(entities.timeSeconds)) {
    entities.scheduleThink(self, entities.timeSeconds + THINK_INTERVAL);
    return;
  }

  self.touch = pushTouch(entities);
  self.think = pushActiveThink(entities);
  entities.scheduleThink(self, entities.timeSeconds + THINK_INTERVAL);
  self.delay = Math.fround(self.nextthink + self.wait);
}

function triggerEffect(self: Entity, entities: EntitySystem): void {
  const f = Math.fround;
  const origin = {
    x: f(f(self.absmin.x + self.absmax.x) * 0.5),
    y: f(f(self.absmin.y + self.absmax.y) * 0.5),
    z: f(f(self.absmin.z + self.absmax.z) * 0.5),
  };
  const step = f(self.speed * f(0.01));
  for (let i = 0; i < 10; i++) {
    origin.z = f(origin.z + f(step * f(i + entities.rng.frandom())));
    entities.multicast(
      self.origin,
      MulticastType.Pvs,
      ServerCommand.temp_entity,
      TempEntity.TUNNEL_SPARKS,
      1,
      { ...origin },
      ZERO_VEC3,
      entities.rng.irandomRange(0x74, 0x7c),
    );
  }
}

function triggerPushActive(self: Entity, entities: EntitySystem): void {
  if (self.delay > Math.fround(entities.timeSeconds)) {
    entities.scheduleThink(self, entities.timeSeconds + THINK_INTERVAL);
    triggerEffect(self, entities);
    return;
  }

  self.touch = undefined;
  self.think = pushInactiveThink(entities);
  entities.scheduleThink(self, entities.timeSeconds + THINK_INTERVAL);
  self.delay = Math.fround(self.nextthink + self.wait);
}

export function registerTriggerPush(registry: SpawnRegistry): void {
  registry.register('trigger_push', (entity, context) => {
    initTrigger(entity, context.keyValues, context.entities.ruleset === 'v321');
    // 3.21's trigger_push has only PUSH_ONCE; Plus, Silent and Start-off are the rerelease's
    if (context.entities.ruleset === 'v321') entity.spawnflags &= PUSH_SPAWNFLAGS.Once;
    // SP_trigger_push precaches the wind sound unless it is silent; a missing index shifts every later one
    if (!(entity.spawnflags & PUSH_SPAWNFLAGS.Silent)) context.entities.soundIndex('misc/windfly.wav');

    const touchHandler = pushTouch(context.entities);
    entity.touch = touchHandler;

    if (!entity.speed) {
      entity.speed = 1000;
    }

    if (entity.spawnflags & PUSH_SPAWNFLAGS.Plus) {
      if (!entity.wait) {
        entity.wait = 10;
      }
      entity.think = pushActiveThink(context.entities);
      context.entities.scheduleThink(entity, context.entities.timeSeconds + THINK_INTERVAL);
      entity.delay = Math.fround(entity.nextthink + entity.wait);
    }

    if (entity.targetname) {
      entity.use = pushUse(context.entities);
      if (entity.spawnflags & PUSH_SPAWNFLAGS.StartOff) {
        entity.solid = Solid.Not;
        entity.touch = undefined;
      }
    } else if (entity.spawnflags & PUSH_SPAWNFLAGS.StartOff) {
      context.warn('trigger_push is START_OFF but not targeted.');
      entity.touch = undefined;
      entity.solid = Solid.Bsp;
      entity.movetype = MoveType.Push;
    }
  });
}

// Thinks, named so a save can restore them.
const pushTouch = bound('entities/triggers/push:touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => triggerPushTouch(self, other, sys));
const pushActiveThink = bound('entities/triggers/push:active', (sys: EntitySystem) => (e: Entity) => triggerPushActive(e, sys));
const pushInactiveThink = bound('entities/triggers/push:inactive', (sys: EntitySystem) => (e: Entity) => triggerPushInactive(e, sys));
const pushUse = bound('entities/triggers/push:use', (sys: EntitySystem): NonNullable<Entity['use']> => (self) => {
  toggleSolid(self);
  self.touch = self.solid === Solid.Trigger ? pushTouch(sys) : undefined;
});

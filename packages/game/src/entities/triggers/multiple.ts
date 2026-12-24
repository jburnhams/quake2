/**
 * trigger_multiple and trigger_once, ported from the rerelease g_trigger.cpp: multi_trigger,
 * Use_Multi, Touch_Multi, trigger_enable, latched_trigger_think, SP_trigger_multiple and
 * SP_trigger_once. A trigger's sound and message are G_UseTargets' (G_PrintActivationMessage): its
 * "sounds" pick its noise, played on the player when it has a message.
 *
 * Not ported: CLIP's gi.clip test (the port makes a CLIP trigger a BSP solid instead).
 */
import { angleVectors } from '@quake2ts/shared';
import { Entity, MoveType, Solid, ServerFlags } from '../entity.js';
import { EntitySystem } from '../system.js';
import { SpawnRegistry } from '../spawn.js';
import { isZeroVector } from '../utils.js';
import { initTrigger, TRIGGER_SPAWNFLAGS, FRAME_TIME_SECONDS } from './common.js';
import { saveables, bound } from '../../save/saveable.js';

/** multi_wait: the wait time has passed, so set back up for another activation. */
function multiWait(self: Entity): void {
  self.nextthink = 0;
}

/**
 * multi_trigger: the trigger was just activated. ent.activator should be set to the activator so
 * it can be held through a delay.
 */
export function multiTrigger(self: Entity, entities: EntitySystem): void {
  if (self.nextthink) return; // already been triggered

  entities.useTargets(self, self.activator);

  if (self.wait > 0) {
    self.think = multiWait;
    entities.scheduleThink(self, entities.timeSeconds + self.wait);
  } else {
    // we can't just remove (self) here, because this is a touch function called while looping
    // through area links...
    self.touch = undefined;
    self.think = multiTrigger_think(entities);
    entities.scheduleThink(self, entities.timeSeconds + FRAME_TIME_SECONDS);
  }
}

/** Use_Multi */
function useMulti(self: Entity, activator: Entity | null, entities: EntitySystem): void {
  if (self.spawnflags & TRIGGER_SPAWNFLAGS.Toggle) {
    self.solid = self.solid === Solid.Trigger ? Solid.Not : Solid.Trigger;
    entities.linkentity(self);
    return;
  }
  self.activator = activator;
  multiTrigger(self, entities);
}

/** Who a trigger answers to (Touch_Multi's and latched_trigger_filter's first checks), and which way they face. */
function triggers(self: Entity, other: Entity): boolean {
  if (other.client) {
    if (self.spawnflags & TRIGGER_SPAWNFLAGS.NotPlayer) return false;
  } else if (other.svflags & ServerFlags.Monster) {
    if (!(self.spawnflags & TRIGGER_SPAWNFLAGS.Monster)) return false;
  } else {
    return false;
  }
  return true;
}

function facing(self: Entity, other: Entity): boolean {
  if (isZeroVector(self.movedir)) return true;
  const { forward } = angleVectors(other.angles);
  return forward.x * self.movedir.x + forward.y * self.movedir.y + forward.z * self.movedir.z >= 0;
}

/** Touch_Multi */
function touchMulti(self: Entity, other: Entity | null, entities: EntitySystem): void {
  if (!other || !triggers(self, other) || !facing(self, other)) return;
  self.activator = other;
  multiTrigger(self, entities);
}

/** trigger_enable */
function triggerEnable(self: Entity, entities: EntitySystem): void {
  self.solid = Solid.Trigger;
  self.use = triggerEnable_use(entities);
  entities.linkentity(self);
}

/** latched_trigger_think: fires its targets each time something goes in or the last thing leaves. */
function latchedTriggerThink(self: Entity, entities: EntitySystem): void {
  self.nextthink = entities.timeSeconds + 0.001;
  entities.scheduleThink(self, self.nextthink);
  let anyInside = false;
  for (const other of entities.findInBox(self.absmin, self.absmax)) {
    if (other.solid === Solid.Not || other.solid === Solid.Trigger) continue; // AREA_SOLID
    if (!triggers(self, other) || !facing(self, other)) continue;
    self.activator = other;
    anyInside = true;
    break;
  }
  if (!!self.count !== anyInside) {
    entities.useTargets(self, self.activator);
    self.count = anyInside ? 1 : 0;
  }
}

/** SP_trigger_multiple */
function spawnTriggerMultiple(entity: Entity, entities: EntitySystem, keyValues: Record<string, string>): void {
  if (entity.sounds === 1) entity.noise_index = entities.soundIndex('misc/secret.wav');
  else if (entity.sounds === 2) entity.noise_index = entities.soundIndex('misc/talk.wav');
  else if (entity.sounds === 3) entity.noise_index = entities.soundIndex('misc/trigger1.wav');

  if (!entity.wait) entity.wait = 0.2;

  initTrigger(entity, keyValues, entities.ruleset === 'v321');

  if (entity.spawnflags & TRIGGER_SPAWNFLAGS.Latched) {
    entity.think = spawnTriggerMultiple_think(entities);
    entity.nextthink = entities.timeSeconds + 0.001;
    entities.scheduleThink(entity, entity.nextthink);
    entity.use = spawnTriggerMultiple_use(entities);
    return;
  }
  entity.touch = spawnTriggerMultiple_touch(entities);

  if (entity.spawnflags & (TRIGGER_SPAWNFLAGS.Triggered | TRIGGER_SPAWNFLAGS.Toggle)) {
    entity.solid = Solid.Not;
    entity.use = spawnTriggerMultiple_use2(entities);
  } else {
    entity.solid = Solid.Trigger;
    entity.use = spawnTriggerMultiple_use3(entities);
  }

  if (entity.spawnflags & TRIGGER_SPAWNFLAGS.Clip) entity.solid = Solid.Bsp;
  entities.linkentity(entity);
}

export function registerTriggerMultiple(registry: SpawnRegistry): void {
  registry.register('trigger_multiple', (entity, context) => spawnTriggerMultiple(entity, context.entities, context.keyValues));
  // SP_trigger_once
  registry.register('trigger_once', (entity, context) => {
    // make old maps work because I messed up on flag assignments here: triggered was on bit 1 when
    // it should have been on bit 4
    if (entity.spawnflags & TRIGGER_SPAWNFLAGS.Monster) {
      entity.spawnflags &= ~TRIGGER_SPAWNFLAGS.Monster;
      entity.spawnflags |= TRIGGER_SPAWNFLAGS.Triggered;
    }
    entity.wait = -1;
    spawnTriggerMultiple(entity, context.entities, context.keyValues);
  });
}

// Callbacks entities hold, named so a save can restore them.
const multiTrigger_think = bound('entities/triggers/multiple:multiTrigger_think', (entities: EntitySystem): NonNullable<Entity['think']> => (entity) => entities.free(entity));
const triggerEnable_use = bound('entities/triggers/multiple:triggerEnable_use', (entities: EntitySystem): NonNullable<Entity['use']> => (s, _other, activator) => useMulti(s, activator ?? null, entities));
const spawnTriggerMultiple_think = bound('entities/triggers/multiple:spawnTriggerMultiple_think', (entities: EntitySystem): NonNullable<Entity['think']> => (self) => latchedTriggerThink(self, entities));
const spawnTriggerMultiple_use = bound('entities/triggers/multiple:spawnTriggerMultiple_use', (entities: EntitySystem): NonNullable<Entity['use']> => (self, _other, activator) => useMulti(self, activator ?? null, entities));
const spawnTriggerMultiple_touch = bound('entities/triggers/multiple:spawnTriggerMultiple_touch', (entities: EntitySystem): NonNullable<Entity['touch']> => (self, other) => touchMulti(self, other, entities));
const spawnTriggerMultiple_use2 = bound('entities/triggers/multiple:spawnTriggerMultiple_use2', (entities: EntitySystem): NonNullable<Entity['use']> => (self) => triggerEnable(self, entities));
const spawnTriggerMultiple_use3 = bound('entities/triggers/multiple:spawnTriggerMultiple_use3', (entities: EntitySystem): NonNullable<Entity['use']> => (self, _other, activator) => useMulti(self, activator ?? null, entities));

saveables('entities/triggers/multiple', { multiWait });

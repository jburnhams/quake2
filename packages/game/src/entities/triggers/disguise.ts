import { Entity, EntityFlags, MoveType, ServerFlags, Solid } from '../entity.js';
import type { SpawnFunction, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { bound, saveable, saveables } from '../../save/saveable.js';

export const SPAWNFLAG_DISGUISE_START_ON = 2;
export const SPAWNFLAG_DISGUISE_REMOVE = 4;

function triggerDisguiseTouch(self: Entity, other: Entity | null): void {
  if (!other?.client) return;
  if (self.spawnflags & SPAWNFLAG_DISGUISE_REMOVE) {
    other.flags &= ~EntityFlags.Disguised;
  } else {
    other.flags |= EntityFlags.Disguised;
  }
}

function triggerDisguiseUse(self: Entity, sys: EntitySystem): void {
  if (self.solid === Solid.Not) {
    self.solid = Solid.Trigger;
  } else {
    self.solid = Solid.Not;
  }
  sys.linkentity(self);
}

/** SP_trigger_disguise (rerelease rogue/g_rogue_newtrig.cpp:172-189) */
export const SP_trigger_disguise: SpawnFunction = (self, context) => {
  const sys = context.entities;
  sys.imageIndex('i_disguise');

  self.solid = (self.spawnflags & SPAWNFLAG_DISGUISE_START_ON) ? Solid.Trigger : Solid.Not;
  self.touch = triggerDisguiseTouch_bound;
  self.use = triggerDisguiseUse_bound(sys);
  self.movetype = MoveType.None;
  self.svflags = ServerFlags.NoClient;

  if (self.model) sys.setModel(self, self.model);
  sys.linkentity(self);
};

export function registerTriggerDisguise(registry: SpawnRegistry): void {
  registry.register('trigger_disguise', SP_trigger_disguise);
}

const triggerDisguiseTouch_bound = saveable<NonNullable<Entity['touch']>>(
  'entities/triggers/disguise:touch',
  (self, other) => triggerDisguiseTouch(self, other),
);
const triggerDisguiseUse_bound = bound(
  'entities/triggers/disguise:use',
  (sys: EntitySystem): NonNullable<Entity['use']> => (self) => triggerDisguiseUse(self, sys),
);

saveables('entities/triggers/disguise', { SP_trigger_disguise });

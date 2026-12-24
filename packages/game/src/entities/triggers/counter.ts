import { Entity } from '../entity.js';
import { EntitySystem } from '../system.js';
import { SpawnRegistry } from '../spawn.js';
import { multiTrigger } from './multiple.js';
import { bound } from '../../save/saveable.js';

const COUNTER_SPAWNFLAGS = {
  NoMessage: 1 << 0,
} as const;

function counterUse(self: Entity, _other: Entity | null, activator: Entity | null, entities: EntitySystem): void {
  if (self.count === 0) {
    return;
  }

  self.count -= 1;

  if (self.count > 0) {
    if (!(self.spawnflags & COUNTER_SPAWNFLAGS.NoMessage) && activator && activator.client) {
        entities.engine.centerprintf?.(activator, `${self.count} more to go...`);
        entities.sound(activator, 0, 'misc/talk1.wav', 1, 1, 0); // CHAN_AUTO
    }
    return;
  }

  if (!(self.spawnflags & COUNTER_SPAWNFLAGS.NoMessage) && activator && activator.client) {
      entities.engine.centerprintf?.(activator, 'Sequence completed!');
      entities.sound(activator, 0, 'misc/talk1.wav', 1, 1, 0); // CHAN_AUTO
  }

  self.activator = activator;
  multiTrigger(self, entities);
}

export function registerTriggerCounter(registry: SpawnRegistry): void {
  registry.register('trigger_counter', (entity, context) => {
    entity.wait = -1;
    if (entity.count === 0) {
      entity.count = 2;
    }

    // (no message of its own: multi_trigger's G_UseTargets prints only one the map gave it)
    entity.use = registerTriggerCounter_use(context.entities);
  });
}

// Callbacks entities hold, named so a save can restore them.
const registerTriggerCounter_use = bound('entities/triggers/counter:registerTriggerCounter_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, other, activator) => counterUse(self, other, activator ?? other, sys));

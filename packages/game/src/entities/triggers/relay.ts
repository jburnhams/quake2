/** trigger_relay (g_trigger.cpp): fires its targets when used. NO_SOUND silences its message's noise. */
import { Entity } from '../entity.js';
import { SpawnRegistry } from '../spawn.js';

const RELAY_SPAWNFLAGS = {
  NoSound: 1 << 0,
} as const;

export function registerTriggerRelay(registry: SpawnRegistry): void {
  registry.register('trigger_relay', (entity, context) => {
    if (entity.spawnflags & RELAY_SPAWNFLAGS.NoSound) {
      entity.noise_index = -1;
    }

    // trigger_relay_use (crosslevel_flags are not ported); its message and sound are G_UseTargets'
    entity.use = (self, _other, activator) => context.entities.useTargets(self, activator ?? null);
  });
}

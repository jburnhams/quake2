/**
 * trigger_key, ported from the rerelease g_trigger.cpp: a relay that fires its targets only for a
 * player carrying the key named by its "item" key, and takes the key. Without the key it says so
 * and plays misc/keytry.wav, at most every five seconds.
 */
import type { KeyId } from '../../inventory/playerInventory.js';
import { findItemByClassname } from '../items/spawnItem.js';
import { Entity } from '../entity.js';
import type { EntitySystem } from '../system.js';
import type { SpawnRegistry } from '../spawn.js';
import { bound } from '../../save/saveable.js';

const CHAN_AUTO = 0;
const ATTN_NORM = 1;

function triggerKeyUse(self: Entity, activator: Entity | null, sys: EntitySystem): void {
  if (!self.item) return;
  if (!activator?.client) return;

  const keys = activator.client.inventory.keys as Set<KeyId>;
  // the port stores the coloured keys as key_blue..key_yellow, where the game's classnames are key_blue_key
  const key = self.item.replace(/^(key_(?:blue|red|green|yellow))_key$/, '$1') as KeyId;
  if (!keys.has(key)) {
    if (sys.timeSeconds < self.touch_debounce_time) return;
    self.touch_debounce_time = sys.timeSeconds + 5;
    sys.engine.centerprintf?.(activator, `You need the ${findItemByClassname(self.item, sys)?.use_name ?? self.item}`);
    sys.sound(activator, CHAN_AUTO, 'misc/keytry.wav', 1, ATTN_NORM, 0);
    return;
  }

  sys.sound(activator, CHAN_AUTO, 'misc/keyuse.wav', 1, ATTN_NORM, 0);
  // single player: the activator gives up the key (coop's sharing is not ported)
  keys.delete(key);

  sys.useTargets(self, activator);
  self.use = undefined;
}

export function registerTriggerKey(registry: SpawnRegistry): void {
  // SP_trigger_key
  registry.register('trigger_key', (self, context) => {
    const sys = context.entities;
    const item = context.keyValues.item;
    if (!item) {
      context.warn(`${self.classname}: no key item`);
      return;
    }
    if (!findItemByClassname(item, sys)) {
      context.warn(`${self.classname}: item ${item} not found`);
      return;
    }
    self.item = item;

    if (!self.target) {
      context.warn(`${self.classname}: no target`);
      return;
    }

    sys.soundIndex('misc/keytry.wav');
    sys.soundIndex('misc/keyuse.wav');

    self.use = registerTriggerKey_use(sys);
  });
}

// Callbacks entities hold, named so a save can restore them.
const registerTriggerKey_use = bound('entities/triggers/key:registerTriggerKey_use', (sys: EntitySystem): NonNullable<Entity['use']> => (e, _other, activator) => triggerKeyUse(e, activator ?? null, sys));

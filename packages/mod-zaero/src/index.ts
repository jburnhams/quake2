import type { GameModPlugin } from '@quake2ts/game';
import { ZAERO_ITEMS } from './items.js';
import { registerZaeroEntities } from './entities.js';
import { registerZaeroMonsters } from './monsters.js';

export { ZAERO_ITEMS } from './items.js';
export { registerZaeroEntities } from './entities.js';
export { registerZaeroMonsters } from './monsters.js';

/**
 * Zaero (Team Evolve) game mod plugin for `@quake2ts/game`.
 *
 * Ports Zaero's custom keys, weapons, ammo, props, security cameras, barriers,
 * tripbombs, and monsters (Sentien, Hound, Handler, Autocannon, Z-Boss) cleanly
 * behind the {@link GameModPlugin} interface.
 */
export const zaeroPlugin: GameModPlugin = {
  id: 'zaero',
  name: 'Zaero',
  items: ZAERO_ITEMS,
  registerSpawns(registry) {
    registerZaeroEntities(registry);
    registerZaeroMonsters(registry);
  },
};

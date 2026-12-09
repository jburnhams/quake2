import type { GameModPlugin } from '@quake2ts/game';
import { registerSmdEntities } from './entities.js';
import { registerSmdMonsters } from './sentrybot.js';

export { registerSmdEntities } from './entities.js';
export { registerSmdMonsters, SP_monster_sentrybot } from './sentrybot.js';

/**
 * Slight Mechanical Destruction (SMD, Lazarus-based) game mod plugin for `@quake2ts/game`.
 */
export const smdPlugin: GameModPlugin = {
  id: 'smd',
  name: 'Slight Mechanical Destruction',
  registerSpawns(registry) {
    registerSmdEntities(registry);
    registerSmdMonsters(registry);
  },
};

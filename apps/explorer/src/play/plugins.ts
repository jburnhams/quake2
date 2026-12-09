import { GamePluginRegistry, type GameModPlugin } from '@quake2ts/game';
import { zaeroPlugin } from '@quake2ts/mod-zaero';
import { smdPlugin } from '@quake2ts/mod-smd';

const registry = new GamePluginRegistry();
registry.register(zaeroPlugin);
registry.register(smdPlugin);

/** Returns the active mod plugins for a given Quake II `gamedir` id (e.g. `'zaero'`, `'smd'`). */
export function pluginsForGame(gameId?: string | null): GameModPlugin[] {
  if (!gameId) return [];
  return registry.resolve(gameId);
}

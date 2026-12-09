import { describe, it, expect } from 'vitest';
import { createGame, findItemByClassname, spawnEntityFromDictionary, type GameEngine, type GameImports } from '@quake2ts/game';
import { zaeroPlugin, ZAERO_ITEMS } from '../src/index.js';

function makeGame() {
  const imports: Partial<GameImports> = {
    trace: () => ({
      allsolid: false,
      startsolid: false,
      fraction: 1,
      endpos: { x: 0, y: 0, z: 0 },
      plane: null,
      surfaceFlags: 0,
      contents: 0,
      ent: null,
    }),
    pointcontents: () => 0,
    linkentity: () => {},
    unlinkentity: () => {},
    multicast: () => {},
    unicast: () => {},
    configstring: () => {},
    serverCommand: () => {},
  };
  const engine: GameEngine = {
    trace: () => undefined,
    modelIndex: () => 1,
    soundIndex: () => 1,
    sound: () => {},
    imageIndex: () => 1,
    configstring: () => {},
  };
  return createGame(imports, engine, { gravity: { x: 0, y: 0, z: -800 }, plugins: [zaeroPlugin] });
}

describe('@quake2ts/mod-zaero', () => {
  it('registers all Zaero items, keys, entities, and monsters', () => {
    const game = makeGame();
    for (const item of ZAERO_ITEMS) {
      expect(findItemByClassname(item.classname, game.entities)?.use_name).toBe(item.useName);
      expect(game.entities.getSpawnFunction(item.classname)).toBeDefined();
    }

    for (const cls of [
      'misc_securitycamera',
      'misc_crate',
      'misc_crate_medium',
      'misc_crate_small',
      'misc_seat',
      'misc_commdish',
      'misc_ired',
      'func_barrier',
      'target_zboss_target',
      'monster_sentien',
      'monster_hound',
      'monster_handler',
      'monster_zboss',
      'monster_autocannon',
      'monster_autocannon_floor',
    ]) {
      expect(game.entities.getSpawnFunction(cls), cls).toBeDefined();
    }
  });

  it('spawns trigger_key for Zaero custom keys with zero warnings', () => {
    const game = makeGame();
    const warnings: string[] = [];
    const ent = spawnEntityFromDictionary(
      { classname: 'trigger_key', item: 'key_clearancepass', target: 'door1' },
      {
        registry: { get: (c: string) => game.entities.getSpawnFunction(c) } as never,
        entities: game.entities,
        onWarning: (m) => warnings.push(m),
      },
    );
    expect(ent).not.toBeNull();
    expect(warnings).toEqual([]);
  });
});

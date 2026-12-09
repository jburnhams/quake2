import { describe, it, expect, vi } from 'vitest';
import {
  createGame,
  findItemByClassname,
  GamePluginRegistry,
  ItemFlag,
  type GameEngine,
  type GameImports,
  type GameModPlugin,
} from '../../src/index.js';

function createTestImports(): { imports: Partial<GameImports>; engine: GameEngine } {
  return {
    imports: {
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
    },
    engine: {
      trace: () => undefined,
      modelIndex: () => 1,
      soundIndex: () => 1,
      sound: () => {},
      imageIndex: () => 1,
      configstring: () => {},
    },
  };
}

describe('GameModPlugin system', () => {
  it('resolves plugins case-insensitively by id and alias', () => {
    const registry = new GamePluginRegistry();
    const plugin: GameModPlugin = {
      id: 'zaero',
      name: 'Zaero',
      aliases: ['zaero_sp'],
    };
    registry.register(plugin);

    expect(registry.get('ZAERO')).toBe(plugin);
    expect(registry.get('zaero_sp')).toBe(plugin);
    expect(registry.resolve('zaero')).toEqual([plugin]);
    expect(registry.resolve('unknown')).toEqual([]);
    expect(registry.list()).toEqual([plugin]);
  });

  it('registers plugin items, entity spawns, and lifecycle hooks isolated per game instance', () => {
    const onInit = vi.fn();
    const onShutdown = vi.fn();
    const spawnFn = vi.fn();

    const plugin: GameModPlugin = {
      id: 'testmod',
      name: 'Test Mod',
      items: [
        {
          classname: 'key_custom_pass',
          useName: 'Custom Pass',
          worldModel: 'models/items/keys/pass/tris.md2',
          flags: ItemFlag.Key | ItemFlag.StayCoop,
        },
      ],
      registerSpawns(registry) {
        registry.register('monster_custom', spawnFn);
      },
      onInit,
      onShutdown,
    };

    const { imports, engine } = createTestImports();
    const modded = createGame(imports, engine, {
      gravity: { x: 0, y: 0, z: -800 },
      plugins: [plugin],
    });
    const vanilla = createGame(imports, engine, {
      gravity: { x: 0, y: 0, z: -800 },
    });

    expect(onInit).toHaveBeenCalledTimes(1);
    expect(onInit).toHaveBeenCalledWith(modded);
    expect(modded.entities.getSpawnFunction('monster_custom')).toBe(spawnFn);
    expect(modded.entities.getSpawnFunction('key_custom_pass')).toBeDefined();
    expect(findItemByClassname('key_custom_pass', modded.entities)?.use_name).toBe('Custom Pass');

    // Vanilla game instance is completely isolated from the plugin
    expect(vanilla.entities.getSpawnFunction('monster_custom')).toBeUndefined();
    expect(findItemByClassname('key_custom_pass', vanilla.entities)).toBeUndefined();

    modded.shutdown();
    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith(modded);
  });
});

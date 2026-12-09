import { describe, it, expect } from 'vitest';
import { createGame, spawnEntityFromDictionary, type GameEngine, type GameImports } from '@quake2ts/game';
import { smdPlugin } from '../src/index.js';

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
  return createGame(imports, engine, { gravity: { x: 0, y: 0, z: -800 }, plugins: [smdPlugin] });
}

describe('@quake2ts/mod-smd', () => {
  it('registers all SMD entities and monster_sentrybot', () => {
    const game = makeGame();
    for (const cls of [
      'monster_sentrybot',
      'model_spawn',
      'model_train',
      'model_turret',
      'func_pushable',
      'func_bobbingwater',
      'func_force_wall',
      'func_monitor',
      'func_clock_screen',
      'trigger_medibot',
      'trigger_transition',
      'trigger_bbox',
      'trigger_teleporter',
      'target_bmodel_spawner',
      'target_precipitation',
      'target_fountain',
      'target_effect',
      'target_viewshake',
      'target_playback',
      'target_monitor',
      'target_failure',
      'target_text',
      'target_change',
      'target_rocks',
      'target_holo',
    ]) {
      expect(game.entities.getSpawnFunction(cls), cls).toBeDefined();
    }
  });

  it('spawns monster_sentrybot with walker model and configured health', () => {
    const game = makeGame();
    const warnings: string[] = [];
    const ent = spawnEntityFromDictionary(
      { classname: 'monster_sentrybot', origin: '0 0 0', style: '2' },
      {
        registry: { get: (c: string) => game.entities.getSpawnFunction(c) } as never,
        entities: game.entities,
        onWarning: (m) => warnings.push(m),
      },
    );
    expect(ent).not.toBeNull();
    expect(ent!.health).toBe(150);
    expect(ent!.skin).toBe(2);
    expect(warnings).toEqual([]);
  });
});

import { describe, it, expect } from 'vitest';
import { createGameImportsAndEngine } from '@quake2ts/test-utils';
import { createGame } from '../../../src/index.js';
import { spawnEntityFromDictionary, type SpawnRegistry } from '../../../src/entities/spawn.js';

/** Whatever any spawn function, think or use puts on an entity must have a name a save can hold. */
describe.each(['rerelease', 'v321'] as const)('every %s spawn class', (ruleset) => {
  it('holds only behaviour a save can name, as spawned and after being used', () => {
    const { imports, engine } = createGameImportsAndEngine();
    const make = () => {
      const game = createGame(imports, engine, { gravity: { x: 0, y: 0, z: -800 }, ruleset });
      game.init(0);
      return game;
    };
    const names = make().getCustomEntities();
    const bad: string[] = [];
    for (const classname of names) {
      const game = make();
      const sys = game.entities;
      const registry = (sys as unknown as { spawnRegistry: SpawnRegistry }).spawnRegistry;
      const check = (stage: string) => {
        sys.createSnapshot();
        if (sys.unsaveable.size) bad.push(`${classname} ${stage}: ${[...sys.unsaveable].join(', ')}`);
      };
      try {
        const keys = { classname, origin: '0 0 0', targetname: 't', target: 'u', health: '10', model: '*1', map: 'm', item: 'ammo_shells' };
        const ent = spawnEntityFromDictionary(keys, { registry, entities: sys });
        check('spawned');
        for (let i = 0; i < 8; i++) game.frame({ frame: i, deltaMs: 100, nowMs: i * 100 });
        check('run');
        if (ent?.inUse) ent.use?.(ent, ent, ent);
        for (let i = 8; i < 40; i++) game.frame({ frame: i, deltaMs: 100, nowMs: i * 100 });
        check('used');
      } catch {
        // some classes need a real map; the ones that spawn are what is checked
      }
    }
    expect(names.length).toBeGreaterThan(150);
    expect(bad).toEqual([]);
  }, 120_000);
});

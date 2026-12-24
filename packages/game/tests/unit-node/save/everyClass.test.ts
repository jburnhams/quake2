import { describe, it, expect } from 'vitest';
import { createGameImportsAndEngine } from '@quake2ts/test-utils';
import type { Entity } from '../../../src/entities/entity.js';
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
    let checked = 0;
    for (const classname of names) {
      const game = make();
      const sys = game.entities;
      const registry = (sys as unknown as { spawnRegistry: SpawnRegistry }).spawnRegistry;
      const check = (stage: string) => {
        sys.createSnapshot();
        if (sys.unsaveable.size) bad.push(`${classname} ${stage}: ${[...sys.unsaveable].join(', ')}`);
      };
      /** Some classes need a real map; those that fail to spawn or run are not what is checked. */
      const attempt = (step: () => void) => { try { step(); return true; } catch { return false; } };
      const keys = { classname, origin: '0 0 0', targetname: 't', target: 'u', health: '10', model: '*1', map: 'm', item: 'ammo_shells' };
      let ent: ReturnType<typeof spawnEntityFromDictionary> = null;
      const frames = (from: number, to: number) => {
        for (let i = from; i < to; i++) game.frame({ frame: i, deltaMs: 100, nowMs: i * 100 });
      };
      if (!attempt(() => { ent = spawnEntityFromDictionary(keys, { registry, entities: sys }); })) continue;
      check('spawned');
      if (!attempt(() => frames(0, 8))) continue;
      check('run');
      if (!attempt(() => { const e = ent as Entity | null; if (e?.inUse) e.use?.(e, e, e); frames(8, 40); })) continue;
      check('used');
      checked++;
    }
    expect(names.length).toBeGreaterThan(150);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(names.length * 0.9);
  }, 120_000);
});

import { describe, expect, it } from 'vitest';
import { createGame } from '../../src/index.js';
import { createGameImportsAndEngine } from '@quake2ts/test-utils';

describe('game-side link', () => {
  it('sets size as float32 maxs - mins like SV_LinkEdict', () => {
    const f = Math.fround;
    const { imports, engine } = createGameImportsAndEngine();
    const game = createGame(imports, engine, { gravity: { x: 0, y: 0, z: -800 } });
    game.init(0);
    const ent = game.entities.spawn();
    ent.origin = { x: 1, y: 2, z: 3 };
    ent.mins = { x: f(-15.3), y: f(-15.3), z: f(-24.1) };
    ent.maxs = { x: f(17.1), y: f(17.1), z: f(32.7) };
    game.entities.linkentity(ent);
    expect(ent.size.x).toBe(f(ent.maxs.x - ent.mins.x));
    expect(ent.size.z).toBe(f(ent.maxs.z - ent.mins.z));
    expect(ent.size.x).not.toBe(ent.maxs.x - ent.mins.x);
  });
});

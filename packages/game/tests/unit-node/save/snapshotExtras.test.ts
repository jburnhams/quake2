import { describe, it, expect } from 'vitest';
import { createGameImportsAndEngine } from '@quake2ts/test-utils';
import { RenderFx } from '@quake2ts/shared';
import { Solid, type Entity } from '../../../src/entities/entity.js';
import { createGame, parseSaveFile } from '../../../src/index.js';

const make = (ruleset: 'rerelease' | 'v321' = 'rerelease') => {
  const { imports, engine } = createGameImportsAndEngine();
  // no host area query, so findInBox reads the entity system's own grid
  const game = createGame({ ...imports, areaEdicts: () => null }, engine, { gravity: { x: 0, y: 0, z: -800 }, ruleset });
  game.init(0);
  return game;
};

describe('level fields a save keeps with its module state', () => {
  const played = () => {
    const game = make();
    const sys = game.entities;
    const boss = sys.spawn();
    Object.assign(sys.level, { mapname: 'jail5', total_monsters: 7, killed_monsters: 2, disguise_violation_time: 3.5, disguise_violator: boss });
    sys.level.health_bar_entities = [null, boss, null, null];
    return { game, boss };
  };

  it('restores them, through a serialized save', () => {
    const { game, boss } = played();
    const text = JSON.stringify(game.createSave('jail5', 1, 0));
    const loaded = make();
    loaded.loadSave(parseSaveFile(text));
    const level = loaded.entities.level as unknown as Record<string, unknown>;
    expect(level).toMatchObject({ mapname: 'jail5', total_monsters: 7, killed_monsters: 2, disguise_violation_time: 3.5 });
    expect((level.disguise_violator as Entity).index).toBe(boss.index);
    expect(loaded.entities.level.health_bar_entities.map((e) => e?.index ?? null)).toEqual([null, boss.index, null, null]);
  });

  it('adds no key to `level`, which an older build would refuse by its checksum', () => {
    const keys = Object.keys(played().game.createSave('jail5', 1, 0).entities.level);
    for (const name of ['mapname', 'total_monsters', 'killed_monsters', 'disguise_violation_time', 'disguise_violator', 'health_bar_indices']) {
      expect(keys).not.toContain(name);
    }
  });

  it.each([5, 'x', { 0: 1 }, [1, {}]])('skips health bars that are not entities (%j)', (bars) => {
    const save = JSON.parse(JSON.stringify(played().game.createSave('jail5', 1, 0)));
    delete save.checksum;
    save.entities.modules.levelExtras.health_bar_entities = bars;
    const loaded = make();
    expect(() => loaded.loadSave(parseSaveFile(save))).not.toThrow();
    expect(loaded.entities.level.health_bar_entities.every((e) => e === null)).toBe(true);
    expect((loaded.entities.level as { total_monsters?: number }).total_monsters).toBe(7);
  });
});

describe('snapshotOrder', () => {
  /** createSave, then a different future, then back: what the next steps would see. */
  const roundTrip = (game: ReturnType<typeof make>, future: () => void) => {
    const save = game.createSave('test', 1, 0, { checksum: false });
    const order = game.entities.snapshotOrder();
    future();
    game.loadSave(save);
    game.entities.restoreOrder(order);
  };

  it('keeps what was written to a freed slot for the next entity', () => {
    const game = make();
    const sys = game.entities;
    const gone = sys.spawn();
    const slot = gone.index;
    sys.freeImmediate(gone);
    gone.renderfx |= RenderFx.IrVisible;
    const clean = sys.spawn();
    sys.freeImmediate(clean); // the same slot again
    clean.renderfx |= RenderFx.IrVisible;
    roundTrip(game, () => {
      const other = sys.spawn();
      other.renderfx = 0;
      other.style = 9;
      sys.freeImmediate(other);
      const higher = [sys.spawn(), sys.spawn()][1]!;
      sys.freeImmediate(higher);
      higher.style = 9;
    });
    const next = sys.spawn();
    expect(next.index).toBe(slot);
    expect(next.renderfx).toBe(RenderFx.IrVisible);
    expect(next.style).toBe(0);
    // a slot only the discarded run reached is clean too
    sys.spawn();
    expect(sys.spawn().style).toBe(0);
  });

  it.each(['v321', 'rerelease'] as const)('restores level.current_entity (%s)', (ruleset) => {
    const game = make(ruleset);
    const sys = game.entities;
    sys.spawn();
    game.frame({ frame: 1, deltaMs: 100, nowMs: 100 });
    const current = sys.currentEntity?.index ?? null;
    if (ruleset === 'v321') expect(current).not.toBeNull();
    roundTrip(game, () => {
      sys.spawn();
      game.frame({ frame: 2, deltaMs: 100, nowMs: 200 });
      if (ruleset === 'rerelease') sys.currentEntity = sys.world;
    });
    expect(sys.currentEntity?.index ?? null).toBe(current);
  });

  it('keeps the order of the fallback grid', () => {
    const game = make();
    const sys = game.entities;
    const [a, b] = [0, 1].map(() => {
      const e = sys.spawn();
      e.solid = Solid.Trigger;
      e.mins = { x: -8, y: -8, z: -8 };
      e.maxs = { x: 8, y: 8, z: 8 };
      sys.linkentity(e);
      return e;
    }) as [Entity, Entity];
    const hits = () => sys.findInBox({ x: -16, y: -16, z: -16 }, { x: 16, y: 16, z: 16 }).map((e) => e.index);
    expect(hits()).toEqual([a.index, b.index]);
    sys.linkentity(a); // to the back of its cells
    expect(hits()).toEqual([b.index, a.index]);
    roundTrip(game, () => sys.linkentity(b));
    expect(hits()).toEqual([b.index, a.index]);
  });
});

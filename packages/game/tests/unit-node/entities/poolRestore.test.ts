import { describe, expect, it } from 'vitest';
import { EntityPool } from '../../../src/entities/pool.js';

describe('EntityPool.restore', () => {
  it('clears every slot ever used, and only those it has to', () => {
    const pool = new EntityPool(16);
    const first = pool.spawn();
    const snapshot = pool.createSnapshot();
    const later = [pool.spawn(), pool.spawn()];
    later[1]!.health = 50;
    later[1]!.freetime = 3;
    pool.freeImmediate(later[0]!);

    pool.restore(snapshot);
    expect(pool.count).toBe(first.index + 1);
    for (const e of later) expect([e.inUse, e.health, e.freetime, e.spawn_count]).toEqual([false, 0, 0, 0]);
    expect(first.inUse).toBe(true);
  });

  it('takes a snapshot that uses slots this pool never has', () => {
    const full = new EntityPool(16);
    full.spawn();
    full.spawn();
    const fresh = new EntityPool(16);
    fresh.restore(full.createSnapshot());
    expect(fresh.createSnapshot()).toEqual(full.createSnapshot());
  });

  it('refuses a bad edict count without spoiling later loads', () => {
    const pool = new EntityPool(16);
    const good = pool.createSnapshot();
    for (const numEdicts of [17, -1, 1.5]) expect(() => pool.restore({ ...good, numEdicts })).toThrow('numEdicts');
    expect(() => pool.restore({ ...good, freeTimes: [[99, 1, 1]] })).toThrow('freeTimes');
    pool.restore(good);
    expect(pool.createSnapshot()).toEqual(good);
  });
});

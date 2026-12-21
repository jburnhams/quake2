import { describe, expect, it, vi } from 'vitest';
import { Glibc321Random } from '../../../src/random321.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import { DeadFlag, type Entity } from '../../../src/entities/entity.js';
import { floorWorld } from './floorWorld.js';

const soldier = '{ "classname" "monster_soldier" "origin" "0 0 40" "angle" "0" }';

describe('classic soldier gib ordering', () => {
  it('uses the retail four gibs then head, consuming exactly 45 rand draws', () => {
    const { entities, spawned, run, player } = floorWorld(soldier, { ruleset: 'v321' });
    run(0.1);
    const target = spawned[0]!;
    const attacker = player({ x: 200, y: 0, z: 24 });
    const rand = vi.spyOn(entities.rng as Glibc321Random, 'rand');
    const gibs: Entity[] = [];
    const spawn = entities.spawn.bind(entities);
    vi.spyOn(entities, 'spawn').mockImplementation(() => {
      const entity = spawn();
      gibs.push(entity);
      return entity;
    });
    target.health = -65;
    target.gib_health = -30;
    target.die!(target, attacker, attacker, 65,
      { x: target.origin.x + 100, y: target.origin.y, z: target.origin.z + 100 }, DamageMod.HG_SPLASH, entities);
    if (process.env.Q2TS_GIB_DEBUG) console.log('gib result', { health: target.health, threshold: target.gib_health, model: target.model, models: gibs.map((g) => ({ model: g.model, classname: g.classname })), draws: rand.mock.calls.length });
    expect(target.deadflag).toBe(DeadFlag.Dead);
    expect(rand).toHaveBeenCalledTimes(45);
    expect(gibs.map((g) => g.model)).toEqual([
      'models/objects/gibs/sm_meat/tris.md2',
      'models/objects/gibs/sm_meat/tris.md2',
      'models/objects/gibs/sm_meat/tris.md2',
      'models/objects/gibs/chest/tris.md2',
    ]);
    expect(target.deadflag).toBe(DeadFlag.Dead);
    expect(rand).toHaveBeenCalledTimes(45);
  });
});

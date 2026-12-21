/**
 * The rerelease soldier (m_soldier.cpp) run through the real frame loop on the analytic floor
 * world: each variant's spawn, its sight of a player and the shots it fires, its pain and its
 * death. Its exact behaviour tick by tick is the rerelease lockstep's (oracle/tests/rgame.oracle.test.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import { ServerCommand } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../../../../src/combat/damage.js';
import { DamageMod } from '../../../../src/combat/damageMods.js';
import { DeadFlag, MoveType, ServerFlags, Solid, type Entity } from '../../../../src/entities/entity.js';
import { MZ2 } from '../../../../src/entities/monsters/flash.js';
import { floorWorld } from '../../ai/floorWorld.js';

const at = (classname: string, x = 0, angle = 0, extra = '') =>
  `{ "classname" "${classname}" "origin" "${x} 0 40" "angle" "${angle}" ${extra} }`;

/** Hurts `targ` from the world, as a shot would. */
function hurt(targ: Entity, damage: number, entities: ReturnType<typeof floorWorld>['entities'], mod = DamageMod.UNKNOWN, point = targ.origin) {
  const world = entities.world as unknown as Damageable;
  T_Damage(targ as unknown as Damageable, world, world, { x: 1, y: 0, z: 0 }, point, { x: 0, y: 0, z: 0 }, damage, 0, 0, mod,
    entities.timeSeconds, entities.multicast.bind(entities), undefined, entities);
}

/** The muzzle flash ids multicast so far. */
function flashes(multicast: { mock: { calls: unknown[][] } }): number[] {
  return multicast.mock.calls
    .filter((c) => c[2] === ServerCommand.muzzleflash2 || c[2] === ServerCommand.muzzleflash3)
    .map((c) => c[4] as number);
}

describe('monster_soldier and its variants', () => {
  it.each([
    ['monster_soldier_light', 0, 0, 20],
    ['monster_soldier', 2, 2, 30],
    ['monster_soldier_ss', 4, 4, 40],
    ['monster_soldier_ripper', 6, 0, 50],
    ['monster_soldier_hypergun', 8, 2, 60],
    ['monster_soldier_lasergun', 10, 4, 70],
  ])('%s spawns with skin %i, weapon %i and %i health, as the rerelease does', (classname, skin, count, health) => {
    const { spawned } = floorWorld(at(classname));
    const m = spawned[0]!;
    expect(m.classname).toBe(classname);
    expect(m.skin).toBe(skin);
    expect(m.count).toBe(count);
    expect(m.health).toBe(health);
    expect(m.max_health).toBe(health);
    expect(m.gib_health).toBe(-30);
    expect(m.style).toBe(classname.endsWith('ripper') || classname.endsWith('hypergun') || classname.endsWith('lasergun') ? 1 : 0);
    expect(m.movetype).toBe(MoveType.Step);
    expect(m.solid).toBe(Solid.BoundingBox);
    expect(m.mins).toEqual({ x: -16, y: -16, z: -24 });
    expect(m.maxs).toEqual({ x: 16, y: 16, z: 32 });
  });

  it('is left out of deathmatch', () => {
    const { spawned, entities } = floorWorld(at('monster_soldier'), { deathmatch: true });
    expect(spawned[0]?.inUse ?? false).toBe(false);
    expect(entities.findByClassname('monster_soldier')).toHaveLength(0);
  });

  it('starts standing on a random frame of its stand', () => {
    const { spawned, run } = floorWorld(at('monster_soldier'));
    const m = spawned[0]!;
    run(0.1);
    const move = m.monsterinfo.current_move!;
    expect(m.frame).toBeGreaterThanOrEqual(move.firstframe);
    expect(m.frame).toBeLessThanOrEqual(move.lastframe);
  });

  it('a light soldier that sees the player fires blaster bolts at him', () => {
    const { entities, spawned, run, player, imports } = floorWorld(at('monster_soldier_light'));
    const m = spawned[0]!;
    run(0.1);
    const p = player({ x: 300, y: 0, z: 0 });
    let bolts = 0;
    for (let t = 0; t < 4 && !bolts; t += 0.025) {
      run(0.025);
      bolts = entities.findByClassname('bolt').length;
    }
    expect(m.enemy).toBe(p);
    expect(bolts).toBeGreaterThan(0);
    const bolt = entities.findByClassname('bolt')[0]!;
    expect(bolt.owner).toBe(m);
    // the bolt flies at the player
    expect(bolt.velocity.x).toBeGreaterThan(0);
    expect(flashes(imports.multicast).some((id) => id >= MZ2.SOLDIER_BLASTER_1 && id <= MZ2.SOLDIER_BLASTER_9 || id === MZ2.SOLDIER_BLASTER_3)).toBe(true);
  });

  it('a shotgun soldier fires with its shotgun flash', () => {
    const { spawned, run, player, imports } = floorWorld(at('monster_soldier'));
    run(0.1);
    player({ x: 300, y: 0, z: 0 });
    run(4);
    const shotgun = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => MZ2[`SOLDIER_SHOTGUN_${i}` as keyof typeof MZ2]);
    expect(flashes(imports.multicast).some((id) => shotgun.includes(id))).toBe(true);
    expect(spawned[0]!.dmg).toBe(1); // [Paril-KEX] he must cock the shotgun
  });

  it('takes its pain on its next think, not in T_Damage, and gets angry at whoever hurt it', () => {
    const { entities, spawned, run, player } = floorWorld(at('monster_soldier', 0, 180));
    const m = spawned[0]!;
    run(0.1);
    const p = player({ x: 300, y: 0, z: 0 });
    // the player is behind it, so it has not seen him
    run(0.1);
    expect(m.enemy).toBeNull();
    const stand = m.monsterinfo.current_move;
    const world = entities.world as unknown as Damageable;
    T_Damage(m as unknown as Damageable, p as unknown as Damageable, p as unknown as Damageable, { x: 1, y: 0, z: 0 }, m.origin,
      { x: 0, y: 0, z: 0 }, 5, 0, 0, DamageMod.BLASTER, entities.timeSeconds, entities.multicast.bind(entities), undefined, entities);
    void world;
    // id doubles a player's first hit on a monster that has no enemy (the surprise bonus)
    expect(m.health).toBe(20);
    expect(m.enemy).toBe(p);
    expect(m.monsterinfo.damage_blood).toBe(10);
    run(0.025);
    expect(m.monsterinfo.damage_blood).toBe(0);
    expect(m.monsterinfo.current_move).not.toBe(stand);
    expect(entities.engine.sound).toHaveBeenCalledWith(m, expect.anything(), 'soldier/solpain1.wav', 1, expect.anything(), 0);
  });

  it('dies into a death animation, then lies as a dead monster', () => {
    const { entities, spawned, run } = floorWorld(at('monster_soldier'));
    const m = spawned[0]!;
    run(0.1);
    hurt(m, 35, entities);
    run(0.025);
    expect(m.deadflag).toBe(DeadFlag.Dead);
    expect(m.takedamage).toBe(true);
    expect(entities.engine.sound).toHaveBeenCalledWith(m, expect.anything(), 'soldier/soldeth1.wav', 1, expect.anything(), 0);
    run(3);
    expect(m.svflags & ServerFlags.DeadMonster).toBeTruthy();
    expect(m.maxs.z).toBeLessThan(32);
  });

  it('keeps classic death-5 collision until its end, without the rerelease early shrink', () => {
    const ruleset = 'v321' as const;
    const { entities, spawned, run } = floorWorld(at('monster_soldier_ss'), { ruleset });
    const m = spawned[0]!;
    run(0.1);
    vi.spyOn(entities.rng, 'irandom').mockImplementation((n) => n === 5 ? 3 : n);
    hurt(m, 45, entities, DamageMod.UNKNOWN, { ...m.origin, z: m.origin.z + 100 });
    expect(m.monsterinfo.current_move?.firstframe).toBe(441);
    do { run(0.1); } while (m.frame < 449);
    expect(m.svflags & ServerFlags.DeadMonster).toBeFalsy();
    expect(m.maxs.z).toBe(32);
    m.monsterinfo.current_move?.endfunc?.(m, entities);
    expect(m.svflags & ServerFlags.DeadMonster).toBeTruthy();
    expect(m.maxs.z).toBe(-8);
  });

  it('is gibbed below its gib health: gibs fly and the soldier becomes its head', () => {
    const { entities, spawned, run } = floorWorld(at('monster_soldier'));
    const m = spawned[0]!;
    run(0.1);
    hurt(m, 80, entities);
    run(0.025);
    expect(entities.findByClassname('gib').length).toBeGreaterThan(0);
    expect(m.deadflag).toBe(DeadFlag.Dead);
    expect(entities.engine.sound).toHaveBeenCalledWith(m, expect.anything(), 'misc/udeath.wav', 1, expect.anything(), 0);
  });
});

describe('classic soldier sight attack selection', () => {
  function sightAt(distance: number, roll: number, walls?: number[]) {
    const { entities, spawned, player } = floorWorld(at('monster_soldier'), { ruleset: 'v321', walls });
    const m = spawned[0]!;
    const target = player({ x: distance, y: 0, z: 0 });
    m.enemy = target;
    const rng = vi.spyOn(entities.rng, 'frandom').mockReturnValue(roll);
    const before = m.monsterinfo.current_move;
    m.monsterinfo.sight?.(m, target, entities);
    return { m, before, rng };
  }

  it('does not draw or select attack-6 before RANGE_MID (500 units)', () => {
    const { m, before, rng } = sightAt(499, 0.9);
    expect(m.monsterinfo.current_move).toBe(before);
    expect(rng).toHaveBeenCalledTimes(1);
  });

  it('uses the classic 50% roll at RANGE_MID (500 units) without a visibility gate', () => {
    const { m, rng } = sightAt(500, 0.6, [250]);
    expect(m.monsterinfo.current_move?.firstframe).toBe(109); // soldier_move_attack6
    expect(rng).toHaveBeenCalledTimes(2);
  });

  it('continues rolling attack-6 beyond 1000 units without a visibility gate', () => {
    const { m, rng } = sightAt(1200, 0.6, [600]);
    expect(m.monsterinfo.current_move?.firstframe).toBe(109); // soldier_move_attack6
    expect(rng).toHaveBeenCalledTimes(2);
  });
});

/**
 * The rerelease infantry (m_infantry.cpp) run through the real frame loop on the analytic floor
 * world: its spawn, the machinegun it fires at a player it sees, its pain, death and duck. Its exact
 * behaviour tick by tick is the rerelease lockstep's (oracle/tests/rgame.oracle.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { ServerCommand } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../../../../src/combat/damage.js';
import { DamageMod } from '../../../../src/combat/damageMods.js';
import { AIFlags } from '../../../../src/ai/constants.js';
import { DeadFlag, MoveType, ServerFlags, Solid, type Entity } from '../../../../src/entities/entity.js';
import { MZ2 } from '../../../../src/entities/monsters/flash.js';
import { floorWorld } from '../../ai/floorWorld.js';

const infantry = (x = 0, angle = 0) => `{ "classname" "monster_infantry" "origin" "${x} 0 40" "angle" "${angle}" }`;

function hurt(targ: Entity, damage: number, entities: ReturnType<typeof floorWorld>['entities']) {
  const world = entities.world as unknown as Damageable;
  T_Damage(targ as unknown as Damageable, world, world, { x: 1, y: 0, z: 0 }, targ.origin, { x: 0, y: 0, z: 0 }, damage, 0, 0,
    DamageMod.UNKNOWN, entities.timeSeconds, entities.multicast.bind(entities), undefined, entities);
}

describe('monster_infantry', () => {
  it('spawns with the rerelease health, gib health, mass and box', () => {
    const { spawned } = floorWorld(infantry());
    const m = spawned[0]!;
    expect(m.health).toBe(100);
    expect(m.gib_health).toBe(-65);
    expect(m.mass).toBe(200);
    expect(m.movetype).toBe(MoveType.Step);
    expect(m.solid).toBe(Solid.BoundingBox);
    expect(m.mins).toEqual({ x: -16, y: -16, z: -24 });
    expect(m.maxs).toEqual({ x: 16, y: 16, z: 32 });
    expect(m.monsterinfo.stinky).toBe(true);
  });

  it('is left out of deathmatch', () => {
    const { entities } = floorWorld(infantry(), { deathmatch: true });
    expect(entities.findByClassname('monster_infantry')).toHaveLength(0);
  });

  it('fires its machinegun at a player it sees, and the bullets hurt him', () => {
    const { spawned, run, player, imports } = floorWorld(infantry());
    const m = spawned[0]!;
    run(0.1);
    const p = player({ x: 300, y: 0, z: 0 });
    for (let t = 0; t < 6 && p.health === 100; t += 0.1) run(0.1);
    expect(m.enemy).toBe(p);
    const flashes = imports.multicast.mock.calls.filter((c: unknown[]) => c[2] === ServerCommand.muzzleflash2).map((c: unknown[]) => c[4]);
    expect(flashes).toContain(MZ2.INFANTRY_MACHINEGUN_1);
    expect(p.health).toBeLessThan(100);
  });

  it('takes its pain on its next think, with one of its two pain sounds', () => {
    const { entities, spawned, run } = floorWorld(infantry());
    const m = spawned[0]!;
    run(0.1);
    hurt(m, 10, entities);
    expect(m.monsterinfo.damage_blood).toBe(10);
    run(0.025);
    expect(m.monsterinfo.damage_blood).toBe(0);
    const sounds = (entities.engine.sound as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) => c[0] === m).map((c) => c[2]);
    expect(sounds.some((s) => s === 'infantry/infpain1.wav' || s === 'infantry/infpain2.wav')).toBe(true);
  });

  it('dies into a death animation and lies as a dead monster', () => {
    const { entities, spawned, run } = floorWorld(infantry());
    const m = spawned[0]!;
    run(0.1);
    hurt(m, 110, entities);
    run(0.025);
    expect(m.deadflag).toBe(DeadFlag.Dead);
    run(3);
    expect(m.svflags & ServerFlags.DeadMonster).toBeTruthy();
  });

  it('ducks out of the way of a shot it is told is coming', () => {
    const { entities, spawned, run, player } = floorWorld(infantry());
    const m = spawned[0]!;
    run(0.1);
    const p = player({ x: 300, y: 0, z: 0 });
    run(0.1);
    // a shot from the player that arrives in a fifth of a second, at its middle
    expect(m.monsterinfo.duck!(m, 0.2)).toBe(true);
    // the duck's frames lower its box (monster_duck_down), then raise it again
    let ducked = false;
    let lowest = m.maxs.z;
    for (let t = 0; t < 0.6; t += 0.025) {
      run(0.025);
      ducked ||= !!(m.monsterinfo.aiflags & AIFlags.Ducked);
      lowest = Math.min(lowest, m.maxs.z);
    }
    expect(ducked).toBe(true);
    expect(lowest).toBeLessThan(32);
    void p;
    void entities;
  });
});

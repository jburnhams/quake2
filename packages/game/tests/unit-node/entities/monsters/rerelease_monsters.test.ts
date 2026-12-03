/**
 * The monsters slice 5 ported from the rerelease (m_gunner.cpp, m_tank.cpp, m_parasite.cpp,
 * m_berserk.cpp) run through the real frame loop on the analytic floor world: each one's spawn,
 * that it is left out of deathmatch, that it hurts a player it sees, its pain and its death. Their
 * exact behaviour tick by tick is the rerelease lockstep's (oracle/tests/rgame.oracle.test.ts, the
 * script on demo1 to demo3 and hunt mode).
 */
import { describe, expect, it } from 'vitest';
import { T_Damage, type Damageable } from '../../../../src/combat/damage.js';
import { DamageMod } from '../../../../src/combat/damageMods.js';
import { DeadFlag, MoveType, ServerFlags, Solid, type Entity } from '../../../../src/entities/entity.js';
import { floorWorld } from '../../ai/floorWorld.js';

function hurt(targ: Entity, damage: number, entities: ReturnType<typeof floorWorld>['entities']) {
  const world = entities.world as unknown as Damageable;
  T_Damage(targ as unknown as Damageable, world, world, { x: 1, y: 0, z: 0 }, targ.origin, { x: 0, y: 0, z: 0 }, damage, 0, 0,
    DamageMod.UNKNOWN, entities.timeSeconds, entities.multicast.bind(entities), undefined, entities);
}

interface Case {
  classname: string;
  health: number;
  gibHealth: number;
  mass: number;
  mins: { x: number; y: number; z: number };
  maxs: { x: number; y: number; z: number };
  skin?: number;
  /** Where the player stands to be attacked: the parasite's drain reaches only so far. */
  range: number;
  /** Damage that makes it flinch (the tank shrugs off 10 or less). */
  painDamage: number;
  painSounds: string[];
}

const cases: Case[] = [
  {
    classname: 'monster_gunner', health: 175, gibHealth: -70, mass: 200,
    mins: { x: -16, y: -16, z: -24 }, maxs: { x: 16, y: 16, z: 36 }, range: 300, painDamage: 20,
    painSounds: ['gunner/gunpain1.wav', 'gunner/gunpain2.wav'],
  },
  {
    classname: 'monster_tank', health: 750, gibHealth: -200, mass: 500,
    mins: { x: -32, y: -32, z: -16 }, maxs: { x: 32, y: 32, z: 64 }, range: 300, painDamage: 40,
    painSounds: ['tank/tnkpain2.wav'],
  },
  {
    classname: 'monster_tank_commander', health: 1000, gibHealth: -225, mass: 500, skin: 2,
    mins: { x: -32, y: -32, z: -16 }, maxs: { x: 32, y: 32, z: 64 }, range: 300, painDamage: 40,
    painSounds: ['tank/pain.wav'],
  },
  {
    classname: 'monster_parasite', health: 175, gibHealth: -50, mass: 250,
    mins: { x: -16, y: -16, z: -24 }, maxs: { x: 16, y: 16, z: 24 }, range: 90, painDamage: 20,
    painSounds: ['parasite/parpain1.wav', 'parasite/parpain2.wav'],
  },
  {
    classname: 'monster_berserk', health: 240, gibHealth: -60, mass: 250,
    mins: { x: -16, y: -16, z: -24 }, maxs: { x: 16, y: 16, z: 32 }, range: 60, painDamage: 20,
    painSounds: ['berserk/berpain2.wav'],
  },
];

describe.each(cases)('$classname', (c) => {
  const lump = () => `{ "classname" "${c.classname}" "origin" "0 0 ${-c.mins.z + 1}" "angle" "0" }`;

  it('spawns with the rerelease health, gib health, mass and box', () => {
    const { spawned } = floorWorld(lump());
    const m = spawned[0]!;
    expect(m.health).toBe(c.health);
    expect(m.gib_health).toBe(c.gibHealth);
    expect(m.mass).toBe(c.mass);
    expect(m.movetype).toBe(MoveType.Step);
    expect(m.solid).toBe(Solid.BoundingBox);
    expect(m.mins).toEqual(c.mins);
    expect(m.maxs).toEqual(c.maxs);
    if (c.skin !== undefined) expect(m.skin).toBe(c.skin);
  });

  it('is left out of deathmatch', () => {
    const { entities } = floorWorld(lump(), { deathmatch: true });
    expect(entities.findByClassname(c.classname)).toHaveLength(0);
  });

  it('hurts a player it sees', () => {
    const { spawned, run, player } = floorWorld(lump());
    const m = spawned[0]!;
    run(0.1);
    const p = player({ x: c.range, y: 0, z: 0 });
    for (let t = 0; t < 10 && p.health === 100; t += 0.1) run(0.1);
    expect(m.enemy).toBe(p);
    expect(p.health).toBeLessThan(100);
  });

  it('flinches with its pain sound', () => {
    const { entities, spawned, run } = floorWorld(lump());
    const m = spawned[0]!;
    run(0.1);
    hurt(m, c.painDamage, entities);
    run(0.025);
    const sounds = (entities.engine.sound as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((s) => s[0] === m).map((s) => s[2]);
    expect(sounds.some((s) => c.painSounds.includes(s as string))).toBe(true);
  });

  it('dies and lies as a dead monster', () => {
    const { entities, spawned, run } = floorWorld(lump());
    const m = spawned[0]!;
    run(0.1);
    hurt(m, c.health + 10, entities);
    run(0.025);
    expect(m.deadflag).toBe(DeadFlag.Dead);
    run(5); // the tank's death is 32 frames
    expect(m.svflags & ServerFlags.DeadMonster).toBeTruthy();
  });

  it('gibs when hurt past its gib health', () => {
    const { entities, spawned, run } = floorWorld(lump());
    const m = spawned[0]!;
    run(0.1);
    const before = entities.findByClassname('gib').length;
    hurt(m, c.health - c.gibHealth + 10, entities);
    run(0.025);
    // ThrowGibs: the pieces fly off, and the monster itself becomes its head (GIB_HEAD)
    expect(entities.findByClassname('gib').length).toBeGreaterThan(before + 1);
    expect(m.classname).toBe('gib');
    expect(m.model).toMatch(/head|gibs/);
  });
});

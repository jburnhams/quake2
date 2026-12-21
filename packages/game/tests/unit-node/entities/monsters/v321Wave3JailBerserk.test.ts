import { describe, expect, it, vi } from 'vitest';
import { EntityEffects } from '@quake2ts/shared';
import { monsterThinkFor } from '../../../../src/ai/monster.js';
import { T_Damage, type Damageable } from '../../../../src/combat/damage.js';
import { DamageMod } from '../../../../src/combat/damageMods.js';
import { DeadFlag, MoveType, ServerFlags, type Entity } from '../../../../src/entities/entity.js';
import { floorWorld } from '../../ai/floorWorld.js';

const infantryAt = () => '{ "classname" "monster_infantry" "origin" "0 0 40" "angle" "0" }';
const mutantAt = () => '{ "classname" "monster_mutant" "origin" "0 0 40" "angle" "0" }';
const gunnerAt = () => '{ "classname" "monster_gunner" "origin" "0 0 40" "angle" "0" }';
const berserkAt = () => '{ "classname" "monster_berserk" "origin" "0 0 40" "angle" "0" }';

function hurt(targ: Entity, damage: number, entities: ReturnType<typeof floorWorld>['entities'], mod = DamageMod.UNKNOWN) {
  const world = entities.world as unknown as Damageable;
  T_Damage(
    targ as unknown as Damageable,
    world,
    world,
    { x: 1, y: 0, z: 0 },
    targ.origin,
    { x: 0, y: 0, z: 0 },
    damage,
    0,
    0,
    mod,
    entities.timeSeconds,
    entities.multicast.bind(entities),
    undefined,
    entities,
  );
}

describe('v3.21 Wave 3 infantry_dead', () => {
  it('matches m_infantry.c:304-313 under v321 without overwriting think/nextthink on M_FlyCheck skip', () => {
    const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);

    vi.spyOn(entities.rng, 'irandom').mockReturnValue(2);
    hurt(m, 110, entities);
    run(0.025);
    const deathMove = m.monsterinfo.current_move!;
    const monsterThink = monsterThinkFor(entities);
    m.think = monsterThink;
    m.nextthink = entities.timeSeconds + 0.1;

    const frandomSpy = vi.spyOn(entities.rng, 'frandom').mockReturnValue(0.8);
    deathMove.endfunc?.(m, entities);

    expect(m.mins).toEqual({ x: -16, y: -16, z: -24 });
    expect(m.maxs).toEqual({ x: 16, y: 16, z: -8 });
    expect(m.movetype).toBe(MoveType.Toss);
    expect(m.svflags & ServerFlags.DeadMonster).toBeTruthy();
    expect(entities.isLinked(m)).toBe(true);
    expect(m.think).toBe(monsterThink);
    expect(m.nextthink).toBeCloseTo(entities.timeSeconds + 0.1, 6);
    expect(frandomSpy).toHaveBeenCalledTimes(1);

    // When M_FlyCheck succeeds (<= 0.5), it switches think to M_FliesOn and schedules 5..15s ahead.
    frandomSpy.mockReturnValue(0.2);
    const tNow = entities.timeSeconds;
    deathMove.endfunc?.(m, entities);
    expect(m.think).not.toBe(monsterThink);
    expect(m.nextthink).toBeCloseTo(tNow + 7, 3);
    m.think?.(m, entities);
    expect(m.effects & EntityEffects.Flies).toBeTruthy();
  });

  it('preserves rerelease monster_dead_think transition', () => {
    const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'rerelease' });
    const m = spawned[0]!;
    run(0.1);

    vi.spyOn(entities.rng, 'irandom').mockReturnValue(2);
    hurt(m, 110, entities);
    run(0.025);
    const deathMove = m.monsterinfo.current_move!;
    const monsterThink = monsterThinkFor(entities);
    m.think = monsterThink;
    m.fly_sound_debounce_time = 99;
    m.monsterinfo.stunk = true;

    deathMove.endfunc?.(m, entities);
    expect(m.think).not.toBe(monsterThink);
    expect(m.nextthink).toBeCloseTo(entities.timeSeconds + 0.1, 6);
    expect(m.fly_sound_debounce_time).toBe(0);
    expect(m.monsterinfo.stunk).toBe(false);
    expect(m.svflags & ServerFlags.DeadMonster).toBeTruthy();
  });
});

describe('v3.21 Wave 3 infantry_die gibs', () => {
  it('spawns 2 bones, 4 sm_meat, and head2 via ThrowGib321/ThrowHead321 under v321', () => {
    const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);
    const soundSpy = vi.spyOn(entities.engine, 'sound');

    hurt(m, 300, entities);

    expect(m.deadflag).toBe(DeadFlag.Dead);
    expect(m.model).toBe('models/objects/gibs/head2/tris.md2');
    expect(m.movetype).toBe(MoveType.Toss);
    expect(soundSpy).toHaveBeenCalledWith(m, expect.any(Number), 'misc/udeath.wav', 1, expect.any(Number), 0);

    const gibs = entities.findByClassname('gib');
    const counts = gibs.reduce<Record<string, number>>((acc, g) => {
      acc[g.model ?? ''] = (acc[g.model ?? ''] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({
      'models/objects/gibs/bone/tris.md2': 2,
      'models/objects/gibs/sm_meat/tris.md2': 4,
    });
    expect(gibs.every((g) => g.movetype === MoveType.Toss)).toBe(true);
  });

  it('preserves rerelease infantry part gibs', () => {
    const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'rerelease' });
    const m = spawned[0]!;
    run(0.1);

    hurt(m, 300, entities);
    run(0.025);

    expect(m.deadflag).toBe(DeadFlag.Dead);
    expect(m.model).toBe('models/objects/gibs/sm_meat/tris.md2');
    const models = entities.findByClassname('gib').filter((g) => g !== m).map((g) => g.model);
    expect(models.filter((name) => name === 'models/objects/gibs/bone/tris.md2')).toHaveLength(1);
    expect(models.filter((name) => name === 'models/objects/gibs/sm_meat/tris.md2')).toHaveLength(3);
    expect(models).toContain('models/monsters/infantry/gibs/chest.md2');
    expect(models).toContain('models/monsters/infantry/gibs/gun.md2');
    expect(models.filter((name) => name === 'models/monsters/infantry/gibs/foot.md2')).toHaveLength(2);
    expect(models.filter((name) => name === 'models/monsters/infantry/gibs/arm.md2')).toHaveLength(2);
  });
});

describe('v3.21 Wave 3 mutant_dead', () => {
  it('matches m_mutant.c:534-543 under v321 by setting Toss/DeadMonster and calling M_FlyCheck', () => {
    const { entities, spawned, run } = floorWorld(mutantAt(), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);

    hurt(m, 300, entities);
    const deathMove = m.monsterinfo.current_move!;
    const monsterThink = monsterThinkFor(entities);
    m.think = monsterThink;
    m.nextthink = entities.timeSeconds + 0.1;

    // Water suppresses M_FlyCheck RNG draw and leaves nextthink untouched (not -1).
    const frandomSpy = vi.spyOn(entities.rng, 'frandom').mockReturnValue(0.2);
    m.waterlevel = 1;
    deathMove.endfunc?.(m, entities);

    expect(m.mins).toEqual({ x: -16, y: -16, z: -24 });
    expect(m.maxs).toEqual({ x: 16, y: 16, z: -8 });
    expect(m.movetype).toBe(MoveType.Toss);
    expect(m.svflags & ServerFlags.DeadMonster).toBeTruthy();
    expect(entities.isLinked(m)).toBe(true);
    expect(m.think).toBe(monsterThink);
    expect(m.nextthink).toBeCloseTo(entities.timeSeconds + 0.1, 6);
    expect(frandomSpy).not.toHaveBeenCalled();

    // Out of water with roll <= 0.5 schedules M_FliesOn.
    m.waterlevel = 0;
    const tNow = entities.timeSeconds;
    deathMove.endfunc?.(m, entities);
    expect(m.think).not.toBe(monsterThink);
    expect(m.nextthink).toBeCloseTo(tNow + 7, 3);
  });

  it('preserves rerelease mutant_dead behavior (nextthink = -1, no DeadMonster/Toss)', () => {
    const { entities, spawned, run } = floorWorld(mutantAt(), { ruleset: 'rerelease' });
    const m = spawned[0]!;
    run(0.1);

    hurt(m, 300, entities);
    run(0.025);
    const deathMove = m.monsterinfo.current_move!;
    const frandomSpy = vi.spyOn(entities.rng, 'frandom');
    deathMove.endfunc?.(m, entities);

    expect(m.monsterinfo.nextframe).toBe(deathMove.lastframe);
    expect(m.nextthink).toBe(-1);
    expect(m.mins).toEqual({ x: -16, y: -16, z: -24 });
    expect(m.maxs).toEqual({ x: 16, y: 16, z: -8 });
    expect(m.movetype).toBe(MoveType.Step);
    expect(m.svflags & ServerFlags.DeadMonster).toBe(0);
    expect(frandomSpy).not.toHaveBeenCalled();
  });
});

describe('v3.21 Wave 3 gunner_die gibs', () => {
  it('spawns 2 bones, 4 sm_meat, and head2 via ThrowGib321/ThrowHead321 under v321', () => {
    const { entities, spawned, run } = floorWorld(gunnerAt(), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);
    const soundSpy = vi.spyOn(entities.engine, 'sound');

    hurt(m, 300, entities);

    expect(m.deadflag).toBe(DeadFlag.Dead);
    expect(m.model).toBe('models/objects/gibs/head2/tris.md2');
    expect(m.movetype).toBe(MoveType.Toss);
    expect(soundSpy).toHaveBeenCalledWith(m, expect.any(Number), 'misc/udeath.wav', 1, expect.any(Number), 0);

    const gibs = entities.findByClassname('gib');
    const counts = gibs.reduce<Record<string, number>>((acc, g) => {
      acc[g.model ?? ''] = (acc[g.model ?? ''] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({
      'models/objects/gibs/bone/tris.md2': 2,
      'models/objects/gibs/sm_meat/tris.md2': 4,
    });
    expect(gibs.every((g) => g.movetype === MoveType.Toss)).toBe(true);
  });

  it('preserves rerelease gunner part gibs', () => {
    const { entities, spawned, run } = floorWorld(gunnerAt(), { ruleset: 'rerelease' });
    const m = spawned[0]!;
    run(0.1);

    hurt(m, 300, entities);
    run(0.025);

    expect(m.deadflag).toBe(DeadFlag.Dead);
    expect(m.model).toBe('models/monsters/gunner/gibs/head.md2');
    const models = entities.findByClassname('gib').map((g) => g.model);
    expect(models.filter((name) => name === 'models/objects/gibs/bone/tris.md2')).toHaveLength(2);
    expect(models.filter((name) => name === 'models/objects/gibs/sm_meat/tris.md2')).toHaveLength(2);
    expect(models).toContain('models/monsters/gunner/gibs/chest.md2');
    expect(models).toContain('models/monsters/gunner/gibs/garm.md2');
    expect(models).toContain('models/monsters/gunner/gibs/gun.md2');
    expect(models).toContain('models/monsters/gunner/gibs/foot.md2');
  });
});

describe('v3.21 Wave 3 berserk melee parity', () => {
  it('selects berserk_move_attack_club_v321 and uses classic spike/club aim, damage, kick, and no debounce under v321', () => {
    const { entities, spawned, player } = floorWorld(berserkAt(), { ruleset: 'v321' });
    const m = spawned[0]!;
    const p = player({ x: 70, y: 0, z: 40 });
    m.enemy = p;
    m.angles = { x: 0, y: 0, z: 0 };

    const irandomSpy = vi.spyOn(entities.rng, 'irandom').mockReturnValue(1);
    const irandomRangeSpy = vi.spyOn(entities.rng, 'irandomRange').mockImplementation((min) => min);

    // Club move under v321: frame 84..95, swing at 4, club hit at 8, no footstep at 2.
    m.monsterinfo.melee?.(m, entities);
    const clubMove = m.monsterinfo.current_move!;
    expect(clubMove.firstframe).toBe(84);
    expect(clubMove.lastframe).toBe(95);
    expect(clubMove.frames).toHaveLength(12);
    expect(clubMove.frames[2]!.think).toBeNull();
    expect(clubMove.frames[4]!.think).toBeTypeOf('function');
    expect(clubMove.frames[6]!.think).toBeNull();
    expect(clubMove.frames[8]!.think).toBeTypeOf('function');

    // Club hits at range 70 (classic MELEE_DISTANCE = 80) for 5..10 dmg and kick 400.
    p.health = 100;
    p.velocity = { x: 0, y: 0, z: 0 };
    clubMove.frames[8]!.think?.(m, entities);
    expect(irandomRangeSpy).toHaveBeenLastCalledWith(5, 11);
    expect(p.health).toBe(95);
    expect(Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z)).toBeCloseTo(400, 1);

    // Spike move under v321: hits at range 70 for 15..20 dmg and kick 400.
    irandomSpy.mockReturnValue(0);
    m.monsterinfo.melee?.(m, entities);
    const spikeMove = m.monsterinfo.current_move!;
    expect(spikeMove.firstframe).toBe(76);
    p.health = 100;
    p.velocity = { x: 0, y: 0, z: 0 };
    spikeMove.frames[3]!.think?.(m, entities);
    expect(irandomRangeSpy).toHaveBeenLastCalledWith(15, 21);
    expect(p.health).toBe(85);
    expect(Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z)).toBeCloseTo(400, 1);

    // Miss does not set melee_debounce_time under v321.
    p.origin = { x: 120, y: 0, z: 40 };
    m.monsterinfo.melee_debounce_time = 0;
    clubMove.frames[8]!.think?.(m, entities);
    spikeMove.frames[3]!.think?.(m, entities);
    expect(m.monsterinfo.melee_debounce_time).toBe(0);
  });

  it('preserves rerelease berserk club frame index, swapped damage, spike kick, and miss debounce', () => {
    const { entities, spawned, player } = floorWorld(berserkAt(), { ruleset: 'rerelease' });
    const m = spawned[0]!;
    const p = player({ x: 40, y: 0, z: 40 });
    m.enemy = p;
    m.angles = { x: 0, y: 0, z: 0 };

    const irandomSpy = vi.spyOn(entities.rng, 'irandom').mockReturnValue(1);
    const irandomRangeSpy = vi.spyOn(entities.rng, 'irandomRange').mockImplementation((min) => min);

    m.monsterinfo.melee?.(m, entities);
    const clubMove = m.monsterinfo.current_move!;
    expect(clubMove.frames[2]!.think).toBeTypeOf('function');
    expect(clubMove.frames[4]!.think).toBeTypeOf('function');
    expect(clubMove.frames[6]!.think).toBeTypeOf('function');
    expect(clubMove.frames[8]!.think).toBeNull();

    // Club deals 15..20 with kick 400 in rerelease.
    p.health = 100;
    p.velocity = { x: 0, y: 0, z: 0 };
    clubMove.frames[6]!.think?.(m, entities);
    expect(irandomRangeSpy).toHaveBeenLastCalledWith(15, 21);
    expect(p.health).toBe(85);
    expect(Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z)).toBeCloseTo(400, 1);

    // Spike deals 5..10 with kick 80 in rerelease.
    irandomSpy.mockReturnValue(0);
    m.monsterinfo.melee?.(m, entities);
    const spikeMove = m.monsterinfo.current_move!;
    p.health = 100;
    p.velocity = { x: 0, y: 0, z: 0 };
    spikeMove.frames[3]!.think?.(m, entities);
    expect(irandomRangeSpy).toHaveBeenLastCalledWith(5, 11);
    expect(p.health).toBe(95);
    expect(Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z)).toBeCloseTo(80, 1);

    // Miss sets melee_debounce_time in rerelease (range > 50).
    p.origin = { x: 120, y: 0, z: 40 };
    entities.linkentity(p);
    clubMove.frames[6]!.think?.(m, entities);
    expect(m.monsterinfo.melee_debounce_time).toBeCloseTo(entities.timeSeconds + 2.5, 6);
    spikeMove.frames[3]!.think?.(m, entities);
    expect(m.monsterinfo.melee_debounce_time).toBeCloseTo(entities.timeSeconds + 1.2, 6);
  });
});

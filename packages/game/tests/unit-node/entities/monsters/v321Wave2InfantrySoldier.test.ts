import { describe, expect, it, vi } from 'vitest';
import { ServerCommand } from '@quake2ts/shared';
import { AIFlags } from '../../../../src/ai/constants.js';
import { ai_charge, ai_move, ai_run } from '../../../../src/ai/g_ai.js';
import { T_Damage, type Damageable } from '../../../../src/combat/damage.js';
import { DamageMod } from '../../../../src/combat/damageMods.js';
import { DeadFlag, ServerFlags, type Entity } from '../../../../src/entities/entity.js';
import { MZ2 } from '../../../../src/entities/monsters/flash.js';
import { floorWorld } from '../../ai/floorWorld.js';

const soldierAt = (classname = 'monster_soldier', x = 0, angle = 0) =>
  `{ "classname" "${classname}" "origin" "${x} 0 40" "angle" "${angle}" }`;

const infantryAt = (x = 0, angle = 0) =>
  `{ "classname" "monster_infantry" "origin" "${x} 0 40" "angle" "${angle}" }`;

function setSkill(entities: ReturnType<typeof floorWorld>['entities'], skill: number) {
  Object.defineProperty(entities, 'skill', { value: skill, configurable: true });
}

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

function muzzleFlashes(multicast: { mock: { calls: unknown[][] } }): number[] {
  return multicast.mock.calls
    .filter((c) => c[2] === ServerCommand.muzzleflash2)
    .map((c) => c[4] as number);
}

describe('v3.21 soldier_move_attack6_v321', () => {
  it('uses classic v3.21 frame table, ai_charge, thinks, and no Charging flag or rerelease effects', () => {
    const { entities, spawned, player, imports } = floorWorld(soldierAt('monster_soldier_light', 0, 0), { ruleset: 'v321' });
    setSkill(entities, 2);
    const m = spawned[0]!;
    const target = player({ x: 600, y: 0, z: 0 });
    m.enemy = target;

    vi.spyOn(entities.rng, 'frandom').mockReturnValue(0.9);
    m.monsterinfo.sight?.(m, target, entities);

    const move = m.monsterinfo.current_move!;
    expect(move.firstframe).toBe(109);
    expect(move.lastframe).toBe(122);
    expect(move.sidestep_scale).toBe(0);
    expect(move.frames).toHaveLength(14);
    expect(move.frames.map((f) => f.dist)).toEqual([10, 4, 12, 11, 13, 18, 15, 14, 11, 8, 11, 12, 12, 17]);
    expect(move.frames.every((f) => f.ai === ai_charge)).toBe(true);
    move.frames.forEach((f, idx) => {
      if (idx === 3 || idx === 13) expect(f.think).toBeTypeOf('function');
      else expect(f.think).toBeNull();
    });

    // idx 0 must not set Charging
    expect(m.monsterinfo.aiflags & AIFlags.Charging).toBe(0);

    // idx 3 fires flash 7 with angleLimited = false even when enemy is behind soldier
    target.origin = { x: -600, y: 0, z: 0 };
    imports.multicast.mockClear();
    move.frames[3]!.think?.(m, entities);
    expect(muzzleFlashes(imports.multicast)).toEqual([MZ2.SOLDIER_BLASTER_8]);
    expect(entities.findByClassname('bolt')).toHaveLength(1);

    // endfunc returns to soldier_run -> start_run (runs isn't run/walk)
    move.endfunc?.(m, entities);
    expect(m.monsterinfo.current_move?.firstframe).toBe(97);
  });

  it('refires only on skill 3 when enemy is alive and at least 500 units away, without RNG draws', () => {
    const { entities, spawned, player } = floorWorld(soldierAt('monster_soldier', 0, 0), { ruleset: 'v321' });
    setSkill(entities, 3);
    const m = spawned[0]!;
    const target = player({ x: 600, y: 0, z: 0 });
    m.enemy = target;

    const rngSpy = vi.spyOn(entities.rng, 'frandom').mockReturnValue(0.9);
    m.monsterinfo.sight?.(m, target, entities);
    const move = m.monsterinfo.current_move!;
    const refire = move.frames[13]!.think!;
    rngSpy.mockClear();

    // Alive & dist >= 500 & skill === 3 -> nextframe = FRAME.runs03 (111)
    m.monsterinfo.nextframe = 0;
    refire(m, entities);
    expect(m.monsterinfo.nextframe).toBe(111);
    expect(rngSpy).not.toHaveBeenCalled();

    // dist < 500 -> returns early (use matching z so 3D distance is exactly 499)
    target.origin = { x: 499, y: 0, z: m.origin.z };
    m.monsterinfo.nextframe = 0;
    refire(m, entities);
    expect(m.monsterinfo.nextframe).toBe(0);

    // skill < 3 -> returns early
    target.origin = { x: 600, y: 0, z: 0 };
    setSkill(entities, 2);
    m.monsterinfo.nextframe = 0;
    refire(m, entities);
    expect(m.monsterinfo.nextframe).toBe(0);

    // dead enemy -> returns early
    setSkill(entities, 3);
    target.health = 0;
    m.monsterinfo.nextframe = 0;
    refire(m, entities);
    expect(m.monsterinfo.nextframe).toBe(0);

    // null enemy -> returns early
    m.enemy = null;
    m.monsterinfo.nextframe = 0;
    refire(m, entities);
    expect(m.monsterinfo.nextframe).toBe(0);
    expect(rngSpy).not.toHaveBeenCalled();
  });

  it('omits rerelease sidestep/duck callbacks and uses soldier_move_attack6_v321 from soldier_sight under v321', () => {
    const { entities, spawned, player } = floorWorld(soldierAt('monster_soldier_light', 0, 0), { ruleset: 'v321' });
    const m = spawned[0]!;
    expect(m.monsterinfo.sidestep).toBeUndefined();
    expect(m.monsterinfo.duck).toBeUndefined();
    expect(m.monsterinfo.unduck).toBeUndefined();
    expect(m.monsterinfo.blocked).toBeUndefined();

    const target = player({ x: 600, y: 0, z: 0 });
    m.enemy = target;
    vi.spyOn(entities.rng, 'frandom').mockReturnValue(0.9);
    m.monsterinfo.sight?.(m, target, entities);
    const move = m.monsterinfo.current_move!;
    expect(move.firstframe).toBe(109);
    expect(move.sidestep_scale).toBe(0);
    expect(move.frames[0]!.ai).toBe(ai_charge);
  });

  it('preserves rerelease soldier_move_attack6 behavior (ai_run, sidestep_scale, Charging, angleLimited)', () => {
    const { entities, spawned, player, imports } = floorWorld(soldierAt('monster_soldier_light', 0, 0), { ruleset: 'rerelease' });
    const m = spawned[0]!;
    const target = player({ x: 600, y: 0, z: 0 });
    m.enemy = target;

    vi.spyOn(entities.rng, 'frandom').mockReturnValue(0.9);
    m.monsterinfo.sight?.(m, target, entities);
    const move = m.monsterinfo.current_move!;
    expect(move.firstframe).toBe(109);
    expect(move.sidestep_scale).toBe(Math.fround(0.65));
    expect(move.frames.every((f) => f.ai === ai_run)).toBe(true);

    move.frames[0]!.think?.(m, entities);
    expect(m.monsterinfo.aiflags & AIFlags.Charging).toBe(AIFlags.Charging);

    // Enemy behind soldier is blocked by angleLimited = true in rerelease
    target.origin = { x: -600, y: 0, z: 0 };
    imports.multicast.mockClear();
    move.frames[3]!.think?.(m, entities);
    expect(muzzleFlashes(imports.multicast)).toHaveLength(0);
    expect(entities.findByClassname('bolt')).toHaveLength(0);
  });
});

describe('v3.21 infantry_move_death3_v321 and head-gib roll guard', () => {
  it('uses classic death3 table with no frame thinks under v321 and finishes dead', () => {
    const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);

    vi.spyOn(entities.rng, 'irandom').mockReturnValue(2);
    const frandomSpy = vi.spyOn(entities.rng, 'frandom');
    hurt(m, 110, entities);

    const move = m.monsterinfo.current_move!;
    expect(move.firstframe).toBe(170);
    expect(move.lastframe).toBe(178);
    expect(move.frames).toHaveLength(9);
    expect(move.frames.every((f) => f.ai === ai_move)).toBe(true);
    expect(move.frames.map((f) => f.dist)).toEqual([0, 0, 0, -6, -11, -3, -11, 0, 0]);
    expect(move.frames.every((f) => f.think === null)).toBe(true);
    expect(frandomSpy).not.toHaveBeenCalled();

    move.endfunc?.(m, entities);
    expect(m.deadflag).toBe(DeadFlag.Dead);
    expect(m.svflags & ServerFlags.DeadMonster).toBeTruthy();
    expect(m.maxs.z).toBe(-8);
  });

  it('skips the rerelease head-gib roll on death1/death2 under v321', () => {
    for (const deathRoll of [0, 1]) {
      const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'v321' });
      const m = spawned[0]!;
      run(0.1);

      vi.spyOn(entities.rng, 'irandom').mockReturnValue(deathRoll);
      const frandomSpy = vi.spyOn(entities.rng, 'frandom').mockReturnValue(0.01);
      hurt(m, 110, entities);

      expect(m.deadflag).toBe(DeadFlag.Dead);
      expect(frandomSpy).not.toHaveBeenCalled();
      const headGibs = entities.findByClassname('gib').filter((g) => g.model === 'models/monsters/infantry/gibs/head.md2');
      expect(headGibs).toHaveLength(0);
    }
  });

  it('uses classic v3.21 bone, sm_meat, and head2 gibs when gibbed after death3', () => {
    const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);

    vi.spyOn(entities.rng, 'irandom').mockReturnValue(2);
    hurt(m, 110, entities);
    expect(m.monsterinfo.current_move?.firstframe).toBe(170);

    hurt(m, 200, entities);
    const gibModels = entities.findByClassname('gib').map((g) => g.model);
    expect(gibModels.filter((model) => model === 'models/objects/gibs/bone/tris.md2')).toHaveLength(2);
    expect(gibModels.filter((model) => model === 'models/objects/gibs/sm_meat/tris.md2')).toHaveLength(4);
    expect(m.model).toBe('models/objects/gibs/head2/tris.md2');
  });

  it('preserves rerelease infantry_move_death3 thinks and head-gib roll', () => {
    // death3 retains rerelease thinks (shrinkStep at 2, nextframe skip at 4, footstep at 7)
    {
      const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'rerelease' });
      const m = spawned[0]!;
      run(0.1);

      vi.spyOn(entities.rng, 'irandom').mockReturnValue(2);
      hurt(m, 110, entities);
      run(0.025);

      const move = m.monsterinfo.current_move!;
      expect(move.firstframe).toBe(170);
      expect(move.frames[2]!.think).toBeTypeOf('function');
      expect(move.frames[4]!.think).toBeTypeOf('function');
      expect(move.frames[7]!.think).toBeTypeOf('function');
      move.frames[4]!.think?.(m, entities);
      expect(m.monsterinfo.nextframe).toBe(176);
    }

    // death1 with frandom <= 0.25 spawns the popped head gib in rerelease
    {
      const { entities, spawned, run } = floorWorld(infantryAt(), { ruleset: 'rerelease' });
      const m = spawned[0]!;
      run(0.1);

      vi.spyOn(entities.rng, 'irandom').mockReturnValue(0);
      const frandomSpy = vi.spyOn(entities.rng, 'frandom').mockReturnValue(0.1);
      hurt(m, 110, entities);
      run(0.025);

      expect(frandomSpy).toHaveBeenCalledTimes(1);
      const headGibs = entities.findByClassname('gib').filter((g) => g.model === 'models/monsters/infantry/gibs/head.md2');
      expect(headGibs).toHaveLength(1);
    }
  });
});

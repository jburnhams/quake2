import { describe, expect, it, vi } from 'vitest';
import { AI_GetSightClient } from '../../../src/ai/g_ai.js';
import { M_MoveToGoal, SV_StepDirection } from '../../../src/ai/m_move.js';
import { Glibc321Random } from '../../../src/random321.js';
import { floorWorld } from './floorWorld.js';

const soldier = (x: number, angle = 0) =>
  `{ "classname" "monster_soldier" "origin" "${x} 0 40" "angle" "${angle}" }`;

describe('v3.21 RNG & AI parity', () => {
  it('Glibc321Random routes all range/time/uint32 methods through rand() and consumes a draw for span === 1', () => {
    const a = new Glibc321Random();
    const b = new Glibc321Random();

    // span === 1 must still consume one rand() step (matching C's `rand() % 1`).
    expect(a.irandomRange(5, 6)).toBe(5);
    b.rand();
    expect(a.rand()).toBe(b.rand());

    // Derived range helpers stay in lockstep with a reference Glibc321Random.
    const ref = new Glibc321Random();
    const cur = new Glibc321Random();
    expect(cur.frandomRange(10, 20)).toBe(Math.fround(Math.fround(ref.frandom() * 10) + 10));
    expect(cur.frandomMax(100)).toBe(Math.fround(ref.frandom() * 100));
    expect(cur.crandomOpen()).toBe(ref.crandom());
    expect(cur.irandomUint32()).toBe(ref.rand());
    expect(cur.randomTimeRange(500, 1000)).toBe(500 + Math.trunc(ref.frandom() * 500));
  });

  it('EntitySystem sets v3.21 0.3 forward vision cone and AI_GetSightClient honours melee/show_hostile without extra RNG draws', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    expect(entities.aiSenses.frontDot).toBe(0.3);
    expect(entities.aiSenses.ambushFrontDot).toBe(0.3);

    const m = spawned[0]!;
    run(0.1);

    // Shoulder position (dot = 0.0) at 200u is rejected under v3.21 (would be seen under rerelease -0.3 cone).
    const p = player({ x: 0, y: 200, z: 0 });
    expect(AI_GetSightClient(m, entities)).toBeNull();

    // Behind monster at melee range (< 80u) alerts under v3.21 and consumes 0 RNG draws for 1 player.
    p.origin = { x: -60, y: 0, z: 24 };
    entities.linkentity(p);
    const randSpy = vi.spyOn(entities.rng as Glibc321Random, 'rand');
    expect(AI_GetSightClient(m, entities)).toBe(p);
    expect(randSpy).not.toHaveBeenCalled();

    // Behind monster at 300u (< 500u): invisible until show_hostile >= timeSeconds.
    p.origin = { x: -300, y: 0, z: 24 };
    p.show_hostile = 0;
    entities.linkentity(p);
    expect(AI_GetSightClient(m, entities)).toBeNull();
    p.show_hostile = entities.timeSeconds + 1;
    expect(AI_GetSightClient(m, entities)).toBe(p);
  });

  it('SV_StepDirection under v3.21 preserves the unwrapped delta = angles.y - ideal_yaw quirk', () => {
    const { entities, spawned, run } = floorWorld(soldier(0, 90), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);
    m.angles = { x: 0, y: 90, z: 0 };
    m.yaw_speed = 20;
    const xBefore = m.origin.x;

    // Turning from 90 -> 180 leaves angles.y = 110, delta = 110 - 180 = -70 (not in (45, 315)), so v3.21 steps!
    expect(SV_StepDirection(m, 180, 10, true, entities)).toBe(true);
    expect(m.origin.x).toBeLessThan(xBefore);

    // Turning from 180 -> 90 leaves angles.y = 160, delta = 160 - 90 = +70 (in (45, 315)), so v3.21 reverts origin!
    m.angles = { x: 0, y: 180, z: 0 };
    const yBefore = m.origin.y;
    expect(SV_StepDirection(m, 90, 10, true, entities)).toBe(true);
    expect(m.origin.y).toBe(yBefore);
  });

  it('M_MoveToGoal under v3.21 consumes irandomUint32 and soldier_stand never picks stand2', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);

    // soldier_stand under v3.21 only ever uses stand1 (frames 138..167) or stand3 (frames 168..206), never stand2 (527..566).
    for (let i = 0; i < 20; i++) {
      m.monsterinfo.stand?.(m, entities);
      expect(m.monsterinfo.current_move?.firstframe).not.toBe(527);
    }

    // M_MoveToGoal under v3.21 draws from irandomUint32 for the (rand() & 3) === 1 check.
    const p = player({ x: 200, y: 0, z: 0 });
    m.goalentity = p;
    m.ideal_yaw = 0;
    const uintSpy = vi.spyOn(entities.rng, 'irandomUint32');
    M_MoveToGoal(m, 8, entities);
    expect(uintSpy).toHaveBeenCalled();
  });
});

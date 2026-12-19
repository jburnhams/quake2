import { describe, expect, it, vi } from 'vitest';
import { AI_GetSightClient, ai_run, FindTarget } from '../../../src/ai/g_ai.js';
import { AIFlags } from '../../../src/ai/constants.js';
import { M_MoveToGoal, SV_StepDirection } from '../../../src/ai/m_move.js';
import { PlayerNoise, PNOISE_IMPACT, PNOISE_SELF } from '../../../src/ai/noise.js';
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

    // Players with light_level <= 5 are invisible to sight under v3.21 (g_ai.c:499).
    const p = player({ x: 100, y: 0, z: 0 });
    p.light_level = 5;
    expect(AI_GetSightClient(m, entities)).toBeNull();
    p.light_level = 64;
    expect(AI_GetSightClient(m, entities)).toBe(p);

    // Shoulder position (dot = 0.0) at 200u is rejected under v3.21 (would be seen under rerelease -0.3 cone).
    p.origin = { x: 0, y: 200, z: 24 };
    entities.linkentity(p);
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

  it('sets viewheight = 25 in *_start_go, runs monster_start_go before TRIGGER_SPAWN, and preserves FindTarget/ai_run v3.21 parity', () => {
    const trigSoldier = `{ "classname" "monster_soldier" "origin" "0 0 40" "spawnflags" "2" }`;
    const ambushSoldier = `{ "classname" "monster_soldier" "origin" "100 0 40" "angle" "0" "spawnflags" "1" }`;
    const { entities, spawned, run, player } = floorWorld(`${soldier(200, 0)}\n${trigSoldier}\n${ambushSoldier}`, { ruleset: 'v321' });
    const normal = spawned[0]!;
    const triggered = spawned[1]!;
    const ambush = spawned[2]!;

    // On first think, walkmonster_start_go sets viewheight = 25 (3.21 g_monster.c:684),
    // and TRIGGER_SPAWN runs monster_start_go (setting pausetime = HOLD_FOREVER)
    // before monster_triggered_start sets nextthink = 0.
    run(0.1);
    expect(normal.viewheight).toBe(25);
    expect(triggered.viewheight).toBe(25);
    expect(triggered.nextthink).toBe(0);
    expect(triggered.monsterinfo.pausetime).toBeGreaterThan(1e6);

    // Darkness rejection: light_level <= 5 cannot be acquired via sight_client (g_ai.c:499).
    const p = player({ x: 300, y: 0, z: 24 });
    p.light_level = 0;
    expect(AI_GetSightClient(normal, entities)).toBeNull();
    expect(FindTarget(normal, entities)).toBe(false);

    // Strict precedence: when sound_entity (PNOISE_SELF) and a lit sight_client both exist
    // in the same frame, sound_entity takes precedence and suppresses sight_client (g_ai.c:445).
    p.light_level = 128;
    PlayerNoise(p, { x: 300, y: 0, z: 24 }, PNOISE_SELF, entities);
    expect(FindTarget(normal, entities)).toBe(true);
    expect(normal.enemy?.classname).toBe('player_noise');

    // FindTarget returns true immediately when client === self.enemy (reused player_noise)
    // without overwriting ideal_yaw (3.21 g_ai.c:482).
    normal.ideal_yaw = 123;
    PlayerNoise(p, { x: 200, y: 200, z: 24 }, PNOISE_SELF, entities);
    expect(FindTarget(normal, entities)).toBe(true);
    expect(normal.ideal_yaw).toBe(123);

    // ai_run < 64u sound-target stop (3.21 g_ai.c:934-942): sets StandGround | TempStandGround.
    normal.enemy!.origin = { x: normal.origin.x + 20, y: normal.origin.y, z: normal.origin.z };
    ai_run(normal, 8, entities);
    expect(normal.monsterinfo.aiflags & (AIFlags.StandGround | AIFlags.TempStandGround)).toBe(
      AIFlags.StandGround | AIFlags.TempStandGround,
    );

    // Ambush gating on sound2_entity (PNOISE_IMPACT): ambush monster skips sound2_entity
    // and falls through to the visible lit sight_client (g_ai.c:450).
    p.client!.sound_entity = null;
    PlayerNoise(p, { x: 300, y: 0, z: 24 }, PNOISE_IMPACT, entities);
    expect(FindTarget(ambush, entities)).toBe(true);
    expect(ambush.enemy).toBe(p);
  });
});

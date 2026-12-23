import { describe, expect, it, vi } from 'vitest';
import { ServerCommand } from '@quake2ts/shared';
import { createTestContext } from '@quake2ts/test-utils';
import { SP_monster_tank } from '../../../../src/entities/monsters/tank.js';
import { SP_monster_supertank } from '../../../../src/entities/monsters/supertank.js';
import { SP_monster_jorg } from '../../../../src/entities/monsters/jorg.js';
import { SP_monster_boss2 } from '../../../../src/entities/monsters/boss2.js';
import { SP_monster_mutant } from '../../../../src/entities/monsters/mutant.js';
import { SP_monster_chick } from '../../../../src/entities/monsters/chick.js';
import { SP_monster_flipper } from '../../../../src/entities/monsters/flipper.js';
import { MZ2 } from '../../../../src/entities/monsters/flash.js';
import { AIFlags } from '../../../../src/ai/constants.js';
import * as aiModule from '../../../../src/ai/index.js';
import * as projectiles from '../../../../src/entities/projectiles.js';

function createRulesetContext(ruleset: 'v321' | 'rerelease') {
  const context = createTestContext({ seed: 321 });
  Object.defineProperty(context.entities, 'ruleset', { value: ruleset });
  return context;
}

describe('v3.21 campaign monsters', () => {
  it('sets tank maxs.z to 72 in v321 and keeps 64 in rerelease', () => {
    const v321 = createRulesetContext('v321');
    const v321Tank = v321.entities.spawn();
    SP_monster_tank(v321Tank, v321);
    expect(v321Tank.mins).toEqual({ x: -32, y: -32, z: -16 });
    expect(v321Tank.maxs).toEqual({ x: 32, y: 32, z: 72 });

    const rr = createRulesetContext('rerelease');
    const rrTank = rr.entities.spawn();
    SP_monster_tank(rrTank, rr);
    expect(rrTank.maxs).toEqual({ x: 32, y: 32, z: 64 });
  });

  it('consumes 1 rng.irandomRange roll during spawn under v321 for supertank, jorg, boss2, mutant, and chick', () => {
    const cases: Array<[string, (ent: any, ctx: any) => void, number, number]> = [
      ['supertank', SP_monster_supertank, 0, 60],
      ['jorg', SP_monster_jorg, 112, 163],
      ['boss2', SP_monster_boss2, 29, 50],
      ['mutant', SP_monster_mutant, 62, 113],
      ['chick', SP_monster_chick, 121, 151],
    ];

    for (const [name, spawn, expectedMin, expectedMax] of cases) {
      const v321 = createRulesetContext('v321');
      const spy = vi.spyOn(v321.entities.rng, 'irandomRange');
      const ent = v321.entities.spawn();
      spawn(ent, v321);
      expect(spy, `${name} v321 spawn roll count`).toHaveBeenCalledTimes(1);
      expect(spy, `${name} v321 spawn roll bounds`).toHaveBeenCalledWith(expectedMin, expectedMax);
    }

    // (the rerelease mutant sets its stand move before monster_start, so it rolls too)
    for (const [name, spawn] of cases.slice(0, 3)) {
      const rr = createRulesetContext('rerelease');
      const spy = vi.spyOn(rr.entities.rng, 'irandomRange');
      const ent = rr.entities.spawn();
      spawn(ent, rr);
      expect(spy, `${name} rerelease spawn roll count`).toHaveBeenCalledTimes(0);
    }
  });

  it('matches supertank stand, walk, and run tables under v321', () => {
    const context = createRulesetContext('v321');
    const ent = context.entities.spawn();
    SP_monster_supertank(ent, context);

    expect(ent.monsterinfo.current_move?.frames).toHaveLength(60);
    expect(ent.monsterinfo.current_move?.frames.every((f) => f.dist === 0)).toBe(true);

    const walkSpy = vi.spyOn(aiModule, 'ai_walk').mockImplementation(() => {});
    ent.monsterinfo.walk?.(ent);
    const walkMove = ent.monsterinfo.current_move!;
    expect(walkMove.frames).toHaveLength(18);
    expect(walkMove.frames.every((f) => f.dist === 4)).toBe(true);
    walkMove.frames[0].ai?.(ent, 4, context.entities);
    expect(walkSpy).toHaveBeenCalledWith(ent, 4, context.entities);
    walkSpy.mockRestore();

    const runSpy = vi.spyOn(aiModule, 'ai_run').mockImplementation(() => {});
    ent.monsterinfo.run?.(ent);
    const runMove = ent.monsterinfo.current_move!;
    expect(runMove.frames).toHaveLength(18);
    expect(runMove.frames.every((f) => f.dist === 12)).toBe(true);
    runMove.frames[0].ai?.(ent, 12, context.entities);
    expect(runSpy).toHaveBeenCalledWith(ent, 12, context.entities);
    runSpy.mockRestore();

    ent.monsterinfo.aiflags |= AIFlags.StandGround;
    ent.monsterinfo.run?.(ent);
    expect(ent.monsterinfo.current_move?.frames).toHaveLength(60);
  });

  it('matches jorg stand, walk, and run dists under v321 while preserving rerelease', () => {
    const expectedStand = [
      ...new Array<number>(33).fill(0),
      19, 11, 0, 0, 6, 9, 0, 0, 0, 0, 0, 0, 0, -2, -17, 0, -12, -14,
    ];
    const expectedWalkRun = [17, 0, 0, 0, 12, 8, 10, 33, 0, 0, 0, 9, 9, 9];

    const v321 = createRulesetContext('v321');
    const jorg = v321.entities.spawn();
    SP_monster_jorg(jorg, v321);
    expect(jorg.monsterinfo.current_move?.frames.map((f) => f.dist)).toEqual(expectedStand);

    jorg.monsterinfo.walk?.(jorg);
    expect(jorg.monsterinfo.current_move?.frames.map((f) => f.dist)).toEqual(expectedWalkRun);

    jorg.monsterinfo.run?.(jorg);
    expect(jorg.monsterinfo.current_move?.frames.map((f) => f.dist)).toEqual(expectedWalkRun);

    const rr = createRulesetContext('rerelease');
    const rrJorg = rr.entities.spawn();
    SP_monster_jorg(rrJorg, rr);
    expect(rrJorg.monsterinfo.current_move?.frames.every((f) => f.dist === 0)).toBe(true);
    rrJorg.monsterinfo.walk?.(rrJorg);
    expect(rrJorg.monsterinfo.current_move?.frames.every((f) => f.dist === 10)).toBe(true);
  });

  it('gives boss2 ai_run dist 8, attack dist 1, and fires 4 rockets in v321', () => {
    const context = createRulesetContext('v321');
    const boss = context.entities.spawn();
    boss.origin = { x: 0, y: 0, z: 0 };
    boss.angles = { x: 0, y: 0, z: 0 };
    SP_monster_boss2(boss, context);

    boss.monsterinfo.walk?.(boss);
    const walkMove = boss.monsterinfo.current_move!;
    expect(walkMove.frames).toHaveLength(20);
    expect(walkMove.frames.every((f) => f.dist === 8)).toBe(true);

    const enemy = context.entities.spawn();
    enemy.origin = { x: 300, y: 0, z: 0 };
    enemy.viewheight = 22;
    enemy.health = 100;
    boss.enemy = enemy;

    const runSpy = vi.spyOn(aiModule, 'ai_run').mockImplementation(() => {});
    boss.monsterinfo.run?.(boss);
    const runMove = boss.monsterinfo.current_move!;
    expect(runMove.frames).not.toBe(walkMove.frames);
    expect(runMove.frames).toHaveLength(20);
    expect(runMove.frames.every((f) => f.dist === 8)).toBe(true);
    runMove.frames[0].ai?.(boss, 8, context.entities);
    expect(runSpy).toHaveBeenCalledWith(boss, 8, context.entities);
    runSpy.mockRestore();

    // Attack rocket move: dist 1 on charge frames, -20 ai_move on rocket frame index 12.
    vi.spyOn(context.entities.rng, 'frandom').mockReturnValue(0.99);
    boss.monsterinfo.attack?.(boss);
    const rocketMove = boss.monsterinfo.current_move!;
    expect(rocketMove.firstframe).toBe(69);
    expect(rocketMove.frames).toHaveLength(21);
    rocketMove.frames.forEach((frame, i) => {
      expect(frame.dist).toBe(i === 12 ? -20 : 1);
    });

    const fireSpy = vi.spyOn(projectiles, 'fire_rocket');
    const multicastSpy = vi.spyOn(context.entities, 'multicast');
    rocketMove.frames[12].think?.(boss, context.entities);

    expect(fireSpy).toHaveBeenCalledTimes(4);
    for (const call of fireSpy.mock.calls) {
      expect(call[3]).toBe(50);
      expect(call[4]).toBe(500);
    }
    const muzzleCalls = multicastSpy.mock.calls.filter((c) => c[2] === ServerCommand.muzzleflash2);
    expect(muzzleCalls.map((c) => c[4])).toEqual([
      MZ2.BOSS2_ROCKET_1,
      MZ2.BOSS2_ROCKET_2,
      MZ2.BOSS2_ROCKET_3,
      MZ2.BOSS2_ROCKET_4,
    ]);
  });

  it('sets mutant search and uses start_walk -> 12-frame walk loop under v321', () => {
    const context = createRulesetContext('v321');
    const soundSpy = vi.spyOn(context.entities.engine, 'sound');
    const mutant = context.entities.spawn();
    SP_monster_mutant(mutant, context);

    expect(mutant.monsterinfo.search).toBeTypeOf('function');
    mutant.monsterinfo.search?.(mutant, context.entities);
    expect(soundSpy).toHaveBeenCalledWith(mutant, 2, 'mutant/mutsrch1.wav', 1, 1, 0);

    mutant.monsterinfo.walk?.(mutant, context.entities);
    const startWalk = mutant.monsterinfo.current_move!;
    expect(startWalk.firstframe).toBe(126);
    expect(startWalk.lastframe).toBe(129);
    expect(startWalk.frames.map((f) => f.dist)).toEqual([5, 5, -2, 1]);

    startWalk.endfunc?.(mutant, context.entities);
    const walkLoop = mutant.monsterinfo.current_move!;
    expect(walkLoop.firstframe).toBe(130);
    expect(walkLoop.lastframe).toBe(141);
    expect(walkLoop.frames.map((f) => f.dist)).toEqual([3, 1, 5, 10, 13, 10, 0, 5, 6, 16, 15, 6]);
    expect(walkLoop.endfunc).toBeNull();

    const rr = createRulesetContext('rerelease');
    const rrMutant = rr.entities.spawn();
    SP_monster_mutant(rrMutant, rr);
    rrMutant.monsterinfo.walk?.(rrMutant, rr.entities);
    expect(rrMutant.monsterinfo.current_move?.firstframe).toBe(126);
  });

  it('matches flipper stand, walk, start_run, run_start, and run_loop under v321', () => {
    const context = createRulesetContext('v321');
    const flipper = context.entities.spawn();
    SP_monster_flipper(flipper, context);

    expect(flipper.monsterinfo.current_move?.firstframe).toBe(41);
    expect(flipper.monsterinfo.current_move?.lastframe).toBe(41);

    flipper.monsterinfo.walk?.(flipper);
    expect(flipper.monsterinfo.current_move?.firstframe).toBe(41);
    expect(flipper.monsterinfo.current_move?.lastframe).toBe(64);
    expect(flipper.monsterinfo.current_move?.frames.every((f) => f.dist === 4)).toBe(true);

    flipper.monsterinfo.run?.(flipper);
    const startRun = flipper.monsterinfo.current_move!;
    expect(startRun.firstframe).toBe(41);
    expect(startRun.lastframe).toBe(45);
    expect(startRun.frames.every((f) => f.dist === 8)).toBe(true);

    startRun.frames[4].think?.(flipper, context.entities);
    const runStart = flipper.monsterinfo.current_move!;
    expect(runStart.firstframe).toBe(65);
    expect(runStart.lastframe).toBe(70);
    expect(runStart.frames.every((f) => f.dist === 8)).toBe(true);

    runStart.endfunc?.(flipper, context.entities);
    const runLoop = flipper.monsterinfo.current_move!;
    expect(runLoop.firstframe).toBe(70);
    expect(runLoop.lastframe).toBe(93);
    expect(runLoop.frames.every((f) => f.dist === 24)).toBe(true);
  });
});

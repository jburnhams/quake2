import { describe, expect, it, vi } from 'vitest';
import {
  CONTENTS_LAVA,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  CONTENTS_WINDOW,
} from '@quake2ts/shared';
import { createTestContext } from '@quake2ts/test-utils';
import { SP_monster_supertank } from '../../../../src/entities/monsters/supertank.js';
import { SP_monster_mutant } from '../../../../src/entities/monsters/mutant.js';
import { SP_monster_boss2 } from '../../../../src/entities/monsters/boss2.js';
import { AIFlags, AttackState } from '../../../../src/ai/constants.js';
import { M_CheckAttack } from '../../../../src/ai/g_ai.js';
import * as aiModule from '../../../../src/ai/index.js';
import { EntityFlags } from '../../../../src/entities/entity.js';

function createRulesetContext(ruleset: 'v321' | 'rerelease') {
  const context = createTestContext({ seed: 321 });
  Object.defineProperty(context.entities, 'ruleset', { value: ruleset });
  return context;
}

describe('v3.21 Wave-2 supertank, mutant, and boss2', () => {
  describe('supertank', () => {
    it('precaches and plays btkunqv1/btkunqv2 search sounds in v321', () => {
      const ctx = createRulesetContext('v321');
      const soundIndexSpy = vi.spyOn(ctx.entities, 'soundIndex');
      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const tank = ctx.entities.spawn();

      SP_monster_supertank(tank, ctx);

      expect(soundIndexSpy).toHaveBeenCalledWith('bosstank/btkunqv1.wav');
      expect(soundIndexSpy).toHaveBeenCalledWith('bosstank/btkunqv2.wav');
      expect(tank.monsterinfo.search).toBeTypeOf('function');

      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom');
      frandomSpy.mockReturnValueOnce(0.49);
      tank.monsterinfo.search!(tank);
      expect(soundSpy).toHaveBeenLastCalledWith(tank, 2, 'bosstank/btkunqv1.wav', 1, 1, 0);

      frandomSpy.mockReturnValueOnce(0.5);
      tank.monsterinfo.search!(tank);
      expect(soundSpy).toHaveBeenLastCalledWith(tank, 2, 'bosstank/btkunqv2.wav', 1, 1, 0);
    });

    it('does not precache or assign search sound in rerelease', () => {
      const ctx = createRulesetContext('rerelease');
      const soundIndexSpy = vi.spyOn(ctx.entities, 'soundIndex');
      const tank = ctx.entities.spawn();

      SP_monster_supertank(tank, ctx);

      expect(soundIndexSpy).not.toHaveBeenCalledWith('bosstank/btkunqv1.wav');
      expect(soundIndexSpy).not.toHaveBeenCalledWith('bosstank/btkunqv2.wav');
      expect(tank.monsterinfo.search).toBeUndefined();
    });
  });

  describe('mutant', () => {
    it('uses mutant_idle_v321 with scratch loop and idle sound in v321', () => {
      const ctx = createRulesetContext('v321');
      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const standSpy = vi.spyOn(aiModule, 'ai_stand').mockImplementation(() => {});
      const mutant = ctx.entities.spawn();

      SP_monster_mutant(mutant, ctx);
      mutant.monsterinfo.idle!(mutant);

      const move = mutant.monsterinfo.current_move!;
      expect(move.firstframe).toBe(113);
      expect(move.lastframe).toBe(125);
      expect(move.frames).toHaveLength(13);
      expect(move.frames.every((f) => f.dist === 0)).toBe(true);
      move.frames[0].ai?.(mutant, 0, ctx.entities);
      expect(standSpy).toHaveBeenCalledWith(mutant, 0, ctx.entities);
      expect(soundSpy).toHaveBeenCalledWith(mutant, 2, 'mutant/mutidle1.wav', 1, 2, 0);

      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom');
      mutant.monsterinfo.nextframe = 0;
      frandomSpy.mockReturnValueOnce(0.74);
      move.frames[6].think?.(mutant, ctx.entities);
      expect(mutant.monsterinfo.nextframe).toBe(116);

      mutant.monsterinfo.nextframe = 0;
      frandomSpy.mockReturnValueOnce(0.75);
      move.frames[6].think?.(mutant, ctx.entities);
      expect(mutant.monsterinfo.nextframe).toBe(0);

      move.endfunc?.(mutant, ctx.entities);
      expect(mutant.monsterinfo.current_move!.firstframe).toBe(0);
      standSpy.mockRestore();
    });

    it('keeps mutant_stand as idle without playing idle sound in rerelease', () => {
      const ctx = createRulesetContext('rerelease');
      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const mutant = ctx.entities.spawn();

      SP_monster_mutant(mutant, ctx);
      mutant.monsterinfo.idle!(mutant);

      expect(mutant.monsterinfo.current_move!.firstframe).toBe(0);
      expect(soundSpy).not.toHaveBeenCalled();
    });
  });

  describe('boss2', () => {
    it('precaches and conditionally plays bhvunqv1 search sound in v321', () => {
      const ctx = createRulesetContext('v321');
      const soundIndexSpy = vi.spyOn(ctx.entities, 'soundIndex');
      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const boss = ctx.entities.spawn();

      SP_monster_boss2(boss, ctx);

      expect(soundIndexSpy).toHaveBeenCalledWith('bosshovr/bhvunqv1.wav');
      expect(boss.monsterinfo.search).toBeTypeOf('function');

      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom');
      frandomSpy.mockReturnValueOnce(0.49);
      boss.monsterinfo.search!(boss);
      expect(soundSpy).toHaveBeenCalledTimes(1);
      expect(soundSpy).toHaveBeenCalledWith(boss, 2, 'bosshovr/bhvunqv1.wav', 1, 0, 0);

      frandomSpy.mockReturnValueOnce(0.5);
      boss.monsterinfo.search!(boss);
      expect(soundSpy).toHaveBeenCalledTimes(1);
    });

    it('runs without an enemy in v321 unless StandGround is set, and keeps rerelease enemy check', () => {
      const v321 = createRulesetContext('v321');
      const v321Boss = v321.entities.spawn();
      SP_monster_boss2(v321Boss, v321);

      v321Boss.enemy = null;
      v321Boss.monsterinfo.run!(v321Boss);
      expect(v321Boss.monsterinfo.current_move!.firstframe).toBe(0);
      expect(v321Boss.monsterinfo.current_move!.frames.every((f) => f.dist === 8)).toBe(true);

      v321Boss.monsterinfo.aiflags |= AIFlags.StandGround;
      v321Boss.monsterinfo.run!(v321Boss);
      expect(v321Boss.monsterinfo.current_move!.firstframe).toBe(29);

      const rr = createRulesetContext('rerelease');
      const rrBoss = rr.entities.spawn();
      SP_monster_boss2(rrBoss, rr);
      expect(rrBoss.monsterinfo.search).toBeUndefined();
      expect(rrBoss.monsterinfo.checkattack).toBe(M_CheckAttack);

      rrBoss.enemy = null;
      rrBoss.monsterinfo.run!(rrBoss);
      expect(rrBoss.monsterinfo.current_move!.firstframe).toBe(29);

      const enemy = rr.entities.spawn();
      enemy.health = 100;
      rrBoss.enemy = enemy;
      rrBoss.monsterinfo.run!(rrBoss);
      expect(rrBoss.monsterinfo.current_move!.firstframe).toBe(0);
      expect(rrBoss.monsterinfo.current_move!.frames.every((f) => f.dist === 10)).toBe(true);
    });

    it('uses Boss2_CheckAttack mask, yaw, ranges, chances, cooldown, and fly fallback in v321', () => {
      const ctx = createRulesetContext('v321');
      const boss = ctx.entities.spawn();
      boss.origin = { x: 0, y: 0, z: 0 };
      SP_monster_boss2(boss, ctx);

      const enemy = ctx.entities.spawn();
      enemy.health = 100;
      enemy.viewheight = 22;
      enemy.origin = { x: 200, y: 0, z: 0 };
      boss.enemy = enemy;

      expect(boss.monsterinfo.checkattack).toBeTypeOf('function');
      expect(boss.monsterinfo.checkattack).not.toBe(M_CheckAttack);

      const expectedMask = CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_SLIME | CONTENTS_LAVA;
      expect(expectedMask & CONTENTS_WINDOW).toBe(0);

      const traceSpy = vi.spyOn(ctx.entities, 'trace');
      // Blocked sight returns false and uses mask without CONTENTS_WINDOW
      traceSpy.mockReturnValueOnce({ ent: null, fraction: 0.5 } as any);
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(false);
      expect(traceSpy).toHaveBeenLastCalledWith(
        { x: 0, y: 0, z: boss.viewheight },
        null,
        null,
        { x: 200, y: 0, z: 22 },
        boss,
        expectedMask,
      );

      // Clear shot check passes; dead enemy skips trace
      traceSpy.mockClear();
      enemy.health = 0;
      enemy.origin = { x: 0, y: -50, z: 0 };
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(true);
      expect(traceSpy).not.toHaveBeenCalled();
      expect(boss.ideal_yaw).toBe(-90);
      expect(boss.monsterinfo.attack_state).toBe(AttackState.Missile);

      // Melee with melee callback sets AttackState.Melee
      boss.monsterinfo.melee = () => {};
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(true);
      expect(boss.monsterinfo.attack_state).toBe(AttackState.Melee);
      boss.monsterinfo.melee = undefined;

      // Missile checks: attack missing, cooldown active, or FAR (>= 1000)
      enemy.health = 100;
      traceSpy.mockReturnValue({ ent: enemy, fraction: 1 } as any);
      enemy.origin = { x: 200, y: 0, z: 0 };

      const savedAttack = boss.monsterinfo.attack;
      boss.monsterinfo.attack = undefined;
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(false);
      boss.monsterinfo.attack = savedAttack;

      ctx.entities.timeSeconds = 5;
      boss.monsterinfo.attack_finished = 6;
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(false);
      boss.monsterinfo.attack_finished = 0;

      enemy.origin = { x: 1000, y: 0, z: 0 };
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(false);

      // Near/mid uses 0.8 regardless of skill; hit sets attack_finished = now + 2 * frandom()
      enemy.origin = { x: 600, y: 0, z: 0 };
      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom');
      Object.defineProperty(ctx.entities, 'skill', { value: 0, configurable: true });
      frandomSpy.mockReturnValueOnce(0.79).mockReturnValueOnce(0.25);
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(true);
      expect(boss.monsterinfo.attack_state).toBe(AttackState.Missile);
      expect(boss.monsterinfo.attack_finished).toBe(5.5);

      // Miss on 0.81 even at skill 3; Fly draws again (< 0.3 Sliding, >= 0.3 Straight)
      boss.monsterinfo.attack_finished = 0;
      Object.defineProperty(ctx.entities, 'skill', { value: 3, configurable: true });
      frandomSpy.mockReturnValueOnce(0.81).mockReturnValueOnce(0.29);
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(false);
      expect(boss.monsterinfo.attack_state).toBe(AttackState.Sliding);

      frandomSpy.mockReturnValueOnce(0.81).mockReturnValueOnce(0.3);
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(false);
      expect(boss.monsterinfo.attack_state).toBe(AttackState.Straight);

      // StandGround uses 0.4
      boss.monsterinfo.aiflags |= AIFlags.StandGround;
      frandomSpy.mockReturnValueOnce(0.39).mockReturnValueOnce(0.5);
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(true);
      expect(boss.monsterinfo.attack_finished).toBe(6);

      boss.monsterinfo.attack_finished = 0;
      boss.flags |= EntityFlags.Fly;
      frandomSpy.mockReturnValueOnce(0.41).mockReturnValueOnce(0.5);
      expect(boss.monsterinfo.checkattack!(boss, ctx.entities)).toBe(false);
      expect(boss.monsterinfo.attack_state).toBe(AttackState.Straight);
    });
  });
});

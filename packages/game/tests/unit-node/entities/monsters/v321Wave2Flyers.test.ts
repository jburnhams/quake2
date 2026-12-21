import { describe, expect, it } from 'vitest';
import { createTestContext } from '@quake2ts/test-utils';
import { SP_monster_hover } from '../../../../src/entities/monsters/hover.js';
import { SP_monster_floater } from '../../../../src/entities/monsters/floater.js';
import { SP_monster_flyer } from '../../../../src/entities/monsters/flyer.js';
import { SP_monster_tank } from '../../../../src/entities/monsters/tank.js';
import { SP_monster_flipper } from '../../../../src/entities/monsters/flipper.js';
import { DeadFlag } from '../../../../src/entities/entity.js';
import { AIFlags } from '../../../../src/ai/constants.js';

function createRulesetContext(ruleset: 'v321' | 'rerelease', mapname?: string) {
  const context = createTestContext({ seed: 321 });
  Object.defineProperty(context.entities, 'ruleset', { value: ruleset });
  if (mapname !== undefined) {
    context.entities.level.mapname = mapname;
  }
  return context;
}

describe('v3.21 Wave-2 flyer/hover/floater/tank parity', () => {
  describe('hover', () => {
    it('omits rerelease alternate-fly parameters in v321', () => {
      const ctx = createRulesetContext('v321');
      const hover = ctx.entities.spawn();
      hover.classname = 'monster_hover';
      SP_monster_hover(hover, ctx);

      expect(hover.monsterinfo.aiflags & AIFlags.AlternateFly).toBe(0);
      expect(hover.monsterinfo.fly_thrusters).toBeUndefined();
      expect(hover.monsterinfo.fly_acceleration).toBeUndefined();
      expect(hover.monsterinfo.fly_speed).toBeUndefined();
      expect(hover.monsterinfo.fly_min_distance).toBeUndefined();
      expect(hover.monsterinfo.fly_max_distance).toBeUndefined();
    });

    it('keeps rerelease alternate-fly parameters outside v321', () => {
      const ctx = createRulesetContext('rerelease');
      const hover = ctx.entities.spawn();
      hover.classname = 'monster_hover';
      SP_monster_hover(hover, ctx);

      expect(hover.monsterinfo.aiflags & AIFlags.AlternateFly).toBeTruthy();
      expect(hover.monsterinfo.fly_thrusters).toBe(false);
      expect(hover.monsterinfo.fly_acceleration).toBe(20);
      expect(hover.monsterinfo.fly_speed).toBe(120);
      expect(hover.monsterinfo.fly_min_distance).toBe(150);
      expect(hover.monsterinfo.fly_max_distance).toBe(350);
    });
  });

  describe('floater', () => {
    it('only checks StandGround in floater_run under v321 (matches m_float.c:516-522)', () => {
      const ctx = createRulesetContext('v321');
      const floater = ctx.entities.spawn();
      SP_monster_floater(floater, ctx);

      // player_noise has health === 0 and must still enter run_move_v321
      const noise = ctx.entities.spawn();
      noise.classname = 'player_noise';
      noise.health = 0;
      floater.enemy = noise;
      floater.monsterinfo.run?.(floater);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(144);
      expect(floater.monsterinfo.current_move?.lastframe).toBe(195);
      expect(floater.monsterinfo.current_move?.frames.every((f) => f.dist === 13)).toBe(true);

      // Missing enemy still enters run_move_v321 when not StandGround
      floater.enemy = null;
      floater.monsterinfo.run?.(floater);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(144);
      expect(floater.monsterinfo.current_move?.frames.every((f) => f.dist === 13)).toBe(true);

      // StandGround stays in stand_move
      floater.monsterinfo.aiflags |= AIFlags.StandGround;
      floater.monsterinfo.run?.(floater);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(144);
      expect(floater.monsterinfo.current_move?.frames.every((f) => f.dist === 0)).toBe(true);
    });

    it('keeps rerelease floater_run behavior', () => {
      const ctx = createRulesetContext('rerelease');
      const floater = ctx.entities.spawn();
      SP_monster_floater(floater, ctx);

      const noise = ctx.entities.spawn();
      noise.classname = 'player_noise';
      noise.health = 0;
      floater.enemy = noise;
      floater.monsterinfo.run?.(floater);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(144);
      expect(floater.monsterinfo.current_move?.frames.every((f) => f.dist === 0)).toBe(true);

      const enemy = ctx.entities.spawn();
      enemy.health = 100;
      floater.enemy = enemy;
      floater.monsterinfo.run?.(floater);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(0);
      expect(floater.monsterinfo.current_move?.lastframe).toBe(45);
    });
  });

  describe('flyer', () => {
    it('sets maxs.z to 32 and applies jail5 z=-104 target fix in v321', () => {
      const ctx = createRulesetContext('v321', 'JAIL5');
      const flyer = ctx.entities.spawn();
      flyer.origin = { x: 100, y: 200, z: -104 };
      flyer.target = 'flyer_trigger';
      flyer.targetname = 'old_name';
      SP_monster_flyer(flyer, ctx);

      expect(flyer.maxs).toEqual({ x: 16, y: 16, z: 32 });
      expect(flyer.targetname).toBe('flyer_trigger');
      expect(flyer.target).toBeUndefined();
    });

    it('does not apply jail5 target fix for other origins or maps in v321', () => {
      const ctxSameMap = createRulesetContext('v321', 'jail5');
      const otherZ = ctxSameMap.entities.spawn();
      otherZ.origin = { x: 0, y: 0, z: -100 };
      otherZ.target = 'flyer_trigger';
      otherZ.targetname = 'old_name';
      SP_monster_flyer(otherZ, ctxSameMap);
      expect(otherZ.maxs).toEqual({ x: 16, y: 16, z: 32 });
      expect(otherZ.target).toBe('flyer_trigger');
      expect(otherZ.targetname).toBe('old_name');

      const ctxOtherMap = createRulesetContext('v321', 'jail4');
      const otherMap = ctxOtherMap.entities.spawn();
      otherMap.origin = { x: 0, y: 0, z: -104 };
      otherMap.target = 'flyer_trigger';
      otherMap.targetname = 'old_name';
      SP_monster_flyer(otherMap, ctxOtherMap);
      expect(otherMap.target).toBe('flyer_trigger');
      expect(otherMap.targetname).toBe('old_name');
    });

    it('keeps rerelease maxs.z=16 and skips jail5 target fix outside v321', () => {
      const ctx = createRulesetContext('rerelease', 'jail5');
      const flyer = ctx.entities.spawn();
      flyer.origin = { x: 100, y: 200, z: -104 };
      flyer.target = 'flyer_trigger';
      flyer.targetname = 'old_name';
      SP_monster_flyer(flyer, ctx);

      expect(flyer.maxs).toEqual({ x: 16, y: 16, z: 16 });
      expect(flyer.target).toBe('flyer_trigger');
      expect(flyer.targetname).toBe('old_name');
    });
  });

  describe('tank', () => {
    it('omits IgnoreShots and blindfire in v321', () => {
      const ctx = createRulesetContext('v321');
      const tank = ctx.entities.spawn();
      SP_monster_tank(tank, ctx);

      expect(tank.monsterinfo.aiflags & AIFlags.IgnoreShots).toBe(0);
      expect(tank.monsterinfo.blindfire).toBeFalsy();
    });

    it('sets IgnoreShots and blindfire in rerelease', () => {
      const ctx = createRulesetContext('rerelease');
      const tank = ctx.entities.spawn();
      SP_monster_tank(tank, ctx);

      expect(tank.monsterinfo.aiflags & AIFlags.IgnoreShots).toBeTruthy();
      expect(tank.monsterinfo.blindfire).toBe(true);
    });
  });

  describe('flipper', () => {
    it('gibs cleanly with ThrowGib321 and ThrowHead321 in v321 without freeing self', () => {
      const ctx = createRulesetContext('v321');
      const flipper = ctx.entities.spawn();
      SP_monster_flipper(flipper, ctx);
      const spawnCallsBefore = (ctx.entities.spawn as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
      const freeCallsBefore = (ctx.entities.free as unknown as { mock: { calls: unknown[] } }).mock.calls.length;

      flipper.health = -40;
      expect(() => flipper.die!(flipper, null, null, 50, flipper.origin)).not.toThrow();

      expect(flipper.deadflag).toBe(DeadFlag.Dead);
      const spawnCallsAfter = (ctx.entities.spawn as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
      const freeCallsAfter = (ctx.entities.free as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
      expect(spawnCallsAfter - spawnCallsBefore).toBe(4);
      expect(freeCallsAfter - freeCallsBefore).toBe(0);
    });

    it('gibs cleanly with throwGibs and frees self in rerelease', () => {
      const ctx = createRulesetContext('rerelease');
      const flipper = ctx.entities.spawn();
      SP_monster_flipper(flipper, ctx);
      const freeCallsBefore = (ctx.entities.free as unknown as { mock: { calls: unknown[] } }).mock.calls.length;

      flipper.health = -40;
      expect(() => flipper.die!(flipper, null, null, 50, flipper.origin)).not.toThrow();

      const freeCallsAfter = (ctx.entities.free as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
      expect(freeCallsAfter - freeCallsBefore).toBe(1);
    });
  });
});

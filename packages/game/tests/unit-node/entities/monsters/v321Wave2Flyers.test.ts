import { describe, expect, it, vi } from 'vitest';
import { EntityEffects, ServerCommand } from '@quake2ts/shared';
import { createTestContext } from '@quake2ts/test-utils';
import { SP_monster_hover } from '../../../../src/entities/monsters/hover.js';
import { SP_monster_floater } from '../../../../src/entities/monsters/floater.js';
import { SP_monster_flyer } from '../../../../src/entities/monsters/flyer.js';
import { SP_monster_tank } from '../../../../src/entities/monsters/tank.js';
import { SP_monster_flipper } from '../../../../src/entities/monsters/flipper.js';
import { DeadFlag, Entity } from '../../../../src/entities/entity.js';
import { AIFlags } from '../../../../src/ai/constants.js';
import { MZ2 } from '../../../../src/entities/monsters/flash.js';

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

    it('uses pain1/pain2 moves, skin threshold, debounce, and skill===3 guard in v321', () => {
      const ctx = createRulesetContext('v321');
      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const floater = ctx.entities.spawn();
      SP_monster_floater(floater, ctx);
      floater.max_health = 201;
      floater.health = 100; // not < Math.trunc(201 / 2) === 100
      floater.skin = 0;

      // (2 + 1) % 3 === 0 -> pain1
      vi.spyOn(ctx.entities.rng, 'irandomUint32').mockReturnValueOnce(2);
      ctx.entities.timeSeconds = 10;
      floater.pain!(floater, null, 0, 5);
      expect(floater.skin).toBe(0);
      expect(floater.pain_debounce_time).toBe(13);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(117);
      expect(floater.monsterinfo.current_move?.lastframe).toBe(123);
      expect(floater.monsterinfo.current_move?.frames).toHaveLength(7);
      expect(floater.monsterinfo.current_move?.frames.every((f) => f.dist === 0)).toBe(true);
      expect(soundSpy).toHaveBeenCalledWith(floater, 2, 'floater/fltpain1.wav', 1, 1, 0);

      // Debounce suppresses sound and move change before time 13, but still updates skin
      floater.health = 99;
      ctx.entities.timeSeconds = 12.9;
      floater.pain!(floater, null, 0, 5);
      expect(floater.skin).toBe(1);
      expect(soundSpy).toHaveBeenCalledTimes(1);

      // Endfunc returns to run_move_v321
      floater.monsterinfo.current_move?.endfunc?.(floater, ctx.entities);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(144);
      expect(floater.monsterinfo.current_move?.frames.every((f) => f.dist === 13)).toBe(true);

      // (0 + 1) % 3 !== 0 -> pain2
      vi.spyOn(ctx.entities.rng, 'irandomUint32').mockReturnValueOnce(0);
      ctx.entities.timeSeconds = 13;
      floater.pain!(floater, null, 0, 5);
      expect(floater.pain_debounce_time).toBe(16);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(124);
      expect(floater.monsterinfo.current_move?.lastframe).toBe(131);
      expect(floater.monsterinfo.current_move?.frames).toHaveLength(8);
      expect(floater.monsterinfo.current_move?.frames.every((f) => f.dist === 0)).toBe(true);
      expect(soundSpy).toHaveBeenLastCalledWith(floater, 2, 'floater/fltpain2.wav', 1, 1, 0);

      // Nightmare (skill === 3) updates debounce but skips pain anim/sound
      ctx.entities.skill = 3;
      ctx.entities.timeSeconds = 20;
      floater.monsterinfo.current_move = undefined;
      floater.pain!(floater, null, 0, 5);
      expect(floater.pain_debounce_time).toBe(23);
      expect(floater.monsterinfo.current_move).toBeUndefined();
      expect(soundSpy).toHaveBeenCalledTimes(2);
    });

    it('uses attack1_move_v321 7-shot blaster burst with HyperBlaster effect on frames 34 and 37', () => {
      const ctx = createRulesetContext('v321');
      ctx.entities.skill = 0;
      const spawned: Entity[] = [];
      const origSpawn = ctx.entities.spawn.getMockImplementation();
      vi.spyOn(ctx.entities, 'spawn').mockImplementation(() => {
        const ent = origSpawn ? origSpawn() : new Entity(spawned.length + 1);
        spawned.push(ent);
        return ent;
      });
      const multicastSpy = vi.spyOn(ctx.entities, 'multicast');

      const floater = ctx.entities.spawn();
      SP_monster_floater(floater, ctx);
      floater.origin = { x: 0, y: 0, z: 0 };
      floater.angles = { x: 0, y: 0, z: 0 };
      const enemy = ctx.entities.spawn();
      enemy.origin = { x: 200, y: 0, z: 0 };
      enemy.viewheight = 22;
      floater.enemy = enemy;

      floater.monsterinfo.attack?.(floater, ctx.entities);
      const move = floater.monsterinfo.current_move!;
      expect(move.firstframe).toBe(31);
      expect(move.lastframe).toBe(44);
      expect(move.frames).toHaveLength(14);
      expect(move.frames.map((f) => Boolean(f.think))).toEqual([
        false, false, false, true, true, true, true, true, true, true, false, false, false, false,
      ]);

      spawned.length = 0;
      multicastSpy.mockClear();
      for (let i = 3; i <= 9; i++) {
        floater.frame = 31 + i;
        move.frames[i]!.think!(floater, ctx.entities);
      }

      expect(spawned).toHaveLength(7);
      expect(spawned.map((b) => b.effects)).toEqual([
        EntityEffects.HyperBlaster,
        0,
        0,
        EntityEffects.HyperBlaster,
        0,
        0,
        0,
      ]);
      // Offset for MZ2.FLOAT_BLASTER_1 at angles (0,0,0) is (32.5, -0.8, 10)
      expect(spawned[0]!.origin.x).toBeCloseTo(32.5, 4);
      expect(spawned[0]!.origin.y).toBeCloseTo(0.8, 4);
      expect(spawned[0]!.origin.z).toBeCloseTo(10, 4);
      // Aimed at (200, 0, 22) from (32.5, 0.8, 10) at speed 1000
      const dx = 200 - 32.5;
      const dy = 0 - 0.8;
      const dz = 22 - 10;
      const len = Math.hypot(dx, dy, dz);
      expect(spawned[0]!.velocity.x).toBeCloseTo((dx / len) * 1000, 2);
      expect(spawned[0]!.velocity.y).toBeCloseTo((dy / len) * 1000, 2);
      expect(spawned[0]!.velocity.z).toBeCloseTo((dz / len) * 1000, 2);
      expect(spawned[0]!.dmg).toBe(1);
      expect(multicastSpy).toHaveBeenCalledTimes(7);
      expect(multicastSpy.mock.calls[0]![2]).toBe(ServerCommand.muzzleflash2);
      expect(multicastSpy.mock.calls[0]![4]).toBe(MZ2.FLOAT_BLASTER_1);

      move.endfunc?.(floater, ctx.entities);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(144);
      expect(floater.monsterinfo.current_move?.frames.every((f) => f.dist === 13)).toBe(true);
    });

    it('keeps rerelease floater attack_move and pain behavior', () => {
      const ctx = createRulesetContext('rerelease');
      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const floater = ctx.entities.spawn();
      SP_monster_floater(floater, ctx);

      floater.monsterinfo.attack?.(floater, ctx.entities);
      const move = floater.monsterinfo.current_move!;
      expect(move.firstframe).toBe(46);
      expect(move.lastframe).toBe(65);
      expect(move.frames).toHaveLength(20);
      expect(move.frames.filter((f) => f.think)).toHaveLength(1);
      expect(Boolean(move.frames[10]!.think)).toBe(true);

      floater.health = 150;
      floater.monsterinfo.current_move = undefined;
      floater.pain!(floater, null, 0, 5);
      expect(floater.monsterinfo.current_move).toBeUndefined();
      expect(soundSpy).toHaveBeenCalledTimes(1);
      expect(soundSpy.mock.calls[0]![1]).toBe(0);

      floater.health = 50;
      floater.pain!(floater, null, 0, 5);
      expect(floater.monsterinfo.current_move?.firstframe).toBe(66);
      expect(floater.monsterinfo.current_move?.lastframe).toBe(71);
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

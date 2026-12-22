import { describe, expect, it, vi } from 'vitest';
import { ATTN_NONE, ZERO_VEC3 } from '@quake2ts/shared';
import { createTestContext } from '@quake2ts/test-utils';
import { AIFlags } from '../../../src/ai/constants.js';
import { FindTarget, FoundTarget, ai_checkattack, ai_run } from '../../../src/ai/g_ai.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import { SPAWNFLAG_LASER_ON } from '../../../src/entities/laser.js';
import { ServerFlags, Solid, type Entity } from '../../../src/entities/entity.js';
import { SP_monster_jorg } from '../../../src/entities/monsters/jorg.js';
import { SP_monster_soldier_light } from '../../../src/entities/monsters/soldier.js';
import { checkClearShot } from '../../../src/entities/monsters/supertank.js';
import { createDefaultSpawnRegistry } from '../../../src/entities/spawn.js';
import { floorWorld } from '../ai/floorWorld.js';

function createRulesetContext(ruleset: 'v321' | 'rerelease') {
  const context = createTestContext({ seed: 321 });
  Object.defineProperty(context.entities, 'ruleset', { value: ruleset });
  return context;
}

describe('Phase 1 Wave B parity fixes', () => {
  describe('target_earthquake', () => {
    it('matches v3.21 sound interval, velocity kick, groundentity clearing, and ms-rounded times', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const registry = createDefaultSpawnRegistry();

      const quake = sys.spawn();
      quake.classname = 'target_earthquake';
      quake.origin = { x: 10, y: 20, z: 30 };
      quake.speed = 200;
      quake.count = 5;
      registry.get('target_earthquake')!(quake, { ...ctx, keyValues: {} });

      const player = sys.spawn();
      player.inUse = true;
      player.client = {} as any;
      player.svflags |= ServerFlags.Player;
      player.mass = 200;
      player.groundentity = sys.world;
      player.velocity = { x: 10, y: -20, z: 0 };

      const nonClient = sys.spawn();
      nonClient.inUse = true;
      nonClient.groundentity = sys.world;
      nonClient.velocity = { x: 0, y: 0, z: 0 };

      const soundSpy = vi.spyOn(sys, 'positionedSound');
      const crandomSpy = vi.spyOn(sys.rng, 'crandom').mockReturnValueOnce(0.5).mockReturnValueOnce(-0.25);

      // 23.6 + 0.1 must round cleanly to 23.7 (no 23.700000000000003 drift)
      sys.timeSeconds = 23.6;
      quake.use!(quake, player, player);
      expect(quake.timestamp).toBe(28.6);
      expect(quake.nextthink).toBe(23.7);
      expect(quake.last_move_time).toBe(0);
      expect(quake.activator).toBe(player);

      sys.timeSeconds = 23.7;
      quake.think!(quake);
      expect(soundSpy).toHaveBeenCalledTimes(1);
      expect(soundSpy).toHaveBeenCalledWith(quake.origin, quake, 0, 'world/quake.wav', 1.0, ATTN_NONE, 0);
      expect(quake.last_move_time).toBe(24.2);
      expect(quake.nextthink).toBe(23.8);
      expect(player.groundentity).toBeNull();
      expect(player.velocity).toEqual({
        x: Math.fround(10 + Math.fround(0.5 * 150)),
        y: Math.fround(-20 + Math.fround(-0.25 * 150)),
        z: Math.fround(200 * Math.fround(100 / 200)),
      });
      expect(nonClient.groundentity).toBe(sys.world);
      expect(crandomSpy).toHaveBeenCalledTimes(2);

      // Before 24.2, sound does not re-trigger
      soundSpy.mockClear();
      sys.timeSeconds = 24.1;
      quake.think!(quake);
      expect(soundSpy).not.toHaveBeenCalled();
      expect(quake.nextthink).toBe(24.2);

      // Past timestamp, does not reschedule
      sys.timeSeconds = 28.6;
      quake.nextthink = 0;
      quake.think!(quake);
      expect(soundSpy).toHaveBeenCalledTimes(1);
      expect(quake.nextthink).toBe(0);
    });

    it('preserves rerelease target_earthquake behavior', () => {
      const ctx = createRulesetContext('rerelease');
      const sys = ctx.entities;
      const registry = createDefaultSpawnRegistry();

      const quake = sys.spawn();
      quake.classname = 'target_earthquake';
      quake.speed = 200;
      quake.count = 5;
      registry.get('target_earthquake')!(quake, { ...ctx, keyValues: {} });

      const player = sys.spawn();
      player.inUse = true;
      player.client = {} as any;
      player.svflags |= ServerFlags.Player;
      player.groundentity = sys.world;
      player.velocity = { x: 0, y: 0, z: 0 };

      const soundSpy = vi.spyOn(sys, 'positionedSound');
      sys.timeSeconds = 10.0;
      quake.use!(quake, player, player);
      sys.timeSeconds = 10.1;
      quake.think!(quake);

      expect(soundSpy).toHaveBeenCalledWith(quake.origin, quake, 2, 'world/quake.wav', 1.0, ATTN_NONE, 0);
      expect(quake.last_move_time).toBe(16.6);
      expect(player.groundentity).toBe(sys.world);
      expect(player.velocity).toEqual({ x: 0, y: 0, z: 0 });
      expect(player.client.quake_time).toBeCloseTo(10.3);
    });
  });

  describe('info_notnull bounds and target_laser aim point', () => {
    it('sets absmin === absmax === origin and skips finalizeSpawn linkentity bloat', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const registry = createDefaultSpawnRegistry();
      const linkSpy = vi.spyOn(sys, 'linkentity');

      const marker = sys.spawn();
      marker.classname = 'info_notnull';
      marker.targetname = 'laser_aim';
      marker.origin = { x: 100, y: 200, z: 300 };
      registry.get('info_notnull')!(marker, { ...ctx, keyValues: {} });
      sys.finalizeSpawn(marker);

      expect(marker.absmin).toEqual({ x: 100, y: 200, z: 300 });
      expect(marker.absmax).toEqual({ x: 100, y: 200, z: 300 });
      expect(marker.size).toEqual({ x: 0, y: 0, z: 0 });
      expect(linkSpy).not.toHaveBeenCalledWith(marker);

      const laser = sys.spawn();
      laser.classname = 'target_laser';
      laser.origin = { x: 0, y: 200, z: 300 };
      laser.target = 'laser_aim';
      laser.spawnflags = SPAWNFLAG_LASER_ON;
      registry.get('target_laser')!(laser, { ...ctx, keyValues: {} });

      // target_laser start think resolves enemy and aims straight along +X
      sys.timeSeconds = 0.5;
      laser.think!(laser, sys);
      sys.timeSeconds = 0.6;
      laser.think!(laser, sys);
      expect(laser.enemy).toBe(marker);
      expect(laser.movedir).toEqual({ x: 1, y: 0, z: 0 });
    });
  });

  describe('g_ai.ts v3.21 parity', () => {
    it('does not overwrite saved_goal in FoundTarget or recordSighting, and omits skill 0/1 attack_finished bonus', () => {
      const { entities, spawned, player } = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 40" }', { ruleset: 'v321' });
      Object.defineProperty(entities, 'skill', { value: 0, configurable: true });
      Object.defineProperty(entities, 'timeSeconds', { value: 5.0, configurable: true });
      const m = spawned[0]!;
      const p = player({ x: 100, y: 0, z: 40 });
      m.enemy = p;
      const saved = { x: 999, y: 888, z: 777 };
      m.monsterinfo.saved_goal = { ...saved };
      m.monsterinfo.attack_finished = 0;

      FoundTarget(m, entities);
      expect(m.monsterinfo.saved_goal).toEqual(saved);
      expect(m.monsterinfo.last_sighting).toEqual(p.origin);
      // HuntTarget calls AttackFinished(self, 1); no +0.4 skill-0 bonus under v3.21
      expect(m.monsterinfo.attack_finished).toBe(6.0);

      // Visible enemy in ai_checkattack calls recordSighting -> must still preserve saved_goal
      p.origin = { x: 120, y: 0, z: 40 };
      ai_checkattack(m, 0, entities);
      expect(m.monsterinfo.last_sighting).toEqual(p.origin);
      expect(m.monsterinfo.saved_goal).toEqual(saved);

      // Rerelease keeps saved_goal update and skill 0 bonus
      const rr = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 40" }', { ruleset: 'rerelease' });
      Object.defineProperty(rr.entities, 'skill', { value: 0, configurable: true });
      Object.defineProperty(rr.entities, 'timeSeconds', { value: 5.0, configurable: true });
      const rrm = rr.spawned[0]!;
      const rrp = rr.player({ x: 100, y: 0, z: 40 });
      rrm.enemy = rrp;
      rrm.monsterinfo.saved_goal = { ...saved };
      FoundTarget(rrm, rr.entities);
      expect(rrm.monsterinfo.saved_goal).toEqual(rrp.origin);
      expect(rrm.monsterinfo.attack_finished).toBe(6.0);
    });

    it('bypasses close_sight_tripped in FindTarget under v3.21', () => {
      const { entities, spawned, player } = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 40" }', { ruleset: 'v321' });
      const m = spawned[0]!;
      const p = player({ x: 80, y: 0, z: 40 });
      p.light_level = 100;
      entities.level.sight_client = p;
      m.monsterinfo.close_sight_tripped = true;
      const sightSpy = vi.fn();
      m.monsterinfo.sight = sightSpy;

      expect(FindTarget(m, entities)).toBe(true);
      expect(sightSpy).toHaveBeenCalledTimes(1);
      expect(m.monsterinfo.close_sight_tripped).toBe(true);

      // Rerelease suppresses sight sound when close_sight_tripped is already set
      const rr = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 40" }', { ruleset: 'rerelease' });
      const rrm = rr.spawned[0]!;
      const rrp = rr.player({ x: 80, y: 0, z: 40 });
      rrp.light_level = 100;
      rr.entities.level.sight_client = rrp;
      rrm.monsterinfo.close_sight_tripped = true;
      const rrSightSpy = vi.fn();
      rrm.monsterinfo.sight = rrSightSpy;

      expect(FindTarget(rrm, rr.entities)).toBe(true);
      expect(rrSightSpy).not.toHaveBeenCalled();
    });

    it('returns false unconditionally for AI_COMBAT_POINT in ai_checkattack under v3.21', () => {
      const { entities, spawned, player } = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 40" }', { ruleset: 'v321' });
      const m = spawned[0]!;
      const p = player({ x: 20, y: 0, z: 40 });
      m.goalentity = p;
      m.enemy = p;
      m.monsterinfo.aiflags |= AIFlags.CombatPoint;
      m.monsterinfo.checkattack = vi.fn(() => true);

      expect(ai_checkattack(m, 0, entities)).toBe(false);
      expect(m.monsterinfo.checkattack).not.toHaveBeenCalled();
    });

    it('matches hesDeadJim StandGround handling under v3.21', () => {
      const { entities, spawned, player } = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 40" }', { ruleset: 'v321' });
      const m = spawned[0]!;
      const dead = player({ x: 50, y: 0, z: 40 });
      dead.health = 0;
      const moveTarget = entities.spawn();

      // With movetarget and AI_STAND_GROUND: v3.21 still calls walk(movetarget)
      m.enemy = dead;
      m.movetarget = moveTarget;
      m.monsterinfo.aiflags = AIFlags.StandGround | AIFlags.TempStandGround;
      const walkSpy = vi.fn();
      const standSpy = vi.fn();
      m.monsterinfo.walk = walkSpy;
      m.monsterinfo.stand = standSpy;

      expect(ai_checkattack(m, 0, entities)).toBe(true);
      expect(m.goalentity).toBe(moveTarget);
      expect(walkSpy).toHaveBeenCalledTimes(1);
      expect(standSpy).not.toHaveBeenCalled();

      // Without movetarget: v3.21 calls stand and does NOT clear AI_STAND_GROUND | AI_TEMP_STAND_GROUND
      m.enemy = dead;
      m.movetarget = null;
      m.monsterinfo.aiflags = AIFlags.StandGround | AIFlags.TempStandGround;
      expect(ai_checkattack(m, 0, entities)).toBe(true);
      expect(standSpy).toHaveBeenCalledTimes(1);
      expect(m.monsterinfo.aiflags & (AIFlags.StandGround | AIFlags.TempStandGround)).toBe(
        AIFlags.StandGround | AIFlags.TempStandGround,
      );
    });

    it('does not call mi.unduck in ai_run under v3.21', () => {
      const { entities, spawned, player } = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 40" }', { ruleset: 'v321' });
      const m = spawned[0]!;
      m.enemy = player({ x: 200, y: 0, z: 40 });
      m.monsterinfo.aiflags |= AIFlags.Ducked;
      const unduckSpy = vi.fn();
      m.monsterinfo.unduck = unduckSpy;

      ai_run(m, 10, entities);
      expect(unduckSpy).not.toHaveBeenCalled();

      const rr = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 40" }', { ruleset: 'rerelease' });
      const rrm = rr.spawned[0]!;
      rrm.enemy = rr.player({ x: 200, y: 0, z: 40 });
      rrm.monsterinfo.aiflags |= AIFlags.Ducked;
      const rrUnduckSpy = vi.fn();
      rrm.monsterinfo.unduck = rrUnduckSpy;

      ai_run(rrm, 10, rr.entities);
      expect(rrUnduckSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('soldier v3.21 dodge, duck, pain, and blindfire', () => {
    it('wires classic soldier_dodge_v321, omits rerelease callbacks, and disables blindfire on soldier_light', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const soldier = sys.spawn();
      SP_monster_soldier_light(soldier, ctx);

      expect(soldier.monsterinfo.dodge).toBeTypeOf('function');
      expect(soldier.monsterinfo.duck).toBeUndefined();
      expect(soldier.monsterinfo.unduck).toBeUndefined();
      expect(soldier.monsterinfo.sidestep).toBeUndefined();
      expect(soldier.monsterinfo.blocked).toBeUndefined();
      expect(soldier.monsterinfo.blindfire).toBeFalsy();

      const rrCtx = createRulesetContext('rerelease');
      const rrSoldier = rrCtx.entities.spawn();
      SP_monster_soldier_light(rrSoldier, rrCtx);
      expect(rrSoldier.monsterinfo.duck).toBeTypeOf('function');
      expect(rrSoldier.monsterinfo.unduck).toBeTypeOf('function');
      expect(rrSoldier.monsterinfo.sidestep).toBeTypeOf('function');
      expect(rrSoldier.monsterinfo.blocked).toBeTypeOf('function');
      expect(rrSoldier.monsterinfo.blindfire).toBe(true);
    });

    it('implements soldier_dodge_v321, soldier_duck_*_v321, soldier_move_attack3_v321, and keeps Ducked on pain', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const soldier = sys.spawn();
      SP_monster_soldier_light(soldier, ctx);
      const attacker = sys.spawn();
      attacker.origin = { x: 200, y: 0, z: 0 };

      const frandomSpy = vi.spyOn(sys.rng, 'frandom');
      const linkSpy = vi.spyOn(sys, 'linkentity');
      sys.timeSeconds = 1.0;

      // > 0.25 returns early without setting enemy
      frandomSpy.mockReturnValueOnce(Math.fround(0.26));
      soldier.monsterinfo.dodge!(soldier, attacker, 0.5);
      expect(soldier.enemy).toBeNull();

      // skill 0 -> soldier_move_duck_v321 (frames 45..49)
      Object.defineProperty(sys, 'skill', { value: 0, configurable: true });
      frandomSpy.mockReturnValueOnce(0.1);
      soldier.monsterinfo.dodge!(soldier, attacker, 0.5);
      expect(soldier.enemy).toBe(attacker);
      const duckMove = soldier.monsterinfo.current_move!;
      expect(duckMove.firstframe).toBe(45);
      expect(duckMove.lastframe).toBe(49);
      expect(duckMove.frames.map((f) => f.dist)).toEqual([5, -1, 1, 0, 5]);

      // soldier_duck_down_v321 shrinks maxs.z by 32 and sets pausetime = now + 1
      linkSpy.mockClear();
      soldier.maxs = { x: 16, y: 16, z: 32 };
      duckMove.frames[0]!.think!(soldier, sys);
      expect(soldier.monsterinfo.aiflags & AIFlags.Ducked).toBeTruthy();
      expect(soldier.maxs.z).toBe(0);
      expect(soldier.takedamage).toBe(true);
      expect(soldier.monsterinfo.pausetime).toBe(Math.fround(2.0));
      expect(linkSpy).toHaveBeenCalledWith(soldier);

      // soldier_pain in v3.21 must NOT unduck or restore maxs.z
      frandomSpy.mockReturnValueOnce(0.1);
      soldier.pain!(soldier, attacker, 0, 5, DamageMod.BLASTER);
      expect(soldier.monsterinfo.aiflags & AIFlags.Ducked).toBeTruthy();
      expect(soldier.maxs.z).toBe(0);

      // soldier_duck_hold_v321 sets then clears AI_HOLD_FRAME
      duckMove.frames[1]!.think!(soldier, sys);
      expect(soldier.monsterinfo.aiflags & AIFlags.HoldFrame).toBeTruthy();
      sys.timeSeconds = 2.0;
      duckMove.frames[1]!.think!(soldier, sys);
      expect(soldier.monsterinfo.aiflags & AIFlags.HoldFrame).toBeFalsy();

      // soldier_duck_up_v321 restores maxs.z and clears AI_DUCKED
      linkSpy.mockClear();
      duckMove.frames[3]!.think!(soldier, sys);
      expect(soldier.monsterinfo.aiflags & AIFlags.Ducked).toBeFalsy();
      expect(soldier.maxs.z).toBe(32);
      expect(linkSpy).toHaveBeenCalledWith(soldier);

      // skill 1, r <= 0.33 -> soldier_move_attack3_v321 (frames 30..38, frame 0 think is null)
      Object.defineProperty(sys, 'skill', { value: 1, configurable: true });
      sys.timeSeconds = 3.0;
      frandomSpy.mockReturnValueOnce(0.1).mockReturnValueOnce(Math.fround(0.33));
      soldier.monsterinfo.dodge!(soldier, attacker, 0.5);
      expect(soldier.monsterinfo.pausetime).toBe(Math.fround(Math.fround(3.0) + Math.fround(0.5) + Math.fround(0.3)));
      const attack3Move = soldier.monsterinfo.current_move!;
      expect(attack3Move.firstframe).toBe(30);
      expect(attack3Move.lastframe).toBe(38);
      expect(attack3Move.frames[0]!.think).toBeNull();
      expect(attack3Move.frames[2]!.think).toBeTypeOf('function');
      expect(attack3Move.frames[5]!.think).toBeTypeOf('function');
      expect(attack3Move.frames[6]!.think).toBeTypeOf('function');

      // Frame 2 ducks down and fires
      attack3Move.frames[2]!.think!(soldier, sys);
      expect(soldier.monsterinfo.aiflags & AIFlags.Ducked).toBeTruthy();
      expect(soldier.monsterinfo.pausetime).toBe(Math.fround(4.0));

      // Frame 5 loops to attak303 (32) while time + 0.4 < pausetime
      soldier.monsterinfo.nextframe = 0;
      sys.timeSeconds = 3.5;
      attack3Move.frames[5]!.think!(soldier, sys);
      expect(soldier.monsterinfo.nextframe).toBe(32);

      soldier.monsterinfo.nextframe = 0;
      sys.timeSeconds = 3.6;
      attack3Move.frames[5]!.think!(soldier, sys);
      // level.time is float while 0.4 is double in C: fround(3.6) + 0.4 < 4.0 -> refires!
      expect(soldier.monsterinfo.nextframe).toBe(32);

      soldier.monsterinfo.nextframe = 0;
      sys.timeSeconds = 3.61;
      attack3Move.frames[5]!.think!(soldier, sys);
      expect(soldier.monsterinfo.nextframe).toBe(0);

      // Frame 6 ducks up
      attack3Move.frames[6]!.think!(soldier, sys);
      expect(soldier.monsterinfo.aiflags & AIFlags.Ducked).toBeFalsy();
      expect(soldier.maxs.z).toBe(32);

      // skill 2, r > 0.66 -> duck; r <= 0.66 -> attack3
      Object.defineProperty(sys, 'skill', { value: 2, configurable: true });
      frandomSpy.mockReturnValueOnce(0.1).mockReturnValueOnce(Math.fround(0.67));
      soldier.monsterinfo.dodge!(soldier, attacker, 0.2);
      expect(soldier.monsterinfo.current_move!.firstframe).toBe(45);

      frandomSpy.mockReturnValueOnce(0.1).mockReturnValueOnce(Math.fround(0.66));
      soldier.monsterinfo.dodge!(soldier, attacker, 0.2);
      expect(soldier.monsterinfo.current_move!.firstframe).toBe(30);
    });
  });

  describe('supertank checkClearShot trace arg order', () => {
    it('passes (start, ZERO_VEC3, ZERO_VEC3, end, self, mask) to context.trace', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const tank = sys.spawn();
      tank.origin = { x: 10, y: 20, z: 30 };
      tank.angles = { x: 0, y: 0, z: 0 };
      const enemy = sys.spawn();
      enemy.origin = { x: 200, y: 20, z: 30 };
      enemy.viewheight = 22;
      tank.enemy = enemy;

      const traceSpy = vi.spyOn(sys, 'trace').mockReturnValue({
        fraction: 1.0,
        ent: enemy,
      } as any);

      expect(checkClearShot(tank, { x: 5, y: 0, z: 10 }, sys)).toBe(true);
      expect(traceSpy).toHaveBeenCalledWith(
        { x: 15, y: 20, z: 40 },
        ZERO_VEC3,
        ZERO_VEC3,
        { x: 200, y: 20, z: 52 },
        tank,
        1 | 0x80,
      );
      expect(tank.solid).not.toBe(Solid.Trigger);
    });
  });

  describe('Wave B3: MakronToss classname and crusher T_Damage/debounce parity', () => {
    function makeMonsterVictim(sys: ReturnType<typeof createRulesetContext>['entities']) {
      const victim = sys.spawn();
      victim.svflags = ServerFlags.Monster;
      victim.takedamage = true;
      victim.health = 100;
      victim.max_health = 100;
      victim.pain = vi.fn();
      return victim;
    }

    it('MakronToss_v321 spawns Makron with classname noclass under v321', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const jorg = sys.spawn();
      jorg.origin = { x: 10, y: 20, z: 30 };
      SP_monster_jorg(jorg, ctx);

      sys.timeSeconds = 2.0;
      jorg.health = -3000;
      jorg.die!(jorg, sys.world, sys.world, 3000, ZERO_VEC3);

      const spawnSpy = vi.spyOn(sys, 'spawn');
      spawnSpy.mockClear();
      jorg.monsterinfo.current_move!.frames[48]!.think!(jorg, sys);
      const tossed = spawnSpy.mock.results[0]!.value as Entity;
      expect(tossed.classname).toBe('noclass');

      sys.timeSeconds = 2.8;
      tossed.think!(tossed, sys);
      expect(tossed.classname).toBe('noclass');
    });

    it('doorBlocked in v321 passes sys to T_Damage and does not throttle consecutive 0.1s frames', () => {
      const v321Ctx = createRulesetContext('v321');
      const v321Sys = v321Ctx.entities;
      const v321Reg = createDefaultSpawnRegistry();
      const v321Door = v321Sys.spawn();
      v321Door.classname = 'func_door';
      v321Door.dmg = 5;
      v321Door.wait = -1;
      v321Door.teammaster = v321Door;
      v321Reg.get('func_door')!(v321Door, { ...v321Ctx, keyValues: { dmg: '5', wait: '-1' } });

      const v321Victim = makeMonsterVictim(v321Sys);
      v321Sys.timeSeconds = 23.6;
      v321Door.moveinfo!.blocked!(v321Door, v321Victim);
      expect(v321Victim.health).toBe(95);
      expect(v321Victim.pain).toHaveBeenCalledTimes(1);
      expect(v321Victim.monsterinfo.damage_blood).toBeFalsy();
      expect(v321Door.touch_debounce_time).toBe(0);

      // Same timestamp and consecutive 0.1s frame are both unthrottled under v321
      v321Door.moveinfo!.blocked!(v321Door, v321Victim);
      v321Sys.timeSeconds = 23.7;
      v321Door.moveinfo!.blocked!(v321Door, v321Victim);
      expect(v321Victim.health).toBe(85);
      expect(v321Victim.pain).toHaveBeenCalledTimes(3);

      // Rerelease omits sys (preserving existing damage behavior without easy-mode halving)
      // and sets ms-rounded touch_debounce_time.
      const rrCtx = createRulesetContext('rerelease');
      const rrSys = rrCtx.entities;
      Object.defineProperty(rrSys, 'skill', { value: 0, configurable: true });
      const rrReg = createDefaultSpawnRegistry();
      const rrDoor = rrSys.spawn();
      rrDoor.classname = 'func_door';
      rrDoor.dmg = 5;
      rrDoor.wait = -1;
      rrDoor.teammaster = rrDoor;
      rrReg.get('func_door')!(rrDoor, { ...rrCtx, keyValues: { dmg: '5', wait: '-1' } });

      const rrVictim = makeMonsterVictim(rrSys);
      rrSys.timeSeconds = 23.6;
      rrDoor.moveinfo!.blocked!(rrDoor, rrVictim);
      expect(rrVictim.health).toBe(95);
      expect(rrVictim.pain).not.toHaveBeenCalled();
      expect(rrVictim.monsterinfo.damage_blood).toBe(5);
      expect(rrDoor.touch_debounce_time).toBe(23.7);

      // Easy-mode rerelease player hit keeps full dmg=5 (not halved to 2)
      const rrPlayer = rrSys.spawn();
      rrPlayer.health = 100;
      rrPlayer.takedamage = true;
      rrPlayer.client = { inventory: {} } as Entity['client'];
      rrSys.timeSeconds = 23.7;
      rrDoor.moveinfo!.blocked!(rrDoor, rrPlayer);
      expect(rrPlayer.health).toBe(95);
      expect(rrDoor.touch_debounce_time).toBe(23.8);

      // Throttled before 23.8, allowed at 23.8
      rrDoor.moveinfo!.blocked!(rrDoor, rrVictim);
      expect(rrVictim.health).toBe(95);
      rrSys.timeSeconds = 23.8;
      rrDoor.moveinfo!.blocked!(rrDoor, rrVictim);
      expect(rrVictim.health).toBe(90);
      expect(rrDoor.touch_debounce_time).toBe(23.9);
    });

    it('rotatingBlocked in v321 passes sys to T_Damage and skips touch_debounce_time throttling', () => {
      const v321Ctx = createRulesetContext('v321');
      const v321Sys = v321Ctx.entities;
      const v321Reg = createDefaultSpawnRegistry();
      const v321Rot = v321Sys.spawn();
      v321Rot.classname = 'func_rotating';
      v321Rot.model = '*1';
      v321Rot.dmg = 7;
      v321Reg.get('func_rotating')!(v321Rot, { ...v321Ctx, keyValues: { dmg: '7' } });

      const v321Victim = makeMonsterVictim(v321Sys);
      v321Sys.timeSeconds = 1.2;
      v321Rot.moveinfo!.blocked!(v321Rot, v321Victim);
      v321Rot.moveinfo!.blocked!(v321Rot, v321Victim);
      expect(v321Victim.health).toBe(86);
      expect(v321Victim.pain).toHaveBeenCalledTimes(2);
      expect(v321Victim.monsterinfo.damage_blood).toBeFalsy();
      expect(v321Rot.touch_debounce_time).toBe(0);

      const rrCtx = createRulesetContext('rerelease');
      const rrSys = rrCtx.entities;
      const rrReg = createDefaultSpawnRegistry();
      const rrRot = rrSys.spawn();
      rrRot.classname = 'func_rotating';
      rrRot.model = '*1';
      rrRot.dmg = 7;
      rrReg.get('func_rotating')!(rrRot, { ...rrCtx, keyValues: { dmg: '7' } });

      const rrVictim = makeMonsterVictim(rrSys);
      rrSys.timeSeconds = 1.2;
      rrRot.moveinfo!.blocked!(rrRot, rrVictim);
      rrRot.moveinfo!.blocked!(rrRot, rrVictim);
      expect(rrVictim.health).toBe(93);
      expect(rrVictim.pain).not.toHaveBeenCalled();
      expect(rrVictim.monsterinfo.damage_blood).toBe(7);
      expect(rrRot.touch_debounce_time).toBe(1.3);
    });

    it('func_train damage in v321 passes sys to T_Damage and triggers immediate pain', () => {
      const v321Ctx = createRulesetContext('v321');
      const v321Sys = v321Ctx.entities;
      const v321Reg = createDefaultSpawnRegistry();
      const v321Train = v321Sys.spawn();
      v321Train.classname = 'func_train';
      v321Train.dmg = 12;
      v321Reg.get('func_train')!(v321Train, { ...v321Ctx, keyValues: { dmg: '12' } });

      const v321Victim = makeMonsterVictim(v321Sys);
      v321Sys.timeSeconds = 5.0;
      v321Train.moveinfo!.blocked!(v321Train, v321Victim);
      expect(v321Victim.health).toBe(88);
      expect(v321Victim.pain).toHaveBeenCalledTimes(1);
      expect(v321Victim.monsterinfo.damage_blood).toBeFalsy();
    });
  });
});

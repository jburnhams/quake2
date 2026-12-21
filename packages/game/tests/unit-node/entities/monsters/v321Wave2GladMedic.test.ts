import { describe, it, expect, vi } from 'vitest';
import { createTestContext, createTestGame, createMonsterEntityFactory } from '@quake2ts/test-utils';
import { MASK_OPAQUE } from '@quake2ts/shared';
import { SP_monster_gladiator } from '../../../../src/entities/monsters/gladiator.js';
import { SP_monster_medic } from '../../../../src/entities/monsters/medic.js';
import { ai_run } from '../../../../src/ai/index.js';
import { M_CheckAttack } from '../../../../src/ai/g_ai.js';
import { AiFlags, DeadFlag, Entity, ServerFlags, Solid } from '../../../../src/entities/entity.js';
import { SpawnContext } from '../../../../src/entities/spawn.js';
import { EntitySystem } from '../../../../src/entities/system.js';

function setRuleset(entities: object, ruleset: 'v321' | 'rerelease'): void {
  Object.defineProperty(entities, 'ruleset', { value: ruleset, configurable: true });
}

function setSkill(entities: object, skill: number): void {
  Object.defineProperty(entities, 'skill', { value: skill, configurable: true });
}

function makeSpawnContext(sys: EntitySystem): SpawnContext {
  return {
    entities: sys,
    keyValues: {},
    warn: () => {},
    free: (e) => sys.free(e),
    health_multiplier: 1.0,
  };
}

function spawnDeadMonster(
  sys: EntitySystem,
  overrides: Partial<Entity>,
): Entity {
  const ent = sys.spawn();
  Object.assign(ent, createMonsterEntityFactory(overrides.classname ?? 'monster_soldier', {
    svflags: ServerFlags.Monster,
    solid: Solid.BoundingBox,
    deadflag: DeadFlag.Dead,
    health: 0,
    max_health: 20,
    nextthink: 0,
    owner: null,
    origin: { x: 100, y: 0, z: 0 },
    mins: { x: -16, y: -16, z: -24 },
    maxs: { x: 16, y: 16, z: -8 },
    viewheight: 0,
    ...overrides,
  }));
  return ent;
}

describe('v3.21 Wave 2: gladiator and medic parity', () => {
  describe('monster_gladiator', () => {
    it('sets maxs.z to 64 in v321 and 42 in rerelease', () => {
      const ctx321 = createTestContext();
      setRuleset(ctx321.entities, 'v321');
      const glad321 = ctx321.entities.spawn();
      SP_monster_gladiator(glad321, ctx321);
      expect(glad321.maxs).toEqual({ x: 32, y: 32, z: 64 });

      const ctxRe = createTestContext();
      const gladRe = ctxRe.entities.spawn();
      SP_monster_gladiator(gladRe, ctxRe);
      expect(gladRe.maxs).toEqual({ x: 32, y: 32, z: 42 });
    });

    it('plays pain_move_v321 (55..60) without max_health/2 gate and updates skin only below max_health/2', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      setSkill(ctx.entities, 1);
      ctx.entities.timeSeconds = 2.0;

      const glad = ctx.entities.spawn();
      SP_monster_gladiator(glad, ctx);
      glad.health = glad.max_health; // above max_health / 2

      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom').mockReturnValueOnce(0.25);

      glad.pain!(glad, ctx.entities.world, 0, 10);

      expect(glad.skin).toBe(0);
      expect(glad.pain_debounce_time).toBe(5.0);
      expect(frandomSpy).toHaveBeenCalledTimes(1);
      expect(soundSpy).toHaveBeenCalledWith(glad, 2, 'gladiator/pain.wav', 1, 1, 0);
      expect(glad.monsterinfo.current_move?.firstframe).toBe(55);
      expect(glad.monsterinfo.current_move?.lastframe).toBe(60);
      expect(glad.monsterinfo.current_move?.frames).toHaveLength(6);
      expect(glad.monsterinfo.current_move?.endfunc).toBeDefined();
      for (const frame of glad.monsterinfo.current_move!.frames) {
        expect(frame.dist).toBe(0);
      }

      // Advance past debounce, test gldpain2.wav and skin = 1 below half health
      ctx.entities.timeSeconds = 5.0;
      glad.health = Math.trunc(glad.max_health / 2) - 1;
      frandomSpy.mockReturnValueOnce(0.75);
      soundSpy.mockClear();

      glad.pain!(glad, ctx.entities.world, 0, 10);

      expect(glad.skin).toBe(1);
      expect(glad.pain_debounce_time).toBe(8.0);
      expect(soundSpy).toHaveBeenCalledWith(glad, 2, 'gladiator/gldpain2.wav', 1, 1, 0);
      expect(glad.monsterinfo.current_move?.firstframe).toBe(55);
    });

    it('draws 0 RNG when debounced, still sets skin, and promotes pain_move_v321 to pain_air_move_v321 when velocity.z > 100', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      ctx.entities.timeSeconds = 1.0;

      const glad = ctx.entities.spawn();
      SP_monster_gladiator(glad, ctx);

      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom').mockReturnValue(0.2);

      // Initial pain puts glad in pain_move_v321 and sets debounce to 4.0
      glad.pain!(glad, ctx.entities.world, 0, 10);
      expect(glad.monsterinfo.current_move?.firstframe).toBe(55);

      frandomSpy.mockClear();
      soundSpy.mockClear();
      ctx.entities.timeSeconds = 2.0;
      glad.health = 100;
      glad.velocity.z = 150;

      glad.pain!(glad, ctx.entities.world, 0, 10);

      expect(glad.skin).toBe(1);
      expect(frandomSpy).not.toHaveBeenCalled();
      expect(soundSpy).not.toHaveBeenCalled();
      expect(glad.monsterinfo.current_move?.firstframe).toBe(83);
      expect(glad.monsterinfo.current_move?.lastframe).toBe(89);
      expect(glad.monsterinfo.current_move?.frames).toHaveLength(7);

      // Debounced while in stand_move does not promote to pain_air_move_v321
      glad.monsterinfo.stand!(glad, ctx.entities);
      glad.velocity.z = 200;
      glad.pain!(glad, ctx.entities.world, 0, 10);
      expect(glad.monsterinfo.current_move?.firstframe).toBe(0);
    });

    it('uses pain_air_move_v321 directly when velocity.z > 100 and skips anim on skill 3 in v321', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      setSkill(ctx.entities, 3);
      ctx.entities.timeSeconds = 1.0;

      const glad = ctx.entities.spawn();
      SP_monster_gladiator(glad, ctx);
      glad.health = 100;
      glad.velocity.z = 120;

      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom').mockReturnValueOnce(0.1);

      // Nightmare: skin + debounce + sound + RNG still occur, no pain anim
      glad.pain!(glad, ctx.entities.world, 0, 10);
      expect(glad.skin).toBe(1);
      expect(glad.pain_debounce_time).toBe(4.0);
      expect(frandomSpy).toHaveBeenCalledTimes(1);
      expect(soundSpy).toHaveBeenCalledTimes(1);
      expect(glad.monsterinfo.current_move?.firstframe).toBe(0);

      // Non-nightmare airborne pain enters 83..89
      setSkill(ctx.entities, 2);
      ctx.entities.timeSeconds = 5.0;
      glad.pain!(glad, ctx.entities.world, 0, 10);
      expect(glad.monsterinfo.current_move?.firstframe).toBe(83);
      expect(glad.monsterinfo.current_move?.lastframe).toBe(89);
    });

    it('preserves rerelease pain gating and frames (112..117)', () => {
      const ctx = createTestContext();
      const glad = ctx.entities.spawn();
      SP_monster_gladiator(glad, ctx);

      glad.health = glad.max_health;
      glad.pain!(glad, ctx.entities.world, 0, 10);
      expect(glad.monsterinfo.current_move?.firstframe).toBe(0);

      glad.health = 100;
      glad.pain!(glad, ctx.entities.world, 0, 10);
      expect(glad.skin).toBe(0);
      expect(glad.monsterinfo.current_move?.firstframe).toBe(112);
      expect(glad.monsterinfo.current_move?.lastframe).toBe(117);
    });
  });

  describe('monster_medic', () => {
    it('uses run_move_v321 (102..107) with plain ai_run and exact v3.21 frame distances', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      setRuleset(sys, 'v321');
      const medic = sys.spawn();
      SP_monster_medic(medic, makeSpawnContext(sys));

      // Even with null enemy, medic_run_v321 enters run_move_v321 unless StandGround is set
      medic.enemy = null;
      medic.monsterinfo.run!(medic, sys);

      const move = medic.monsterinfo.current_move!;
      expect(move.firstframe).toBe(102);
      expect(move.lastframe).toBe(107);
      expect(move.endfunc).toBeNull();
      expect(move.frames.map((f) => f.dist)).toEqual([18, 22.5, 25.4, 23.4, 24, 35.6]);
      for (const frame of move.frames) {
        expect(frame.ai).toBe(ai_run);
      }

      // With AI_STAND_GROUND set, stays in stand_move (12..101)
      medic.monsterinfo.aiflags |= AiFlags.StandGround;
      medic.monsterinfo.run!(medic, sys);
      expect(medic.monsterinfo.current_move?.firstframe).toBe(12);
    });

    it('finds dead monster per m_medic.c:45-77 (highest max_health, allows monster_medic, MASK_OPAQUE fraction === 1.0, no <80 cable jump)', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      setRuleset(sys, 'v321');
      const traceSpy = vi.spyOn((sys as any).imports, 'trace').mockImplementation((_s: any, _min: any, _max: any, _e: any, _ign: any, mask: any) => {
        expect(mask).toBe(MASK_OPAQUE);
        return {
          allsolid: false,
          startsolid: false,
          fraction: 1.0,
          endpos: { x: 0, y: 0, z: 0 },
          plane: null,
          surfaceFlags: 0,
          contents: 0,
          ent: null,
        } as any;
      });

      const medic = sys.spawn();
      medic.origin = { x: 0, y: 0, z: 0 };
      SP_monster_medic(medic, makeSpawnContext(sys));
      medic.svflags = ServerFlags.Monster;
      medic.health = 300;
      medic.max_health = 300;

      const playerEnemy = sys.spawn();
      playerEnemy.classname = 'player';
      playerEnemy.health = 100;
      medic.enemy = playerEnemy;

      // Invalid candidates that must be ignored
      const goodGuy = spawnDeadMonster(sys, { origin: { x: 40, y: 0, z: 0 }, max_health: 999, monsterinfo: { aiflags: AiFlags.GoodGuy } as any });
      const owned = spawnDeadMonster(sys, { origin: { x: 40, y: 0, z: 0 }, max_health: 999, owner: playerEnemy });
      const alive = spawnDeadMonster(sys, { origin: { x: 40, y: 0, z: 0 }, max_health: 999, health: 10 });
      const thinking = spawnDeadMonster(sys, { origin: { x: 40, y: 0, z: 0 }, max_health: 999, nextthink: 1.5 });
      const nonMonster = spawnDeadMonster(sys, { origin: { x: 40, y: 0, z: 0 }, max_health: 999, svflags: 0 });
      const notSolid = spawnDeadMonster(sys, { origin: { x: 40, y: 0, z: 0 }, max_health: 999, solid: Solid.Not });
      const tooFar = spawnDeadMonster(sys, { origin: { x: 1200, y: 0, z: 0 }, max_health: 999 });
      expect([goodGuy, owned, alive, thinking, nonMonster, notSolid, tooFar]).toHaveLength(7);

      // Valid candidates: closer soldier (max_health 20) vs farther dead medic (max_health 300)
      const closerSoldier = spawnDeadMonster(sys, {
        classname: 'monster_soldier',
        origin: { x: 30, y: 0, z: 0 },
        max_health: 20,
      });
      const fartherMedic = spawnDeadMonster(sys, {
        classname: 'monster_medic',
        origin: { x: 500, y: 0, z: 0 },
        max_health: 300,
      });
      expect(closerSoldier).toBeDefined();

      medic.monsterinfo.run!(medic, sys);

      expect(traceSpy).toHaveBeenCalled();
      expect(medic.oldenemy).toBe(playerEnemy);
      expect(medic.enemy).toBe(fartherMedic);
      expect(fartherMedic.owner).toBe(medic);
      expect(medic.monsterinfo.aiflags & AiFlags.Medic).toBeTruthy();
      expect(medic.goalentity).toBe(fartherMedic);
      expect(medic.monsterinfo.current_move?.firstframe).toBe(102);

      // Verify fraction < 1.0 even when tr.ent === candidate is rejected by visible_v321
      const medic2 = sys.spawn();
      medic2.origin = { x: 0, y: 0, z: 0 };
      SP_monster_medic(medic2, makeSpawnContext(sys));
      fartherMedic.owner = null;
      closerSoldier.owner = medic; // already claimed
      traceSpy.mockReturnValue({
        allsolid: false,
        startsolid: false,
        fraction: 0.9,
        endpos: { x: 0, y: 0, z: 0 },
        plane: null,
        surfaceFlags: 0,
        contents: 0,
        ent: fartherMedic,
      } as any);

      medic2.monsterinfo.run!(medic2, sys);
      expect(medic2.enemy).toBeNull();
      expect(medic2.monsterinfo.aiflags & AiFlags.Medic).toBe(0);
    });

    it('medic_run_v321 does not jump directly to cable attack even when dead enemy is within 80u', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      setRuleset(sys, 'v321');
      vi.spyOn((sys as any).imports, 'trace').mockReturnValue({
        allsolid: false,
        startsolid: false,
        fraction: 1.0,
        endpos: { x: 0, y: 0, z: 0 },
        plane: null,
        surfaceFlags: 0,
        contents: 0,
        ent: null,
      } as any);
      const medic = sys.spawn();
      medic.origin = { x: 0, y: 0, z: 0 };
      SP_monster_medic(medic, makeSpawnContext(sys));

      const closeDead = spawnDeadMonster(sys, { origin: { x: 20, y: 0, z: 0 }, max_health: 100 });
      medic.monsterinfo.run!(medic, sys);

      expect(medic.enemy).toBe(closeDead);
      expect(medic.monsterinfo.aiflags & AiFlags.Medic).toBeTruthy();
      expect(medic.monsterinfo.current_move?.firstframe).toBe(102);
    });

    it('wires medic_checkattack_v321 to launch cable attack when AI_MEDIC is set and endfunc returns to run_move_v321', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      setRuleset(sys, 'v321');
      const medic = sys.spawn();
      SP_monster_medic(medic, makeSpawnContext(sys));

      const target = spawnDeadMonster(sys, { deadflag: DeadFlag.Alive, health: 0, origin: { x: 50, y: 0, z: 0 } });
      medic.enemy = target;
      medic.monsterinfo.aiflags |= AiFlags.Medic;

      expect(medic.monsterinfo.checkattack).not.toBe(M_CheckAttack);
      // Without AI_MEDIC set, delegates to M_CheckAttack (returns false with null enemy)
      medic.enemy = null;
      medic.monsterinfo.aiflags &= ~AiFlags.Medic;
      expect(medic.monsterinfo.checkattack!(medic, sys)).toBe(false);

      medic.enemy = target;
      medic.monsterinfo.aiflags |= AiFlags.Medic;
      const result = medic.monsterinfo.checkattack!(medic, sys);
      expect(result).toBe(true);
      expect(medic.monsterinfo.current_move?.firstframe).toBe(106);

      // endfunc of attack_cable_move dispatches to medic_run_v321 under v321
      medic.monsterinfo.current_move!.endfunc!(medic, sys);
      expect(medic.monsterinfo.current_move?.firstframe).toBe(102);
    });

    it('preserves rerelease medic_run behavior (80u cable jump, run_move 70..89, stand_move on dead/null enemy)', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      const medic = sys.spawn();
      medic.origin = { x: 0, y: 0, z: 0 };
      SP_monster_medic(medic, makeSpawnContext(sys));

      expect(medic.monsterinfo.checkattack).toBe(M_CheckAttack);

      medic.enemy = null;
      medic.monsterinfo.run!(medic, sys);
      expect(medic.monsterinfo.current_move?.firstframe).toBe(12);

      const liveEnemy = sys.spawn();
      liveEnemy.health = 100;
      medic.enemy = liveEnemy;
      medic.monsterinfo.run!(medic, sys);
      expect(medic.monsterinfo.current_move?.firstframe).toBe(70);

      const closeDead = spawnDeadMonster(sys, { origin: { x: 50, y: 0, z: 0 } });
      medic.enemy = closeDead;
      medic.monsterinfo.run!(medic, sys);
      expect(medic.monsterinfo.current_move?.firstframe).toBe(106);
    });
  });
});

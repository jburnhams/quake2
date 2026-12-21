import { describe, it, expect, vi, afterEach } from 'vitest';
import { createTestContext, createTestGame } from '@quake2ts/test-utils';
import { SP_monster_tank } from '../../../../src/entities/monsters/tank.js';
import { SP_monster_gladiator } from '../../../../src/entities/monsters/gladiator.js';
import * as support from '../../../../src/entities/monsters/support.js';
import * as attack from '../../../../src/entities/monsters/attack.js';
import { MZ2, monster_flash_offset } from '../../../../src/entities/monsters/flash.js';
import { Entity, Solid } from '../../../../src/entities/entity.js';
import { AIFlags, RANGE_MELEE } from '../../../../src/ai/index.js';
import { fAngleVectors, flength, fnormalized, fsub, fvectoangles, vectoangles321 } from '../../../../src/fvec.js';

function setRuleset(entities: object, ruleset: 'v321' | 'rerelease'): void {
  Object.defineProperty(entities, 'ruleset', { value: ruleset, configurable: true });
}

function setTimeSeconds(entities: object, value: number): void {
  Object.defineProperty(entities, 'timeSeconds', { value, configurable: true });
}

function makeEnemy(sys: ReturnType<typeof createTestGame>['game']['entities'], overrides: Partial<Entity> = {}): Entity {
  const enemy = sys.spawn();
  enemy.classname = 'player';
  enemy.health = 100;
  enemy.max_health = 100;
  enemy.viewheight = 22;
  enemy.solid = Solid.BoundingBox;
  enemy.takedamage = true;
  enemy.origin = { x: 300, y: 0, z: 0 };
  enemy.mins = { x: -16, y: -16, z: -24 };
  enemy.maxs = { x: 16, y: 16, z: 32 };
  enemy.absmin = { x: 284, y: -16, z: -24 };
  enemy.absmax = { x: 316, y: 16, z: 32 };
  enemy.velocity = { x: 0, y: 0, z: 0 };
  Object.assign(enemy, overrides);
  return enemy;
}

function makeTraceResult(fraction: number, ent: Entity | null) {
  return {
    allsolid: false,
    startsolid: false,
    fraction,
    endpos: { x: 0, y: 0, z: 0 },
    plane: null,
    surfaceFlags: 0,
    contents: 0,
    ent,
  } as any;
}

describe('v3.21 Wave 3: tank and gladiator parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('monster_tank', () => {
    it('TankMachineGun uses vectoangles321 in v321 and fvectoangles in rerelease', () => {
      const bulletSpy = vi.spyOn(support, 'monster_fire_bullet').mockImplementation(() => {});

      const runCase = (ruleset: 'v321' | 'rerelease') => {
        bulletSpy.mockClear();
        const { game } = createTestGame();
        const sys = game.entities;
        setRuleset(sys, ruleset);
        const tank = sys.spawn();
        tank.classname = 'monster_tank';
        tank.origin = { x: 0, y: 0, z: 0 };
        tank.angles = { x: 0, y: 0, z: 0 };
        SP_monster_tank(tank, { entities: sys, keyValues: {}, warn: () => {}, free: (e) => sys.free(e), health_multiplier: 1 });

        const enemy = makeEnemy(sys, { origin: { x: 200, y: 0, z: 73 }, viewheight: 22 });
        tank.enemy = enemy;
        tank.frame = 178; // FRAME.attak411 => dir.y === self.angles.y (0)

        vi.spyOn(sys.rng, 'frandom').mockReturnValue(0.1);
        tank.monsterinfo.attack!(tank, sys);
        const chainMove = tank.monsterinfo.current_move!;
        expect(chainMove.firstframe).toBe(168);
        chainMove.frames[10]!.think!(tank, sys);

        expect(bulletSpy).toHaveBeenCalledTimes(1);
        const [, start, dir] = bulletSpy.mock.calls[0]!;
        const targetVec = fsub({ ...enemy.origin, z: Math.fround(enemy.origin.z + enemy.viewheight) }, start);
        const expectedAngles = ruleset === 'v321' ? vectoangles321(targetVec) : fvectoangles(targetVec);
        const expectedDir = fAngleVectors({ x: expectedAngles.x, y: 0, z: 0 }).forward;

        expect(dir.x).toBeCloseTo(expectedDir.x, 6);
        expect(dir.z).toBeCloseTo(expectedDir.z, 6);
        return { start, targetVec, dir };
      };

      const v321Res = runCase('v321');
      const rrRes = runCase('rerelease');

      // Confirm the chosen geometry genuinely distinguishes vectoangles321 from fvectoangles.
      expect(vectoangles321(v321Res.targetVec).x).not.toBe(fvectoangles(v321Res.targetVec).x);
      expect(v321Res.dir.z).not.toBeCloseTo(rrRes.dir.z, 4);
    });

    it('TankRocket uses straight v3.21 aim, speed 550, no RNG, and no trace gate', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      setRuleset(sys, 'v321');
      const tank = sys.spawn();
      tank.classname = 'monster_tank';
      tank.origin = { x: 0, y: 0, z: 0 };
      tank.angles = { x: 0, y: 0, z: 0 };
      SP_monster_tank(tank, { entities: sys, keyValues: {}, warn: () => {}, free: (e) => sys.free(e), health_multiplier: 1 });

      const enemy = makeEnemy(sys, {
        origin: { x: 400, y: 50, z: 10 },
        viewheight: 22,
        velocity: { x: 0, y: 300, z: 0 },
      });
      tank.enemy = enemy;

      const rocketSpy = vi.spyOn(support, 'monster_fire_rocket').mockImplementation(() => {});
      const frandomSpy = vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.5);
      const traceSpy = vi.spyOn((sys as any).imports, 'trace').mockReturnValue(makeTraceResult(0.1, sys.world));

      // Advance from pre_rocket (115..135) into fire_rocket (136..144) via endfunc
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(115);
      tank.monsterinfo.current_move!.endfunc!(tank, sys);
      const fireMove = tank.monsterinfo.current_move!;
      expect(fireMove.firstframe).toBe(136);

      frandomSpy.mockClear();
      traceSpy.mockClear();

      const cases = [
        { frame: 138, idx: 2, flash: MZ2.TANK_ROCKET_1 },
        { frame: 141, idx: 5, flash: MZ2.TANK_ROCKET_2 },
        { frame: 144, idx: 8, flash: MZ2.TANK_ROCKET_3 },
      ];

      for (const { frame, idx, flash } of cases) {
        rocketSpy.mockClear();
        tank.frame = frame;
        fireMove.frames[idx]!.think!(tank, sys);

        expect(rocketSpy).toHaveBeenCalledTimes(1);
        const [, start, dir, damage, speed, flashArg] = rocketSpy.mock.calls[0]!;
        const { forward, right } = fAngleVectors(tank.angles);
        const expectedStart = support.M_ProjectFlashSource(tank, monster_flash_offset[flash]!, forward, right, sys);
        const expectedDir = fnormalized(fsub({ ...enemy.origin, z: Math.fround(enemy.origin.z + enemy.viewheight) }, expectedStart));

        expect(start).toEqual(expectedStart);
        expect(dir).toEqual(expectedDir);
        expect(damage).toBe(50);
        expect(speed).toBe(550);
        expect(flashArg).toBe(flash);
      }

      expect(frandomSpy).not.toHaveBeenCalled();
      expect(traceSpy).not.toHaveBeenCalled();
    });

    it('TankRocket preserves rerelease RNG, speed 650, and trace gate', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      const tank = sys.spawn();
      tank.classname = 'monster_tank';
      tank.origin = { x: 0, y: 0, z: 0 };
      tank.angles = { x: 0, y: 0, z: 0 };
      SP_monster_tank(tank, { entities: sys, keyValues: {}, warn: () => {}, free: (e) => sys.free(e), health_multiplier: 1 });

      const enemy = makeEnemy(sys, { origin: { x: 400, y: 0, z: 0 }, viewheight: 22 });
      tank.enemy = enemy;

      const traceSpy = vi.spyOn((sys as any).imports, 'trace').mockReturnValue(makeTraceResult(1.0, enemy));
      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.5);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(115);
      tank.monsterinfo.current_move!.endfunc!(tank, sys);
      const fireMove = tank.monsterinfo.current_move!;
      expect(fireMove.firstframe).toBe(136);

      const rocketSpy = vi.spyOn(support, 'monster_fire_rocket').mockImplementation(() => {});
      const frandomSpy = vi.spyOn(sys.rng, 'frandom').mockReturnValue(0.99);
      frandomSpy.mockClear();
      traceSpy.mockClear();

      // Clear shot fires at speed 650 in rerelease
      tank.frame = 138;
      fireMove.frames[2]!.think!(tank, sys);
      expect(frandomSpy).toHaveBeenCalledTimes(2);
      expect(traceSpy).toHaveBeenCalledTimes(1);
      expect(rocketSpy).toHaveBeenCalledTimes(1);
      expect(rocketSpy.mock.calls[0]![4]).toBe(650);

      // Blocked BSP trace <= 0.5 suppresses shot in rerelease
      rocketSpy.mockClear();
      sys.world.solid = Solid.Bsp;
      traceSpy.mockReturnValue(makeTraceResult(0.4, sys.world));
      fireMove.frames[2]!.think!(tank, sys);
      expect(rocketSpy).not.toHaveBeenCalled();
    });

    it('TankBlaster aims directly at enemy eye height (normalized) in v321 without PredictAim trace, and traces in rerelease', () => {
      const blasterSpy = vi.spyOn(support, 'monster_fire_blaster').mockImplementation(() => {});

      // v321
      {
        const { game } = createTestGame();
        const sys = game.entities;
        setRuleset(sys, 'v321');
        const tank = sys.spawn();
        tank.classname = 'monster_tank';
        tank.origin = { x: 0, y: 0, z: 0 };
        tank.angles = { x: 0, y: 0, z: 0 };
        SP_monster_tank(tank, { entities: sys, keyValues: {}, warn: () => {}, free: (e) => sys.free(e), health_multiplier: 1 });

        const enemy = makeEnemy(sys, { origin: { x: 200, y: 0, z: 0 }, viewheight: 22 });
        tank.enemy = enemy;

        const traceSpy = vi.spyOn((sys as any).imports, 'trace');
        vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.9);
        tank.monsterinfo.attack!(tank, sys);
        const blastMove = tank.monsterinfo.current_move!;
        expect(blastMove.firstframe).toBe(55);

        tank.frame = 64; // FRAME.attak110
        blastMove.frames[9]!.think!(tank, sys);

        expect(traceSpy).not.toHaveBeenCalled();
        expect(blasterSpy).toHaveBeenCalledTimes(1);
        const [, start, dir, damage, speed, flash] = blasterSpy.mock.calls[0]!;
        const expectedDir = fnormalized(fsub({ ...enemy.origin, z: Math.fround(enemy.origin.z + enemy.viewheight) }, start));
        expect(dir).toEqual(expectedDir);
        expect(flength(dir)).toBeCloseTo(1, 5);
        expect(damage).toBe(30);
        expect(speed).toBe(800);
        expect(flash).toBe(MZ2.TANK_BLASTER_1);
      }

      // rerelease still calls PredictAim (which traces)
      {
        blasterSpy.mockClear();
        const { game } = createTestGame();
        const sys = game.entities;
        const tank = sys.spawn();
        tank.classname = 'monster_tank';
        tank.origin = { x: 0, y: 0, z: 0 };
        tank.angles = { x: 0, y: 0, z: 0 };
        SP_monster_tank(tank, { entities: sys, keyValues: {}, warn: () => {}, free: (e) => sys.free(e), health_multiplier: 1 });

        const enemy = makeEnemy(sys, { origin: { x: 200, y: 0, z: 0 }, viewheight: 22 });
        tank.enemy = enemy;

        const traceSpy = vi.spyOn((sys as any).imports, 'trace').mockReturnValue(makeTraceResult(1.0, enemy));
        vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.9);
        tank.monsterinfo.attack!(tank, sys);
        const blastMove = tank.monsterinfo.current_move!;
        expect(blastMove.firstframe).toBe(55);

        traceSpy.mockClear();
        tank.frame = 64;
        blastMove.frames[9]!.think!(tank, sys);

        expect(traceSpy).toHaveBeenCalled();
        expect(blasterSpy).toHaveBeenCalledTimes(1);
      }
    });

    it('tank_attack uses classic health < 0 check, probabilities, and skips M_CheckClearShot in v321', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      setRuleset(sys, 'v321');
      setTimeSeconds(sys, 2.0);
      const tank = sys.spawn();
      tank.classname = 'monster_tank';
      tank.origin = { x: 0, y: 0, z: 0 };
      tank.monsterinfo.aiflags |= AIFlags.Brutal;
      SP_monster_tank(tank, { entities: sys, keyValues: {}, warn: () => {}, free: (e) => sys.free(e), health_multiplier: 1 });
      const traceSpy = vi.spyOn((sys as any).imports, 'trace');

      // health === 0 does NOT strike in v321; health < 0 DOES strike and clears Brutal
      const enemy = makeEnemy(sys, { origin: { x: 100, y: 0, z: 0 }, health: 0 });
      tank.enemy = enemy;
      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.39);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(168); // chain

      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.41);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(55); // blast

      enemy.health = -1;
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(77); // strike
      expect(tank.monsterinfo.aiflags & AIFlags.Brutal).toBe(0);

      // range 126..250: 0.49 -> chain, 0.51 -> blast
      enemy.health = 100;
      enemy.origin = { x: 200, y: 0, z: 0 };
      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.49);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(168);

      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.51);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(55);

      // range > 250: 0.32 -> chain, 0.5 -> pre_rocket + pain_debounce_time +5.0, 0.7 -> blast
      enemy.origin = { x: 400, y: 0, z: 0 };
      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.32);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(168);

      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.5);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(115);
      expect(tank.pain_debounce_time).toBe(7.0);

      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.7);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(55);

      expect(traceSpy).not.toHaveBeenCalled();
    });

    it('tank_attack preserves rerelease health <= 0 strike and range thresholds', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      const tank = sys.spawn();
      tank.classname = 'monster_tank';
      tank.origin = { x: 0, y: 0, z: 0 };
      SP_monster_tank(tank, { entities: sys, keyValues: {}, warn: () => {}, free: (e) => sys.free(e), health_multiplier: 1 });
      vi.spyOn((sys as any).imports, 'trace').mockReturnValue(makeTraceResult(1.0, null));

      const enemy = makeEnemy(sys, { origin: { x: 100, y: 0, z: 0 }, health: 0 });
      tank.enemy = enemy;
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(77); // strike on health === 0

      enemy.health = 100;
      vi.spyOn(sys.rng, 'frandom').mockReturnValueOnce(0.45);
      tank.monsterinfo.attack!(tank, sys);
      expect(tank.monsterinfo.current_move?.firstframe).toBe(168); // chain (r < 0.5 in rerelease)
    });
  });

  describe('monster_gladiator', () => {
    it('selects attack_melee_move_v321 (29..45, 17 frames) in v321 and attack_melee_move (31..44) in rerelease', () => {
      const ctx321 = createTestContext();
      setRuleset(ctx321.entities, 'v321');
      const glad321 = ctx321.entities.spawn();
      glad321.classname = 'monster_gladiator';
      SP_monster_gladiator(glad321, ctx321);

      glad321.monsterinfo.melee!(glad321, ctx321.entities);
      const mv321 = glad321.monsterinfo.current_move!;
      expect(mv321.firstframe).toBe(29);
      expect(mv321.lastframe).toBe(45);
      expect(mv321.frames).toHaveLength(17);
      for (const f of mv321.frames) {
        expect(f.dist).toBe(0);
      }

      const swingIndices321 = mv321.frames.flatMap((f, i) => (f.think?.name === 'gladiator_cleaver_swing' ? [i] : []));
      const meleeIndices321 = mv321.frames.flatMap((f, i) => (f.think?.name === 'gladiator_melee' ? [i] : []));
      expect(swingIndices321).toEqual([4, 10]);
      expect(meleeIndices321).toEqual([6, 13]);

      // endfunc returns to run_move under v321
      mv321.endfunc!(glad321, ctx321.entities);
      expect(glad321.monsterinfo.current_move?.firstframe).toBe(23);

      // Rerelease stays 31..44 (14 frames)
      const ctxRr = createTestContext();
      const gladRr = ctxRr.entities.spawn();
      gladRr.classname = 'monster_gladiator';
      SP_monster_gladiator(gladRr, ctxRr);

      gladRr.monsterinfo.melee!(gladRr, ctxRr.entities);
      const mvRr = gladRr.monsterinfo.current_move!;
      expect(mvRr.firstframe).toBe(31);
      expect(mvRr.lastframe).toBe(44);
      expect(mvRr.frames).toHaveLength(14);
      expect(mvRr.frames.flatMap((f, i) => (f.think?.name === 'gladiator_cleaver_swing' ? [i] : []))).toEqual([2, 8]);
      expect(mvRr.frames.flatMap((f, i) => (f.think?.name === 'gladiator_melee' ? [i] : []))).toEqual([4, 11]);
    });

    it('gladiator_melee calls fire_hit with aim x=80 and omits melee_debounce_time in v321', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      ctx.entities.timeSeconds = 3.0;
      const glad = ctx.entities.spawn();
      glad.classname = 'monster_gladiator';
      SP_monster_gladiator(glad, ctx);
      glad.monsterinfo.melee!(glad, ctx.entities);
      const meleeThink = glad.monsterinfo.current_move!.frames[6]!.think!;

      const fireHitSpy = vi.spyOn(support, 'fire_hit');
      const monsterFireHitSpy = vi.spyOn(attack, 'monster_fire_hit');
      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const irandomSpy = vi.spyOn(ctx.entities.rng, 'irandom');

      // Hit case
      irandomSpy.mockReturnValueOnce(3);
      fireHitSpy.mockReturnValueOnce(true);
      meleeThink(glad, ctx.entities);

      expect(monsterFireHitSpy).not.toHaveBeenCalled();
      expect(fireHitSpy).toHaveBeenCalledWith(glad, { x: 80, y: glad.mins.x, z: -4 }, 23, 300, ctx.entities);
      expect(irandomSpy).toHaveBeenCalledWith(5);
      expect(soundSpy).toHaveBeenCalledWith(glad, 0, 'gladiator/melee2.wav', 1, 1, 0);
      expect(glad.monsterinfo.melee_debounce_time).toBeUndefined();

      // Miss case: plays melee3.wav and still does NOT set melee_debounce_time
      soundSpy.mockClear();
      fireHitSpy.mockReturnValueOnce(false);
      irandomSpy.mockReturnValueOnce(2);
      meleeThink(glad, ctx.entities);

      expect(fireHitSpy).toHaveBeenLastCalledWith(glad, { x: 80, y: glad.mins.x, z: -4 }, 22, 300, ctx.entities);
      expect(soundSpy).toHaveBeenCalledWith(glad, 0, 'gladiator/melee3.wav', 1, 1, 0);
      expect(glad.monsterinfo.melee_debounce_time).toBeUndefined();
    });

    it('gladiator_melee preserves rerelease monster_fire_hit and melee_debounce_time on miss', () => {
      const ctx = createTestContext();
      ctx.entities.timeSeconds = 3.0;
      const glad = ctx.entities.spawn();
      glad.classname = 'monster_gladiator';
      SP_monster_gladiator(glad, ctx);
      glad.monsterinfo.melee!(glad, ctx.entities);
      const meleeThink = glad.monsterinfo.current_move!.frames[4]!.think!;

      const fireHitSpy = vi.spyOn(support, 'fire_hit');
      const monsterFireHitSpy = vi.spyOn(attack, 'monster_fire_hit').mockReturnValueOnce(false);
      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      vi.spyOn(ctx.entities.rng, 'irandom').mockReturnValueOnce(4);

      meleeThink(glad, ctx.entities);

      expect(fireHitSpy).not.toHaveBeenCalled();
      expect(monsterFireHitSpy).toHaveBeenCalledWith(glad, { x: RANGE_MELEE, y: glad.mins.x, z: -4 }, 24, 300, ctx.entities);
      expect(soundSpy).toHaveBeenCalledWith(glad, 0, 'gladiator/melee3.wav', 1, 1, 0);
      expect(glad.monsterinfo.melee_debounce_time).toBe(4.5);
    });
  });
});

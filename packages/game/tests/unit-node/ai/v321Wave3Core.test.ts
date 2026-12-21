import { describe, expect, it, vi } from 'vitest';
import { EntityEffects, MASK_SHOT, ZERO_VEC3, type Vec3 } from '@quake2ts/shared';
import {
  createMonsterEntityFactory,
  createPlayerEntityFactory,
  createTestGame,
  spawnEntity,
} from '@quake2ts/test-utils';
import {
  MoveType,
  ServerFlags,
  Solid,
  createGame,
  type Entity,
} from '../../../src/index.js';
import { FacingIdeal, anglemod321, anglemodf } from '../../../src/ai/m_move.js';
import { MELEE_DISTANCE_321, M_FlyCheck, fire_hit } from '../../../src/entities/monsters/support.js';
import { monster_fire_bullet_v2, monster_fire_hit } from '../../../src/entities/monsters/attack.js';
import { physicsPusher } from '../../../src/physics/pusher.js';
import { fAngleVectors, fadd, flength, fma3, fnormalized, fscale, fsub } from '../../../src/fvec.js';

function makeGame(ruleset: 'v321' | 'rerelease') {
  const base = createTestGame();
  const { imports, engine } = base;
  base.game.shutdown();
  const trace = vi.fn((_start: Vec3, _mins: unknown, _maxs: unknown, end: Vec3) => ({
    allsolid: false,
    startsolid: false,
    fraction: 1,
    endpos: { ...end },
    plane: null,
    surfaceFlags: 0,
    contents: 0,
    ent: null as Entity | null,
  }));
  const game = createGame(
    { ...imports, trace },
    engine,
    { gravity: { x: 0, y: 0, z: -800 }, ruleset },
  );
  game.entities.reserveClientSlots(1);
  game.init(0);
  return { game, imports, engine, trace };
}

describe('v3.21 wave-3 core parity', () => {
  describe('M_FlyCheck and MELEE_DISTANCE_321 (g_monster.c:107-133)', () => {
    it('exports MELEE_DISTANCE_321 = 80', () => {
      expect(MELEE_DISTANCE_321).toBe(80);
    });

    it('returns early when submerged or random > 0.5', () => {
      const { game } = makeGame('v321');
      const sys = game.entities;
      const frandom = vi.spyOn(sys.rng, 'frandom');
      const ent = spawnEntity(sys, createMonsterEntityFactory('monster_soldier'));

      ent.waterlevel = 1;
      ent.think = undefined;
      ent.nextthink = 0;
      M_FlyCheck(ent, sys);
      expect(frandom).not.toHaveBeenCalled();
      expect(ent.think).toBeUndefined();
      expect(ent.nextthink).toBe(0);

      ent.waterlevel = 0;
      frandom.mockReturnValueOnce(0.6);
      M_FlyCheck(ent, sys);
      expect(ent.think).toBeUndefined();
      expect(ent.nextthink).toBe(0);
      game.shutdown();
    });

    it('schedules M_FliesOn then M_FliesOff and respects waterlevel on activation', () => {
      const { game } = makeGame('v321');
      const sys = game.entities;
      vi.spyOn(sys.rng, 'frandom')
        .mockReturnValueOnce(0.25)
        .mockReturnValueOnce(0.4);
      const ent = spawnEntity(sys, createMonsterEntityFactory('monster_soldier'));
      ent.waterlevel = 0;
      ent.effects = 0;
      ent.sound = 0;

      M_FlyCheck(ent, sys);
      const expectedOnTime = Math.round((sys.timeSeconds + Math.fround(5 + Math.fround(10 * 0.4))) * 1000) / 1000;
      expect(ent.nextthink).toBe(expectedOnTime);
      expect(typeof ent.think).toBe('function');

      // If submerged before M_FliesOn runs, it exits without adding flies.
      ent.waterlevel = 2;
      ent.think!(ent, sys);
      expect(ent.effects & EntityEffects.Flies).toBe(0);
      expect(ent.sound).toBe(0);

      // Dry activation turns flies and sound on and schedules M_FliesOff in 60s.
      ent.waterlevel = 0;
      ent.think!(ent, sys);
      const expectedSound = sys.soundIndex('infantry/inflies1.wav');
      expect(ent.effects & EntityEffects.Flies).toBe(EntityEffects.Flies);
      expect(ent.sound).toBe(expectedSound);
      expect(ent.nextthink).toBe(Math.round((sys.timeSeconds + 60) * 1000) / 1000);

      // M_FliesOff clears effect and sound.
      ent.think!(ent, sys);
      expect(ent.effects & EntityEffects.Flies).toBe(0);
      expect(ent.sound).toBe(0);
      game.shutdown();
    });
  });

  describe('fire_hit v321 (g_weapon.c:63-124)', () => {
    it('returns false when enemy is missing or origin distance exceeds aim.x', () => {
      const { game, trace } = makeGame('v321');
      const sys = game.entities;
      const attacker = spawnEntity(sys, createMonsterEntityFactory('monster_berserk', {
        origin: { x: 0, y: 0, z: 0 },
        mins: { x: -16, y: -16, z: -24 },
        maxs: { x: 16, y: 16, z: 32 },
      }));
      expect(fire_hit(attacker, { x: 80, y: 0, z: 0 }, 10, 50, sys)).toBe(false);

      const enemy = spawnEntity(sys, createPlayerEntityFactory({
        origin: { x: 90, y: 0, z: 0 },
        mins: { x: -16, y: -16, z: -24 },
        maxs: { x: 16, y: 16, z: 32 },
      }));
      attacker.enemy = enemy;
      // Box distance is 90 - 32 = 58 <= 80, but origin distance is 90 > 80.
      expect(fire_hit(attacker, { x: 80, y: 0, z: 0 }, 10, 50, sys)).toBe(false);
      expect(trace).not.toHaveBeenCalled();
      game.shutdown();
    });

    it('traces with unnormalized dir, redirects monster/client hits to enemy, and applies float32 knockback', () => {
      const { game, trace } = makeGame('v321');
      const sys = game.entities;
      const attacker = spawnEntity(sys, createMonsterEntityFactory('monster_berserk', {
        origin: { x: 0, y: 0, z: 0 },
        angles: { x: 0, y: 0, z: 0 },
        mins: { x: -16, y: -16, z: -24 },
        maxs: { x: 16, y: 16, z: 32 },
      }));
      const enemy = spawnEntity(sys, createPlayerEntityFactory({
        origin: { x: 60, y: 0, z: 0 },
        mins: { x: -16, y: -16, z: -24 },
        maxs: { x: 16, y: 16, z: 32 },
        health: 100,
        takedamage: true,
        velocity: { x: 0, y: 0, z: 0 },
      }));
      const bystander = spawnEntity(sys, createMonsterEntityFactory('monster_soldier', {
        origin: { x: 40, y: 0, z: 0 },
        health: 100,
        takedamage: true,
      }));
      sys.linkentity(enemy);
      attacker.enemy = enemy;
      enemy.groundentity = sys.world;

      trace.mockImplementationOnce((_s, _mn, _mx, end) => ({
        allsolid: false,
        startsolid: false,
        fraction: 0.5,
        endpos: { ...end },
        plane: null,
        surfaceFlags: 0,
        contents: 0,
        ent: bystander,
      }));

      const ok = fire_hit(attacker, { x: 80, y: 0, z: -24 }, 15, 100, sys);
      expect(ok).toBe(true);

      // Verify exact C trace endpoint using unnormalized dir and backed-up range.
      const dir = fsub(enemy.origin, attacker.origin);
      const expectedRange = Math.fround(flength(dir) - enemy.maxs.x);
      const expectedTraceEnd = fma3(attacker.origin, dir, expectedRange);
      expect(trace).toHaveBeenCalledTimes(1);
      expect(trace).toHaveBeenCalledWith(attacker.origin, null, null, expectedTraceEnd, attacker, MASK_SHOT);

      // Bystander monster hit redirects damage to self.enemy.
      expect(bystander.health).toBe(100);
      expect(enemy.health).toBe(85);

      // Knockback matches VectorMA(enemy->velocity, kick, normalize(center - point))
      const { forward, right, up } = fAngleVectors(attacker.angles);
      const hitPoint = fma3(fma3(fma3(attacker.origin, forward, expectedRange), right, 0), up, -24);
      const center = fadd(enemy.absmin, fscale(enemy.size, 0.5));
      const v = fnormalized(fsub(center, hitPoint));
      const expectedVel = fma3({ x: 0, y: 0, z: 0 }, v, 100);
      expect(enemy.velocity).toEqual(expectedVel);
      expect(enemy.velocity.z).toBeGreaterThan(0);
      expect(enemy.groundentity).toBeNull();
      game.shutdown();
    });

    it('returns false when trace hits non-damageable geometry before reaching target', () => {
      const { game, trace } = makeGame('v321');
      const sys = game.entities;
      const attacker = spawnEntity(sys, createMonsterEntityFactory('monster_berserk', {
        origin: { x: 0, y: 0, z: 0 },
        mins: { x: -16, y: -16, z: -24 },
        maxs: { x: 16, y: 16, z: 32 },
      }));
      const enemy = spawnEntity(sys, createPlayerEntityFactory({
        origin: { x: 60, y: 0, z: 0 },
        health: 100,
        takedamage: true,
      }));
      attacker.enemy = enemy;

      trace.mockImplementationOnce((_s, _mn, _mx, end) => ({
        allsolid: false,
        startsolid: false,
        fraction: 0.4,
        endpos: { ...end },
        plane: null,
        surfaceFlags: 0,
        contents: 1,
        ent: sys.world,
      }));

      expect(fire_hit(attacker, { x: 80, y: 0, z: 0 }, 15, 50, sys)).toBe(false);
      expect(enemy.health).toBe(100);
      game.shutdown();
    });
  });

  describe('FacingIdeal anglemod321 vs anglemodf', () => {
    it('uses quantized anglemod321 in v321 and exact anglemodf in rerelease', () => {
      const v321 = makeGame('v321');
      const rr = makeGame('rerelease');
      const ent = spawnEntity(v321.game.entities, createMonsterEntityFactory('monster_soldier'));
      ent.angles = { x: 0, y: 45.004, z: 0 };
      ent.ideal_yaw = 0;

      expect(anglemod321(Math.fround(ent.angles.y - ent.ideal_yaw))).toBe(45);
      expect(anglemodf(Math.fround(ent.angles.y - ent.ideal_yaw))).toBeGreaterThan(45);

      expect(FacingIdeal(ent, v321.game.entities)).toBe(true);
      expect(FacingIdeal(ent, rr.game.entities)).toBe(false);
      expect(FacingIdeal(ent)).toBe(false);

      v321.game.shutdown();
      rr.game.shutdown();
    });
  });

  describe('physicsPusher non-client rotation and rollback (g_phys.c:490-494, 534-541)', () => {
    const setupRotatingPush = (ruleset: 'v321' | 'rerelease', blocked: boolean) => {
      const { game, trace } = makeGame(ruleset);
      const sys = game.entities;
      const pusher = sys.spawn();
      pusher.classname = 'func_door_rotating';
      pusher.movetype = MoveType.Push;
      pusher.solid = Solid.Bsp;
      pusher.origin = { x: 0, y: 0, z: 0 };
      pusher.angles = { x: 0, y: 0, z: 0 };
      pusher.mins = { x: -32, y: -32, z: -16 };
      pusher.maxs = { x: 32, y: 32, z: 16 };
      pusher.avelocity = { x: 0, y: 90, z: 0 };
      pusher.blocked = vi.fn();
      sys.linkentity(pusher);

      const rider = spawnEntity(sys, createMonsterEntityFactory('monster_soldier', {
        origin: { x: 16, y: 0, z: 24 },
        angles: { x: 0, y: 12, z: 0 },
      }));
      rider.groundentity = pusher;
      sys.linkentity(rider);

      if (blocked) {
        trace.mockImplementation((_s, _mn, _mx, end) => ({
          allsolid: true,
          startsolid: true,
          fraction: 0,
          endpos: { ...end },
          plane: null,
          surfaceFlags: 0,
          contents: 1,
          ent: pusher,
        }));
      }

      const expectedStep = Math.fround(90 * Math.fround(sys.frameTimeSeconds));
      physicsPusher(pusher, sys);
      const result = {
        riderYaw: rider.angles.y,
        pusherYaw: pusher.angles.y,
        expectedStep,
        blockedCalls: (pusher.blocked as ReturnType<typeof vi.fn>).mock.calls.length,
      };
      game.shutdown();
      return result;
    };

    it('does not rotate non-client riders in v321, and preserves original yaw on rollback', () => {
      const unblocked321 = setupRotatingPush('v321', false);
      expect(unblocked321.blockedCalls).toBe(0);
      expect(unblocked321.pusherYaw).toBeCloseTo(unblocked321.expectedStep, 5);
      expect(unblocked321.riderYaw).toBe(12);

      const blocked321 = setupRotatingPush('v321', true);
      expect(blocked321.blockedCalls).toBe(1);
      expect(blocked321.riderYaw).toBe(12);
    });

    it('keeps rerelease non-client rotation and rollback behavior unchanged', () => {
      const unblockedRr = setupRotatingPush('rerelease', false);
      expect(unblockedRr.blockedCalls).toBe(0);
      expect(unblockedRr.riderYaw).toBe(Math.fround(12 + unblockedRr.expectedStep));

      const blockedRr = setupRotatingPush('rerelease', true);
      expect(blockedRr.blockedCalls).toBe(1);
      expect(blockedRr.riderYaw).toBe(blockedRr.expectedStep);
    });
  });

  describe('attack.ts trace argument order', () => {
    it('passes (start, ZERO_VEC3, ZERO_VEC3, end, self, MASK_SHOT) in monster_fire_hit and monster_fire_bullet_v2', () => {
      const { game, trace } = makeGame('rerelease');
      const sys = game.entities;
      const attacker = spawnEntity(sys, createMonsterEntityFactory('monster_gladiator', {
        origin: { x: 10, y: 20, z: 30 },
        angles: { x: 0, y: 0, z: 0 },
        viewheight: 22,
      }));
      const enemy = spawnEntity(sys, createPlayerEntityFactory({
        origin: { x: 50, y: 20, z: 30 },
        health: 100,
        takedamage: true,
      }));
      attacker.enemy = enemy;
      attacker.svflags |= ServerFlags.Monster;

      monster_fire_hit(attacker, { x: 80, y: 0, z: 0 }, 15, 100, sys);
      const expectedHitStart = { x: 10, y: 20, z: 52 };
      const expectedHitEnd = { x: 90, y: 20, z: 52 };
      expect(trace).toHaveBeenCalledTimes(1);
      expect(trace).toHaveBeenCalledWith(expectedHitStart, ZERO_VEC3, ZERO_VEC3, expectedHitEnd, attacker, MASK_SHOT);

      trace.mockClear();
      const bulletStart = { x: 10, y: 20, z: 52 };
      monster_fire_bullet_v2(attacker, bulletStart, { x: 1, y: 0, z: 0 }, 6, 4, 0, 0, 0, sys);
      const expectedBulletEnd = { x: 8202, y: 20, z: 52 };
      expect(trace).toHaveBeenCalledTimes(1);
      expect(trace).toHaveBeenCalledWith(bulletStart, ZERO_VEC3, ZERO_VEC3, expectedBulletEnd, attacker, MASK_SHOT);

      game.shutdown();
    });
  });
});

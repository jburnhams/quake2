import { describe, expect, it, vi } from 'vitest';
import {
  createMonsterEntityFactory,
  createPlayerEntityFactory,
  createTestGame,
  spawnEntity,
} from '@quake2ts/test-utils';
import {
  DamageFlags,
  DamageMod,
  MoveType,
  PNOISE_SELF,
  PlayerNoise,
  Solid,
  T_Damage,
  createGame,
  type Damageable,
  type Entity,
} from '../../../src/index.js';
import { physicsPusher } from '../../../src/physics/pusher.js';
import { P_DamageFeedback } from '../../../src/player/feedback.js';
import { registerTargetLaser } from '../../../src/entities/laser.js';
import { SoundChannel, type UserCommand } from '@quake2ts/shared';

function makeGame(ruleset: 'v321' | 'rerelease') {
  const base = createTestGame();
  const { imports, engine } = base;
  base.game.shutdown();
  const trace = vi.fn((_start: { x: number; y: number; z: number }, _mins: unknown, _maxs: unknown, end: { x: number; y: number; z: number }) => ({
    allsolid: false,
    startsolid: false,
    fraction: 1,
    endpos: { ...end },
    plane: null,
    surfaceFlags: 0,
    contents: 0,
    ent: null,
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

describe('v3.21 wave-2 core parity', () => {
  describe('surprise damage bonus (g_combat.c:419-424)', () => {
    it('in v321 only doubles when !t.enemy and never sets/reuses surprise_time across same-frame hits', () => {
      const { game, imports } = makeGame('v321');
      const sys = game.entities;
      const attacker = spawnEntity(sys, createPlayerEntityFactory({ origin: { x: 0, y: 0, z: 0 } }));
      const monster = spawnEntity(sys, createMonsterEntityFactory('monster_soldier', {
        health: 100,
        takedamage: true,
        origin: { x: 100, y: 0, z: 0 },
      }));
      const dir = { x: 1, y: 0, z: 0 };

      // First hit with no enemy doubles damage (10 -> 20) without recording surprise_time.
      const first = T_Damage(
        monster as unknown as Damageable,
        attacker as unknown as Damageable,
        attacker as unknown as Damageable,
        dir, dir, dir, 10, 0, 0, DamageMod.SHOTGUN, 1.5, imports.multicast, undefined, sys,
      );
      expect(first?.take).toBe(20);
      expect(monster.monsterinfo?.surprise_time).toBeUndefined();

      // Once monster has an enemy, same-frame hits (even with matching surprise_time) do NOT double.
      monster.enemy = attacker;
      monster.monsterinfo!.surprise_time = 1.5;
      const second = T_Damage(
        monster as unknown as Damageable,
        attacker as unknown as Damageable,
        attacker as unknown as Damageable,
        dir, dir, dir, 10, 0, 0, DamageMod.SHOTGUN, 1.5, imports.multicast, undefined, sys,
      );
      expect(second?.take).toBe(10);
      game.shutdown();
    });

    it('in rerelease keeps surprise_time so same-frame multi-pellet hits stay doubled', () => {
      const { game, imports } = makeGame('rerelease');
      const sys = game.entities;
      const attacker = spawnEntity(sys, createPlayerEntityFactory({ origin: { x: 0, y: 0, z: 0 } }));
      const monster = spawnEntity(sys, createMonsterEntityFactory('monster_soldier', {
        health: 100,
        takedamage: true,
        origin: { x: 100, y: 0, z: 0 },
      }));
      const dir = { x: 1, y: 0, z: 0 };

      const first = T_Damage(
        monster as unknown as Damageable,
        attacker as unknown as Damageable,
        attacker as unknown as Damageable,
        dir, dir, dir, 10, 0, 0, DamageMod.SHOTGUN, 1.5, imports.multicast, undefined, sys,
      );
      expect(first?.take).toBe(20);
      expect(monster.monsterinfo?.surprise_time).toBe(1.5);

      monster.enemy = attacker;
      const second = T_Damage(
        monster as unknown as Damageable,
        attacker as unknown as Damageable,
        attacker as unknown as Damageable,
        dir, dir, dir, 10, 0, 0, DamageMod.SHOTGUN, 1.5, imports.multicast, undefined, sys,
      );
      expect(second?.take).toBe(20);
      expect(DamageFlags.RADIUS).toBeTruthy();
      game.shutdown();
    });
  });

  describe('blocked rotating pusher rollback (g_phys.c:391, 536-540)', () => {
    it('restores client delta_angles.y to 0 in v321 when a rotating push is blocked', () => {
      const { game, trace } = makeGame('v321');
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

      const player = spawnEntity(sys, createPlayerEntityFactory({ origin: { x: 16, y: 0, z: 24 } }));
      player.groundentity = pusher;
      player.client!.delta_angles = { x: 0, y: 45, z: 0 };
      sys.linkentity(player);

      // Force testEntityPosition to report blocked after the pusher rotates the rider.
      trace.mockImplementation((_s, _mn, _mx, e) => ({
        allsolid: true,
        startsolid: true,
        fraction: 0,
        endpos: { ...e },
        plane: null,
        surfaceFlags: 0,
        contents: 1,
        ent: pusher,
      }));

      physicsPusher(pusher, sys);
      expect(pusher.blocked).toHaveBeenCalledTimes(1);
      expect(player.client!.delta_angles!.y).toBe(0);
      game.shutdown();
    });

    it('leaves client delta_angles.y untouched in rerelease when a rotating push is blocked', () => {
      const { game, trace } = makeGame('rerelease');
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

      const player = spawnEntity(sys, createPlayerEntityFactory({ origin: { x: 16, y: 0, z: 24 } }));
      player.groundentity = pusher;
      player.client!.delta_angles = { x: 0, y: 45, z: 0 };
      sys.linkentity(player);

      trace.mockImplementation((_s, _mn, _mx, e) => ({
        allsolid: true,
        startsolid: true,
        fraction: 0,
        endpos: { ...e },
        plane: null,
        surfaceFlags: 0,
        contents: 1,
        ent: pusher,
      }));

      physicsPusher(pusher, sys);
      expect(pusher.blocked).toHaveBeenCalledTimes(1);
      expect(player.client!.delta_angles!.y).toBe(45);
      game.shutdown();
    });
  });

  describe('float32 pain_debounce_time (p_view.c:133, 136)', () => {
    it('allows pain sound at 7.4s after 6.7s in v321 float32, but debounces at 7400ms in rerelease', () => {
      const runCase = (ruleset: 'v321' | 'rerelease') => {
        const { game, engine } = makeGame(ruleset);
        const sys = game.entities;
        const soundSpy = vi.spyOn(engine, 'sound');
        const player = spawnEntity(sys, createPlayerEntityFactory({ origin: { x: 0, y: 0, z: 0 } }));
        player.health = 80;
        player.pain_debounce_time = 0;

        // First damage at 6.7s.
        sys.beginFrame(6.7);
        player.client!.damage_blood = 5;
        P_DamageFeedback(player, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, sys);
        const firstCalls = soundSpy.mock.calls.filter((c) => c[1] === SoundChannel.Voice).length;
        expect(firstCalls).toBe(1);
        if (ruleset === 'v321') {
          expect(player.pain_debounce_time).toBe(Math.fround(Math.fround(6.7) + Math.fround(0.7)));
        } else {
          expect(player.pain_debounce_time).toBe(7.4);
        }

        // Second damage at 7.4s.
        sys.beginFrame(7.4);
        player.client!.damage_blood = 5;
        P_DamageFeedback(player, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, sys);
        const totalCalls = soundSpy.mock.calls.filter((c) => c[1] === SoundChannel.Voice).length;
        game.shutdown();
        return totalCalls;
      };

      expect(runCase('v321')).toBe(2);
      expect(runCase('rerelease')).toBe(1);
    });
  });

  describe('target_laser enemy aim point (g_target.c:513)', () => {
    it('aims at absmin + 0.5 * size in v321 vs 0.5 * (absmin + absmax) in rerelease', () => {
      const aimFor = (ruleset: 'v321' | 'rerelease') => {
        const { game } = makeGame(ruleset);
        const sys = game.entities;
        const registry = new Map<string, (ent: Entity, ctx: unknown) => void>();
        registerTargetLaser({
          register: (name: string, fn: (ent: Entity, ctx: unknown) => void) => {
            registry.set(name, fn);
          },
        } as never);

        const laser = sys.spawn();
        laser.classname = 'target_laser';
        laser.origin = { x: 0, y: 0, z: 0 };
        laser.angles = { x: 0, y: 0, z: 0 };
        laser.spawnflags = 1; // START_ON

        const enemy = sys.spawn();
        enemy.origin = { x: 100, y: 0, z: 0 };
        enemy.mins = { x: -16, y: -16, z: -24 };
        enemy.maxs = { x: 16, y: 16, z: 32 };
        // Link-style expanded bounds (-1/+1) while size remains maxs - mins.
        enemy.size = { x: 32, y: 32, z: 56 };
        enemy.absmin = { x: 83, y: -17, z: -25 };
        enemy.absmax = { x: 117, y: 17, z: 33 };
        laser.enemy = enemy;

        const spawnFn = registry.get('target_laser');
        expect(spawnFn).toBeDefined();
        spawnFn!(laser, {
          keyValues: {},
          entities: sys,
          health_multiplier: 1,
          warn: vi.fn(),
          free: (e: Entity) => sys.free(e),
        });
        // Run target_laser_start think to install target_laser_think, then run it directly.
        laser.think!(laser);
        // Set enemy after start think so target_laser_start doesn't overwrite it via target lookup.
        laser.enemy = enemy;
        laser.think!(laser);
        const movedir = { ...laser.movedir };
        game.shutdown();
        return movedir;
      };

      const v321Dir = aimFor('v321');
      const rereleaseDir = aimFor('rerelease');

      // v321 aims at (99, -1, 3), rerelease aims at (100, 0, 4).
      const len321 = Math.hypot(99, -1, 3);
      expect(v321Dir.x).toBeCloseTo(99 / len321, 5);
      expect(v321Dir.y).toBeCloseTo(-1 / len321, 5);
      expect(v321Dir.z).toBeCloseTo(3 / len321, 5);

      const lenRe = Math.hypot(100, 0, 4);
      expect(rereleaseDir.x).toBeCloseTo(100 / lenRe, 5);
      expect(rereleaseDir.y).toBeCloseTo(0, 5);
      expect(rereleaseDir.z).toBeCloseTo(4 / lenRe, 5);
    });
  });

  describe('landmark_free_fall / landmark_noise_time suppression (jail3ii)', () => {
    it('does not suppress PNOISE_SELF in v321 and still suppresses it in rerelease', () => {
      const v321 = makeGame('v321');
      const p321 = spawnEntity(v321.game.entities, createPlayerEntityFactory({ origin: { x: 0, y: 0, z: 0 } }));
      p321.client!.landmark_free_fall = true;
      p321.client!.landmark_noise_time = 999;
      PlayerNoise(p321, { x: 10, y: 20, z: 30 }, PNOISE_SELF, v321.game.entities);
      expect(p321.client!.sound_entity).toBeDefined();
      v321.game.shutdown();

      const re = makeGame('rerelease');
      const pRe = spawnEntity(re.game.entities, createPlayerEntityFactory({ origin: { x: 0, y: 0, z: 0 } }));
      pRe.client!.landmark_free_fall = true;
      pRe.client!.landmark_noise_time = 999;
      PlayerNoise(pRe, { x: 10, y: 20, z: 30 }, PNOISE_SELF, re.game.entities);
      expect(pRe.client!.sound_entity).toBeUndefined();
      re.game.shutdown();
    });

    it('clears landmark_free_fall and sets landmark_noise_time only in rerelease during clientThink', () => {
      const runThink = (ruleset: 'v321' | 'rerelease') => {
        const { game, trace } = makeGame(ruleset);
        const world = game.entities.world;
        trace.mockImplementation((start, _mins, _maxs, end) => {
          if (end.z < start.z) {
            return {
              allsolid: false,
              startsolid: false,
              fraction: 0,
              endpos: { ...start },
              plane: { normal: { x: 0, y: 0, z: 1 }, dist: start.z - 24, type: 2, signbits: 0 },
              surfaceFlags: 0,
              contents: 1,
              ent: world,
            };
          }
          return {
            allsolid: false,
            startsolid: false,
            fraction: 1,
            endpos: { ...end },
            plane: null,
            surfaceFlags: 0,
            contents: 0,
            ent: null,
          };
        });
        game.spawnWorld();
        const player = game.entities.getByIndex(1)!;
        player.client!.landmark_free_fall = true;
        player.client!.landmark_noise_time = 0;
        const cmd: UserCommand = {
          msec: 100,
          buttons: 0,
          angles: { x: 0, y: 0, z: 0 },
          forwardmove: 0,
          sidemove: 0,
          upmove: 0,
          impulse: 0,
          lightlevel: 128,
          sequence: 1,
        };
        game.clientThink(player, cmd);
        const result = {
          freeFall: player.client!.landmark_free_fall,
          noiseTime: player.client!.landmark_noise_time,
        };
        game.shutdown();
        return result;
      };

      const v321Res = runThink('v321');
      expect(v321Res.freeFall).toBe(true);
      expect(v321Res.noiseTime).toBe(0);

      const reRes = runThink('rerelease');
      expect(reRes.freeFall).toBe(false);
      expect(reRes.noiseTime).toBeGreaterThan(0);
    });
  });
});

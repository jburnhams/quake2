import { describe, it, expect, vi } from 'vitest';
import { CONTENTS_SOLID, MASK_SHOT, MASK_WATER, PmFlag, TempEntity } from '@quake2ts/shared';
import { createTestContext, createSpawnRegistry, createPlayerEntityFactory } from '@quake2ts/test-utils';
import { applyEntityKeyValues, spawnEntityFromDictionary } from '../../../src/entities/spawn.js';
import { pierce_trace, type PierceArgs } from '../../../src/combat/lead.js';
import { T_Damage } from '../../../src/combat/damage.js';
import { DamageFlags } from '../../../src/combat/damageFlags.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import { ItemId } from '../../../src/items/itemlist.js';
import { EntityFlags } from '../../../src/entities/entity.js';
import { SP_monster_fixbot } from '../../../src/entities/monsters/fixbot.js';
import { SP_monster_gladiator } from '../../../src/entities/monsters/gladiator.js';
import { SP_monster_turret } from '../../../src/entities/monsters/turret.js';
import { SP_object_repair, registerMiscSpawns } from '../../../src/entities/misc.js';
import { registerMiscStroggShip } from '../../../src/entities/misc/flyers.js';
import { SP_worldspawn } from '../../../src/entities/worldspawn.js';
import { EntitySystem } from '../../../src/entities/system.js';

describe('expansion parity regressions', () => {
  describe('case-insensitive entity key parsing', () => {
    it('parses uppercase keys and preserves camelCase gravityVector lookup', () => {
      const ctx = createTestContext();
      const ent = ctx.entities.spawn();

      applyEntityKeyValues(ent, {
        WAIT: '-1',
        SPEED: '200',
        gravityVector: '0 0 1',
      });

      expect(ent.wait).toBe(-1);
      expect(ent.speed).toBe(200);
      expect(ent.gravityVector).toEqual({ x: 0, y: 0, z: 1 });
    });

    it('dispatches uppercase CLASSNAME and passes normalized keyValues to spawn functions', () => {
      const ctx = createTestContext();
      const registry = createSpawnRegistry(ctx);
      let seenKeyValues: Record<string, string> | undefined;
      let seenMultiplier = 0;

      registry.register('info_notnull', (_ent, spawnCtx) => {
        seenKeyValues = spawnCtx.keyValues;
        seenMultiplier = spawnCtx.health_multiplier;
      });

      const spawned = spawnEntityFromDictionary(
        {
          CLASSNAME: 'info_notnull',
          WAIT: '5',
          HEALTH_MULTIPLIER: '2.5',
        },
        { entities: ctx.entities, registry },
      );

      expect(spawned).not.toBeNull();
      expect(spawned!.wait).toBe(5);
      expect(seenKeyValues?.wait).toBe('5');
      expect(seenMultiplier).toBe(2.5);
    });
  });

  describe('pierce_trace endpos aliasing and mask persistence', () => {
    it('advances curStart to pierce.tr.endpos across iterations when start aliases pierce.tr.endpos', () => {
      const ctx = createTestContext();
      const hit1 = ctx.entities.spawn();
      const hit2 = ctx.entities.spawn();
      const seenStarts: Array<{ x: number; y: number; z: number }> = [];

      let call = 0;
      ctx.entities.trace = vi.fn((start) => {
        seenStarts.push({ ...start });
        call++;
        if (call === 1) {
          return {
            fraction: 0.5,
            endpos: { x: 50, y: 0, z: 0 },
            plane: { normal: { x: -1, y: 0, z: 0 }, dist: 0, type: 0, signbits: 0 },
            surface: null,
            contents: MASK_WATER,
            ent: hit1,
            allsolid: false,
            startsolid: false,
          };
        }
        return {
          fraction: 1,
          endpos: { x: 100, y: 0, z: 0 },
          plane: { normal: { x: -1, y: 0, z: 0 }, dist: 0, type: 0, signbits: 0 },
          surface: null,
          contents: CONTENTS_SOLID,
          ent: hit2,
          allsolid: false,
          startsolid: false,
        };
      }) as any;

      let seenMaskOnSecond = 0;
      const args: PierceArgs = {
        tr: {
          fraction: 1,
          endpos: { x: 0, y: 0, z: 0 },
          plane: { normal: { x: 0, y: 0, z: 1 }, dist: 0, type: 0, signbits: 0 },
          surface: null,
          contents: 0,
          ent: null,
          allsolid: false,
          startsolid: false,
        },
        hit(state) {
          if (call === 1) {
            state.mask &= ~MASK_WATER;
            return true;
          }
          seenMaskOnSecond = state.mask;
          return false;
        },
      };

      // Pass args.tr.endpos directly as start (matching C++ const vec3_t &start aliasing)
      pierce_trace(args.tr.endpos, { x: 100, y: 0, z: 0 }, null, args, MASK_SHOT | MASK_WATER, ctx.entities);

      expect(seenStarts).toHaveLength(2);
      expect(seenStarts[0]).toEqual({ x: 0, y: 0, z: 0 });
      expect(seenStarts[1]).toEqual({ x: 50, y: 0, z: 0 });
      expect(seenMaskOnSecond & MASK_WATER).toBe(0);
    });
  });

  describe('monster_fixbot roaming AI', () => {
    it('roam_goal links bot_goal at the traced far point and use_scanner retargets visible object_repair', () => {
      const ctx = createTestContext();
      const sys = ctx.entities;
      sys.findByRadius = vi.fn(() => []);

      const linkCalls: Array<{ classname: string; origin: { x: number; y: number; z: number } }> = [];
      const origLink = sys.linkentity.bind(sys);
      sys.linkentity = vi.fn((ent) => {
        linkCalls.push({ classname: ent.classname, origin: { ...ent.origin } });
        origLink(ent);
      });

      // Make trace return a far point at (400, 0, 0) for yaw 0 and closer points elsewhere
      sys.trace = vi.fn((start, _mins, _maxs, end) => {
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const isPosX = dx > 100 && Math.abs(dy) < 1;
        return {
          fraction: isPosX ? 0.5 : 0.05,
          endpos: isPosX ? { x: 400, y: 0, z: 0 } : { x: start.x + dx * 0.01, y: start.y + dy * 0.01, z: start.z },
          plane: { normal: { x: -1, y: 0, z: 0 }, dist: 0, type: 0, signbits: 0 },
          surface: null,
          contents: 0,
          ent: null,
          allsolid: false,
          startsolid: false,
        };
      }) as any;

      const fixbot = sys.spawn();
      fixbot.origin = { x: 0, y: 0, z: 0 };
      fixbot.angles = { x: 0, y: 0, z: 0 };
      fixbot.spawnflags = 4; // SPAWNFLAG_FIXBOT_FIXIT
      SP_monster_fixbot(fixbot, ctx);

      // Stand last frame think calls change_to_roam -> fixbot_move_roamgoal
      const standMove = fixbot.monsterinfo.current_move!;
      standMove.frames[standMove.frames.length - 1]!.think!(fixbot, sys);
      const roamMove = fixbot.monsterinfo.current_move!;
      roamMove.frames[0]!.think!(fixbot, sys);

      const botGoal = fixbot.goalentity;
      expect(botGoal).not.toBeNull();
      expect(botGoal!.classname).toBe('bot_goal');
      expect(botGoal!.origin).toEqual({ x: 400, y: 0, z: 0 });

      // Match m_xatrix_fixbot.cpp:260: bot_goal is linked at {0,0,0} before ent.origin = whichvec
      const botGoalLink = linkCalls.find((c) => c.classname === 'bot_goal');
      expect(botGoalLink).toBeDefined();
      expect(botGoalLink!.origin).toEqual({ x: 0, y: 0, z: 0 });

      // Spawn a visible object_repair and invoke use_scanner via fixbot_move_forward
      const repair = sys.spawn();
      repair.origin = { x: 100, y: 0, z: 0 };
      SP_object_repair(repair, ctx);
      sys.findByRadius = vi.fn(() => [repair]);
      // Make visibility trace succeed (fraction === 1)
      sys.trace = vi.fn((_s, _mn, _mx, end) => ({
        fraction: 1,
        endpos: { ...end },
        plane: { normal: { x: 0, y: 0, z: 1 }, dist: 0, type: 0, signbits: 0 },
        surface: null,
        contents: 0,
        ent: null,
        allsolid: false,
        startsolid: false,
      })) as any;

      // Advance from fixbot_move_turn -> fixbot_move_forward (infront is true for (400,0,0) with yaw 0)
      fixbot.monsterinfo.current_move!.frames[0]!.ai(fixbot, 0, sys);
      // Run use_scanner on fixbot_move_forward
      fixbot.monsterinfo.current_move!.frames[0]!.think!(fixbot, sys);

      expect(fixbot.goalentity).toBe(repair);
      expect(fixbot.enemy).toBe(repair);
      expect(fixbot.monsterinfo.fly_min_distance).toBe(24);
      expect(fixbot.monsterinfo.fly_max_distance).toBe(24);
    });
  });

  describe('monster regular armor, object_repair linking, and gladiator viewheight', () => {
    it('applies monsterinfo.armor_type/armor_power in T_Damage (matches g_combat.cpp CheckArmor)', () => {
      const ctx = createTestContext();
      const turret = ctx.entities.spawn();
      SP_monster_turret(turret, ctx);

      expect(turret.monsterinfo.armor_type).toBe(ItemId.IT_ARMOR_COMBAT);
      expect(turret.monsterinfo.armor_power).toBe(50);

      const multicast = vi.fn();
      T_Damage(
        turret as any,
        null,
        null,
        { x: 1, y: 0, z: 0 },
        turret.origin,
        { x: -1, y: 0, z: 0 },
        15,
        1,
        DamageFlags.ENERGY,
        DamageMod.BLASTER,
        ctx.entities.timeSeconds,
        multicast,
        { sys: ctx.entities },
      );

      // Combat armor saves ceil(0.3 * 15) = 5 energy damage -> 10 health taken, 45 armor left
      expect(turret.health).toBe(40);
      expect(turret.monsterinfo.armor_power).toBe(45);
      const emittedTe = multicast.mock.calls.map((c) => c[3]);
      expect(emittedTe).toContain(TempEntity.SPARKS);
      expect(emittedTe).toContain(TempEntity.ELECTRIC_SPARKS);
    });

    it('derives monster_gladiator viewheight from maxs.z - 8 (34, matching m_gladiator.cpp + monster_start)', () => {
      const ctx = createTestContext();
      const glad = ctx.entities.spawn();
      SP_monster_gladiator(glad, ctx);
      expect(glad.viewheight).toBe(34);
    });
  });

  describe('misc_teleporter, misc_nuke, misc_transport, and worldspawn gravity', () => {
    it('misc_teleporter touch teleports player to dest origin+10 and copies dest yaw', () => {
      const ctx = createTestContext();
      const registry = createSpawnRegistry();
      registerMiscSpawns(registry);

      const dest = spawnEntityFromDictionary(
        { classname: 'misc_teleporter_dest', targetname: 't1', origin: '200 300 40', angle: '180' },
        { registry, entities: ctx.entities, health_multiplier: 1 },
      )!;
      const pad = spawnEntityFromDictionary(
        { classname: 'misc_teleporter', target: 't1', origin: '0 0 0' },
        { registry, entities: ctx.entities, health_multiplier: 1 },
      )!;
      expect(pad).toBeDefined();
      expect(dest).toBeDefined();

      // Find the spawned trigger owned by the pad
      let trig: any = null;
      ctx.entities.forEachEntity((e) => {
        if (e.owner === pad && e.touch) trig = e;
      });
      expect(trig).not.toBeNull();

      const player = createPlayerEntityFactory();
      player.client!.cmd_angles = { x: 0, y: 30, z: 0 };
      trig.touch(trig, player);

      expect(player.origin).toEqual({ x: 200, y: 300, z: 50 });
      expect(player.old_origin).toEqual({ x: 200, y: 300, z: 50 });
      expect(player.angles.y).toBe(180);
      expect(player.client!.v_angle.y).toBe(180);
      expect(player.client!.delta_angles.y).toBe(150);
      expect(player.client!.pm_time).toBe(160);
      expect(player.client!.pm_flags & PmFlag.TimeTeleport).toBeTruthy();
    });

    it('misc_nuke telefrags damageable entities even with godmode (NO_PROTECTION)', () => {
      const ctx = createTestContext();
      const registry = createSpawnRegistry();
      registerMiscSpawns(registry);

      const nuke = spawnEntityFromDictionary(
        { classname: 'misc_nuke', targetname: 'boom' },
        { registry, entities: ctx.entities, health_multiplier: 1 },
      )!;
      const victim = ctx.entities.spawn();
      victim.takedamage = true;
      victim.health = 100;
      victim.flags |= EntityFlags.GodMode;

      nuke.use!(nuke, null, null);
      expect(victim.health).toBeLessThanOrEqual(0);
    });

    it('misc_transport spawns with ship model and SPAWNFLAG_TRAIN_START_ON', () => {
      const ctx = createTestContext();
      const registry = createSpawnRegistry();
      registerMiscStroggShip(registry);

      const transport = spawnEntityFromDictionary(
        { classname: 'misc_transport', target: 'p1', origin: '10 20 30' },
        { registry, entities: ctx.entities, health_multiplier: 1 },
      )!;
      expect(transport).toBeDefined();
      expect(transport.spawnflags & 1).toBe(1);
      expect(transport.think).toBeDefined();
    });

    it('worldspawn gravity key updates levelGravity and round-trips through snapshot/restore', () => {
      const ctx = createTestContext();
      const sys = new EntitySystem(
        ctx.entities.engine,
        ctx.entities.imports,
        { x: 0, y: 0, z: -800 },
        64,
      );
      SP_worldspawn(sys.world, { ...ctx, entities: sys, keyValues: { gravity: '400' } });
      expect(sys.levelGravity).toBe(400);

      const snap = sys.createSnapshot();
      expect(snap.levelGravity).toBe(400);

      sys.setGravity(800);
      expect(sys.levelGravity).toBe(800);

      sys.restore(snap);
      expect(sys.levelGravity).toBe(400);
    });
  });
});

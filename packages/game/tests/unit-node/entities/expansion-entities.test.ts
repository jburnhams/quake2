import { describe, it, expect, vi } from 'vitest';
import { ServerCommand, TempEntity } from '@quake2ts/shared';
import { createTestContext } from '@quake2ts/test-utils';
import { Entity, MoveType, ServerFlags, Solid } from '../../../src/entities/entity.js';
import { EntityEffects } from '../../../src/entities/enums.js';
import { SpawnRegistry } from '../../../src/entities/spawn.js';
import { registerHoverSpawns, SP_monster_hover } from '../../../src/entities/monsters/hover.js';
import { registerChickSpawns, SP_monster_chick_heat } from '../../../src/entities/monsters/chick.js';
import {
  registerLightSpawns,
  SP_rotating_light,
  SPAWNFLAG_ROTATING_LIGHT_ALARM,
  SPAWNFLAG_ROTATING_LIGHT_START_OFF,
} from '../../../src/entities/lights.js';
import { registerTargetSpawns } from '../../../src/entities/targets.js';
import {
  hint_path_touch,
  registerPathSpawns,
  SPAWNFLAG_HINT_ENDPOINT,
} from '../../../src/entities/paths.js';
import { ItemId } from '../../../src/items/itemlist.js';
import { AIFlags } from '../../../src/ai/constants.js';

function makeEntity(index: number, fields: Partial<Entity>): Entity {
  const ent = new Entity(index);
  ent.inUse = true;
  Object.assign(ent, fields);
  return ent;
}

describe('official expansion entities (Rogue & Xatrix)', () => {
  describe('monster_daedalus (Rogue)', () => {
    it('registers and spawns with Daedalus stats, skin, and power screen', () => {
      const registry = new SpawnRegistry();
      registerHoverSpawns(registry);
      expect(registry.get('monster_daedalus')).toBe(SP_monster_hover);

      const context = createTestContext();
      context.keyValues = {};
      const ent = makeEntity(10, { classname: 'monster_daedalus' });
      SP_monster_hover(ent, context);

      expect(ent.classname).toBe('monster_daedalus');
      expect(ent.health).toBe(450);
      expect(ent.mass).toBe(225);
      expect(ent.yaw_speed).toBe(23);
      expect(ent.skin).toBe(2);
      expect(ent.monsterinfo.power_armor_type).toBe(ItemId.IT_ITEM_POWER_SCREEN);
      expect(ent.monsterinfo.power_armor_power).toBe(100);

      // Pain below half health preserves Daedalus skin bit (2 -> 3)
      ent.health = 100;
      ent.monsterinfo.setskin!(ent);
      expect(ent.skin).toBe(3);
    });
  });

  describe('monster_chick_heat (Xatrix)', () => {
    it('registers and spawns with heat-seeking skin and railgun sound precache', () => {
      const registry = new SpawnRegistry();
      registerChickSpawns(registry);
      expect(registry.get('monster_chick_heat')).toBe(SP_monster_chick_heat);

      const context = createTestContext();
      const ent = makeEntity(11, { classname: 'monster_chick_heat' });
      SP_monster_chick_heat(ent, context);

      expect(ent.classname).toBe('monster_chick_heat');
      expect(ent.skin).toBe(2);
      expect(context.entities.soundIndex).toHaveBeenCalledWith('weapons/railgr1a.wav');
    });
  });

  describe('rotating_light (Xatrix)', () => {
    it('toggles EF_SPINNINGLIGHTS, sounds alarm, and sparks when killed', () => {
      const registry = new SpawnRegistry();
      registerLightSpawns(registry);
      expect(registry.get('rotating_light')).toBe(SP_rotating_light);

      const context = createTestContext();
      const ent = makeEntity(12, {
        classname: 'rotating_light',
        spawnflags: SPAWNFLAG_ROTATING_LIGHT_START_OFF | SPAWNFLAG_ROTATING_LIGHT_ALARM,
      });

      SP_rotating_light(ent, context);
      expect(ent.movetype).toBe(MoveType.Stop);
      expect(ent.solid).toBe(Solid.BoundingBox);
      expect(ent.effects & EntityEffects.SpinningLights).toBe(0);
      expect(ent.health).toBe(10);
      expect(ent.takedamage).toBe(true);

      // Toggle on
      ent.use!(ent, null, null);
      expect(ent.effects & EntityEffects.SpinningLights).toBe(EntityEffects.SpinningLights);
      expect(ent.think).toBeDefined();

      // Run alarm think
      ent.think!(ent);
      expect(context.entities.sound).toHaveBeenCalledWith(ent, 10, 'misc/alarm.wav', 1, 3, 0);

      // Kill light -> emits welding sparks & clears spinning lights
      ent.die!(ent, null, null, 20, ent.origin, 0);
      expect(ent.effects & EntityEffects.SpinningLights).toBe(0);
      expect(ent.use).toBeUndefined();
      expect(context.entities.multicast).toHaveBeenCalledWith(
        ent.origin,
        expect.anything(),
        ServerCommand.temp_entity,
        TempEntity.WELDING_SPARKS,
        30,
        ent.origin,
        { x: 0, y: 0, z: 0 },
        expect.any(Number),
      );
    });
  });

  describe('target_steam (Rogue)', () => {
    it('initializes defaults and multicasts TempEntity.STEAM on use', () => {
      const registry = new SpawnRegistry();
      registerTargetSpawns(registry);
      const spawn = registry.get('target_steam');
      expect(spawn).toBeDefined();

      const context = createTestContext();
      const ent = makeEntity(13, {
        classname: 'target_steam',
        origin: { x: 10, y: 20, z: 30 },
        angles: { x: 0, y: 90, z: 0 },
      });
      spawn!(ent, context);

      expect(ent.count).toBe(32);
      expect(ent.style).toBe(75);
      expect(ent.sounds).toBe(8);
      expect(ent.svflags).toBe(ServerFlags.NoClient);

      ent.use!(ent, null, null);
      expect(context.entities.multicast).toHaveBeenCalledWith(
        ent.origin,
        expect.anything(),
        ServerCommand.temp_entity,
        TempEntity.STEAM,
        1,
        32,
        ent.origin,
        ent.movedir,
        8,
        75,
        1000,
      );
    });
  });

  describe('target_anger (Rogue)', () => {
    it('frees itself when target or killtarget is missing', () => {
      const registry = new SpawnRegistry();
      registerTargetSpawns(registry);
      const spawn = registry.get('target_anger')!;

      const context = createTestContext();
      const noTarget = makeEntity(14, { classname: 'target_anger', killtarget: 'victim' });
      spawn(noTarget, context);
      expect(context.free).toHaveBeenCalledWith(noTarget);

      const noKill = makeEntity(15, { classname: 'target_anger', target: 'monster1' });
      spawn(noKill, context);
      expect(context.free).toHaveBeenCalledWith(noKill);
    });

    it('angers targeted monster against killtarget entity', () => {
      const registry = new SpawnRegistry();
      registerTargetSpawns(registry);
      const spawn = registry.get('target_anger')!;

      const context = createTestContext();
      const anger = makeEntity(16, { classname: 'target_anger', target: 'm1', killtarget: 'v1' });
      const monster = makeEntity(17, {
        classname: 'monster_soldier',
        targetname: 'm1',
        health: 100,
        svflags: ServerFlags.Monster,
        use: vi.fn(),
      });
      const victim = makeEntity(18, { classname: 'func_explosive', targetname: 'v1', health: 50 });

      context.entities.findByTargetName = vi.fn((name: string) => {
        if (name === 'v1') return [victim];
        if (name === 'm1') return [monster];
        return [];
      });

      spawn(anger, context);
      anger.use!(anger, null, null);

      expect(victim.svflags & ServerFlags.Monster).toBe(ServerFlags.Monster);
      expect(victim.monsterinfo.aiflags & AIFlags.GoodGuy).toBe(AIFlags.GoodGuy);
      expect(monster.enemy).toBe(victim);
      expect(monster.monsterinfo.aiflags & AIFlags.TargetAnger).toBe(AIFlags.TargetAnger);
    });
  });

  describe('hint_path (Rogue)', () => {
    it('spawns as a hidden trigger and advances monster movetarget on touch', () => {
      const registry = new SpawnRegistry();
      registerPathSpawns(registry);
      const spawn = registry.get('hint_path')!;

      const context = createTestContext();
      const unlinked = makeEntity(19, { classname: 'hint_path' });
      spawn(unlinked, context);
      expect(context.free).toHaveBeenCalledWith(unlinked);

      const hp1 = makeEntity(20, { classname: 'hint_path', targetname: 'h1', target: 'h2', wait: 1.5 });
      const hp2 = makeEntity(21, {
        classname: 'hint_path',
        targetname: 'h2',
        origin: { x: 100, y: 0, z: 0 },
        spawnflags: SPAWNFLAG_HINT_ENDPOINT,
      });
      spawn(hp1, context);
      spawn(hp2, context);

      expect(hp1.solid).toBe(Solid.Trigger);
      expect(hp1.svflags & ServerFlags.NoClient).toBe(ServerFlags.NoClient);

      context.entities.forEachEntity = vi.fn((cb: (ent: Entity) => void) => {
        cb(hp1);
        cb(hp2);
      });
      const monster = makeEntity(22, { classname: 'monster_soldier', movetarget: hp1, goalentity: hp1 });
      monster.monsterinfo.aiflags |= AIFlags.HintPath;

      hint_path_touch(hp1, monster, context.entities);
      expect(monster.movetarget).toBe(hp2);
      expect(monster.goalentity).toBe(hp2);
      expect(monster.nextthink).toBeCloseTo(context.entities.timeSeconds + 1.5);

      // Reaching endpoint clears HintPath
      hint_path_touch(hp2, monster, context.entities);
      expect(monster.movetarget).toBeNull();
      expect(monster.monsterinfo.aiflags & AIFlags.HintPath).toBe(0);
    });
  });
});

import { describe, it, expect, vi } from 'vitest';
import { registerFuncSpawns } from '../../../src/entities/funcs.js';
import { registerExplosiveSpawns } from '../../../src/entities/explosive.js';
import { SpawnRegistry } from '../../../src/entities/spawn.js';
import { Entity, MoveType, Solid } from '../../../src/entities/entity.js';
import { EntitySystem } from '../../../src/entities/system.js';

describe('func_misc', () => {
  it('should register misc func spawns', () => {
    const registry = new SpawnRegistry();
    registerFuncSpawns(registry);
    expect(registry.get('func_conveyor')).toBeDefined();
    expect(registry.get('func_water')).toBeDefined();
    expect(registry.get('func_killbox')).toBeDefined();
  });

  it('should initialize func_explosive', () => {
    const registry = new SpawnRegistry();
    registerExplosiveSpawns(registry);
    const spawn = registry.get('func_explosive');
    const entity = { classname: 'func_explosive' } as Entity;
    spawn?.(entity, { entities: { modelIndex: () => 1, linkentity: () => {}, setModel: () => {} } } as any);

    expect(entity.solid).toBe(Solid.Bsp);
    expect(entity.takedamage).toBe(true);
    expect(entity.die).toBeDefined();
  });

  it('should initialize func_killbox', () => {
      const registry = new SpawnRegistry();
      registerFuncSpawns(registry);
      const spawn = registry.get('func_killbox');
      const entity = { classname: 'func_killbox' } as Entity;

      const system = {
          killBox: vi.fn(),
      } as unknown as EntitySystem;

      spawn?.(entity, { entities: system } as any);

      expect(entity.solid).toBe(Solid.Not);
      expect(entity.touch).toBeUndefined();
      expect(entity.use).toBeDefined();

      entity.use?.(entity, {} as Entity, {} as Entity);
      expect(system.killBox).toHaveBeenCalledWith(entity);
  });

  it('should initialize func_conveyor like SP_func_conveyor', () => {
      const registry = new SpawnRegistry();
      registerFuncSpawns(registry);
      const spawn = registry.get('func_conveyor')!;
      const context = { entities: { linkentity: vi.fn() } } as any;

      // off by default: the speed (100 unless given) waits in count, and use switches it on and off
      const off = { classname: 'func_conveyor', spawnflags: 0, speed: 0, count: 0 } as Entity;
      spawn(off, context);
      expect(off.solid).toBe(Solid.Bsp);
      expect(context.entities.linkentity).toHaveBeenCalledWith(off);
      expect([off.speed, off.count]).toEqual([0, 100]);
      off.use!(off, null, null);
      expect(off.speed).toBe(100);
      expect(off.spawnflags & 1).toBe(1);
      expect(off.count).toBe(0); // no TOGGLE flag: it works once

      // START_ON keeps its speed; TOGGLE keeps its count for the next use
      const on = { classname: 'func_conveyor', spawnflags: 1 | 2, speed: 40, count: 0 } as Entity;
      spawn(on, context);
      expect([on.speed, on.count]).toEqual([40, 0]);
      on.use!(on, null, null);
      expect(on.speed).toBe(0);
  });
});

import { describe, it, expect, vi } from 'vitest';
import { EntityEvent } from '@quake2ts/shared';
import { path_corner_touch, registerPathSpawns, SPAWNFLAG_PATH_CORNER_TELEPORT } from '../../../src/entities/paths.js';
import { SpawnRegistry } from '../../../src/entities/spawn.js';
import { Solid } from '../../../src/entities/entity.js';
import { createEntityFactory, createTestContext } from '@quake2ts/test-utils';

describe('path_corner', () => {
  it('should register path_corner', () => {
    const registry = new SpawnRegistry();
    registerPathSpawns(registry);
    expect(registry.get('path_corner')).toBeDefined();
  });

  it('should spawn a path_corner with correct defaults', () => {
    const registry = new SpawnRegistry();
    registerPathSpawns(registry);

    const entity = createEntityFactory({ classname: 'path_corner', targetname: 'p1' });

    const spawn = registry.get('path_corner');
    const linkentity = vi.fn();
    spawn?.(entity, { entities: { linkentity }, warn: vi.fn(), free: vi.fn() } as any);

    // SP_path_corner: a trigger, so a monster walking into it touches it.
    expect(entity.solid).toBe(Solid.Trigger);
    expect(entity.touch).toBeDefined();
    expect(entity.mins).toEqual({ x: -8, y: -8, z: -8 });
    expect(linkentity).toHaveBeenCalledWith(entity);
  });

  it('frees a path_corner with no targetname', () => {
    const registry = new SpawnRegistry();
    registerPathSpawns(registry);
    const entity = createEntityFactory({ classname: 'path_corner' });
    const free = vi.fn();
    registry.get('path_corner')?.(entity, { entities: { linkentity: vi.fn() }, warn: vi.fn(), free } as any);
    expect(free).toHaveBeenCalledWith(entity);
  });

  it('sets EntityEvent.OtherTeleport when teleporting a monster to a teleport path_corner', () => {
    const { entities: sys } = createTestContext();
    const corner = sys.spawn();
    corner.classname = 'path_corner';
    corner.targetname = 'p_start';
    corner.target = 'p_tp';

    const teleportCorner = sys.spawn();
    teleportCorner.classname = 'path_corner';
    teleportCorner.targetname = 'p_tp';
    teleportCorner.spawnflags = SPAWNFLAG_PATH_CORNER_TELEPORT;
    teleportCorner.origin = { x: 100, y: 200, z: 50 };
    teleportCorner.mins = { x: -8, y: -8, z: -8 };
    sys.registerTarget?.(teleportCorner);

    const monster = sys.spawn();
    monster.movetarget = corner;
    monster.mins = { x: -16, y: -16, z: -24 };
    monster.event = EntityEvent.None;

    path_corner_touch(corner, monster, sys);
    expect(monster.origin).toEqual({ x: 100, y: 200, z: 66 });
    expect(monster.event).toBe(EntityEvent.OtherTeleport);
  });

  it('rounds pausetime to whole milliseconds in rerelease and uses fround in v321', () => {
    const { entities: sys } = createTestContext();
    sys.timeSeconds = 0.1;
    const corner = sys.spawn();
    corner.classname = 'path_corner';
    corner.targetname = 'p_wait';
    corner.wait = 0.2;
    const monster = sys.spawn();
    monster.movetarget = corner;
    monster.monsterinfo.stand = vi.fn();

    path_corner_touch(corner, monster, sys);
    expect(monster.monsterinfo.pausetime).toBe(0.3);
    expect(monster.monsterinfo.stand).toHaveBeenCalledWith(monster, sys);

    const { entities: sys321 } = createTestContext();
    (sys321 as { ruleset: string }).ruleset = 'v321';
    sys321.timeSeconds = 0.1;
    const corner321 = sys321.spawn();
    corner321.classname = 'path_corner';
    corner321.targetname = 'p_wait_321';
    corner321.wait = 0.2;
    const monster321 = sys321.spawn();
    monster321.movetarget = corner321;
    monster321.monsterinfo.stand = vi.fn();

    path_corner_touch(corner321, monster321, sys321);
    expect(monster321.monsterinfo.pausetime).toBe(Math.fround(Math.fround(0.1) + 0.2));
  });
});

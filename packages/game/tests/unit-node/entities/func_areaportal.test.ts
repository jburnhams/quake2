import { describe, it, expect, vi } from 'vitest';
import { registerFuncSpawns } from '../../../src/entities/funcs.js';
import { createTestContext, createEntity } from '@quake2ts/test-utils';
import { SpawnRegistry } from '../../../src/entities/spawn.js';

describe('func_areaportal', () => {
  it('should register func_areaportal', () => {
    const registry = new SpawnRegistry();
    registerFuncSpawns(registry);
    expect(registry.get('func_areaportal')).toBeDefined();
  });

  it('should initialize func_areaportal', () => {
    const context = createTestContext();
    const registry = new SpawnRegistry();
    registerFuncSpawns(registry);

    const setAreaPortalState = vi.fn();
    context.entities.engine.setAreaPortalState = setAreaPortalState;

    const entity = createEntity({
      classname: 'func_areaportal',
      style: 1,
      use: undefined,
    });

    const spawn = registry.get('func_areaportal');
    spawn?.(entity, context);

    // Always starts closed (count = 0), matching g_misc.c:47 / g_misc.cpp:28
    expect(entity.use).toBeDefined();
    expect(entity.count).toBe(0);
    expect(setAreaPortalState).toHaveBeenCalledWith(1, false);
    entity.use?.(entity, null, null);
    expect(entity.count).toBe(1);
    expect(setAreaPortalState).toHaveBeenCalledWith(1, true);
    entity.use?.(entity, null, null);
    expect(entity.count).toBe(0);
    expect(setAreaPortalState).toHaveBeenCalledWith(1, false);

    setAreaPortalState.mockClear();

    const targeted = createEntity({
      classname: 'func_areaportal',
      targetname: 'door1_portal',
      style: 3,
      use: undefined,
    });
    spawn?.(targeted, context);
    expect(targeted.count).toBe(0);
    expect(setAreaPortalState).toHaveBeenCalledWith(3, false);
    targeted.use?.(targeted, null, null);
    expect(targeted.count).toBe(1);
    expect(setAreaPortalState).toHaveBeenCalledWith(3, true);
    targeted.use?.(targeted, null, null);
    expect(targeted.count).toBe(0);
    expect(setAreaPortalState).toHaveBeenCalledWith(3, false);
  });
});

import { describe, it, expect, vi } from 'vitest';
import { createTestContext, createPlayerEntityFactory } from '@quake2ts/test-utils';
import { EntityFlags, MoveType, ServerFlags, Solid } from '../../../../src/entities/entity.js';
import { SpawnRegistry } from '../../../../src/entities/spawn.js';
import {
  SP_trigger_disguise,
  SPAWNFLAG_DISGUISE_REMOVE,
  SPAWNFLAG_DISGUISE_START_ON,
  registerTriggerDisguise,
} from '../../../../src/entities/triggers/disguise.js';

describe('trigger_disguise', () => {
  it('registers SP_trigger_disguise and precaches i_disguise', () => {
    const context = createTestContext();
    const sys = context.entities;
    const registry = new SpawnRegistry();
    registerTriggerDisguise(registry);
    expect(registry.get('trigger_disguise')).toBe(SP_trigger_disguise);

    const trig = sys.spawn();
    trig.classname = 'trigger_disguise';
    trig.model = '*1';
    SP_trigger_disguise(trig, context);

    expect(sys.imageIndex).toHaveBeenCalledWith('i_disguise');
    expect(trig.solid).toBe(Solid.Not);
    expect(trig.movetype).toBe(MoveType.None);
    expect(trig.svflags).toBe(ServerFlags.NoClient);
    expect(sys.setModel).toHaveBeenCalledWith(trig, '*1');
    expect(sys.linkentity).toHaveBeenCalledWith(trig);
  });

  it('spawns active when START_ON is set and toggles solid on use', () => {
    const context = createTestContext();
    const sys = context.entities;
    const trig = sys.spawn();
    trig.spawnflags = SPAWNFLAG_DISGUISE_START_ON;
    SP_trigger_disguise(trig, context);
    expect(trig.solid).toBe(Solid.Trigger);

    vi.mocked(sys.linkentity).mockClear();
    trig.use?.(trig, null, null);
    expect(trig.solid).toBe(Solid.Not);
    expect(sys.linkentity).toHaveBeenCalledWith(trig);

    trig.use?.(trig, null, null);
    expect(trig.solid).toBe(Solid.Trigger);
  });

  it('sets or removes EntityFlags.Disguised on clients only', () => {
    const context = createTestContext();
    const sys = context.entities;
    const applyTrig = sys.spawn();
    SP_trigger_disguise(applyTrig, context);

    const removeTrig = sys.spawn();
    removeTrig.spawnflags = SPAWNFLAG_DISGUISE_REMOVE;
    SP_trigger_disguise(removeTrig, context);

    const player = createPlayerEntityFactory();
    const nonClient = sys.spawn();

    applyTrig.touch?.(applyTrig, nonClient, null, null);
    expect(nonClient.flags & EntityFlags.Disguised).toBe(0);

    applyTrig.touch?.(applyTrig, player, null, null);
    expect(player.flags & EntityFlags.Disguised).toBeTruthy();

    removeTrig.touch?.(removeTrig, player, null, null);
    expect(player.flags & EntityFlags.Disguised).toBe(0);
  });
});

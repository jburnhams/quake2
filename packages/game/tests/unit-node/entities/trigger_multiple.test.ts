import { describe, it, expect, beforeEach, vi } from 'vitest';
import { registerTriggerSpawns } from '../../../src/entities/triggers/index.js';
import { Entity, Solid } from '../../../src/entities/entity.js';
import { createTestContext, createTriggerEntityFactory, createPlayerEntityFactory, spawnEntity } from '@quake2ts/test-utils';
import { SpawnRegistry } from '../../../src/entities/spawn.js';

describe('trigger_multiple', () => {
  let context: ReturnType<typeof createTestContext>;
  let entity: Entity;
  let registry: SpawnRegistry;

  beforeEach(() => {
    context = createTestContext();
    registry = new SpawnRegistry();
    registerTriggerSpawns(registry);

    // Use createTriggerEntityFactory and spawnEntity
    entity = spawnEntity(context.entities, createTriggerEntityFactory('trigger_multiple'));
  });

  it('should initialize correctly', () => {
    const spawnFn = registry.get('trigger_multiple');
    spawnFn?.(entity, context);
    expect(entity.wait).toBe(0.2);
    expect(entity.touch).toBeDefined();
    expect(entity.use).toBeDefined();
    expect(entity.solid).toBe(Solid.Trigger);
  });

  it('takes its noise from "sounds", for its message (SP_trigger_multiple)', () => {
      entity.sounds = 1;
      registry.get('trigger_multiple')?.(entity, context);
      expect(context.entities.soundIndex).toHaveBeenCalledWith('misc/secret.wav');
  });

  it('fires its targets for the activator, once until its wait passes (multi_trigger)', () => {
      registry.get('trigger_multiple')?.(entity, context);
      const activator = spawnEntity(context.entities, createPlayerEntityFactory({ number: 2 }));

      entity.use?.(entity, activator, activator);
      entity.use?.(entity, activator, activator);

      expect(context.entities.useTargets).toHaveBeenCalledTimes(1);
      expect(context.entities.useTargets).toHaveBeenCalledWith(entity, activator);
      // its noise and message are G_UseTargets', not the trigger's own
      expect(context.entities.sound).not.toHaveBeenCalled();
  });

  it('should handle CLIP spawnflag', () => {
      // CLIP = 32
      entity.spawnflags = 32;
      const spawnFn = registry.get('trigger_multiple');
      spawnFn?.(entity, context);

      expect(entity.solid).toBe(Solid.Bsp);
  });
});

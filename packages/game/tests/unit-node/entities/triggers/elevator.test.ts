import { describe, it, expect } from 'vitest';
import { createTestContext } from '@quake2ts/test-utils';
import { SpawnRegistry } from '../../../../src/entities/spawn.js';
import { SPAWNFLAG_TRAIN_START_ON } from '../../../../src/entities/train.js';
import { registerTriggerElevator } from '../../../../src/entities/triggers/elevator.js';

describe('trigger_elevator', () => {
  it('schedules init at frameTimeSeconds and starts the train via trainResume', () => {
    const context = createTestContext();
    const sys = context.entities;
    sys.timeSeconds = 0.2;
    sys.frameTimeSeconds = 0.025;

    const registry = new SpawnRegistry();
    registerTriggerElevator(registry);

    const train = sys.spawn();
    train.classname = 'func_train';
    train.targetname = 't_train';
    train.origin = { x: 0, y: 0, z: 0 };
    train.mins = { x: 0, y: 0, z: 0 };
    train.maxs = { x: 16, y: 16, z: 16 };
    train.speed = 100;
    train.moveinfo = { speed: 100, accel: 100, decel: 100, wait: 0 };
    sys.registerTarget?.(train);

    const corner = sys.spawn();
    corner.classname = 'path_corner';
    corner.targetname = 't_dest';
    corner.origin = { x: 100, y: 0, z: 0 };
    sys.registerTarget?.(corner);

    const activator = sys.spawn();
    activator.pathtarget = 't_dest';

    const elevator = sys.spawn();
    elevator.classname = 'trigger_elevator';
    elevator.target = 't_train';

    registry.get('trigger_elevator')?.(elevator, context);
    expect(elevator.nextthink).toBeCloseTo(0.225, 6);

    elevator.think?.(elevator, sys);
    expect(elevator.movetarget).toBe(train);
    expect(elevator.use).toBeDefined();

    elevator.use?.(elevator, activator, activator);
    expect(train.target_ent).toBe(corner);
    expect(train.spawnflags & SPAWNFLAG_TRAIN_START_ON).toBeTruthy();
    expect(train.think).toBeDefined();
    expect(train.nextthink).toBeCloseTo(0.225, 6);
    train.think?.(train, sys);
    expect(train.velocity.x).toBeGreaterThan(0);
  });
});

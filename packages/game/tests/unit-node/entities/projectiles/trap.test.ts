import { describe, it, expect, vi } from 'vitest';
import { fire_trap, Trap_Think } from '../../../../src/entities/projectiles.js';
import { Entity, MoveType, Solid } from '../../../../src/entities/entity.js';
import type { EntitySystem } from '../../../../src/entities/system.js';

function setup() {
  let next = 1;
  return {
    timeSeconds: 10,
    levelGravity: 800,
    deathmatch: false,
    coop: false,
    rng: { crandom: () => 0 },
    spawn: () => new Entity(next++),
    linkentity: vi.fn(),
    scheduleThink: vi.fn(),
    modelIndex: () => 1,
    soundIndex: () => 2,
  } as unknown as EntitySystem;
}

describe('trap', () => {
  it('lobs a trap that starts to open a second later', () => {
    const sys = setup();
    const owner = new Entity(99);
    const trap = fire_trap(owner, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 400, sys);
    expect(trap.classname).toBe('food_cube_trap');
    expect(trap.movetype).toBe(MoveType.Bounce);
    expect(trap.solid).toBe(Solid.BoundingBox);
    expect(trap.velocity.x).toBeCloseTo(400);
    expect(trap.velocity.z).toBeCloseTo(200);
    expect(trap.avelocity.y).toBe(300);
    expect(trap.timestamp).toBe(40);
    expect(sys.scheduleThink).toHaveBeenCalledWith(trap, 11);
  });

  it('opens one frame at a time once it has landed', () => {
    const sys = setup();
    const trap = new Entity(5);
    trap.timestamp = 40;
    trap.groundentity = new Entity(0);
    Trap_Think(trap, sys);
    expect(trap.frame).toBe(1);
    expect(sys.scheduleThink).toHaveBeenCalledWith(trap, 10.1);
  });
});

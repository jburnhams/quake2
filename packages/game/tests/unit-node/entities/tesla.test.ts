import { describe, it, expect, vi } from 'vitest';
import { fire_tesla } from '../../../src/entities/projectiles/tesla.js';
import { MarkTeslaArea } from '../../../src/ai/badarea.js';
import { Entity, Solid } from '../../../src/entities/entity.js';
import { EntitySystem } from '../../../src/entities/system.js';

function setup() {
  let next = 1;
  const sys = {
    timeSeconds: 10,
    levelGravity: 800,
    deathmatch: false,
    coop: false,
    rng: { crandom: () => 0 },
    spawn: () => new Entity(next++),
    linkentity: vi.fn(),
    scheduleThink: vi.fn(),
    modelIndex: () => 1,
  } as unknown as EntitySystem;
  return sys;
}

describe('tesla', () => {
  it('lobs a mine that opens three seconds later', () => {
    const sys = setup();
    const owner = new Entity(99);
    const mine = fire_tesla(owner, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 1, 400, sys);
    expect(mine.classname).toBe('tesla_mine');
    expect(mine.velocity.x).toBeCloseTo(400);
    expect(mine.velocity.z).toBeCloseTo(200);
    expect(sys.scheduleThink).toHaveBeenCalledWith(mine, 13);
  });

  it('marks its field as a bad area once', () => {
    const sys = setup();
    const tesla = new Entity(50);
    const field = new Entity(51);
    field.inUse = true;
    field.solid = Solid.Trigger;
    field.absmin = { x: -128, y: -128, z: 0 };
    field.absmax = { x: 128, y: 128, z: 128 };
    tesla.teamchain = field;
    tesla.air_finished = 40;
    const monster = new Entity(52);
    expect(MarkTeslaArea(monster, tesla, sys)).toBe(true);
    expect(field.teamchain?.classname).toBe('bad_area');
    expect(MarkTeslaArea(monster, tesla, sys)).toBe(false);
  });
});

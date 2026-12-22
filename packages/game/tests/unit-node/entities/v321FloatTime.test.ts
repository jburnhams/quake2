import { describe, it, expect, vi } from 'vitest';
import { EntitySystem } from '../../../src/entities/system.js';
import type { Entity } from '../../../src/entities/entity.js';
import type { GameImports, GameEngine } from '../../../src/imports.js';

const make = () => new EntitySystem(
  {} as GameEngine,
  { linkentity: vi.fn(), unlinkentity: vi.fn() } as unknown as GameImports,
  { x: 0, y: 0, z: -800 },
  2048, undefined, undefined, undefined, undefined, undefined, undefined, 'v321',
);

describe('3.21 float level time', () => {
  it('runs a think on the frame 3.21 does after hours in one map', () => {
    const system = make();
    const think = vi.fn();
    const ent = system.spawn() as Entity;
    ent.think = think;
    system.beginFrame(8192.1);
    // a hand grenade's fuse, thrown after 8192 s (p_weapon.c): due at 8195.2, not a frame later
    system.scheduleThink(ent, system.timeSeconds + 3.1005859375);
    system.beginFrame(8195.2);
    system.runThink(ent);
    expect(think).toHaveBeenCalled();
  });

  it('keeps level.time and timers as float', () => {
    const system = make();
    const ent = system.spawn() as Entity;
    system.beginFrame(0.7);
    ent.pain_debounce_time = system.timeSeconds + 0.1;
    system.beginFrame(0.8);
    expect(system.timeSeconds).toBe(Math.fround(0.8));
    expect(ent.pain_debounce_time).toBe(Math.fround(Math.fround(0.7) + 0.1));
  });
});

import { describe, it, expect, vi } from 'vitest';
import { createBlasterBolt } from '../../../../src/entities/projectiles.js';
import { DamageMod } from '../../../../src/combat/damageMods.js';
import { createTestContext, createEntity } from '@quake2ts/test-utils';

describe('fire_blaster from inside a solid', () => {
  it('touches where it is when the muzzle trace has no plane (a target_blaster in a wall)', () => {
    const context = createTestContext({
      imports: {
        // the position test of an embedded point: fraction 0, no plane
        trace: vi.fn((start: any) => ({ fraction: 0, endpos: { ...start }, plane: null, startsolid: true, allsolid: true, ent: null })),
      },
    });
    const shooter = createEntity();
    shooter.origin = { x: 10, y: 20, z: 30 };
    const bolt = createBlasterBolt(context.entities, shooter, shooter.origin, { x: 1, y: 0, z: 0 }, 15, 1000, DamageMod.TARGET_BLASTER);
    expect(bolt.origin).toEqual({ x: 10, y: 20, z: 30 });
    expect(context.entities.free).toHaveBeenCalledWith(bolt);
  });
});

describe('fire_blaster velocity', () => {
  it('is dir * speed in floats, as the C game keeps it (a vec3_t)', () => {
    const context = createTestContext();
    const shooter = createEntity();
    const dir = { x: Math.fround(-0.9997988939285278), y: Math.fround(-0.01418233010917902), z: Math.fround(0.01418233010917902) };
    const bolt = createBlasterBolt(context.entities, shooter, { x: 0, y: 0, z: 0 }, dir, 15, 1500, DamageMod.BLASTER);
    // the double product -1499.6983408927917 is not a float
    expect(bolt.velocity.x).toBe(Math.fround(dir.x * 1500));
    expect(bolt.velocity.y).toBe(Math.fround(dir.y * 1500));
    expect(bolt.velocity.z).toBe(Math.fround(dir.z * 1500));
  });
});

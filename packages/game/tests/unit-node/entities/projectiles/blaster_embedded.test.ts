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

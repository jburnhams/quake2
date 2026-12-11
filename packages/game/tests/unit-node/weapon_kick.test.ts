import { describe, expect, it } from 'vitest';
import { P_AddWeaponKick } from '../../src/player/view.js';

describe('P_AddWeaponKick', () => {
  it('keeps client->kick as float vec3_t (id passes floats; a double product is rounded)', () => {
    const f = Math.fround;
    const ent = { client: {} } as never;
    P_AddWeaponKick(ent, { x: 0.35 * 0.123456789, y: -0.7 * 0.987654321, z: 1 / 3 }, { x: 0.85 * 0.3, y: 0, z: 0.7 / 7 }, { timeSeconds: 10 } as never);
    const k = (ent as { client: { kick: { origin: { x: number; y: number; z: number }; angles: { x: number; y: number; z: number } } } }).client.kick;
    for (const v of [...Object.values(k.origin), ...Object.values(k.angles)]) expect(f(v)).toBe(v);
    expect(k.origin.z).toBe(f(1 / 3));
  });
});

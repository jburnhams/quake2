import { describe, expect, it } from 'vitest';
import { fvectoangles } from '../../src/fvec.js';

describe('fvectoangles', () => {
  it('takes the double atan2 times the float 180.f / PIf, as id compiles vectoangles', () => {
    // fuzz seed 14200: a soldier's blaster bolt. C gave yaw 180.812714 (atan2f would give 180.812698).
    const dir = { x: Math.fround(-0.9997988939285278), y: Math.fround(-0.01418233010917902), z: Math.fround(0.01418233010917902) };
    const a = fvectoangles(dir);
    expect(a.y).toBe(Math.fround(180.81271362304688));
    expect(a.x).toBe(Math.fround(-0.8126147985458374));
    expect(a.z).toBe(0);
  });

  it('keeps the straight up and down cases', () => {
    expect(fvectoangles({ x: 0, y: 0, z: 1 })).toEqual({ x: -90, y: 0, z: 0 });
    expect(fvectoangles({ x: 0, y: 0, z: -1 })).toEqual({ x: -270, y: 0, z: 0 });
  });
});

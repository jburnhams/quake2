import { describe, expect, it } from 'vitest';
import { distanceBetweenBoxes, fvectoangles } from '../../src/fvec.js';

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

describe('distanceBetweenBoxes', () => {
  it('rounds each difference, square and the sum to float, as q_vec3.h does', () => {
    const f = Math.fround;
    const a = { x: f(0.1), y: f(0.3), z: 0 };
    const b = { x: f(10.7), y: f(20.9), z: 5 };
    const lo = { x: f(30.37), y: f(40.11), z: 0 };
    const hi = { x: f(31.37), y: f(41.11), z: 1 };
    let d = 0;
    for (const [p, q] of [[b.x, lo.x], [b.y, lo.y]] as const) {
      const e = f(q - p);
      d = f(d + f(e * e));
    }
    const got = distanceBetweenBoxes(a, b, lo, hi);
    expect(got).toBe(f(Math.sqrt(d)));
    expect(Math.fround(got)).toBe(got);
  });
});

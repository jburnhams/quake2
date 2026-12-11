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
    // Gaps chosen so that dropping the rounding of the difference, a square or the sum each changes the float result.
    const gaps = [
      [60.189796447753906, 25.536529541015625],
      [73.47746276855469, 2.381636142730713],
      [93.78384399414062, 39.869972229003906],
    ].map(([a, b]) => [f(a), f(b)]);
    const es = gaps.map(([a, b]) => f(a - b));
    const full = f(Math.sqrt(es.reduce((d, e) => f(d + f(e * e)), 0)));
    expect(f(Math.sqrt(gaps.reduce((d, [a, b]) => f(d + f((a - b) * (a - b))), 0)))).not.toBe(full);
    expect(f(Math.sqrt(es.reduce((d, e) => f(d + e * e), 0)))).not.toBe(full);
    expect(f(Math.sqrt(es.reduce((d, e) => d + f(e * e), 0)))).not.toBe(full);
    // a is the lower box on x and z (amax < bmin) and the upper on y (amin > bmax).
    const amax = { x: gaps[0][1], y: 0, z: gaps[2][1] };
    const bmin = { x: gaps[0][0], y: 0, z: gaps[2][0] };
    const amin = { x: -1000, y: gaps[1][0], z: -1000 };
    const bmax = { x: 1000, y: gaps[1][1], z: 1000 };
    expect(distanceBetweenBoxes(amin, amax, bmin, bmax)).toBe(full);
  });
});

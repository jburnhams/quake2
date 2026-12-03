/** R_DrawBeam's tube: six quads around the line from start to end, `diameter` across. */
import { describe, expect, it } from 'vitest';
import { beamTriangles } from '../../../src/render/beam.js';

describe('beamTriangles', () => {
  const beam = { start: { x: 0, y: 0, z: 0 }, end: { x: 100, y: 0, z: 0 }, diameter: 4, color: [1, 0, 0] as const, alpha: 0.3 };

  it('draws six quads whose corners lie diameter/2 from the line, from start to end', () => {
    const t = beamTriangles(beam);
    expect(t.length).toBe(6 * 2 * 3 * 3);
    for (let i = 0; i < t.length; i += 3) {
      expect(Math.hypot(t[i + 1]!, t[i + 2]!)).toBeCloseTo(2);
      expect([0, 100]).toContain(Math.round(t[i]!));
    }
  });

  it('draws nothing for a beam of no length', () => {
    expect(beamTriangles({ ...beam, end: beam.start }).length).toBe(0);
  });
});

// The Rogue effects the rerelease's disruptor draws (cl_newfx.c), as the C sets each particle.
import { describe, expect, it } from 'vitest';
import { ClientEffects, INSTANT_PARTICLE, PARTICLE_GRAVITY, type FxHost } from '../../src/cl/fx.js';
import * as t from '../../src/cl/tables.js';
import { Rand } from '../../src/cl/qmath.js';

function effects() {
  const lights: { origin: number[]; intensity: number; color: number[] }[] = [];
  const sounds: { origin: number[] | null; name: string }[] = [];
  const host: FxHost = {
    time: 1000,
    frametime: 0.1,
    servertime: 1000,
    lerpfrac: 1,
    playernum: 0,
    vieworg: [0, 0, 0],
    footsteps: false,
    entity: () => { throw new Error('no entities'); },
    addEntity: () => {},
    addLight: (origin, intensity, r, g, b) => void lights.push({ origin: [...origin], intensity, color: [r, g, b] }),
    addParticle: () => {},
    startSound: (origin, _ent, _chan, name) => void sounds.push({ origin: origin ? [...origin] : null, name }),
  };
  const fx = new ClientEffects(host, new Rand(1));
  return { fx, lights, sounds };
}

describe('the disruptor (cl_newfx.c)', () => {
  it('CL_TrackerTrail: a speck every 3 units, black, rising at 5 and gone in half a second, 8 units off the line', () => {
    const { fx } = effects();
    fx.trackerTrail([0, 0, 0], [30, 0, 0], 0);
    expect(fx.active).toHaveLength(10);
    for (const p of fx.active) {
      expect(p.color).toBe(0);
      expect(p.alphavel).toBe(-2);
      expect(p.vel).toEqual([0, 0, 5]);
      expect(p.accel).toEqual([0, 0, 0]);
      expect(Math.abs(p.org[2])).toBeLessThanOrEqual(8);
    }
    // the first is at the start, 8 * cos(0) up
    expect(fx.active[0]!.org[2]).toBeCloseTo(8, 5);
  });

  it('CL_Tracker_Shell: 300 specks on a sphere of 40, for one frame', () => {
    const { fx } = effects();
    fx.trackerShell([10, 20, 30]);
    expect(fx.active).toHaveLength(300);
    for (const p of fx.active) {
      expect(p.alphavel).toBe(INSTANT_PARTICLE);
      expect(Math.hypot(p.org[0] - 10, p.org[1] - 20, p.org[2] - 30)).toBeCloseTo(40, 3);
    }
  });

  it('TE_TRACKER_EXPLOSION: a dark flash of 150, 128 falling black particles and disrupthit.wav', () => {
    const { fx, lights, sounds } = effects();
    fx.tempEntity({ type: t.TE_TRACKER_EXPLOSION, pos: [1, 2, 3], pos2: [0, 0, 0], dir: [0, 0, 0] });
    expect(fx.active).toHaveLength(128);
    for (const p of fx.active) {
      expect(p.color).toBe(0);
      expect(p.accel).toEqual([0, 0, -PARTICLE_GRAVITY]);
      for (let j = 0; j < 3; j++) expect(Math.abs(p.org[j] - [1, 2, 3][j]!)).toBeLessThanOrEqual(16);
    }
    fx.addDlights();
    expect(lights).toEqual([{ origin: [1, 2, 3], intensity: 150, color: [-1, -1, -1] }]);
    expect(sounds).toEqual([{ origin: [1, 2, 3], name: 'weapons/disrupthit.wav' }]);
  });
});

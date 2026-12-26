import { describe, expect, it } from 'vitest';
import { ClientEffects, type FxHost } from '../../src/cl/fx.js';
import { Rand } from '../../src/cl/qmath.js';
import * as t from '../../src/cl/tables.js';

function runFlash(flash: number) {
  const sounds: string[] = [];
  const lights: { colour: [number, number, number]; radius: number }[] = [];
  const host: FxHost = {
    time: 1000,
    frametime: 0.025,
    servertime: 1000,
    lerpfrac: 0,
    playernum: 0,
    vieworg: [0, 0, 0],
    footsteps: false,
    entity: (n) => ({
      current: { origin: [0, 0, 0], angles: [0, 0, 0], number: n } as never,
      trailcount: 0,
      fly_stoptime: 0,
      lerp_origin: [0, 0, 0],
    }),
    addEntity: () => {},
    addLight: (_org, intensity, r, g, b) => void lights.push({ colour: [r, g, b], radius: intensity }),
    addParticle: () => {},
    startSound: (_pos, _ent, _chan, name) => void sounds.push(name),
  };
  const fx = new ClientEffects(host, new Rand());
  fx.registerModels((name) => name);
  fx.muzzleFlash2(1, flash);
  fx.addDlights();
  return {
    sounds,
    lights,
    particles: fx.active.length,
    explosions: fx.explosions.filter((e) => e.type !== 0).length,
  };
}

describe('ClientEffects.muzzleFlash2 interleaved MZ2_SOLDIER_* ranges', () => {
  it('handles soldier shotgun flashes without matching blaster range', () => {
    for (const flash of [t.MZ2_SOLDIER_SHOTGUN_1, t.MZ2_SOLDIER_SHOTGUN_3]) {
      const r = runFlash(flash);
      expect(r.sounds).toEqual(['soldier/solatck1.wav']);
      expect(r.particles).toBe(0);
      expect(r.explosions).toBeGreaterThan(0); // smokeAndFlash
    }
  });

  it('handles soldier blaster flashes without smokeAndFlash or particles', () => {
    for (const flash of [t.MZ2_SOLDIER_BLASTER_1, t.MZ2_SOLDIER_BLASTER_3]) {
      const r = runFlash(flash);
      expect(r.sounds).toEqual(['soldier/solatck2.wav']);
      expect(r.particles).toBe(0);
      expect(r.explosions).toBe(0);
    }
  });

  it('handles soldier machinegun flashes with gunfire particles and smokeAndFlash', () => {
    for (const flash of [t.MZ2_SOLDIER_MACHINEGUN_1, t.MZ2_SOLDIER_MACHINEGUN_3]) {
      const r = runFlash(flash);
      expect(r.sounds).toEqual(['soldier/solatck3.wav']);
      expect(r.particles).toBe(40);
      expect(r.explosions).toBeGreaterThan(0);
    }
  });

  it('does not swallow gunner grenade or chick rocket into soldier machinegun range', () => {
    const gunner = runFlash(t.MZ2_GUNNER_GRENADE_1);
    expect(gunner.sounds).toEqual(['gunner/gunatck3.wav']);
    expect(gunner.lights[0]?.colour).toEqual([1, 0.5, 0]);
    expect(gunner.particles).toBe(0);

    const chick = runFlash(t.MZ2_CHICK_ROCKET_1);
    expect(chick.sounds).toEqual(['chick/chkatck2.wav']);
    expect(chick.lights[0]?.colour[0]).toBe(1);
    expect(chick.lights[0]?.colour[1]).toBeCloseTo(0.5, 5);
    expect(chick.lights[0]?.colour[2]).toBeCloseTo(0.2, 5);
    expect(chick.particles).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import { demoAt, type DemoPoint } from './demoroute';
import { sampleWindowCost } from './c-demo-optimizer';

function point(time: number, x: number, hand: boolean, grenadeOrigin?: { x: number; y: number; z: number }): DemoPoint {
  return {
    time,
    origin: { x, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    pitch: 0,
    yaw: 0,
    handGrenadePriming: hand,
    ...(grenadeOrigin ? { grenadeOrigin } : {}),
  };
}

describe('grenade-aware windowed reconstruction', () => {
  it('interpolates only consecutive visible projectile positions', () => {
    const points = [
      point(0, 0, false),
      point(0.1, 10, true, { x: 100, y: -200, z: 0 }),
      point(0.2, 20, true, { x: 120, y: -100, z: 10 }),
      point(0.3, 30, false),
    ];
    expect(demoAt(points, 0.15).grenadeOrigin?.z).toBeCloseTo(5, 8);
    expect(demoAt(points, 0.25).grenadeOrigin).toBeUndefined();
  });

  it('requires the actual grenade firing state during the recorded prime', () => {
    const target: DemoPoint = {
      ...point(0, 0, true),
      health: 100,
    };
    expect(sampleWindowCost({ origin: target.origin, health: 100, weaponState: 3, gunFrame: 1, handGrenadeActive: true }, target)).toBe(0);
    expect(sampleWindowCost({ origin: target.origin, health: 100, weaponState: 3, gunFrame: 1, handGrenadeActive: false }, target)).toBeGreaterThan(200_000);
    expect(sampleWindowCost({ origin: target.origin, health: 100, weaponState: 1, gunFrame: 0 }, target)).toBeGreaterThan(200_000);
    expect(sampleWindowCost({ origin: target.origin, health: 100, weaponState: 0, gunFrame: 16 }, target)).toBeGreaterThan(200_000);
    expect(sampleWindowCost({ origin: target.origin, health: 100, weaponState: 3, gunFrame: 11, handGrenadeActive: true }, { ...target, gunFrame: 11, handGrenadeViewModel: true })).toBe(0);
    expect(sampleWindowCost({ origin: target.origin, health: 100, weaponState: 3, gunFrame: 1, handGrenadeActive: true }, { ...target, gunFrame: 11, handGrenadeViewModel: true })).toBe(100_000);
    expect(sampleWindowCost({ origin: target.origin, health: 100, weaponState: 0, gunFrame: 16, handGrenadeActive: true }, { ...target, handGrenadePriming: false, gunFrame: 16, handGrenadeViewModel: true })).toBe(0);
  });

  it('retains discrete grenade frames at a snapshot boundary', () => {
    const first = { ...point(0, 0, false), handGrenadeViewModel: true, gunFrame: 0 };
    const next = { ...point(0.1, 10, false), handGrenadeViewModel: true, gunFrame: 16 };
    const result = demoAt([first, next], 0.1);
    expect(result.gunFrame).toBe(16);
    expect(result.handGrenadeViewModel).toBe(true);
    expect(result.origin.x).toBe(10);

    const otherWeapon = { ...point(0, 0, false), gunIndex: 194, gunFrame: 58 };
    expect(sampleWindowCost({ origin: otherWeapon.origin, health: 100, weaponState: 2, handGrenadeActive: false, gunFrame: 58, gunIndex: 194 }, { ...otherWeapon, health: 100 })).toBe(0);
    expect(sampleWindowCost({ origin: otherWeapon.origin, health: 100, gunFrame: 58, gunIndex: 197 }, { ...otherWeapon, health: 100 })).toBeGreaterThan(200_000);
    expect(sampleWindowCost({ origin: otherWeapon.origin, health: 100, gunFrame: 59, gunIndex: 194 }, { ...otherWeapon, health: 100 })).toBe(40_000);
  });

  it('penalizes a missing grenade and a missed blast separately from player error', () => {
    const target: DemoPoint = {
      ...point(0, 0, false, { x: 100, y: -200, z: 0 }),
      health: 34,
    };
    const matched = sampleWindowCost({ origin: { x: 0, y: 0, z: 0 }, health: 34, grenadeOrigin: { x: 100, y: -200, z: 0 } }, target);
    expect(matched).toBe(0);

    const missing = sampleWindowCost({ origin: { x: 0, y: 0, z: 0 }, health: 34 }, target);
    expect(missing).toBeGreaterThan(100_000);
    const displaced = sampleWindowCost({ origin: { x: 0, y: 0, z: 0 }, health: 34, grenadeOrigin: { x: 110, y: -200, z: 0 } }, target);
    expect(displaced).toBe(400);
    const wrongBlast = sampleWindowCost({ origin: { x: 0, y: 0, z: 0 }, health: 88, grenadeOrigin: { x: 100, y: -200, z: 0 } }, target);
    expect(wrongBlast).toBe(2_916_000);
  });

  it('penalizes an observed ground-state mismatch in the original-C reconstruction', () => {
    const target: DemoPoint = { ...point(0, 0, false), health: 100, onGround: true };
    expect(sampleWindowCost({ origin: target.origin, health: 100, onGround: false }, target)).toBe(1000);
    expect(sampleWindowCost({ origin: target.origin, health: 100, onGround: true }, target)).toBe(0);
    expect(sampleWindowCost({ origin: target.origin, health: 100 }, { ...target, onGround: undefined })).toBe(0);
  });
});

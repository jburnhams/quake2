import { describe, expect, it } from 'vitest';
import { findFutureWeaponSwitch, renderFrameForCOracle, seedGeneFromDemo, type FrameGene } from './c-demo-optimizer';
import type { DemoPoint } from './demoroute';

const gene: FrameGene = {
  fwd0: 100, fwd1: 100, side0: 0, side1: 0, upMode: 'none',
  jumpStart: 0, jumpEnd: 0, fireTick: -1, fireLen: 0,
};

function points(): DemoPoint[] {
  return Array.from({ length: 106 }, (_, frame) => ({
    time: frame / 10,
    origin: { x: frame * 2, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    pitch: 0,
    yaw: 0,
    gunIndex: frame >= 105 ? 194 : 197,
    gunFrame: frame >= 105 ? 0 : 23,
    onGround: true,
    ...(frame === 105 ? { weaponCmd: 'use super shotgun' } : {}),
  }));
}

describe('recorded weapon-switch lead frames', () => {
  it('finds the future model transition in server frames and moves its command without duplication', () => {
    const history = points();
    expect(findFutureWeaponSwitch(history, 100)).toEqual({ command: 'use super shotgun', leadFrames: 5 });
    const tickCounts = Array.from({ length: history.length }, () => 1);
    const starts = history.map((_, index) => index);
    const before = renderFrameForCOracle(100, gene, history, 8, tickCounts, starts, 0, 0);
    const early = renderFrameForCOracle(100, { ...gene, weaponSwitchLeadTicks: 5 }, history, 8, tickCounts, starts, 0, 0);
    expect(before[0]?.includes(' | use super shotgun')).toBe(false);
    expect(early).toHaveLength(1);
    expect(early[0]?.endsWith(' | use super shotgun')).toBe(true);
    expect(early[0]?.split(' | ')[0]).toBe(before[0]);
    const after = renderFrameForCOracle(101, { ...gene, weaponSwitchLeadTicks: 5 }, history, 8, tickCounts, starts, 0, 0);
    expect(after[0]?.includes(' | use super shotgun')).toBe(false);
  });

  it('preserves recorded view angles rather than buying a closer path with a yaw perturbation', () => {
    const point = { ...points()[0]!, pitch: 0, yaw: 25.75 };
    // Simulate a legacy or mutated candidate with an independent angle error.
    const biased = { ...gene, yawBias: 25 } as FrameGene;
    const commands = renderFrameForCOracle(0, biased, [point, { ...point, time: 0.1 }], 8, [1], [0], 10, -45.75);
    expect(commands).toEqual(['8 0 -10 71.5 0 100 0 0']);
    expect(commands[0].split(' ').slice(4)).toEqual(['0', '100', '0', '0']);
    const firingBiased = { ...gene, fireTick: 0, fireLen: 1, firePitchBias: 30 } as FrameGene;
    const firingCommands = renderFrameForCOracle(0, firingBiased, [point, { ...point, time: 0.1 }], 8, [1], [0], 10, -45.75);
    expect(firingCommands).toEqual(['8 1 -10 71.5 0 100 0 0']);

    const endpoint = { ...point, time: 0.1, pitch: 12.25, yaw: -35.25 };
    const boundary = renderFrameForCOracle(0, { ...gene, cameraAtEnd: true }, [point, endpoint], 8, [2], [0], 10, -45.75);
    const interpolated = renderFrameForCOracle(0, { ...gene, cameraAtEnd: false }, [point, endpoint], 8, [2], [0], 10, -45.75);
    expect(boundary).toEqual([
      '8 0 -10 71.5 0 100 0 0',
      '8 0 2.25 10.5 0 100 0 0',
    ]);
    const parts = interpolated[1]!.split(' ');
    expect(Number(parts[2])).toBeCloseTo(-9.02, 4);
    expect(Number(parts[3])).toBeCloseTo(66.62, 4);
    expect(Number(parts[0])).toBe(8);
    expect(Number(parts[1])).toBe(0);
    const nonCameraFields = (command: string) => [command.split(' ')[0], ...command.split(' ').slice(4)];
    expect(boundary.map(nonCameraFields)).toEqual(interpolated.map(nonCameraFields));

    const holding = renderFrameForCOracle(0, { ...gene, upMode: 'jump', jumpStart: 0, jumpEnd: 13 }, [point, endpoint], 8, [13], [0], 10, -45.75);
    expect(holding).toHaveLength(13);
    expect(holding.at(-1)?.split(' ').at(-1)).toBe('400');
    const released = renderFrameForCOracle(0, { ...gene, upMode: 'jump', jumpStart: 13, jumpEnd: 13 }, [point, endpoint], 8, [13], [0], 10, -45.75);
    expect(released.at(-1)?.split(' ').at(-1)).toBe('0');
  });

  it('offers a boundary hold only when the recorded endpoint has the jump-held flag', () => {
    const history = points();
    const held = seedGeneFromDemo([history[0]!, { ...history[1]!, jumpHeld: true }], 0, 13, history[0]!.origin);
    expect(held.upMode).toBe('jump');
    expect(held.jumpEnd).toBe(13);
    const released = seedGeneFromDemo(history, 0, 13, history[0]!.origin);
    expect(released.upMode).toBe('none');
    expect(released.jumpEnd).toBe(0);
  });
});

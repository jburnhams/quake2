// @vitest-environment node
// A player's own box: the movement keeps it.
import { describe, expect, it } from 'vitest';
import { runPmove, PmType, type PmoveState } from '@quake2ts/shared';
import { BEAST_BODIES, BODY_HULLS } from '../src/play/scene';

const still: PmoveState = {
  pmType: PmType.Normal, pmFlags: 0, pmTime: 0,
  origin: { x: 0, y: 0, z: 100 }, velocity: { x: 0, y: 0, z: 0 }, angles: { x: 0, y: 0, z: 0 }, viewAngles: { x: 0, y: 0, z: 0 },
  viewHeight: 22, waterlevel: 0, watertype: 0,
  cmd: { forwardmove: 0, sidemove: 0, upmove: 0, buttons: 0, angles: { x: 0, y: 0, z: 0 }, msec: 25 },
  delta_angles: { x: 0, y: 0, z: 0 }, gravity: 800, mins: { x: 0, y: 0, z: 0 }, maxs: { x: 0, y: 0, z: 0 },
};
const empty = {
  trace: (_s: unknown, end: { x: number; y: number; z: number }) => ({ fraction: 1, endpos: end, allsolid: false, startsolid: false }),
  pointcontents: () => 0,
};

describe('a player’s hull', () => {
  it('is the marine’s unless given one', () => {
    const next = runPmove(still, empty);
    expect(next.maxs).toEqual({ x: 16, y: 16, z: 32 });
    expect(next.viewHeight).toBe(22);
  });

  it.each(BEAST_BODIES)('%s moves with its own box', (body) => {
    const hull = BODY_HULLS[body]!;
    const next = runPmove({ ...still, hull }, empty);
    expect(next.mins).toEqual({ x: -hull.half, y: -hull.half, z: -24 });
    expect(next.maxs).toEqual({ x: hull.half, y: hull.half, z: hull.height - 24 });
    expect(next.viewHeight).toBe(hull.height - 34);
  });
});

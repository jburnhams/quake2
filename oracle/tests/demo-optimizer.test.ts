import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import { parseRouteTextToReplay } from '@quake2ts/shared';
import { formatRouteFile } from '../../scripts/demo-to-route';
import { optimizeDemoUsercmds, type OptimizeDemoOptions } from './demo-optimizer';
import { demoAt, recordDemoUsercmds } from './demoroute';

const bytes = readFileSync(resolve(__dirname, '../../pak.pak'));
const pak = PakArchive.fromArrayBuffer('pak.pak', Uint8Array.from(bytes).buffer);
const mapBytes = pak.readFile('maps/demo1.bsp');
const start = { x: 144, y: -336, z: 33 };
const still = { x: 0, y: 0, z: 0 };
const options = {
  id: 'synthetic-demo1', game: 'baseq2', protocol: 34, map: 'demo1', mapBytes,
  god: false, ruleset: 'v321', clFps: 125,
  points: [
    { time: 0, origin: start, velocity: still, pitch: 0, yaw: 0 },
    { time: 0.36, origin: { ...start, y: start.y + 240 }, velocity: still, pitch: 0, yaw: 0 },
  ],
} satisfies OptimizeDemoOptions;

function replayErrors(lines: readonly string[], startPose: string, sampleTicks: number[]): number[] {
  const replay = parseRouteTextToReplay(formatRouteFile({
    ...options, start: startPose, lines, medianError: 0, maxError: 0,
  }, 'synthetic', false));
  const host = new LocalHost({
    readFile: (path) => path === 'maps/demo1.bsp' ? mapBytes : undefined,
    ruleset: options.ruleset,
    seed: 5489,
  });
  host.loadMap('demo1');
  try {
    const player = host.player!;
    const pose = replay.metadata.start!;
    player.origin = { ...pose.origin };
    player.old_origin = { ...pose.origin };
    player.angles = { x: 0, y: pose.yaw, z: 0 };
    host.map.world.link(player);
    const errors: number[] = [];
    let elapsedMs = 0;
    for (const { cmd, commands, serverFrame } of replay.frames) {
      for (const command of commands ?? []) host.command(command);
      host.stepClientCmd(cmd);
      elapsedMs += cmd.msec;
      if (sampleTicks.includes(serverFrame + 1)) {
        const { x, y, z } = demoAt(options.points, elapsedMs / 1000).origin;
        errors.push(Math.hypot(player.origin.x - x, player.origin.y - y, player.origin.z - z));
      }
    }
    return errors;
  } finally {
    host.map.game.shutdown();
  }
}

describe('demo usercmd optimization', () => {
  it('reports the final error even for a route shorter than the first sampling interval', () => {
    const route = optimizeDemoUsercmds({ ...options, maxTicks: 3 });
    const [error] = replayErrors(route.lines, route.start, [3]);
    expect(route.lines).toHaveLength(3);
    expect(route.windowsOptimized).toBe(0);
    expect(route).toMatchObject({ ruleset: 'v321', tickMs: 8 });
    expect(error).toBeGreaterThan(0);
    expect(route.medianError).toBeCloseTo(error, 5);
    expect(route.maxError).toBeCloseTo(error, 5);
  });

  it('reports error samples from the final route after searching a movement window', () => {
    const opts = {
      ...options, maxTicks: 40, iterations: 6, maxWindows: 1, windowSec: 0.32,
    };
    const route = optimizeDemoUsercmds(opts);

    expect(route.lines).toHaveLength(40);
    expect(route.windowsOptimized).toBe(1);
    expect(optimizeDemoUsercmds(opts)).toEqual(route);
    const errors = replayErrors(route.lines, route.start, [13, 26, 39, 40]).sort((a, b) => a - b);
    expect(errors).toHaveLength(4);
    expect(errors[2]).toBeLessThan(errors[3]!);
    expect(route.medianError).toBeCloseTo(errors[2]!, 5);
    expect(route.maxError).toBeCloseTo(errors[3]!, 5);
  });

  it.each([
    { firing: false, mode: 'fast' },
    { firing: true, mode: 'fire' },
  ])('reports a $mode search when firing=$firing near a barrel', ({ firing, mode }) => {
    // The demo1 barrel at (184, -24) is near this window from the spawn toward positive Y.
    const progress = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const route = optimizeDemoUsercmds({
        ...options,
        points: options.points.map((point) => ({ ...point, firing })),
        maxTicks: 16, iterations: 2, maxWindows: 1, verbose: true,
      });

      expect(route.windowsOptimized).toBe(1);
      expect(progress).toHaveBeenCalledTimes(1);
      expect(progress).toHaveBeenCalledWith(expect.stringContaining(`(${mode}, 2 iters,`));
    } finally {
      progress.mockRestore();
    }
  });

  it('keeps classic rules and nondefault timing when recording without optimization', () => {
    const route = recordDemoUsercmds({ ...options, maxTicks: 3 });
    expect(route).toMatchObject({ tickMs: 8, ruleset: 'v321' });
    expect(route.lines).toHaveLength(3);
    expect(route.lines.every((line) => line.startsWith('8 '))).toBe(true);
  });
});

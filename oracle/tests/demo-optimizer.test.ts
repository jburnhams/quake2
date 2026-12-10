import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import { optimizeDemoUsercmds } from './demo-optimizer';
import type { DemoPoint } from './demoroute';
import { routeCommand, routeCommands } from './route';

const mapBytes = PakArchive.fromArrayBuffer(
  'pak.pak',
  Uint8Array.from(readFileSync(resolve(__dirname, '../../pak.pak'))).buffer,
).readFile('maps/demo1.bsp');

function createHost() {
  const host = new LocalHost({
    readFile: (path) => path === 'maps/demo1.bsp' ? mapBytes : undefined,
    seed: 5489,
    ruleset: 'v321',
  });
  host.loadMap('demo1');
  return host;
}

// Generate a straight northbound trajectory at the demo's 10 Hz sample rate.
function fixture(speed: number, count: number) {
  const host = createHost();
  const { x, y, z } = host.player!.origin;
  host.map.game.shutdown();
  const points: DemoPoint[] = Array.from({ length: count }, (_, frame) => ({
    time: frame / 10,
    origin: { x: Math.round(x), y: Math.round(y) + speed * frame / 10, z: Math.round(z) },
    velocity: { x: 0, y: speed, z: 0 },
    yaw: 90,
    pitch: 0,
  }));
  return { id: 'demo1-test', game: 'baseq2', map: 'demo1', protocol: 34, mapBytes, points, clFps: 125, ruleset: 'v321' } as const;
}

function measureReplay(lines: readonly string[], start: DemoPoint['origin'], speed: number, sampleTicks: readonly number[]) {
  const host = createHost();
  try {
    const player = host.player!;
    player.origin = { ...start };
    player.old_origin = { ...start };
    player.angles = { x: 0, y: 90, z: 0 };
    host.map.world.link(player);
    const errors: number[] = [];
    const costs: number[] = [];
    lines.forEach((line, tick) => {
      for (const command of routeCommands(line)) host.command(command);
      host.stepClientCmd(routeCommand(line, tick));
      if (sampleTicks.includes(tick + 1)) {
        const { x, y, z } = player.origin;
        const horizontal = Math.hypot(x - start.x, y - (start.y + speed * (tick + 1) * 0.008));
        const vertical = z - start.z;
        errors.push(Math.hypot(horizontal, vertical));
        costs.push(horizontal ** 2 + 4 * vertical ** 2);
      }
    });
    return {
      errors: errors.sort((a, b) => a - b),
      cost: costs.reduce((sum, cost) => sum + cost, 0) / costs.length + 2 * costs.at(-1)!,
    };
  } finally {
    host.map.game.shutdown();
  }
}

describe('speedrun demo optimizer', () => {
  it('reports the final error for a route shorter than one sample interval', () => {
    const opts = fixture(200, 2);
    const route = optimizeDemoUsercmds({ ...opts, maxTicks: 2, god: false });
    expect(route).toMatchObject({ tickMs: 8, ruleset: 'v321', windowsOptimized: 0 });
    expect(route.lines.map((line, i) => routeCommand(line, i).msec)).toEqual([8, 8]);

    const { errors: [endError] } = measureReplay(route.lines, opts.points[0]!.origin, 200, [2]);
    expect(endError).toBeGreaterThan(0);
    expect(route.medianError).toBeCloseTo(endError!, 5);
    expect(route.maxError).toBeCloseTo(endError!, 5);
  });

  it('adopts a deterministic improvement that holds up when replayed on a clean host', () => {
    const speed = 100;
    const opts = {
      ...fixture(speed, 6), maxTicks: 32, windowSec: 0.256,
      maxWindows: 1, iterations: 12, triggerError: 1, god: false,
    };
    const baseline = optimizeDemoUsercmds({ ...opts, iterations: 0 });
    const route = optimizeDemoUsercmds(opts);
    expect(route.windowsOptimized).toBe(1);
    expect(route.lines).toHaveLength(32);
    expect(optimizeDemoUsercmds(opts)).toEqual(route);

    // Two regular samples and a final partial sample. Verify the improvement from
    // emitted commands, independently of the optimizer's in-memory trials.
    const start = opts.points[0]!.origin;
    const sampleTicks = [13, 26, 32];
    const before = measureReplay(baseline.lines, start, speed, sampleTicks);
    const after = measureReplay(route.lines, start, speed, sampleTicks);
    expect(after.cost).toBeLessThan(before.cost * 0.9);
    expect(route.medianError).toBeCloseTo(after.errors[1]!, 5);
    expect(route.maxError).toBeCloseTo(after.errors[2]!, 5);
  });

  it.each([
    { firing: false, mode: 'fast' },
    { firing: true, mode: 'fire' },
  ])('uses $mode rollouts near a barrel with firing=$firing', ({ firing, mode }) => {
    const host = createHost();
    const barrel = host.map.game.entities.findByClassname('misc_explobox')[0]!;
    const origin = { ...barrel.origin, x: barrel.origin.x - 64 };
    host.map.game.shutdown();

    // A rise out of reach in this short window triggers optimization regardless of firing.
    const points: DemoPoint[] = [0, 0.1, 0.2].map((time, frame) => ({
      time, origin: { ...origin, z: origin.z + frame * 64 },
      velocity: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, firing,
    }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const route = optimizeDemoUsercmds({
        ...fixture(0, 2), points, maxTicks: 16, windowSec: 0.128,
        maxWindows: 1, iterations: 2, verbose: true,
      });
      expect(route.windowsOptimized).toBe(1);
      expect(route.lines).toHaveLength(16);
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`(${mode}, 2 iters,`));
    } finally {
      log.mockRestore();
    }
  });

});

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { CinematicDirector, createBspWorldQuery } from '@quake2ts/engine';
import { PakArchive, parseBsp } from '@quake2ts/formats';
import { decodeDm2Base64, deserializeReplay } from '@quake2ts/shared';
import { collisionModelFromBsp } from '@quake2ts/shared/bsp/fromBsp';
import { createDemoCinematicSource } from '../src/labs/demo/cinematic';
import { readDemo, type DemoTimeline } from '../src/labs/demo/timeline';
import { resolveDemoMapPath } from '../src/labs/demo/WatchScreen';

const FULL_PAK = resolve(import.meta.dirname, '../../../.paks/baseq2/pak0.pak');
const REPLAYS_DIR = resolve(import.meta.dirname, '../public/replays');

const open = (bytes: Buffer) =>
  PakArchive.fromArrayBuffer(
    'pak',
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
const file = (pak: PakArchive, name: string) => {
  const data = pak.readFile(name);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
};

const SPEEDRUNS = [
  { id: 'trial-q2dq2-demo1', file: 'trial-q2dq2-demo1.q2rep.json', fallbackMap: 'maps/demo1.bsp' },
  { id: 'trial-q2dq2-demo2', file: 'trial-q2dq2-demo2.q2rep.json', fallbackMap: 'maps/demo2.bsp' },
  { id: 'trial-q2dq2-demo3', file: 'trial-q2dq2-demo3.q2rep.json', fallbackMap: 'maps/demo3.bsp' },
] as const;

function evaluateDemo(demo: DemoTimeline, world: ReturnType<typeof createBspWorldQuery>) {
  const source = createDemoCinematicSource(demo);
  const director = new CinematicDirector(source, world, { includeDebug: true });

  let samples = 0;
  let visibleCount = 0;
  let minDist = Infinity;
  let maxDist = 0;
  let sumDist = 0;
  const shots = new Set<number>();
  const kinds = new Map<string, number>();

  const t0 = performance.now();
  // Sample at 10 Hz (including mid-keyframe interpolation!) to catch any wall-clipping between keyframes.
  for (let t = 0; t <= demo.duration; t += 0.1) {
    const pose = director.poseAt(t);
    const frame = source.sampleFrame(t);
    const playerCenter = {
      x: frame.playerOrigin.x,
      y: frame.playerOrigin.y,
      z: frame.playerOrigin.z + 18,
    };
    const dist = Math.hypot(
      pose.origin.x - playerCenter.x,
      pose.origin.y - playerCenter.y,
      pose.origin.z - playerCenter.z,
    );
    minDist = Math.min(minDist, dist);
    maxDist = Math.max(maxDist, dist);
    sumDist += dist;
    if (world.hasLineOfSight(pose.origin, playerCenter) || world.hasLineOfSight(pose.origin, frame.playerEye)) {
      visibleCount++;
    }
    shots.add(pose.shotId);
    kinds.set(pose.kind, (kinds.get(pose.kind) ?? 0) + 1);
    samples++;
  }
  const elapsedMs = performance.now() - t0;
  const visibilityRatio = visibleCount / samples;
  const avgDist = sumDist / samples;
  const avgShotSeconds = demo.duration / Math.max(1, shots.size);

  return { samples, visibilityRatio, avgDist, minDist, maxDist, shots: shots.size, avgShotSeconds, elapsedMs, kinds };
}

describe.skipIf(!existsSync(FULL_PAK))('cinematic director on real recordings & speedruns', () => {
  let pak: PakArchive;
  const worldCache = new Map<string, ReturnType<typeof createBspWorldQuery>>();

  const worldFor = (mapPath: string) => {
    let w = worldCache.get(mapPath);
    if (!w) {
      w = createBspWorldQuery(collisionModelFromBsp(parseBsp(file(pak, mapPath))));
      worldCache.set(mapPath, w);
    }
    return w;
  };

  beforeAll(() => {
    pak = open(readFileSync(FULL_PAK));
  });

  it('maintains high player visibility on q2demo1.dm2 (attract demo)', () => {
    const demo = readDemo(file(pak, 'demos/q2demo1.dm2'));
    const stats = evaluateDemo(demo, worldFor(demo.mapName));
    expect(stats.visibilityRatio).toBeGreaterThan(0.98);
    expect(stats.maxDist).toBeLessThan(750);
    expect(stats.shots).toBeGreaterThanOrEqual(2);
    expect(stats.elapsedMs).toBeLessThan(2000);
  });

  for (const run of SPEEDRUNS) {
    it(`maintains high player visibility on speedrun ${run.id}`, () => {
      const replayPath = resolve(REPLAYS_DIR, run.file);
      const replay = deserializeReplay(readFileSync(replayPath, 'utf8'));
      expect(replay.dm2).toBeDefined();
      const bytes = decodeDm2Base64(replay.dm2!);
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const demo = readDemo(buf);
      const mapPath = resolveDemoMapPath(demo.mapName, run.fallbackMap, (p) => pak.entries.has(p.toLowerCase()));
      expect(mapPath).not.toBeNull();

      const stats = evaluateDemo(demo, worldFor(mapPath!));
      expect(stats.visibilityRatio).toBeGreaterThan(0.98);
      expect(stats.maxDist).toBeLessThan(750);
      expect(stats.shots).toBeGreaterThanOrEqual(1);
      expect(stats.elapsedMs).toBeLessThan(2000);
    });
  }
});

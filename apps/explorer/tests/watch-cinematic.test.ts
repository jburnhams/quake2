import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CinematicDirector,
  DEFAULT_CINEMATIC_CONFIG,
  createBspWorldQuery,
  projectToNdc,
  type CinematicWorldQuery,
} from '@quake2ts/engine';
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

const openWorld: CinematicWorldQuery = {
  traceFraction: () => 1,
  hasLineOfSight: () => true,
  inPVS: () => true,
};

function readReplayDemo(replayFile: string): DemoTimeline {
  const replay = deserializeReplay(readFileSync(resolve(REPLAYS_DIR, replayFile), 'utf8'));
  expect(replay.dm2).toBeDefined();
  const bytes = decodeDm2Base64(replay.dm2!);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return readDemo(buf);
}

function evaluateDemo(demo: DemoTimeline, world: CinematicWorldQuery) {
  const source = createDemoCinematicSource(demo);
  const director = new CinematicDirector(source, world, { includeDebug: true });

  let samples = 0;
  let visibleCount = 0;
  let framedCount = 0;
  let maxDist = 0;
  const shots = new Set<number>();

  // Sample at 10 Hz (including mid-keyframe interpolation) to catch wall-clipping between keyframes.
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
    maxDist = Math.max(maxDist, dist);
    if (world.hasLineOfSight(pose.origin, playerCenter) || world.hasLineOfSight(pose.origin, frame.playerEye)) {
      visibleCount++;
    }
    const ndc = projectToNdc(
      pose.origin,
      pose.yaw,
      pose.pitch,
      DEFAULT_CINEMATIC_CONFIG.fovDegrees,
      DEFAULT_CINEMATIC_CONFIG.aspectRatio,
      playerCenter,
    );
    if (ndc && Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1) {
      framedCount++;
    }
    shots.add(pose.shotId);
    samples++;
  }

  return {
    samples,
    visibilityRatio: visibleCount / samples,
    framedRatio: framedCount / samples,
    maxDist,
    shots: shots.size,
  };
}

// Always runs in CI using committed speedrun replays (no local PAK required).
describe('cinematic director on committed speedrun replays (open-world)', () => {
  for (const run of SPEEDRUNS) {
    it(`tracks and frames player smoothly across ${run.id}`, () => {
      const demo = readReplayDemo(run.file);
      const stats = evaluateDemo(demo, openWorld);
      expect(stats.samples).toBeGreaterThan(50);
      expect(stats.framedRatio).toBeGreaterThan(0.95);
      expect(stats.maxDist).toBeLessThan(750);
      expect(stats.shots).toBeGreaterThanOrEqual(1);
    });
  }
});

// Full BSP collision + PVS verification when the local demo PAK is present.
describe.skipIf(!existsSync(FULL_PAK))('cinematic director on real BSPs (PAK)', () => {
  let pak: PakArchive;
  const worldCache = new Map<string, CinematicWorldQuery>();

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
  });

  for (const run of SPEEDRUNS) {
    it(`maintains high player visibility on speedrun ${run.id} with BSP collision`, () => {
      const demo = readReplayDemo(run.file);
      const mapPath = resolveDemoMapPath(demo.mapName, run.fallbackMap, (p) => pak.entries.has(p.toLowerCase()));
      expect(mapPath).not.toBeNull();

      const stats = evaluateDemo(demo, worldFor(mapPath!));
      expect(stats.visibilityRatio).toBeGreaterThan(0.98);
      expect(stats.maxDist).toBeLessThan(750);
      expect(stats.shots).toBeGreaterThanOrEqual(1);
    });
  }
});

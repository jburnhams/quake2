/**
 * Individual subsystem performance parity tests:
 * isolates each hot path so regressions in collision, pmove, spatial queries, asset loading, or
 * scene building are pinpointed immediately rather than hidden in end-to-end frame totals.
 *
 * Runs against demo1 (pak.pak) in CI and additionally against retail ware1 when Q2_GAMEDIR is present.
 * Set ORACLE_PERF_REPORT=1 to print per-subsystem timings; ORACLE_PERF_STRICT=1 for tight local gates.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PakArchive, collisionModelFromBsp, parseBsp } from '@quake2ts/engine';
import { CONTENTS_SOLID, MASK_PLAYERSOLID, pointContents, runPmove, traceBox, type PmoveState } from '@quake2ts/shared';
import { LocalHost } from '@quake2ts/server';
import { PlayScene } from '../../apps/explorer/src/play/scene';
import { PAK_PATH, retailPakPath } from './oracle';

const STRICT = process.env.ORACLE_PERF_STRICT === '1';
const REPORT = process.env.ORACLE_PERF_REPORT === '1';

const ZERO = { x: 0, y: 0, z: 0 };
const PMINS = { x: -16, y: -16, z: -24 };
const PMAXS = { x: 16, y: 16, z: 32 };

function makeRays(mins: { x: number; y: number; z: number }, maxs: { x: number; y: number; z: number }, count: number) {
  let seed = 0x51a7c0de;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const range = (a: number, b: number) => a + rand() * (b - a);
  const rays: { start: { x: number; y: number; z: number }; end: { x: number; y: number; z: number } }[] = [];
  for (let i = 0; i < count; i++) {
    const sx = range(mins.x, maxs.x);
    const sy = range(mins.y, maxs.y);
    const sz = range(mins.z, maxs.z);
    rays.push({
      start: { x: sx, y: sy, z: sz },
      end: { x: sx + range(-512, 512), y: sy + range(-512, 512), z: sz + range(-256, 256) },
    });
  }
  return rays;
}

function logMetric(label: string, text: string) {
  if (REPORT) console.log(`[perf] ${label}: ${text}`);
}

function runSubsystemSuite(label: string, pakPath: string, map: string) {
  const buf = readFileSync(pakPath);
  const pak = PakArchive.fromArrayBuffer(label, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const mapPath = `maps/${map}.bsp`;
  const bspBytes = pak.readFile(mapPath);
  const bspBuf = bspBytes.buffer.slice(bspBytes.byteOffset, bspBytes.byteOffset + bspBytes.byteLength);

  describe(`subsystem performance (${label}: ${map})`, () => {
    it('parses BSP and builds collision model within budget', () => {
      // Warmup once
      collisionModelFromBsp(parseBsp(bspBuf));
      const t0 = performance.now();
      const bsp = parseBsp(bspBuf);
      const parseMs = performance.now() - t0;
      const t1 = performance.now();
      collisionModelFromBsp(bsp);
      const cmMs = performance.now() - t1;
      logMetric(`${map}/load`, `parseBsp=${parseMs.toFixed(2)}ms collisionModel=${cmMs.toFixed(2)}ms`);
      expect(parseMs).toBeLessThan(STRICT ? 80 : 250);
      expect(cmMs).toBeLessThan(STRICT ? 30 : 100);
    });

    it('runs traceBox (rays and player-box sweeps) within µs/trace budget', () => {
      const cm = collisionModelFromBsp(parseBsp(bspBuf));
      const w = cm.bmodels[0];
      const rays = makeRays(w.mins, w.maxs, 5000);
      for (let i = 0; i < 500; i++) {
        traceBox({ model: cm, start: rays[i]!.start, end: rays[i]!.end, mins: PMINS, maxs: PMAXS, headnode: 0, contentMask: CONTENTS_SOLID });
      }

      const tRay0 = performance.now();
      for (let i = 0; i < rays.length; i++) {
        traceBox({ model: cm, start: rays[i]!.start, end: rays[i]!.end, mins: ZERO, maxs: ZERO, headnode: 0, contentMask: CONTENTS_SOLID });
      }
      const rayUs = ((performance.now() - tRay0) * 1000) / rays.length;

      const tBox0 = performance.now();
      for (let i = 0; i < rays.length; i++) {
        traceBox({ model: cm, start: rays[i]!.start, end: rays[i]!.end, mins: PMINS, maxs: PMAXS, headnode: 0, contentMask: CONTENTS_SOLID });
      }
      const boxUs = ((performance.now() - tBox0) * 1000) / rays.length;

      logMetric(`${map}/traceBox`, `ray=${rayUs.toFixed(2)}µs/trace box=${boxUs.toFixed(2)}µs/trace`);
      expect(rayUs).toBeLessThan(STRICT ? 8 : 25);
      expect(boxUs).toBeLessThan(STRICT ? 8 : 25);
    });

    it('runs pointContents within ns/query budget', () => {
      const cm = collisionModelFromBsp(parseBsp(bspBuf));
      const w = cm.bmodels[0];
      const rays = makeRays(w.mins, w.maxs, 5000);
      for (let i = 0; i < 1000; i++) pointContents(rays[i]!.start, cm, 0);

      const N = 25000;
      const t0 = performance.now();
      let acc = 0;
      for (let i = 0; i < N; i++) {
        acc |= pointContents(rays[i % rays.length]!.start, cm, 0);
      }
      const nsPerCall = ((performance.now() - t0) * 1_000_000) / N;
      expect(acc).toBeGreaterThanOrEqual(0);
      logMetric(`${map}/pointContents`, `${nsPerCall.toFixed(1)}ns/call`);
      expect(nsPerCall).toBeLessThan(STRICT ? 600 : 2500);
    });

    it('runs player movement (runPmove) within µs/frame budget', () => {
      const bsp = parseBsp(bspBuf);
      const cm = collisionModelFromBsp(bsp);
      const startEnt = bsp.entities.entities.find((e) => e.classname === 'info_player_start');
      const [ox, oy, oz] = (startEnt?.properties.origin ?? '0 0 0').split(/\s+/).map(Number);
      let state: PmoveState = {
        pmType: 0,
        origin: { x: ox ?? 0, y: oy ?? 0, z: (oz ?? 0) + 9 },
        velocity: { x: 0, y: 0, z: 0 },
        pmFlags: 0,
        pmTime: 0,
        gravity: 800,
        deltaAngles: { x: 0, y: 0, z: 0 },
        viewAngles: { x: 0, y: 0, z: 0 },
        viewHeight: 22,
        mins: PMINS,
        maxs: PMAXS,
        groundEntity: null,
        waterLevel: 0,
        waterType: 0,
        touchIndices: [],
        cmd: { msec: 25, buttons: 0, angles: { x: 0, y: 0, z: 0 }, forwardmove: 0, sidemove: 0, upmove: 0 },
      };
      const imports = {
        trace: (
          start: { x: number; y: number; z: number },
          end: { x: number; y: number; z: number },
          mins?: { x: number; y: number; z: number },
          maxs?: { x: number; y: number; z: number },
          mask?: number,
        ) => traceBox({ model: cm, start, end, mins: mins ?? PMINS, maxs: maxs ?? PMAXS, headnode: 0, contentMask: mask ?? MASK_PLAYERSOLID }),
        pointcontents: (p: { x: number; y: number; z: number }) => pointContents(p, cm, 0),
      };

      const stepPmove = (i: number) => {
        state = runPmove(
          {
            ...state,
            cmd: {
              msec: 25,
              buttons: i % 20 === 0 ? 8 : 0,
              angles: { x: 0, y: (i * 5) % 360, z: 0 },
              forwardmove: 400,
              sidemove: i % 10 < 5 ? 200 : -200,
              upmove: 0,
            },
          },
          imports,
        );
      };

      for (let i = 0; i < 100; i++) stepPmove(i);
      const N = 1000;
      const t0 = performance.now();
      for (let i = 0; i < N; i++) stepPmove(100 + i);
      const usPerFrame = ((performance.now() - t0) * 1000) / N;
      logMetric(`${map}/runPmove`, `${usPerFrame.toFixed(2)}µs/frame`);
      expect(usPerFrame).toBeLessThan(STRICT ? 50 : 150);
    });

    it('runs World.trace and World.areaEdictIndices within µs budget', () => {
      const host = new LocalHost({ readFile: (p) => (p === mapPath ? bspBytes : undefined) });
      host.loadMap(map);
      const world = host.map.world;
      const w = host.map.model.bmodels[0];
      const rays = makeRays(w.mins, w.maxs, 2000);

      for (let i = 0; i < 500; i++) world.trace(rays[i]!.start, PMINS, PMAXS, rays[i]!.end, null, CONTENTS_SOLID);

      const tTrace0 = performance.now();
      for (let i = 0; i < rays.length; i++) {
        world.trace(rays[i]!.start, PMINS, PMAXS, rays[i]!.end, null, CONTENTS_SOLID);
      }
      const traceUs = ((performance.now() - tTrace0) * 1000) / rays.length;

      const tArea0 = performance.now();
      const AREA_N = 10000;
      for (let i = 0; i < AREA_N; i++) {
        const r = rays[i % rays.length]!;
        world.areaEdictIndices(
          { x: r.start.x - 64, y: r.start.y - 64, z: r.start.z - 64 },
          { x: r.start.x + 64, y: r.start.y + 64, z: r.start.z + 64 },
        );
      }
      const areaUs = ((performance.now() - tArea0) * 1000) / AREA_N;

      host.map.game.shutdown();
      logMetric(`${map}/World`, `trace=${traceUs.toFixed(2)}µs/trace areaEdictIndices=${areaUs.toFixed(2)}µs/query`);
      expect(traceUs).toBeLessThan(STRICT ? 25 : 60);
      expect(areaUs).toBeLessThan(STRICT ? 5 : 15);
    });

    it('runs PlayScene.build within ms/frame budget', () => {
      const host = new LocalHost({ readFile: (p) => (p === mapPath ? bspBytes : undefined) });
      host.loadMap(map);
      const scene = new PlayScene(host);
      let yaw = host.player?.angles.y ?? 0;

      for (let i = 0; i < 20; i++) {
        host.frame({ angles: { x: 0, y: yaw, z: 0 }, forwardmove: 400, sidemove: 0, upmove: 0, buttons: 1 });
        scene.build(host.timeSeconds, 0.025, host.timeSeconds * 1000, { pitch: 0, yaw });
      }

      const times: number[] = [];
      for (let i = 0; i < 200; i++) {
        yaw = (yaw + 3) % 360;
        host.frame({ angles: { x: 0, y: yaw, z: 0 }, forwardmove: 400, sidemove: 0, upmove: 0, buttons: i % 5 === 0 ? 1 : 0 });
        const t0 = performance.now();
        scene.build(host.timeSeconds, 0.025, host.timeSeconds * 1000, { pitch: 0, yaw });
        times.push(performance.now() - t0);
      }

      host.map.game.shutdown();
      const sorted = [...times].sort((a, b) => a - b);
      const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
      const p99Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] ?? 0;
      logMetric(`${map}/PlayScene`, `avg=${avgMs.toFixed(2)}ms p99=${p99Ms.toFixed(2)}ms`);
      expect(avgMs).toBeLessThan(STRICT ? 2 : 5);
      expect(p99Ms).toBeLessThan(STRICT ? 5 : 15);
    });
  });
}

runSubsystemSuite('demo', PAK_PATH, 'demo1');

const retailBasePak = retailPakPath('baseq2', 'pak0.pak');
if (existsSync(retailBasePak)) {
  runSubsystemSuite('retail', retailBasePak, 'ware1');
}

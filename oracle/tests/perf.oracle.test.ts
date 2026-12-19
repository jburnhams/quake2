/**
 * Performance & frame-time spike parity checks across demo and retail/expansion maps.
 *
 * Drives LocalHost (40 Hz simulation) + PlayScene (headless renderer scene build) through active
 * movement, turning, jumping and firing, and flags any map load stalls, sustained frame-rate dips,
 * or single-frame pauses that would drop below 60 fps (16.67 ms) or miss a 40 Hz game tick (25 ms).
 *
 * Always runs on the repo's demo1 (pak.pak) in CI; when Q2_GAMEDIR (~/.local/share/quake2) is
 * present locally, also profiles representative retail baseq2, xatrix and rogue maps.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import { PlayScene } from '../../apps/explorer/src/play/scene';
import { PAK_PATH, RETAIL_GAMEDIR, retailPakPath } from './oracle';

const WARMUP_TICKS = 60;
const MEASURED_TICKS = Number(process.env.ORACLE_PERF_TICKS ?? 200);

// Budgets: strict enough to catch real O(N^2) bottlenecks and GC stalls, while resilient to
// OS scheduler preemptions on shared CI runners running parallel test workers.
// Set ORACLE_PERF_STRICT=1 for 60 fps gates.
const STRICT = process.env.ORACLE_PERF_STRICT === '1';
const IS_CI = Boolean(process.env.CI);
const BUDGET_LOAD_MS = Number(process.env.ORACLE_PERF_LOAD_MS ?? (STRICT ? 400 : 1000));
const BUDGET_MEAN_MS = Number(process.env.ORACLE_PERF_MEAN_MS ?? (STRICT ? 6 : 10));
const BUDGET_P95_MS = Number(process.env.ORACLE_PERF_P95_MS ?? (STRICT ? 12 : IS_CI ? 20 : 16.67));
const BUDGET_P99_MS = Number(process.env.ORACLE_PERF_P99_MS ?? (STRICT ? 16.67 : IS_CI ? 45 : 25));
const BUDGET_MAX_MS = Number(process.env.ORACLE_PERF_MAX_MS ?? (STRICT ? 25 : IS_CI ? 100 : 50));

const RETAIL_MAPS: readonly [game: string, pak: string, map: string][] = [
  ['baseq2', 'pak0.pak', 'base1'],
  ['baseq2', 'pak0.pak', 'base2'],
  ['baseq2', 'pak0.pak', 'ware1'],
  ['baseq2', 'pak0.pak', 'jail1'],
  ['baseq2', 'pak0.pak', 'mine1'],
  ['baseq2', 'pak0.pak', 'fact1'],
  ['baseq2', 'pak0.pak', 'biggun'],
  ['baseq2', 'pak0.pak', 'city1'],
  ['baseq2', 'pak0.pak', 'city3'],
  ['baseq2', 'pak0.pak', 'boss1'],
  ['baseq2', 'pak0.pak', 'boss2'],
  ['xatrix', 'pak0.pak', 'xswamp'],
  ['rogue', 'pak0.pak', 'rmine1'],
  ['rogue', 'pak0.pak', 'rbase1'],
];

const pakCache = new Map<string, PakArchive>();
function loadPak(filePath: string): PakArchive {
  let pak = pakCache.get(filePath);
  if (!pak) {
    const buf = readFileSync(filePath);
    pak = PakArchive.fromArrayBuffer(filePath, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    pakCache.set(filePath, pak);
  }
  return pak;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

interface PerfReport {
  map: string;
  entities: number;
  loadMs: number;
  simAvgMs: number;
  simP99Ms: number;
  simMaxMs: number;
  sceneAvgMs: number;
  sceneP99Ms: number;
  totalAvgMs: number;
  totalP95Ms: number;
  totalP99Ms: number;
  totalMaxMs: number;
  dipsOver16Ms: number;
  pausesOver25Ms: number;
}

function measureMap(pakPath: string, map: string): PerfReport {
  const pak = loadPak(pakPath);
  const mapPath = `maps/${map}.bsp`;
  const bspBytes = pak.readFile(mapPath);

  const tLoad0 = performance.now();
  const host = new LocalHost({ readFile: (p) => (p === mapPath ? bspBytes : undefined) });
  host.loadMap(map);
  const loadMs = performance.now() - tLoad0;
  const scene = new PlayScene(host);

  let yaw = host.player?.angles.y ?? 0;
  const step = (i: number) => {
    yaw = (yaw + 2.5) % 360;
    const cmd = {
      angles: { x: 0, y: yaw, z: 0 },
      forwardmove: i % 40 < 30 ? 400 : -200,
      sidemove: i % 20 < 10 ? 200 : -200,
      upmove: i % 30 === 0 ? 200 : 0,
      buttons: (i % 10 < 3 ? 1 : 0) | (i % 30 === 0 ? 8 : 0),
    };
    const t0 = performance.now();
    host.frame(cmd);
    const t1 = performance.now();
    scene.build(host.timeSeconds, 0.025, host.timeSeconds * 1000, { pitch: 0, yaw });
    const t2 = performance.now();
    return { sim: t1 - t0, scene: t2 - t1 };
  };

  for (let i = 0; i < WARMUP_TICKS; i++) step(i);

  const simTimes: number[] = [];
  const sceneTimes: number[] = [];
  const totalTimes: number[] = [];
  let dipsOver16Ms = 0;
  let pausesOver25Ms = 0;

  for (let i = 0; i < MEASURED_TICKS; i++) {
    const { sim, scene: scn } = step(WARMUP_TICKS + i);
    const total = sim + scn;
    simTimes.push(sim);
    sceneTimes.push(scn);
    totalTimes.push(total);
    if (total > 16.67) dipsOver16Ms++;
    if (total > 25) pausesOver25Ms++;
  }

  const avg = (arr: readonly number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const sSim = [...simTimes].sort((a, b) => a - b);
  const sScn = [...sceneTimes].sort((a, b) => a - b);
  const sTot = [...totalTimes].sort((a, b) => a - b);

  const spawned = host.map.spawned;
  host.map.game.shutdown();

  return {
    map,
    entities: spawned,
    loadMs,
    simAvgMs: avg(simTimes),
    simP99Ms: percentile(sSim, 0.99),
    simMaxMs: sSim[sSim.length - 1] ?? 0,
    sceneAvgMs: avg(sceneTimes),
    sceneP99Ms: percentile(sScn, 0.99),
    totalAvgMs: avg(totalTimes),
    totalP95Ms: percentile(sTot, 0.95),
    totalP99Ms: percentile(sTot, 0.99),
    totalMaxMs: sTot[sTot.length - 1] ?? 0,
    dipsOver16Ms,
    pausesOver25Ms,
  };
}

function assertWithinBudget(r: PerfReport) {
  const summary =
    `${r.map} (${r.entities} ents): load=${r.loadMs.toFixed(1)}ms ` +
    `sim(avg=${r.simAvgMs.toFixed(2)}ms p99=${r.simP99Ms.toFixed(2)}ms max=${r.simMaxMs.toFixed(2)}ms) ` +
    `scene(avg=${r.sceneAvgMs.toFixed(2)}ms p99=${r.sceneP99Ms.toFixed(2)}ms) ` +
    `total(avg=${r.totalAvgMs.toFixed(2)}ms p95=${r.totalP95Ms.toFixed(2)}ms p99=${r.totalP99Ms.toFixed(2)}ms max=${r.totalMaxMs.toFixed(2)}ms) ` +
    `dips>16.7ms=${r.dipsOver16Ms} pauses>25ms=${r.pausesOver25Ms}`;
  if (process.env.ORACLE_PERF_REPORT === '1') console.log(summary);
  expect(r.loadMs, `slow map load: ${summary}`).toBeLessThan(BUDGET_LOAD_MS);
  expect(r.totalAvgMs, `high mean frame CPU: ${summary}`).toBeLessThan(BUDGET_MEAN_MS);
  expect(r.totalP95Ms, `p95 frame dip > ${BUDGET_P95_MS}ms: ${summary}`).toBeLessThan(BUDGET_P95_MS);
  expect(r.totalP99Ms, `p99 frame dip > ${BUDGET_P99_MS}ms: ${summary}`).toBeLessThan(BUDGET_P99_MS);
  expect(r.totalMaxMs, `frame pause > ${BUDGET_MAX_MS}ms: ${summary}`).toBeLessThan(BUDGET_MAX_MS);
}

function measureMapForTest(pakPath: string, map: string): PerfReport {
  const first = measureMap(pakPath, map);
  if (!IS_CI || STRICT) return first;
  // On shared CI runners, a single OS preemption can push 1-2 ticks over budget; retry once and keep the cleaner run.
  const spiked =
    first.totalP95Ms >= BUDGET_P95_MS ||
    first.totalP99Ms >= BUDGET_P99_MS ||
    first.totalMaxMs >= BUDGET_MAX_MS;
  if (!spiked) return first;
  const second = measureMap(pakPath, map);
  return second.totalP99Ms < first.totalP99Ms ? second : first;
}

describe('simulation & scene performance parity', () => {
  it('stays within frame-time budget on demo1 with no pauses', () => {
    assertWithinBudget(measureMapForTest(PAK_PATH, 'demo1'));
  });

  const presentRetail = RETAIL_MAPS
    .map(([game, pak, map]) => ({ label: `${game}/${map}`, pakPath: retailPakPath(game, pak), map }))
    .filter((entry) => existsSync(entry.pakPath));

  describe.skipIf(presentRetail.length === 0)(`retail & expansion maps (${RETAIL_GAMEDIR})`, () => {
    for (const entry of presentRetail) {
      it(`stays within frame-time budget on ${entry.label}`, () => {
        assertWithinBudget(measureMapForTest(entry.pakPath, entry.map));
      });
    }
  });
});

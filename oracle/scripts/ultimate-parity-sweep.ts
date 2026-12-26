#!/usr/bin/env tsx
/**
 * Ultimate multi-game parity fuzzing & visual sweep across all accessible Quake II levels,
 * demos, committed routes, expansions, mods, and procedural arenas.
 *
 * Suites:
 *   demos        q2demo-soft vs OriginalClient (12 client/audio layers) + SoftRenderer (-3d/.raw/.pal)
 *   routes       committed .q2rep.json routes through q2rgame vs TsGame + SceneCheck + SoftRenderCheck
 *   rerelease    seeded gameplay fuzzing through q2rgame vs TsGame + SceneCheck + SoftRenderCheck
 *   v321         seeded gameplay fuzzing through q2game321 vs LocalHost('v321') + SoftRenderCheck
 *   maps-visual  every discovered map rendered through q2ref-soft vs TS SoftRenderer (0-byte diff)
 *   gl           (opt-in) q2ref-gl vs TS SoftRenderer quantitative comparison (MAE, RMSE, Pearson r)
 *
 * Output directory (<out>, default oracle/build/ultimate-sweep/<timestamp>):
 *   inventory.json   discovered games, maps, demos, routes, skippedDirs
 *   results.jsonl    crash-safe streaming line-per-task results (resumable with --resume <dir>)
 *   summary.json     aggregated metrics by suite, game, and difference family
 *   report.md        human-readable scorecard, visual diff table, grouped roots, errors
 *   repros/<id>/     c.png, ts.png, diff.png, case.txt, diffs.json, repro.sh
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  PakArchive,
  RDF_UNDERWATER,
  RF_BEAM,
  RF_FULLBRIGHT,
  RF_GLOW,
  RF_MINLIGHT,
  RF_SHELL_RED,
  RF_TRANSLUCENT,
  SoftRenderer,
  calcSoftFovY,
  getVidModeInfo,
  parseBsp,
  type SoftDrawCmd,
  type SoftEntityInput,
  type SoftFrameInput,
} from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import { deserializeReplay, type UserCommand } from '@quake2ts/shared';
import { OriginalClient } from '../../packages/client/src/cl/client';
import { CS_SKY, CS_SKYAXIS, CS_SKYROTATE } from '../../packages/client/src/cl/defs';
import { arenaBsp, arenaFile, isArena } from '../tests/arena';
import type { Difference } from '../tests/compare';
import { entityKey, lockstep, readCDemo } from '../tests/demo/lockstep';
import { generateCase, runCase, caseText } from '../tests/fuzz';
import {
  GameAssetFs,
  discoverAllAssets,
  indexedToRgba,
  sanitizeTaskId,
  writeVisualDiffPngs,
  type AssetInventory,
} from '../tests/game-fs';
import { BUILD_DIR, RETAIL_GAMEDIR } from '../tests/oracle';
import { prng } from '../tests/prng';
import { SoftRenderCheck, diffBytes, diffZBuffer, drawCmdToSoftLine, softBinPath, softFrameToJson } from '../tests/render-check';
import { withoutMonsters } from '../tests/rgame';
import { routeCommand, routeCommands } from '../tests/route';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SCRIPT_PATH), '../..');
const TSX_CLI = resolve(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs');
const DEMO_SOFT_BIN = process.env.Q2DEMO_SOFT_BIN ?? join(BUILD_DIR, 'q2demo-soft');
const RGAME_BIN = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');
const Q2GAME321_BIN = process.env.Q2GAME321_BIN ?? join(BUILD_DIR, 'q2game321');
const GL_BIN = process.env.Q2REF_GL_BIN ?? join(BUILD_DIR, 'q2ref-gl');

type SuiteName = 'demos' | 'routes' | 'rerelease' | 'v321' | 'maps-visual' | 'gl';
const ALL_SUITES: SuiteName[] = ['demos', 'routes', 'rerelease', 'v321', 'maps-visual', 'gl'];
const DEFAULT_SUITES: SuiteName[] = ['demos', 'routes', 'rerelease', 'v321', 'maps-visual'];

interface SweepOptions {
  suites: SuiteName[];
  games?: Set<string>;
  maps?: Set<string>;
  demos?: string[];
  gamedir: string;
  seed: number;
  ticks: number;
  seedsPerMap: number;
  shotsPerMap: number;
  shotEvery: number;
  maxDemoFrames: number;
  randMaps: number;
  renderEvery: number;
  renderMaxFrames: number;
  threads: number;
  timeoutSec: number;
  outDir: string;
  resumeDir?: string;
  listOnly: boolean;
  dryRun: boolean;
  workerManifest?: string;
  explicitFlags: Set<string>;
}

interface SweepTask {
  id: string;
  suite: SuiteName;
  game: string;
  target: string;
  basedir: string;
  singlePak?: string;
  seed?: number;
  demoPath?: string;
  demoArg?: string;
  protocol?: number | null;
  routeFilePath?: string;
  isRand?: boolean;
}

interface VisualDiffInfo {
  stage: string;
  frameOrTick: number;
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  first?: string;
  pngPath?: string;
  mae?: number;
  rmse?: number;
  pearsonR?: number;
}

interface TaskResult {
  id: string;
  suite: SuiteName;
  game: string;
  target: string;
  status: 'pass' | 'diff' | 'error' | 'skipped';
  elapsedMs: number;
  framesChecked: number;
  ticksChecked: number;
  differences: Difference[];
  visualDiff?: VisualDiffInfo;
  glStats?: { shots: number; minR: number; avgR: number; avgMae: number; maxMae: number };
  reproDir?: string;
  error?: string;
  skipReason?: string;
  note?: string;
}

interface WorkerManifest {
  options: {
    seed: number;
    ticks: number;
    seedsPerMap: number;
    shotsPerMap: number;
    shotEvery: number;
    maxDemoFrames: number;
    randMaps: number;
    renderEvery: number;
    renderMaxFrames: number;
    timeoutSec: number;
    outDir: string;
    gamedir: string;
  };
  tasks: SweepTask[];
}

function timestampSlug(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

function parseCsvSet(raw: string | undefined): Set<string> | undefined {
  if (!raw) return undefined;
  const items = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return items.length > 0 ? new Set(items) : undefined;
}

const PLANNING_FLAGS = new Set([
  '--suites',
  '--games',
  '--maps',
  '--demos',
  '--gamedir',
  '--seed',
  '--ticks',
  '--seeds-per-map',
  '--shots-per-map',
  '--shot-every',
  '--max-demo-frames',
  '--rand-maps',
  '--render-every',
  '--render-max-frames',
  '--quick',
]);

function parseArgs(argv: string[]): SweepOptions {
  const out: SweepOptions = {
    suites: [...DEFAULT_SUITES],
    gamedir: RETAIL_GAMEDIR,
    seed: 20261225,
    ticks: 400,
    seedsPerMap: 1,
    shotsPerMap: 6,
    shotEvery: 50,
    maxDemoFrames: 0,
    randMaps: 8,
    renderEvery: 20,
    renderMaxFrames: 8,
    threads: Math.max(1, Math.min(cpus().length, 8)),
    timeoutSec: 180,
    outDir: join(BUILD_DIR, 'ultimate-sweep', timestampSlug()),
    listOnly: false,
    dryRun: false,
    explicitFlags: new Set(),
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') continue;
    if (PLANNING_FLAGS.has(a)) out.explicitFlags.add(a);
    if (a === '--suites') {
      const list = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean) as SuiteName[];
      for (const s of list) {
        if (!ALL_SUITES.includes(s)) throw new Error(`Unknown suite: ${s} (expected subset of ${ALL_SUITES.join(',')})`);
      }
      out.suites = list;
    } else if (a === '--games') {
      out.games = parseCsvSet(argv[++i]);
    } else if (a === '--maps') {
      out.maps = parseCsvSet(argv[++i]);
    } else if (a === '--demos') {
      out.demos = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--gamedir') {
      out.gamedir = resolve(argv[++i]!);
    } else if (a === '--seed') {
      out.seed = Number(argv[++i]);
    } else if (a === '--ticks') {
      out.ticks = Number(argv[++i]);
    } else if (a === '--seeds-per-map') {
      out.seedsPerMap = Number(argv[++i]);
    } else if (a === '--shots-per-map') {
      out.shotsPerMap = Number(argv[++i]);
    } else if (a === '--shot-every') {
      out.shotEvery = Number(argv[++i]);
    } else if (a === '--max-demo-frames') {
      out.maxDemoFrames = Number(argv[++i]);
    } else if (a === '--rand-maps') {
      out.randMaps = Number(argv[++i]);
    } else if (a === '--render-every') {
      out.renderEvery = Number(argv[++i]);
    } else if (a === '--render-max-frames') {
      out.renderMaxFrames = Number(argv[++i]);
    } else if (a === '--threads') {
      out.threads = Math.max(1, Number(argv[++i]));
    } else if (a === '--timeout-sec') {
      out.timeoutSec = Math.max(5, Number(argv[++i]));
    } else if (a === '--out') {
      out.outDir = resolve(argv[++i]!);
    } else if (a === '--resume') {
      out.resumeDir = resolve(argv[++i]!);
      out.outDir = out.resumeDir;
    } else if (a === '--quick') {
      out.ticks = 120;
      out.shotsPerMap = 2;
      out.shotEvery = 100;
      out.maxDemoFrames = 400;
      out.randMaps = 2;
      out.renderMaxFrames = 4;
    } else if (a === '--list') {
      out.listOnly = true;
    } else if (a === '--dry-run') {
      out.dryRun = true;
    } else if (a === '--worker-manifest') {
      out.workerManifest = resolve(argv[++i]!);
    } else if (a === '--help' || a === '-h') {
      console.log(`Usage: tsx oracle/scripts/ultimate-parity-sweep.ts [options]
  --suites <csv>         demos,routes,rerelease,v321,maps-visual,gl (default: ${DEFAULT_SUITES.join(',')})
  --games <csv>          filter games (e.g. trial,baseq2,xatrix,rogue,ctf,zaero,smd,jugfull,berserker,quake4,rand)
  --maps <csv>           filter map names (<map> or <game>/<map>)
  --demos <csv>          filter demos by id or substring
  --gamedir <dir>        Quake II retail root (default: ${RETAIL_GAMEDIR})
  --seed <N>             base seed (default: 20261225)
  --ticks <N>            gameplay ticks per fuzz case (default: 400)
  --seeds-per-map <N>    random seeds per map (default: 1)
  --shots-per-map <N>    shots per map for maps-visual/gl (default: 6)
  --shot-every <N>       frame stride for q2demo-soft pixel dumps (default: 50)
  --max-demo-frames <N>  cap frames per demo, 0=full (default: 0)
  --rand-maps <N>        procedural rand-* arenas (default: 8)
  --render-every <N>     SoftRenderCheck server-frame stride (default: 20)
  --render-max-frames <N> max rendered frames per gameplay case (default: 8)
  --threads <N>          parallel workers (default: min(cpus, 8))
  --timeout-sec <N>      per-task subprocess timeout (default: 180)
  --out <dir>            output directory
  --resume <dir>         resume an interrupted sweep directory
  --quick                fast smoke preset
  --list / --dry-run     print inventory and planned task counts`);
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return out;
}

function mapMatches(opts: SweepOptions, game: string, map: string): boolean {
  if (opts.games && !opts.games.has(game)) return false;
  if (!opts.maps) return true;
  return opts.maps.has(map) || opts.maps.has(`${game}/${map}`);
}

function demoMatches(opts: SweepOptions, game: string, id: string, demoPath: string): boolean {
  if (opts.games && !opts.games.has(game)) return false;
  if (!opts.demos || opts.demos.length === 0) return true;
  const idLow = id.toLowerCase();
  const pathLow = demoPath.toLowerCase();
  return opts.demos.some((q) => {
    const ql = q.toLowerCase();
    return idLow === ql || idLow.includes(ql) || pathLow.includes(ql);
  });
}

function buildTasks(inv: AssetInventory, opts: SweepOptions): SweepTask[] {
  const tasks: SweepTask[] = [];
  const suiteSet = new Set(opts.suites);

  if (suiteSet.has('demos')) {
    for (const d of inv.demos) {
      if (!demoMatches(opts, d.game, d.id, d.demoPath)) continue;
      tasks.push({
        id: `demos/${d.id}`,
        suite: 'demos',
        game: d.game,
        target: d.demoArg,
        basedir: d.basedir,
        singlePak: d.singlePak,
        demoPath: d.demoPath,
        demoArg: d.demoArg,
        protocol: d.protocol,
      });
    }
  }

  if (suiteSet.has('routes')) {
    for (const r of inv.routes) {
      if (!r.available || !r.officialRerelease) continue;
      if (!mapMatches(opts, r.game, r.map)) continue;
      tasks.push({
        id: `routes/${r.id}`,
        suite: 'routes',
        game: r.game,
        target: r.map,
        basedir: r.basedir,
        singlePak: r.singlePak,
        routeFilePath: r.filePath,
      });
    }
  }

  const randMapList: string[] = [];
  if (!opts.games || opts.games.has('rand')) {
    for (let i = 0; i < opts.randMaps; i++) {
      const name = `rand-${opts.seed + i}`;
      if (!opts.maps || opts.maps.has(name) || opts.maps.has(`rand/${name}`)) {
        randMapList.push(name);
      }
    }
  }

  if (suiteSet.has('rerelease')) {
    for (const m of inv.maps) {
      if (!m.officialRerelease || !mapMatches(opts, m.game, m.map)) continue;
      for (let s = 0; s < opts.seedsPerMap; s++) {
        const seed = opts.seed + s * 1000 + hashString(m.id) % 997;
        tasks.push({
          id: opts.seedsPerMap > 1 ? `rerelease/${m.game}/${m.map}/s${seed}` : `rerelease/${m.game}/${m.map}`,
          suite: 'rerelease',
          game: m.game,
          target: m.map,
          basedir: m.basedir,
          singlePak: m.singlePak,
          seed,
        });
      }
    }
    for (const rName of randMapList) {
      const rSeed = Number(rName.slice('rand-'.length));
      tasks.push({
        id: `rerelease/rand/${rName}`,
        suite: 'rerelease',
        game: 'rand',
        target: rName,
        basedir: inv.gamedir,
        seed: rSeed,
        isRand: true,
      });
    }
  }

  if (suiteSet.has('v321')) {
    for (const m of inv.maps) {
      if (!m.v321 || !mapMatches(opts, m.game, m.map)) continue;
      for (let s = 0; s < opts.seedsPerMap; s++) {
        const seed = opts.seed + 5000 + s * 1000 + hashString(m.id) % 997;
        tasks.push({
          id: opts.seedsPerMap > 1 ? `v321/${m.game}/${m.map}/s${seed}` : `v321/${m.game}/${m.map}`,
          suite: 'v321',
          game: m.game,
          target: m.map,
          basedir: m.basedir,
          singlePak: m.singlePak,
          seed,
        });
      }
    }
    for (const rName of randMapList) {
      const rSeed = Number(rName.slice('rand-'.length));
      tasks.push({
        id: `v321/rand/${rName}`,
        suite: 'v321',
        game: 'rand',
        target: rName,
        basedir: inv.gamedir,
        seed: rSeed,
        isRand: true,
      });
    }
  }

  if (suiteSet.has('maps-visual')) {
    for (const m of inv.maps) {
      if (!mapMatches(opts, m.game, m.map)) continue;
      tasks.push({
        id: `maps-visual/${m.game}/${m.map}`,
        suite: 'maps-visual',
        game: m.game,
        target: m.map,
        basedir: m.basedir,
        singlePak: m.singlePak,
      });
    }
    for (const rName of randMapList) {
      tasks.push({
        id: `maps-visual/rand/${rName}`,
        suite: 'maps-visual',
        game: 'rand',
        target: rName,
        basedir: inv.gamedir,
        isRand: true,
      });
    }
  }

  if (suiteSet.has('gl')) {
    for (const m of inv.maps) {
      if (!mapMatches(opts, m.game, m.map)) continue;
      tasks.push({
        id: `gl/${m.game}/${m.map}`,
        suite: 'gl',
        game: m.game,
        target: m.map,
        basedir: m.basedir,
        singlePak: m.singlePak,
      });
    }
  }

  return tasks;
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function printInventory(inv: AssetInventory, tasks: SweepTask[], opts: SweepOptions): void {
  console.log(`Quake II gamedir: ${inv.gamedir} (trial pak: ${inv.trialAvailable ? 'yes' : 'no'})`);
  console.log(`Games (${inv.games.length}): ${inv.games.join(', ')}`);
  if (inv.skippedDirs.length > 0) {
    console.log('Skipped directories:');
    for (const s of inv.skippedDirs) console.log(`  - ${s.name}: ${s.reason}`);
  }
  const byGameMaps = new Map<string, number>();
  for (const m of inv.maps) byGameMaps.set(m.game, (byGameMaps.get(m.game) ?? 0) + 1);
  const byGameDemos = new Map<string, { total: number; p34: number }>();
  for (const d of inv.demos) {
    const e = byGameDemos.get(d.game) ?? { total: 0, p34: 0 };
    e.total++;
    if (d.supported321) e.p34++;
    byGameDemos.set(d.game, e);
  }
  console.log('\nAssets by game:');
  for (const g of inv.games) {
    const mc = byGameMaps.get(g) ?? 0;
    const dc = byGameDemos.get(g);
    const demoStr = dc ? `${dc.total} demos (${dc.p34} proto 26-34)` : '0 demos';
    console.log(`  ${g.padEnd(12)} ${String(mc).padStart(3)} maps, ${demoStr}`);
  }
  console.log(`\nCommitted .q2rep.json routes: ${inv.routes.length} (${inv.routes.filter((r) => r.available && r.officialRerelease).length} runnable official)`);

  const bySuite = new Map<string, number>();
  for (const t of tasks) bySuite.set(t.suite, (bySuite.get(t.suite) ?? 0) + 1);
  console.log(`\nPlanned tasks (suites=${opts.suites.join(',')}): ${tasks.length}`);
  for (const s of opts.suites) {
    console.log(`  ${s.padEnd(14)} ${bySuite.get(s) ?? 0}`);
  }
}

// ---------------------------------------------------------------------------
// Helpers shared by worker task runners
// ---------------------------------------------------------------------------

function makeTaskFs(task: SweepTask): { fs: GameAssetFs; mapFile: string; mapBytes: Uint8Array } {
  if (task.isRand) {
    const bytes = arenaBsp(task.target);
    const file = arenaFile(task.target);
    const trialPak = resolve(REPO_ROOT, '.paks/baseq2/pak0.pak');
    const fs = new GameAssetFs({
      basedir: existsSync(join(task.basedir, 'baseq2')) ? task.basedir : resolve(trialPak, '../..'),
      game: 'baseq2',
      singlePak: existsSync(join(task.basedir, 'baseq2')) ? undefined : trialPak,
      overrideMap: { vpath: `maps/${task.target}.bsp`, bytes },
    });
    return { fs, mapFile: file, mapBytes: bytes };
  }
  const fs = new GameAssetFs({ basedir: task.basedir, game: task.game, singlePak: task.singlePak });
  const extracted = fs.extractMapToDisk(task.target);
  return { fs, mapFile: extracted.file, mapBytes: extracted.bytes };
}

function getSkyFromBsp(bytes: Uint8Array): { name: string; rotate: number; axis: [number, number, number] } {
  try {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const map = parseBsp(ab);
    const props = map.entities.worldspawn?.properties ?? {};
    const name = props.sky || 'unit1_';
    const rotate = Number(props.skyrotate ?? 0) || 0;
    const parts = (props.skyaxis ?? '0 0 1').trim().split(/\s+/).map(Number);
    return { name, rotate, axis: [parts[0] || 0, parts[1] || 0, parts[2] || 1] };
  } catch {
    return { name: 'unit1_', rotate: 0, axis: [0, 0, 1] };
  }
}

function detectDeathmatch(bytes: Uint8Array): boolean {
  try {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const map = parseBsp(ab);
    const ents = map.entities.entities;
    const hasSp = ents.some((e) => e.classname === 'info_player_start');
    const hasDm = ents.some((e) => e.classname === 'info_player_deathmatch');
    return !hasSp && hasDm;
  } catch {
    return false;
  }
}

function ensureReproDir(outDir: string, taskId: string): string {
  const dir = join(outDir, 'repros', sanitizeTaskId(taskId));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

function writeReproScript(dir: string, argv: readonly string[]): void {
  writeFileSync(
    join(dir, 'repro.sh'),
    `#!/usr/bin/env bash\nset -euo pipefail\ncd ${shellQuote(REPO_ROOT)}\n${argv.map(shellQuote).join(' ')}\n`,
    { mode: 0o755 },
  );
}

function runSubprocess(bin: string, args: string[], opts: { input?: string; timeoutSec: number }): { stdout: string; stderr: string } {
  const res = spawnSync(bin, args, {
    input: opts.input,
    timeout: opts.timeoutSec * 1000,
    maxBuffer: 512 * 1024 * 1024,
    encoding: 'utf8',
  });
  if (res.error) {
    throw new Error(`${bin} failed: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const errTail = (res.stderr || res.stdout || '').trim().split('\n').slice(-5).join(' | ');
    throw new Error(`${bin} exited ${res.status}: ${errTail}`);
  }
  return { stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function computeImageMetrics(a: Uint8Array, b: Uint8Array): { mae: number; rmse: number; pearsonR: number } {
  const n = Math.min(a.length, b.length) >> 2;
  let sumAbs = 0;
  let sumSq = 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const dr = a[o]! - b[o]!;
    const dg = a[o + 1]! - b[o + 1]!;
    const db = a[o + 2]! - b[o + 2]!;
    sumAbs += Math.abs(dr) + Math.abs(dg) + Math.abs(db);
    sumSq += dr * dr + dg * dg + db * db;
    sumA += 0.2126 * a[o]! + 0.7152 * a[o + 1]! + 0.0722 * a[o + 2]!;
    sumB += 0.2126 * b[o]! + 0.7152 * b[o + 1]! + 0.0722 * b[o + 2]!;
  }
  const meanA = n ? sumA / n : 0;
  const meanB = n ? sumB / n : 0;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const la = 0.2126 * a[o]! + 0.7152 * a[o + 1]! + 0.0722 * a[o + 2]! - meanA;
    const lb = 0.2126 * b[o]! + 0.7152 * b[o + 1]! + 0.0722 * b[o + 2]! - meanB;
    cov += la * lb;
    varA += la * la;
    varB += lb * lb;
  }
  const denom = Math.sqrt(varA * varB);
  return {
    mae: n ? sumAbs / (n * 3) : 0,
    rmse: n ? Math.sqrt(sumSq / (n * 3)) : 0,
    pearsonR: denom > 1e-9 ? cov / denom : 0,
  };
}

function defaultCfgValues(fs: GameAssetFs): { viewsize: number; crosshair: number; hand: number } {
  const defaultBytes = fs.readFile('default.cfg');
  const configBytes = fs.readFile('config.cfg');
  const text = [
    defaultBytes ? new TextDecoder().decode(defaultBytes) : '',
    configBytes ? new TextDecoder().decode(configBytes) : '',
  ].join('\n');
  const num = (name: string, fallback: number) => {
    const matches = [...text.matchAll(new RegExp(`^\\s*(?:set[au]?\\s+)?${name}\\s+"?(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)"?(?=\\s|$)`, 'gim'))];
    const parsed = matches.length > 0 ? Number(matches[matches.length - 1]![1]) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  return { viewsize: num('viewsize', 100), crosshair: num('crosshair', 0), hand: num('hand', 0) };
}

// ---------------------------------------------------------------------------
// Suite 1: demos (q2demo-soft + OriginalClient 12 layers + SoftRenderer pixels)
// ---------------------------------------------------------------------------

function runDemoTask(task: SweepTask, cfg: WorkerManifest['options']): TaskResult {
  const t0 = performance.now();
  if (!existsSync(DEMO_SOFT_BIN)) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'skipped', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
      differences: [], skipReason: `q2demo-soft not built (${DEMO_SOFT_BIN})`,
    };
  }
  if (task.protocol !== null && (task.protocol < 26 || task.protocol > 34)) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'skipped', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
      differences: [], skipReason: `protocol ${task.protocol} outside Quake II 26..34`,
    };
  }

  const fs = new GameAssetFs({ basedir: task.basedir, game: task.game, singlePak: task.singlePak, id321Fs: true });
  if (task.demoPath && !fs.hasFile(task.demoPath)) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'skipped', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
      differences: [], skipReason: 'demo is inside a non-numbered .pak not loaded by q2demo-soft',
    };
  }
  const assets = fs.toClientAssets();
  const tmp = mkdtempSync(join(tmpdir(), `q2ult-demo-${sanitizeTaskId(task.id)}-`));
  try {
    const args = [
      task.basedir,
      tmp,
      '25',
      String(cfg.shotEvery),
      String(cfg.maxDemoFrames),
      ...fs.demoExtraArgs(),
      '+map',
      task.demoArg!,
    ];
    runSubprocess(DEMO_SOFT_BIN, args, { timeoutSec: cfg.timeoutSec });

    const jsonlPath = join(tmp, 'demo.jsonl');
    if (!existsSync(jsonlPath)) throw new Error('q2demo-soft produced no demo.jsonl');
    const frames = readCDemo(jsonlPath);
    const pcmPath = join(tmp, 'pcm.raw');
    let pcm: Int16Array | undefined;
    if (existsSync(pcmPath)) {
      const buf = readFileSync(pcmPath);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      pcm = new Int16Array(ab, 0, ab.byteLength >> 1);
    }

    const diffs: Difference[] = [];
    const report = lockstep(frames, pcm, { assets });
    for (const layer of report.layers) {
      if (layer.first) {
        const slug = layer.layer.split(' ')[0]!.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
        diffs.push({
          tick: layer.first.frame,
          key: `demo.${slug}`,
          row: `${layer.layer}: ${layer.differing}/${layer.compared} differing; first frame ${layer.first.frame} ${layer.first.field} C=${JSON.stringify(layer.first.c)} TS=${JSON.stringify(layer.first.ts)}`,
        });
      }
    }

    // Full 3D & 3D+2D+palette pixel lockstep across every dumped shot frame
    const cfgVals = defaultCfgValues(fs);
    const firstVid = frames.find((fr) => Array.isArray(fr.frame?.vid))?.frame?.vid as [number, number] | undefined;
    const w = firstVid?.[0] ?? 320;
    const h = firstVid?.[1] ?? 240;

    const client = new OriginalClient({
      assets,
      vrect: { x: 0, y: 0, width: w, height: h },
      viewsize: cfgVals.viewsize,
      crosshair: cfgVals.crosshair,
      hand: cfgVals.hand,
    });
    const ts = new SoftRenderer(fs, { mode: 0, gamma: 1 });
    ts.setCvar('hand', cfgVals.hand);
    if (w === 640 && h === 480) ts.setMode(3);
    else if (w !== 320 || h !== 240) ts.setSize(w, h);

    let registeredMap = '';
    let skySet = false;
    let visualFrames = 0;
    let visualDiff: VisualDiffInfo | undefined;
    let reproDir: string | undefined;

    for (const cf of frames) {
      const cl = cf.frame;
      const out = client.runFrame({
        msec: cl?.msec ?? cf.tick?.msec ?? 25,
        realtime: cl?.realtime ?? 0,
        messages: cf.msgs,
        ack: cl?.ack ?? 0,
        seq: cl?.seq ?? 0,
      });

      const mapPath = client.configstrings[32 + 1];
      if (client.refreshPrepped && mapPath && mapPath !== registeredMap) {
        registeredMap = mapPath;
        const mapName = mapPath.replace(/^maps\//i, '').replace(/\.bsp$/i, '');
        ts.beginRegistration(mapName);
        const skyName = client.configstrings[CS_SKY] || 'unit1_';
        const skyRot = Number(client.configstrings[CS_SKYROTATE] || 0) || 0;
        const axisParts = (client.configstrings[CS_SKYAXIS] || '0 0 1').split(/\s+/).map(Number);
        ts.setSky(skyName, skyRot, [axisParts[0] || 0, axisParts[1] || 0, axisParts[2] || 1]);
        ts.endRegistration();
        skySet = true;
      }

      const tag = String(cf.f).padStart(5, '0');
      const shot3dPath = join(tmp, 'shots', `f${tag}-3d.raw`);
      const shotFullPath = join(tmp, 'shots', `f${tag}.raw`);
      const shotPalPath = join(tmp, 'shots', `f${tag}.pal`);
      if (!existsSync(shot3dPath) && !existsSync(shotFullPath)) continue;
      if (!cf.ref && !existsSync(shot3dPath)) continue;
      if (!skySet || !out.refdef || !cf.ref) continue;

      const rd = out.refdef;
      const cEnts = cf.ref.ents as typeof rd.entities;
      const byKey = new Map<string, typeof rd.entities>();
      for (const e of rd.entities) {
        const k = entityKey(e);
        const list = byKey.get(k);
        if (list) list.push(e);
        else byKey.set(k, [e]);
      }
      const orderedEnts: typeof rd.entities = [];
      let entityOrderOk = rd.entities.length === cEnts.length;
      if (entityOrderOk) {
        for (const ce of cEnts) {
          const matched = byKey.get(entityKey(ce))?.shift();
          if (!matched) {
            entityOrderOk = false;
            break;
          }
          orderedEnts.push(matched);
        }
      }
      const entsToDraw = entityOrderOk ? orderedEnts : rd.entities;

      ts.setCvar('hand', client.hand);
      ts.renderFrame({
        x: rd.x,
        y: rd.y,
        width: rd.width,
        height: rd.height,
        fovX: rd.fov_x,
        fovY: rd.fov_y,
        vieworg: rd.vieworg,
        viewangles: rd.viewangles,
        blend: rd.blend,
        time: rd.time,
        rdflags: rd.rdflags,
        areabits: rd.areabits,
        lightstyles: rd.lightstyles,
        entities: entsToDraw.map((e) => ({
          model: e.model,
          frame: e.frame,
          oldframe: e.oldframe,
          backlerp: e.backlerp,
          origin: e.origin,
          oldorigin: e.oldorigin,
          angles: e.angles,
          skinnum: e.skinnum,
          skin: e.skin,
          flags: e.flags,
          lightstyle: e.lightstyle,
          alpha: e.alpha,
        })),
        dlights: rd.dlights,
        particles: rd.particles,
      });

      const cPal = existsSync(shotPalPath) ? new Uint8Array(readFileSync(shotPalPath)) : ts.currentPaletteRgb;
      if (existsSync(shot3dPath)) {
        const c3d = new Uint8Array(readFileSync(shot3dPath));
        const d3d = diffBytes(c3d, ts.buffer, w, `demo 3d frame ${cf.f}`);
        if (d3d) {
          diffs.push({ tick: cf.f, key: 'render.soft.pixels', row: d3d });
          if (!visualDiff) {
            reproDir = ensureReproDir(cfg.outDir, task.id);
            const px = writeVisualDiffPngs(reproDir, w, h, indexedToRgba(c3d, cPal), indexedToRgba(ts.buffer, ts.currentPaletteRgb));
            visualDiff = { stage: '3d', frameOrTick: cf.f, width: w, height: h, diffPixels: px.diffPixels, totalPixels: px.totalPixels, first: d3d, pngPath: join(reproDir, 'diff.png') };
          }
        }
        visualFrames++;
      }
      if (existsSync(shotFullPath)) {
        ts.executeDrawCmds((out.draws ?? []) as SoftDrawCmd[]);
        const cFull = new Uint8Array(readFileSync(shotFullPath));
        const dFull = diffBytes(cFull, ts.buffer, w, `demo full frame ${cf.f}`);
        if (dFull) {
          diffs.push({ tick: cf.f, key: 'render.soft.hud', row: dFull });
          if (!visualDiff) {
            reproDir = ensureReproDir(cfg.outDir, task.id);
            const px = writeVisualDiffPngs(reproDir, w, h, indexedToRgba(cFull, cPal), indexedToRgba(ts.buffer, ts.currentPaletteRgb));
            visualDiff = { stage: 'hud', frameOrTick: cf.f, width: w, height: h, diffPixels: px.diffPixels, totalPixels: px.totalPixels, first: dFull, pngPath: join(reproDir, 'diff.png') };
          }
        }
        if (existsSync(shotPalPath)) {
          const dPal = diffBytes(cPal, ts.currentPaletteRgb, 256, `demo palette frame ${cf.f}`);
          if (dPal) diffs.push({ tick: cf.f, key: 'render.soft.palette', row: dPal });
        }
      }
    }

    // Deduplicate diffs by key keeping earliest tick
    const uniqueDiffs = dedupeDiffs(diffs);
    if (uniqueDiffs.length > 0) {
      reproDir ??= ensureReproDir(cfg.outDir, task.id);
      writeFileSync(join(reproDir, 'diffs.json'), JSON.stringify(uniqueDiffs, null, 2));
      writeReproScript(reproDir, [
        'mise', 'exec', 'pnpm@12.30.1', '--', 'pnpm', 'exec', 'tsx',
        'oracle/scripts/ultimate-parity-sweep.ts',
        '--suites', 'demos',
        '--games', task.game,
        '--demos', task.id.replace(/^demos\//, ''),
        '--gamedir', cfg.gamedir,
        '--shot-every', String(cfg.shotEvery),
        '--max-demo-frames', String(cfg.maxDemoFrames),
      ]);
    }

    return {
      id: task.id,
      suite: task.suite,
      game: task.game,
      target: task.target,
      status: uniqueDiffs.length > 0 ? 'diff' : 'pass',
      elapsedMs: Math.round(performance.now() - t0),
      framesChecked: visualFrames,
      ticksChecked: frames.length,
      differences: uniqueDiffs,
      visualDiff,
      reproDir,
      note: visualFrames === 0 ? 'no eligible visual frames compared' : undefined,
    };
  } catch (e) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'error', elapsedMs: Math.round(performance.now() - t0),
      framesChecked: 0, ticksChecked: 0, differences: [], error: (e as Error).message,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Suite 2: routes (.q2rep.json through q2rgame vs TsGame + Scene + SoftRender)
// ---------------------------------------------------------------------------

function runRouteTask(task: SweepTask, cfg: WorkerManifest['options']): TaskResult {
  const t0 = performance.now();
  if (!existsSync(RGAME_BIN)) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'skipped', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
      differences: [], skipReason: `q2rgame not built (${RGAME_BIN})`,
    };
  }
  try {
    const { fs, mapFile } = makeTaskFs(task);
    const session = deserializeReplay(readFileSync(task.routeFilePath!, 'utf8'));
    const notes: string[] = [];
    if (session.metadata.initialState && Object.keys(session.metadata.initialState).length > 0) {
      notes.push('metadata.initialState not applied; both C and TS ran on fresh map state');
    }
    const hasSoft = existsSync(softBinPath());
    if (!hasSoft) notes.push('visual check unavailable (q2ref-soft not built)');
    const s = session.metadata.start;
    const start = s ? `${s.origin.x},${s.origin.y},${s.origin.z},${s.yaw}` : undefined;
    const lines = session.frames.map((f) => {
      const c = f.cmd;
      const base = [c.msec, c.buttons, c.angles.x, c.angles.y, c.angles.z, c.forwardmove, c.sidemove, c.upmove].join(' ');
      return f.commands && f.commands.length > 0 ? `${base} | ${f.commands.join(' | ')}` : base;
    });
    const fc = {
      map: task.target,
      seed: session.metadata.seed ?? 1,
      start,
      god: session.metadata.god ?? true,
      hunt: false,
      nomonsters: false,
      lines: cfg.ticks > 0 && lines.length > cfg.ticks ? lines.slice(0, cfg.ticks) : lines,
    };
    const tag = `ult-${sanitizeTaskId(task.id)}-${process.pid}`;
    const res = runCase(fc, tag, {
      game: true,
      events: true,
      display: true,
      scene: true,
      render: hasSoft
        ? {
            every: cfg.renderEvery,
            maxFrames: cfg.renderMaxFrames,
            zbuffer: true,
            hud: true,
            fileSource: fs,
            softArgs: fs.softArgs(),
            mapFilePath: mapFile,
            timeoutMs: cfg.timeoutSec * 1000,
          }
        : false,
      readFile: (p) => fs.readFile(p) ?? undefined,
      bspFile: mapFile,
      assets: fs.toClientAssets(),
      timeoutMs: cfg.timeoutSec * 1000,
    });
    const realDiffs = res.differences.filter((d) => !d.key.startsWith('scene.kex.'));
    let reproDir: string | undefined;
    let visualDiff: VisualDiffInfo | undefined;
    if (realDiffs.length > 0) {
      reproDir = ensureReproDir(cfg.outDir, task.id);
      writeFileSync(join(reproDir, 'case.txt'), caseText(fc, realDiffs.map((d) => d.row)));
      writeFileSync(join(reproDir, 'diffs.json'), JSON.stringify(realDiffs, null, 2));
      if (res.firstVisualDiff) {
        const vd = res.firstVisualDiff;
        const px = writeVisualDiffPngs(reproDir, vd.width, vd.height, indexedToRgba(vd.cPixels, vd.cPalette), indexedToRgba(vd.tsPixels, vd.tsPalette));
        visualDiff = {
          stage: vd.stage,
          frameOrTick: vd.tick,
          width: vd.width,
          height: vd.height,
          diffPixels: px.diffPixels,
          totalPixels: px.totalPixels,
          pngPath: join(reproDir, 'diff.png'),
        };
      }
      writeReproScript(reproDir, [
        'mise', 'exec', 'pnpm@12.30.1', '--', 'pnpm', 'exec', 'tsx',
        'oracle/scripts/ultimate-parity-sweep.ts',
        '--suites', 'routes',
        '--games', task.game,
        '--maps', task.target,
        '--ticks', String(fc.lines.length),
        '--gamedir', cfg.gamedir,
      ]);
    }
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: realDiffs.length > 0 ? 'diff' : 'pass',
      elapsedMs: Math.round(performance.now() - t0),
      framesChecked: res.framesChecked,
      ticksChecked: res.ticksChecked,
      differences: realDiffs,
      visualDiff,
      reproDir,
      note: notes.length > 0 ? notes.join('; ') : undefined,
    };
  } catch (e) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'error', elapsedMs: Math.round(performance.now() - t0),
      framesChecked: 0, ticksChecked: 0, differences: [], error: (e as Error).message,
    };
  }
}

// ---------------------------------------------------------------------------
// Suite 3: rerelease gameplay + scene + soft renderer fuzzing
// ---------------------------------------------------------------------------

function runRereleaseTask(task: SweepTask, cfg: WorkerManifest['options']): TaskResult {
  const t0 = performance.now();
  if (!existsSync(RGAME_BIN)) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'skipped', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
      differences: [], skipReason: `q2rgame not built (${RGAME_BIN})`,
    };
  }
  try {
    const { fs, mapFile, mapBytes } = makeTaskFs(task);
    const deathmatch = detectDeathmatch(mapBytes);
    const readFile = (p: string) => fs.readFile(p) ?? undefined;
    const fc = generateCase(task.seed ?? cfg.seed, {
      maps: [task.isRand ? 'rand' : task.target],
      ticks: cfg.ticks,
      commands: true,
      readFile,
      deathmatch,
    });
    // Ensure generated case keeps exact map name (generateCase turns 'rand' into `rand-${seed}`)
    fc.map = task.target;
    const hasSoft = existsSync(softBinPath());
    const tag = `ult-${sanitizeTaskId(task.id)}-${process.pid}`;
    const res = runCase(fc, tag, {
      game: true,
      events: true,
      display: true,
      scene: true,
      render: hasSoft
        ? {
            every: cfg.renderEvery,
            maxFrames: cfg.renderMaxFrames,
            zbuffer: true,
            hud: true,
            fileSource: fs,
            softArgs: fs.softArgs(),
            mapFilePath: mapFile,
            timeoutMs: cfg.timeoutSec * 1000,
          }
        : false,
      readFile,
      bspFile: mapFile,
      deathmatch,
      assets: fs.toClientAssets(),
      timeoutMs: cfg.timeoutSec * 1000,
    });
    const realDiffs = res.differences.filter((d) => !d.key.startsWith('scene.kex.'));
    let reproDir: string | undefined;
    let visualDiff: VisualDiffInfo | undefined;
    if (realDiffs.length > 0) {
      reproDir = ensureReproDir(cfg.outDir, task.id);
      writeFileSync(join(reproDir, 'case.txt'), caseText(fc, realDiffs.map((d) => d.row)));
      writeFileSync(join(reproDir, 'diffs.json'), JSON.stringify(realDiffs, null, 2));
      if (res.firstVisualDiff) {
        const vd = res.firstVisualDiff;
        const px = writeVisualDiffPngs(reproDir, vd.width, vd.height, indexedToRgba(vd.cPixels, vd.cPalette), indexedToRgba(vd.tsPixels, vd.tsPalette));
        visualDiff = {
          stage: vd.stage,
          frameOrTick: vd.tick,
          width: vd.width,
          height: vd.height,
          diffPixels: px.diffPixels,
          totalPixels: px.totalPixels,
          pngPath: join(reproDir, 'diff.png'),
        };
      }
      const reproArgs = [
        'mise', 'exec', 'pnpm@12.30.1', '--', 'pnpm', 'exec', 'tsx',
        'oracle/scripts/ultimate-parity-sweep.ts',
        '--suites', 'rerelease',
        '--games', task.game,
        '--maps', task.target,
        '--seed', String(cfg.seed),
        '--ticks', String(cfg.ticks),
        '--gamedir', cfg.gamedir,
      ];
      if (cfg.seedsPerMap > 1) reproArgs.push('--seeds-per-map', String(cfg.seedsPerMap));
      if (task.isRand) reproArgs.push('--rand-maps', String(cfg.randMaps));
      writeReproScript(reproDir, reproArgs);
    }
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: realDiffs.length > 0 ? 'diff' : 'pass',
      elapsedMs: Math.round(performance.now() - t0),
      framesChecked: res.framesChecked,
      ticksChecked: res.ticksChecked,
      differences: realDiffs,
      visualDiff,
      reproDir,
      note: !hasSoft ? 'visual check unavailable (q2ref-soft not built)' : undefined,
    };
  } catch (e) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'error', elapsedMs: Math.round(performance.now() - t0),
      framesChecked: 0, ticksChecked: 0, differences: [], error: (e as Error).message,
    };
  }
}

// ---------------------------------------------------------------------------
// Suite 4: v321 gameplay (q2game321) + live SoftRenderCheck
// ---------------------------------------------------------------------------

interface C321Frame {
  frame: number;
  player: { origin: number[]; velocity: number[]; angles: number[]; health: number; pm_flags: number; pm_time: number; waterlevel: number; ground: number };
  movers: { model: string; origin: number[] }[];
  boxes?: { classname: string; origin: number[] }[];
}

const angleDiff = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

function runV321Task(task: SweepTask, cfg: WorkerManifest['options']): TaskResult {
  const t0 = performance.now();
  if (!existsSync(Q2GAME321_BIN)) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'skipped', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
      differences: [], skipReason: `q2game321 not built (${Q2GAME321_BIN})`,
    };
  }
  const tmp = mkdtempSync(join(tmpdir(), `q2ult-v321-${sanitizeTaskId(task.id)}-`));
  try {
    const { fs, mapFile, mapBytes } = makeTaskFs(task);
    const deathmatch = detectDeathmatch(mapBytes);
    const readFile = (p: string) => fs.readFile(p) ?? undefined;
    const fc = generateCase(task.seed ?? cfg.seed, {
      maps: [task.isRand ? 'rand' : task.target],
      ticks: cfg.ticks,
      readFile,
      deathmatch,
    });
    fc.map = task.target;
    const lines = fc.lines.map((l) => l.split('|').filter((p, i) => i === 0 || !p.trim().startsWith('!')).join('|').trimEnd());
    const routePath = join(tmp, 'route.txt');
    const outPath = join(tmp, 'c321.jsonl');
    writeFileSync(routePath, lines.join('\n') + '\n');

    const host = new LocalHost({
      readFile: (p) => fs.readFile(p) ?? undefined,
      seed: 5489,
      ruleset: 'v321',
      deathmatch,
      entityString: withoutMonsters,
    });
    host.loadMap(task.target);
    const settled = host.player!;
    const start = fc.start ?? `${settled.origin.x},${settled.origin.y},${settled.origin.z},${settled.angles.y}`;
    if (!deathmatch) {
      const [x, y, z, yaw] = start.split(',').map(Number) as [number, number, number, number];
      settled.origin = { x, y, z };
      settled.old_origin = { x, y, z };
      settled.angles = { x: 0, y: yaw, z: 0 };
      host.map.world.link(settled);
    }
    settled.flags |= 0x10; // FL_GODMODE

    const movers = new Map<string, { origin: { x: number; y: number; z: number } }>();
    host.map.game.entities.forEachEntity((e) => {
      if (typeof e.model === 'string' && e.model.startsWith('*')) movers.set(e.model, e);
    });

    const cArgs = [
      mapFile,
      task.target,
      String(lines.length),
      outPath,
      `route=${routePath}`,
      'god=1',
      'nomonsters=1',
      ...(deathmatch ? ['deathmatch=1'] : [`start=${start}`]),
    ];
    runSubprocess(Q2GAME321_BIN, cArgs, { timeoutSec: cfg.timeoutSec });
    const cFrames = readFileSync(outPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as C321Frame);

    const sky = getSkyFromBsp(mapBytes);
    const renderCheck = existsSync(softBinPath())
      ? new SoftRenderCheck(task.target, {
          every: Math.max(1, Math.floor(cfg.renderEvery / 4)),
          maxFrames: cfg.renderMaxFrames,
          zbuffer: true,
          hud: false,
          fileSource: fs,
          softArgs: fs.softArgs(),
          mapFilePath: mapFile,
          timeoutMs: cfg.timeoutSec * 1000,
        })
      : undefined;

    const diffs: Difference[] = [];
    const seenKeys = new Set<string>();
    const addDiff = (tick: number, key: string, row: string) => {
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      diffs.push({ tick, key, row });
    };

    let exiting = false;
    let accum = 0;
    let fi = 0;
    const view = (p: NonNullable<LocalHost['player']>) =>
      exiting && p.client?.v_angle ? p.client.v_angle : { x: p.angles.x * 3, y: p.angles.y };

    for (let t = 0; t < lines.length; t++) {
      for (const c of routeCommands(lines[t]!)) {
        if (c.startsWith('!')) continue;
        try {
          host.command(c);
        } catch {
          // ignore unknown commands
        }
      }
      const cmd: UserCommand = routeCommand(lines[t]!, t);
      host.stepClientCmd(cmd);
      exiting ||= !!(host.map.game.entities.level as { intermissiontime?: number }).intermissiontime;
      accum += cmd.msec;
      while (accum >= 100) {
        accum -= 100;
        const cf = cFrames[fi];
        if (!cf) {
          if (!exiting) addDiff(fi, 'v321.missing_c_frame', `frame ${fi}: C has no frame`);
          fi++;
          continue;
        }
        const p = host.player!;
        const d3 = (a: { x: number; y: number; z: number }, b: number[]) => Math.hypot(a.x - b[0]!, a.y - b[1]!, a.z - b[2]!);
        if (d3(p.origin, cf.player.origin) > 0.01) addDiff(fi, 'v321.player.origin', `frame ${fi}: origin TS ${p.origin.x.toFixed(2)},${p.origin.y.toFixed(2)},${p.origin.z.toFixed(2)} C ${cf.player.origin.join(',')}`);
        else if (d3(p.velocity, cf.player.velocity) > 0.25) addDiff(fi, 'v321.player.velocity', `frame ${fi}: velocity off by ${d3(p.velocity, cf.player.velocity).toFixed(2)}`);
        else if ((p.client?.pm_flags ?? 0) !== cf.player.pm_flags) addDiff(fi, 'v321.player.pm_flags', `frame ${fi}: pm_flags TS ${p.client?.pm_flags} C ${cf.player.pm_flags}`);
        else if ((p.client?.pm_time ?? 0) !== cf.player.pm_time) addDiff(fi, 'v321.player.pm_time', `frame ${fi}: pm_time TS ${p.client?.pm_time} C ${cf.player.pm_time}`);
        else if (p.waterlevel !== cf.player.waterlevel) addDiff(fi, 'v321.player.waterlevel', `frame ${fi}: waterlevel TS ${p.waterlevel} C ${cf.player.waterlevel}`);
        else if ((p.groundentity ? 1 : 0) !== cf.player.ground) addDiff(fi, 'v321.player.ground', `frame ${fi}: ground TS ${p.groundentity ? 1 : 0} C ${cf.player.ground}`);
        else if (p.health !== cf.player.health) addDiff(fi, 'v321.player.health', `frame ${fi}: health TS ${p.health} C ${cf.player.health}`);
        else if (angleDiff(view(p).x, cf.player.angles[0]!) > 0.2 || angleDiff(view(p).y, cf.player.angles[1]!) > 0.05) {
          addDiff(fi, 'v321.player.angles', `frame ${fi}: angles TS ${view(p).x.toFixed(2)},${view(p).y.toFixed(2)} C ${cf.player.angles[0]},${cf.player.angles[1]}`);
        } else {
          for (const m of cf.movers) {
            const ts = movers.get(m.model);
            if (ts && Math.hypot(ts.origin.x - m.origin[0]!, ts.origin.y - m.origin[1]!, ts.origin.z - m.origin[2]!) > 0.05) {
              addDiff(fi, `v321.mover.${m.model}`, `frame ${fi}: mover ${m.model} TS ${ts.origin.x.toFixed(2)},${ts.origin.y.toFixed(2)},${ts.origin.z.toFixed(2)} C ${m.origin.join(',')}`);
              break;
            }
          }
        }

        if (renderCheck) {
          const entities: SoftEntityInput[] = [];
          host.map.game.entities.forEachEntity((e) => {
            if (!e.inUse || e === p || !e.model || typeof e.model !== 'string') return;
            entities.push({
              model: e.model,
              frame: e.frame ?? 0,
              oldframe: e.frame ?? 0,
              backlerp: 0,
              origin: [e.origin.x, e.origin.y, e.origin.z],
              oldorigin: [e.old_origin.x, e.old_origin.y, e.old_origin.z],
              angles: [e.angles.x, e.angles.y, e.angles.z],
              skinnum: e.skin ?? 0,
              skin: null,
              flags: e.renderfx ?? 0,
              lightstyle: 0,
              alpha: 0,
            });
          });
          const va = view(p);
          renderCheck.sample(
            fi,
            {
              x: 0,
              y: 0,
              width: 320,
              height: 240,
              fov_x: 90,
              fov_y: calcSoftFovY(90, 320, 240),
              vieworg: [p.origin.x, p.origin.y, p.origin.z + (p.viewheight || 22)],
              viewangles: [va.x, va.y, 0],
              blend: [0, 0, 0, 0],
              time: fi * 0.1,
              rdflags: p.waterlevel >= 3 ? RDF_UNDERWATER : 0,
              areabits: null,
              lightstyles: Array.from({ length: 64 }, () => ({ rgb: [1, 1, 1], white: 3 })),
              entities: entities as any,
              dlights: [],
              particles: [],
            } as any,
            sky,
          );
        }
        fi++;
      }
    }
    host.map.game.shutdown();

    if (renderCheck) {
      diffs.push(...renderCheck.differences());
    }
    let reproDir: string | undefined;
    let visualDiff: VisualDiffInfo | undefined;
    if (diffs.length > 0) {
      reproDir = ensureReproDir(cfg.outDir, task.id);
      writeFileSync(join(reproDir, 'case.txt'), caseText(fc, diffs.map((d) => d.row)));
      writeFileSync(join(reproDir, 'diffs.json'), JSON.stringify(diffs, null, 2));
      if (renderCheck?.firstVisualDiff) {
        const vd = renderCheck.firstVisualDiff;
        const px = writeVisualDiffPngs(reproDir, vd.width, vd.height, indexedToRgba(vd.cPixels, vd.cPalette), indexedToRgba(vd.tsPixels, vd.tsPalette));
        visualDiff = {
          stage: vd.stage,
          frameOrTick: vd.tick,
          width: vd.width,
          height: vd.height,
          diffPixels: px.diffPixels,
          totalPixels: px.totalPixels,
          pngPath: join(reproDir, 'diff.png'),
        };
      }
      const reproArgs = [
        'mise', 'exec', 'pnpm@12.30.1', '--', 'pnpm', 'exec', 'tsx',
        'oracle/scripts/ultimate-parity-sweep.ts',
        '--suites', 'v321',
        '--games', task.game,
        '--maps', task.target,
        '--seed', String(cfg.seed),
        '--ticks', String(cfg.ticks),
        '--gamedir', cfg.gamedir,
      ];
      if (cfg.seedsPerMap > 1) reproArgs.push('--seeds-per-map', String(cfg.seedsPerMap));
      if (task.isRand) reproArgs.push('--rand-maps', String(cfg.randMaps));
      writeReproScript(reproDir, reproArgs);
    }

    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: diffs.length > 0 ? 'diff' : 'pass',
      elapsedMs: Math.round(performance.now() - t0),
      framesChecked: renderCheck ? renderCheck.comparedFrameCount : 0,
      ticksChecked: fi,
      differences: diffs,
      visualDiff,
      reproDir,
      note: !renderCheck ? 'visual check unavailable (q2ref-soft not built)' : undefined,
    };
  } catch (e) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'error', elapsedMs: Math.round(performance.now() - t0),
      framesChecked: 0, ticksChecked: 0, differences: [], error: (e as Error).message,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Suites 5 & 6: maps-visual (q2ref-soft vs TS) and gl (q2ref-gl vs TS)
// ---------------------------------------------------------------------------

const modelCache = new Map<string, { md2: string[]; sp2: string[] }>();
function getGameModels(fs: GameAssetFs): { md2: string[]; sp2: string[] } {
  const key = fs.singlePak ?? `${fs.basedir}:${fs.game}`;
  const cached = modelCache.get(key);
  if (cached) return cached;
  const entry = { md2: fs.listModelPaths('.md2'), sp2: fs.listModelPaths('.sp2') };
  modelCache.set(key, entry);
  return entry;
}

interface GeneratedShot {
  name: string;
  mode: number;
  width: number;
  height: number;
  frame: SoftFrameInput;
  drawCmds: SoftDrawCmd[];
}

function buildMapShots(task: SweepTask, fs: GameAssetFs, mapBytes: Uint8Array, shotsPerMap: number, baseSeed: number): {
  sky: { name: string; rotate: number; axis: [number, number, number] };
  shots: GeneratedShot[];
} {
  const ab = mapBytes.buffer.slice(mapBytes.byteOffset, mapBytes.byteOffset + mapBytes.byteLength) as ArrayBuffer;
  const map = parseBsp(ab);
  const sky = getSkyFromBsp(mapBytes);
  const rng = prng((baseSeed ^ hashString(task.id)) >>> 0);

  const spots: { origin: [number, number, number]; yaw: number }[] = [];
  for (const ent of map.entities.entities) {
    const cls = ent.classname ?? '';
    if (!/^(info_player_start|info_player_deathmatch|info_player_coop|item_|weapon_|monster_|path_corner|misc_teleporter)/.test(cls)) continue;
    const rawOrg = ent.properties?.origin;
    if (!rawOrg) continue;
    const nums = rawOrg.trim().split(/\s+/).map(Number);
    if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) continue;
    const yaw = Number(ent.properties?.angle ?? 0) || 0;
    spots.push({ origin: [nums[0]!, nums[1]!, nums[2]! + 24], yaw });
  }
  if (spots.length === 0) {
    const m = map.models[0];
    if (m) {
      spots.push({
        origin: [(m.mins[0] + m.maxs[0]) * 0.5, (m.mins[1] + m.maxs[1]) * 0.5, (m.mins[2] + m.maxs[2]) * 0.5],
        yaw: 0,
      });
    } else {
      spots.push({ origin: [0, 0, 32], yaw: 0 });
    }
  }

  const inlineModels: string[] = [];
  for (let i = 1; i < Math.min(map.models.length, 32); i++) inlineModels.push(`*${i}`);
  const models = getGameModels(fs);
  const hasConchars = fs.hasFile('pics/conchars.pcx');
  const samplePic = ['i_health', 'w_blaster', 'a_shells', 'i_jacketarmor'].find((p) => fs.hasFile(`pics/${p}.pcx`));
  const lightstyles = Array.from({ length: 64 }, (_, i) => ({
    rgb: i === 0 ? [1, 1, 1] as [number, number, number] : i === 1 ? [0.6, 0.7, 0.9] as [number, number, number] : [1, 1, 1] as [number, number, number],
    white: i === 1 ? 2.2 : 3,
  }));

  const shots: GeneratedShot[] = [];
  for (let i = 0; i < shotsPerMap; i++) {
    const spot = spots[i === 0 ? 0 : rng.int(0, spots.length - 1)]!;
    const mode = i % 3 === 1 ? 3 : 0; // mix 320x240 and 640x480
    const info = getVidModeInfo(mode) ?? { width: 320, height: 240 };
    const w = info.width;
    const h = info.height;
    const yaw = (spot.yaw + (i === 0 ? 0 : rng.int(-180, 180))) % 360;
    const pitch = i === 0 ? 0 : rng.int(-25, 25);
    const rad = (yaw * Math.PI) / 180;
    const fwdX = Math.cos(rad);
    const fwdY = Math.sin(rad);

    const ents: SoftEntityInput[] = [];
    if (i >= 1 && models.md2.length > 0) {
      const m = models.md2[rng.int(0, models.md2.length - 1)]!;
      const flagsList = [0, RF_GLOW, RF_FULLBRIGHT, RF_MINLIGHT, RF_TRANSLUCENT, RF_SHELL_RED];
      const flags = flagsList[i % flagsList.length]!;
      ents.push({
        model: m,
        frame: 0,
        oldframe: 0,
        backlerp: 0,
        origin: [spot.origin[0] + fwdX * 120, spot.origin[1] + fwdY * 120, spot.origin[2] - 16],
        oldorigin: [spot.origin[0] + fwdX * 120, spot.origin[1] + fwdY * 120, spot.origin[2] - 16],
        angles: [0, (yaw + 180) % 360, 0],
        skinnum: 0,
        skin: null,
        flags,
        lightstyle: 0,
        alpha: flags === RF_TRANSLUCENT ? 0.5 : 0,
      });
    }
    if (i >= 2 && models.sp2.length > 0) {
      const sp = models.sp2[rng.int(0, models.sp2.length - 1)]!;
      ents.push({
        model: sp,
        frame: 0,
        oldframe: 0,
        backlerp: 0,
        origin: [spot.origin[0] + fwdX * 100 - fwdY * 32, spot.origin[1] + fwdY * 100 + fwdX * 32, spot.origin[2]],
        oldorigin: [spot.origin[0] + fwdX * 100 - fwdY * 32, spot.origin[1] + fwdY * 100 + fwdX * 32, spot.origin[2]],
        angles: [0, 0, 0],
        skinnum: 0,
        skin: null,
        flags: 0,
        lightstyle: 0,
        alpha: 0,
      });
    }
    if (i >= 2 && inlineModels.length > 0) {
      ents.push({
        model: inlineModels[i % inlineModels.length]!,
        frame: 0,
        oldframe: 0,
        backlerp: 0,
        origin: [0, 0, (i % 2) * 16],
        oldorigin: [0, 0, (i % 2) * 16],
        angles: [0, 0, 0],
        skinnum: 0,
        skin: null,
        flags: 0,
        lightstyle: 0,
        alpha: 0,
      });
    }
    if (i >= 3) {
      ents.push({
        model: null,
        frame: 4,
        oldframe: 0,
        backlerp: 0,
        origin: [spot.origin[0] + fwdX * 90 + fwdY * 40, spot.origin[1] + fwdY * 90 - fwdX * 40, spot.origin[2] - 20],
        oldorigin: [spot.origin[0] + fwdX * 140 - fwdY * 40, spot.origin[1] + fwdY * 140 + fwdX * 40, spot.origin[2] + 30],
        angles: [0, 0, 0],
        skinnum: 0xd0,
        skin: null,
        flags: RF_BEAM | RF_TRANSLUCENT,
        lightstyle: 0,
        alpha: 0.3,
      });
    }

    const dlights = i >= 1
      ? [{ origin: [spot.origin[0] + fwdX * 80, spot.origin[1] + fwdY * 80, spot.origin[2]] as [number, number, number], color: [1, 0.7, 0.3] as [number, number, number], intensity: 220 }]
      : [];
    const particles = i >= 1
      ? Array.from({ length: 12 }, (_, k) => ({
          origin: [
            spot.origin[0] + fwdX * (80 + k * 4) + (rng.next() - 0.5) * 40,
            spot.origin[1] + fwdY * (80 + k * 4) + (rng.next() - 0.5) * 40,
            spot.origin[2] + (rng.next() - 0.5) * 30,
          ] as [number, number, number],
          color: 0xe0 + (k % 8),
          alpha: 1,
        }))
      : [];

    const drawCmds: SoftDrawCmd[] = [];
    if (i % 2 === 1) {
      drawCmds.push(['fill', 0, h - 24, w, 24, 4]);
      if (samplePic) drawCmds.push(['pic', 8, h - 24, samplePic]);
      if (hasConchars) {
        const label = `${task.game}/${task.target}`.slice(0, 20);
        for (let c = 0; c < label.length; c++) drawCmds.push(['char', 40 + c * 8, h - 16, label.charCodeAt(c)]);
      }
      if (i === shotsPerMap - 1) drawCmds.push(['fade']);
    }

    shots.push({
      name: `shot${i}-m${mode}`,
      mode,
      width: w,
      height: h,
      frame: {
        x: 0,
        y: 0,
        width: w,
        height: h,
        fovX: 90,
        fovY: calcSoftFovY(90, w, h),
        vieworg: spot.origin,
        viewangles: [pitch, yaw, 0],
        blend: i % 4 === 3 ? [0.8, 0.2, 0.1, 0.25] : [0, 0, 0, 0],
        time: 0.5 + i * 0.7,
        rdflags: i === shotsPerMap - 1 && shotsPerMap >= 3 ? RDF_UNDERWATER : 0,
        areabits: null,
        lightstyles,
        entities: ents,
        dlights,
        particles,
      },
      drawCmds,
    });
  }

  return { sky, shots };
}

function runMapsVisualTask(task: SweepTask, cfg: WorkerManifest['options']): TaskResult {
  const t0 = performance.now();
  if (!existsSync(softBinPath())) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'skipped', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
      differences: [], skipReason: `q2ref-soft not built (${softBinPath()})`,
    };
  }
  try {
    const { fs, mapFile, mapBytes } = makeTaskFs(task);
    const { sky, shots } = buildMapShots(task, fs, mapBytes, cfg.shotsPerMap, cfg.seed);

    const diffs: Difference[] = [];
    let visualDiff: VisualDiffInfo | undefined;
    let reproDir: string | undefined;
    let checked = 0;

    // Group by video mode so each mode initializes cleanly
    for (const mode of [0, 3]) {
      const group = shots.filter((s) => s.mode === mode);
      if (group.length === 0) continue;
      const w = group[0]!.width;
      const h = group[0]!.height;

      const cmds: string[] = [`init ${mode} 1.0`, 'clear_z'];
      if (task.isRand) cmds.push(`map_file maps/${task.target}.bsp ${mapFile}`);
      cmds.push(`begin_reg ${task.target}`);
      cmds.push(`set_sky ${sky.name} ${sky.rotate} ${sky.axis[0]} ${sky.axis[1]} ${sky.axis[2]}`);
      cmds.push('end_reg');

      const meta: { shot: GeneratedShot; rIdx: number; zIdx: number; hIdx: number }[] = [];
      for (const shot of group) {
        const rIdx = cmds.length;
        cmds.push(`render ${softFrameToJson(shot.frame, w, h)}`);
        const zIdx = cmds.length;
        cmds.push('dump_z');
        let hIdx = -1;
        if (shot.drawCmds.length > 0) {
          for (const d of shot.drawCmds) cmds.push(drawCmdToSoftLine(d));
          hIdx = cmds.length;
          cmds.push('dump');
        }
        meta.push({ shot, rIdx, zIdx, hIdx });
      }

      const { stdout } = runSubprocess(softBinPath(), fs.softArgs(), {
        input: cmds.join('\n') + '\n',
        timeoutSec: cfg.timeoutSec,
      });
      const lines = stdout.trim().split('\n').filter(Boolean);
      if (lines.length !== cmds.length) throw new Error(`q2ref-soft returned ${lines.length}/${cmds.length} lines`);
      const cOut = lines.map((l) => JSON.parse(l));
      for (let i = 0; i < cOut.length; i++) {
        if (cOut[i]?.error) throw new Error(`q2ref-soft error on "${cmds[i]!.slice(0, 60)}": ${cOut[i].error}`);
      }

      const ts = new SoftRenderer(fs, { mode, gamma: 1.0 });
      ts.beginRegistration(task.target);
      ts.setSky(sky.name, sky.rotate, sky.axis);
      ts.endRegistration();

      for (const m of meta) {
        ts.renderFrame(m.shot.frame);
        const cRender = cOut[m.rIdx];
        const cPix = new Uint8Array(Buffer.from(cRender.pixels, 'base64'));
        const cPal = new Uint8Array(Buffer.from(cRender.palette, 'base64'));
        const dPix = diffBytes(cPix, ts.buffer, w, `${m.shot.name} pixels`);
        if (dPix) {
          diffs.push({ tick: checked, key: 'render.soft.pixels', row: dPix });
          if (!visualDiff) {
            reproDir = ensureReproDir(cfg.outDir, task.id);
            const px = writeVisualDiffPngs(reproDir, w, h, indexedToRgba(cPix, cPal), indexedToRgba(ts.buffer, ts.currentPaletteRgb));
            visualDiff = { stage: '3d', frameOrTick: checked, width: w, height: h, diffPixels: px.diffPixels, totalPixels: px.totalPixels, first: dPix, pngPath: join(reproDir, 'diff.png') };
          }
        }
        const dPal = diffBytes(cPal, ts.currentPaletteRgb, 256, `${m.shot.name} palette`);
        if (dPal) diffs.push({ tick: checked, key: 'render.soft.palette', row: dPal });
        const dZ = diffZBuffer(Buffer.from(cOut[m.zIdx].zbuffer, 'base64'), ts.zbuffer, w, `${m.shot.name} zbuf`);
        if (dZ) diffs.push({ tick: checked, key: 'render.soft.zbuf', row: dZ });

        if (m.hIdx >= 0) {
          ts.executeDrawCmds(m.shot.drawCmds);
          const cHud = new Uint8Array(Buffer.from(cOut[m.hIdx].pixels, 'base64'));
          const dHud = diffBytes(cHud, ts.buffer, w, `${m.shot.name} hud`);
          if (dHud) {
            diffs.push({ tick: checked, key: 'render.soft.hud', row: dHud });
            if (!visualDiff) {
              reproDir = ensureReproDir(cfg.outDir, task.id);
              const px = writeVisualDiffPngs(reproDir, w, h, indexedToRgba(cHud, cPal), indexedToRgba(ts.buffer, ts.currentPaletteRgb));
              visualDiff = { stage: 'hud', frameOrTick: checked, width: w, height: h, diffPixels: px.diffPixels, totalPixels: px.totalPixels, first: dHud, pngPath: join(reproDir, 'diff.png') };
            }
          }
        }
        checked++;
      }
    }

    const unique = dedupeDiffs(diffs);
    if (unique.length > 0) {
      reproDir ??= ensureReproDir(cfg.outDir, task.id);
      writeFileSync(join(reproDir, 'diffs.json'), JSON.stringify(unique, null, 2));
      writeReproScript(reproDir, [
        'mise', 'exec', 'pnpm@12.30.1', '--', 'pnpm', 'exec', 'tsx',
        'oracle/scripts/ultimate-parity-sweep.ts',
        '--suites', 'maps-visual',
        '--games', task.game,
        '--maps', task.target,
        '--shots-per-map', String(cfg.shotsPerMap),
        '--seed', String(cfg.seed),
        '--gamedir', cfg.gamedir,
      ]);
    }

    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: unique.length > 0 ? 'diff' : 'pass',
      elapsedMs: Math.round(performance.now() - t0),
      framesChecked: checked,
      ticksChecked: 0,
      differences: unique,
      visualDiff,
      reproDir,
    };
  } catch (e) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'error', elapsedMs: Math.round(performance.now() - t0),
      framesChecked: 0, ticksChecked: 0, differences: [], error: (e as Error).message,
    };
  }
}

function runGlTask(task: SweepTask, cfg: WorkerManifest['options']): TaskResult {
  const t0 = performance.now();
  if (!existsSync(GL_BIN)) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'skipped', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
      differences: [], skipReason: `q2ref-gl not built (${GL_BIN})`,
    };
  }
  try {
    const { fs, mapBytes } = makeTaskFs(task);
    const { sky, shots } = buildMapShots(task, fs, mapBytes, cfg.shotsPerMap, cfg.seed);
    const group = shots.map((s) => ({ ...s, mode: 0, width: 320, height: 240, frame: { ...s.frame, width: 320, height: 240, fovY: calcSoftFovY(90, 320, 240) }, drawCmds: [] as SoftDrawCmd[] }));

    const cmds: string[] = [
      'init 0 1.0',
      `begin_reg ${task.target}`,
      `set_sky ${sky.name} ${sky.rotate} ${sky.axis[0]} ${sky.axis[1]} ${sky.axis[2]}`,
      'end_reg',
    ];
    for (const s of group) cmds.push(`render ${softFrameToJson(s.frame, 320, 240)}`);

    const { stdout } = runSubprocess(GL_BIN, fs.softArgs(), {
      input: cmds.join('\n') + '\n',
      timeoutSec: cfg.timeoutSec,
    });
    const lines = stdout.trim().split('\n').filter(Boolean);
    if (lines.length !== cmds.length) throw new Error(`q2ref-gl returned ${lines.length}/${cmds.length} lines`);
    const cOut = lines.map((l) => JSON.parse(l));
    for (let i = 0; i < cOut.length; i++) {
      if (cOut[i]?.error) throw new Error(`q2ref-gl error on "${cmds[i]!.slice(0, 60)}": ${cOut[i].error}`);
    }

    const ts = new SoftRenderer(fs, { mode: 0, gamma: 1.0 });
    ts.beginRegistration(task.target);
    ts.setSky(sky.name, sky.rotate, sky.axis);
    ts.endRegistration();

    let minR = 1;
    let sumR = 0;
    let sumMae = 0;
    let maxMae = 0;
    const diffs: Difference[] = [];
    let visualDiff: VisualDiffInfo | undefined;
    let reproDir: string | undefined;

    for (let i = 0; i < group.length; i++) {
      const s = group[i]!;
      ts.renderFrame(s.frame);
      const glRgba = new Uint8Array(Buffer.from(cOut[4 + i].pixels, 'base64'));
      const softRgba = ts.blitRgba();
      const m = computeImageMetrics(glRgba, softRgba);
      minR = Math.min(minR, m.pearsonR);
      sumR += m.pearsonR;
      sumMae += m.mae;
      maxMae = Math.max(maxMae, m.mae);
      if (m.pearsonR < 0.7) {
        const msg = `${s.name}: low correlation r=${m.pearsonR.toFixed(3)} MAE=${m.mae.toFixed(2)} RMSE=${m.rmse.toFixed(2)}`;
        diffs.push({ tick: i, key: 'render.gl.outlier', row: msg });
        if (!visualDiff) {
          reproDir = ensureReproDir(cfg.outDir, task.id);
          const px = writeVisualDiffPngs(reproDir, 320, 240, glRgba, softRgba, { c: 'c-gl.png', ts: 'ts-soft.png', diff: 'diff.png' });
          visualDiff = {
            stage: 'gl-vs-soft',
            frameOrTick: i,
            width: 320,
            height: 240,
            diffPixels: px.diffPixels,
            totalPixels: px.totalPixels,
            first: msg,
            pngPath: join(reproDir, 'diff.png'),
            mae: m.mae,
            rmse: m.rmse,
            pearsonR: m.pearsonR,
          };
        }
      }
    }

    if (diffs.length > 0) {
      reproDir ??= ensureReproDir(cfg.outDir, task.id);
      writeFileSync(join(reproDir, 'diffs.json'), JSON.stringify(diffs, null, 2));
      writeReproScript(reproDir, [
        'mise', 'exec', 'pnpm@12.30.1', '--', 'pnpm', 'exec', 'tsx',
        'oracle/scripts/ultimate-parity-sweep.ts',
        '--suites', 'gl',
        '--games', task.game,
        '--maps', task.target,
        '--shots-per-map', String(cfg.shotsPerMap),
        '--seed', String(cfg.seed),
        '--gamedir', cfg.gamedir,
      ]);
    }

    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: diffs.length > 0 ? 'diff' : 'pass',
      elapsedMs: Math.round(performance.now() - t0),
      framesChecked: group.length,
      ticksChecked: 0,
      differences: diffs,
      visualDiff,
      glStats: {
        shots: group.length,
        minR,
        avgR: group.length ? sumR / group.length : 0,
        avgMae: group.length ? sumMae / group.length : 0,
        maxMae,
      },
      reproDir,
    };
  } catch (e) {
    return {
      id: task.id, suite: task.suite, game: task.game, target: task.target,
      status: 'error', elapsedMs: Math.round(performance.now() - t0),
      framesChecked: 0, ticksChecked: 0, differences: [], error: (e as Error).message,
    };
  }
}

function dedupeDiffs(diffs: Difference[]): Difference[] {
  const map = new Map<string, Difference>();
  for (const d of diffs) {
    const prev = map.get(d.key);
    if (!prev || d.tick < prev.tick) map.set(d.key, d);
  }
  return [...map.values()].sort((a, b) => a.tick - b.tick);
}

// ---------------------------------------------------------------------------
// Worker mode
// ---------------------------------------------------------------------------

function runWorker(manifestPath: string): void {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as WorkerManifest;
  for (const task of manifest.tasks) {
    process.stdout.write(`START:${task.id}\n`);
    let result: TaskResult;
    try {
      switch (task.suite) {
        case 'demos': result = runDemoTask(task, manifest.options); break;
        case 'routes': result = runRouteTask(task, manifest.options); break;
        case 'rerelease': result = runRereleaseTask(task, manifest.options); break;
        case 'v321': result = runV321Task(task, manifest.options); break;
        case 'maps-visual': result = runMapsVisualTask(task, manifest.options); break;
        case 'gl': result = runGlTask(task, manifest.options); break;
      }
    } catch (e) {
      result = {
        id: task.id, suite: task.suite, game: task.game, target: task.target,
        status: 'error', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
        differences: [], error: `worker exception: ${(e as Error).message}`,
      };
    }
    process.stdout.write(`RESULT:${JSON.stringify(result)}\n`);
  }
}

// ---------------------------------------------------------------------------
// Report generation
// ---------------------------------------------------------------------------

function familyOf(key: string): string {
  return key
    .replace(/\.#[0-9a-f]+/gi, '.#')
    .replace(/(^|\.)\d+(?=\.|$)/g, '$1N')
    .replace(/\.\d+$/, '.N')
    .replace(/\.mover\.\*\d+$/, '.mover.*N');
}

function writeReports(outDir: string, inv: AssetInventory, results: TaskResult[], elapsedMs: number): void {
  const bySuite: Record<string, { total: number; pass: number; diff: number; error: number; skipped: number; frames: number; ticks: number }> = {};
  const byGame: Record<string, { total: number; pass: number; diff: number; error: number; skipped: number }> = {};

  for (const r of results) {
    const s = (bySuite[r.suite] ??= { total: 0, pass: 0, diff: 0, error: 0, skipped: 0, frames: 0, ticks: 0 });
    s.total++;
    s[r.status]++;
    s.frames += r.framesChecked;
    s.ticks += r.ticksChecked;

    const g = (byGame[r.game] ??= { total: 0, pass: 0, diff: 0, error: 0, skipped: 0 });
    g.total++;
    g[r.status]++;
  }

  const rootCounts = new Map<string, { tasks: string[]; samples: { id: string; tick: number; row: string }[] }>();
  const familyTasks = new Map<string, Set<string>>();
  const familyEarliest = new Map<string, number>();

  for (const r of results) {
    if (r.differences.length === 0) continue;
    const sorted = [...r.differences].sort((a, b) => a.tick - b.tick);
    const rootFam = familyOf(sorted[0]!.key);
    const rc = rootCounts.get(rootFam) ?? { tasks: [], samples: [] };
    rc.tasks.push(r.id);
    if (rc.samples.length < 5) rc.samples.push({ id: r.id, tick: sorted[0]!.tick, row: sorted[0]!.row });
    rootCounts.set(rootFam, rc);

    for (const d of sorted) {
      const fam = familyOf(d.key);
      let set = familyTasks.get(fam);
      if (!set) familyTasks.set(fam, (set = new Set()));
      set.add(r.id);
      const prev = familyEarliest.get(fam);
      if (prev === undefined || d.tick < prev) familyEarliest.set(fam, d.tick);
    }
  }

  const visualDiffs = results.filter((r) => r.visualDiff);
  const errors = results.filter((r) => r.status === 'error');
  const skipped = results.filter((r) => r.status === 'skipped');
  const glResults = results.filter((r) => r.glStats);
  const noteCounts = new Map<string, number>();
  for (const r of results) {
    if (!r.note) continue;
    noteCounts.set(r.note, (noteCounts.get(r.note) ?? 0) + 1);
  }
  const coverageNotes = [...noteCounts.entries()].map(([note, count]) => ({ note, count }));

  const summary = {
    elapsedMs,
    totals: {
      total: results.length,
      pass: results.filter((r) => r.status === 'pass').length,
      diff: results.filter((r) => r.status === 'diff').length,
      error: errors.length,
      skipped: skipped.length,
      framesChecked: results.reduce((s, r) => s + r.framesChecked, 0),
      ticksChecked: results.reduce((s, r) => s + r.ticksChecked, 0),
    },
    coverageNotes,
    bySuite,
    byGame,
    rootFamilies: [...rootCounts.entries()]
      .sort((a, b) => b[1].tasks.length - a[1].tasks.length)
      .map(([family, v]) => ({ family, count: v.tasks.length, tasks: v.tasks, samples: v.samples })),
    allFamilies: [...familyTasks.entries()]
      .map(([family, set]) => ({ family, tasks: set.size, rootIn: rootCounts.get(family)?.tasks.length ?? 0, earliestTick: familyEarliest.get(family) ?? 0 }))
      .sort((a, b) => b.rootIn - a.rootIn || b.tasks - a.tasks),
  };
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));

  const md: string[] = [
    `# Ultimate Parity Sweep Report`,
    '',
    `- **Elapsed**: ${(elapsedMs / 1000).toFixed(1)}s`,
    `- **Tasks**: ${summary.totals.total} total — ${summary.totals.pass} pass, ${summary.totals.diff} diff, ${summary.totals.error} error, ${summary.totals.skipped} skipped`,
    `- **Coverage**: ${summary.totals.framesChecked} rendered frames checked, ${summary.totals.ticksChecked} simulation ticks/frames checked`,
    `- **Discovered**: ${inv.games.length} games, ${inv.maps.length} maps, ${inv.demos.length} demos, ${inv.routes.length} routes`,
    '',
    '## By Suite',
    '',
    '| Suite | Total | Pass | Diff | Error | Skipped | Frames | Ticks |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const [name, s] of Object.entries(bySuite)) {
    md.push(`| \`${name}\` | ${s.total} | ${s.pass} | ${s.diff} | ${s.error} | ${s.skipped} | ${s.frames} | ${s.ticks} |`);
  }

  md.push('', '## By Game', '', '| Game | Total | Pass | Diff | Error | Skipped |', '|---|---:|---:|---:|---:|---:|');
  for (const [name, g] of Object.entries(byGame).sort((a, b) => a[0].localeCompare(b[0]))) {
    md.push(`| \`${name}\` | ${g.total} | ${g.pass} | ${g.diff} | ${g.error} | ${g.skipped} |`);
  }

  if (coverageNotes.length > 0) {
    md.push('', '## Coverage Notes', '');
    for (const cn of coverageNotes) {
      md.push(`- **${cn.count}**: ${cn.note}`);
    }
  }

  if (glResults.length > 0) {
    md.push('', '## ref_gl vs TS SoftRenderer Summary', '', '| Task | Shots | Avg r | Min r | Avg MAE | Max MAE |', '|---|---:|---:|---:|---:|---:|');
    for (const r of glResults.sort((a, b) => a.glStats!.minR - b.glStats!.minR)) {
      const g = r.glStats!;
      md.push(`| \`${r.id}\` | ${g.shots} | ${g.avgR.toFixed(3)} | ${g.minR.toFixed(3)} | ${g.avgMae.toFixed(2)} | ${g.maxMae.toFixed(2)} |`);
    }
  }

  if (visualDiffs.length > 0) {
    md.push('', '## Visual Differences', '', '| Task | Stage | Frame/Tick | Diff Pixels | Detail | Artifacts |', '|---|---|---:|---:|---|---|');
    for (const r of visualDiffs) {
      const v = r.visualDiff!;
      const rel = r.reproDir ? `repros/${sanitizeTaskId(r.id)}` : '';
      const pct = v.totalPixels ? ((v.diffPixels / v.totalPixels) * 100).toFixed(2) : '0.00';
      md.push(`| \`${r.id}\` | ${v.stage} | ${v.frameOrTick} | ${v.diffPixels}/${v.totalPixels} (${pct}%) | ${(v.first ?? '').replace(/\|/g, '/').slice(0, 100)} | ${rel ? `\`${rel}/diff.png\`, \`${rel}/repro.sh\`` : ''} |`);
    }
  }

  if (summary.rootFamilies.length > 0) {
    md.push('', '## Root Difference Families (earliest diff per task)', '');
    for (const rf of summary.rootFamilies) {
      md.push(`### \`${rf.family}\` (${rf.count} task${rf.count === 1 ? '' : 's'})`);
      for (const s of rf.samples) {
        md.push(`- \`${s.id}\` tick/frame ${s.tick}: ${s.row.replace(/\n/g, ' ').slice(0, 260)}`);
      }
      md.push('');
    }
    md.push('## All Difference Families', '', '| Family | Tasks Hit | Root In | Earliest Tick/Frame |', '|---|---:|---:|---:|');
    for (const af of summary.allFamilies.slice(0, 60)) {
      md.push(`| \`${af.family}\` | ${af.tasks} | ${af.rootIn} | ${af.earliestTick} |`);
    }
  } else {
    md.push('', '## Differences', '', 'No parity differences detected across completed tasks.');
  }

  if (errors.length > 0) {
    md.push('', '## Errors / Crashes / Timeouts', '', '| Task | Error |', '|---|---|');
    for (const e of errors) {
      md.push(`| \`${e.id}\` | ${(e.error ?? '').replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 220)} |`);
    }
  }

  if (skipped.length > 0) {
    const byReason = new Map<string, number>();
    for (const s of skipped) {
      const k = s.skipReason ?? 'unknown';
      byReason.set(k, (byReason.get(k) ?? 0) + 1);
    }
    md.push('', '## Skipped Tasks', '');
    for (const [reason, count] of byReason.entries()) {
      md.push(`- **${count}**: ${reason}`);
    }
  }

  writeFileSync(join(outDir, 'report.md'), md.join('\n') + '\n');
}

// ---------------------------------------------------------------------------
// Parent orchestrator
// ---------------------------------------------------------------------------

interface SavedPlan {
  version: 1;
  options: {
    suites: SuiteName[];
    games?: string[];
    maps?: string[];
    demos?: string[];
    gamedir: string;
    seed: number;
    ticks: number;
    seedsPerMap: number;
    shotsPerMap: number;
    shotEvery: number;
    maxDemoFrames: number;
    randMaps: number;
    renderEvery: number;
    renderMaxFrames: number;
  };
  tasks: SweepTask[];
}

function acquireSweepLock(outDir: string): string {
  const lockPath = join(outDir, '.sweep.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx');
      try {
        writeFileSync(fd, `${process.pid}\n`);
      } finally {
        closeSync(fd);
      }
      return lockPath;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw e;
      let pid: number | null = null;
      try {
        const parsed = Number(readFileSync(lockPath, 'utf8').trim());
        if (Number.isInteger(parsed) && parsed > 0) pid = parsed;
      } catch {
        // treat unreadable lock as stale
      }
      let alive = false;
      if (pid !== null) {
        try {
          process.kill(pid, 0);
          alive = true;
        } catch (ke) {
          alive = (ke as NodeJS.ErrnoException).code !== 'ESRCH';
        }
      }
      if (alive) {
        throw new Error(`Output directory ${outDir} is already locked by running sweep PID ${pid} (${lockPath})`);
      }
      try {
        unlinkSync(lockPath);
      } catch {
        // another process removed it
      }
    }
  }
  throw new Error(`Could not acquire sweep lock at ${lockPath}`);
}

function shouldReusePriorResult(r: TaskResult): boolean {
  if (r.status === 'pass' || r.status === 'diff') return true;
  if (r.status === 'skipped') return !(r.skipReason ?? '').includes('not built');
  if (r.status === 'error') return !(r.error ?? '').startsWith('worker ');
  return false;
}

async function runParent(opts: SweepOptions): Promise<void> {
  if (opts.listOnly || opts.dryRun) {
    const inv = discoverAllAssets(opts.gamedir);
    const allTasks = buildTasks(inv, opts);
    printInventory(inv, allTasks, opts);
    return;
  }

  mkdirSync(opts.outDir, { recursive: true });
  const lockPath = acquireSweepLock(opts.outDir);
  try {
    const planPath = join(opts.outDir, 'plan.json');
    const inventoryPath = join(opts.outDir, 'inventory.json');
    let inv: AssetInventory;
    let allTasks: SweepTask[];

    if (opts.resumeDir) {
      if (existsSync(planPath)) {
        if (opts.explicitFlags.size > 0) {
          throw new Error(
            `Cannot override planning flags (${[...opts.explicitFlags].sort().join(', ')}) with --resume; only --threads and --timeout-sec may be changed.`,
          );
        }
        const plan = JSON.parse(readFileSync(planPath, 'utf8')) as SavedPlan;
        const po = plan.options;
        opts.suites = [...po.suites];
        opts.games = po.games ? new Set(po.games) : undefined;
        opts.maps = po.maps ? new Set(po.maps) : undefined;
        opts.demos = po.demos ? [...po.demos] : undefined;
        opts.gamedir = po.gamedir;
        opts.seed = po.seed;
        opts.ticks = po.ticks;
        opts.seedsPerMap = po.seedsPerMap;
        opts.shotsPerMap = po.shotsPerMap;
        opts.shotEvery = po.shotEvery;
        opts.maxDemoFrames = po.maxDemoFrames;
        opts.randMaps = po.randMaps;
        opts.renderEvery = po.renderEvery;
        opts.renderMaxFrames = po.renderMaxFrames;
        allTasks = plan.tasks;
        inv = existsSync(inventoryPath)
          ? (JSON.parse(readFileSync(inventoryPath, 'utf8')) as AssetInventory)
          : discoverAllAssets(opts.gamedir);
      } else {
        inv = discoverAllAssets(opts.gamedir);
        allTasks = buildTasks(inv, opts);
      }
    } else {
      inv = discoverAllAssets(opts.gamedir);
      allTasks = buildTasks(inv, opts);
      const plan: SavedPlan = {
        version: 1,
        options: {
          suites: [...opts.suites],
          games: opts.games ? [...opts.games] : undefined,
          maps: opts.maps ? [...opts.maps] : undefined,
          demos: opts.demos ? [...opts.demos] : undefined,
          gamedir: opts.gamedir,
          seed: opts.seed,
          ticks: opts.ticks,
          seedsPerMap: opts.seedsPerMap,
          shotsPerMap: opts.shotsPerMap,
          shotEvery: opts.shotEvery,
          maxDemoFrames: opts.maxDemoFrames,
          randMaps: opts.randMaps,
          renderEvery: opts.renderEvery,
          renderMaxFrames: opts.renderMaxFrames,
        },
        tasks: allTasks,
      };
      writeFileSync(planPath, JSON.stringify(plan, null, 2));
    }
    writeFileSync(inventoryPath, JSON.stringify(inv, null, 2));

    const plannedIds = new Set(allTasks.map((t) => t.id));
    const resultsPath = join(opts.outDir, 'results.jsonl');
    const resultsById = new Map<string, TaskResult>();
    const doneIds = new Set<string>();
    if (opts.resumeDir && existsSync(resultsPath)) {
      const raw = readFileSync(resultsPath, 'utf8');
      let needsRepair = raw.length > 0 && !raw.endsWith('\n');
      const keptLines: string[] = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line) as TaskResult;
          if (!r || typeof r.id !== 'string' || !plannedIds.has(r.id)) continue;
          resultsById.set(r.id, r);
          keptLines.push(JSON.stringify(r));
        } catch {
          needsRepair = true;
        }
      }
      if (needsRepair) {
        const tmpPath = `${resultsPath}.${process.pid}.tmp`;
        writeFileSync(tmpPath, keptLines.length > 0 ? keptLines.join('\n') + '\n' : '');
        renameSync(tmpPath, resultsPath);
      }
      for (const r of resultsById.values()) {
        if (shouldReusePriorResult(r)) doneIds.add(r.id);
      }
      console.log(`Resuming ${opts.resumeDir}: ${doneIds.size} task(s) reusable (${resultsById.size - doneIds.size} will retry)`);
    }

    const pending = allTasks.filter((t) => !doneIds.has(t.id));
    printInventory(inv, allTasks, opts);
    console.log(`\nRunning ${pending.length} pending task(s) across ${opts.threads} worker(s) -> ${opts.outDir}`);

    const tStart = performance.now();

    if (pending.length === 0) {
      const finalResults = [...resultsById.values()];
      writeReports(opts.outDir, inv, finalResults, 0);
      console.log(`All tasks already completed. Report: ${join(opts.outDir, 'report.md')}`);
      return;
    }

    const manifestDir = join(opts.outDir, 'manifests');
    mkdirSync(manifestDir, { recursive: true });
    const workerCount = Math.min(opts.threads, pending.length);
    const buckets: SweepTask[][] = Array.from({ length: workerCount }, () => []);
    // Round-robin after sorting by suite so heavy demos/maps spread evenly
    const ordered = [...pending].sort((a, b) => a.suite.localeCompare(b.suite) || a.id.localeCompare(b.id));
    ordered.forEach((t, i) => buckets[i % workerCount]!.push(t));

    const children: ReturnType<typeof spawn>[] = [];
    let interrupted = false;
    let hadWorkerCrash = false;
    const onSigInt = () => {
      if (interrupted) return;
      interrupted = true;
      console.error('\nInterrupted! Stopping workers and writing partial report...');
      for (const ch of children) ch.kill('SIGTERM');
    };
    process.on('SIGINT', onSigInt);

    const recordResult = (res: TaskResult) => {
      const prev = resultsById.get(res.id);
      if (prev?.status === 'diff') diffCount--;
      if (prev?.status === 'error') errCount--;
      appendFileSync(resultsPath, JSON.stringify(res) + '\n');
      resultsById.set(res.id, res);
      if (res.status === 'diff') diffCount++;
      if (res.status === 'error') errCount++;
      completed++;
    };

    let completed = doneIds.size;
    let diffCount = [...resultsById.values()].filter((r) => r.status === 'diff').length;
    let errCount = [...resultsById.values()].filter((r) => r.status === 'error').length;
    const total = allTasks.length;

    await Promise.all(
      buckets.map(
        (tasks, idx) =>
          new Promise<void>((resolveWorker) => {
            const assignedById = new Map(tasks.map((t) => [t.id, t]));
            const receivedIds = new Set<string>();
            let activeTaskId: string | undefined;
            const manifestPath = join(manifestDir, `w${idx}.json`);
            const manifest: WorkerManifest = {
              options: {
                seed: opts.seed,
                ticks: opts.ticks,
                seedsPerMap: opts.seedsPerMap,
                shotsPerMap: opts.shotsPerMap,
                shotEvery: opts.shotEvery,
                maxDemoFrames: opts.maxDemoFrames,
                randMaps: opts.randMaps,
                renderEvery: opts.renderEvery,
                renderMaxFrames: opts.renderMaxFrames,
                timeoutSec: opts.timeoutSec,
                outDir: opts.outDir,
                gamedir: opts.gamedir,
              },
              tasks,
            };
            writeFileSync(manifestPath, JSON.stringify(manifest));

            const child = spawn(process.execPath, [TSX_CLI, SCRIPT_PATH, '--worker-manifest', manifestPath], {
              cwd: REPO_ROOT,
              stdio: ['ignore', 'pipe', 'pipe'],
              env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=4096' },
            });
            children.push(child);

            const rl = createInterface({ input: child.stdout! });
            rl.on('line', (line) => {
              if (line.startsWith('START:')) {
                activeTaskId = line.slice('START:'.length);
                return;
              }
              if (!line.startsWith('RESULT:')) return;
              let res: TaskResult;
              try {
                res = JSON.parse(line.slice('RESULT:'.length)) as TaskResult;
              } catch {
                console.error(`Worker ${idx} wrote an unparseable result line; missing task will be recorded on worker exit.`);
                return;
              }
              if (!res || typeof res.id !== 'string' || !assignedById.has(res.id)) {
                console.error(`Worker ${idx} reported unexpected task ID: ${String(res?.id)}`);
                return;
              }
              receivedIds.add(res.id);
              if (activeTaskId === res.id) activeTaskId = undefined;
              recordResult(res);
              const badge = res.status.toUpperCase().padEnd(7);
              const extra = res.status === 'diff'
                ? ` (${res.differences.length} diff${res.differences.length === 1 ? '' : 's'}${res.visualDiff ? ', png saved' : ''})`
                : res.status === 'error'
                  ? ` (${(res.error ?? '').slice(0, 80)})`
                  : res.status === 'skipped'
                    ? ` (${res.skipReason ?? ''})`
                    : '';
              console.log(`[${completed}/${total}] ${badge} ${res.id} (${(res.elapsedMs / 1000).toFixed(1)}s) | diffs=${diffCount} err=${errCount}${extra}`);
            });

            let stderrTail = '';
            child.stderr?.on('data', (chunk) => {
              stderrTail = (stderrTail + chunk.toString()).slice(-1000);
            });
            child.on('close', (code, signal) => {
              if (!interrupted) {
                const missing = tasks.filter((t) => !receivedIds.has(t.id));
                if (missing.length > 0) {
                  hadWorkerCrash = true;
                  const errDetail = stderrTail.trim().replace(/\s+/g, ' ').slice(-200);
                  console.error(`Worker ${idx} exited with code=${code} signal=${signal} leaving ${missing.length} task(s) unfinished: ${errDetail}`);
                  const primaryId = activeTaskId && !receivedIds.has(activeTaskId) ? activeTaskId : missing[0]!.id;
                  for (const t of missing) {
                    const msg = t.id === primaryId
                      ? `worker ${idx} exited unexpectedly (code=${code}, signal=${signal})${errDetail ? `: ${errDetail}` : ''}`
                      : `worker ${idx} crashed on earlier task before running this task`;
                    recordResult({
                      id: t.id, suite: t.suite, game: t.game, target: t.target,
                      status: 'error', elapsedMs: 0, framesChecked: 0, ticksChecked: 0,
                      differences: [], error: msg,
                    });
                  }
                } else if (code !== 0) {
                  console.error(`Worker ${idx} exited with code ${code}: ${stderrTail.trim()}`);
                }
              }
              resolveWorker();
            });
          }),
      ),
    );

    process.off('SIGINT', onSigInt);
    const finalResults = [...resultsById.values()];
    const elapsedMs = Math.round(performance.now() - tStart);
    writeReports(opts.outDir, inv, finalResults, elapsedMs);
    console.log(`\nDone in ${(elapsedMs / 1000).toFixed(1)}s — pass=${finalResults.filter((r) => r.status === 'pass').length}, diff=${diffCount}, error=${errCount}, skipped=${finalResults.filter((r) => r.status === 'skipped').length}`);
    console.log(`Report: ${join(opts.outDir, 'report.md')}`);
    if (hadWorkerCrash && !interrupted) {
      console.error('WARNING: one or more workers exited unexpectedly; re-run with --resume to retry failed worker tasks.');
      process.exitCode = 1;
    }
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore if already removed
    }
  }
}

const opts = parseArgs(process.argv.slice(2));
if (opts.workerManifest) {
  runWorker(opts.workerManifest);
} else {
  runParent(opts).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

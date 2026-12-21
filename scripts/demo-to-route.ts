#!/usr/bin/env tsx
/**
 * Convert one or more Quake II `.dm2` demo files (or directories / `.pak` archives containing `.dm2`
 * files) into 40 Hz `# fuzz {...}` usercmd route files for replay and C++ lockstep fuzzing.
 *
 * Usage:
 *   pnpm run demo:to-route <demo.dm2|dir|archive.pak>... [options]
 *
 * Options:
 *   --out <dir|file>   Output directory (default: oracle/tests/demo-routes) or single .txt file
 *   --gamedir <dir>    Quake II data dir to search for maps (default: $Q2_GAMEDIR or ~/.local/share/quake2)
 *   --game <mod>       Force game/mod name (e.g. baseq2, xatrix, rogue, ctf); auto-detected if omitted
 *   --pak <path.pak>   Extra .pak file to search for maps (repeatable)
 *   --map <path.bsp>   Explicit .bsp file override
 *   --ticks <N>        Max 40 Hz ticks per demo (default: 600; 0 = full demo)
 *   --all              Alias for --ticks 0 (record full demo duration)
 *   --no-god           Disable godmode in the generated route header
 *   --format <fmt>     Output format: txt (default) or q2rep (.q2rep.json with embedded .dm2)
 *   --no-embed-dm2     When --format q2rep, omit the embedded raw .dm2 bytes
 *   --verify           Run C++ rerelease lockstep on each generated route (if q2rgame is built)
 *   --dry-run          Parse and convert without writing output files
 *   -h, --help         Show this help
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PakArchive } from '@quake2ts/engine';
import {
  encodeDm2Base64,
  hashBytesHex,
  parseRouteTextToReplay,
  serializeReplay,
} from '@quake2ts/shared';
import { demoPointsFromBuffer, recordDemoUsercmds, type RecordedDemoRoute } from '../oracle/tests/demoroute';
import { optimizeDemoUsercmds } from '../oracle/tests/demo-optimizer';
import { recedingHorizonOptimizeAgainstCOracle } from '../oracle/tests/c-demo-optimizer';
import { BUILD_DIR, RETAIL_GAMEDIR } from '../oracle/tests/oracle';

export type OutputFormat = 'txt' | 'q2rep';

export interface CliOptions {
  inputs: string[];
  out: string;
  gamedir: string;
  game?: string;
  paks: string[];
  mapOverride?: string;
  maxTicks: number;
  god: boolean;
  format: OutputFormat;
  embedDm2: boolean;
  clFps?: number;
  ruleset?: 'rerelease' | 'v321';
  optimize: boolean;
  optIters?: number;
  cOracle: boolean;
  threads: number;
  skill?: number;
  horizonFrames?: number;
  verify: boolean;
  dryRun: boolean;
  help: boolean;
}

export interface DemoInput {
  /** Logical identifier used for default output filename (without .txt). */
  id: string;
  /** Human-readable source label stored in the `# fuzz` header. */
  source: string;
  /** Raw `.dm2` bytes. */
  readBytes: () => Uint8Array;
  /** Optional `.pak` path this demo came from (searched first for its map). */
  fromPak?: string;
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_DIR = resolve(REPO_ROOT, 'oracle/tests/demo-routes');
const RGAME_BIN = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');

export function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    inputs: [],
    out: DEFAULT_OUT_DIR,
    gamedir: RETAIL_GAMEDIR,
    paks: [],
    maxTicks: 600,
    god: true,
    format: 'txt',
    embedDm2: true,
    optimize: false,
    cOracle: false,
    threads: 1,
    verify: false,
    dryRun: false,
    help: false,
  };
  let explicitFormat = false;

  const requireVal = (flag: string, v: string | undefined): string => {
    if (!v || v.startsWith('-')) throw new Error(`Missing value for ${flag}`);
    return v;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--out' || arg === '-o') {
      opts.out = resolve(requireVal(arg, argv[++i]));
    } else if (arg === '--gamedir') {
      opts.gamedir = resolve(requireVal(arg, argv[++i]));
    } else if (arg === '--game' || arg === '-g') {
      opts.game = requireVal(arg, argv[++i]);
    } else if (arg === '--pak') {
      opts.paks.push(resolve(requireVal(arg, argv[++i])));
    } else if (arg === '--map') {
      opts.mapOverride = resolve(requireVal(arg, argv[++i]));
    } else if (arg === '--ticks' || arg === '-t') {
      const raw = requireVal(arg, argv[++i]);
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid --ticks value: ${raw}`);
      opts.maxTicks = Math.floor(n);
    } else if (arg === '--all') {
      opts.maxTicks = 0;
    } else if (arg === '--no-god') {
      opts.god = false;
    } else if (arg === '--format' || arg === '-f') {
      const raw = requireVal(arg, argv[++i]).toLowerCase();
      if (raw !== 'txt' && raw !== 'q2rep') throw new Error(`Invalid --format value: ${raw} (expected txt or q2rep)`);
      opts.format = raw;
      explicitFormat = true;
    } else if (arg === '--no-embed-dm2') {
      opts.embedDm2 = false;
    } else if (arg === '--fps') {
      const raw = requireVal(arg, argv[++i]);
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 10 || n > 1000) throw new Error(`Invalid --fps value: ${raw}`);
      opts.clFps = Math.round(n);
    } else if (arg === '--ruleset') {
      const raw = requireVal(arg, argv[++i]);
      if (raw !== 'rerelease' && raw !== 'v321') {
        throw new Error(`Invalid --ruleset value: ${raw} (expected rerelease or v321)`);
      }
      opts.ruleset = raw;
    } else if (arg === '--optimize') {
      opts.optimize = true;
    } else if (arg === '--opt-iters') {
      opts.optIters = Number(requireVal(arg, argv[++i]));
    } else if (arg === '--iters') {
      const n = Number(requireVal(arg, argv[++i]));
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --iters value: ${n}`);
      opts.optIters = n;
    } else if (arg === '--c-oracle') {
      opts.cOracle = true;
    } else if (arg === '--threads') {
      const raw = requireVal(arg, argv[++i]);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --threads value: ${raw}`);
      opts.threads = n;
    } else if (arg === '--skill') {
      const raw = requireVal(arg, argv[++i]);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 3) throw new Error(`Invalid --skill value: ${raw}`);
      opts.skill = n;
    } else if (arg === '--horizon-frames') {
      const raw = requireVal(arg, argv[++i]);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --horizon-frames value: ${raw}`);
      opts.horizonFrames = n;
    } else if (arg === '--verify') {
      opts.verify = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.inputs.push(resolve(arg));
    }
  }

  if (!explicitFormat && (opts.out.toLowerCase().endsWith('.q2rep') || opts.out.toLowerCase().endsWith('.q2rep.json'))) {
    opts.format = 'q2rep';
  }
  if (opts.cOracle) {
    if (explicitFormat && opts.format !== 'q2rep') {
      throw new Error('--c-oracle requires --format q2rep');
    }
    opts.format = 'q2rep';
    if (opts.ruleset === 'rerelease') {
      throw new Error('--c-oracle uses the v3.21 C oracle and cannot be combined with --ruleset rerelease');
    }
    opts.ruleset = 'v321';
    if (opts.clFps === undefined) opts.clFps = 125;
    if (opts.verify) {
      throw new Error('--verify uses the rerelease C++ oracle and cannot be combined with --c-oracle');
    }
  }
  if (opts.ruleset === 'v321' && opts.format !== 'q2rep') {
    throw new Error('--ruleset v321 requires --format q2rep (text .txt routes do not preserve ruleset metadata)');
  }
  if (opts.ruleset === 'v321' && opts.verify) {
    throw new Error('--verify uses the rerelease C++ oracle and cannot be combined with --ruleset v321');
  }

  return opts;
}

const pakCache = new Map<string, PakArchive>();

function loadPak(pakPath: string): PakArchive | undefined {
  if (!existsSync(pakPath)) return undefined;
  let pak = pakCache.get(pakPath);
  if (!pak) {
    const buf = readFileSync(pakPath);
    pak = PakArchive.fromArrayBuffer(
      pakPath,
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
    );
    pakCache.set(pakPath, pak);
  }
  return pak;
}

function sanitizeId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Recursively collects `.dm2` inputs from files, directories, and `.pak` archives. */
export function collectDemoInputs(paths: string[]): DemoInput[] {
  const out: DemoInput[] = [];

  const visit = (p: string) => {
    if (!existsSync(p)) throw new Error(`Input path not found: ${p}`);
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const entry of readdirSync(p).sort()) {
        visit(join(p, entry));
      }
      return;
    }
    const ext = extname(p).toLowerCase();
    if (ext === '.dm2') {
      const stem = basename(p, extname(p));
      out.push({
        id: sanitizeId(stem),
        source: basename(p),
        readBytes: () => new Uint8Array(readFileSync(p)),
      });
    } else if (ext === '.pak') {
      const pak = loadPak(p);
      if (!pak) return;
      const pakStem = sanitizeId(basename(p, extname(p)));
      for (const entry of pak.listEntries()) {
        if (!entry.name.toLowerCase().endsWith('.dm2')) continue;
        const demoStem = sanitizeId(basename(entry.name, extname(entry.name)));
        out.push({
          id: `${pakStem}-${demoStem}`,
          source: `${basename(p)}:${entry.name}`,
          fromPak: p,
          readBytes: () => pak.readFile(entry.name),
        });
      }
    }
  };

  for (const p of paths) visit(p);
  return out;
}

/** Finds all `pak*.pak` files inside a game subdirectory (sorted highest pak number first, matching Quake II). */
function listGamePaks(gameDir: string): string[] {
  if (!existsSync(gameDir)) return [];
  return readdirSync(gameDir)
    .filter((f) => f.toLowerCase().endsWith('.pak'))
    .sort()
    .reverse()
    .map((f) => join(gameDir, f));
}

function readFromPak(pakPath: string, entryPath: string): Uint8Array | undefined {
  const pak = loadPak(pakPath);
  if (!pak) return undefined;
  try {
    return pak.readFile(entryPath);
  } catch {
    return undefined;
  }
}

export interface ResolvedMap {
  game: string;
  mapBytes: Uint8Array;
  pakPath?: string;
}

/** Infers the Quake II game/mod directory name from a `.pak` path (e.g. `.../xatrix/pak0.pak` -> `xatrix`). */
function inferGameFromPakPath(pakPath: string): string {
  const parent = basename(dirname(resolve(pakPath))).toLowerCase();
  if (/^[a-z0-9_-]+$/.test(parent) && !['paks', 'quake2', 'tmp', 'temp', 'downloads'].includes(parent)) {
    return parent;
  }
  return 'baseq2';
}

/** Writes a minimal single-entry PAK archive containing `entryName` -> `data` (used for `--map` lockstep verification). */
function writeSingleEntryPak(outPath: string, entryName: string, data: Uint8Array): void {
  const headerSize = 12;
  const dirOffset = headerSize + data.byteLength;
  const buf = Buffer.alloc(dirOffset + 64);
  buf.write('PACK', 0, 'ascii');
  buf.writeInt32LE(dirOffset, 4);
  buf.writeInt32LE(64, 8);
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(buf, headerSize);
  buf.write(entryName.slice(0, 55), dirOffset, 'ascii');
  buf.writeInt32LE(headerSize, dirOffset + 56);
  buf.writeInt32LE(data.byteLength, dirOffset + 60);
  writeFileSync(outPath, buf);
}

/**
 * Resolves `maps/<map>.bsp` from explicit `--map`, `--pak`, the demo's own `.pak`, or `--gamedir`.
 * Auto-detects `game` when omitted.
 */
export function resolveMapForDemo(
  mapName: string,
  opts: { gamedir: string; game?: string; paks: string[]; mapOverride?: string; fromPak?: string },
): ResolvedMap | null {
  const mapPath = `maps/${mapName}.bsp`;

  if (opts.mapOverride) {
    if (!existsSync(opts.mapOverride)) throw new Error(`Map override not found: ${opts.mapOverride}`);
    return { game: opts.game ?? 'baseq2', mapBytes: new Uint8Array(readFileSync(opts.mapOverride)) };
  }

  for (const pakPath of [...(opts.fromPak ? [opts.fromPak] : []), ...opts.paks]) {
    const bytes = readFromPak(pakPath, mapPath);
    if (bytes) return { game: opts.game ?? inferGameFromPakPath(pakPath), mapBytes: bytes, pakPath };
  }

  // Build ordered list of game subdirs to probe inside gamedir
  const preferred = opts.game
    ? [opts.game, ...(opts.game !== 'baseq2' ? ['baseq2'] : [])]
    : ['baseq2', 'xatrix', 'rogue', 'ctf'];
  const extraDirs: string[] = [];
  if (!opts.game && existsSync(opts.gamedir)) {
    for (const d of readdirSync(opts.gamedir).sort()) {
      if (preferred.includes(d)) continue;
      const full = join(opts.gamedir, d);
      if (statSync(full).isDirectory()) extraDirs.push(d);
    }
  }

  for (const g of [...preferred, ...extraDirs]) {
    const dir = join(opts.gamedir, g);
    const loose = join(dir, mapPath);
    if (existsSync(loose)) {
      return { game: opts.game ?? g, mapBytes: new Uint8Array(readFileSync(loose)) };
    }
    for (const pakPath of listGamePaks(dir)) {
      const bytes = readFromPak(pakPath, mapPath);
      if (bytes) return { game: opts.game ?? g, mapBytes: bytes, pakPath };
    }
  }

  return null;
}

/** Formats a recorded route into the `# fuzz {...}` text format consumed by `retail-demos.oracle.test.ts`. */
export function formatRouteFile(route: RecordedDemoRoute, source: string, god: boolean): string {
  const header = JSON.stringify({
    map: route.map,
    game: route.game,
    seed: 5489,
    start: route.start,
    god,
    hunt: false,
    nomonsters: false,
    source,
    protocol: route.protocol,
  });
  return `# fuzz ${header}\n${route.lines.join('\n')}\n`;
}

/** Formats a recorded route as a `.q2rep.json` v2 replay (optionally embedding the original `.dm2` bytes). */
export function formatQ2RepFile(
  route: RecordedDemoRoute,
  source: string,
  god: boolean,
  mapBytes: Uint8Array,
  dm2Bytes?: Uint8Array,
): string {
  const session = parseRouteTextToReplay(formatRouteFile(route, source, god));
  session.metadata.mapHash = hashBytesHex(mapBytes);
  if (route.tickMs) {
    session.metadata.tickMs = route.tickMs;
  }
  if (route.ruleset && route.ruleset !== 'rerelease') {
    session.metadata.ruleset = route.ruleset;
  }
  if (route.skill !== undefined) {
    session.metadata.skill = route.skill;
  }
  if (route.initialState) {
    session.metadata.initialState = route.initialState;
  }
  if (dm2Bytes) {
    session.dm2 = {
      protocol: route.protocol,
      encoding: 'base64',
      data: encodeDm2Base64(dm2Bytes),
    };
  }
  return serializeReplay(session);
}

/** Converts a single `.dm2` buffer into a `RecordedDemoRoute` given its map bytes. */
export function convertDemoBuffer(opts: {
  id: string;
  game: string;
  demoBytes: Uint8Array;
  mapBytes: Uint8Array;
  maxTicks?: number;
  god?: boolean;
}): RecordedDemoRoute {
  const parsed = demoPointsFromBuffer(
    opts.demoBytes.buffer.slice(opts.demoBytes.byteOffset, opts.demoBytes.byteOffset + opts.demoBytes.byteLength) as ArrayBuffer,
  );
  if (parsed.points.length < 2) {
    throw new Error(`Demo "${opts.id}" contains fewer than 2 player frames (${parsed.points.length})`);
  }
  return recordDemoUsercmds({
    id: opts.id,
    game: opts.game,
    map: parsed.map,
    protocol: parsed.protocol,
    mapBytes: opts.mapBytes,
    points: parsed.points,
    maxTicks: opts.maxTicks && opts.maxTicks > 0 ? opts.maxTicks : undefined,
    god: opts.god,
  });
}

function printHelp(): void {
  console.log(`Usage: pnpm run demo:to-route <demo.dm2|dir|archive.pak>... [options]

Convert Quake II .dm2 demos (protocols 26, 31, 32, 34) into 40 Hz usercmd routes
for replay and C++ rerelease lockstep fuzzing.

Options:
  -o, --out <dir|file>  Output directory (default: oracle/tests/demo-routes) or .txt file
  --gamedir <dir>       Quake II data dir for maps (default: $Q2_GAMEDIR or ~/.local/share/quake2)
  -g, --game <mod>      Force game/mod name (auto-detected from map location if omitted)
  --pak <path.pak>      Extra .pak archive to search for maps (repeatable)
  --map <path.bsp>      Explicit .bsp file override
  -t, --ticks <N>       Max 40 Hz ticks per demo (default: 600; 0 = full demo)
  --all                 Record full demo duration (same as --ticks 0)
  --no-god              Disable godmode in the generated route header
  -f, --format <fmt>    Output format: txt (default) or q2rep (.q2rep.json with embedded .dm2)
  --no-embed-dm2        When --format q2rep, omit the embedded raw .dm2 bytes
  --c-oracle            Reconstruct 125 Hz v3.21 usercmds via q2game321 receding-horizon optimizer (implies -f q2rep --ruleset v321)
  --threads <N>         Parallelism across demos and C-oracle leaf forks (default: 1)
  --skill <N>           Skill level for --c-oracle (0..3, default: 0)
  --horizon-frames <N>  Lookahead window in 100 ms frames for --c-oracle
  --iters <N>           Optimization iterations per frame for --c-oracle
  --verify              Run C++ rerelease lockstep on each route (requires oracle/build/q2rgame)
  --dry-run             Convert and print stats without writing files
  -h, --help            Show this help

Examples:
  pnpm run demo:to-route ~/Downloads/speedrun.dm2 --out /tmp/routes --all
  pnpm run demo:to-route ~/Downloads/q2demos/ --out /tmp/routes --verify
  ORACLE_DEMO_FUZZ=1 ROUTES_DIR=/tmp/routes pnpm run test:oracle oracle/tests/retail-demos.oracle.test.ts -t "fuzz "`);
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || opts.inputs.length === 0) {
    printHelp();
    process.exit(opts.help ? 0 : 1);
  }

  const demos = collectDemoInputs(opts.inputs);
  if (demos.length === 0) {
    console.error('No .dm2 files found in the given inputs.');
    process.exit(1);
  }

  const outLower = opts.out.toLowerCase();
  const singleFileOut = outLower.endsWith('.txt') || outLower.endsWith('.q2rep') || outLower.endsWith('.q2rep.json');
  if (singleFileOut && demos.length > 1) {
    console.error(`--out ${opts.out} is a single file, but ${demos.length} demos were found. Pass a directory instead.`);
    process.exit(1);
  }

  // Reserve unique output IDs upfront so parallel demo workers stay deterministic.
  const demoJobs: Array<{ demo: DemoInput; parsed: ReturnType<typeof demoPointsFromBuffer>; demoBytes: Uint8Array; resolved: ResolvedMap; id: string }> = [];
  let converted = 0;
  let skipped = 0;
  const usedIds = new Set<string>();
  const verifyPaks: Record<string, string> = {};
  const tempVerifyDir = opts.verify || opts.cOracle ? mkdtempSync(join(tmpdir(), 'q2-demo-routes-')) : null;
  let verifyExit = 0;

  try {
    for (const demo of demos) {
      let demoBytes: Uint8Array;
      let parsed: ReturnType<typeof demoPointsFromBuffer>;
      try {
        demoBytes = demo.readBytes();
        parsed = demoPointsFromBuffer(
          demoBytes.buffer.slice(demoBytes.byteOffset, demoBytes.byteOffset + demoBytes.byteLength) as ArrayBuffer,
        );
      } catch (err) {
        console.error(`SKIP  ${demo.source}: failed to parse demo (${err instanceof Error ? err.message : String(err)})`);
        skipped++;
        continue;
      }

      if (parsed.points.length < 2) {
        console.error(`SKIP  ${demo.source}: demo contains fewer than 2 player frames (${parsed.points.length})`);
        skipped++;
        continue;
      }

      let resolved: ResolvedMap | null;
      try {
        resolved = resolveMapForDemo(parsed.map, {
          gamedir: opts.gamedir,
          game: opts.game,
          paks: opts.paks,
          mapOverride: opts.mapOverride,
          fromPak: demo.fromPak,
        });
      } catch (err) {
        console.error(`SKIP  ${demo.source}: failed to resolve map (${err instanceof Error ? err.message : String(err)})`);
        skipped++;
        continue;
      }
      if (!resolved) {
        console.error(`SKIP  ${demo.source}: map maps/${parsed.map}.bsp not found in ${opts.gamedir}`);
        skipped++;
        continue;
      }

      // Re-parse with BSP bytes so extractInitialStateFromDemo can filter fresh-map false positives,
      // detect revisit pre-opened doors, and preserve cross-level keys.
      try {
        parsed = demoPointsFromBuffer(
          demoBytes.buffer.slice(demoBytes.byteOffset, demoBytes.byteOffset + demoBytes.byteLength) as ArrayBuffer,
          resolved.mapBytes,
        );
      } catch (err) {
        console.error(`SKIP  ${demo.source}: failed to parse demo with map data (${err instanceof Error ? err.message : String(err)})`);
        skipped++;
        continue;
      }

      const baseId = opts.game ? `${sanitizeId(opts.game)}-${demo.id}` : `${sanitizeId(resolved.game)}-${demo.id}`;
      let id = baseId;
      let suffix = 2;
      while (usedIds.has(id)) {
        id = `${baseId}-${suffix++}`;
      }
      usedIds.add(id);
      demoJobs.push({ demo, parsed, demoBytes, resolved, id });
    }

    const demoConcurrency = opts.threads > 1 ? Math.min(demoJobs.length, opts.threads) : 1;
    const cOracleWorkers = opts.cOracle ? Math.max(1, Math.floor(opts.threads / Math.max(1, demoConcurrency))) : 1;
    const bspCache = new Map<string, string>();
    const getBspPath = (mapBytes: Uint8Array): string => {
      const contentKey = hashBytesHex(mapBytes);
      let p = bspCache.get(contentKey);
      if (!p) {
        p = join(tempVerifyDir!, `map-${bspCache.size}.bsp`);
        writeFileSync(p, mapBytes);
        bspCache.set(contentKey, p);
      }
      return p;
    };

    const jobOutputs: Array<{ ok: true; log: string; verifyEntry?: [string, string] } | { ok: false; err: string }> = new Array(demoJobs.length);
    let nextJob = 0;
    const runWorker = async () => {
      while (nextJob < demoJobs.length) {
        const idx = nextJob++;
        const { demo, parsed, demoBytes, resolved, id } = demoJobs[idx]!;
        let route: RecordedDemoRoute;
        let cOracleMeta: { exited: boolean; endHealth: number } | undefined;
        try {
          if (opts.cOracle) {
            const bspPath = getBspPath(resolved.mapBytes);
            const res = await recedingHorizonOptimizeAgainstCOracle({
              id,
              game: resolved.game,
              map: parsed.map,
              protocol: parsed.protocol,
              bspPath,
              points: parsed.points,
              maxTicks: opts.maxTicks > 0 ? opts.maxTicks : undefined,
              clFps: opts.clFps ?? 125,
              skill: opts.skill ?? 0,
              god: opts.god,
              initialState: parsed.initialState,
              horizonFrames: opts.horizonFrames,
              itersPerFrame: opts.optIters,
              workers: cOracleWorkers,
              exitsLevel: parsed.exitsLevel,
            });
            cOracleMeta = { exited: res.exited, endHealth: res.endHealth };
            const s = res.route.start;
            route = {
              id: res.route.id,
              game: res.route.game,
              map: res.route.map,
              protocol: res.route.protocol,
              start: `${s.origin.x},${s.origin.y},${s.origin.z},${s.yaw}`,
              lines: res.route.lines,
              medianError: res.medianErr3d,
              maxError: res.maxErr3d,
              tickMs: res.route.tickMs,
              ruleset: 'v321',
              skill: res.route.skill,
              ...(res.route.initialState ? { initialState: res.route.initialState } : {}),
            };
          } else {
            const recordOpts = {
              id,
              game: resolved.game,
              map: parsed.map,
              protocol: parsed.protocol,
              mapBytes: resolved.mapBytes,
              points: parsed.points,
              maxTicks: opts.maxTicks > 0 ? opts.maxTicks : undefined,
              god: opts.god,
              clFps: opts.clFps,
              ruleset: opts.ruleset,
              initialState: opts.format === 'q2rep' ? parsed.initialState : undefined,
              demo: opts.format === 'q2rep' ? parsed.demo : undefined,
            };
            route = opts.optimize
              ? optimizeDemoUsercmds({ ...recordOpts, iterations: opts.optIters })
              : recordDemoUsercmds(recordOpts);
          }
        } catch (err) {
          jobOutputs[idx] = {
            ok: false,
            err: `SKIP  ${demo.source}: failed to record usercmds (${err instanceof Error ? err.message : String(err)})`,
          };
          continue;
        }

        const txtContent = formatRouteFile(route, demo.source, opts.god);
        const content =
          opts.format === 'q2rep'
            ? formatQ2RepFile(route, demo.source, opts.god, resolved.mapBytes, opts.embedDm2 ? demoBytes : undefined)
            : txtContent;
        const defaultExt = opts.format === 'q2rep' ? '.q2rep.json' : '.txt';
        const outPath = singleFileOut ? opts.out : join(opts.out, `${id}${defaultExt}`);
        const routeFileName = `${id}.txt`;
        if (!opts.dryRun) {
          mkdirSync(dirname(outPath), { recursive: true });
          writeFileSync(outPath, content, 'utf8');
        }
        let verifyEntry: [string, string] | undefined;
        if (opts.verify && tempVerifyDir) {
          writeFileSync(join(tempVerifyDir, routeFileName), txtContent, 'utf8');
          if (resolved.pakPath) {
            verifyEntry = [routeFileName, resolved.pakPath];
          } else {
            const synthPak = join(tempVerifyDir, `${id}.pak`);
            writeSingleEntryPak(synthPak, `maps/${parsed.map}.bsp`, resolved.mapBytes);
            verifyEntry = [routeFileName, synthPak];
          }
        }

        const cOracleSuffix = cOracleMeta
          ? `, exit=${cOracleMeta.exited ? 'YES' : 'NO'} hp=${cOracleMeta.endHealth}`
          : '';
        jobOutputs[idx] = {
          ok: true,
          log: `${opts.dryRun ? 'DRY  ' : 'WROTE'} ${outPath}  (${resolved.game}/${route.map}, proto ${route.protocol}, ${route.lines.length} ticks, medErr=${route.medianError.toFixed(1)}, maxErr=${route.maxError.toFixed(1)}${cOracleSuffix})`,
          verifyEntry,
        };
      }
    };

    await Promise.all(Array.from({ length: Math.max(1, demoConcurrency) }, runWorker));
    for (const out of jobOutputs) {
      if (!out) continue;
      if (out.ok) {
        console.log(out.log);
        if (out.verifyEntry) verifyPaks[out.verifyEntry[0]] = out.verifyEntry[1];
        converted++;
      } else {
        console.error(out.err);
        skipped++;
      }
    }

    if (opts.verify && converted > 0) {
      if (!existsSync(RGAME_BIN)) {
        console.error(`\nFAIL verify: ${RGAME_BIN} not found (build oracle/build/q2rgame first).`);
        verifyExit = 1;
      } else {
        console.log(`\nRunning C++ rerelease lockstep verification on ${converted} route(s)...`);
        const res = spawnSync(
          'npx',
          ['vitest', 'run', '-c', 'oracle/vitest.config.ts', 'oracle/tests/retail-demos.oracle.test.ts', '-t', 'lockstep '],
          {
            cwd: REPO_ROOT,
            stdio: 'inherit',
            env: {
              ...process.env,
              ORACLE_RETAIL_LOCKSTEP: '1',
              ROUTES_DIR: tempVerifyDir!,
              ROUTE_PAKS_JSON: JSON.stringify(verifyPaks),
            },
          },
        );
        verifyExit = res.status ?? 1;
      }
    }
  } finally {
    if (tempVerifyDir) {
      rmSync(tempVerifyDir, { recursive: true, force: true });
    }
  }

  console.log(`\nDone: ${converted} converted, ${skipped} skipped.`);
  if (verifyExit !== 0) process.exit(verifyExit);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

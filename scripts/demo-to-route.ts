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
import { recedingHorizonOptimizeAgainstCOracle, optimizeDemoAgainstCOracle } from '../oracle/tests/c-demo-optimizer';
import { loadReplayResume, resolveResumeInitialState } from '../oracle/tests/c-demo-resume';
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
  skill?: number;
  optimize: boolean;
  optIters?: number;
  horizonFrames?: number;
  resume?: string;
  resumeFrame?: number;
  cOracle: boolean;
  optimizer?: 'receding' | 'anneal';
  windowSec?: number;
  match?: string;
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
    optimizer: 'receding',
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
    } else if (arg === '--skill') {
      const raw = requireVal(arg, argv[++i]);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 3) throw new Error(`Invalid --skill value: ${raw}`);
      opts.skill = n;
    } else if (arg === '--optimize') {
      opts.optimize = true;
    } else if (arg === '--opt-iters') {
      opts.optIters = Number(requireVal(arg, argv[++i]));
    } else if (arg === '--horizon-frames') {
      const raw = requireVal(arg, argv[++i]);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 64) throw new Error(`Invalid --horizon-frames value: ${raw}`);
      opts.horizonFrames = n;
    } else if (arg === '--window-seconds') {
      const raw = Number(requireVal(arg, argv[++i]));
      if (!Number.isFinite(raw) || raw < 0.1 || raw > 10) throw new Error(`Invalid --window-seconds value: ${raw}`);
      opts.windowSec = raw;
    } else if (arg === '--c-oracle') {
      opts.cOracle = true;
    } else if (arg === '--resume') {
      opts.resume = resolve(requireVal(arg, argv[++i]));
    } else if (arg === '--resume-frame') {
      const raw = Number(requireVal(arg, argv[++i]));
      if (!Number.isInteger(raw) || raw < 0) throw new Error(`Invalid --resume-frame value: ${raw}`);
      opts.resumeFrame = raw;
    } else if (arg === '--optimizer') {
      const raw = requireVal(arg, argv[++i]).toLowerCase();
      if (raw !== 'receding' && raw !== 'anneal') throw new Error(`Invalid --optimizer value: ${raw} (expected receding or anneal)`);
      opts.optimizer = raw;
    } else if (arg === '--match') {
      opts.match = requireVal(arg, argv[++i]);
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
  if (opts.ruleset === 'v321' && opts.format !== 'q2rep') {
    throw new Error('--ruleset v321 requires --format q2rep (text .txt routes do not preserve ruleset metadata)');
  }
  if (opts.ruleset === 'v321' && opts.verify) {
    throw new Error('--verify uses the rerelease C++ oracle and cannot be combined with --ruleset v321');
  }

  if (opts.cOracle && (opts.ruleset !== 'v321' || opts.format !== 'q2rep')) {
    throw new Error('--c-oracle requires --ruleset v321 --format q2rep');
  }
  if (opts.cOracle && opts.verify) {
    throw new Error('--c-oracle performs v3.21 C reconstruction and cannot be combined with rerelease --verify');
  }

  if (opts.windowSec !== undefined && opts.optimizer !== 'anneal') {
    throw new Error('--window-seconds requires --optimizer anneal');
  }
  if (opts.resumeFrame !== undefined && !opts.resume) {
    throw new Error('--resume-frame requires --resume');
  }
  if (opts.resume && !opts.cOracle) {
    throw new Error('--resume requires --c-oracle --ruleset v321 --format q2rep');
  }

  if (opts.optimizer !== 'receding' && !opts.cOracle) {
    throw new Error('--optimizer anneal requires --c-oracle --ruleset v321 --format q2rep');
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
  --ruleset <name>      Gameplay ruleset for q2rep: rerelease (default) or v321
  --skill <N>           Single-player skill 0-3 for original-C reconstruction (q2dq2 uses 2)
  --match <text>        Only convert demos whose source label contains this text
  --opt-iters <N>       Optimization iterations per window/frame (default depends on optimizer)
  --horizon-frames <N>  Original-C lookahead in 100 ms server frames (default: 5)
  --optimizer <name> Original-C search: receding (default) or anneal\n  --window-seconds <N> Checkpoint-optimizer window size (with --optimizer anneal)\n  --resume <path>       Resume original-C reconstruction from a .q2rep server-frame boundary\n  --resume-frame <N>   Earlier 100 ms server frame to retain (requires --resume)
  --c-oracle            Reconstruct against original v3.21 C; requires --ruleset v321 -f q2rep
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

  const demos = collectDemoInputs(opts.inputs).filter((demo) => !opts.match || demo.source.includes(opts.match));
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

  let converted = 0;
  let skipped = 0;
  const usedIds = new Set<string>();
  const verifyPaks: Record<string, string> = {};
  const tempVerifyDir = opts.verify ? mkdtempSync(join(tmpdir(), 'q2-demo-routes-')) : null;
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

      const baseId = opts.game ? `${sanitizeId(opts.game)}-${demo.id}` : `${sanitizeId(resolved.game)}-${demo.id}`;
      let id = baseId;
      let suffix = 2;
      while (usedIds.has(id)) {
        id = `${baseId}-${suffix++}`;
      }
      usedIds.add(id);

      let route: RecordedDemoRoute;
      let oracleSummary = '';
      try {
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
          skill: opts.skill,
          initialState: opts.format === 'q2rep' ? parsed.initialState : undefined,
          demo: opts.format === 'q2rep' ? parsed.demo : undefined,
        };
        if (opts.cOracle) {
          // Preserve the existing mid-demo monster detection and give the replay its full initial metadata.
          const seed = recordDemoUsercmds({ ...recordOpts, maxTicks: recordOpts.maxTicks ?? 10_000 });
          const oracleDir = mkdtempSync(join(tmpdir(), 'q2-c-oracle-'));
          try {
            const bspPath = join(oracleDir, `${parsed.map}.bsp`);
            writeFileSync(bspPath, resolved.mapBytes);
            const cmdMsec = opts.clFps ? Math.max(1, Math.min(255, Math.round(1000 / opts.clFps))) : 8;
            const resume = opts.resume ? loadReplayResume(opts.resume, parsed.map, opts.resumeFrame) : undefined;
            const coreOptions = {
              id,
              game: resolved.game,
              map: parsed.map,
              protocol: parsed.protocol,
              bspPath,
              points: parsed.points,
              clFps: opts.clFps,
              skill: opts.skill ?? 0,
              god: opts.god,
              initialState: resolveResumeInitialState(seed.initialState, resume),
              resume,
              verbose: true,
            };
            const optimized = opts.optimizer === 'anneal'
              ? await optimizeDemoAgainstCOracle({ ...coreOptions, maxTicks: recordOpts.maxTicks, windowSec: opts.windowSec, iterations: opts.optIters })
              : await recedingHorizonOptimizeAgainstCOracle({
                ...coreOptions,
                maxFrames: recordOpts.maxTicks !== undefined ? Math.ceil((recordOpts.maxTicks * cmdMsec) / 100) : undefined,
                demo: parsed.demo,
                itersPerFrame: opts.optIters,
                horizonFrames: opts.horizonFrames,
              });
            route = {
              ...seed,
              start: `${optimized.route.start.origin.x},${optimized.route.start.origin.y},${optimized.route.start.origin.z},${optimized.route.start.yaw}`,
              lines: optimized.route.lines,
              medianError: optimized.medianErr3d,
              maxError: optimized.maxErr3d,
              tickMs: optimized.route.tickMs,
              ruleset: 'v321',
              skill: optimized.route.skill,
              initialState: optimized.route.initialState,
            };
            oracleSummary = `, endErr=${optimized.endErr3d.toFixed(2)}, HP=${optimized.endHealth}, exited=${optimized.exited}`;
          } finally {
            rmSync(oracleDir, { recursive: true, force: true });
          }
        } else {
          route = opts.optimize
            ? optimizeDemoUsercmds({ ...recordOpts, iterations: opts.optIters })
            : recordDemoUsercmds(recordOpts);
        }
      } catch (err) {
        if (process.env.Q2DEMO_DEBUG) console.error(err);
        console.error(`SKIP  ${demo.source}: failed to record usercmds (${err instanceof Error ? err.message : String(err)})`);
        skipped++;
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
      if (opts.verify && tempVerifyDir) {
        writeFileSync(join(tempVerifyDir, routeFileName), txtContent, 'utf8');
        if (resolved.pakPath) {
          verifyPaks[routeFileName] = resolved.pakPath;
        } else {
          const synthPak = join(tempVerifyDir, `${id}.pak`);
          writeSingleEntryPak(synthPak, `maps/${parsed.map}.bsp`, resolved.mapBytes);
          verifyPaks[routeFileName] = synthPak;
        }
      }

      console.log(
        `${opts.dryRun ? 'DRY  ' : 'WROTE'} ${outPath}  (${resolved.game}/${route.map}, proto ${route.protocol}, ${route.lines.length} ticks, medErr=${route.medianError.toFixed(1)}, maxErr=${route.maxError.toFixed(1)}${oracleSummary})`,
      );
      converted++;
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
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.stack : err);
    process.exitCode = 1;
  });
}

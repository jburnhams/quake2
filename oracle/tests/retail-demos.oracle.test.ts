/**
 * Committed 40 Hz usercmd routes extracted from the 14 retail & expansion demos (protocols 26, 31,
 * 32, 34 across baseq2, xatrix, rogue, zaero, jugfull) in `oracle/tests/demo-routes/*.txt`.
 *
 * Each test checks whether the required map is present in Q2_GAMEDIR (~/.local/share/quake2) and
 * skips cleanly when absent (e.g. in CI). When present, it replays every committed usercmd tick
 * through LocalHost on that map.
 *
 * Set WRITE_DEMO_ROUTES=1 locally to regenerate `oracle/tests/demo-routes/*.txt` from the demos.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { applyReplayInitialState, findRandomValidStart, formatStartPose, LocalHost } from '@quake2ts/server';
import { deserializeReplay, type ReplayInitialState, type ReplaySession } from '@quake2ts/shared';
import { BUILD_DIR, FULL_PAK_PATH, RETAIL_GAMEDIR, retailPakPath } from './oracle';
import { demoPointsFromBuffer, discoverRetailDemos, readRetailMapBytes, recordDemoUsercmds } from './demoroute';
import { routeCommand } from './route';
import { compareRuns } from './compare';
import { runRerelease, runTsGame } from './rgame';

export const DEMO_ROUTES_DIR = process.env.ROUTES_DIR
  ? resolve(process.env.ROUTES_DIR)
  : resolve(__dirname, 'demo-routes');

interface DemoRouteHeader {
  map: string;
  game: string;
  seed: number;
  start: string;
  god: boolean;
  hunt: boolean;
  nomonsters: boolean;
  source?: string;
  protocol?: number;
}

const pakCache = new Map<string, PakArchive>();
function readFromPakCached(pakPath: string, mapPath: string): Uint8Array | undefined {
  if (!existsSync(pakPath)) return undefined;
  let pak = pakCache.get(pakPath);
  if (!pak) {
    const buf = readFileSync(pakPath);
    pak = PakArchive.fromArrayBuffer(pakPath, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    pakCache.set(pakPath, pak);
  }
  try {
    return pak.readFile(mapPath);
  } catch {
    return undefined;
  }
}

function readRetailMap(game: string, map: string): Uint8Array | undefined {
  return readRetailMapBytes(game, `maps/${map}.bsp`) ?? readFromPakCached(FULL_PAK_PATH, `maps/${map}.bsp`);
}

function retailPakForMap(game: string, map: string): string | undefined {
  const mapPath = `maps/${map}.bsp`;
  const candidates = [
    ...(game === 'baseq2' ? [retailPakPath('baseq2', 'pak0.pak')] : [retailPakPath(game, 'pak0.pak'), retailPakPath('baseq2', 'pak0.pak')]),
    ...(game === 'baseq2' ? [FULL_PAK_PATH] : []),
  ];
  for (const p of candidates) {
    if (readFromPakCached(p, mapPath)) return p;
  }
  return undefined;
}

function replayToRouteLines(session: ReplaySession): string[] {
  return session.frames.map((f) => {
    const c = f.cmd;
    const base = [
      c.msec,
      c.buttons,
      c.angles.x,
      c.angles.y,
      c.angles.z,
      c.forwardmove,
      c.sidemove,
      c.upmove,
    ].join(' ');
    return f.commands && f.commands.length > 0 ? `${base} | ${f.commands.join(' | ')}` : base;
  });
}

function parseRouteFile(filePath: string): {
  header: DemoRouteHeader;
  lines: string[];
  isQ2Rep: boolean;
  initialState?: ReplayInitialState;
} {
  const text = readFileSync(filePath, 'utf8');
  if (filePath.endsWith('.q2rep.json') || filePath.endsWith('.q2rep')) {
    const session = deserializeReplay(text);
    const s = session.metadata.start;
    const start = s ? `${s.origin.x},${s.origin.y},${s.origin.z},${s.yaw}` : '0,0,0,0';
    return {
      header: {
        map: session.metadata.map,
        game: session.metadata.game ?? 'baseq2',
        seed: session.metadata.seed ?? 1,
        start,
        god: session.metadata.god ?? true,
        hunt: false,
        nomonsters: false,
        source: session.metadata.source,
        protocol: session.dm2?.protocol,
      },
      lines: replayToRouteLines(session),
      isQ2Rep: true,
      initialState: session.metadata.initialState,
    };
  }
  const raw = text.split(/\r?\n/);
  let header: DemoRouteHeader | null = null;
  const lines: string[] = [];
  for (const line of raw) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('# fuzz ')) {
      header = JSON.parse(trimmed.slice('# fuzz '.length)) as DemoRouteHeader;
      continue;
    }
    if (trimmed.startsWith('#')) continue;
    lines.push(trimmed);
  }
  if (!header) throw new Error(`Missing # fuzz header in ${filePath}`);
  return { header, lines, isQ2Rep: false };
}

const MAX_TICKS = Number(process.env.DEMO_ROUTE_TICKS ?? 600);

describe.skipIf(!process.env.WRITE_DEMO_ROUTES)('generate committed demo usercmd routes', () => {
  const demos = discoverRetailDemos();
  for (const spec of demos) {
    it(`writes demo-routes/${spec.id}.txt from ${spec.game}/${spec.demoPath}`, () => {
      const demoBytes = spec.readDemoBytes();
      const parsed = demoPointsFromBuffer(
        demoBytes.buffer.slice(demoBytes.byteOffset, demoBytes.byteOffset + demoBytes.byteLength) as ArrayBuffer,
      );
      const mapBytes = spec.readMapBytes(parsed.mapPath);
      expect(mapBytes, `map ${parsed.mapPath} missing`).toBeDefined();

      const route = recordDemoUsercmds({
        id: spec.id,
        game: spec.game,
        map: parsed.map,
        protocol: parsed.protocol,
        mapBytes: mapBytes!,
        points: parsed.points,
        maxTicks: MAX_TICKS,
      });

      mkdirSync(DEMO_ROUTES_DIR, { recursive: true });
      const meta: DemoRouteHeader = {
        map: route.map,
        game: route.game,
        seed: 0,
        start: route.start,
        god: true,
        hunt: false,
        nomonsters: false,
        source: `${spec.game}/${spec.demoPath}`,
        protocol: route.protocol,
      };
      const content = [
        `# fuzz ${JSON.stringify(meta)}`,
        `# 40 Hz usercmds steered along ${spec.game}/${spec.demoPath} (protocol ${route.protocol})`,
        ...route.lines,
      ].join('\n');
      writeFileSync(join(DEMO_ROUTES_DIR, `${route.id}.txt`), `${content}\n`);
    }, 60_000);
  }
});

const committedFiles = existsSync(DEMO_ROUTES_DIR)
  ? readdirSync(DEMO_ROUTES_DIR)
      .filter((f) => f.endsWith('.q2rep.json') || f.endsWith('.txt'))
      .sort()
  : [];

describe('committed demo usercmd routes', () => {
  it('all committed demo routes have valid headers and 1-25 ms usercmd lines', () => {
    expect(committedFiles.length).toBeGreaterThan(0);
    for (const file of committedFiles) {
      const { header, lines } = parseRouteFile(join(DEMO_ROUTES_DIR, file));
      expect(header.map, file).toBeTruthy();
      expect(header.game, file).toBeTruthy();
      expect(lines.length, file).toBeGreaterThan(100);
      expect(
        lines.every((l) => {
          const parts = l.split('|')[0]!.trim().split(/\s+/);
          if (parts.length !== 8) return false;
          const nums = parts.map(Number);
          const msec = nums[0]!;
          return nums.every((n) => Number.isFinite(n)) && Number.isInteger(msec) && msec >= 1 && msec <= 25;
        }),
        file,
      ).toBe(true);
    }
  });

  for (const file of committedFiles) {
    const filePath = join(DEMO_ROUTES_DIR, file);
    const { header, lines, initialState } = parseRouteFile(filePath);
    const mapBytes = readRetailMap(header.game, header.map);

    it.skipIf(!mapBytes)(`replays ${file} (${header.game}/${header.map}, ${lines.length} ticks)`, () => {
      const mapPath = `maps/${header.map}.bsp`;
      const host = new LocalHost({ readFile: (p) => (p === mapPath ? mapBytes : undefined) });
      host.loadMap(header.map);
      const player = host.player!;
      const [sx, sy, sz, syaw] = header.start.split(',').map(Number);
      player.origin = { x: sx!, y: sy!, z: sz! };
      player.angles = { x: 0, y: syaw!, z: 0 };
      if (header.god) player.flags |= 0x00000010;
      host.map.world.link(player);
      if (initialState) applyReplayInitialState(host, initialState);

      for (let t = 0; t < lines.length; t++) {
        const raw = lines[t]!;
        const parts = raw.split('|');
        for (let k = 1; k < parts.length; k++) {
          const c = parts[k]!.trim();
          if (c) {
            try { host.command(c); } catch { /* ignore */ }
          }
        }
        host.stepClientCmd(routeCommand(raw, t));
      }

      const endPos = host.player!.origin;
      expect(Number.isFinite(endPos.x) && Number.isFinite(endPos.y) && Number.isFinite(endPos.z)).toBe(true);
      host.map.game.shutdown();
    }, 60_000);
  }
});

const OFFICIAL_GAMES = new Set(['baseq2', 'rogue', 'xatrix', 'ctf']);
const RGAME_BIN = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');
const ROUTE_PAKS: Record<string, string> = process.env.ROUTE_PAKS_JSON
  ? (JSON.parse(process.env.ROUTE_PAKS_JSON) as Record<string, string>)
  : {};

describe.skipIf(!process.env.ORACLE_RETAIL_LOCKSTEP || !existsSync(RGAME_BIN))(
  'rerelease C++ lockstep on official retail/expansion demo routes',
  () => {
    for (const file of committedFiles) {
      const filePath = join(DEMO_ROUTES_DIR, file);
      const { header, lines, isQ2Rep } = parseRouteFile(filePath);
      if (!OFFICIAL_GAMES.has(header.game)) continue;
      const pakPath = ROUTE_PAKS[file] ?? retailPakForMap(header.game, header.map);

      it.skipIf(!pakPath)(
        `lockstep ${file} (${header.game}/${header.map}, ${lines.length} ticks)`,
        () => {
          const ticks = Number(process.env.LOCKSTEP_TICKS ?? lines.length);
          let routeArg = filePath;
          let tempDir: string | null = null;
          if (isQ2Rep) {
            tempDir = mkdtempSync(join(tmpdir(), 'q2rep-lockstep-'));
            routeArg = join(tempDir, `${file.replace(/\.q2rep\.json$/, '')}.txt`);
            writeFileSync(routeArg, `# fuzz ${JSON.stringify(header)}\n${lines.join('\n')}\n`, 'utf8');
          }
          try {
            const opts = {
              pakPath,
              route: routeArg,
              god: header.god,
              start: header.start,
              tag: `retail-${file.replace(/\.(q2rep\.json|txt)$/, '')}`,
            };
            const ref = runRerelease(header.map, ticks, opts);
            const ts = runTsGame(header.map, ticks, opts);
            const diffs = compareRuns(ref, ts, { game: true, events: true });
            if (diffs.length > 0) {
              const sample = diffs
                .slice(0, 15)
                .map((d) => `t=${d.tick} [${d.key}] ${d.row}`)
                .join('\n');
              throw new Error(`${file}: ${diffs.length} lockstep diff(s) (first at tick ${diffs[0]!.tick}):\n${sample}`);
            }
            expect(diffs).toEqual([]);
          } finally {
            if (tempDir) rmSync(tempDir, { recursive: true, force: true });
          }
        },
        120_000,
      );
    }
  },
);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function generateFuzzTail(lastLine: string, tailTicks: number, rand: () => number): string[] {
  const parts = lastLine.split(' ').map(Number);
  let pitch = parts[2] ?? 0;
  let yaw = parts[3] ?? 0;
  const fwdChoices = [-300, 0, 300, 400];
  const sideChoices = [-300, 0, 300];
  const out: string[] = [];

  let burstLeft = 0;
  let buttons = 0;
  let fwd = 0;
  let side = 0;
  let up = 0;
  let dYaw = 0;
  let dPitch = 0;

  for (let i = 0; i < tailTicks; i++) {
    if (burstLeft <= 0) {
      burstLeft = 3 + Math.floor(rand() * 13);
      const bRoll = rand();
      buttons = bRoll < 0.30 ? 1 : bRoll < 0.40 ? 2 : 0;
      fwd = fwdChoices[Math.floor(rand() * fwdChoices.length)]!;
      side = sideChoices[Math.floor(rand() * sideChoices.length)]!;
      const uRoll = rand();
      up = uRoll < 0.15 ? 200 : uRoll < 0.25 ? -200 : 0;
      dYaw = (rand() - 0.5) * 24;
      dPitch = (rand() - 0.5) * 8;
    }
    burstLeft--;
    yaw = ((yaw + dYaw + 180) % 360 + 360) % 360 - 180;
    pitch = Math.max(-60, Math.min(60, pitch + dPitch));
    out.push(`25 ${buttons} ${pitch.toFixed(2)} ${yaw.toFixed(2)} 0 ${fwd} ${side} ${up}`);
  }
  return out;
}

describe.skipIf(!process.env.ORACLE_DEMO_FUZZ || !existsSync(RGAME_BIN))(
  'rerelease C++ lockstep demo-prefix + random-input fuzzing',
  () => {
    for (const file of committedFiles) {
      const filePath = join(DEMO_ROUTES_DIR, file);
      const { header, lines } = parseRouteFile(filePath);
      if (!OFFICIAL_GAMES.has(header.game)) continue;
      const pakPath = ROUTE_PAKS[file] ?? retailPakForMap(header.game, header.map);

      it.skipIf(!pakPath)(
        `fuzz ${file} (${header.game}/${header.map})`,
        () => {
          const seedEnv = process.env.FUZZ_SEED;
          const seed =
            seedEnv === 'random'
              ? ((Date.now() ^ hashString(file)) >>> 0)
              : seedEnv
                ? (Number(seedEnv) ^ hashString(file)) >>> 0
                : hashString(file);
          const rand = mulberry32(seed);
          const maxPrefix = Math.min(350, Math.max(50, lines.length - 1));
          const prefixTicks = process.env.FUZZ_PREFIX_TICKS
            ? Number(process.env.FUZZ_PREFIX_TICKS)
            : 50 + Math.floor(rand() * (maxPrefix - 50 + 1));
          const tailTicks = Number(process.env.FUZZ_TAIL_TICKS ?? 150);
          const totalTicks = prefixTicks + tailTicks;

          const prefix = lines.slice(0, prefixTicks);
          const tail = generateFuzzTail(prefix[prefix.length - 1] ?? '25 0 0 0 0 0 0 0', tailTicks, rand);
          mkdirSync(BUILD_DIR, { recursive: true });
          const fuzzRoutePath = join(BUILD_DIR, `fuzz-${file}`);
          const rawHeader = readFileSync(filePath, 'utf8')
            .split('\n')
            .find((l) => l.startsWith('#')) ?? '';
          writeFileSync(fuzzRoutePath, `${rawHeader}\n${[...prefix, ...tail].join('\n')}\n`, 'utf8');

          const opts = {
            pakPath,
            route: fuzzRoutePath,
            god: header.god,
            start: header.start,
            tag: `fuzz-${file.replace(/\.txt$/, '')}`,
          };
          const ref = runRerelease(header.map, totalTicks, opts);
          const ts = runTsGame(header.map, totalTicks, opts);
          const diffs = compareRuns(ref, ts, { game: true, events: true });
          if (diffs.length > 0) {
            const sample = diffs
              .slice(0, 15)
              .map((d) => `t=${d.tick} [${d.key}] ${d.row}`)
              .join('\n');
            throw new Error(
              `${file} (seed=${seed} prefix=${prefixTicks} tail=${tailTicks}): ${diffs.length} lockstep diff(s) (first at tick ${diffs[0]!.tick}):\n${sample}`,
            );
          }
          expect(diffs).toEqual([]);
        },
        120_000,
      );
    }
  },
);

describe.skipIf(!process.env.ORACLE_RANDOM_START_FUZZ || !existsSync(RGAME_BIN))(
  'rerelease C++ lockstep random-start + random-input fuzzing',
  () => {
    const seen = new Set<string>();
    const maps: Array<{ game: string; map: string }> = [];
    if (process.env.FUZZ_MAPS) {
      for (const spec of process.env.FUZZ_MAPS.split(',').map((s) => s.trim()).filter(Boolean)) {
        const [game, map] = spec.includes('/') ? spec.split('/', 2) : ['baseq2', spec];
        if (game && map && !seen.has(`${game}/${map}`)) {
          seen.add(`${game}/${map}`);
          maps.push({ game, map });
        }
      }
    } else {
      for (const file of committedFiles) {
        const { header } = parseRouteFile(join(DEMO_ROUTES_DIR, file));
        if (!OFFICIAL_GAMES.has(header.game)) continue;
        const key = `${header.game}/${header.map}`;
        if (seen.has(key)) continue;
        seen.add(key);
        maps.push({ game: header.game, map: header.map });
      }
    }

    for (const { game, map } of maps) {
      const pakPath = retailPakForMap(game, map);
      it.skipIf(!pakPath)(
        `random-start fuzz ${game}/${map}`,
        () => {
          const mapBytes = readRetailMap(game, map);
          if (!mapBytes) throw new Error(`missing map bytes for ${game}/${map}`);

          const seedEnv = process.env.FUZZ_SEED;
          const seed =
            seedEnv === 'random'
              ? ((Date.now() ^ hashString(`${game}/${map}`)) >>> 0)
              : seedEnv
                ? (Number(seedEnv) ^ hashString(`${game}/${map}`)) >>> 0
                : hashString(`${game}/${map}`);
          const rand = mulberry32(seed);
          const ticks = Number(process.env.FUZZ_TICKS ?? 200);

          const mapPath = `maps/${map}.bsp`;
          const host = new LocalHost({ readFile: (p) => (p === mapPath ? mapBytes : undefined) });
          host.loadMap(map);
          const pose = findRandomValidStart(host, { rand });
          host.map.game.shutdown();

          const startStr = formatStartPose(pose);
          const cmds = generateFuzzTail(`25 0 0 ${pose.yaw.toFixed(2)} 0 0 0 0`, ticks, rand);
          mkdirSync(BUILD_DIR, { recursive: true });
          const routePath = join(BUILD_DIR, `random-start-${game}-${map}.txt`);
          const routeHeader = JSON.stringify({
            map,
            game,
            seed,
            start: startStr,
            god: true,
            hunt: false,
            nomonsters: false,
          });
          writeFileSync(routePath, `# fuzz ${routeHeader}\n${cmds.join('\n')}\n`, 'utf8');

          const opts = {
            pakPath,
            route: routePath,
            god: true,
            start: startStr,
            tag: `randstart-${game}-${map}`,
          };
          const ref = runRerelease(map, ticks, opts);
          const ts = runTsGame(map, ticks, opts);
          const diffs = compareRuns(ref, ts, { game: true, events: true });
          if (diffs.length > 0) {
            const sample = diffs
              .slice(0, 15)
              .map((d) => `t=${d.tick} [${d.key}] ${d.row}`)
              .join('\n');
            throw new Error(
              `${game}/${map} (seed=${seed} start=${startStr} ticks=${ticks}): ${diffs.length} lockstep diff(s) (first at tick ${diffs[0]!.tick}):\n${sample}`,
            );
          }
          expect(diffs).toEqual([]);
        },
        120_000,
      );
    }
  },
);

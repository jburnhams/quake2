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
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import { BUILD_DIR, RETAIL_GAMEDIR, retailPakPath } from './oracle';
import { demoPointsFromBuffer, discoverRetailDemos, recordDemoUsercmds } from './demoroute';
import { routeCommand } from './route';
import { compareRuns } from './compare';
import { runRerelease, runTsGame } from './rgame';

export const DEMO_ROUTES_DIR = resolve(__dirname, 'demo-routes');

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
function readRetailMap(game: string, map: string): Uint8Array | undefined {
  const mapPath = `maps/${map}.bsp`;
  // Check loose map file first (e.g. jugfull/maps/jug2.bsp or baseq2/maps/base64.bsp)
  const loosePath = join(RETAIL_GAMEDIR, game, mapPath);
  if (existsSync(loosePath)) return new Uint8Array(readFileSync(loosePath));

  const tryPak = (g: string, pakName: string): Uint8Array | undefined => {
    const p = retailPakPath(g, pakName);
    if (!existsSync(p)) return undefined;
    let pak = pakCache.get(p);
    if (!pak) {
      const buf = readFileSync(p);
      pak = PakArchive.fromArrayBuffer(p, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      pakCache.set(p, pak);
    }
    try {
      return pak.readFile(mapPath);
    } catch {
      return undefined;
    }
  };

  return tryPak(game, 'pak0.pak') ?? (game !== 'baseq2' ? tryPak('baseq2', 'pak0.pak') : undefined);
}

function retailPakForMap(game: string, map: string): string | undefined {
  const mapPath = `maps/${map}.bsp`;
  for (const g of game === 'baseq2' ? ['baseq2'] : [game, 'baseq2']) {
    const p = retailPakPath(g, 'pak0.pak');
    if (!existsSync(p)) continue;
    let pak = pakCache.get(p);
    if (!pak) {
      const buf = readFileSync(p);
      pak = PakArchive.fromArrayBuffer(p, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      pakCache.set(p, pak);
    }
    try {
      pak.readFile(mapPath);
      return p;
    } catch {
      // not in this pak
    }
  }
  return undefined;
}

function parseRouteFile(filePath: string): { header: DemoRouteHeader; lines: string[] } {
  const raw = readFileSync(filePath, 'utf8').split(/\r?\n/);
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
  return { header, lines };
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
      .filter((f) => f.endsWith('.txt'))
      .sort()
  : [];

describe('committed demo usercmd routes', () => {
  it('all committed demo routes have valid # fuzz headers and 25 ms usercmd lines', () => {
    expect(committedFiles.length).toBeGreaterThan(0);
    for (const file of committedFiles) {
      const { header, lines } = parseRouteFile(join(DEMO_ROUTES_DIR, file));
      expect(header.map, file).toBeTruthy();
      expect(header.game, file).toBeTruthy();
      expect(lines.length, file).toBeGreaterThan(100);
      expect(lines.every((l) => l.split(' ').length === 8 && l.startsWith('25 ')), file).toBe(true);
    }
  });

  for (const file of committedFiles) {
    const filePath = join(DEMO_ROUTES_DIR, file);
    const { header, lines } = parseRouteFile(filePath);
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

      for (let t = 0; t < lines.length; t++) {
        host.frame(routeCommand(lines[t]!, t));
      }

      const endPos = host.player!.origin;
      expect(Number.isFinite(endPos.x) && Number.isFinite(endPos.y) && Number.isFinite(endPos.z)).toBe(true);
      host.map.game.shutdown();
    }, 60_000);
  }
});

const OFFICIAL_GAMES = new Set(['baseq2', 'rogue', 'xatrix', 'ctf']);
const RGAME_BIN = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');

describe.skipIf(!process.env.ORACLE_RETAIL_LOCKSTEP || !existsSync(RGAME_BIN))(
  'rerelease C++ lockstep on official retail/expansion demo routes',
  () => {
    for (const file of committedFiles) {
      const filePath = join(DEMO_ROUTES_DIR, file);
      const { header, lines } = parseRouteFile(filePath);
      if (!OFFICIAL_GAMES.has(header.game)) continue;
      const pakPath = retailPakForMap(header.game, header.map);

      it.skipIf(!pakPath)(
        `lockstep ${file} (${header.game}/${header.map}, ${lines.length} ticks)`,
        () => {
          const ticks = Number(process.env.LOCKSTEP_TICKS ?? lines.length);
          const opts = {
            pakPath,
            route: filePath,
            god: header.god,
            start: header.start,
            tag: `retail-${file.replace(/\.txt$/, '')}`,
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
        },
        120_000,
      );
    }
  },
);

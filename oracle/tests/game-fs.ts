/**
 * Multi-mod Quake II asset filesystem, inventory discovery, and pure-Node PNG diff writer.
 *
 * Mirrors the exact search precedence of `q2ref-soft` and `q2ref-gl`:
 *   1. Optional in-memory override (`overrideMap`, e.g. procedural fuzzer BSPs)
 *   2. Active mod layer (`<basedir>/<game>`, when `game !== 'baseq2'`), then `<basedir>/baseq2`:
 *      - Loose file exact path, then lowercase fallback
 *      - Loaded PAKs highest priority first: `pak9.pak`..`pak0.pak`, then extra `*.pak` reverse-lex
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { PakArchive, type SoftFileSource } from '@quake2ts/engine';
import { BUILD_DIR, FULL_PAK_PATH, RETAIL_GAMEDIR } from './oracle';

export const OFFICIAL_RERELEASE_GAMES = new Set(['trial', 'baseq2', 'ctf', 'xatrix', 'rogue']);
export const V321_GAMES = new Set(['trial', 'baseq2']);
export const TRIAL_BASEDIR = resolve(FULL_PAK_PATH, '../..');
export const DEMO_ROUTES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'demo-routes');

export interface GameAssetFsOptions {
  basedir: string;
  game: string;
  singlePak?: string;
  overrideMap?: { vpath: string; bytes: Uint8Array };
  /** When true, mimic id's unmodified 3.21 `qcommon/files.c`: pak0..pak9 only, searched before loose files. */
  id321Fs?: boolean;
}

interface FsLayer {
  name: string;
  dir: string | null;
  paks: { path: string; archive: PakArchive; entriesLower: Map<string, string> }[];
}

export interface DiscoveredMap {
  id: string;
  game: string;
  map: string;
  basedir: string;
  singlePak?: string;
  loosePath?: string;
  officialRerelease: boolean;
  v321: boolean;
}

export interface DiscoveredDemo {
  id: string;
  game: string;
  demoPath: string; // normalized, e.g. "demos/demo1.dm2" or "demos/run/base1.dm2"
  demoArg: string; // argument for `+map <demoArg>` (strips leading "demos/")
  basedir: string;
  singlePak?: string;
  protocol: number | null;
  supported321: boolean;
}

export interface DiscoveredRoute {
  id: string;
  file: string;
  filePath: string;
  game: string;
  map: string;
  officialRerelease: boolean;
  basedir: string;
  singlePak?: string;
  available: boolean;
}

export interface AssetInventory {
  gamedir: string;
  trialAvailable: boolean;
  games: string[];
  maps: DiscoveredMap[];
  demos: DiscoveredDemo[];
  routes: DiscoveredRoute[];
  skippedDirs: { name: string; reason: string }[];
}

const pakCache = new Map<string, { archive: PakArchive; entriesLower: Map<string, string> } | null>();

function normalizeVpath(raw: string): string {
  let s = raw.replace(/\\/g, '/');
  while (s.startsWith('/')) s = s.slice(1);
  if (s.startsWith('./')) s = s.slice(2);
  return s;
}

function isPackFile(filePath: string): boolean {
  try {
    const fd = openSync(filePath, 'r');
    try {
      const hdr = Buffer.alloc(12);
      const n = readSync(fd, hdr, 0, 12, 0);
      if (n !== 12) return false;
      if (hdr.toString('ascii', 0, 4) !== 'PACK') return false;
      const dirOff = hdr.readInt32LE(4);
      const dirLen = hdr.readInt32LE(8);
      return dirOff >= 0 && dirLen >= 0 && dirLen % 64 === 0;
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

function loadPakCached(pakPath: string): { archive: PakArchive; entriesLower: Map<string, string> } | null {
  if (pakCache.has(pakPath)) return pakCache.get(pakPath)!;
  if (!existsSync(pakPath) || !isPackFile(pakPath)) {
    pakCache.set(pakPath, null);
    return null;
  }
  try {
    const buf = readFileSync(pakPath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const archive = PakArchive.fromArrayBuffer(pakPath, ab);
    const entriesLower = new Map<string, string>();
    for (const entry of archive.listEntries()) {
      const norm = normalizeVpath(entry.name);
      entriesLower.set(norm.toLowerCase(), entry.name);
    }
    const loaded = { archive, entriesLower };
    pakCache.set(pakPath, loaded);
    return loaded;
  } catch {
    pakCache.set(pakPath, null);
    return null;
  }
}

function isNumberedPak(name: string): boolean {
  return /^pak[0-9]\.pak$/i.test(name);
}

function loadDirLayer(name: string, dirPath: string, id321Fs = false): FsLayer | null {
  if (!existsSync(dirPath)) return null;
  try {
    if (!statSync(dirPath).isDirectory()) return null;
  } catch {
    return null;
  }

  const entries = readdirSync(dirPath);
  const extras = id321Fs
    ? []
    : entries
        .filter((e) => e.toLowerCase().endsWith('.pak') && !isNumberedPak(e))
        .sort((a, b) => {
          const la = a.toLowerCase();
          const lb = b.toLowerCase();
          return la < lb ? -1 : la > lb ? 1 : 0;
        });

  const pakPaths: string[] = [];
  for (const e of extras) pakPaths.push(join(dirPath, e));
  for (let i = 0; i <= 9; i++) {
    const candidate = join(dirPath, `pak${i}.pak`);
    if (existsSync(candidate)) pakPaths.push(candidate);
  }

  const paks: FsLayer['paks'] = [];
  for (const p of pakPaths) {
    const loaded = loadPakCached(p);
    if (loaded) paks.push({ path: p, ...loaded });
  }
  return { name, dir: dirPath, paks };
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function parseDm2Protocol(bytes: Uint8Array): number | null {
  if (bytes.length < 9) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  for (let blk = 0; blk < 6; blk++) {
    if (pos + 5 > bytes.length) break;
    const len = view.getInt32(pos, true);
    pos += 4;
    if (len <= 0) break;
    if (bytes[pos] === 12 && pos + 5 <= bytes.length) {
      // svc_serverdata = 12, followed by int32 protocol (do not require full block in header slice)
      const proto = view.getInt32(pos + 1, true);
      return proto > 0 && proto < 200 ? proto : null;
    }
    if (pos + len > bytes.length) break;
    pos += len;
  }
  return null;
}

function readDm2HeaderFromLoose(filePath: string): Uint8Array | null {
  try {
    const fd = openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(4096);
      const n = readSync(fd, buf, 0, 4096, 0);
      return new Uint8Array(buf.buffer, buf.byteOffset, n);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

function readDm2HeaderFromPak(pakPath: string, entryName: string): Uint8Array | null {
  const loaded = loadPakCached(pakPath);
  if (!loaded) return null;
  const entry = loaded.archive.getEntry(entryName);
  if (!entry) return null;
  try {
    const fd = openSync(pakPath, 'r');
    try {
      const len = Math.min(entry.length, 4096);
      const buf = Buffer.alloc(len);
      const n = readSync(fd, buf, 0, len, entry.offset);
      return new Uint8Array(buf.buffer, buf.byteOffset, n);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

export class GameAssetFs implements SoftFileSource {
  readonly basedir: string;
  readonly game: string;
  readonly singlePak?: string;
  private readonly overrideMap?: { vpathLower: string; bytes: Uint8Array };
  private readonly id321Fs: boolean;
  private readonly layers: FsLayer[];
  private readonly diskMapCache = new Map<string, { file: string; bytes: Uint8Array }>();

  constructor(options: GameAssetFsOptions) {
    this.basedir = options.basedir;
    this.game = options.game;
    this.singlePak = options.singlePak;
    this.id321Fs = options.id321Fs ?? false;
    if (options.overrideMap) {
      this.overrideMap = {
        vpathLower: normalizeVpath(options.overrideMap.vpath).toLowerCase(),
        bytes: options.overrideMap.bytes,
      };
    }

    this.layers = [];
    if (options.singlePak) {
      const loaded = loadPakCached(options.singlePak);
      if (loaded) {
        this.layers.push({
          name: options.game,
          dir: null,
          paks: [{ path: options.singlePak, ...loaded }],
        });
      }
    } else {
      if (options.game && options.game.toLowerCase() !== 'baseq2') {
        const modLayer = loadDirLayer(options.game, join(options.basedir, options.game), this.id321Fs);
        if (modLayer) this.layers.push(modLayer);
      }
      const baseLayer = loadDirLayer('baseq2', join(options.basedir, 'baseq2'), this.id321Fs);
      if (baseLayer) this.layers.push(baseLayer);
    }
  }

  private findLoosePath(layer: FsLayer, norm: string): string | null {
    if (!layer.dir) return null;
    const exact = join(layer.dir, norm);
    if (existsSync(exact)) {
      try {
        if (statSync(exact).isFile()) return exact;
      } catch {
        // ignore
      }
    }
    // Unmodified 3.21 qcommon/files.c on Linux uses case-sensitive fopen for loose files.
    if (this.id321Fs) return null;
    const low = norm.toLowerCase();
    if (low !== norm) {
      const alt = join(layer.dir, low);
      if (existsSync(alt)) {
        try {
          if (statSync(alt).isFile()) return alt;
        } catch {
          // ignore
        }
      }
    }
    return null;
  }

  readFile(vpath: string): Uint8Array | null {
    const norm = normalizeVpath(vpath);
    if (!norm) return null;
    const low = norm.toLowerCase();

    if (this.overrideMap && this.overrideMap.vpathLower === low) {
      return this.overrideMap.bytes;
    }

    for (const layer of this.layers) {
      if (this.id321Fs) {
        for (let p = layer.paks.length - 1; p >= 0; p--) {
          const pak = layer.paks[p]!;
          const actualName = pak.entriesLower.get(low);
          if (actualName !== undefined) {
            try {
              return pak.archive.readFile(actualName);
            } catch {
              return null;
            }
          }
        }
        const loose = this.findLoosePath(layer, norm);
        if (loose) {
          try {
            return new Uint8Array(readFileSync(loose));
          } catch {
            return null;
          }
        }
      } else {
        const loose = this.findLoosePath(layer, norm);
        if (loose) {
          try {
            return new Uint8Array(readFileSync(loose));
          } catch {
            return null;
          }
        }
        for (let p = layer.paks.length - 1; p >= 0; p--) {
          const pak = layer.paks[p]!;
          const actualName = pak.entriesLower.get(low);
          if (actualName !== undefined) {
            try {
              return pak.archive.readFile(actualName);
            } catch {
              return null;
            }
          }
        }
      }
    }
    return null;
  }

  hasFile(vpath: string): boolean {
    const norm = normalizeVpath(vpath);
    if (!norm) return false;
    const low = norm.toLowerCase();

    if (this.overrideMap && this.overrideMap.vpathLower === low) return true;

    for (const layer of this.layers) {
      if (this.id321Fs) {
        for (let p = layer.paks.length - 1; p >= 0; p--) {
          if (layer.paks[p]!.entriesLower.has(low)) return true;
        }
        if (this.findLoosePath(layer, norm)) return true;
      } else {
        if (this.findLoosePath(layer, norm)) return true;
        for (let p = layer.paks.length - 1; p >= 0; p--) {
          if (layer.paks[p]!.entriesLower.has(low)) return true;
        }
      }
    }
    return false;
  }

  toClientAssets() {
    const has = (name: string) => this.hasFile(name);
    return {
      hasModel: has,
      hasSkin: has,
      hasPic: (name: string) =>
        name.startsWith('/') || name.startsWith('\\') ? has(name.slice(1)) : has(`pics/${name}.pcx`),
      loadFile: (name: string) => this.readFile(name),
    };
  }

  /**
   * Returns an on-disk path and raw bytes for `maps/<mapName>.bsp`.
   * Reuses the loose file path directly when present; otherwise writes atomically to `oracle/build/maps/`.
   */
  extractMapToDisk(mapName: string): { file: string; bytes: Uint8Array } {
    const cached = this.diskMapCache.get(mapName);
    if (cached) return cached;

    const vpath = `maps/${mapName}.bsp`;
    const norm = normalizeVpath(vpath);
    const low = norm.toLowerCase();

    for (const layer of this.layers) {
      const loose = this.findLoosePath(layer, norm);
      if (loose) {
        const res = { file: loose, bytes: new Uint8Array(readFileSync(loose)) };
        this.diskMapCache.set(mapName, res);
        return res;
      }
      for (let p = layer.paks.length - 1; p >= 0; p--) {
        const actualName = layer.paks[p]!.entriesLower.get(low);
        if (actualName !== undefined) {
          const bytes = this.layers[this.layers.indexOf(layer)]!.paks[p]!.archive.readFile(actualName);
          const outDir = join(BUILD_DIR, 'maps');
          mkdirSync(outDir, { recursive: true });
          const safeGame = this.game.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
          const safeMap = mapName.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60);
          const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
          const file = join(outDir, `${safeGame}_${safeMap}_${digest}.bsp`);
          const tmp = `${file}.${process.pid}.tmp`;
          writeFileSync(tmp, bytes);
          renameSync(tmp, file);
          const res = { file, bytes };
          this.diskMapCache.set(mapName, res);
          return res;
        }
      }
    }
    throw new Error(`Map ${vpath} not found in game '${this.game}' (basedir=${this.basedir})`);
  }

  /** CLI arguments for `q2ref-soft` and `q2ref-gl`. */
  softArgs(): string[] {
    if (this.singlePak) return [this.singlePak];
    if (!this.game || this.game.toLowerCase() === 'baseq2') return [this.basedir];
    return [this.basedir, this.game];
  }

  /** CLI basedir arg for `q2demo-soft` (`+set game <game>` when non-baseq2). */
  demoExtraArgs(): string[] {
    if (this.singlePak) return [];
    if (!this.game || this.game.toLowerCase() === 'baseq2') return [];
    return ['+set', 'game', this.game];
  }

  /** Only maps belonging to this game's own layer (not inherited `baseq2` maps). */
  listMapNames(): { name: string; loosePath?: string }[] {
    const primary = this.layers[0];
    if (!primary) return [];
    const seen = new Map<string, { name: string; loosePath?: string }>();

    if (primary.dir) {
      const mapsDir = join(primary.dir, 'maps');
      for (const full of walkFiles(mapsDir)) {
        if (!full.toLowerCase().endsWith('.bsp')) continue;
        const rel = normalizeVpath(relative(mapsDir, full));
        const name = rel.slice(0, -4);
        const key = name.toLowerCase();
        if (!seen.has(key)) seen.set(key, { name, loosePath: full });
      }
    }
    for (let p = primary.paks.length - 1; p >= 0; p--) {
      for (const norm of primary.paks[p]!.entriesLower.values()) {
        const clean = normalizeVpath(norm);
        if (!/^maps\/.+\.bsp$/i.test(clean)) continue;
        const name = clean.slice('maps/'.length, -'.bsp'.length);
        const key = name.toLowerCase();
        if (!seen.has(key)) seen.set(key, { name });
      }
    }
    return [...seen.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }

  /** Only demos belonging to this game's own layer (not inherited `baseq2` demos). */
  listDemoPaths(): { demoPath: string; protocol: number | null }[] {
    const primary = this.layers[0];
    if (!primary) return [];
    const seen = new Map<string, { demoPath: string; protocol: number | null }>();

    if (primary.dir) {
      const demosDir = join(primary.dir, 'demos');
      for (const full of walkFiles(demosDir)) {
        if (!full.toLowerCase().endsWith('.dm2')) continue;
        const rel = normalizeVpath(relative(primary.dir, full));
        const key = rel.toLowerCase();
        if (!seen.has(key)) {
          const hdr = readDm2HeaderFromLoose(full);
          seen.set(key, { demoPath: rel, protocol: hdr ? parseDm2Protocol(hdr) : null });
        }
      }
    }
    for (let p = primary.paks.length - 1; p >= 0; p--) {
      const pak = primary.paks[p]!;
      for (const rawName of pak.entriesLower.values()) {
        const clean = normalizeVpath(rawName);
        if (!clean.toLowerCase().endsWith('.dm2')) continue;
        const key = clean.toLowerCase();
        if (!seen.has(key)) {
          const hdr = readDm2HeaderFromPak(pak.path, rawName);
          seen.set(key, { demoPath: clean, protocol: hdr ? parseDm2Protocol(hdr) : null });
        }
      }
    }
    return [...seen.values()].sort((a, b) => a.demoPath.toLowerCase().localeCompare(b.demoPath.toLowerCase()));
  }

  /** Enumerates available `.md2` or `.sp2` model virtual paths across all layers (deduplicated). */
  listModelPaths(ext: '.md2' | '.sp2'): string[] {
    const seen = new Map<string, string>();
    for (const layer of this.layers) {
      if (layer.dir) {
        const modelsDir = join(layer.dir, 'models');
        for (const full of walkFiles(modelsDir)) {
          if (!full.toLowerCase().endsWith(ext)) continue;
          const rel = normalizeVpath(relative(layer.dir, full));
          if (!seen.has(rel.toLowerCase())) seen.set(rel.toLowerCase(), rel);
        }
      }
      for (let p = layer.paks.length - 1; p >= 0; p--) {
        for (const rawName of layer.paks[p]!.entriesLower.values()) {
          const clean = normalizeVpath(rawName);
          if (!clean.toLowerCase().endsWith(ext)) continue;
          if (!seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
        }
      }
    }
    return [...seen.values()].sort();
  }
}

export function discoverAllAssets(gamedir = RETAIL_GAMEDIR): AssetInventory {
  const games: string[] = [];
  const maps: DiscoveredMap[] = [];
  const demos: DiscoveredDemo[] = [];
  const skippedDirs: { name: string; reason: string }[] = [];
  const trialAvailable = existsSync(FULL_PAK_PATH);

  const registerGame = (game: string, basedir: string, singlePak?: string) => {
    const fs = new GameAssetFs({ basedir, game, singlePak });
    const gMaps = fs.listMapNames();
    const gDemos = fs.listDemoPaths();
    games.push(game);
    for (const m of gMaps) {
      maps.push({
        id: `${game}/${m.name}`,
        game,
        map: m.name,
        basedir,
        singlePak,
        loosePath: m.loosePath,
        officialRerelease: OFFICIAL_RERELEASE_GAMES.has(game),
        v321: V321_GAMES.has(game),
      });
    }
    for (const d of gDemos) {
      const demoArg = d.demoPath.replace(/^demos\//i, '');
      const stem = demoArg.replace(/\.dm2$/i, '').replace(/[\\/]+/g, '_');
      demos.push({
        id: `${game}-${stem}`,
        game,
        demoPath: d.demoPath,
        demoArg,
        basedir,
        singlePak,
        protocol: d.protocol,
        supported321: d.protocol !== null && d.protocol >= 26 && d.protocol <= 34,
      });
    }
  };

  if (trialAvailable) {
    registerGame('trial', TRIAL_BASEDIR, FULL_PAK_PATH);
  }

  if (existsSync(gamedir)) {
    const subdirs = readdirSync(gamedir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

    for (const name of subdirs) {
      const dirPath = join(gamedir, name);
      const topEntries = readdirSync(dirPath);
      const hasValidPak = topEntries.some(
        (e) => e.toLowerCase().endsWith('.pak') && isPackFile(join(dirPath, e)),
      );
      const hasLooseMaps =
        existsSync(join(dirPath, 'maps')) &&
        walkFiles(join(dirPath, 'maps')).some((f) => f.toLowerCase().endsWith('.bsp'));
      const hasLooseDemos =
        existsSync(join(dirPath, 'demos')) &&
        walkFiles(join(dirPath, 'demos')).some((f) => f.toLowerCase().endsWith('.dm2'));

      if (!hasValidPak && !hasLooseMaps && !hasLooseDemos) {
        const hasPkz = topEntries.some((e) => e.toLowerCase().endsWith('.pkz'));
        skippedDirs.push({
          name,
          reason: hasPkz ? 'contains .pkz zip archives (not PACK .pak)' : 'no valid .pak, maps/*.bsp, or demos/*.dm2',
        });
        continue;
      }
      registerGame(name, gamedir);
    }
  }

  const routes: DiscoveredRoute[] = [];
  if (existsSync(DEMO_ROUTES_DIR)) {
    const files = readdirSync(DEMO_ROUTES_DIR)
      .filter((f) => f.endsWith('.q2rep.json'))
      .sort();
    for (const file of files) {
      const filePath = join(DEMO_ROUTES_DIR, file);
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        const meta = parsed.metadata ?? {};
        const game = String(meta.game ?? 'baseq2');
        const map = String(meta.map ?? '');
        const officialRerelease = OFFICIAL_RERELEASE_GAMES.has(game);
        let basedir = gamedir;
        let singlePak: string | undefined;
        let available = false;

        if (game === 'baseq2' && existsSync(join(gamedir, 'baseq2'))) {
          const fs = new GameAssetFs({ basedir: gamedir, game: 'baseq2' });
          available = fs.hasFile(`maps/${map}.bsp`);
        } else if (games.includes(game)) {
          const fs = new GameAssetFs({ basedir: gamedir, game });
          available = fs.hasFile(`maps/${map}.bsp`);
        }
        if (!available && trialAvailable) {
          const trialFs = new GameAssetFs({ basedir: TRIAL_BASEDIR, game: 'trial', singlePak: FULL_PAK_PATH });
          if (trialFs.hasFile(`maps/${map}.bsp`)) {
            basedir = TRIAL_BASEDIR;
            singlePak = FULL_PAK_PATH;
            available = true;
          }
        }
        routes.push({
          id: file.replace(/\.q2rep\.json$/, ''),
          file,
          filePath,
          game,
          map,
          officialRerelease,
          basedir,
          singlePak,
          available,
        });
      } catch {
        // skip unreadable route files
      }
    }
  }

  return { gamedir, trialAvailable, games, maps, demos, routes, skippedDirs };
}

// ---------------------------------------------------------------------------
// Pure-Node PNG encoder & visual diff writer (uses node:zlib, zero extra deps)
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tagAndData = Buffer.alloc(4 + data.length);
  tagAndData.write(type, 0, 4, 'ascii');
  data.copy(tagAndData, 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(tagAndData), 0);
  return Buffer.concat([len, tagAndData, crc]);
}

export function writeRgbaPng(filePath: string, width: number, height: number, rgba: Uint8Array): void {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = deflateSync(raw, { level: 6 });
  const png = Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, png);
}

export function indexedToRgba(pixels: Uint8Array, paletteRgb: Uint8Array): Uint8Array {
  const rgba = new Uint8Array(pixels.length * 4);
  for (let i = 0; i < pixels.length; i++) {
    const idx = pixels[i]! * 3;
    const o = i * 4;
    rgba[o] = paletteRgb[idx] ?? 0;
    rgba[o + 1] = paletteRgb[idx + 1] ?? 0;
    rgba[o + 2] = paletteRgb[idx + 2] ?? 0;
    rgba[o + 3] = 255;
  }
  return rgba;
}

export function writeVisualDiffPngs(
  outDir: string,
  width: number,
  height: number,
  cRgba: Uint8Array,
  tsRgba: Uint8Array,
  names: { c?: string; ts?: string; diff?: string } = {},
): { diffPixels: number; totalPixels: number } {
  mkdirSync(outDir, { recursive: true });
  const totalPixels = width * height;
  const diff = new Uint8Array(totalPixels * 4);
  let diffPixels = 0;
  for (let i = 0; i < totalPixels; i++) {
    const o = i * 4;
    const cr = cRgba[o] ?? 0;
    const cg = cRgba[o + 1] ?? 0;
    const cb = cRgba[o + 2] ?? 0;
    const tr = tsRgba[o] ?? 0;
    const tg = tsRgba[o + 1] ?? 0;
    const tb = tsRgba[o + 2] ?? 0;
    if (cr !== tr || cg !== tg || cb !== tb) {
      diffPixels++;
      diff[o] = 255;
      diff[o + 1] = 0;
      diff[o + 2] = 255;
      diff[o + 3] = 255;
    } else {
      const lum = Math.round((0.2126 * cr + 0.7152 * cg + 0.0722 * cb) * 0.35);
      diff[o] = lum;
      diff[o + 1] = lum;
      diff[o + 2] = lum;
      diff[o + 3] = 255;
    }
  }
  writeRgbaPng(join(outDir, names.c ?? 'c.png'), width, height, cRgba);
  writeRgbaPng(join(outDir, names.ts ?? 'ts.png'), width, height, tsRgba);
  writeRgbaPng(join(outDir, names.diff ?? 'diff.png'), width, height, diff);
  return { diffPixels, totalPixels };
}

export function sanitizeTaskId(id: string): string {
  const hash = createHash('sha256').update(id).digest('hex').slice(0, 8);
  const clean = basename(id.replace(/[^a-zA-Z0-9._-]+/g, '_')).slice(0, 100);
  return `${clean}_${hash}`;
}

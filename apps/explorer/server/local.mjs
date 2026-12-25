#!/usr/bin/env node
// Local full-game server for Quake 2 Explorer.
// Serves the built Explorer SPA alongside an on-demand HTTP VFS over a local Quake 2 installation
// (baseq2 + mission packs + mods, both .pak archives and loose files) so Explorer can browse and
// play the entire ~1 GB library without downloading PAKs into browser memory.
//
// Usage:
//   node apps/explorer/server/local.mjs [--gamedir ~/.local/share/quake2] [--dist apps/explorer/dist] [--host 127.0.0.1] [--port 8375]
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const inflateRaw = promisify(zlib.inflateRaw);

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_UTF8_FLAG = 0x0800;
const MAX_ZIP_INFLATE_BYTES = 64 * 1024 * 1024;
const MAX_SYNC_BSP_TITLE_BYTES = 16 * 1024 * 1024;
const ARCHIVE_ZIP_EXTS = new Set(['.pk2', '.pk3', '.pkz']);

/** Code page 437 Unicode mappings for bytes 0x80..0xFF (default ZIP filename encoding when bit 11 is unset). */
const CP437_HIGH = [
  'Ç', 'ü', 'é', 'â', 'ä', 'à', 'å', 'ç', 'ê', 'ë', 'è', 'ï', 'î', 'ì', 'Ä', 'Å',
  'É', 'æ', 'Æ', 'ô', 'ö', 'ò', 'û', 'ù', 'ÿ', 'Ö', 'Ü', '¢', '£', '¥', '₧', 'ƒ',
  'á', 'í', 'ó', 'ú', 'ñ', 'Ñ', 'ª', 'º', '¿', '⌐', '¬', '½', '¼', '¡', '«', '»',
  '░', '▒', '▓', '│', '┤', '╡', '╢', '╖', '╕', '╣', '║', '╗', '╝', '╜', '╛', '┐',
  '└', '┴', '┬', '├', '─', '┼', '╞', '╟', '╚', '╔', '╩', '╦', '╠', '═', '╬', '╧',
  '╨', '╤', '╥', '╙', '╘', '╒', '╓', '╫', '╪', '┘', '┌', '█', '▄', '▌', '▐', '▀',
  'α', 'ß', 'Γ', 'π', 'Σ', 'σ', 'µ', 'τ', 'Φ', 'Θ', 'Ω', 'δ', '∞', 'φ', 'ε', '∩',
  '≡', '±', '≥', '≤', '⌠', '⌡', '÷', '≈', '°', '∙', '·', '√', 'ⁿ', '²', '■', '\u00a0',
];

function decodeZipFilename(buf, flags) {
  if ((flags & ZIP_UTF8_FLAG) !== 0) return buf.toString('utf8');
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80];
  }
  return out;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXPLORER_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(EXPLORER_DIR, '../..');

const KNOWN_GAMES = {
  baseq2: { name: 'Quake II', description: 'Full retail campaign, deathmatch and bonus maps', order: 0 },
  xatrix: { name: 'The Reckoning', description: 'Official Mission Pack 1 (Xatrix)', order: 1 },
  rogue: { name: 'Ground Zero', description: 'Official Mission Pack 2 (Rogue)', order: 2 },
  ctf: { name: 'Capture the Flag', description: 'Threewave CTF maps and assets', order: 3 },
  zaero: { name: 'Zaero', description: 'Unofficial Mission Pack (Team Evolve)', order: 4 },
  jugfull: { name: 'Juggernaut', description: 'The New Story for Quake II (Canopy Games)', order: 5 },
  smd: { name: 'Strogg Must Die', description: 'Single-player campaign mod', order: 6 },
  q2dq2: { name: 'Quake II Done Quick 2', description: 'Full campaign Hard speedrun demos and recams (Q2dQ2)', order: 7 },
  action: { name: 'Action Quake 2', description: 'Realistic urban & outdoor action maps and assets', order: 8 },
  berserker: { name: 'Berserker@Quake2', description: 'HD retextures, skyboxes, feature samples and classic arena remakes', order: 9 },
  quake4: { name: 'Quake 4 Demake', description: '37-map Quake 4 campaign recreated in Quake II', order: 10 },
  pball: { name: 'Digital Paint: Paintball 2', description: 'Standalone bright outdoor paintball arenas and castles', order: 11 },
  roarke: { name: 'Dawn of Darkness', description: 'Medieval fantasy total conversion for Quake II', order: 12 },
  dday: { name: 'D-Day: Normandy', description: 'WWII Normandy beach and countryside battles', order: 13 },
  '007': { name: '007: Quake II', description: 'James Bond / GoldenEye-inspired total conversion', order: 14 },
  demo: { name: 'Quake II Demo', description: 'Shareware demo (demo1)', order: 99 },
};

const ALLOWED_LOOSE_EXTS = new Set([
  '.bsp', '.wal', '.pcx', '.tga', '.png', '.jpg', '.jpeg', '.webp', '.md2', '.md3', '.sp2',
  '.wav', '.ogg', '.dm2', '.q2rep', '.json', '.cin', '.lst', '.txt', '.ent', '.shader', '.def',
  '.lit', '.fx', '.mtr',
]);
const SKIPPED_LOOSE_DIRS = new Set(['save', 'scrnshot', 'screenshots', 'logs', 'backup', 'cache']);
const ASSET_SUBDIRS = new Set(['maps', 'models', 'textures', 'sound', 'pics', 'sprites', 'demos', 'replays', 'music', 'players', 'video', 'env', 'scripts']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.cfg': 'text/plain; charset=utf-8',
  '.lst': 'text/plain; charset=utf-8',
};

function parseArgs(argv) {
  const args = {
    gamedir: process.env.Q2_GAMEDIR || path.join(os.homedir(), '.local/share/quake2'),
    dist: process.env.Q2_DIST || path.join(EXPLORER_DIR, 'dist'),
    demoPak: process.env.Q2_DEMO_PAK || path.join(REPO_ROOT, 'pak.pak'),
    base: process.env.EXPLORER_BASE || '/quake2/',
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 8375),
    allowedHosts: process.env.ALLOWED_HOSTS ? process.env.ALLOWED_HOSTS.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--gamedir' && v) { args.gamedir = v; i++; }
    else if (k === '--dist' && v) { args.dist = v; i++; }
    else if (k === '--demo-pak' && v) { args.demoPak = v; i++; }
    else if (k === '--base' && v) { args.base = v; i++; }
    else if (k === '--host' && v) { args.host = v; i++; }
    else if (k === '--port' && v) { args.port = Number(v); i++; }
    else if (k === '--allowed-hosts' && v) { args.allowedHosts = v.split(',').map((s) => s.trim()).filter(Boolean); i++; }
  }
  return args;
}

function normalizeBasePrefix(base) {
  if (!base || base === '/') return '';
  const trimmed = base.replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

function isAllowedHost(hostHeader, bindHost, extraHosts) {
  if (!hostHeader) return true;
  // Strip optional :port (handling IPv6 [::1]:port)
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1).toLowerCase()
    : hostHeader.split(':')[0].toLowerCase();
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return true;
  if (bindHost && hostname === bindHost.toLowerCase()) return true;
  if (hostname === 'omarchy' || hostname === 'omarchy.lan' || hostname.endsWith('.jonathanburnhams.com')) return true;
  if (extraHosts?.some((h) => h.toLowerCase() === hostname)) return true;
  return false;
}

function normalizeVfsPath(p) {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

/** Reads a PAK file's directory header without loading the file bodies into RAM. */
function indexPakFile(pakPath, sourceName) {
  const stat = fs.statSync(pakPath);
  const fd = fs.openSync(pakPath, 'r');
  try {
    const header = Buffer.alloc(12);
    if (fs.readSync(fd, header, 0, 12, 0) < 12) return null;
    if (header.toString('ascii', 0, 4) !== 'PACK') return null;
    const dirOffset = header.readInt32LE(4);
    const dirLength = header.readInt32LE(8);
    const count = Math.floor(dirLength / 64);
    const dirBuf = Buffer.alloc(dirLength);
    fs.readSync(fd, dirBuf, 0, dirLength, dirOffset);
    const entries = [];
    for (let i = 0; i < count; i++) {
      const base = i * 64;
      let end = base;
      while (end < base + 56 && dirBuf[end] !== 0) end++;
      const rawName = dirBuf.toString('ascii', base, end);
      const offset = dirBuf.readInt32LE(base + 56);
      const length = dirBuf.readInt32LE(base + 60);
      const vfsPath = normalizeVfsPath(rawName);
      if (!vfsPath) continue;
      entries.push({
        path: vfsPath,
        size: length,
        sourceName,
        kind: 'pak',
        filePath: pakPath,
        offset,
      });
    }
    return { name: sourceName, files: entries.length, bytes: stat.size, entries };
  } finally {
    fs.closeSync(fd);
  }
}

/** Recursively indexes loose game asset files inside a game directory (skipping saves, configs, and binaries). */
function indexLooseFiles(dirPath, sourceName) {
  const entries = [];
  let totalBytes = 0;
  function walk(absDir, relPrefix) {
    for (const dirent of fs.readdirSync(absDir, { withFileTypes: true })) {
      const abs = path.join(absDir, dirent.name);
      const rel = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        if (SKIPPED_LOOSE_DIRS.has(dirent.name.toLowerCase())) continue;
        walk(abs, rel);
      } else if (dirent.isFile()) {
        const ext = path.extname(dirent.name).toLowerCase();
        if (!ALLOWED_LOOSE_EXTS.has(ext)) continue;
        const stat = fs.statSync(abs);
        totalBytes += stat.size;
        entries.push({
          path: normalizeVfsPath(rel),
          size: stat.size,
          sourceName,
          kind: 'loose',
          filePath: abs,
          offset: 0,
        });
      }
    }
  }
  walk(dirPath, '');
  return { name: sourceName, files: entries.length, bytes: totalBytes, entries };
}

/** Reads a ZIP (.pk2/.pk3/.pkz) central directory from the tail without loading file bodies into RAM. */
function indexZipFile(zipPath, sourceName) {
  const stat = fs.statSync(zipPath);
  if (stat.size < 22) return null;
  const fd = fs.openSync(zipPath, 'r');
  try {
    const tailSize = Math.min(stat.size, 65557);
    const tailStart = stat.size - tailSize;
    const tail = Buffer.alloc(tailSize);
    fs.readSync(fd, tail, 0, tailSize, tailStart);
    let eocdOffset = -1;
    for (let i = tailSize - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === ZIP_EOCD_SIG) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset === -1) return null;
    const entryCount = tail.readUInt16LE(eocdOffset + 10);
    const dirSize = tail.readUInt32LE(eocdOffset + 12);
    const dirOffset = tail.readUInt32LE(eocdOffset + 16);
    const absEocd = tailStart + eocdOffset;
    const shift = absEocd - dirSize - dirOffset;
    if (shift < 0 || dirOffset + shift < 0 || dirOffset + shift + dirSize > stat.size) return null;

    const dirBuf = Buffer.alloc(dirSize);
    fs.readSync(fd, dirBuf, 0, dirSize, dirOffset + shift);
    const entries = [];
    let at = 0;
    for (let i = 0; i < entryCount && at + 46 <= dirSize; i++) {
      if (dirBuf.readUInt32LE(at) !== ZIP_CD_SIG) break;
      const flags = dirBuf.readUInt16LE(at + 8);
      const method = dirBuf.readUInt16LE(at + 10);
      const compressedSize = dirBuf.readUInt32LE(at + 20);
      const size = dirBuf.readUInt32LE(at + 24);
      const nameLen = dirBuf.readUInt16LE(at + 28);
      const extraLen = dirBuf.readUInt16LE(at + 30);
      const commentLen = dirBuf.readUInt16LE(at + 32);
      const localHeaderOffset = dirBuf.readUInt32LE(at + 42) + shift;
      const rawName = decodeZipFilename(dirBuf.subarray(at + 46, at + 46 + nameLen), flags);
      at += 46 + nameLen + extraLen + commentLen;
      if (rawName.endsWith('/') || rawName.endsWith('\\')) continue;
      if (method !== 0 && method !== 8) continue;
      const vfsPath = normalizeVfsPath(rawName);
      if (!vfsPath) continue;
      entries.push({
        path: vfsPath,
        size,
        compressedSize,
        method,
        localHeaderOffset,
        dataOffset: null,
        sourceName,
        kind: 'zip',
        filePath: zipPath,
        offset: 0,
      });
    }
    return { name: sourceName, files: entries.length, bytes: stat.size, entries };
  } finally {
    fs.closeSync(fd);
  }
}

function resolveZipDataOffsetSync(fd, entry) {
  if (entry.dataOffset !== null) return entry.dataOffset;
  const header = Buffer.alloc(30);
  if (fs.readSync(fd, header, 0, 30, entry.localHeaderOffset) < 30) return -1;
  if (header.readUInt32LE(0) !== ZIP_LOCAL_SIG) return -1;
  const nameLen = header.readUInt16LE(26);
  const extraLen = header.readUInt16LE(28);
  entry.dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;
  return entry.dataOffset;
}

async function resolveZipDataOffset(fh, entry) {
  if (entry.dataOffset !== null) return entry.dataOffset;
  const header = Buffer.alloc(30);
  const { bytesRead } = await fh.read(header, 0, 30, entry.localHeaderOffset);
  if (bytesRead < 30 || header.readUInt32LE(0) !== ZIP_LOCAL_SIG) return -1;
  const nameLen = header.readUInt16LE(26);
  const extraLen = header.readUInt16LE(28);
  entry.dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;
  return entry.dataOffset;
}

/** Reads bytes for one indexed entry from disk (byte-range seek for PAK/stored ZIP, inflate for deflated ZIP, direct read for loose). */
async function readEntryBytes(entry, maxBytes = null) {
  const length = maxBytes !== null ? Math.min(entry.size, maxBytes) : entry.size;
  if (length <= 0) return Buffer.alloc(0);
  if (entry.kind === 'loose' && maxBytes === null) {
    return fsp.readFile(entry.filePath);
  }
  const fh = await fsp.open(entry.filePath, 'r');
  try {
    if (entry.kind === 'zip') {
      if (entry.size > MAX_ZIP_INFLATE_BYTES || entry.compressedSize > MAX_ZIP_INFLATE_BYTES) {
        throw new Error(`ZIP entry exceeds size limit (${MAX_ZIP_INFLATE_BYTES} bytes): ${entry.path}`);
      }
      const dataOffset = await resolveZipDataOffset(fh, entry);
      if (dataOffset < 0) throw new Error(`Invalid ZIP local header for ${entry.path}`);
      if (entry.method === 0) {
        const toRead = Math.min(entry.compressedSize, length);
        const buf = Buffer.alloc(toRead);
        let read = 0;
        while (read < toRead) {
          const res = await fh.read(buf, read, toRead - read, dataOffset + read);
          if (res.bytesRead === 0) break;
          read += res.bytesRead;
        }
        return read === toRead ? buf : buf.subarray(0, read);
      }
      const comp = Buffer.alloc(entry.compressedSize);
      let read = 0;
      while (read < entry.compressedSize) {
        const res = await fh.read(comp, read, entry.compressedSize - read, dataOffset + read);
        if (res.bytesRead === 0) break;
        read += res.bytesRead;
      }
      const inflated = await inflateRaw(read === comp.length ? comp : comp.subarray(0, read), {
        maxOutputLength: MAX_ZIP_INFLATE_BYTES,
      });
      return maxBytes !== null && inflated.length > maxBytes ? inflated.subarray(0, maxBytes) : inflated;
    }
    const buf = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const res = await fh.read(buf, read, length - read, entry.offset + read);
      if (res.bytesRead === 0) break;
      read += res.bytesRead;
    }
    return read === length ? buf : buf.subarray(0, read);
  } finally {
    await fh.close();
  }
}

/** Sanitizes Quake II / Paintball 2 worldspawn titles (color escapes, NBSP, literal `\n`, control bytes). */
export function sanitizeWorldspawnTitle(raw) {
  return raw
    .replace(/[\x86-\x89]./g, '')
    .replace(/\xa0/g, ' ')
    .replace(/\\n/g, ' ')
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseWorldspawnTitle(text) {
  const firstBlockEnd = text.indexOf('}');
  const worldspawn = firstBlockEnd === -1 ? text : text.slice(0, firstBlockEnd);
  const match = worldspawn.match(/"message"\s+"([^"]+)"/i);
  if (!match) return null;
  const cleaned = sanitizeWorldspawnTitle(match[1]);
  return cleaned || null;
}

/** Reads the worldspawn "message" title from a BSP's entities lump without reading the whole map. */
function readBspTitleSync(entry) {
  try {
    const fd = fs.openSync(entry.filePath, 'r');
    try {
      if (entry.kind === 'zip') {
        const dataOffset = resolveZipDataOffsetSync(fd, entry);
        if (dataOffset < 0) return null;
        if (entry.method === 8) {
          if (entry.size > MAX_SYNC_BSP_TITLE_BYTES || entry.compressedSize > MAX_SYNC_BSP_TITLE_BYTES) {
            return null;
          }
          const comp = Buffer.alloc(entry.compressedSize);
          fs.readSync(fd, comp, 0, entry.compressedSize, dataOffset);
          const bsp = zlib.inflateRawSync(comp, { maxOutputLength: MAX_SYNC_BSP_TITLE_BYTES });
          if (bsp.length < 16 || bsp.toString('ascii', 0, 4) !== 'IBSP') return null;
          const entOffset = bsp.readInt32LE(8);
          const entLength = bsp.readInt32LE(12);
          if (entOffset <= 0 || entLength <= 0 || entOffset >= bsp.length) return null;
          const toRead = Math.min(entLength, 4096, bsp.length - entOffset);
          return parseWorldspawnTitle(bsp.subarray(entOffset, entOffset + toRead).toString('latin1'));
        }
        const header = Buffer.alloc(16);
        if (fs.readSync(fd, header, 0, 16, dataOffset) < 16) return null;
        if (header.toString('ascii', 0, 4) !== 'IBSP') return null;
        const entOffset = header.readInt32LE(8);
        const entLength = header.readInt32LE(12);
        if (entOffset <= 0 || entLength <= 0 || entLength > 2 * 1024 * 1024) return null;
        const toRead = Math.min(entLength, 4096);
        const buf = Buffer.alloc(toRead);
        fs.readSync(fd, buf, 0, toRead, dataOffset + entOffset);
        return parseWorldspawnTitle(buf.toString('latin1'));
      }
      const header = Buffer.alloc(16);
      if (fs.readSync(fd, header, 0, 16, entry.offset) < 16) return null;
      if (header.toString('ascii', 0, 4) !== 'IBSP') return null;
      const entOffset = header.readInt32LE(8);
      const entLength = header.readInt32LE(12);
      if (entOffset <= 0 || entLength <= 0 || entLength > 2 * 1024 * 1024) return null;
      // worldspawn is always the first entity; reading the first 4 KB is plenty.
      const toRead = Math.min(entLength, 4096);
      const buf = Buffer.alloc(toRead);
      fs.readSync(fd, buf, 0, toRead, entry.offset + entOffset);
      return parseWorldspawnTitle(buf.toString('latin1'));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** Parses Quake 2's maps.lst (`mapname "Title"`) into a map of lowercase mapname -> title. */
function parseMapsLst(text) {
  const titles = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Za-z0-9_/-]+)\s+"([^"]+)"/);
    if (m) titles.set(m[1].toLowerCase(), m[2].trim());
  }
  return titles;
}

/** Indexes one directory into its ordered list of sources (loose < .pak < .pk2/.pk3/.pkz), matching Quake II's FS_AddGameDirectory. */
function indexGameDir(gameId, dirPath) {
  const dirents = fs.readdirSync(dirPath, { withFileTypes: true });
  const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const pakFiles = dirents
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.pak'))
    .map((d) => d.name)
    .sort(naturalSort);
  const zipFiles = dirents
    .filter((d) => d.isFile() && ARCHIVE_ZIP_EXTS.has(path.extname(d.name).toLowerCase()))
    .map((d) => d.name)
    .sort(naturalSort);

  const sources = [];
  const loose = indexLooseFiles(dirPath, `${gameId}/files`);
  if (loose.files > 0) sources.push(loose);
  for (const pakName of pakFiles) {
    const indexed = indexPakFile(path.join(dirPath, pakName), `${gameId}/${pakName}`);
    if (indexed) sources.push(indexed);
  }
  for (const zipName of zipFiles) {
    const indexed = indexZipFile(path.join(dirPath, zipName), `${gameId}/${zipName}`);
    if (indexed) sources.push(indexed);
  }
  return sources;
}

function isGameDir(dirPath) {
  const dirents = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const d of dirents) {
    if (d.isFile()) {
      const ext = path.extname(d.name).toLowerCase();
      if (ext === '.pak' || ARCHIVE_ZIP_EXTS.has(ext)) return true;
    }
    if (d.isDirectory() && ASSET_SUBDIRS.has(d.name.toLowerCase())) return true;
  }
  return false;
}

/** Builds the complete in-memory index of all discovered games. */
export function buildCatalog({ gamedir, demoPak }) {
  const rawDirs = new Map();
  if (gamedir && fs.existsSync(gamedir)) {
    for (const d of fs.readdirSync(gamedir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const full = path.join(gamedir, d.name);
      if (isGameDir(full)) {
        rawDirs.set(d.name.toLowerCase(), indexGameDir(d.name.toLowerCase(), full));
      }
    }
  }

  if (demoPak && fs.existsSync(demoPak)) {
    const indexed = indexPakFile(demoPak, 'demo/pak.pak');
    if (indexed) rawDirs.set('demo', [indexed]);
  }

  const baseSources = rawDirs.get('baseq2') ?? [];
  const games = new Map();

  for (const [id, ownSources] of rawDirs) {
    const layeredSources = id !== 'baseq2' && id !== 'demo' ? [...baseSources, ...ownSources] : [...ownSources];
    const ownSourceNames = new Set(ownSources.map((s) => s.name));
    const files = new Map();
    for (const src of layeredSources) {
      for (const entry of src.entries) {
        files.set(entry.path, entry);
      }
    }

    // Map titles from maps.lst if present
    let mapTitles = new Map();
    const mapsLst = files.get('maps.lst');
    if (mapsLst && mapsLst.kind === 'loose') {
      try { mapTitles = parseMapsLst(fs.readFileSync(mapsLst.filePath, 'utf8')); } catch {}
    }

    const maps = [];
    const demos = [];
    for (const entry of files.values()) {
      if (entry.path.startsWith('maps/') && entry.path.endsWith('.bsp')) {
        const name = entry.path.slice('maps/'.length, -'.bsp'.length);
        const title = readBspTitleSync(entry) || mapTitles.get(name) || name;
        maps.push({
          name,
          path: entry.path,
          title,
          source: entry.sourceName,
          own: ownSourceNames.has(entry.sourceName),
        });
      } else if (entry.path.endsWith('.dm2')) {
        const name = path.basename(entry.path, '.dm2');
        demos.push({
          name,
          path: entry.path,
          source: entry.sourceName,
          own: ownSourceNames.has(entry.sourceName),
        });
      }
    }
    maps.sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    demos.sort((a, b) => Number(b.own) - Number(a.own) || a.path.localeCompare(b.path));

    const meta = KNOWN_GAMES[id] ?? { name: id, description: `Quake II mod (${id})`, order: 50 };
    const sourcesSummary = layeredSources.map((s) => ({ name: s.name, files: s.files, bytes: s.bytes }));
    const totalBytes = layeredSources.reduce((n, s) => n + s.bytes, 0);

    games.set(id, {
      id,
      name: meta.name,
      description: meta.description,
      order: meta.order,
      fileCount: files.size,
      totalBytes,
      sources: sourcesSummary,
      maps,
      demos,
      files,
    });
  }

  const ordered = [...games.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return { games, ordered };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-cache',
  });
  res.end(body);
}

async function serveStatic(res, distDir, reqPath, demoPak) {
  const clean = reqPath.replace(/^\/+/, '');
  if (clean === 'pak.pak' && demoPak && fs.existsSync(demoPak)) {
    const stat = await fsp.stat(demoPak);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': stat.size, 'cache-control': 'public, max-age=3600' });
    fs.createReadStream(demoPak).pipe(res);
    return;
  }
  const resolvedDist = path.resolve(distDir);
  let target = path.resolve(resolvedDist, clean || 'index.html');
  if (target !== resolvedDist && !target.startsWith(resolvedDist + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  let stat = await fsp.stat(target).catch(() => null);
  if (!stat || stat.isDirectory()) {
    target = path.join(resolvedDist, 'index.html');
    stat = await fsp.stat(target).catch(() => null);
    if (!stat) {
      res.writeHead(404);
      res.end('Explorer dist not built yet. Run pnpm --filter @quake2ts/explorer build.');
      return;
    }
  }
  const ext = path.extname(target).toLowerCase();
  const isAsset = target.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    'content-type': MIME_TYPES[ext] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(target).pipe(res);
}

export function createLocalServer(options) {
  const catalog = buildCatalog(options);
  const catalogPayload = {
    games: catalog.ordered.map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description,
      fileCount: g.fileCount,
      totalBytes: g.totalBytes,
      sources: g.sources,
      maps: g.maps,
      demos: g.demos,
    })),
  };

  const basePrefix = normalizeBasePrefix(options.base ?? '/quake2/');

  const server = http.createServer(async (req, res) => {
    try {
      if (!isAllowedHost(req.headers.host, options.host, options.allowedHosts)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Forbidden host');
        return;
      }

      const url = new URL(req.url || '/', 'http://localhost');
      let pathname = decodeURIComponent(url.pathname);

      // Support both standalone prefixed access (e.g. /quake2/...) and proxy-stripped root access (/...).
      if (basePrefix) {
        if (pathname === basePrefix) {
          res.writeHead(301, { location: `${basePrefix}/${url.search}` });
          res.end();
          return;
        }
        if (pathname.startsWith(`${basePrefix}/`)) {
          pathname = pathname.slice(basePrefix.length);
        }
      }

      if (pathname === '/healthz') {
        sendJson(res, 200, { ok: true, games: catalog.ordered.map((g) => g.id) });
        return;
      }

      if (pathname === '/api/catalog') {
        sendJson(res, 200, catalogPayload);
        return;
      }

      const manifestMatch = pathname.match(/^\/api\/games\/([^/]+)\/manifest$/);
      if (manifestMatch) {
        const game = catalog.games.get(manifestMatch[1].toLowerCase());
        if (!game) {
          sendJson(res, 404, { error: `Unknown game: ${manifestMatch[1]}` });
          return;
        }
        const entries = [];
        for (const e of game.files.values()) {
          entries.push([e.path, e.size, e.sourceName]);
        }
        sendJson(res, 200, { game: game.id, sources: game.sources, entries });
        return;
      }

      const fileMatch = pathname.match(/^\/api\/games\/([^/]+)\/files\/(.+)$/);
      if (fileMatch) {
        const game = catalog.games.get(fileMatch[1].toLowerCase());
        if (!game) {
          res.writeHead(404);
          res.end('Unknown game');
          return;
        }
        const vfsPath = normalizeVfsPath(fileMatch[2]);
        const entry = game.files.get(vfsPath);
        if (!entry) {
          res.writeHead(404);
          res.end(`Not found: ${vfsPath}`);
          return;
        }
        const bytes = await readEntryBytes(entry);
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
          'content-length': bytes.length,
          'cache-control': 'public, max-age=3600',
        });
        res.end(bytes);
        return;
      }

      await serveStatic(res, options.dist, pathname, options.demoPak);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(err instanceof Error ? err.message : String(err));
    }
  });

  return { server, catalog };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const { server, catalog } = createLocalServer(args);
  server.listen(args.port, args.host, () => {
    const summary = catalog.ordered.map((g) => `${g.id} (${g.maps.length} maps, ${g.fileCount} files)`).join(', ');
    console.log(`quake2 local server listening on http://${args.host}:${args.port}`);
    console.log(`gamedir: ${args.gamedir}`);
    console.log(`games: ${summary}`);
  });
}

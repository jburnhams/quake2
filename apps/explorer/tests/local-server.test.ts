// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { parseBsp } from '@quake2ts/formats/bsp';
import { sanitizeWorldspawnTitle } from '../server/titleSanitize.mjs';
import { server as mswServer } from './setup';
// @ts-expect-error ESM server script has no .d.ts
import { buildCatalog, createLocalServer, parseWorldspawnTitle } from '../server/local.mjs';

/** Builds a minimal valid ZIP (.pk2/.pkz) buffer in memory with optional deflate compression. */
function makeZip(entries: Record<string, { data: Buffer | string; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let localOffset = 0;
  const items = Object.entries(entries);
  for (const [name, entry] of items) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? deflateRawSync(raw) : raw;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(localOffset, 42);
    cdParts.push(cd, nameBuf);
    localOffset += local.length + nameBuf.length + payload.length;
  }
  const cdSize = cdParts.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(items.length, 8);
  eocd.writeUInt16LE(items.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, ...cdParts, eocd]);
}

/** Builds a minimal IBSP v38 buffer containing a worldspawn entities lump. */
function makeMinimalBsp(message: string): Buffer {
  const ents = Buffer.from(`{\n"classname" "worldspawn"\n"message" "${message}"\n}\n`, 'latin1');
  const header = Buffer.alloc(8 + 19 * 8);
  header.write('IBSP', 0, 4, 'ascii');
  header.writeInt32LE(38, 4);
  header.writeInt32LE(header.length, 8);
  header.writeInt32LE(ents.length, 12);
  return Buffer.concat([header, ents]);
}

/** Builds a minimal valid Quake II PACK archive buffer in memory. */
function makePak(entries: Record<string, Buffer | string>): Buffer {
  const items = Object.entries(entries).map(([name, val]) => ({
    name,
    data: typeof val === 'string' ? Buffer.from(val, 'utf8') : val,
  }));
  let offset = 12;
  const dir = Buffer.alloc(items.length * 64);
  const chunks: Buffer[] = [Buffer.alloc(12)];
  items.forEach((item, i) => {
    chunks.push(item.data);
    const base = i * 64;
    dir.write(item.name, base, 56, 'ascii');
    dir.writeInt32LE(offset, base + 56);
    dir.writeInt32LE(item.data.length, base + 60);
    offset += item.data.length;
  });
  chunks[0]!.write('PACK', 0, 4, 'ascii');
  chunks[0]!.writeInt32LE(offset, 4);
  chunks[0]!.writeInt32LE(dir.length, 8);
  chunks.push(dir);
  return Buffer.concat(chunks);
}

describe('local full-game server (server/local.mjs)', () => {
  let tmpRoot: string;
  let gamedir: string;
  let distDir: string;
  let siblingPrivateDir: string;
  let server: ReturnType<typeof createLocalServer>['server'];
  let baseUrl: string;

  beforeAll(async () => {
    mswServer.close();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'q2-local-server-'));
    gamedir = path.join(tmpRoot, 'quake2');
    distDir = path.join(tmpRoot, 'dist');
    siblingPrivateDir = path.join(tmpRoot, 'dist-private');

    // Static dist + sibling secret directory (for containment boundary test)
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><title>q2</title>');
    fs.writeFileSync(path.join(distDir, 'assets/app.js'), 'console.log("ok");');
    fs.mkdirSync(siblingPrivateDir, { recursive: true });
    fs.writeFileSync(path.join(siblingPrivateDir, 'secret.txt'), 'top-secret');

    // baseq2 with loose files, pak0, pak1, plus ignored save/config/dll
    const baseq2 = path.join(gamedir, 'baseq2');
    fs.mkdirSync(path.join(baseq2, 'music'), { recursive: true });
    fs.mkdirSync(path.join(baseq2, 'save'), { recursive: true });
    fs.writeFileSync(path.join(baseq2, 'music/02.ogg'), Buffer.from('OggS-track02'));
    fs.writeFileSync(path.join(baseq2, 'maps.lst'), 'base1 "Outer Base"\n');
    fs.writeFileSync(path.join(baseq2, 'shared.txt'), 'from-loose');
    fs.writeFileSync(path.join(baseq2, 'config.cfg'), 'bind w +forward');
    fs.writeFileSync(path.join(baseq2, 'game.dll'), 'binary-dll');
    fs.writeFileSync(path.join(baseq2, 'save/slot0.sav'), 'save-data');
    fs.writeFileSync(
      path.join(baseq2, 'pak0.pak'),
      makePak({ 'shared.txt': 'from-pak0', 'only0.txt': 'pak0-only' }),
    );
    fs.writeFileSync(
      path.join(baseq2, 'pak1.pak'),
      makePak({ 'shared.txt': 'from-pak1' }),
    );

    // xatrix mod layered on top of baseq2
    const xatrix = path.join(gamedir, 'xatrix');
    fs.mkdirSync(xatrix, { recursive: true });
    fs.writeFileSync(
      path.join(xatrix, 'pak0.pak'),
      makePak({ 'shared.txt': 'from-xatrix', 'xonly.txt': 'xatrix-only' }),
    );

    // action mod using .pkz (deflated & stored) overriding .pak
    const action = path.join(gamedir, 'action');
    fs.mkdirSync(action, { recursive: true });
    fs.writeFileSync(path.join(action, 'pak0.pak'), makePak({ 'shared.txt': 'from-action-pak' }));
    fs.writeFileSync(
      path.join(action, 'pak1.pkz'),
      makeZip({
        'shared.txt': { data: 'from-action-pkz', deflate: true },
        'env/blueskyrt.tga': { data: 'tga-stored-data', deflate: false },
        'maps/sunny.bsp': { data: makeMinimalBsp('Sunny Courtyard'), deflate: true },
      }),
    );

    const created = createLocalServer({
      gamedir,
      dist: distDir,
      demoPak: path.join(tmpRoot, 'nonexistent.pak'),
      base: '/quake2/',
      host: '127.0.0.1',
    });
    server = created.server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    mswServer.listen({ onUnhandledFrame: 'error' });
  });

  it('indexes PAKs over loose files and excludes saves, configs, and binaries', () => {
    const catalog = buildCatalog({ gamedir, demoPak: path.join(tmpRoot, 'nonexistent.pak') });
    const baseq2 = catalog.games.get('baseq2');
    expect(baseq2).toBeDefined();
    expect(baseq2.files.get('shared.txt').sourceName).toBe('baseq2/pak1.pak');
    expect(baseq2.files.get('music/02.ogg').sourceName).toBe('baseq2/files');
    expect(baseq2.files.has('config.cfg')).toBe(false);
    expect(baseq2.files.has('game.dll')).toBe(false);
    expect(baseq2.files.has('save/slot0.sav')).toBe(false);

    const xatrix = catalog.games.get('xatrix');
    expect(xatrix.files.get('shared.txt').sourceName).toBe('xatrix/pak0.pak');
    expect(xatrix.files.get('only0.txt').sourceName).toBe('baseq2/pak0.pak');

    const action = catalog.games.get('action');
    expect(action).toBeDefined();
    expect(action.files.get('shared.txt').sourceName).toBe('action/pak1.pkz');
    expect(action.maps).toHaveLength(1);
    expect(action.maps[0].name).toBe('sunny');
    expect(action.maps[0].title).toBe('Sunny Courtyard');
  });

  it('serves API and static assets under both /quake2/ prefix and proxy-stripped root', async () => {
    for (const prefix of ['', '/quake2']) {
      const catRes = await fetch(`${baseUrl}${prefix}/api/catalog`);
      expect(catRes.status).toBe(200);
      const cat = (await catRes.json()) as { games: { id: string }[] };
      expect(cat.games.map((g) => g.id)).toEqual(['baseq2', 'xatrix', 'action']);

      const fileRes = await fetch(`${baseUrl}${prefix}/api/games/baseq2/files/shared.txt`);
      expect(fileRes.status).toBe(200);
      expect(fileRes.headers.get('content-type')).toBe('application/octet-stream');
      expect(fileRes.headers.get('content-disposition')).toBe('attachment');
      expect(fileRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(fileRes.headers.get('content-security-policy')).toContain('sandbox');
      expect(await fileRes.text()).toBe('from-pak1');

      const modFileRes = await fetch(`${baseUrl}${prefix}/api/games/xatrix/files/shared.txt`);
      expect(modFileRes.status).toBe(200);
      expect(await modFileRes.text()).toBe('from-xatrix');

      const pkzDeflated = await fetch(`${baseUrl}${prefix}/api/games/action/files/shared.txt`);
      expect(pkzDeflated.status).toBe(200);
      expect(await pkzDeflated.text()).toBe('from-action-pkz');

      const pkzStored = await fetch(`${baseUrl}${prefix}/api/games/action/files/env/blueskyrt.tga`);
      expect(pkzStored.status).toBe(200);
      expect(await pkzStored.text()).toBe('tga-stored-data');

      const assetRes = await fetch(`${baseUrl}${prefix}/assets/app.js`);
      expect(assetRes.status).toBe(200);
      expect(await assetRes.text()).toContain('console.log("ok")');
    }
  });

  it('rejects sibling directory traversal outside dist and untrusted Host headers', async () => {
    const traversal = await fetch(`${baseUrl}/..%2fdist-private/secret.txt`);
    expect(traversal.status).toBe(403);

    const badHost = await new Promise<number>((resolve, reject) => {
      import('node:http').then(({ default: http }) => {
        const req = http.request(
          `${baseUrl}/api/catalog`,
          { headers: { host: 'evil.attacker.example' } },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
    });
    expect(badHost).toBe(403);
  });

  it('recognizes pball/roarke metadata, skips backup/cache dirs, and sanitizes Paintball 2 titles', () => {
    const modRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'q2-mod-catalog-'));
    try {
      const pballDir = path.join(modRoot, 'pball');
      fs.mkdirSync(path.join(pballDir, 'maps'), { recursive: true });
      fs.mkdirSync(path.join(pballDir, 'backup'), { recursive: true });
      fs.mkdirSync(path.join(pballDir, 'cache'), { recursive: true });
      fs.writeFileSync(path.join(pballDir, 'maps/fort.bsp'), makeMinimalBsp('\x88\xafHarvest\xa0Christian\xa0Academy\xa0FORTRESS'));
      fs.writeFileSync(path.join(pballDir, 'backup/old.txt'), 'ignore-me');
      fs.writeFileSync(path.join(pballDir, 'cache/tmp.txt'), 'ignore-me');

      const roarkeDir = path.join(modRoot, 'roarke');
      fs.mkdirSync(path.join(roarkeDir, 'maps'), { recursive: true });
      fs.writeFileSync(path.join(roarkeDir, 'maps/dod1_1.bsp'), makeMinimalBsp('Dawn\nChapter 1'));

      const cat = buildCatalog({ gamedir: modRoot, demoPak: path.join(modRoot, 'none.pak') });
      const pball = cat.games.get('pball');
      expect(pball?.name).toBe('Digital Paint: Paintball 2');
      expect(pball?.maps[0]?.title).toBe('Harvest Christian Academy FORTRESS');
      expect(pball?.files.has('backup/old.txt')).toBe(false);
      expect(pball?.files.has('cache/tmp.txt')).toBe(false);
      expect(cat.games.get('roarke')?.name).toBe('Dawn of Darkness');
      expect(parseWorldspawnTitle('{"classname" "worldspawn" "message" "\x88\xafHello\xa0World\\nTwo"}')).toBe('Hello World Two');
      const pb2Bsp = makeMinimalBsp('\x88\xafHarvest\xa0Christian\xa0Academy\xa0FORTRESS');
      const parsed = parseBsp(pb2Bsp.buffer.slice(pb2Bsp.byteOffset, pb2Bsp.byteOffset + pb2Bsp.byteLength) as ArrayBuffer);
      expect(sanitizeWorldspawnTitle(parsed.entities.worldspawn?.properties.message ?? '')).toBe('Harvest Christian Academy FORTRESS');
    } finally {
      fs.rmSync(modRoot, { recursive: true, force: true });
    }
  });
});

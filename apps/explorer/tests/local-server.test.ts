// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { server as mswServer } from './setup';
// @ts-expect-error ESM server script has no .d.ts
import { buildCatalog, createLocalServer } from '../server/local.mjs';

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
  });

  it('serves API and static assets under both /quake2/ prefix and proxy-stripped root', async () => {
    for (const prefix of ['', '/quake2']) {
      const catRes = await fetch(`${baseUrl}${prefix}/api/catalog`);
      expect(catRes.status).toBe(200);
      const cat = (await catRes.json()) as { games: { id: string }[] };
      expect(cat.games.map((g) => g.id)).toEqual(['baseq2', 'xatrix']);

      const fileRes = await fetch(`${baseUrl}${prefix}/api/games/baseq2/files/shared.txt`);
      expect(fileRes.status).toBe(200);
      expect(await fileRes.text()).toBe('from-pak1');

      const modFileRes = await fetch(`${baseUrl}${prefix}/api/games/xatrix/files/shared.txt`);
      expect(modFileRes.status).toBe(200);
      expect(await modFileRes.text()).toBe('from-xatrix');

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
});

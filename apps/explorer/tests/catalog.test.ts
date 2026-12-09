import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from './setup';
import { Library } from '../src/library/library';
import { defaultMapForGame, fetchCatalog, mountRemoteGame, type Catalog, type GameManifest } from '../src/library/catalog';

const SAMPLE_CATALOG: Catalog = {
  games: [
    {
      id: 'baseq2',
      name: 'Quake II',
      description: 'Full game',
      fileCount: 2,
      totalBytes: 100,
      sources: [{ name: 'baseq2/pak0.pak', files: 2, bytes: 100 }],
      maps: [
        { name: 'q2dm1', path: 'maps/q2dm1.bsp', title: 'The Edge', source: 'baseq2/pak1.pak', own: true },
        { name: 'base1', path: 'maps/base1.bsp', title: 'Outer Base', source: 'baseq2/pak0.pak', own: true },
      ],
      demos: [],
    },
  ],
};

const SAMPLE_MANIFEST: GameManifest = {
  game: 'baseq2',
  sources: [
    { name: 'baseq2/pak0.pak', files: 1, bytes: 64 },
    { name: 'baseq2/files', files: 1, bytes: 36 },
  ],
  entries: [
    ['maps/base1.bsp', 64, 'baseq2/pak0.pak'],
    ['music/02.ogg', 36, 'baseq2/files'],
  ],
};

describe('local game catalog', () => {
  it('picks the preferred campaign starting map when available', () => {
    expect(defaultMapForGame(SAMPLE_CATALOG.games[0])).toBe('base1');
  });

  it('fetches catalog and mounts layered RemoteArchives on demand', async () => {
    const fileBytes = new Uint8Array([1, 2, 3, 4]);
    let fileRequests = 0;
    server.use(
      http.get('*/api/catalog', () => HttpResponse.json(SAMPLE_CATALOG)),
      http.get('*/api/games/baseq2/manifest', () => HttpResponse.json(SAMPLE_MANIFEST)),
      http.get('*/api/games/baseq2/files/music/02.ogg', () => {
        fileRequests += 1;
        return HttpResponse.arrayBuffer(fileBytes.buffer);
      }),
    );

    const catalog = await fetchCatalog('/', true);
    expect(catalog?.games[0]?.id).toBe('baseq2');

    const library = new Library();
    await mountRemoteGame(library, 'baseq2', '/');
    expect(library.activeGame).toBe('baseq2');
    expect(library.mounted.map((p) => p.name)).toEqual(['baseq2/pak0.pak', 'baseq2/files']);
    expect(library.vfs.hasFile('maps/base1.bsp')).toBe(true);
    expect(library.vfs.hasFile('music/02.ogg')).toBe(true);

    // Reads over HTTP once and caches subsequent reads
    const first = await library.vfs.readFile('music/02.ogg');
    const second = await library.vfs.readFile('music/02.ogg');
    expect(Array.from(first)).toEqual([1, 2, 3, 4]);
    expect(Array.from(second)).toEqual([1, 2, 3, 4]);
    expect(fileRequests).toBe(1);
  });

  it('ignores stale out-of-order mountRemoteGame responses', async () => {
    let resolveSlow!: () => void;
    const slowGate = new Promise<void>((r) => {
      resolveSlow = r;
    });

    server.use(
      http.get('*/api/games/baseq2/manifest', async () => {
        await slowGate;
        return HttpResponse.json(SAMPLE_MANIFEST);
      }),
      http.get('*/api/games/xatrix/manifest', () =>
        HttpResponse.json({
          game: 'xatrix',
          sources: [{ name: 'xatrix/pak0.pak', files: 1, bytes: 32 }],
          entries: [['maps/xswamp.bsp', 32, 'xatrix/pak0.pak']],
        } satisfies GameManifest),
      ),
    );

    const library = new Library();
    const firstMount = mountRemoteGame(library, 'baseq2', '/');
    const secondMount = mountRemoteGame(library, 'xatrix', '/');
    await secondMount;
    expect(library.activeGame).toBe('xatrix');

    resolveSlow();
    await firstMount;
    // The slower stale mount must not replace xatrix
    expect(library.activeGame).toBe('xatrix');
    expect(library.vfs.hasFile('maps/xswamp.bsp')).toBe(true);
    expect(library.vfs.hasFile('maps/base1.bsp')).toBe(false);
  });
});

// Optional local catalog served by server/local.mjs: lists every game and mod on disk
// (baseq2, xatrix, rogue, ctf, zaero, jugfull, smd, ...) and mounts their layered search path
// into strata-vfs on demand over HTTP so gigabytes of PAKs and loose files never sit in browser RAM.
// When VITE_LOCAL_CATALOG is not '1' (GitHub Pages, Cloudflare, or tests), fetchCatalog() returns
// null without making any network request and the explorer falls back to the demo PAK.
import { LruCache, normalizePath, type Archive, type ArchiveEntry } from 'strata-vfs';
import type { Library } from './library';

export type CatalogSource = { name: string; files: number; bytes: number };

export type CatalogMap = {
  name: string;
  path: string;
  title: string;
  source: string;
  own: boolean;
};

export type CatalogDemo = {
  name: string;
  path: string;
  source: string;
  own: boolean;
};

export type CatalogGame = {
  id: string;
  name: string;
  description: string;
  fileCount: number;
  totalBytes: number;
  sources: CatalogSource[];
  maps: CatalogMap[];
  demos: CatalogDemo[];
};

export type Catalog = { games: CatalogGame[] };

export type GameManifest = {
  game: string;
  sources: CatalogSource[];
  entries: [path: string, size: number, sourceName: string][];
};

const MAX_CACHE_ENTRIES = 512;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_SINGLE_CACHED_FILE_BYTES = 16 * 1024 * 1024;

function apiUrl(relative: string, base: string = import.meta.env.BASE_URL): string {
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return new URL(`${prefix}${relative.replace(/^\/+/, '')}`, document.baseURI).href;
}

/** True when this build was configured to talk to the local full-game server (`VITE_LOCAL_CATALOG=1`). */
export function isLocalCatalogEnabled(env: { BASE_URL?: string; VITE_LOCAL_CATALOG?: string } = import.meta.env): boolean {
  return env.VITE_LOCAL_CATALOG === '1';
}

/**
 * Fetches the local game catalog.
 * Returns null without network traffic when local catalog mode is disabled.
 * When enabled (or `force` is true), throws on transient HTTP/network failures so callers can retry.
 */
export async function fetchCatalog(
  base: string = import.meta.env.BASE_URL,
  force = false,
): Promise<Catalog | null> {
  if (!force && !isLocalCatalogEnabled()) return null;
  const response = await fetch(apiUrl('api/catalog', base), { headers: { accept: 'application/json' } });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`The local game catalog could not be loaded (${response.status} ${response.statusText}).`);
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) return null;
  const data = (await response.json()) as Partial<Catalog>;
  return Array.isArray(data.games) && data.games.length > 0 ? { games: data.games } : null;
}

/** One source (a PAK or loose-file tree) backed by on-demand HTTP reads with a bounded LRU cache. */
export class RemoteArchive implements Archive {
  readonly name: string;
  readonly size: number;
  private readonly entries: ArchiveEntry[];
  private readonly byPath = new Map<string, ArchiveEntry>();
  private readonly cache = new LruCache<Uint8Array>(MAX_CACHE_ENTRIES, MAX_CACHE_BYTES, (v) => v.byteLength);
  private readonly inFlight = new Map<string, Promise<Uint8Array>>();

  constructor(
    private readonly gameId: string,
    source: CatalogSource,
    entries: ArchiveEntry[],
    private readonly base: string = import.meta.env.BASE_URL,
  ) {
    this.name = source.name;
    this.size = source.bytes;
    this.entries = entries;
    for (const e of entries) this.byPath.set(normalizePath(e.name), e);
  }

  listEntries(): ArchiveEntry[] {
    return this.entries;
  }

  readFile(path: string): Promise<Uint8Array> {
    const key = normalizePath(path);
    const cached = this.cache.get(key);
    if (cached) return Promise.resolve(cached);

    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const entry = this.byPath.get(key);
    if (!entry) return Promise.reject(new Error(`File not found in ${this.name}: ${path}`));

    const encoded = entry.name.split('/').map(encodeURIComponent).join('/');
    const url = apiUrl(`api/games/${encodeURIComponent(this.gameId)}/files/${encoded}`, this.base);
    const pending = fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Could not read ${entry.name} (${res.status} ${res.statusText})`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength <= MAX_SINGLE_CACHED_FILE_BYTES) {
          this.cache.set(key, bytes);
        }
        return bytes;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, pending);
    return pending;
  }
}

/** Pure manifest fetch for a game (safe to cache in react-query without side effects). */
export async function fetchGameManifest(
  gameId: string,
  base: string = import.meta.env.BASE_URL,
): Promise<GameManifest> {
  const response = await fetch(apiUrl(`api/games/${encodeURIComponent(gameId)}/manifest`, base));
  if (!response.ok) {
    throw new Error(`Could not load game "${gameId}" (${response.status} ${response.statusText}).`);
  }
  return (await response.json()) as GameManifest;
}

/** Synchronously mounts a fetched game manifest into `library`, replacing any previous game. */
export function applyRemoteManifest(
  library: Library,
  manifest: GameManifest,
  base: string = import.meta.env.BASE_URL,
): void {
  const bySource = new Map<string, ArchiveEntry[]>();
  for (const s of manifest.sources) bySource.set(s.name, []);
  for (const [entryPath, size, sourceName] of manifest.entries) {
    let bucket = bySource.get(sourceName);
    if (!bucket) {
      bucket = [];
      bySource.set(sourceName, bucket);
    }
    bucket.push({ name: entryPath, offset: 0, length: size });
  }
  library.clear();
  library.setActiveGame(manifest.game);
  manifest.sources.forEach((src, idx) => {
    const entries = bySource.get(src.name) ?? [];
    if (entries.length === 0) return;
    library.mountArchive(new RemoteArchive(manifest.game, src, entries, base), idx);
  });
}

const mountGeneration = new WeakMap<Library, number>();

/** Fetches a game's manifest and mounts it into `library`, ignoring stale out-of-order completions. */
export async function mountRemoteGame(
  library: Library,
  gameId: string,
  base: string = import.meta.env.BASE_URL,
): Promise<GameManifest> {
  const gen = (mountGeneration.get(library) ?? 0) + 1;
  mountGeneration.set(library, gen);
  const manifest = await fetchGameManifest(gameId, base);
  if (mountGeneration.get(library) === gen) {
    applyRemoteManifest(library, manifest, base);
  }
  return manifest;
}

/** Default starting map for a game (prefers campaign start over deathmatch maps). */
const PREFERRED_START_MAP: Record<string, string> = {
  baseq2: 'base1',
  xatrix: 'xswamp',
  rogue: 'rmine1',
  ctf: 'q2ctf1',
  zaero: 'zbase1',
  jugfull: 'base1',
  smd: 'smd1',
  action: 'teamjungle',
  berserker: 'map1',
  quake4: 'airdefense1',
  pball: 'siegecastle',
  roarke: 'dod1_1',
  dday: 'dday1',
  '007': '007dm1',
  demo: 'demo1',
};

export function defaultMapForGame(game: CatalogGame | undefined): string {
  if (!game || game.maps.length === 0) return 'demo1';
  const preferred = PREFERRED_START_MAP[game.id];
  if (preferred && game.maps.some((m) => m.name === preferred)) return preferred;
  const own = game.maps.find((m) => m.own);
  return own?.name ?? game.maps[0].name;
}

import * as React from 'react';
import { useLoad, type Load } from 'strata-react';
import { Library } from './library';
import { demoSource, fetchDemoPak, type DemoSource, type Progress } from './demo';
import {
  applyRemoteManifest,
  fetchCatalog,
  fetchGameManifest,
  isLocalCatalogEnabled,
  type Catalog,
  type CatalogGame,
} from './catalog';

const LibraryContext = React.createContext<Library | null>(null);

/** Holds the open PAK files for everything below it. Tests pass their own `library`. */
export function LibraryProvider({ library, children }: { library?: Library; children: React.ReactNode }) {
  const [own] = React.useState(() => library ?? new Library());
  return <LibraryContext.Provider value={own}>{children}</LibraryContext.Provider>;
}

/** The library and its version, which changes (and re-renders the caller) whenever a PAK is mounted. */
export function useLibrary(): { library: Library; version: number } {
  const library = React.useContext(LibraryContext);
  if (!library) throw new Error('useLibrary needs a LibraryProvider above it');
  const version = React.useSyncExternalStore(library.subscribe, () => library.version);
  return { library, version };
}

/** Download progress of the demo, for the skeleton to show while the archive arrives. */
const progress = { value: null as Progress | null, listeners: new Set<() => void>() };
const setProgress = (p: Progress | null) => {
  progress.value = p;
  progress.listeners.forEach((l) => l());
};

/** How much of the demo has arrived, or null when nothing is downloading. */
export function useDemoProgress(): Progress | null {
  return React.useSyncExternalStore(
    (l) => {
      progress.listeners.add(l);
      return () => progress.listeners.delete(l);
    },
    () => progress.value,
  );
}

/**
 * Fetches the optional local full-game catalog.
 * On public builds / unit tests (`!isLocalCatalogEnabled()`), returns null with zero network calls.
 * On local builds, uses a finite staleTime and retry so transient server outages recover cleanly.
 */
export function useCatalog(): Load<Catalog | null> {
  const localEnabled = isLocalCatalogEnabled();
  return useLoad({
    queryKey: ['local-catalog', localEnabled ? 'local' : 'off'],
    staleTime: localEnabled ? 30_000 : Infinity,
    retry: localEnabled ? 1 : false,
    queryFn: () => fetchCatalog(),
    describeError: (e) => (e instanceof Error ? e.message : 'The local game catalog could not be read.'),
  });
}

/**
 * Fetches and mounts the active game:
 * - When the local full-game catalog is enabled, fetches the requested game's manifest (cached purely
 *   by game ID) and activates it into `library` whenever `library.activeGame !== targetGame`.
 * - Otherwise fetches and mounts the demo PAK (the committed pak.pak or the published demo archive).
 * Passing `enabled = false` skips both fetching and mounting (used by inactive lab shells).
 */
export function useDemoPak(
  source: DemoSource = demoSource(),
  requestedGame?: string,
  enabled = true,
): Load<number> {
  const { library, version } = useLibrary();
  const localEnabled = isLocalCatalogEnabled();
  const catalogLoad = useCatalog();
  const catalog = catalogLoad.status === 'ready' ? catalogLoad.data : null;

  const targetGame = React.useMemo(() => {
    if (!enabled || !catalog) return null;
    if (requestedGame && catalog.games.some((g) => g.id === requestedGame)) return requestedGame;
    return catalog.games[0]?.id ?? null;
  }, [enabled, catalog, requestedGame]);

  // 1. Remote manifest query (pure fetch, safe to cache indefinitely).
  const manifestLoad = useLoad({
    queryKey: ['remote-manifest', targetGame],
    enabled: Boolean(enabled && targetGame),
    staleTime: Infinity,
    queryFn: () => fetchGameManifest(targetGame!),
    describeError: (e) => (e instanceof Error ? e.message : 'The game manifest could not be read.'),
  });

  // 2. Activate the fetched manifest into the shared Library whenever the active game differs.
  React.useLayoutEffect(() => {
    if (!enabled || !targetGame || manifestLoad.status !== 'ready') return;
    if (manifestLoad.data.game !== targetGame) return;
    if (library.activeGame === targetGame && library.mounted.length > 0) return;
    applyRemoteManifest(library, manifestLoad.data);
  }, [enabled, targetGame, manifestLoad, library]);

  // 3. Fallback demo PAK query (used on public builds, unit tests, or if no local catalog exists).
  const useFallbackDemo = enabled && (!localEnabled || (catalogLoad.status !== 'loading' && !targetGame));
  const demoLoad = useLoad({
    queryKey: ['demo-pak', source.url],
    enabled: useFallbackDemo,
    staleTime: Infinity,
    queryFn: async () => {
      if (library.mounted.some((p) => p.name === source.name)) return library.version;
      try {
        library.mount(source.name, await fetchDemoPak(source, setProgress), 0);
      } finally {
        setProgress(null);
      }
      return library.version;
    },
    describeError: (e) => (e instanceof Error ? e.message : 'The demo PAK could not be read.'),
  });

  if (!enabled) {
    return { status: 'ready', data: version };
  }
  if (localEnabled && catalogLoad.status === 'loading') {
    return { status: 'loading' };
  }
  if (targetGame) {
    if (manifestLoad.status === 'loading') return { status: 'loading' };
    if (manifestLoad.status === 'error') return manifestLoad;
    if (library.activeGame !== targetGame) return { status: 'loading' };
    return { status: 'ready', data: version };
  }
  return demoLoad;
}

/** Helper to look up a CatalogGame by id, falling back to the first game in the catalog. */
export function resolveCatalogGame(catalog: Catalog | null, gameId?: string | null): CatalogGame | undefined {
  if (!catalog || catalog.games.length === 0) return undefined;
  if (gameId) {
    const found = catalog.games.find((g) => g.id === gameId);
    if (found) return found;
  }
  return catalog.games[0];
}

/** The animals of beasts.pk2 (scripts/build-beasts.py): their monster and player models. */
export const BEASTS_PAK = 'beasts.pk2';

/** KayKit's people of people.pk2 (scripts/build-people.py): player models. */
export const PEOPLE_PAK = 'people.pk2';

/**
 * Mounts one of the app's own PAKs over the game once it is open. A PAK that cannot be fetched
 * leaves the game as it was, without those models.
 */
function useOwnPak(name: string, game: Load<number>, enabled: boolean): Load<number> {
  const { library, version } = useLibrary();
  const ready = enabled && game.status === 'ready';
  const pak = useLoad({
    queryKey: ['own-pak', name, version],
    enabled: ready,
    staleTime: Infinity,
    queryFn: async () => {
      if (library.mounted.some((p) => p.name === name)) return true;
      try {
        const response = await fetch(new URL(`${import.meta.env.BASE_URL}${name}`, document.baseURI).href);
        if (response.ok) library.mount(name, await response.arrayBuffer(), OWN_PAK_PRIORITY[name]);
      } catch {
        // offline or not published: the game goes on without them
      }
      return true;
    },
    describeError: () => `${name} could not be read.`,
  });
  return ready && pak.status === 'loading' ? { status: 'loading' } : game;
}

/** The animals' voices and the weapons' swings (scripts/build-sounds.py). */
export const SOUNDS_PAK = 'sounds.pk2';

/** Bright sunlit community outdoor maps from Action Quake 2 (scripts/build-outdoor.py). */
export const OUTDOOR_PK2 = 'outdoor.pk2';

/** Berserker@Quake2 HD textures and unit1_ skybox for demo1 (scripts/build-hd.py). */
export const HD_PK2 = 'hd.pk2';

/**
 * Explicit VFS priorities for built-in app packs so texture/model precedence never depends on
 * navigation order (base game is 0+, user-opened archives default to 200+).
 */
export const OWN_PAK_PRIORITY: Readonly<Record<string, number>> = {
  [BEASTS_PAK]: 100,
  [PEOPLE_PAK]: 101,
  [SOUNDS_PAK]: 102,
  [OUTDOOR_PK2]: 105,
  [HD_PK2]: 110,
};

/** Map names shipped inside {@link OUTDOOR_PK2}. */
export const OUTDOOR_MAPS = ['teamjungle', 'beach', 'winter', 'dusty', 'actcity3'] as const;

export const OUTDOOR_MAP_DETAILS: readonly { readonly name: (typeof OUTDOOR_MAPS)[number]; readonly title: string; readonly description: string }[] = [
  { name: 'teamjungle', title: 'Team Jungle', description: "Bright sunlit jungle valley with the bluesky skybox (by timm)." },
  { name: 'beach', title: 'Beach Resort', description: 'Sunny coastal resort and shoreline under the sea2 skybox (by NRGizeR).' },
  { name: 'winter', title: 'Winter Wonderland', description: 'Bright snowy outdoor village under the happy skybox.' },
  { name: 'dusty', title: 'Dusty', description: 'Expansive sunlit canyon and compound under the desdusk skybox (by Flunx).' },
  { name: 'actcity3', title: 'Action City 3', description: 'Large open city streets and rooftops under the actcity3_ skybox (by Cryp).' },
];

/** The animals, for the screens that can show a beast. */
export const useBeasts = (game: Load<number>, enabled = true): Load<number> =>
  useOwnPak(SOUNDS_PAK, useOwnPak(BEASTS_PAK, game, enabled), enabled);
/** The people, for the screens with other players in them. */
export const usePeople = (game: Load<number>, enabled = true): Load<number> =>
  useOwnPak(SOUNDS_PAK, useOwnPak(PEOPLE_PAK, game, enabled), enabled);
/** Bright outdoor Action Quake 2 maps (public site only; skipped when a local catalog game is mounted). */
export const useOutdoor = (game: Load<number>, enabled = true): Load<number> =>
  useOwnPak(OUTDOOR_PK2, game, enabled);
/** Berserker@Quake2 HD textures and unit1_ skybox for demo1 (public site only). */
export const useHdPack = (game: Load<number>, enabled = true): Load<number> =>
  useOwnPak(HD_PK2, game, enabled);

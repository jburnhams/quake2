import * as React from 'react';
import { useLoad, type Load } from 'strata-react';
import { Library } from './library';
import { demoSource, fetchDemoPak, type DemoSource, type Progress } from './demo';
import {
  fetchCatalog,
  isLocalCatalogEnabled,
  mountRemoteGame,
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

/** Fetches the optional local full-game catalog once (null on public builds and in unit tests). */
export function useCatalog(): Load<Catalog | null> {
  return useLoad({
    queryKey: ['local-catalog'],
    staleTime: Infinity,
    retry: false,
    queryFn: () => fetchCatalog(),
    describeError: (e) => (e instanceof Error ? e.message : 'The local game catalog could not be read.'),
  });
}

/**
 * Fetches and mounts the active game: when the local full-game catalog is enabled, mounts the
 * requested game (defaulting to the catalog's first game, e.g. `baseq2`) over HTTP on demand;
 * otherwise fetches and mounts the demo PAK (the committed pak.pak or the published demo archive).
 */
export function useDemoPak(source: DemoSource = demoSource(), requestedGame?: string): Load<number> {
  const { library } = useLibrary();
  const localEnabled = isLocalCatalogEnabled();
  const catalogLoad = useCatalog();
  const catalog = catalogLoad.status === 'ready' ? catalogLoad.data : null;

  const targetGame = React.useMemo(() => {
    if (!catalog) return null;
    if (requestedGame && catalog.games.some((g) => g.id === requestedGame)) return requestedGame;
    return catalog.games[0]?.id ?? null;
  }, [catalog, requestedGame]);

  return useLoad({
    queryKey: targetGame ? ['remote-game', targetGame] : ['demo-pak', source.url, localEnabled ? catalogLoad.status : 'off'],
    enabled: !localEnabled || catalogLoad.status !== 'loading',
    staleTime: Infinity,
    queryFn: async () => {
      if (targetGame) {
        if (library.activeGame === targetGame && library.mounted.length > 0) return library.version;
        await mountRemoteGame(library, targetGame);
        return library.version;
      }
      if (library.mounted.some((p) => p.name === source.name)) return library.version;
      try {
        library.mount(source.name, await fetchDemoPak(source, setProgress));
      } finally {
        setProgress(null);
      }
      return library.version;
    },
    describeError: (e) => (e instanceof Error ? e.message : 'The game data could not be read.'),
  });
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

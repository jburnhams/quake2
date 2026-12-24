import * as React from 'react';

export type BuiltinReplayEntry = {
  id: string;
  label: string;
  map: string;
  file: string;
  hasDm2: boolean;
  /** Set on runs the bot planned (packages/bot/scripts/preplan.ts). */
  bot?: { aim: string; gameSeconds: number; kills: number; monsters: number; health: number };
};

/** Fetches the built-in replay manifest (`replays/manifest.json`), optionally filtering to entries with embedded `.dm2`. */
export function useBuiltinReplays(options?: { requireDm2?: boolean }): BuiltinReplayEntry[] {
  const requireDm2 = options?.requireDm2 ?? false;
  const [entries, setEntries] = React.useState<BuiltinReplayEntry[]>([]);
  React.useEffect(() => {
    let cancelled = false;
    const base = import.meta.env.BASE_URL ?? '/';
    fetch(`${base}replays/manifest.json`)
      .then((res) => (res.ok ? res.json() : []))
      .then((data: unknown) => {
        if (!cancelled && Array.isArray(data)) {
          const list = data as BuiltinReplayEntry[];
          setEntries(requireDm2 ? list.filter((e) => e.hasDm2) : list);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [requireDm2]);
  return entries;
}

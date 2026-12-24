// "Can I just watch one?" Runs planned beforehand and kept in the repo (public/replays), so there
// is no waiting. They are on /play's replay menu too.
import * as React from 'react';
import { useNavigate } from 'react-router';
import { DataTable, RowAction, format } from 'strata-react';
import { Play } from 'lucide-react';
import { deserializeReplay } from '@quake2ts/shared';
import { stashReplayForNavigation } from '../play/replayBridge';
import { useBuiltinReplays, type BuiltinReplayEntry } from '../play/replays';

export function ReadyRuns() {
  const navigate = useNavigate();
  const runs = useBuiltinReplays().filter((r) => r.bot);
  const [error, setError] = React.useState<string | null>(null);
  // only the latest Watch may move the page, and none once it has been left
  const latest = React.useRef(0);
  React.useEffect(() => () => void latest.current++, []);
  if (!runs.length) return null;

  const watch = async (run: BuiltinReplayEntry) => {
    setError(null);
    const request = ++latest.current;
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}replays/${run.file}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (latest.current !== request) return;
      stashReplayForNavigation(deserializeReplay(text), run.file);
      void navigate(`/play?${new URLSearchParams({ map: run.map }).toString()}`);
    } catch (e) {
      if (latest.current !== request) return;
      setError(`Could not load ${run.file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const name = (r: BuiltinReplayEntry) => `${r.map}, ${r.bot!.aim}`;
  return (
    <section className="grid gap-2" aria-labelledby="ready">
      <h2 id="ready" className="type-heading">
        Ready-made runs
      </h2>
      <DataTable<BuiltinReplayEntry>
        caption="Ready-made runs"
        rows={runs}
        rowKey={(r) => r.id}
        columns={[
          { key: 'map', header: 'Map', cell: (r) => r.map },
          { key: 'aim', header: 'Aim', cell: (r) => r.bot!.aim },
          { key: 'time', header: 'Game time', numeric: true, cell: (r) => `${format.decimal.format(r.bot!.gameSeconds)}\u00a0s` },
          { key: 'kills', header: 'Kills', numeric: true, cell: (r) => `${r.bot!.kills} of ${r.bot!.monsters}` },
          { key: 'health', header: 'Health', numeric: true, cell: (r) => r.bot!.health },
          { key: 'watch', header: 'Watch', hideHeader: true, cell: (r) => <RowAction label="Watch" subject={name(r)} icon={Play} onPress={() => void watch(r)} /> },
        ]}
      />
      {error ? (
        <p role="alert" className="type-body-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

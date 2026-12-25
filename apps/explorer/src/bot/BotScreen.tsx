// One question: "What happens if the bot aims for this instead?" Sliders for what it wants, a Plan
// button that searches in a worker (a minute or several, so with progress and Cancel), then what
// the run achieved, to watch in the game at /play or keep as a .q2rep. The weights and the map are
// in the URL; the last run is kept while the page is open, so coming back from watching shows it.
import { ShareButton } from '../components/ShareButton';
import * as React from 'react';
import { useNavigate } from 'react-router';
import {
  Button,
  ColorSchemeChoice,
  DataView,
  EmptyState,
  Field,
  Meter,
  NativeSelect,
  PropertyList,
  Skeleton,
  Slider,
  TextLink,
  format,
  useSearchParam,
} from 'strata-react';
import { Download, Play, Route, X } from 'lucide-react';
import { WEIGHT_PRESETS, type Weights } from '@quake2ts/bot/plan';
import { deserializeReplay } from '@quake2ts/shared';
import { useNumberParams, type NumberParam } from '../labs/params';
import { useDemoPak, useLibrary } from '../library/context';
import { DemoProgress } from '../library/DemoProgress';
import { stashReplayForNavigation } from '../play/replayBridge';
import { ReadyRuns } from './ReadyRuns';
import { PlanMap, extend, type Drawing } from './PlanMap';
import type { PlanDone, PlanMessage, PlanProgress, PlanRequest } from './protocol';

export const BOT_PATH = '/bot';

type Key = keyof Weights;

const PARAMS: readonly NumberParam<Key>[] = [
  { key: 'time', param: 'time', label: 'Quickest time', hint: 'Keep moving, and go less far out of the way.', min: 0, max: 100, step: 5, unit: '%' },
  { key: 'kills', param: 'kills', label: 'Most kills', hint: 'Fight, and past half, go and find monsters.', min: 0, max: 100, step: 5, unit: '%' },
  { key: 'health', param: 'health', label: 'Most health', hint: 'Avoid damage, and past half, pick up health and armour.', min: 0, max: 100, step: 5, unit: '%' },
  { key: 'secrets', param: 'secrets', label: 'Secrets', hint: 'Past half, go for secrets it can reach without shooting a wall.', min: 0, max: 100, step: 5, unit: '%' },
];

const percent = (w: Weights): Record<Key, number> => ({ time: w.time * 100, kills: w.kills * 100, health: w.health * 100, secrets: w.secrets * 100 });
const DEFAULTS = percent(WEIGHT_PRESETS.balanced);
const PRESETS = Object.entries(WEIGHT_PRESETS).map(([name, w]) => ({ name, label: name[0]!.toUpperCase() + name.slice(1), values: percent(w) }));

type Plan = PlanDone & { readonly map: string; readonly aim: string };
let lastPlan: Plan | null = null;

type State =
  | { readonly phase: 'idle' }
  | { readonly phase: 'planning'; readonly progress: PlanProgress | null }
  | { readonly phase: 'failed'; readonly message: string };

export function BotScreen() {
  const demo = useDemoPak();
  const { library, version } = useLibrary();
  const params = useNumberParams(PARAMS, DEFAULTS);
  const navigate = useNavigate();
  const maps = React.useMemo(
    () =>
      library.vfs
        .findByExtension('.bsp')
        .map((f) => f.path.replace(/^maps\//i, '').replace(/\.bsp$/i, ''))
        .sort(),
    [library, version],
  );
  const [mapParam, setMap] = useSearchParam<string>('map', { default: 'demo1' });
  const map = maps.includes(mapParam) ? mapParam : (maps[0] ?? 'demo1');
  const [state, setState] = React.useState<State>({ phase: 'idle' });
  const [plan, setPlan] = React.useState<Plan | null>(lastPlan);
  const [drawing, setDrawing] = React.useState<Drawing | null>(null);
  const worker = React.useRef<Worker | null>(null);
  // which request owns the run: cancelling also has to stop one still reading its map
  const run = React.useRef(0);
  const stop = () => {
    run.current++;
    worker.current?.terminate();
    worker.current = null;
  };
  React.useEffect(() => stop, []);

  const { values } = params;
  const preset = PRESETS.find((p) => PARAMS.every(({ key }) => p.values[key] === values[key]));
  const aim = preset?.label ?? PARAMS.map(({ key, label }) => `${label.toLowerCase()} ${values[key]}%`).join(', ');

  const start = async () => {
    stop();
    const request = run.current;
    setState({ phase: 'planning', progress: null });
    setDrawing(null);
    const fail = (message: string) => {
      stop();
      setDrawing(null); // or it would sit above the previous run's figures
      setState({ phase: 'failed', message });
    };
    try {
      const bsp = await library.read(`maps/${map}.bsp`);
      if (run.current !== request) return;
      const next = new Worker(new URL('./plan.worker.ts', import.meta.url), { type: 'module' });
      worker.current = next;
      next.onmessage = ({ data }: MessageEvent<PlanMessage>) => {
        if (run.current !== request) return;
        if (data.type === 'route') setDrawing({ route: data.points, trail: [] });
        else if (data.type === 'progress') {
          setState({ phase: 'planning', progress: data.progress });
          setDrawing((d) => d && extend(d, data.progress));
        }
        else if (data.type === 'failed') fail(data.message);
        else {
          stop();
          lastPlan = { ...data, map, aim };
          setPlan(lastPlan);
          setState({ phase: 'idle' });
        }
      };
      next.onerror = (event) => {
        if (run.current === request) fail(event.message || 'The planner could not start.');
      };
      const weights = { time: values.time / 100, kills: values.kills / 100, health: values.health / 100, secrets: values.secrets / 100 };
      next.postMessage({ map, bsp, weights } satisfies PlanRequest, [bsp]);
    } catch (error) {
      if (run.current !== request) return;
      fail(error instanceof Error ? error.message : String(error));
    }
  };

  const watch = (done: Plan) => {
    stashReplayForNavigation(deserializeReplay(done.replay), `bot-${done.map}.q2rep`);
    void navigate(`/play?${new URLSearchParams({ map: done.map }).toString()}`);
  };

  const download = (done: Plan) => {
    const url = URL.createObjectURL(new Blob([done.replay], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `bot-${done.map}.q2rep`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const planning = state.phase === 'planning';

  return (
    <div className="min-h-dvh bg-background">
      <header className="mx-auto flex max-w-4xl items-center gap-3 px-4 pt-4">
        <p className="type-label">
          <TextLink to="/">quake2ts</TextLink>
        </p>
        <div className="ms-auto flex items-center gap-2">
          <TextLink to="/play">Play</TextLink>
          <ShareButton />
          <ColorSchemeChoice compact />
        </div>
      </header>
      <main className="mx-auto grid max-w-4xl gap-6 px-4 py-6">
        <div className="grid gap-2">
          <h1 className="type-title">Bot planner</h1>
          <p className="type-body">
            A bot plays a level using only the inputs a player has. Say what it should aim for, and it searches for a
            run to the exit.
          </p>
        </div>
        <ReadyRuns />
        <DataView
          state={demo}
          skeleton={
            <div className="grid gap-3">
              <DemoProgress />
              <Skeleton className="h-64 w-full" />
            </div>
          }
          isEmpty={() => maps.length === 0}
          empty={
            <EmptyState title="No map is open">
              Open a PAK file containing maps in the <TextLink to="/explore">explorer</TextLink>.
            </EmptyState>
          }
        >
          {() => (
            <div className="grid items-start gap-8 md:grid-cols-2">
              <section className="grid gap-4" aria-label="Aim">
                <div className="flex flex-wrap gap-2" role="group" aria-label="Presets">
                  {PRESETS.map((p) => (
                    <Button key={p.name} size="sm" aria-pressed={preset === p} variant={preset === p ? 'secondary' : 'ghost'} onPress={() => params.setMany(p.values)}>
                      {p.label}
                    </Button>
                  ))}
                </div>
                {PARAMS.map((p) => (
                  <Field key={p.key} label={p.label} hint={p.hint}>
                    <Slider value={values[p.key]} onChange={(v) => params.set(p.key, v)} min={p.min} max={p.max} step={p.step} unit={p.unit} />
                  </Field>
                ))}
                <Field label="Map">
                  <NativeSelect value={map} onChange={(e) => setMap(e.currentTarget.value)}>
                    {maps.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
                <div className="flex gap-2">
                  <Button variant="default" disabled={planning} onPress={() => void start()}>
                    <Route className="size-4" />
                    {planning ? 'Planning…' : 'Plan run'}
                  </Button>
                  {planning ? (
                    <Button
                      onPress={() => {
                        stop();
                        setDrawing(null);
                        setState({ phase: 'idle' });
                      }}
                    >
                      <X className="size-4" />
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </section>
              <section className="grid gap-4" aria-labelledby="run">
                <h2 id="run" className="type-heading">
                  The run
                </h2>
                {state.phase === 'planning' ? <Progress progress={state.progress} /> : null}
                {drawing ? <PlanMap drawing={drawing} /> : null}
                {state.phase === 'failed' ? (
                  <p role="alert" className="type-body-sm text-destructive">
                    Planning failed: {state.message}
                  </p>
                ) : null}
                {plan && !planning ? (
                  <>
                    <p className="type-body" role="status">
                      {plan.result.finished ? 'Reached the exit' : `Stopped short of the exit: ${plan.result.blocked}`} on{' '}
                      {plan.map}, aiming for: {plan.aim}.
                    </p>
                    <PropertyList
                      label="What the run achieved"
                      items={[
                        { term: 'Game time', value: `${format.decimal.format(plan.result.gameSeconds)} s` },
                        { term: 'Kills', value: `${plan.result.kills} of ${plan.result.monsters}` },
                        { term: 'Health', value: String(plan.result.health) },
                        { term: 'Armour', value: String(plan.result.armor) },
                        { term: 'Secrets', value: `${plan.result.secrets} of ${plan.result.totalSecrets}` },
                        {
                          term: 'Went out of its way for',
                          value: `${format.count(plan.detours.monsters, 'monster')}, ${format.count(plan.detours.secrets, 'secret')}, ${format.count(plan.detours.items, 'item')}`,
                        },
                        ...(plan.dropped ? [{ term: 'Detours it could not manage', value: String(plan.dropped) }] : []),
                      ]}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button onPress={() => watch(plan)}>
                        <Play className="size-4" />
                        Watch the run
                      </Button>
                      <Button onPress={() => download(plan)}>
                        <Download className="size-4" />
                        Download .q2rep
                      </Button>
                    </div>
                  </>
                ) : null}
                {!plan && state.phase === 'idle' ? (
                  <p className="type-body-sm text-muted-foreground">
                    Nothing planned yet. The plain way out of demo1 takes a few seconds to plan; going after monsters or
                    items takes some minutes.
                  </p>
                ) : null}
              </section>
            </div>
          )}
        </DataView>
      </main>
    </div>
  );
}

function Progress({ progress }: { progress: PlanProgress | null }) {
  if (!progress) return <p className="type-body-sm" role="status">Building the map's routes…</p>;
  // progress counts finished legs a little over distance, so it can pass the length
  const along = Math.min(1, progress.progress / progress.length);
  return (
    <div className="grid gap-2">
      <Meter label="Along the route" value={Math.round(along * 100)} max={100} valueText={`${Math.round(along * 100)}%`} />
      <p className="type-body-sm tabular-nums">
        {format.decimal.format(progress.gameSeconds)} s of game time, {progress.kills} of {progress.monsters} killed, health {progress.health}
        {progress.attempt > 1 ? `, attempt ${progress.attempt}` : ''}
      </p>
    </div>
  );
}

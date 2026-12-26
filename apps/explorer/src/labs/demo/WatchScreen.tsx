// One question: "What does the demo's recording show?" The finding is the recording itself, played
// back in the labs' 3D view (Jonathan, 2026-11-27: "isn't there a recording of the demo? can we
// play it through explorer?", and "should use the lookaround 3d video player setup we have in other
// labs"). The demo pak's demos/q2demo1.dm2 is the attract loop id shipped with the 3.14 demo, a
// minute on demo2 ("Installation"); the whole file is read at once (timeline.ts) so the seek bar
// goes anywhere, and the stage is LabScene with the recording's entities, driven by the labs' one
// player (LabPlayer). The camera rides the player's eyes or circles them from behind; either way a
// drag looks round on top of where the recording looks, and 0 gives the view back. The camera, the
// file and the moment (`t`, in tenths, written when playback stops) are in the URL, so a link opens
// on the same shot. The recording's sound plays with it (sound.ts), from where the recorded player
// stood, once a press on the page has let it make sound; Mute is beside the camera. Not drawn yet:
// muzzle flashes, explosions and other temporary effects, and the player's own model (the demo keeps
// players/ outside its PAK), which is a box here.
import { ShareButton } from '../../components/ShareButton';
import * as React from 'react';
import { Maximize, Minimize } from 'lucide-react';
import { useFullscreen, useIdle } from '../../components/fullscreen';
import { useNavigate, useSearchParams } from 'react-router';
import {
  Button,
  ButtonLink,
  ChoiceGroup,
  ColorSchemeChoice,
  DataView,
  EmptyState,
  Field,
  Metric,
  MetricStrip,
  NativeSelect,
  Pane,
  PropertyList,
  Skeleton,
  Split,
  TextLink,
  Toggle,
  Workspace,
  format,
  useLoad,
  useSearchParam,
  useWorkspaceState,
  type Load,
} from 'strata-react';
import { CinematicDirector, createBspWorldQuery } from '@quake2ts/engine';
import { parseBsp, type BspMap } from '@quake2ts/formats/bsp';
import { formatStartPose } from '@quake2ts/server';
import { decodeDm2Base64, deserializeReplay, type ReplaySession } from '@quake2ts/shared';
import { Eye, FolderOpen, Gamepad2, RotateCcw, VolumeX } from 'lucide-react';
import { resolveCatalogGame, useCatalog, useDemoPak, useLibrary } from '../../library/context';
import { consumeStashedReplayWithLabel, stashReplayForNavigation } from '../../play/replayBridge';
import { useBuiltinReplays, type BuiltinReplayEntry } from '../../play/replays';
import { LabPlayer, useLabClock } from '../LabPlayer';
import { AMBER, LabScene, type LabEntities, type LabFollow, type Lines } from '../LabScene';
import type { Orbit } from '../orbit';
import { worldFromMap, type LabWorld } from '../world';
import { createDemoCinematicSource, drawCinematicDebug } from './cinematic';
import { DemoAudio } from './sound';
import { captureDemoTakeover } from './takeover';
import { FRAME_SECONDS, effectsAt, readDemo, viewAt, type DemoTimeline } from './timeline';

export const WATCH_PATH = '/watch';

/** The recording the page opens on: the one the 3.14 demo plays when it sits idle. */
export const DEFAULT_DEMO = 'demos/q2demo1.dm2';

export type WatchCamera = 'eyes' | 'behind' | 'cinematic';

const CAMERAS = [
  { value: 'eyes', label: "Through the player's eyes", detail: 'What the person playing saw. Drag to look round; 0 looks where they looked.' },
  { value: 'behind', label: 'Behind the player', detail: 'Circle the player as they move. Drag to go round, Control and the wheel to zoom.' },
  { value: 'cinematic', label: 'Cinematic director', detail: 'Looks ahead to frame the player and upcoming action with smooth tracking and cuts. Drag to look round; 0 resets.' },
];
const parseCamera = (v: string): WatchCamera | undefined =>
  v === 'eyes' || v === 'behind' || v === 'cinematic' ? v : undefined;

/** The person's own turn on top of the recording's: none through the eyes, a little above and behind otherwise. */
const EYES_HOME: Orbit = { target: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 64 };
const BEHIND_HOME: Orbit = { target: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 20, distance: 160 };

const PLAYER_MINS = { x: -16, y: -16, z: -24 };
const PLAYER_MAXS = { x: 16, y: 16, z: 32 };

const REPLAY_PREFIX = 'replay:';

/** Resolve a demo's BSP path against the open PAKs, falling back between trial demo1-3 and retail base1-3. */
export function resolveDemoMapPath(
  demoMapName: string,
  fallbackMap: string | undefined,
  hasFile: (path: string) => boolean,
): string | null {
  const candidates: string[] = [demoMapName];
  if (fallbackMap) candidates.push(fallbackMap);
  for (const c of [...candidates]) {
    const demoMatch = c.match(/^maps\/demo([123])\.bsp$/i);
    if (demoMatch) candidates.push(`maps/base${demoMatch[1]}.bsp`);
    const baseMatch = c.match(/^maps\/base([123])\.bsp$/i);
    if (baseMatch) candidates.push(`maps/demo${baseMatch[1]}.bsp`);
  }
  for (const c of candidates) {
    if (hasFile(c)) return c;
  }
  return null;
}

type Watched = { demo: DemoTimeline; map: BspMap; world: LabWorld; mapPath: string; replay?: ReplaySession };

/** The demos in the open PAKs, by path. */
function useDemoFiles(): string[] {
  const { library, version } = useLibrary();
  return React.useMemo(
    () => library.vfs.findByExtension('.dm2').map((f) => f.path).sort(),
    [library, version],
  );
}

type UploadedDemo = { id: string; label: string; bytes: Uint8Array; replay?: ReplaySession };

/** The recording and the map it was made on, read whole; null when no open PAK has the file. */
function useWatched(
  path: string,
  gameId?: string,
  uploaded?: UploadedDemo | null,
  builtinReplay?: BuiltinReplayEntry | null,
): Load<Watched | null> {
  const demoPak = useDemoPak(undefined, gameId);
  const { library, version } = useLibrary();
  const isBuiltinPath = path.startsWith(REPLAY_PREFIX);
  return useLoad({
    queryKey: ['watch', version, uploaded ? `uploaded:${uploaded.id}` : builtinReplay ? `builtin:${builtinReplay.id}` : path],
    enabled: demoPak.status !== 'loading' && (!isBuiltinPath || Boolean(builtinReplay)),
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      let buf: ArrayBuffer;
      let replay: ReplaySession | undefined = uploaded?.replay;
      if (uploaded) {
        buf = uploaded.bytes.buffer.slice(
          uploaded.bytes.byteOffset,
          uploaded.bytes.byteOffset + uploaded.bytes.byteLength,
        ) as ArrayBuffer;
      } else if (builtinReplay) {
        const base = import.meta.env.BASE_URL ?? '/';
        const res = await fetch(`${base}replays/${encodeURIComponent(builtinReplay.file)}`);
        if (!res.ok) throw new Error(`could not fetch ${builtinReplay.file} (${res.status})`);
        replay = deserializeReplay(await res.text());
        if (!replay.dm2) throw new Error(`${builtinReplay.file} has no embedded .dm2 recording`);
        const bytes = decodeDm2Base64(replay.dm2);
        buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      } else {
        if (!library.vfs.hasFile(path)) return null;
        buf = await library.read(path);
      }
      const demo = readDemo(buf);
      const fallbackMap = replay ? `maps/${replay.metadata.map}.bsp` : undefined;
      const mapPath = resolveDemoMapPath(demo.mapName, fallbackMap, (p) => library.vfs.hasFile(p));
      if (!mapPath) throw new Error(`it was recorded on ${demo.mapName}, which no open PAK has`);
      const map = parseBsp(await library.read(mapPath));
      return { demo, map, world: worldFromMap(map), mapPath, replay };
    },
    describeError: (e) => `${uploaded ? uploaded.label : builtinReplay ? builtinReplay.label : path} cannot be played: ${e instanceof Error ? e.message : String(e)}.`,
  });
}

export function WatchScreen() {
  const workspace = useWorkspaceState(WATCH_PATH);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const gameParam = searchParams.get('game') ?? '';
  const embeddedParam = searchParams.get('embedded') === '1';
  const catalogLoad = useCatalog();
  const catalog = catalogLoad.status === 'ready' ? catalogLoad.data : null;
  const activeGame = resolveCatalogGame(catalog, gameParam || undefined);
  const { library } = useLibrary();
  const files = useDemoFiles();
  const builtinReplays = useBuiltinReplays({ requireDm2: true });
  const [rawPath, setPath] = useSearchParam<string>('demo', { default: '' });
  const path = rawPath || (catalog && !files.includes(DEFAULT_DEMO) ? files[0] ?? DEFAULT_DEMO : DEFAULT_DEMO);
  const selectedBuiltin = path.startsWith(REPLAY_PREFIX)
    ? builtinReplays.find((r) => `${REPLAY_PREFIX}${r.id}` === path) ?? null
    : null;
  const [camera, setCamera] = useSearchParam<WatchCamera>('camera', { default: 'eyes', parse: parseCamera });
  const [uploaded, setUploaded] = React.useState<UploadedDemo | null>(() => {
    if (!embeddedParam) return null;
    const stashed = consumeStashedReplayWithLabel();
    if (!stashed?.replay.dm2) return null;
    try {
      return {
        id: `stashed-${Date.now()}`,
        label: stashed.label,
        bytes: decodeDm2Base64(stashed.replay.dm2),
        replay: stashed.replay,
      };
    } catch {
      return null;
    }
  });
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const watched = useWatched(path, activeGame?.id, uploaded, selectedBuiltin);
  const [muted, setMuted] = React.useState(false);
  const [cinematicDebug, setCinematicDebug] = React.useState(false);
  const pakChoices = !path.startsWith(REPLAY_PREFIX) && !files.includes(path) ? [path, ...files] : files;
  const activeReplay = uploaded?.replay ?? (watched.status === 'ready' ? watched.data?.replay : undefined);
  const activeLabel = uploaded ? uploaded.label : selectedBuiltin ? selectedBuiltin.label : path;

  const handleOpenFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError(null);
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith('.dm2')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        setUploaded({ id: `${file.name}-${Date.now()}`, label: file.name, bytes });
      } else {
        const text = await file.text();
        const replay = deserializeReplay(text);
        if (replay.dm2) {
          const bytes = decodeDm2Base64(replay.dm2);
          setUploaded({ id: `${file.name}-${Date.now()}`, label: file.name, bytes, replay });
        } else {
          // Usercmd-only .q2rep: hand off straight to /play for live deterministic playback + takeover
          stashReplayForNavigation(replay, file.name);
          const game = replay.metadata.game ?? activeGame?.id;
          const qs = new URLSearchParams({ map: replay.metadata.map });
          if (game) qs.set('game', game);
          navigate(`/play?${qs.toString()}`);
        }
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    }
  };

  const playLiveReplay = () => {
    if (!activeReplay) return;
    stashReplayForNavigation(activeReplay, activeLabel);
    const game = activeReplay.metadata.game ?? activeGame?.id;
    const resolvedMap =
      resolveDemoMapPath(`maps/${activeReplay.metadata.map}.bsp`, undefined, (p) => library.vfs.hasFile(p))
        ?.replace(/^maps\//i, '')
        .replace(/\.bsp$/i, '') ?? activeReplay.metadata.map;
    const qs = new URLSearchParams({ map: resolvedMap });
    if (game) qs.set('game', game);
    navigate(`/play?${qs.toString()}`);
  };

  return (
    <div className="h-dvh">
      <Workspace label="Watch the demo" state={workspace} narrowBelow={720}>
        <header className="hud-bar flex min-h-(--control-h) shrink-0 flex-wrap items-center gap-3 border-b border-border px-3 py-1">
          <h1 className="type-label">Watch the demo</h1>
          {catalog && activeGame ? (
            <NativeSelect
              size="sm"
              className="w-auto max-w-48"
              aria-label="Game or mod"
              value={activeGame.id}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                next.set('game', e.currentTarget.value);
                next.delete('demo');
                setSearchParams(next);
              }}
            >
              {catalog.games.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.id})
                </option>
              ))}
            </NativeSelect>
          ) : null}
          <p className="type-body-sm text-muted-foreground">{activeLabel}</p>
          <div className="ms-auto flex items-center gap-2">
            <TextLink to={activeGame ? `/explore?game=${encodeURIComponent(activeGame.id)}` : '/explore'}>Explorer</TextLink>
            {uploaded ? null : <ShareButton />}
            <ColorSchemeChoice compact />
          </div>
        </header>
        <Split direction="row">
          <Pane id="controls" name="Controls" size={320} min={260} max={480} collapsible>
            <div className="grid gap-4 p-3">
              <Field label="Recording" hint="PAK .dm2 recordings and built-in speedruns (protocols 25–36: retail 3.00–3.21, mission packs, R1Q2, Q2PRO, and rerelease).">
                <NativeSelect
                  value={path}
                  onChange={(e) => {
                    setUploaded(null);
                    setPath(e.currentTarget.value);
                  }}
                >
                  {pakChoices.length > 0 ? (
                    <optgroup label="PAK recordings (.dm2)">
                      {pakChoices.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                  {builtinReplays.length > 0 ? (
                    <optgroup label="Speedruns & built-in replays">
                      {builtinReplays.map((r) => (
                        <option key={r.id} value={`${REPLAY_PREFIX}${r.id}`}>
                          {r.label}
                        </option>
                      ))}
                    </optgroup>
                  ) : null}
                </NativeSelect>
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".dm2,.q2rep,.json,.txt"
                  className="hidden"
                  onChange={handleOpenFile}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FolderOpen className="size-4" />
                  Open .q2rep / .dm2
                </Button>
                {activeReplay ? (
                  <Button
                    size="sm"
                    onClick={playLiveReplay}
                  >
                    <Gamepad2 className="size-4" />
                    Play live &amp; take over
                  </Button>
                ) : null}
              </div>
              {uploadError ? <p className="type-body-sm text-destructive">{uploadError}</p> : null}
              <ChoiceGroup legend="Camera" name="camera" value={camera} onChange={(v) => setCamera(v as WatchCamera)} choices={CAMERAS} />
              <div className="flex flex-wrap items-center gap-2">
                <Toggle className="justify-self-start" label="Mute" icon={VolumeX} pressed={muted} onChange={setMuted} />
                {camera === 'cinematic' ? (
                  <Toggle
                    className="justify-self-start"
                    label="Director debug"
                    icon={Eye}
                    pressed={cinematicDebug}
                    onChange={setCinematicDebug}
                  />
                ) : null}
              </div>
              {watched.status === 'ready' && watched.data ? <Facts demo={watched.data.demo} /> : null}
            </div>
          </Pane>
          <Pane id="stage" name="Player" grow>
            <DataView
              state={watched}
              skeleton={<StageSkeleton />}
              isEmpty={(w) => w === null}
              empty={
                <EmptyState title={`${path} is not open`}>
                  {path === DEFAULT_DEMO
                    ? "It comes with the Quake 2 3.14 demo's PAK, which the site downloads. "
                    : 'No open PAK has it. '}
                  Open a PAK that has a recording in the <TextLink to="/explore">explorer</TextLink>.
                </EmptyState>
              }
            >
              {(w) => (
                <Player
                  key={uploaded ? uploaded.id : path}
                  watched={w!}
                  camera={camera}
                  cinematicDebug={cinematicDebug}
                  muted={muted}
                  gameId={activeGame?.id}
                />
              )}
            </DataView>
          </Pane>
        </Split>
      </Workspace>
    </div>
  );
}

function Facts({ demo }: { demo: DemoTimeline }) {
  return (
    <PropertyList
      items={[
        { term: 'Level', value: demo.levelName || format.missing },
        { term: 'Map', value: demo.mapName },
        { term: 'Length', value: format.decimal.format(Math.round(demo.duration * 10) / 10), unit: 's' },
        { term: 'Frames', value: format.integer.format(demo.frames.length) },
        { term: 'Protocol', value: demo.protocol },
      ]}
    />
  );
}

const parseTenths = (raw: string) => (/^\d+$/.test(raw) ? raw : undefined);

function Player({
  watched,
  camera,
  cinematicDebug,
  muted,
  gameId,
}: {
  watched: Watched;
  camera: WatchCamera;
  cinematicDebug: boolean;
  muted: boolean;
  gameId?: string;
}) {
  const { demo, map, world } = watched;
  const { library } = useLibrary();
  const [audio, setAudio] = React.useState<DemoAudio | null>(null);
  React.useEffect(() => {
    const made = DemoAudio.create(library.vfs, demo);
    setAudio(made);
    return () => made?.close();
  }, [library, demo]);
  React.useEffect(() => audio?.setMuted(muted), [audio, muted]);
  const [moment, setMoment] = useSearchParam<string>('t', { default: '0', parse: parseTenths });
  const clock = useLabClock({
    duration: demo.duration,
    frame: FRAME_SECONDS,
    held: { time: Number(moment) / 10, set: (t) => setMoment(String(Math.round(t * 10))) },
  });
  const view = React.useMemo(() => viewAt(demo, clock.time), [demo, clock.time]);
  const effects = React.useMemo(() => effectsAt(demo, clock.time, view), [demo, clock.time, view]);
  React.useEffect(() => audio?.at(clock.time, clock.playing, view), [audio, clock.time, clock.playing, view]);
  const eyes = camera === 'eyes';
  const cinematic = camera === 'cinematic';

  const director = React.useMemo(
    () => new CinematicDirector(createDemoCinematicSource(demo), createBspWorldQuery(world.model)),
    [demo, world.model],
  );
  const cinematicPose = React.useMemo(() => {
    if (!cinematic) return null;
    director.updateConfig({ includeDebug: cinematicDebug });
    return director.poseAt(clock.time);
  }, [cinematic, cinematicDebug, director, clock.time]);

  const entities = React.useMemo<LabEntities>(
    () => ({
      models: demo.models,
      sources: eyes ? [...view.entities, ...effects.entities] : [...view.entities, ...view.player, ...effects.entities],
      modelName: demo.modelName,
      // Lock the first-person weapon to the recorded player's actual eye & aim, not the viewer's free-look drag.
      weapon: eyes && view.weapon ? { ...view.weapon, origin: view.eye, angles: view.angles } : undefined,
    }),
    [demo, view, effects, eyes],
  );
  const follow = React.useMemo<LabFollow>(
    () =>
      cinematic && cinematicPose
        ? { target: cinematicPose.origin, yaw: cinematicPose.yaw, pitch: cinematicPose.pitch }
        : eyes
          ? { target: view.eye, yaw: view.angles.y, pitch: view.angles.x }
          : { target: view.origin, yaw: view.angles.y },
    [cinematic, cinematicPose, eyes, view],
  );
  const draw = React.useCallback(
    (lines: Lines) => {
      if (eyes) return;
      const o = view.origin;
      if (!cinematic || cinematicDebug) {
        lines.box(
          { x: o.x + PLAYER_MINS.x, y: o.y + PLAYER_MINS.y, z: o.z + PLAYER_MINS.z },
          { x: o.x + PLAYER_MAXS.x, y: o.y + PLAYER_MAXS.y, z: o.z + PLAYER_MAXS.z },
          AMBER,
        );
      }
      if (cinematic && cinematicDebug && cinematicPose) {
        drawCinematicDebug(lines, cinematicPose, o);
      }
    },
    [eyes, view.origin, cinematic, cinematicDebug, cinematicPose],
  );
  const navigate = useNavigate();
  const lightStyles = React.useMemo(() => demo.lightStyles, [demo]);
  const units = (n: number, unit: string) => `${format.integer.format(Math.round(n))} ${unit}`;
  const startNewHereUrl = React.useMemo(() => {
    const mapShortName = watched.mapPath.replace(/^maps\//i, '').replace(/\.bsp$/i, '');
    const params = new URLSearchParams({
      map: mapShortName,
      start: formatStartPose({ origin: view.origin, yaw: view.angles.y }),
    });
    if (gameId) params.set('game', gameId);
    return `/play?${params.toString()}`;
  }, [watched.mapPath, view.origin, view.angles.y, gameId]);

  const handlePlayFromHere = React.useCallback(() => {
    const takeover = captureDemoTakeover(demo, clock.time);
    navigate(startNewHereUrl, { state: { takeover } });
  }, [demo, clock.time, navigate, startNewHereUrl]);

  const shows = eyes
    ? `${demo.mapName} through the recorded player's eyes.`
    : cinematic
      ? `${demo.mapName} through the cinematic director camera.`
      : `${demo.mapName} from behind the recorded player, whose box is amber.`;
  const legend = eyes
    ? 'What the player saw, as the renderer draws it.'
    : cinematic && cinematicDebug && cinematicPose
      ? `Shot #${cinematicPose.shotId} (${cinematicPose.kind.replace('_', ' ')}). Amber: player. Red/coral: threats & explosions. Green: lead. Cyan: planned path. Magenta: cut.`
      : cinematic && cinematicPose
        ? `Cinematic director — shot #${cinematicPose.shotId} (${cinematicPose.kind.replace('_', ' ')}).`
        : 'Amber: the player’s box.';

  const player = React.useRef<HTMLDivElement>(null);
  const full = useFullscreen(player);
  const hidden = useIdle(full.on && clock.playing);

  return (
    // a browser lets the page make sound only after a press on it: the first one (play, most often) does
    <div className="grid gap-4 p-4" onPointerDownCapture={() => audio?.resume()} onKeyDownCapture={() => audio?.resume()}>
      <div ref={player} className={`grid gap-2 full-player ${hidden ? 'idle' : ''}`}>
      <LabScene
        label="The recording in 3D"
        shows={shows}
        legend={legend}
        map={map}
        model={world.model}
        home={eyes || cinematic ? EYES_HOME : BEHIND_HOME}
        draw={draw}
        standAt={eyes || cinematic}
        follow={follow}
        entities={entities}
        particles={effects.particles}
        lights={effects.lights}
        lightStyles={lightStyles}
        timeSeconds={clock.time}
      />
      <div data-controls className="full-controls flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <LabPlayer clock={clock} label="The recording" frame={FRAME_SECONDS} precision="ms" />
        </div>
        <Button size="sm" variant="default" onClick={handlePlayFromHere}>
          <Gamepad2 className="size-4" />
          Play from here
        </Button>
        <ButtonLink to={startNewHereUrl} size="sm" variant="ghost" icon={RotateCcw}>
          Start new game here
        </ButtonLink>
        {full.supported ? (
          <Button size="sm" variant="ghost" onClick={full.toggle}>
            {full.on ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
            {full.on ? 'Exit full screen' : 'Full screen'}
          </Button>
        ) : null}
      </div>
      </div>
      <MetricStrip label="The player at the playhead">
        <Metric label="Health" value={format.integer.format(view.health)} />
        <Metric label="Armour" value={format.integer.format(view.armor)} />
        <Metric label="Ammo" value={format.integer.format(view.ammo)} />
        <Metric label="Speed" value={units(view.speed, 'u/s')} />
        <Metric label="Frame" value={`${format.integer.format(view.frame + 1)} of ${format.integer.format(demo.frames.length)}`} />
      </MetricStrip>
    </div>
  );
}

function StageSkeleton() {
  return (
    <div className="grid gap-4 p-4" aria-hidden>
      <Skeleton className="aspect-video w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

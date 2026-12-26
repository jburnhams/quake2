// One question: "Can I walk demo1?" The game fills the screen; a strip above it says how to start
// (a click captures the mouse, as a browser requires for mouse look), the controls, and the
// player's health, which is the one figure a person checks while playing. What is not drawn yet
// is said beside the game, so a missing weapon or effect is not taken for a bug. The game's sound
// starts with the click that captures the mouse (a browser lets a page play sound only after a
// press), and a Mute toggle sits with the readouts, above the "Click to play" layer so it can be
// pressed there; while the mouse is captured, M mutes.
//
// `embed` is the same game for another page's iframe (/embed/play, e.g. jonathanburnhams.com's Code
// page): the frame is the whole viewport, so the strip and the stats readout go, and the card that
// says how to start also says what this is, offers full screen (the host's iframe needs
// allow="fullscreen") and opens the intro in a new tab rather than navigating the frame.
//
// Movement keys are held, not pressed, so they are read from keydown/keyup on the canvas rather
// than through useHotkeys (which binds single presses to actions); they only reach the game while
// the pointer is captured, so typing elsewhere on the page never moves the player.
import * as React from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import {
  Alert,
  Button,
  ButtonLink,
  DataView,
  EmptyState,
  LoadError,
  Meter,
  NativeSelect,
  Skeleton,
  Status,
  Toggle,
  format,
} from 'strata-react';
import { ShareButton } from '../components/ShareButton';
import { useFullscreen, useIdle } from '../components/fullscreen';
import { formatStartPose } from '@quake2ts/server';
import { Circle, Film, Gamepad2, Maximize, Minimize, Pause, Play, RotateCcw, Shuffle, Square, Upload, VolumeX } from 'lucide-react';
import { deserializeReplay, serializeReplay, type ReplaySession } from '@quake2ts/shared';
import { BEASTS } from '@quake2ts/game';
import { parseBodies } from '../play/scene';
import type { FileSource } from '@quake2ts/engine';
import { HD_PK2, OUTDOOR_MAPS, resolveCatalogGame, useCatalog, useBeasts, useDemoPak, useHdPack, useLibrary, useOutdoor, usePeople } from '../library/context';
import { defaultMapForGame } from '../library/catalog';
import { DemoProgress } from '../library/DemoProgress';
import { GameSession, type LevelTransition, type PlayerCarryState, type PlayerStatus, type ReplayStatus } from '../play/session';
import { StatusBar } from '../play/StatusBar';
import { RENDER_PRESET_CHOICES, parseRenderQualityPreset, type RenderQualityPreset } from '@quake2ts/engine';
import { RENDERER_CHOICES, parseRendererKind, rendererLabel, type RendererKind } from '../play/rendererBackend';
import { consumeStashedReplay, stashReplayForNavigation } from '../play/replayBridge';
import { parseEnemies, type ArenaOptions } from '../play/arena';
import { useBuiltinReplays } from '../play/replays';
import type { DemoTakeoverState } from '../labs/demo/takeover';
import { pluginsForGame } from '../play/plugins';
import { MOVE_KEYS } from '../play/spectator';
import { DIFFICULTY_CHOICES } from '../play/SkillPicker';
import { readResolution, type FrameTimings, type Resolution } from '../play/stats';

const CONTROLS: [string, string][] = [
  ['W A S D', 'Move'],
  ['Mouse', 'Look'],
  ['Click', 'Fire'],
  ['Space', 'Jump'],
  ['C', 'Crouch'],
  ['1 to 0, /', 'Weapons, next weapon'],
  ['[ ] Enter', 'Pick and use an item'],
  ['G Q', 'Grenades, quad damage'],
  ['M', 'Mute or unmute'],
  ['Esc', 'Let go of the mouse'],
];

/** The address of the frame-ready game, for another site's iframe. */
export const EMBED_PATH = '/embed/play';

type PendingTransition = { map: string; spawnpoint?: string; carry?: PlayerCarryState };

export function PlayScreen({ embed = false }: { embed?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const gameParam = searchParams.get('game') ?? '';
  const mapParam = searchParams.get('map') ?? '';
  const startParam = searchParams.get('start') ?? '';
  const smart = searchParams.get('smart') === '1';
  const skills = searchParams.get('skills') ?? '';
  const bot = searchParams.get('bot') ?? '';
  const renderer: RendererKind = parseRendererKind(searchParams.get('renderer'));
  const preset: RenderQualityPreset = parseRenderQualityPreset(searchParams.get('preset'));
  const watch = Math.max(0, Math.min(10, Number(searchParams.get('watch') ?? 0) || 0));
  const enemiesParam = bot || watch ? '' : (searchParams.get('enemies') ?? '');
  const skillParam = searchParams.get('skill');
  const arsenal = searchParams.get('weapons') === 'all';
  const arena = React.useMemo<ArenaOptions | undefined>(() => {
    const enemies = parseEnemies(enemiesParam);
    if (Object.keys(enemies).length === 0) return undefined;
    const skill = Number(skillParam ?? 1);
    return { enemies, skill: [0, 1, 2, 3].includes(skill) ? skill : 1, arsenal };
  }, [enemiesParam, skillParam, arsenal]);
  const locationTakeover = (location.state as { takeover?: DemoTakeoverState } | null)?.takeover;
  const [takeoverCleared, setTakeoverCleared] = React.useState(false);
  React.useEffect(() => {
    setTakeoverCleared(false);
  }, [location.key]);
  const activeTakeover = takeoverCleared ? undefined : locationTakeover;
  const catalogLoad = useCatalog();
  const catalog = catalogLoad.status === 'ready' ? catalogLoad.data : null;
  const activeGame = resolveCatalogGame(catalog, gameParam || undefined);
  const bodyParam = searchParams.get('body') ?? '';
  const beasts = BEASTS.some((b) => arena?.enemies[b.id]) || (parseBodies(bodyParam).length > 0 && (bot !== '' || watch > 0));
  const isOutdoorMap = OUTDOOR_MAPS.some((name) => name === mapParam.toLowerCase());
  const hdEnabled = !activeGame && searchParams.get('hd') !== '0';
  const baseDemo = useDemoPak(undefined, activeGame?.id);
  const demo = usePeople(
    useBeasts(
      useHdPack(useOutdoor(baseDemo, !activeGame && isOutdoorMap), hdEnabled),
      beasts,
    ),
    bot !== '' || watch > 0,
  );
  const { library, version } = useLibrary();
  const sessionFiles = React.useMemo(
    () => (!activeGame && !hdEnabled ? library.vfs.without([HD_PK2]) : library.vfs),
    [library, version, activeGame, hdEnabled],
  );
  const pendingTransition = React.useRef<PendingTransition | null>(null);
  const [finished, setFinished] = React.useState<{ title: string; detail: string } | null>(null);
  const [runNonce, setRunNonce] = React.useState(0);
  const [activeReplay, setActiveReplay] = React.useState<ReplaySession | null>(() => consumeStashedReplay());
  const [replayError, setReplayError] = React.useState<string | null>(null);
  const [clientFps, setClientFps] = React.useState<number>(() => Number(searchParams.get('hz')) || 40);
  const [ruleset, setRuleset] = React.useState<'rerelease' | 'v321'>(
    () => activeReplay?.metadata.ruleset ?? (searchParams.get('rules') === 'v321' ? 'v321' : 'rerelease'),
  );
  const [replayPlaying, setReplayPlaying] = React.useState<boolean>(() => activeReplay !== null);
  const replayFileInput = React.useRef<HTMLInputElement>(null);
  const builtinReplays = useBuiltinReplays();
  // which built-in replay is playing, so a link can name it
  const [replayFile, setReplayFile] = React.useState('');

  React.useEffect(() => {
    if (activeReplay) {
      setRuleset(activeReplay.metadata.ruleset ?? 'rerelease');
      setReplayPlaying(true);
    } else {
      setReplayPlaying(false);
    }
  }, [activeReplay]);

  React.useEffect(() => {
    const stashed = consumeStashedReplay();
    if (stashed) {
      setActiveReplay(stashed);
      setRunNonce((n) => n + 1);
    }
  }, [location.key]);

  const availableMaps = React.useMemo(() => {
    if (activeGame && activeGame.maps.length > 0) {
      return activeGame.maps.map((m) => ({
        name: m.name,
        label: m.title && m.title !== m.name ? `${m.name} — ${m.title}` : m.name,
      }));
    }
    return library.vfs
      .findByExtension('.bsp')
      .map((f) => f.path.replace(/^maps\//i, '').replace(/\.bsp$/i, ''))
      .sort()
      .map((name) => ({ name, label: name }));
  }, [activeGame, library, version]);

  const mapName = React.useMemo(() => {
    if (mapParam && library.vfs.hasFile(`maps/${mapParam}.bsp`)) return mapParam;
    const preferred = activeGame ? defaultMapForGame(activeGame) : 'demo1';
    if (library.vfs.hasFile(`maps/${preferred}.bsp`)) return preferred;
    return availableMaps[0]?.name ?? 'demo1';
  }, [mapParam, activeGame, library, version, availableMaps]);

  const activateReplay = React.useCallback(
    (parsed: ReplaySession) => {
      setReplayError(null);
      setFinished(null);
      pendingTransition.current = null;
      setActiveReplay(parsed);
      const mapChanged = Boolean(parsed.metadata.map && parsed.metadata.map !== mapName);
      const gameChanged = Boolean(parsed.metadata.game && parsed.metadata.game !== activeGame?.id);
      if (mapChanged || gameChanged) {
        const next = new URLSearchParams(searchParams);
        if (parsed.metadata.map) next.set('map', parsed.metadata.map);
        if (parsed.metadata.game) next.set('game', parsed.metadata.game);
        next.delete('start');
        setSearchParams(next);
      }
      setRunNonce((n) => n + 1);
    },
    [activeGame?.id, mapName, searchParams, setSearchParams],
  );

  const setMapParam = React.useCallback(
    (nextMap: string) => {
      const next = new URLSearchParams(searchParams);
      next.set('map', nextMap);
      next.delete('start');
      setSearchParams(next);
    },
    [searchParams, setSearchParams],
  );

  const setRendererParam = React.useCallback(
    (nextRenderer: RendererKind) => {
      const next = new URLSearchParams(searchParams);
      if (nextRenderer === 'webgl') next.delete('renderer');
      else next.set('renderer', nextRenderer);
      setSearchParams(next);
    },
    [searchParams, setSearchParams],
  );

  const setPresetParam = React.useCallback(
    (nextPreset: RenderQualityPreset) => {
      const next = new URLSearchParams(searchParams);
      if (nextPreset === 'classic') next.delete('preset');
      else next.set('preset', nextPreset);
      setSearchParams(next);
    },
    [searchParams, setSearchParams],
  );

  const setHdParam = React.useCallback(
    (on: boolean) => {
      const next = new URLSearchParams(searchParams);
      if (on) next.delete('hd');
      else next.set('hd', '0');
      setSearchParams(next);
    },
    [searchParams, setSearchParams],
  );

  const handleTransition = React.useCallback(
    (transition: LevelTransition): boolean => {
      if (transition.kind === 'endgame') {
        if (document.pointerLockElement) document.exitPointerLock();
        setFinished({
          title: 'Campaign complete',
          detail: transition.cinematic ? `Reached endgame (${transition.cinematic}).` : 'You finished the campaign.',
        });
        return true;
      }
      if (!library.vfs.hasFile(`maps/${transition.map}.bsp`)) {
        if (document.pointerLockElement) document.exitPointerLock();
        setFinished({
          title: 'Level complete',
          detail: `The next map (${transition.map}) is not in the open PAK files.`,
        });
        return true;
      }
      pendingTransition.current = {
        map: transition.map,
        spawnpoint: transition.spawnpoint,
        carry: transition.carry,
      };
      setFinished(null);
      setMapParam(transition.map);
      return true;
    },
    [library, setMapParam],
  );

  const playBuiltin = React.useCallback(
    async (file: string) => {
      try {
        const base = import.meta.env.BASE_URL ?? '/';
        const res = await fetch(`${base}replays/${encodeURIComponent(file)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        activateReplay(deserializeReplay(await res.text()));
        setReplayFile(file);
      } catch (err) {
        setReplayError(err instanceof Error ? err.message : String(err));
      }
    },
    [activateReplay],
  );
  // a shared link to a replay
  const linkedReplay = React.useRef(searchParams.get('replay'));
  React.useEffect(() => {
    const file = linkedReplay.current;
    if (!file || demo.status !== 'ready') return;
    linkedReplay.current = null;
    void playBuiltin(file);
  }, [demo.status, playBuiltin]);

  /** A link to this setup, starting where the player now stands. */
  const shareLink = (session: GameSession | null) => {
    const url = new URL(window.location.href);
    url.pathname = url.pathname.replace(/\/embed\/play$/, '/play');
    const q = new URLSearchParams(searchParams);
    const set = (name: string, value: string) => (value ? q.set(name, value) : q.delete(name));
    set('map', mapName);
    set('renderer', renderer === 'webgl' ? '' : renderer);
    set('rules', ruleset === 'v321' ? 'v321' : '');
    set('hz', clientFps === 40 ? '' : String(clientFps));
    set('replay', activeReplay ? replayFile : '');
    const pose = activeReplay ? null : session?.pose();
    if (pose) set('start', formatStartPose(pose));
    // a replay has its own start; one left in the address is not where this one is
    else if (activeReplay) q.delete('start');
    const following = session?.following();
    set('follow', following ? String(following) : '');
    url.search = q.toString();
    return url.toString();
  };

  const explorerLink = activeGame ? `/explore?game=${encodeURIComponent(activeGame.id)}` : '/explore';

  return (
    <div className="flex h-dvh flex-col bg-background">
      {embed || watch ? null : <header className="hud-bar flex min-h-(--control-h) shrink-0 flex-wrap items-center gap-3 border-b border-border px-3 py-1">
        <h1 className="type-label">Play {mapName}</h1>
        {catalog && activeGame ? (
          <NativeSelect
            size="sm"
            className="w-auto max-w-44"
            aria-label="Game or mod"
            value={activeGame.id}
            onChange={(e) => {
              const nextId = e.currentTarget.value;
              const nextGame = resolveCatalogGame(catalog, nextId);
              pendingTransition.current = null;
              setActiveReplay(null);
              setFinished(null);
              const next = new URLSearchParams(searchParams);
              next.set('game', nextId);
              next.set('map', defaultMapForGame(nextGame));
              next.delete('start');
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
        {availableMaps.length > 1 ? (
          <NativeSelect
            size="sm"
            className="w-auto max-w-44"
            aria-label="Map"
            value={mapName}
            onChange={(e) => {
              pendingTransition.current = null;
              setActiveReplay(null);
              setFinished(null);
              setMapParam(e.currentTarget.value);
            }}
          >
            {availableMaps.map((m) => (
              <option key={m.name} value={m.name}>
                {m.label}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            pendingTransition.current = null;
            setFinished(null);
            if (startParam !== 'random') {
              const next = new URLSearchParams(searchParams);
              next.set('start', 'random');
              setSearchParams(next);
            } else {
              setRunNonce((n) => n + 1);
            }
          }}
        >
          <Shuffle className="size-3.5" />
          Random start
        </Button>
        <input
          ref={replayFileInput}
          type="file"
          accept=".q2rep,.json,.txt"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            try {
              activateReplay(deserializeReplay(await file.text()));
              // a file of the person's own cannot be linked to
              setReplayFile('');
            } catch (err) {
              setReplayError(err instanceof Error ? err.message : String(err));
            }
          }}
        />
        {builtinReplays.length > 0 ? (
          <NativeSelect
            size="sm"
            className="w-auto max-w-44"
            aria-label="Built-in replay"
            value=""
            onChange={(e) => {
              const file = e.currentTarget.value;
              if (file) void playBuiltin(file);
            }}
          >
            <option value="">Replays…</option>
            {builtinReplays.map((r) => (
              <option key={r.id} value={r.file}>
                {r.label}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <NativeSelect
          size="sm"
          className="w-auto"
          aria-label="Renderer"
          value={renderer}
          onChange={(e) => setRendererParam(parseRendererKind(e.currentTarget.value))}
        >
          {RENDERER_CHOICES.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          size="sm"
          className="w-auto"
          aria-label="Render quality"
          value={preset}
          onChange={(e) => setPresetParam(parseRenderQualityPreset(e.currentTarget.value))}
        >
          {RENDER_PRESET_CHOICES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </NativeSelect>
        {!activeGame ? (
          <Toggle
            size="sm"
            label="HD"
            pressed={hdEnabled}
            onChange={setHdParam}
          />
        ) : null}
        <NativeSelect
          size="sm"
          className="w-auto"
          aria-label="Client physics rate (cl_maxfps)"
          value={String(clientFps)}
          onChange={(e) => setClientFps(Number(e.currentTarget.value) || 40)}
        >
          <option value="40">40 Hz (Rerelease)</option>
          <option value="60">60 Hz</option>
          <option value="90">90 Hz</option>
          <option value="125">125 Hz (Classic)</option>
        </NativeSelect>
        <NativeSelect
          size="sm"
          className="w-auto"
          aria-label="Engine gameplay ruleset"
          value={ruleset}
          disabled={replayPlaying}
          onChange={(e) => {
            setActiveReplay(null);
            setRuleset(e.currentTarget.value === 'v321' ? 'v321' : 'rerelease');
            setRunNonce((n) => n + 1);
          }}
        >
          <option value="rerelease">Rerelease rules</option>
          <option value="v321">Classic v3.21 rules</option>
        </NativeSelect>
        <NativeSelect
          size="sm"
          className="w-auto"
          aria-label="Monster skills"
          value={skills}
          onChange={(e) => {
            setActiveReplay(null);
            const next = new URLSearchParams(searchParams);
            if (e.currentTarget.value) next.set('skills', e.currentTarget.value);
            else next.delete('skills');
            setSearchParams(next);
          }}
        >
          <option value="">No monster skills</option>
          {DIFFICULTY_CHOICES.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label} monsters
            </option>
          ))}
          {skills && !DIFFICULTY_CHOICES.some((d) => d.id === skills) ? <option value={skills}>Custom monsters</option> : null}
        </NativeSelect>
        <Toggle
          size="sm"
          label="Smarter monsters"
          pressed={smart || skills !== ''}
          onChange={(on) => {
            setActiveReplay(null);
            const next = new URLSearchParams(searchParams);
            if (on) next.set('smart', '1');
            else {
              // skills make them smarter whatever this says, so off means no skills either
              next.delete('smart');
              next.delete('skills');
            }
            setSearchParams(next);
          }}
        />
        <Button
          size="sm"
          variant="ghost"
          onPress={() => replayFileInput.current?.click()}
        >
          <Upload className="size-3.5" />
          Load replay
        </Button>
        {replayError ? (
          <span className="type-body-sm text-destructive">{replayError}</span>
        ) : null}
        <p className="type-body-sm text-muted-foreground">
          The world, doors, lifts, monsters, items, status bar, muzzle flashes, impacts and sound.
        </p>
        <div className="ms-auto flex items-center gap-2">
          <ButtonLink to="/deathmatch" size="sm" variant="ghost">
            Deathmatch
          </ButtonLink>
          <ButtonLink to={explorerLink} size="sm" variant="ghost">
            Explorer
          </ButtonLink>
          <ButtonLink to="/" size="sm" variant="ghost">
            About quake2ts
          </ButtonLink>
        </div>
      </header>}
      <div className="relative min-h-0 flex-1">
      <DataView
        state={demo}
        skeleton={
          <div className="grid max-w-md gap-3 p-4">
            <DemoProgress />
            <Skeleton className="h-64 w-full" />
          </div>
        }
        isEmpty={() => !library.vfs.hasFile(`maps/${mapName}.bsp`)}
        empty={<EmptyState title={`${mapName} is not in the open PAK files`}>Open a PAK file containing maps in the explorer.</EmptyState>}
        error={(failure) => (
          <div className="grid max-w-md gap-2 p-4">
            <LoadError {...failure} />
          </div>
        )}
      >
        {() => (
          <Game
            key={`${version}:${renderer}:${preset}:${mapName}:${hdEnabled ? 'hd' : 'classic'}:${startParam}:${enemiesParam}:${skillParam}:${arsenal}:${smart}:${skills}:${bot}:${watch}:${bodyParam}:${runNonce}`}
            renderer={renderer}
            files={sessionFiles}
            renderPreset={preset}
            hiResTextures={activeGame ? true : hdEnabled}
            onRendererChange={setRendererParam}
            smartMonsters={smart}
            monsterSkills={skills}
            arena={arena}
            bot={bot}
            botArsenal={arsenal}
            watch={watch}
            bodyParam={bodyParam}
            embed={embed}
            gameId={activeGame?.id}
            map={mapName}
            start={startParam || undefined}
            takeover={activeTakeover}
            replay={activeReplay ?? undefined}
            shareLink={shareLink}
            follow={Number(searchParams.get('follow')) || null}
            clientFps={clientFps}
            ruleset={ruleset}
            onReplayActiveChange={setReplayPlaying}
            pendingTransition={pendingTransition}
            finished={finished}
            onRestartFresh={() => {
              pendingTransition.current = null;
              setTakeoverCleared(true);
              setActiveReplay(null);
              setFinished(null);
              setRunNonce((n) => n + 1);
            }}
            onWatchDm2={
              activeReplay?.dm2
                ? () => {
                    stashReplayForNavigation(activeReplay);
                    const game = activeReplay.metadata.game ?? activeGame?.id;
                    const qs = new URLSearchParams({ embedded: '1' });
                    if (game) qs.set('game', game);
                    navigate(`/watch?${qs.toString()}`);
                  }
                : undefined
            }
            onChangeLevel={handleTransition}
          />
        )}
      </DataView>
      </div>
    </div>
  );
}

type GameState = { phase: 'loading' } | { phase: 'failed'; message: string } | { phase: 'running'; session: GameSession };

function Game({
  embed,
  files,
  renderer,
  hiResTextures,
  renderPreset,
  onRendererChange,
  arena,
  bot,
  botArsenal,
  watch,
  bodyParam,
  smartMonsters,
  monsterSkills,
  gameId,
  map,
  start,
  takeover,
  replay,
  clientFps,
  ruleset,
  onReplayActiveChange,
  pendingTransition,
  finished,
  onRestartFresh,
  onWatchDm2,
  onChangeLevel,
  shareLink,
  follow,
}: {
  shareLink: (session: GameSession | null) => string;
  follow: number | null;
  embed: boolean;
  files: FileSource;
  renderer: RendererKind;
  hiResTextures: boolean;
  renderPreset: RenderQualityPreset;
  onRendererChange: (next: RendererKind) => void;
  arena?: ArenaOptions;
  bot: string;
  botArsenal: boolean;
  watch: number;
  bodyParam: string;
  smartMonsters: boolean;
  monsterSkills: string;
  gameId?: string;
  map: string;
  start?: string;
  takeover?: DemoTakeoverState;
  replay?: ReplaySession;
  clientFps: number;
  ruleset: 'rerelease' | 'v321';
  onReplayActiveChange: (active: boolean) => void;
  pendingTransition: React.RefObject<PendingTransition | null>;
  finished: { title: string; detail: string } | null;
  onRestartFresh: () => void;
  onWatchDm2?: () => void;
  onChangeLevel: (transition: LevelTransition) => boolean;
}) {
  const { library } = useLibrary();
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [state, setState] = React.useState<GameState>({ phase: 'loading' });
  const [status, setStatus] = React.useState<PlayerStatus | null>(null);
  const [replayStatus, setReplayStatus] = React.useState<ReplayStatus | null>(null);
  const [captured, setCaptured] = React.useState(false);
  const [muted, setMuted] = React.useState(false);

  React.useEffect(() => {
    const el = canvas.current!;
    let stop = () => {};
    let cancelled = false;
    const initSize = desiredCanvasSize(el);
    el.width = initSize.width;
    el.height = initSize.height;
    const pending = pendingTransition.current?.map === map ? pendingTransition.current : null;
    if (pending) {
      pendingTransition.current = null;
      onReplayActiveChange(false);
    }
    GameSession.start({
      canvas: el,
      files,
      renderer,
      hiResTextures,
      renderPreset,
      map,
      gameId,
      spawnpoint: pending?.spawnpoint,
      start: pending ? undefined : start,
      takeover: pending ? undefined : takeover,
      replay: pending ? undefined : replay,
      clientFps,
      ruleset,
      carry: pending?.carry,
      arena,
      bot: bot || undefined,
      botArsenal: watch ? true : botArsenal,
      watch,
      bodies: parseBodies(bodyParam),
      smartMonsters,
      monsterSkills,
      plugins: pluginsForGame(gameId),
      onStatus: setStatus,
      onReplayStatus: (s) => {
        setReplayStatus(s);
        onReplayActiveChange(s.active);
      },
      onChangeLevel,
    })
      .then((session) => {
        if (cancelled) {
          session.dispose();
          return;
        }
        if (follow) session.followBot(follow);
        stop = session.run();
        // The dev server (and the end-to-end test that runs it) can drive and inspect the game.
        if (import.meta.env.DEV) (window as unknown as { q2play?: GameSession }).q2play = session;
        setState({ phase: 'running', session });
      })
      .catch((e: unknown) => !cancelled && setState({ phase: 'failed', message: e instanceof Error ? e.message : String(e) }));
    return () => {
      cancelled = true;
      stop();
    };
  }, [files, gameId, map, renderer, renderPreset, hiResTextures, pendingTransition, onChangeLevel]);

  const session = state.phase === 'running' ? state.session : null;
  React.useEffect(() => {
    session?.setClientFps(clientFps);
  }, [session, clientFps]);

  React.useEffect(() => {
    const el = canvas.current;
    if (!session || !el) return;
    const observer = new ResizeObserver(() => {
      const { width, height } = desiredCanvasSize(el);
      session.resize(width, height);
    });
    observer.observe(el);
    const onLock = () => {
      const locked = document.pointerLockElement === el;
      setCaptured(locked);
      if (!locked) session.releaseAll();
    };
    const onMove = (e: MouseEvent) => document.pointerLockElement === el && session.look(e.movementX, e.movementY);
    const onKey = (e: KeyboardEvent) => {
      if (document.pointerLockElement !== el) return;
      e.preventDefault();
      // the Mute toggle cannot be clicked while the mouse is captured, so M does it
      if (e.code === 'KeyM' && e.type === 'keydown' && !e.repeat) setMuted((m) => !m);
      session.key(e.code, e.type === 'keydown');
    };
    const onButton = (e: MouseEvent) => document.pointerLockElement === el && e.button === 0 && session.fire(e.type === 'mousedown');
    document.addEventListener('pointerlockchange', onLock);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKey);
    document.addEventListener('mousedown', onButton);
    document.addEventListener('mouseup', onButton);
    const onBlur = () => session.releaseAll();
    window.addEventListener('blur', onBlur);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerlockchange', onLock);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKey);
      document.removeEventListener('mousedown', onButton);
      document.removeEventListener('mouseup', onButton);
      window.removeEventListener('blur', onBlur);
    };
  }, [session]);

  // watching: keys pick a bot or fly the camera, with or without the mouse captured
  React.useEffect(() => {
    if (!session || !watch) return;
    const onKey = (e: KeyboardEvent) => {
      const down = e.type === 'keydown';
      // a release is heard even from a field, so no key sticks
      if (down && e.target instanceof Element && e.target.closest('input, select, textarea')) return;
      if (MOVE_KEYS.has(e.code) || e.code.startsWith('Shift')) {
        // a chord is the browser's; a release is always heard, so no key sticks
        if (down && (e.ctrlKey || e.metaKey || e.altKey)) return;
        session.key(e.code, down);
      } else {
        if (!down || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
        // 1 to 9 and 0 stay with that bot; R goes back to the action
        const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
        if (digit !== undefined) session.followBot(Number(digit) || 10);
        else if (e.code === 'KeyR') session.followBot(null);
        else if (e.code === 'KeyN') session.nextBot();
        else return;
      }
      e.preventDefault();
    };
    const onBlur = () => session.releaseAll();
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, [session, watch]);

  const capture = () => {
    session?.enableSound();
    const el = canvas.current;
    if (!session || !el) return;
    if (document.pointerLockElement !== el) void el.requestPointerLock?.();
    // watching, a click with the mouse captured moves on to another bot
    else if (watch && status?.watch?.mode !== 'free') session.nextBot();
  };

  React.useEffect(() => session?.setMuted(muted), [session, muted]);

  const root = React.useRef<HTMLDivElement>(null);
  const full = useFullscreen(root);
  // watching, in full screen, the controls get out of the way until the mouse moves
  const hidden = useIdle(full.on && (!!watch || (!!replayStatus?.active && !replayStatus.paused)));
  const fading = `transition-opacity ${hidden ? 'pointer-events-none opacity-0' : ''}`;
  React.useEffect(() => {
    const onF = (e: KeyboardEvent) => {
      if (e.code !== 'KeyF' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof Element && e.target.closest('input, select, textarea')) return;
      e.preventDefault();
      full.toggle();
    };
    document.addEventListener('keydown', onF);
    return () => document.removeEventListener('keydown', onF);
  }, [full.toggle]);

  return (
    <div ref={root} className={`absolute inset-0 bg-black ${hidden ? 'cursor-none [&_canvas]:cursor-none' : ''}`}>
      <canvas
        ref={canvas}
        className={`block h-full w-full bg-black ${renderer === 'soft' ? '[image-rendering:pixelated]' : ''}`}
        aria-label={`${map}, drawn from the player's view`}
        role="img"
        onClick={capture}
      />
      <div className={`pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-wrap items-start gap-2 p-3 ${fading} ${hidden ? '[&_*]:pointer-events-none' : ''}`}>
        <div className="flex flex-col items-start gap-2">
          {status?.watch ? (
            <div className="grid gap-1 rounded-surface border border-border bg-popover/80 p-3 text-popover-foreground">
              <p className="type-body-sm">
                {status.watch.mode === 'free' ? 'Free camera' : status.watch.mode === 'follow' ? 'Following' : 'Auto: watching'}
                {/* 0 until the camera's first frame has chosen someone */}
                {status.watch.mode !== 'free' && status.watch.watching ? ` Bot ${status.watch.watching}` : ''}
              </p>
              <p className="type-body-sm max-w-xs text-muted-foreground">
                {status.watch.mode === 'free'
                  ? 'W A S D fly where you look, Space up, C down, Shift faster. R is auto, 1 to 0 pick a bot.'
                  : 'Click, then the mouse looks around. W A S D take the camera. 1 to 0 pick a bot, N the next, R auto.'}
              </p>
              <div className="pointer-events-auto">
                <Button size="sm" variant={status.watch.mode === 'auto' ? 'default' : 'ghost'} onPress={() => session?.followBot(null)}>
                  Auto: most action
                </Button>
              </div>
              <ol aria-label="Scores" className="type-mono text-xs">
                {status.watch.scores.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      aria-pressed={status.watch!.mode === 'follow' && status.watch!.watching === s.id}
                      onClick={() => session?.followBot(s.id)}
                      className={`pointer-events-auto flex w-full justify-between gap-6 rounded-sm px-1 hover:bg-accent ${status.watch!.mode !== 'free' && status.watch!.watching === s.id ? 'bg-accent text-accent-foreground' : s.alive ? '' : 'text-muted-foreground'}`}
                    >
                      <span>{s.name}</span>
                      <span>{s.frags}</span>
                    </button>
                  </li>
                ))}
              </ol>
              {/* the toolbar is out of the way, so the ways out are here */}
              <div data-controls className="pointer-events-auto flex items-center gap-2">
                <ButtonLink to="/deathmatch" size="sm" variant="ghost">
                  Back
                </ButtonLink>
                <NativeSelect
                  size="sm"
                  className="w-auto"
                  aria-label="Renderer"
                  value={renderer}
                  onChange={(e) => onRendererChange(parseRendererKind(e.currentTarget.value))}
                >
                  {RENDERER_CHOICES.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </div>
          ) : status?.dead ? (
            <Status tone="danger">Dead</Status>
          ) : null}
          {status?.arena ? (
            <Status tone="neutral">{status.duel ? `You ${status.arena.kills} · Bot ${status.arena.deaths}` : `Kills ${status.arena.kills} · Deaths ${status.arena.deaths} · Enemies ${status.arena.alive}`}</Status>
          ) : null}
          {status?.boss?.shares.map((share, i) => (
            <Meter key={i} className="w-64" label={status.boss!.name} value={share} max={1} valueText={format.share(share)} />
          ))}
        </div>
        {session && !embed && !full.on ? <StatsReadout session={session} canvas={canvas} /> : null}
        {session && !embed && !arena && !bot && !watch && !replayStatus?.active ? (
          <Button
            className="pointer-events-auto"
            size="sm"
            variant={replayStatus?.recording ? 'destructive' : 'ghost'}
            onPress={() => {
              if (replayStatus?.recording) {
                const rec = session.stopRecording();
                if (rec && rec.frames.length > 0) {
                  const blob = new Blob([serializeReplay(rec)], { type: 'application/json' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${rec.metadata.map}-${Date.now()}.q2rep.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }
              } else {
                session.startRecording();
              }
            }}
          >
            {replayStatus?.recording ? (
              <>
                <Square className="size-3.5 fill-current" />
                Stop &amp; Save ({replayStatus.recordedFrames})
              </>
            ) : (
              <>
                <Circle className="size-3.5 text-red-500" />
                Record .q2rep
              </>
            )}
          </Button>
        ) : null}
        {session ? (
          <div data-controls className="pointer-events-auto ms-auto flex items-center gap-2 rounded-surface bg-popover/80 text-popover-foreground">
            <ShareButton link={() => shareLink(session)} />
            {full.supported ? (
              <Button size="sm" variant="ghost" onPress={full.toggle}>
                {full.on ? <Minimize aria-hidden className="size-3.5" /> : <Maximize aria-hidden className="size-3.5" />}
                {full.on ? 'Exit full screen' : 'Full screen'}
              </Button>
            ) : null}
            <Toggle size="sm" label="Mute" icon={VolumeX} iconOnly pressed={muted} onChange={setMuted} />
          </div>
        ) : null}
      </div>
      {status?.hud && !status.watch ? (
        <StatusBar
          hud={status.hud}
          files={files}
          hiResTextures={hiResTextures}
          dead={status.dead}
          showCrosshair={captured && !watch && !replayStatus?.active}
          liftForReplay={Boolean(replayStatus?.active)}
        />
      ) : null}
      {session && replayStatus?.active ? (
        <div data-controls className={`pointer-events-auto absolute inset-x-0 bottom-0 z-20 flex flex-wrap items-center gap-3 border-t border-border bg-background/90 px-4 py-2 backdrop-blur-sm ${fading}`}>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => session.setReplayPaused(!replayStatus.paused)}
          >
            {replayStatus.paused ? <Play className="size-4" /> : <Pause className="size-4" />}
            {replayStatus.paused ? 'Resume' : 'Pause'}
          </Button>
          <div className="min-w-0 flex-1">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-[width]"
                style={{ width: `${replayStatus.totalFrames > 0 ? Math.min(100, (replayStatus.frame / replayStatus.totalFrames) * 100) : 0}%` }}
              />
            </div>
          </div>
          <span className="type-mono text-xs text-muted-foreground">
            {replayStatus.frame}/{replayStatus.totalFrames} ({(replayStatus.frame * 0.025).toFixed(1)}s)
          </span>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              const speeds = [0.5, 1, 2, 4];
              const next = speeds[(speeds.indexOf(replayStatus.speed) + 1) % speeds.length]!;
              session.setReplaySpeed(next);
            }}
          >
            {replayStatus.speed}×
          </Button>
          {replayStatus.dm2DeltaUnits !== undefined ? (
            <Status tone={replayStatus.dm2DeltaUnits > 32 ? 'warning' : 'success'}>
              {`Δ vs .dm2: ${replayStatus.dm2DeltaUnits.toFixed(1)}u`}
            </Status>
          ) : null}
          {replayStatus.hashMismatch ? (
            <Status tone="warning">Map hash mismatch</Status>
          ) : null}
          {onWatchDm2 ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={onWatchDm2}
            >
              <Film className="size-4" />
              Watch .dm2
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="default"
            onPress={() => {
              session.takeOver();
              capture();
            }}
          >
            <Gamepad2 className="size-4" />
            Take over now
          </Button>
        </div>
      ) : null}
      {finished ? (
        <div className="absolute inset-0 grid place-items-center p-4">
          <div className="grid max-w-sm gap-3 rounded-surface border border-border bg-popover p-4 text-popover-foreground shadow-overlay">
            <h2 className="type-heading">{finished.title}</h2>
            <p className="type-body-sm text-muted-foreground">{finished.detail}</p>
            <Button variant="default" onPress={onRestartFresh}>
              <RotateCcw aria-hidden className="size-4" />
              Play {map} again
            </Button>
          </div>
        </div>
      ) : state.phase === 'failed' ? (
        <div className="absolute inset-0 grid place-items-center p-4">
          <Alert tone="danger" title="The game could not start" announce>
            {state.message}
          </Alert>
        </div>
      ) : state.phase === 'loading' ? (
        <div className="absolute inset-0 grid place-items-center p-4">
          <p className="type-body text-muted-foreground" role="status">
            Loading {map}…
          </p>
        </div>
      ) : !captured && !watch && !replayStatus?.active ? (
        <div className="absolute inset-0 grid place-items-center p-4">
          <div className="grid max-w-sm gap-3 rounded-surface border border-border bg-popover p-4 text-popover-foreground shadow-overlay">
            {embed ? (
              <p className="type-body-sm text-muted-foreground">
                {map === 'demo1'
                  ? "Quake 2's first level, demo1, on quake2ts: id Software's engine and game rewritten by hand in TypeScript, not compiled to WebAssembly."
                  : `Playing ${map} on quake2ts: id Software's Quake 2 engine and game rewritten by hand in TypeScript, not compiled to WebAssembly.`}
              </p>
            ) : null}
            {status?.dead && !arena && !bot ? (
              <Button variant="default" onPress={() => session?.restart()}>
                <RotateCcw aria-hidden className="size-4" />
                Start {map} again
              </Button>
            ) : (
              <Button variant="default" onPress={capture}>
                Click to play
              </Button>
            )}
            <dl className="type-body-sm grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              {CONTROLS.map(([keys, what]) => (
                <React.Fragment key={keys}>
                  <dt>
                    <kbd className="font-mono">{keys}</kbd>
                  </dt>
                  <dd className="text-muted-foreground">{what}</dd>
                </React.Fragment>
              ))}
            </dl>
            {embed ? <EmbedActions /> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Full screen (where the host frame allows it) and the project's intro in a new tab, so the host page stays put. */
function EmbedActions() {
  const [canFill, setCanFill] = React.useState(false);
  React.useEffect(() => setCanFill(document.fullscreenEnabled), []);
  return (
    <div className="flex flex-wrap gap-2">
      {canFill ? (
        <Button size="sm" variant="outline" onPress={() => void document.documentElement.requestFullscreen()}>
          <Maximize aria-hidden className="size-4" />
          Full screen
        </Button>
      ) : null}
      <ButtonLink to="/" newTab size="sm" variant="ghost">
        About quake2ts
      </ButtonLink>
    </div>
  );
}

/**
 * FPS and resolution, read twice a second (a figure that changes every frame cannot be read). The
 * drawing buffer follows the screen's pixel ratio up to MAX_PIXEL_RATIO, so on a high-density
 * screen the game is drawn at more pixels than its CSS size, and above the cap at fewer than the
 * screen has; the readout says which.
 */
function StatsReadout({ session, canvas }: { session: GameSession; canvas: React.RefObject<HTMLCanvasElement | null> }) {
  const [reading, setReading] = React.useState<{ timings: FrameTimings | null; resolution: Resolution } | null>(null);
  React.useEffect(() => {
    const read = () => canvas.current && setReading({ timings: session.stats(), resolution: readResolution(canvas.current) });
    read();
    const id = window.setInterval(read, 500);
    return () => window.clearInterval(id);
  }, [session, canvas]);
  if (!reading) return null;
  const { timings, resolution } = reading;
  const { drawn, shown, devicePixelRatio } = resolution;
  const scale = shown.width ? drawn.width / shown.width : 1;
  const n = (v: number, digits = 0) =>
    new Intl.NumberFormat(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(v);
  const size = (r: { width: number; height: number }) => `${r.width}×${r.height}`;
  const capped = devicePixelRatio > MAX_PIXEL_RATIO;
  return (
    <dl className="type-caption ms-auto grid grid-cols-[auto_auto] gap-x-3 rounded-control bg-popover/80 px-2 py-1 font-mono tabular-nums text-popover-foreground">
      <dt>Renderer</dt>
      <dd className="text-end">{rendererLabel(session.rendererKind)}</dd>
      <dt>FPS</dt>
      <dd className="text-end">{timings ? n(timings.fps) : format.missing}</dd>
      <dt>Worst frame</dt>
      <dd className="text-end">{timings ? `${n(timings.worstFrameMs, 1)} ms` : format.missing}</dd>
      <dt>CPU per frame</dt>
      <dd className="text-end">{timings ? `${n(timings.cpuMs, 1)} ms` : format.missing}</dd>
      <dt>Drawn at</dt>
      <dd className="text-end">{size(drawn)}</dd>
      <dt>Shown at</dt>
      <dd className="text-end">{size(shown)}</dd>
      <dt>Scale</dt>
      <dd className="text-end">
        ×{n(scale, 2)}
        {capped ? ` (screen ×${n(devicePixelRatio, 2)}, capped)` : ''}
      </dd>
    </dl>
  );
}

/** The most device pixels per CSS pixel the game draws at; above it the browser scales the picture up. */
const MAX_PIXEL_RATIO = 2;

/** Computes the canvas's target drawing buffer size at the screen's pixel ratio, up to MAX_PIXEL_RATIO. */
function desiredCanvasSize(el: HTMLCanvasElement): { width: number; height: number } {
  const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
  const width = Math.max(1, Math.round(el.clientWidth * ratio));
  const height = Math.max(1, Math.round(el.clientHeight * ratio));
  return { width, height };
}

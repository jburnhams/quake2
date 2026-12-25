// One question: "How does a Quake 2 monster decide what to do?" The finding is watching them do
// it with the parts taken apart: an open arena, made from numbers (bsp-tools' buildArena, so no
// map but the demo's textures and models is needed), with monsters a person picks, places and
// gives the keys a level would (health, scale, ambush, when they arrive), a player who stands,
// fights back or runs circles, and the numbers their senses are made of on sliders. Jonathan,
// 2026-11-29: "a monsters lab: a large open arena with options to spawn different ones, tweak
// their params and AI, add a player, different cameras: POV for any character or a movable camera".
//
// The monsters are the game's own (run.ts runs LocalHost on the arena), not a model of them: the
// guards and the enforcer were rewritten from id's rerelease and checked tick for tick against
// id's game DLL; the others are the port's first versions, and the spawn list says which is which.
// The run is a minute long, played in the labs' player (LabPlayer): the same setup always plays
// the same fight, so a link shows what the person saw, and the seek bar can go back.
//
// The camera rides any character's eyes, follows one from behind, looks down on the arena, or
// flies free (W, A, S, D). Over the 3D view, lines show what the game is thinking: amber from a
// monster to the one it is after while it can see them, grey to where it last saw them when it
// cannot; for the one being watched, its sight range, the range at which a player's shots wake it,
// how far it hears, and the edges of its view.
import * as React from 'react';
import { useSearchParams } from 'react-router';
import {
  Alert,
  Button,
  ChoiceGroup,
  DataTable,
  Disclosure,
  EmptyState,
  Field,
  Metric,
  MetricStrip,
  NativeSelect,
  RowAction,
  Slider,
  Switch,
  TextLink,
  format,
  useLoad,
  useSearchParam,
  type Load,
} from 'strata-react';
import { Trash2 } from 'lucide-react';
import { BspWriter, buildArena } from '@quake2ts/bsp-tools';
import { parseBsp, type BspMap } from '@quake2ts/formats/bsp';
import { TempEntity } from '@quake2ts/shared';
import aiCpp from '../../../../../.id-source/rerelease/g_ai.cpp?raw';
import aiTs from '../../../../../packages/game/src/ai/g_ai.ts?raw';
import { useBeasts, useDemoPak, useLibrary } from '../../library/context';
import { LabPlayer, useLabClock } from '../LabPlayer';
import { AMBER, BLUE, GREY, LabScene, type LabEntities, type LabFollow, type LineColour, type Lines, type SceneLight, type SceneParticle } from '../LabScene';
import { LabScreen } from '../LabScreen';
import type { Orbit, Vec } from '../orbit';
import { useNumberParams, type NumberParam } from '../params';
import { excerpt } from '../source/excerpt';
import { FurtherReading, PORT, RERELEASE, SourceCode, SourcePair } from '../source/SourceCode';
import { worldFromMap, type LabWorld } from '../world';
import {
  DEFAULT_ROSTER_TEXT,
  MONSTER_DEFAULTS,
  MONSTER_KINDS,
  PLAYER_MODES,
  kindById,
  monsterNames,
  nextPlace,
  parsePlayerMode,
  readRoster,
  writeRoster,
  type PlayerMode,
  type RosterMonster,
} from './roster';
import { SkillPicker } from '../../play/SkillPicker';
import { ArenaRun, FRAME_SECONDS, RUN_SECONDS, type ArenaFrame, type ArenaSetup, type MonsterView, type Target } from './run';

export const MONSTERS_PATH = '/labs/monsters';

type MonstersKey = 'skill' | 'sight' | 'alert' | 'front' | 'hearing' | 'damage' | 'size' | 'pillars';

export const MONSTERS_PARAMS: readonly NumberParam<MonstersKey>[] = [
  { key: 'skill', param: 'skill', label: 'Skill', hint: '0 easy, 1 medium, 2 hard, 3 nightmare. On easy guards never dodge and the player takes half damage; higher skills fire sooner and more often.', min: 0, max: 3, step: 1 },
  { key: 'sight', param: 'sight', label: 'Sight range', hint: 'G_MonsterSourceVisible: a player further away than this is never seen (RANGE_MID).', min: 0, max: 3000, step: 20, unit: 'u' },
  { key: 'alert', param: 'alert', label: 'Alert range', hint: 'A player who has just fired wakes monsters this close, even unseen (RANGE_NEAR).', min: 0, max: 2000, step: 20, unit: 'u' },
  { key: 'front', param: 'front', label: 'View cone (cosine)', hint: 'infront: a target is in view when the cosine of its angle from the way the monster faces is above this. -1 sees all round, 1 straight ahead only.', min: -1, max: 1, step: 0.05 },
  { key: 'hearing', param: 'hearing', label: 'Hearing range', hint: 'FindTarget: a noise (a shot, a pickup) further than this is "too far to hear".', min: 0, max: 3000, step: 50, unit: 'u' },
  { key: 'damage', param: 'dmg', label: 'Damage to monsters ×', hint: 'ai_damage_scale: every hit on a monster is multiplied by this whole number (0 makes them unkillable).', min: 0, max: 5, step: 1 },
  { key: 'size', param: 'size', label: 'Arena size', hint: 'The floor’s width and depth; the arena is rebuilt, which takes a moment.', min: 1024, max: 4096, step: 256, unit: 'u' },
  { key: 'pillars', param: 'pillars', label: 'Pillars', hint: 'Pillars in a ring to hide behind: a monster that loses sight of its enemy hunts where it last saw them.', min: 0, max: 12, step: 1 },
];

export const DEFAULT_MONSTERS: Readonly<Record<MonstersKey, number>> = {
  skill: 1,
  sight: 940,
  alert: 440,
  front: -0.3,
  hearing: 1000,
  damage: 1,
  size: 2048,
  pillars: 6,
};

type PlayerKey = 'px' | 'py';
const PLAYER_PARAMS: readonly NumberParam<PlayerKey>[] = [
  { key: 'px', param: 'px', label: 'Player east–west', hint: 'Where the player starts, from the middle.', min: -2000, max: 2000, step: 16, unit: 'u' },
  { key: 'py', param: 'py', label: 'Player north–south', hint: 'Where the player starts, from the middle.', min: -2000, max: 2000, step: 16, unit: 'u' },
];
const PLAYER_DEFAULTS: Readonly<Record<PlayerKey, number>> = { px: 0, py: -320 };

export type CameraMode = 'overview' | 'free' | 'eyes' | 'behind';
const CAMERAS = [
  { value: 'overview', label: 'Over the arena', detail: 'Look down on the whole fight. Drag to go round, Control and the wheel to zoom.' },
  { value: 'free', label: 'Free camera', detail: 'Fly anywhere: W, A, S and D move, Q and E go down and up, Shift is faster; drag to look.' },
  { value: 'eyes', label: 'Through their eyes', detail: 'What the one you are watching sees, as the renderer draws it from their eye.' },
  { value: 'behind', label: 'Behind them', detail: 'Follow the one you are watching from behind and above.' },
];
const parseCamera = (v: string): CameraMode | undefined => (CAMERAS.some((c) => c.value === v) ? (v as CameraMode) : undefined);
const parseOnOff = (v: string) => (v === '0' || v === '1' ? v : undefined);
const parseWho = (v: string) => (v === 'player' || /^\d+$/.test(v) ? v : undefined);
const parseTenths = (raw: string) => (/^\d+$/.test(raw) && Number(raw) <= RUN_SECONDS * 10 ? raw : undefined);

/** The models a run can show besides its monsters: gibs, and the shots that fly. */
const EXTRA_MODELS = [
  'models/objects/laser/tris.md2',
  'models/objects/grenade/tris.md2',
  'models/objects/rocket/tris.md2',
  'models/objects/gibs/bone/tris.md2',
  'models/objects/gibs/bone2/tris.md2',
  'models/objects/gibs/meat/tris.md2',
  'models/objects/gibs/sm_meat/tris.md2',
  'models/objects/gibs/head2/tris.md2',
  'models/objects/gibs/chest/tris.md2',
  'models/objects/gibs/gear/tris.md2',
  'models/objects/gibs/sm_metal/tris.md2',
];
const MODELS = [...new Set([...MONSTER_KINDS.map((k) => k.model), ...EXTRA_MODELS])];

/** The arena, compiled and read back as a map: null when the demo's models are not open. */
type Arena = { bytes: Uint8Array; map: BspMap; world: LabWorld };

function useArena(size: number, pillars: number): Load<Arena | null> {
  const demo = useBeasts(useDemoPak());
  const { library, version } = useLibrary();
  return useLoad({
    queryKey: ['monsters-arena', version, size, pillars],
    enabled: demo.status !== 'loading',
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      if (!library.vfs.hasFile(MONSTER_KINDS[0]!.model)) return null;
      const bytes = BspWriter.write(buildArena({ size, pillars }).bsp);
      const map = parseBsp(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      return { bytes, map, world: worldFromMap(map) };
    },
    describeError: (e) => `The arena could not be built: ${e instanceof Error ? e.message : String(e)}.`,
  });
}

export function MonstersLab() {
  const params = useNumberParams(MONSTERS_PARAMS, DEFAULT_MONSTERS);
  const playerAt = useNumberParams(PLAYER_PARAMS, PLAYER_DEFAULTS);
  const [rosterText, setRosterText] = useSearchParam<string>('m', { default: DEFAULT_ROSTER_TEXT });
  const [mode, setMode] = useSearchParam<PlayerMode>('player', { default: 'fight', parse: parsePlayerMode });
  const [god, setGod] = useSearchParam<string>('god', { default: '0', parse: parseOnOff });
  const [still, setStill] = useSearchParam<string>('still', { default: '0', parse: parseOnOff });
  const [smart, setSmart] = useSearchParam<string>('smart', { default: '0', parse: parseOnOff });
  const [skills, setSkills] = useSearchParam<string>('skills', { default: '' });
  const [, setSearchParams] = useSearchParams();
  // Skills make monsters smarter whatever `smart` says, so off means no skills either. One update
  // for both: of two in the same tick, React Router keeps only the last.
  const setPlain = () =>
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        next.delete('smart');
        next.delete('skills');
        return next;
      },
      { replace: true },
    );
  const [camera, setCamera] = useSearchParam<CameraMode>('camera', { default: 'overview', parse: parseCamera });
  const [whoRaw, setWho] = useSearchParam<string>('who', { default: 'player', parse: parseWho });
  const roster = React.useMemo(() => readRoster(rosterText), [rosterText]);
  const names = React.useMemo(() => monsterNames(roster), [roster]);
  const setRoster = (next: readonly RosterMonster[]) => setRosterText(writeRoster(next));
  const v = params.values;
  const arena = useArena(v.size, v.pillars);
  // Who the camera and the drawn senses are about: the player, or a monster by its number from 1.
  const whoSlot = whoRaw === 'player' ? -1 : Number(whoRaw) - 1;
  const who = whoSlot >= 0 && whoSlot < roster.length ? whoSlot : mode === 'none' && roster.length ? 0 : -1;

  const setup = React.useMemo<ArenaSetup>(
    () => ({
      roster,
      player: { mode, x: playerAt.values.px, y: playerAt.values.py, god: god === '1' },
      tuning: {
        skill: v.skill,
        senses: { sightRange: v.sight, alertRange: v.alert, frontDot: v.front, ambushFrontDot: 0.15, hearingRange: v.hearing },
        movementDisabled: still === '1',
        smart: smart === '1',
        skills,
        damageScale: v.damage,
      },
    }),
    [roster, mode, playerAt.values.px, playerAt.values.py, god, still, smart, skills, v.skill, v.sight, v.alert, v.front, v.hearing, v.damage],
  );

  const extraChanged = [
    ...(rosterText !== DEFAULT_ROSTER_TEXT ? ['monsters'] : []),
    ...(mode !== 'fight' ? ['player'] : []),
    ...playerAt.changed.map((p) => p.label.toLowerCase()),
    ...(god === '1' ? ['god mode'] : []),
    ...(still === '1' ? ['ai_movement_disabled'] : []),
    ...(smart === '1' ? ['smarter monsters'] : []),
    ...(skills ? ['monster skills'] : []),
  ];

  return (
    <LabScreen
      title="Monsters lab"
      path={MONSTERS_PATH}
      stageName="The arena"
      params={MONSTERS_PARAMS}
      state={params}
      defaults={DEFAULT_MONSTERS}
      defaultWords="The game uses"
      unchanged="Three monsters and a player who fights back, every number at the game's value"
      noun="setting"
      extraChanged={extraChanged}
      lab={arena}
      empty={
        <EmptyState title="The demo's models are not open">
          The arena is built here, but its monsters and textures come from the Quake 2 demo's PAK, which the site downloads. Open it in the{' '}
          <TextLink to="/explore">explorer</TextLink>.
        </EmptyState>
      }
      leadControls={
        <>
          <Spawner roster={roster} arenaSize={v.size} onAdd={setRoster} />
          <RosterList roster={roster} names={names} arenaSize={v.size} onChange={setRoster} />
        </>
      }
      extraControls={
        <>
          <ChoiceGroup legend="Player" name="player" value={mode} onChange={(m) => setMode(m as PlayerMode)} choices={[...PLAYER_MODES]} />
          {mode !== 'none' ? (
            <>
              {PLAYER_PARAMS.map((p) => (
                <Field key={p.key} label={p.label} hint={`${p.hint} The lab starts them at ${playerAt.values[p.key] === PLAYER_DEFAULTS[p.key] ? 'this' : format.integer.format(PLAYER_DEFAULTS[p.key])}.`}>
                  <Slider value={playerAt.values[p.key]} onChange={(n) => playerAt.set(p.key, n)} min={p.min} max={p.max} step={p.step} unit={p.unit} />
                </Field>
              ))}
              <Switch label="God mode" detail="The player is hurt but never killed, so the fight goes on." on={god === '1'} onChange={(on) => setGod(on ? '1' : '0')} />
            </>
          ) : null}
          <Switch
            label="Smarter monsters"
            detail="Not id's: they find their way round walls to the player and call each other."
            on={smart === '1' || skills !== ''}
            onChange={(on) => (on ? setSmart('1') : setPlain())}
          />
          <SkillPicker value={skills} onChange={setSkills} />
          <Switch
            label="Monsters hold still"
            detail="ai_movement_disabled: they turn to face what they are after but never take a step."
            on={still === '1'}
            onChange={(on) => setStill(on ? '1' : '0')}
          />
        </>
      }
    >
      {({ map, world }) =>
        arena.status === 'ready' && arena.data ? (
          <Stage
            key={`${v.size}:${v.pillars}`}
            map={map}
            world={world}
            bytes={arena.data.bytes}
            setup={setup}
            names={names}
            size={v.size}
            camera={camera}
            setCamera={setCamera}
            who={who}
            setWho={(slot) => setWho(slot < 0 ? 'player' : String(slot + 1))}
          />
        ) : null
      }
    </LabScreen>
  );
}

function Spawner({ roster, arenaSize, onAdd }: { roster: readonly RosterMonster[]; arenaSize: number; onAdd: (next: RosterMonster[]) => void }) {
  const [kind, setKind] = React.useState(MONSTER_KINDS[0]!.id);
  const chosen = kindById(kind)!;
  return (
    <Field
      label="Spawn a monster"
      hint={`${chosen.label}: ${chosen.weapon}. ${chosen.port === 'ours' ? 'Not id’s: a strata-threedee animal with the port’s own AI.' : chosen.port === 'exact' ? 'Ported line by line from id’s rerelease and checked tick for tick against it.' : 'Still the port’s first version, not yet checked against id’s code.'}`}
    >
      <div className="flex gap-2">
        <NativeSelect value={kind} onChange={(e) => setKind(e.currentTarget.value)} className="min-w-0 flex-1">
          {MONSTER_KINDS.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
              {k.port === 'older' ? ' (older port)' : ''}
            </option>
          ))}
        </NativeSelect>
        <Button size="sm" onPress={() => onAdd([...roster, { kind, ...nextPlace(roster, arenaSize), ...MONSTER_DEFAULTS }])}>
          Spawn
        </Button>
      </div>
    </Field>
  );
}

function RosterList({ roster, names, arenaSize, onChange }: { roster: readonly RosterMonster[]; names: readonly string[]; arenaSize: number; onChange: (next: RosterMonster[]) => void }) {
  if (!roster.length) {
    return <p className="type-body-sm text-muted-foreground">No monsters yet. Pick one and press Spawn.</p>;
  }
  const edge = arenaSize / 2 - 32;
  const change = (i: number, patch: Partial<RosterMonster>) => onChange(roster.map((m, j) => (i === j ? { ...m, ...patch } : m)));
  return (
    <ul className="grid gap-1" aria-label="Monsters in the arena">
      {roster.map((m, i) => (
        <li key={i}>
          <Disclosure
            summary={
              <span>
                {names[i]}
                <span className="text-muted-foreground"> {describeKeys(m)}</span>
              </span>
            }
            actions={<RowAction label="Remove" subject={names[i]!} icon={Trash2} onPress={() => onChange(roster.filter((_, j) => j !== i))} />}
          >
            <div className="grid gap-3 py-2">
              <Field label="East–west" hint="From the middle of the arena.">
                <Slider value={m.x} onChange={(x) => change(i, { x })} min={-edge} max={edge} step={16} unit="u" />
              </Field>
              <Field label="North–south" hint="From the middle of the arena.">
                <Slider value={m.y} onChange={(y) => change(i, { y })} min={-edge} max={edge} step={16} unit="u" />
              </Field>
              <Field label="Facing" hint="Its angle key: 0 is east, 90 north.">
                <Slider value={m.yaw} onChange={(yaw) => change(i, { yaw })} min={0} max={359} step={1} unit="°" />
              </Field>
              <Field label="Health ×" hint="health_multiplier: its kind’s health times this.">
                <Slider value={m.health} onChange={(health) => change(i, { health })} min={0.25} max={4} step={0.25} />
              </Field>
              <Field label="Scale" hint="scale: its model and its box, bigger or smaller.">
                <Slider value={m.scale} onChange={(scale) => change(i, { scale })} min={0.5} max={2} step={0.1} />
              </Field>
              <Field label="Arrives at" hint="Seconds into the run it is spawned, as a monster a trigger brings in.">
                <Slider value={m.at} onChange={(at) => change(i, { at })} min={0} max={RUN_SECONDS - 5} step={1} unit="s" />
              </Field>
              <Switch
                label="Ambush"
                detail="Spawnflag 1: deaf to noises and with a narrower view until it has seen someone."
                on={m.ambush}
                onChange={(ambush) => change(i, { ambush })}
              />
            </div>
          </Disclosure>
        </li>
      ))}
    </ul>
  );
}

function describeKeys(m: RosterMonster): string {
  const parts: string[] = [];
  if (m.health !== 1) parts.push(`health ×${format.decimal.format(m.health)}`);
  if (m.scale !== 1) parts.push(`scale ${format.decimal.format(m.scale)}`);
  if (m.ambush) parts.push('ambush');
  if (m.at) parts.push(`at ${m.at} s`);
  return parts.length ? `(${parts.join(', ')})` : '';
}

// The game's own C++ and the port's, for what the sliders change.
const C_SOURCE_VISIBLE = excerpt(aiCpp, 'bool G_MonsterSourceVisible(edict_t *self, edict_t *client)');
const C_INFRONT = excerpt(aiCpp, 'bool infront(edict_t *self, edict_t *other)');
const C_FIND_TARGET = excerpt(aiCpp, 'bool FindTarget(edict_t *self)', { definition: true });
const TS_SOURCE_VISIBLE = excerpt(aiTs, 'function sourceVisible(self: Entity, client: Entity, sys: EntitySystem)');
const TS_INFRONT = excerpt(aiTs, 'export function infront(self: Entity, other: Entity');
const TS_FIND_TARGET = excerpt(aiTs, 'export function FindTarget(self: Entity, sys: EntitySystem)');

const EYES_HOME: Orbit = { target: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 64 };
const BEHIND_HOME: Orbit = { target: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 25, distance: 220 };

const RED: LineColour = { r: 1, g: 0.3, b: 0.25, a: 1 };

interface StageProps {
  map: BspMap;
  world: LabWorld;
  bytes: Uint8Array;
  setup: ArenaSetup;
  names: readonly string[];
  size: number;
  camera: CameraMode;
  setCamera: (camera: CameraMode) => void;
  who: number;
  setWho: (slot: number) => void;
}

function Stage({ map, world, bytes, setup, names, size, camera, setCamera, who, setWho }: StageProps) {
  const run = React.useMemo(() => new ArenaRun(bytes, setup), [bytes, setup]);
  const [moment, setMoment] = useSearchParam<string>('t', { default: '0', parse: parseTenths });
  const clock = useLabClock({
    duration: RUN_SECONDS,
    frame: FRAME_SECONDS,
    held: { time: Number(moment) / 10, set: (t) => setMoment(String(Math.round(t * 10))) },
  });
  const frame = run.at(clock.time);
  const watched = who >= 0 ? frame.monsters[who] : undefined;
  const viewer = who >= 0 ? (watched?.present ? watched : undefined) : frame.player.present ? frame.player : undefined;
  const eyes = camera === 'eyes' && !!viewer;

  const entities = React.useMemo<LabEntities>(() => {
    const hide = eyes ? viewer!.index : -1;
    return {
      models: MODELS,
      modelName: run.modelName,
      sources: frame.entities
        .filter((e) => e.index !== hide)
        .map((e) => ({ ...e, oldFrame: e.previousFrame, frameLerp: Math.min(1, (frame.time - e.frameChanged) / 0.1 + FRAME_SECONDS / 0.1) })),
    };
  }, [frame, run, eyes, viewer]);

  const overview = React.useMemo<Orbit>(() => ({ target: { x: 0, y: 0, z: 96 }, yaw: 90, pitch: 55, distance: size * 0.85 }), [size]);
  const free = React.useMemo<Orbit>(() => ({ target: { x: 0, y: -size / 2 + 96, z: 160 }, yaw: 90, pitch: 10, distance: 64 }), [size]);
  const follow = React.useMemo<LabFollow | undefined>(() => {
    if (!viewer || (camera !== 'eyes' && camera !== 'behind')) return undefined;
    if (camera === 'eyes') return { target: viewer.eye, yaw: viewer.angles.y, pitch: 'dead' in viewer && viewer.dead ? 0 : viewer.angles.x };
    return { target: { x: viewer.origin.x, y: viewer.origin.y, z: viewer.origin.z + 16 }, yaw: viewer.angles.y };
  }, [viewer, camera]);
  const home = camera === 'overview' || !follow ? (camera === 'free' ? free : overview) : camera === 'eyes' ? EYES_HOME : BEHIND_HOME;

  const draw = React.useCallback((lines: Lines) => drawSenses(lines, frame, setup, who, eyes), [frame, setup, who, eyes]);
  const { particles, lights } = React.useMemo(() => effectsAt(run, clock.time), [run, clock.time]);

  const alive = frame.monsters.filter((m) => m.present && !m.dead).length;
  const arrived = frame.monsters.filter((m) => m.present || m.dead).length;
  const events = run.eventsUntil(clock.time).slice(-14).reverse();
  const choices = [{ slot: -1, name: 'The player' }, ...names.map((name, slot) => ({ slot, name }))].filter((c) => c.slot >= 0 || setup.player.mode !== 'none');
  const whoName = who < 0 ? 'the player' : names[who];

  return (
    <div className="grid gap-4 p-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)]">
        <ChoiceGroup legend="Camera" name="camera" value={camera} onChange={(c) => setCamera(c as CameraMode)} choices={CAMERAS} />
        <Field label="Watching" hint="Whose eyes the camera uses, and whose senses are drawn.">
          <NativeSelect value={String(who)} onChange={(e) => setWho(Number(e.currentTarget.value))}>
            {choices.map((c) => (
              <option key={c.slot} value={c.slot}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>
      {(camera === 'eyes' || camera === 'behind') && !viewer ? (
        <Alert tone="info" title={`${whoName === 'the player' ? 'The player' : whoName} is not in the arena now`}>
          {who >= 0 && setup.roster[who] && setup.roster[who]!.at > clock.time
            ? `It arrives at ${setup.roster[who]!.at} s. Until then the camera looks down on the arena.`
            : 'The camera looks down on the arena instead.'}
        </Alert>
      ) : null}
      <LabScene
        label="The arena in 3D"
        shows={`The arena with ${format.count(alive, 'monster')} standing${eyes ? `, through ${whoName}'s eyes` : ''}.`}
        legend={
          <>
            Amber: who a monster is after, while it sees them. Grey: where it last saw them. For {whoName}: the sight range (grey ring), the alert range (amber), hearing (blue) and the view’s edges.
          </>
        }
        map={map}
        model={world.model}
        home={home}
        draw={draw}
        standAt={eyes || camera === 'free'}
        fly={camera === 'free'}
        follow={follow}
        entities={entities}
        particles={particles}
        lights={lights}
        timeSeconds={clock.time}
      />
      <LabPlayer clock={clock} label="The fight" frame={FRAME_SECONDS} precision="ms" />
      <MetricStrip label="At the playhead">
        <Metric label="Monsters standing" value={`${format.integer.format(alive)} of ${format.integer.format(arrived)}`} />
        {setup.player.mode !== 'none' ? <Metric label="Player health" value={frame.player.dead ? 'Dead' : format.integer.format(frame.player.health)} /> : null}
        <Metric label="Game frame" value={format.integer.format(Math.round(frame.time / FRAME_SECONDS))} />
      </MetricStrip>
      <DataTable
        caption="The monsters at the playhead"
        rows={[...frame.monsters]}
        rowKey={(m) => String(m.slot)}
        columns={[
          { key: 'name', header: 'Monster', cell: (m) => m.name, value: (m) => m.name },
          { key: 'state', header: 'Doing', cell: (m) => m.state, value: (m) => m.state },
          { key: 'after', header: 'After', cell: (m) => describeTarget(m.enemy, names), value: (m) => describeTarget(m.enemy, names) },
          { key: 'health', header: 'Health', numeric: true, value: (m) => (m.present || m.dead ? m.health : null) },
          {
            key: 'watch',
            header: 'Watch',
            hideHeader: true,
            cell: (m) => (m.slot === who ? null : <RowAction label="Watch" subject={m.name} onPress={() => setWho(m.slot)} />),
          },
        ]}
      />
      <section aria-label="What happened" className="grid gap-1">
        <h3 className="type-label">What happened, latest first</h3>
        {events.length ? (
          <ol className="grid gap-0.5 type-body-sm">
            {events.map((e, i) => (
              <li key={`${e.time}-${i}`}>
                <span className="tabular-nums text-muted-foreground">{format.runningTime(e.time)}</span> {e.who === 'player' ? 'The player' : names[e.who]} {e.text}.
              </li>
            ))}
          </ol>
        ) : (
          <p className="type-body-sm text-muted-foreground">Nothing yet. Press play.</p>
        )}
      </section>
      <SourcePair
        heading="How a monster finds someone to fight"
        note="Each think, a monster with nothing to fight calls FindTarget: first a player it can see, then one another monster is already after, then a noise. Sight range, alert range and hearing range are the numbers on the sliders; in id’s code they are literals."
      >
        <SourceCode title="id's C++ (2023 rerelease)" file={RERELEASE('g_ai.cpp')} excerpt={C_FIND_TARGET} />
        <SourceCode title="The port" file={PORT('packages/game/src/ai/g_ai.ts')} excerpt={TS_FIND_TARGET} />
      </SourcePair>
      <SourcePair heading="What counts as seen" note="A player is seen when they are close enough, nothing opaque is between their eyes, and they are in front: the view cone slider is the -0.3 in infront.">
        <SourceCode title="id's C++ (2023 rerelease)" file={RERELEASE('g_ai.cpp')} excerpt={C_SOURCE_VISIBLE} />
        <SourceCode title="The port" file={PORT('packages/game/src/ai/g_ai.ts')} excerpt={TS_SOURCE_VISIBLE} />
        <SourceCode title="id's C++ (2023 rerelease)" file={RERELEASE('g_ai.cpp')} excerpt={C_INFRONT} />
        <SourceCode title="The port" file={PORT('packages/game/src/ai/g_ai.ts')} excerpt={TS_INFRONT} />
      </SourcePair>
      <FurtherReading
        items={[
          {
            title: 'Quake II rerelease game source: g_ai.cpp',
            href: 'https://github.com/id-Software/quake2-rerelease-dll/blob/main/rerelease/g_ai.cpp',
            by: 'id Software',
            adds: 'the whole of the monsters’ thinking: ai_stand, ai_walk, ai_run and the attack checks this lab runs.',
          },
          {
            title: 'Quake II rerelease game source: m_soldier.cpp',
            href: 'https://github.com/id-Software/quake2-rerelease-dll/blob/main/rerelease/m_soldier.cpp',
            by: 'id Software',
            adds: 'one monster from end to end: its frames, its attacks, its dodge and duck, and its pain.',
          },
        ]}
      />
    </div>
  );
}

function describeTarget(t: Target | null, names: readonly string[]): string {
  if (!t) return format.missing;
  if (t.kind === 'player') return 'The player';
  if (t.kind === 'noise') return 'A noise';
  return names[t.slot] ?? format.missing;
}

/** A ring on the floor around a point, as line segments. */
function ring(lines: Lines, centre: Vec, radius: number, colour: LineColour): void {
  if (radius <= 0) return;
  const n = 48;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const b = ((i + 1) / n) * Math.PI * 2;
    lines.line(
      { x: centre.x + Math.cos(a) * radius, y: centre.y + Math.sin(a) * radius, z: centre.z },
      { x: centre.x + Math.cos(b) * radius, y: centre.y + Math.sin(b) * radius, z: centre.z },
      colour,
    );
  }
}

const box = (lines: Lines, at: Vec, mins: Vec, maxs: Vec, colour: LineColour) =>
  lines.box({ x: at.x + mins.x, y: at.y + mins.y, z: at.z + mins.z }, { x: at.x + maxs.x, y: at.y + maxs.y, z: at.z + maxs.z }, colour);

/** What the game is thinking, drawn over the arena. */
function drawSenses(lines: Lines, frame: ArenaFrame, setup: ArenaSetup, who: number, eyes: boolean): void {
  const eyeOf = (t: Target): Vec | undefined =>
    t.kind === 'player' ? frame.player.eye : t.kind === 'monster' ? frame.monsters[t.slot]?.eye : t.at;
  const player = frame.player;
  if (player.present && !(eyes && who < 0)) box(lines, player.origin, player.mins, player.maxs, player.dead ? GREY : BLUE);
  for (const m of frame.monsters) {
    if (!m.present || m.dead) continue;
    if (!(eyes && m.slot === who)) box(lines, m.origin, m.mins, m.maxs, m.slot === who ? AMBER : GREY);
    if (!m.enemy) continue;
    const to = m.sees ? eyeOf(m.enemy) : (m.lastSighting ?? eyeOf(m.enemy));
    if (to) lines.line(m.eye, to, m.sees ? AMBER : GREY);
  }
  const m: MonsterView | undefined = who >= 0 ? frame.monsters[who] : undefined;
  if (!m?.present || m.dead) return;
  const { senses } = setup.tuning;
  const floor = { x: m.origin.x, y: m.origin.y, z: m.origin.z + m.mins.z + 1 };
  ring(lines, floor, senses.sightRange, GREY);
  ring(lines, floor, senses.alertRange, AMBER);
  ring(lines, floor, senses.hearingRange, BLUE);
  // The view's edges: infront's dot is the cosine of the half-angle.
  const dot = m.ambush && !m.enemy ? senses.ambushFrontDot : senses.frontDot;
  if (dot > -1) {
    const half = Math.acos(Math.max(-1, Math.min(1, dot)));
    const yaw = (m.angles.y * Math.PI) / 180;
    for (const side of [-1, 1]) {
      const a = yaw + side * half;
      lines.line(m.eye, { x: m.eye.x + Math.cos(a) * senses.sightRange, y: m.eye.y + Math.sin(a) * senses.sightRange, z: m.eye.z }, RED);
    }
  }
}

/** Muzzle flashes as brief lights and impacts as a few sparks or drops of blood, from the frames just gone. */
function effectsAt(run: ArenaRun, time: number): { particles: SceneParticle[]; lights: SceneLight[] } {
  const particles: SceneParticle[] = [];
  const lights: SceneLight[] = [];
  const now = Math.round(time / FRAME_SECONDS);
  for (let n = Math.max(0, now - 8); n <= now; n++) {
    const f = run.frames[n];
    if (!f) continue;
    const age = (now - n) * FRAME_SECONDS;
    for (const e of f.effects) {
      if (e.kind === 'muzzleflash' || e.kind === 'muzzleflash2') {
        if (age > 0.1) continue;
        const shooter = f.entities.find((x) => x.index === e.entity);
        if (shooter) lights.push({ origin: { ...shooter.origin, z: shooter.origin.z + 16 }, colour: { x: 1, y: 0.9, z: 0.5 }, intensity: 200 });
        continue;
      }
      const blood = e.type === TempEntity.BLOOD || e.type === TempEntity.GREENBLOOD;
      const colour: [number, number, number, number] = blood ? [0.7, 0.05, 0.05, 1 - age * 4] : [1, 0.85, 0.3, 1 - age * 4];
      if (age > 0.2) continue;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + n;
        const r = 2 + age * 60;
        particles.push({ origin: { x: e.pos.x + Math.cos(a) * r, y: e.pos.y + Math.sin(a) * r, z: e.pos.z + (i % 3) * 2 - age * 40 }, colour });
      }
    }
  }
  return { particles, lights };
}

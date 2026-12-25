/**
 * Both sides of the rerelease game lockstep: id's rerelease game hosted by
 * oracle/rerelease/host.cpp, and the TS game on the same map driven by the same scripted player,
 * each dumped tick by tick in the host's shape.
 */
import { arenaBsp, arenaFile, isArena } from './arena';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ConfigStringIndex, MAX_CONFIGSTRINGS } from '@quake2ts/shared';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import { AIFlags, DamageMod, EntityFlags, type Entity, type EntitySystem, ITEMLIST, itemCount, T_Damage, type Damageable } from '@quake2ts/game';
import type { UserCommand } from '@quake2ts/shared';
import { BUILD_DIR, FULL_PAK_PATH, PAK_PATH, extractMap } from './oracle';
import { readRoute, routeCommand, routeCommands } from './route';

type S3 = [number, number, number];

export interface PlayerState {
  pm_type: number;
  origin: S3;
  velocity: S3;
  pm_flags: number;
  pm_time: number;
  delta: S3;
  viewheight: number;
  viewangles: S3;
  viewoffset?: S3;
  kick?: S3;
  gunangles?: S3;
  gunoffset?: S3;
  gunindex: number;
  gunframe: number;
  gunskin?: number;
  gunrate?: number;
  blend?: [number, number, number, number];
  damage_blend?: [number, number, number, number];
  fov?: number;
  rdflags?: number;
  stats?: number[];
}

export interface Edict {
  n: number;
  classname: string;
  origin: S3;
  angles: S3;
  model: [number, number, number, number];
  /** The models' names, from CS_MODELS ('' for none). */
  modelNames?: string[];
  frame: number;
  skin: number;
  solid: number;
  svflags: number;
  mins: S3;
  maxs: S3;
  old_origin?: S3;
  effects?: number;
  renderfx?: number;
  sound?: number;
  event?: number;
  alpha?: number;
  scale?: number;
  owner?: number;
  clipmask?: number;
  ps?: PlayerState;
  /** The game's own fields (game_fields.cpp rg_fields): life, movement and, for a client, its inventory. */
  g?: GameFields;
}

export interface GameFields {
  health: number;
  max_health: number;
  deadflag: number;
  takedamage: number;
  movetype: number;
  velocity: S3;
  avelocity: S3;
  /** The edict standing on, -1 for none. */
  ground: number;
  waterlevel: number;
  watertype: number;
  flags: number;
  /** A client's weapon in hand, by its item's classname. */
  weapon?: string;
  /** A client's inventory: item classname to count, items held only. */
  inv?: Record<string, number>;
  /** The rest of the game's state (game_fields.cpp rg_fields "s"): see EdictState. */
  s?: EdictState;
}

/**
 * Per-edict game state beyond what the clients see: the edicts it is after (indexes, -1 for none),
 * when it thinks next (level milliseconds, 0 for never), its counters and spawn keys, and, for a
 * monster, mover or client, the state its own code keeps.
 */
export interface EdictState {
  enemy: number;
  oldenemy: number;
  goal: number;
  movetarget: number;
  owner: number;
  activator: number;
  nextthink: number;
  think: number;
  count: number;
  dmg: number;
  spawnflags: number;
  mass: number;
  gravity: number;
  speed: number;
  wait: number;
  delay: number;
  painDebounce: number;
  airFinished: number;
  targetname: string;
  target: string;
  killtarget: string;
  message: string;
  /** The monster's AI flags by name, sorted and space-separated (see AI_FLAG_NAMES). */
  aiflags?: string | number;
  powerArmor?: [number, number];
  /** A monster's monsterinfo timers and AI state, times in ms. */
  mi?: { attack_state: number; attack_finished: number; pausetime: number; search_time: number; trail_time: number; idle_time: number; melee_debounce: number; random_change: number; bad_move: number; last_sighting: S3; ideal_yaw: number };
  moverState?: number;
  client?: {
    weaponstate: number;
    quad: number;
    invincible: number;
    breather: number;
    enviro: number;
    silencer: number;
    mgshots: number;
    score: number;
    killerYaw: number;
  };
}

/** The level's counters (game_fields.cpp rg_level), once a tick. */
export interface LevelState {
  time: number;
  killed_monsters: number;
  total_monsters: number;
  found_secrets: number;
  total_secrets: number;
  found_goals: number;
  total_goals: number;
  intermissiontime: number;
  changemap: string;
  exitintermission: number;
}

/**
 * Something the game sent this tick other than entity state, as host.cpp records it:
 * ["mc", multicast_t, origin, writes] and ["uc", entity, reliable, writes] for a message (its
 * gi.Write* values: the svc byte first, vectors as [x, y, z], entities as numbers);
 * ["snd" | "psnd" | "lsnd", entity, channel, sound name, volume, attenuation, timeofs, origin?];
 * ["print" | "cp" | "bprint" | "loc", entity, level, text].
 */
export type GameEvent = (string | number | number[] | (string | number | number[] | null)[] | null)[];

export interface Tick {
  tick: number;
  e: Edict[];
  /** What the game sent this tick (effects, sounds, prints), in order. */
  ev?: GameEvent[];
  /** How many 32-bit words the game's random engine has drawn since it was seeded. */
  rng?: number;
  /** The level's counters and clock. */
  lv?: LevelState;
}

/** A run: the ticks, and the configstrings once the player has begun (index to value). */
export interface Run {
  ticks: Tick[];
  configstrings: Map<number, string>;
}

/** CS_MODELS, where the model names start (configstring index of model 0). */
const CS_MODELS = 62;

/** How a run is set up: single player (the default) or deathmatch, which has no monsters. */
export interface RunOptions {
  /** Called after each TS game frame, before its dump takes the frame's events (the fuzzer's scene check). */
  observe?: (game: TsGame, tick: number) => void;
  deathmatch?: boolean;
  /**
   * Leaves every monster_ entity out of the map (the host's nomonsters=1). Monsters are slice 4, and
   * until then their random draws would put every random choice of the player's out of step.
   */
  nomonsters?: boolean;
  /** The world hurts the player at DAMAGE_SCRIPT's ticks (the host's damage=1). */
  damage?: boolean;
  /**
   * Every monster hunts the player from its first frame (the host's hunt=1: "hackflags" "1",
   * HACKFLAG_ATTACK_PLAYER, on each monster_) and the player is in god mode, so every monster's
   * attacks run for the whole script.
   */
  hunt?: boolean;
  /** Replays this route file's usercmds in place of the script (the host's route=<file>; oracle/tests/route.ts). */
  route?: string;
  /** More players, each replaying its route file beside the first (the host's player=<file>). */
  players?: readonly string[];
  /** The player cannot be hurt (FL_GODMODE), without hunt's monster flags (the host's god=1). */
  god?: boolean;
  /** "x,y,z,yaw": the single-player start moved here (the host's start=; movedStart). */
  start?: string;
  /** Names the run's output file, so parallel runs on one map do not share it. */
  tag?: string;
  /** Override the PAK file used to load `maps/<map>.bsp` (for retail/expansion maps). */
  pakPath?: string;
  /** Override the extracted on-disk BSP file passed to `q2rgame`. */
  bspFile?: string;
  /** Override the file reader passed to `LocalHost` (for multi-mod / loose-file games). */
  readFile?: (path: string) => Uint8Array | undefined;
  /** Optional subprocess timeout in milliseconds for `q2rgame`. */
  timeoutMs?: number;
}

/** host.cpp's damage_script: at each tick, between ClientThink and the game frame, the world hurts
 * the player, pushing along `dir`, struck `off` its origin. */
export const DAMAGE_SCRIPT: { tick: number; dir: S3; off: S3; damage: number; knockback: number; dflags: number }[] = [
  { tick: 50, dir: [1, 0, 0], off: [16, 0, 0], damage: 10, knockback: 20, dflags: 0 },
  { tick: 130, dir: [0, 1, 0], off: [0, -16, 8], damage: 25, knockback: 40, dflags: 0 },
  { tick: 133, dir: [0, 0, 1], off: [0, 0, 0], damage: 2, knockback: 0, dflags: 2 /* DAMAGE_NO_ARMOR */ },
  { tick: 400, dir: [-1, 0, 0], off: [-16, 0, 0], damage: 15, knockback: 10, dflags: 0 },
  { tick: 520, dir: [0, -1, 0], off: [8, 16, -8], damage: 4, knockback: 60, dflags: 0 },
];

/** demo1 is in the repository's pak.pak; demo2 and demo3 only in the fetched demo pak0.pak. */
export const pakFor = (map: string) => (map === 'demo1' || !existsSync(FULL_PAK_PATH) ? PAK_PATH : FULL_PAK_PATH);

const suffix = (opts: RunOptions) => opts.tag ? `-${opts.tag}` : `${opts.deathmatch ? '-dm' : ''}${opts.nomonsters ? '-nomonsters' : ''}${opts.damage ? '-damage' : ''}${opts.hunt ? '-hunt' : ''}${opts.route ? `-${basename(opts.route, '.txt')}` : ''}${opts.players ? `-${opts.players.length + 1}players` : ''}`;

/** A file of one JSON value a line, read line by line (a long demo run is bigger than a string can be). */
function readJsonLines(file: string): any[] {
  const buf = readFileSync(file);
  const out: any[] = [];
  let start = 0;
  while (start < buf.length) {
    let end = buf.indexOf(10, start);
    if (end < 0) end = buf.length;
    if (end > start) out.push(JSON.parse(buf.toString('utf8', start, end)));
    start = end + 1;
  }
  return out;
}

/** The rerelease game on `map` for `ticks` ticks, through build/q2rgame (or Q2RGAME_BIN). */
export function runRerelease(map: string, ticks: number, opts: RunOptions = {}): Run {
  const bin = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');
  const file = opts.bspFile ?? (isArena(map) ? arenaFile(map) : extractMap(`maps/${map}.bsp`, opts.pakPath ?? pakFor(map)).file);
  const out = join(BUILD_DIR, `rgame-${map}${suffix(opts)}.jsonl`);
  const args = [...(opts.deathmatch ? ['deathmatch=1'] : []), ...(opts.nomonsters ? ['nomonsters=1'] : []), ...(opts.damage ? ['damage=1'] : []), ...(opts.hunt ? ['hunt=1'] : []), ...(opts.route ? [`route=${opts.route}`] : []), ...(opts.players ?? []).map((p) => `player=${p}`), ...(opts.god ? ['god=1'] : []), ...(opts.start ? [`start=${opts.start}`] : [])];
  execFileSync(bin, [file, map, out, String(ticks), ...args], {
    timeout: opts.timeoutMs,
    maxBuffer: 512 * 1024 * 1024,
  });
  const lines = readJsonLines(out);
  // the configstrings once the player has begun, and the indexes precached during the run (the
  // host dumps them again at the end; an index, once given, never changes)
  const css = lines.filter((j) => j.t === 'cs').map((j) => j.cs as Record<string, string>);
  const configstrings = new Map(Object.entries(css[0]!).map(([k, v]) => [Number(k), v] as const));
  const finalCs = new Map(Object.entries(css[css.length - 1]!).map(([k, v]) => [Number(k), v] as const));
  const ticksOut: Tick[] = lines
    .filter((j) => j.t === 'ents')
    .map((j) => ({
      tick: j.tick,
      rng: j.rng,
      lv: j.lv,
      ev: j.ev,
      e: (j.e as Edict[]).map((e) => ({ ...e, g: e.g?.s?.aiflags !== undefined ? { ...e.g, s: { ...e.g.s, aiflags: aiFlagsC(e.g.s.aiflags as number) } } : e.g, modelNames: e.model.map((i) => (i ? (finalCs.get(CS_MODELS + i) ?? `?${i}`) : '')) })),
    }));
  return { ticks: ticksOut, configstrings };
}

/** host.cpp's script(): eight one-second phases at 40 ticks a second. */
export function scriptCommand(t: number): UserCommand {
  const phase = Math.floor(t / 40) % 8;
  let forwardmove = 0;
  let sidemove = 0;
  let buttons = 0;
  switch (phase) {
    case 0: forwardmove = 400; break;
    case 1: forwardmove = 200; sidemove = 200; break;
    case 2: forwardmove = 400; if (t % 20 < 2) buttons = 8; break;
    case 3: sidemove = -400; buttons = t % 8 < 4 ? 1 : 0; break;
    case 4: forwardmove = -200; buttons = 16; break;
    case 5: forwardmove = 400; buttons = 1; break;
    case 6: forwardmove = 300; break;
    case 7: forwardmove = 400; sidemove = t % 16 < 8 ? 300 : -300; break;
  }
  return {
    msec: 25,
    buttons,
    angles: { x: t % 60 < 30 ? 10 : -10, y: (t * 3) % 360, z: 0 },
    forwardmove,
    sidemove,
    upmove: 0,
    sequence: t,
    lightlevel: 0,
    impulse: 0,
  } as UserCommand;
}

/** host.cpp's without_monsters: the entity string less every { ... } block of a monster_. */
export function withoutMonsters(raw: string): string {
  let out = '';
  let pos = 0;
  while (pos < raw.length) {
    const open = raw.indexOf('{', pos);
    if (open < 0) break;
    const close = raw.indexOf('}', open);
    if (close < 0) break;
    const block = raw.slice(open, close + 1);
    if (!block.includes('"classname" "monster_')) out += `${block}\n`;
    pos = close + 1;
  }
  return out;
}

/** host.cpp's hunting: "hackflags" "1" at the top of every monster_ block. */
export function hunting(raw: string): string {
  let out = '';
  let pos = 0;
  while (pos < raw.length) {
    const open = raw.indexOf('{', pos);
    if (open < 0) break;
    const close = raw.indexOf('}', open);
    if (close < 0) break;
    let block = raw.slice(open, close + 1);
    if (block.includes('"classname" "monster_')) block = `{\n"hackflags" "1"${block.slice(1)}`;
    out += `${block}\n`;
    pos = close + 1;
  }
  return out;
}

const v = (p: { x: number; y: number; z: number } | undefined): S3 => (p ? [p.x, p.y, p.z] : [0, 0, 0]);

/** host.cpp's moved_start: the first info_player_start with no targetname moved to "x,y,z,yaw". */
export function movedStart(raw: string, start: string): string {
  const [x, y, z, yaw] = start.split(',').map((n) => Math.fround(Number(n)));
  let out = '';
  let pos = 0;
  let done = false;
  while (pos < raw.length) {
    const open = raw.indexOf('{', pos);
    if (open < 0) break;
    const close = raw.indexOf('}', open);
    if (close < 0) break;
    let block = raw.slice(open, close + 1);
    if (!done && block.includes('"classname" "info_player_start"') && !block.includes('"targetname"')) {
      block = `{\n"classname" "info_player_start"\n"origin" "${g(x!)} ${g(y!)} ${g(z!)}"\n"angle" "${g(yaw!)}"\n}`;
      done = true;
    }
    out += `${block}\n`;
    pos = close + 1;
  }
  return out;
}

/** printf's %g: six significant digits, no trailing zeros. */
function g(n: number): string {
  if (n === 0) return '0';
  const exp = Math.floor(Math.log10(Math.abs(n)));
  if (exp < -5 || exp >= 6) return n.toExponential(5).replace(/\.?0+e/, 'e').replace(/e([+-])(\d)$/, 'e$10$2');
  return String(Number(n.toPrecision(6)));
}

/** One gi.Write* value as host.cpp records it: vectors as [x, y, z], entities by number. */
function writeValue(a: unknown): string | number | number[] | null {
  if (a === undefined || a === null) return null;
  if (typeof a === 'number' || typeof a === 'string') return a;
  if (typeof a === 'boolean') return a ? 1 : 0;
  if (typeof a === 'object') {
    const o = a as { x?: number; y?: number; z?: number; index?: number };
    if (typeof o.index === 'number') return o.index;
    if (typeof o.x === 'number') return [o.x, o.y ?? 0, o.z ?? 0];
  }
  return null;
}

/** The TS inventory as host.cpp's rg_fields lists the rerelease's: item classname to count. */
export function inventoryByClassname(client: { inventory?: unknown }): { weapon: string; inv: Record<string, number> } {
  const inv = client.inventory as { currentWeapon?: string };
  const WEAPON_CLASS: Record<string, string> = { grenades: 'ammo_grenades', trap: 'ammo_trap', tesla: 'ammo_tesla', bfg10k: 'weapon_bfg', disruptor: 'weapon_disintegrator', ionripper: 'weapon_boomer', prox_launcher: 'weapon_proxlauncher' };
  const weaponClass = (w: string) => WEAPON_CLASS[w] ?? `weapon_${w}`;
  // pers.inventory, as the TS game reads it (itemCount)
  const out: Record<string, number> = {};
  const ent = { client } as unknown as Parameters<typeof itemCount>[0];
  for (const it of ITEMLIST) {
    if (!it?.classname) continue;
    const n = itemCount(ent, it.id);
    if (n) out[it.classname] = n;
  }
  return { weapon: inv.currentWeapon ? weaponClass(inv.currentWeapon) : '', inv: out };
}

/** A host command from a route line ("!hurt damage knockback dflags dx dy dz ox oy oz"), as host.cpp reads it. */
export interface Hurt { damage: number; knockback: number; dflags: number; dir: S3; off: S3 }

export function parseHostCommand(c: string): Hurt {
  const m = /^!hurt (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+)$/.exec(c);
  if (!m) throw new Error(`unknown host command: ${c}`);
  const n = m.slice(1).map(Number);
  const f = Math.fround;
  return { damage: n[0]!, knockback: n[1]!, dflags: n[2]!, dir: [f(n[3]!), f(n[4]!), f(n[5]!)], off: [f(n[6]!), f(n[7]!), f(n[8]!)] };
}

/** The TS game on one map, run a tick at a time as host.cpp runs the rerelease, recording what it sends. */
export class TsGame {
  readonly host: LocalHost;
  /** What the game sent since the last dump. */
  events: GameEvent[] = [];

  constructor(map: string, opts: RunOptions = {}) {
    let readFileFn = opts.readFile;
    if (!readFileFn) {
      const buf = readFileSync(opts.pakPath ?? pakFor(map));
      const pak = PakArchive.fromArrayBuffer('pak.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      readFileFn = (p) => (pak.getEntry(p) ? pak.readFile(p) : undefined);
    }
    const events = () => this.events;
    const host = new LocalHost({
      readFile: (p) => {
        if (opts.readFile) {
          const fromOverride = opts.readFile(p);
          if (fromOverride !== undefined) return fromOverride;
          if (isArena(map) && p === `maps/${map}.bsp`) return arenaBsp(map);
          return undefined;
        }
        return isArena(map) && p === `maps/${map}.bsp` ? arenaBsp(map) : readFileFn!(p);
      },
      deathmatch: opts.deathmatch, bots: opts.players?.length ?? 0,
      entityString: (raw) => {
        let s = opts.nomonsters ? withoutMonsters(raw) : raw;
        if (opts.hunt) s = hunting(s);
        if (opts.start) s = movedStart(s, opts.start);
        return s;
      },
    // what the game sends, recorded in host.cpp's shape (GameEvent)
    instrument: (imports, engine) => {
      const mc = imports.multicast;
      imports.multicast = (origin, type, event, ...args) => {
        events().push(['mc', type, [origin.x, origin.y, origin.z], [event, ...args.map(writeValue)]]);
        mc?.(origin, type, event, ...args);
      };
      const uc = imports.unicast;
      imports.unicast = (ent, reliable, event, ...args) => {
        events().push(['uc', ent.index, reliable ? 1 : 0, [event, ...args.map(writeValue)]]);
        uc?.(ent, reliable, event, ...args);
      };
      const snd = engine.sound;
      engine.sound = (ent, channel, name, volume, attenuation, timeofs) => {
        events().push(['snd', ent ? ent.index : -1, channel, name, volume, attenuation, timeofs]);
        snd?.(ent, channel, name, volume, attenuation, timeofs);
      };
      const lsnd = engine.localSound;
      engine.localSound = (target, origin, ent, channel, name, volume, attenuation, timeofs) => {
        const e: GameEvent = ['lsnd', ent ? ent.index : -1, channel, name, volume, attenuation, timeofs];
        if (origin) e.push([origin.x, origin.y, origin.z]);
        events().push(e);
        if (lsnd) lsnd(target, origin, ent, channel, name, volume, attenuation, timeofs);
        else snd?.(ent, channel, name, volume, attenuation, timeofs);
      };
      const psnd = (imports as { positioned_sound?: (...a: never[]) => void }).positioned_sound;
      (imports as Record<string, unknown>).positioned_sound = (origin: { x: number; y: number; z: number }, ent: { index: number } | null, channel: number, index: number, volume: number, attenuation: number, timeofs: number) => {
        events().push(['psnd', ent ? ent.index : -1, channel, this.host.configstring(ConfigStringIndex.Sounds + index) ?? '', volume, attenuation, timeofs, [origin.x, origin.y, origin.z]]);
        (psnd as ((...a: unknown[]) => void) | undefined)?.(origin, ent, channel, index, volume, attenuation, timeofs);
      };
      const cp = engine.centerprintf;
      engine.centerprintf = (ent, message) => {
        events().push(['cp', ent ? ent.index : -1, 0, message]);
        cp?.(ent, message);
      };
    },
    });
    this.host = host;
    host.loadMap(map);
    if (opts.hunt || opts.god) host.player!.flags |= EntityFlags.GodMode;
  }

  /** Every configstring that is set. */
  configstrings(): Map<number, string> {
    const configstrings = new Map<number, string>();
    for (let i = 0; i < MAX_CONFIGSTRINGS; i++) {
      const v = this.host.configstring(i);
      if (v) configstrings.set(i, v);
    }
    return configstrings;
  }

  /** One tick as host.cpp runs it: the client commands, ClientThink, the hurts, the game frame. */
  tick(cmd: UserCommand, commands: readonly string[] = [], hurts: readonly Hurt[] = [], others: readonly { cmd: UserCommand; commands: readonly string[] }[] = []): void {
    const host = this.host;
    // the others' commands and usercmds, run after the first's ClientThink as the host does
    host.botCommand = (bot) => {
      const other = others[host.bots.indexOf(bot)];
      for (const c of other?.commands ?? []) clientCommand(this, c, bot);
      return other?.cmd ?? {};
    };
    const all = [...hurts];
    for (const c of commands) {
      if (c.startsWith('!')) all.push(parseHostCommand(c));
      else clientCommand(this, c);
    }
    const f = Math.fround;
    host.frame(cmd, () => {
      const game = host.map.game;
      const player = host.player!;
      const world = game.entities.world as unknown as Damageable;
      for (const d of all) {
        const point = { x: f(player.origin.x + d.off[0]), y: f(player.origin.y + d.off[1]), z: f(player.origin.z + d.off[2]) };
        T_Damage(player as unknown as Damageable, world, world, { x: d.dir[0], y: d.dir[1], z: d.dir[2] }, point, { x: 0, y: 0, z: 0 },
          d.damage, d.knockback, d.dflags, DamageMod.UNKNOWN, game.entities.timeSeconds, undefined, undefined, game.entities);
      }
    });
  }

  /** The game asked for the next map (ExitLevel): a server would load it here. */
  get exited(): boolean {
    return this.host.serverCommands.some((c) => /^(gamemap|endgame) /.test(c));
  }

  /** Every in-use edict and what was sent since the last dump, in host.cpp's shape. */
  dump(t: number): Tick {
    const host = this.host;
    const e: Edict[] = [];
    host.map.game.entities.forEachEntity((ent) => {
      const c = ent.client;
      e.push({
        n: ent.index,
        classname: ent.classname ?? '',
        origin: v(ent.origin),
        angles: v(ent.angles),
        model: [ent.modelindex ?? 0, ent.modelindex2 ?? 0, ent.modelindex3 ?? 0, ent.modelindex4 ?? 0],
        modelNames: [ent.modelindex, ent.modelindex2, ent.modelindex3, ent.modelindex4].map((i) => (i ? (host.modelName(i) ?? `?${i}`) : '')),
        frame: ent.frame ?? 0,
        skin: ent.skin ?? 0,
        solid: ent.solid,
        svflags: ent.svflags,
        mins: v(ent.mins),
        maxs: v(ent.maxs),
        old_origin: v(ent.old_origin),
        effects: ent.effects ?? 0,
        renderfx: ent.renderfx ?? 0,
        sound: ent.sound ?? 0,
        event: ent.event ?? 0,
        alpha: ent.alpha ?? 0,
        scale: ent.scale ?? 0,
        clipmask: ent.clipmask ?? 0,
        ps: c
          ? {
              pm_type: c.pm_type ?? 0,
              origin: v(ent.origin),
              velocity: v(ent.velocity),
              pm_flags: c.pm_flags ?? 0,
              pm_time: c.pm_time ?? 0,
              delta: v(c.delta_angles),
              viewheight: ent.viewheight,
              viewangles: v(c.ps?.viewangles),
              viewoffset: v(c.ps?.viewoffset),
              kick: v(c.ps?.kick_angles),
              gunangles: v(c.ps?.gunangles),
              gunoffset: v(c.ps?.gunoffset),
              gunindex: c.gunindex ?? 0,
              gunframe: c.gun_frame ?? 0,
              gunskin: c.gunskin ?? 0,
              gunrate: c.gunrate ?? 0,
              blend: [...((c.ps as { screen_blend?: [number, number, number, number] } | undefined)?.screen_blend ?? [0, 0, 0, 0])],
              damage_blend: [...((c.ps as { damage_blend?: [number, number, number, number] } | undefined)?.damage_blend ?? [0, 0, 0, 0])],
              fov: c.fov ?? 0,
              rdflags: c.rdflags ?? 0,
              stats: [...((c.ps as { stats?: number[] } | undefined)?.stats ?? [])], // a copy: the client keeps one array
            }
          : undefined,
        g: {
          health: ent.health ?? 0,
          max_health: ent.max_health ?? 0,
          deadflag: ent.deadflag ? 1 : 0,
          takedamage: ent.takedamage ? 1 : 0,
          movetype: ent.movetype ?? 0,
          velocity: v(ent.velocity),
          avelocity: v(ent.avelocity),
          ground: ent.groundentity ? ent.groundentity.index : -1,
          waterlevel: ent.waterlevel ?? 0,
          watertype: ent.watertype ?? 0,
          flags: (ent.flags ?? 0) >>> 0,
          ...(c ? inventoryByClassname(c) : {}),
          s: edictState(ent),
        },
      });
    });
    e.sort((a, b) => a.n - b.n);
    const ev = this.events;
    this.events = [];
    return { tick: t, e, rng: host.map.game.random.draws, lv: levelState(host.map.game.entities), ev };
  }
}

/**
 * monster_ai_flags_t (g_local.h) bit by bit, with the name each has in the port's AIFlags. The port
 * numbers its flags its own way (and keeps AI_STINKY, AI_STUNK and the bits above 31 in other fields),
 * so the two games' flags are compared by name; a flag the port has no counterpart for (nav-node path
 * finding, the 40 Hz tick rate) is left out of both.
 */
const AI_FLAG_NAMES: [bit: number, c: string, ts: keyof typeof AIFlags][] = [
  [0, 'STAND_GROUND', 'StandGround'], [1, 'TEMP_STAND_GROUND', 'TempStandGround'], [2, 'SOUND_TARGET', 'SoundTarget'],
  [3, 'LOST_SIGHT', 'LostSight'], [4, 'PURSUIT_LAST_SEEN', 'PursuitLastSeen'], [5, 'PURSUE_NEXT', 'PursueNext'],
  [6, 'PURSUE_TEMP', 'PursueTemp'], [7, 'HOLD_FRAME', 'HoldFrame'], [8, 'GOOD_GUY', 'GoodGuy'], [9, 'BRUTAL', 'Brutal'],
  [10, 'NOSTEP', 'NoStep'], [11, 'DUCKED', 'Ducked'], [12, 'COMBAT_POINT', 'CombatPoint'], [13, 'MEDIC', 'Medic'],
  [14, 'RESURRECTING', 'Resurrecting'], [15, 'MANUAL_STEERING', 'ManualSteering'], [16, 'TARGET_ANGER', 'TargetAnger'],
  [17, 'DODGING', 'Dodging'], [18, 'CHARGING', 'Charging'], [19, 'HINT_PATH', 'HintPath'], [20, 'IGNORE_SHOTS', 'IgnoreShots'],
  [21, 'DO_NOT_COUNT', 'DoNotCount'], [22, 'SPAWNED_CARRIER', 'SpawnedCarrier'], [23, 'SPAWNED_MEDIC_C', 'SpawnedMedicC'],
  [25, 'BLOCKED', 'Blocked'], [26, 'SPAWNED_ALIVE', 'SpawnedAlive'], [27, 'SPAWNED_DEAD', 'SpawnedDead'],
  [33, 'ALTERNATE_FLY', 'AlternateFly'], [34, 'TEMP_MELEE_COMBAT', 'TempMeleeCombat'], [38, 'THIRD_EYE', 'ThirdEye'],
];
const aiNames = (has: (bit: number, ts: keyof typeof AIFlags) => boolean) =>
  AI_FLAG_NAMES.filter(([bit, , ts]) => has(bit, ts)).map(([, c]) => c).join(' ');
/** C's aiflags (a 64-bit number) as names. */
export const aiFlagsC = (flags: number) => aiNames((bit) => Math.floor(flags / 2 ** bit) % 2 === 1);

/** Seconds as the C's whole milliseconds; a time held forever (HOLD_FOREVER) as its largest value. */
const ms = (seconds: number | undefined) => ((seconds ?? 0) >= 1e12 ? 9223372036854776000 : Math.round((seconds ?? 0) * 1000));
const SVF_MONSTER = 4;
const MOVETYPE_PUSH = 2;
const MOVETYPE_STOP = 3;

/** An edict's EdictState, read off the TS entity the way game_fields.cpp reads the C one. */
function edictState(ent: Entity): EdictState {
  const idx = (x: Entity | null | undefined) => x?.index ?? -1;
  const s: EdictState = {
    enemy: idx(ent.enemy),
    oldenemy: idx(ent.oldenemy),
    goal: idx(ent.goalentity),
    movetarget: idx(ent.movetarget),
    owner: idx(ent.owner),
    activator: idx(ent.activator),
    nextthink: ms(ent.nextthink),
    think: ent.think ? 1 : 0,
    count: ent.count ?? 0,
    dmg: ent.dmg ?? 0,
    spawnflags: ent.spawnflags >>> 0,
    mass: ent.mass ?? 0,
    gravity: ent.gravity ?? 0,
    speed: ent.speed ?? 0,
    wait: ent.wait ?? 0,
    delay: ent.delay ?? 0,
    painDebounce: ms(ent.pain_debounce_time),
    airFinished: ms(ent.air_finished),
    targetname: ent.targetname ?? '',
    target: ent.target ?? '',
    killtarget: ent.killtarget ?? '',
    message: ent.message ?? '',
  };
  if ((ent.svflags ?? 0) & SVF_MONSTER) {
    const flags = ent.monsterinfo?.aiflags ?? 0;
    s.aiflags = aiNames((_bit, ts) => (flags & AIFlags[ts]) !== 0);
    s.powerArmor = [ent.monsterinfo?.power_armor_type ?? 0, ent.monsterinfo?.power_armor_power ?? 0];
    const mi = ent.monsterinfo;
    s.mi = {
      attack_state: mi?.attack_state ?? 0,
      attack_finished: ms(mi?.attack_finished),
      pausetime: ms(mi?.pausetime),
      search_time: ms(mi?.search_time),
      trail_time: ms(mi?.trail_time),
      idle_time: ms(mi?.idle_time),
      melee_debounce: ms(mi?.melee_debounce_time),
      random_change: ms(mi?.random_change_time),
      bad_move: ms(mi?.bad_move_time),
      last_sighting: v(mi?.last_sighting),
      ideal_yaw: ent.ideal_yaw ?? 0,
    };
  }
  if (ent.movetype === MOVETYPE_PUSH || ent.movetype === MOVETYPE_STOP) s.moverState = ent.moveinfo?.state ?? 0;
  const c = ent.client;
  if (c) {
    s.client = {
      weaponstate: c.weaponstate ?? 0,
      quad: ms(c.quad_time),
      invincible: ms(c.invincible_time),
      breather: ms(c.breather_time),
      enviro: ms(c.enviro_time),
      silencer: c.silencer_shots ?? 0,
      mgshots: c.machinegun_shots ?? 0,
      score: c.score ?? 0,
      killerYaw: c.killer_yaw ?? 0,
    };
  }
  return s;
}

/** The level's counters from the TS entity system. */
function levelState(sys: EntitySystem): LevelState {
  const l = sys.level as unknown as Record<string, number | string | boolean | null | undefined>;
  return {
    time: ms(sys.timeSeconds),
    killed_monsters: (l.killed_monsters as number) ?? 0,
    total_monsters: (l.total_monsters as number) ?? 0,
    found_secrets: (l.found_secrets as number) ?? 0,
    total_secrets: (l.total_secrets as number) ?? 0,
    found_goals: (l.found_goals as number) ?? 0,
    total_goals: (l.total_goals as number) ?? 0,
    intermissiontime: ms(l.intermissiontime as number),
    changemap: (l.changemap as string) ?? '',
    exitintermission: l.exitintermission ? 1 : 0,
  };
}

/** Runs the TS game for `ticks` ticks on `map` and dumps it after each. */
export function runTsGame(map: string, ticks: number, opts: RunOptions = {}): Run {
  const game = new TsGame(map, opts);
  const configstrings = game.configstrings();
  const out: Tick[] = [];
  const route = opts.route ? readRoute(opts.route) : undefined;
  const players = (opts.players ?? []).map(readRoute);
  for (let t = 0; t < (route ? Math.min(ticks, route.length) : ticks); t++) {
    const hurts = opts.damage ? DAMAGE_SCRIPT.filter((d) => d.tick === t) : [];
    try {
      const others = players.flatMap((lines) => (lines[t] === undefined ? [] : [{ cmd: routeCommand(lines[t]!, t), commands: routeCommands(lines[t]!) }]));
      game.tick(route ? routeCommand(route[t]!, t) : scriptCommand(t), route ? routeCommands(route[t]!) : [], hurts, others);
      opts.observe?.(game, t);
    } catch (e) {
      // the tick it threw on, for the fuzzer's difference and its shrinking
      if (e && typeof e === 'object') (e as { tick?: number }).tick ??= t;
      throw e;
    }
    out.push(game.dump(t));
    if (game.exited) break;
  }
  return { ticks: out, configstrings };
}

/**
 * A client command (the console line a client sends, which the server hands to ClientCommand)
 * run in the TS game. A game with no ClientCommand records that it could not, as an event the
 * comparison reports (compare.ts), and the run goes on.
 */
function clientCommand(game: TsGame, line: string, who = game.host.player!): void {
  const g = game.host.map.game as unknown as { clientCommand?: (ent: unknown, args: string[]) => void };
  if (!g.clientCommand) {
    game.events.push(['unsupported', 'ClientCommand', 0, line]);
    return;
  }
  g.clientCommand(who, line.trim().split(/\s+/));
}

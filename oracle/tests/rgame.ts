/**
 * Both sides of the rerelease game lockstep: id's rerelease game hosted by
 * oracle/rerelease/host.cpp, and the TS game on the same map driven by the same scripted player,
 * each dumped tick by tick in the host's shape.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MAX_CONFIGSTRINGS } from '@quake2ts/shared';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import { DamageMod, EntityFlags, T_Damage, type Damageable } from '@quake2ts/game';
import type { UserCommand } from '@quake2ts/shared';
import { BUILD_DIR, FULL_PAK_PATH, PAK_PATH, extractMap } from './oracle';
import { routeCommand } from './route';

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
}

export interface Tick {
  tick: number;
  e: Edict[];
  /** How many 32-bit words the game's random engine has drawn since it was seeded. */
  rng?: number;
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

const suffix = (opts: RunOptions) => `${opts.deathmatch ? '-dm' : ''}${opts.nomonsters ? '-nomonsters' : ''}${opts.damage ? '-damage' : ''}${opts.hunt ? '-hunt' : ''}${opts.route ? `-${basename(opts.route, '.txt')}` : ''}`;

/** The rerelease game on `map` for `ticks` ticks, through build/q2rgame (or Q2RGAME_BIN). */
export function runRerelease(map: string, ticks: number, opts: RunOptions = {}): Run {
  const bin = process.env.Q2RGAME_BIN ?? join(BUILD_DIR, 'q2rgame');
  const { file } = extractMap(`maps/${map}.bsp`, pakFor(map));
  const out = join(BUILD_DIR, `rgame-${map}${suffix(opts)}.jsonl`);
  const args = [...(opts.deathmatch ? ['deathmatch=1'] : []), ...(opts.nomonsters ? ['nomonsters=1'] : []), ...(opts.damage ? ['damage=1'] : []), ...(opts.hunt ? ['hunt=1'] : []), ...(opts.route ? [`route=${opts.route}`] : [])];
  execFileSync(bin, [file, map, out, String(ticks), ...args]);
  const lines = readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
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
      e: (j.e as Edict[]).map((e) => ({ ...e, modelNames: e.model.map((i) => (i ? (finalCs.get(CS_MODELS + i) ?? `?${i}`) : '')) })),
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

/** Runs the TS game for `ticks` ticks on `map` and dumps it after each. */
export function runTsGame(map: string, ticks: number, opts: RunOptions = {}): Run {
  const buf = readFileSync(pakFor(map));
  const pak = PakArchive.fromArrayBuffer('pak.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const host = new LocalHost({ readFile: (p) => (pak.getEntry(p) ? pak.readFile(p) : undefined), deathmatch: opts.deathmatch,
    entityString: opts.nomonsters ? withoutMonsters : opts.hunt ? hunting : undefined,
  });
  host.loadMap(map);
  if (opts.hunt) host.player!.flags |= EntityFlags.GodMode;
  const configstrings = new Map<number, string>();
  for (let i = 0; i < MAX_CONFIGSTRINGS; i++) {
    const v = host.configstring(i);
    if (v) configstrings.set(i, v);
  }
  const out: Tick[] = [];
  const f = Math.fround;
  const route = opts.route ? readFileSync(opts.route, 'utf8').trim().split('\n') : undefined;
  for (let t = 0; t < (route ? Math.min(ticks, route.length) : ticks); t++) {
    const hurt = opts.damage ? DAMAGE_SCRIPT.filter((d) => d.tick === t) : [];
    host.frame(route ? routeCommand(route[t]!, t) : scriptCommand(t), () => {
      const game = host.map.game;
      const player = host.player!;
      const world = game.entities.world as unknown as Damageable;
      for (const d of hurt) {
        const point = { x: f(player.origin.x + d.off[0]), y: f(player.origin.y + d.off[1]), z: f(player.origin.z + d.off[2]) };
        T_Damage(player as unknown as Damageable, world, world, { x: d.dir[0], y: d.dir[1], z: d.dir[2] }, point, { x: 0, y: 0, z: 0 },
          d.damage, d.knockback, d.dflags, DamageMod.UNKNOWN, game.entities.timeSeconds, undefined, undefined, game.entities);
      }
    });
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
      });
    });
    e.sort((a, b) => a.n - b.n);
    out.push({ tick: t, e, rng: host.map.game.random.draws });
    if (host.serverCommands.some((c) => /^(gamemap|endgame) /.test(c))) break; // ExitLevel: the next map would load here
  }
  return { ticks: out, configstrings };
}

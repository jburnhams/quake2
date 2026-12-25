/**
 * The game fuzzer: seeded random play on the demo maps, run through id's rerelease game
 * (oracle/rerelease, q2rgame) and the TS game, compared tick by tick on everything both dump
 * (compare.ts: edicts, the player, health and inventory, and every effect and sound sent), and
 * a failing case shrunk to a short repro.
 *
 * A case is a route file (oracle/tests/route.ts): one usercmd a tick, with client commands and
 * the host's own (`!hurt`) after a `|`, and a `# fuzz {...}` header naming the map and options.
 * The inputs are made by playing the TS game: each segment of a case picks a behaviour (wander,
 * fight, go and pick something up, take damage, a console command) and steers the player by
 * what it sees in the TS game at that tick, so a case walks over items while hurt, shoots barrels
 * and monsters, and so on. The rerelease then replays the same usercmds, so it is held to the
 * same inputs whatever it does with them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MASK_PLAYERSOLID, MASK_SHOT, type Vec3 } from '@quake2ts/shared';
import type { Entity } from '@quake2ts/game';
import { compareRuns, type CompareOptions, type Difference } from './compare';
import { SceneCheck } from './scene';
import type { SoftRenderCheckOptions, SoftVisualDiffCapture } from './render-check';
import type { pakAssets } from './demo/lockstep';
import { displayDifferences } from './display';
import { BUILD_DIR, FULL_PAK_PATH } from './oracle';
import { prng, type Rng } from './prng';
import { routeCommand, routeCommands } from './route';
import { attractLoop, followDemo } from './demoroute';
import { runRerelease, runTsGame, TsGame, type Run, type RunOptions } from './rgame';

export interface FuzzCase {
  map: string;
  /** The seed it was made from (for the record; the lines are the case). */
  seed: number;
  /** "x,y,z,yaw" to move the start to, or undefined for the map's own. */
  start?: string;
  god?: boolean;
  hunt?: boolean;
  nomonsters?: boolean;
  /** One route line a tick. */
  lines: string[];
}

export interface GenerateOptions {
  /** Maps to choose from (default: demo1, and demo2 and demo3 with the full demo pak); 'rand' is a random map made from the case's seed (arena.ts). */
  maps?: string[];
  ticks?: number;
  /** Send client commands (weapnext, use, give...). */
  commands?: boolean;
  /** A case on demo2 that follows the attract loop's player (demoroute.ts) between random behaviours. */
  demo?: boolean;
  /** Optional multi-mod overrides for generating cases on retail/expansion/DM maps. */
  readFile?: (path: string) => Uint8Array | undefined;
  pakPath?: string;
  deathmatch?: boolean;
}

export { prng };

export const FUZZ_MAPS = existsSync(FULL_PAK_PATH) ? ['demo1', 'demo2', 'demo3'] : ['demo1'];



const PLAYER_MINS = { x: -16, y: -16, z: -24 };
const PLAYER_MAXS = { x: 16, y: 16, z: 32 };
const f = Math.fround;

/** Places the player could start: on the floor under the map's items, starts and monsters, where it fits. */
function startSpots(game: TsGame): string[] {
  const { world } = game.host.map;
  const spots: string[] = [];
  game.host.map.game.entities.forEachEntity((e) => {
    if (!/^(item_|weapon_|ammo_|info_player_|monster_|path_corner|misc_explobox)/.test(e.classname ?? '')) return;
    const x = Math.round(e.origin.x);
    const y = Math.round(e.origin.y);
    const down = world.trace({ x, y, z: e.origin.z + 48 }, PLAYER_MINS, PLAYER_MAXS, { x, y, z: e.origin.z - 256 }, null, MASK_PLAYERSOLID);
    if (down.startsolid || down.allsolid || down.fraction === 1) return;
    const z = Math.ceil(down.endpos.z) + 1;
    const p = { x, y, z };
    if (world.trace(p, PLAYER_MINS, PLAYER_MAXS, p, null, MASK_PLAYERSOLID).startsolid) return;
    spots.push(`${x},${y},${z},${Math.round(e.angles.y || 0)}`);
  });
  return spots;
}

const CLIENT_COMMANDS = [
  'weapnext', 'weapprev', 'weaplast', 'invnext', 'invprev', 'invuse',
  'give shotgun', 'give super shotgun', 'give machinegun', 'give chaingun', 'give grenades', 'give grenade launcher',
  'give rocket launcher', 'give hyperblaster', 'give railgun', 'give bfg10k', 'give ammo', 'give armor', 'give health',
  'give all', 'give quad damage', 'give silencer',
  'use blaster', 'use shotgun', 'use super shotgun', 'use machinegun', 'use chaingun', 'use grenades', 'use grenade launcher',
  'use rocket launcher', 'use hyperblaster', 'use railgun', 'use bfg10k', 'use quad damage',
  'drop shells', 'putaway', 'kill',
];

type Behaviour = 'wander' | 'fight' | 'seek' | 'hurt' | 'command' | 'idle' | 'demo';

/** Whether the player can see `to` (a shot from its eyes reaches it). */
function visible(game: TsGame, from: Vec3, to: Entity): boolean {
  const center = { x: (to.absmin.x + to.absmax.x) / 2, y: (to.absmin.y + to.absmax.y) / 2, z: (to.absmin.z + to.absmax.z) / 2 };
  const tr = game.host.map.world.trace(from, null, null, center, game.host.player!, MASK_SHOT);
  return tr.fraction === 1 || tr.ent === to;
}

/** The nearest entity the player can see that `want` accepts, within `range`. */
function nearest(game: TsGame, want: (e: Entity) => boolean, range: number): Entity | undefined {
  const player = game.host.player!;
  const eye = { x: player.origin.x, y: player.origin.y, z: player.origin.z + (player.viewheight || 22) };
  let best: Entity | undefined;
  let bestD = range;
  game.host.map.game.entities.forEachEntity((e) => {
    if (!e.inUse || e === player || !want(e)) return;
    const d = Math.hypot(e.origin.x - player.origin.x, e.origin.y - player.origin.y, e.origin.z - player.origin.z);
    if (d < bestD && visible(game, eye, e)) [best, bestD] = [e, d];
  });
  return best;
}

/** The view (pitch, yaw) from the player's eyes to an entity's centre. */
function aimAt(game: TsGame, e: Entity): { pitch: number; yaw: number } {
  const p = game.host.player!;
  const dx = (e.absmin.x + e.absmax.x) / 2 - p.origin.x;
  const dy = (e.absmin.y + e.absmax.y) / 2 - p.origin.y;
  const dz = (e.absmin.z + e.absmax.z) / 2 - (p.origin.z + (p.viewheight || 22));
  return { yaw: (Math.atan2(dy, dx) * 180) / Math.PI, pitch: (-Math.atan2(dz, Math.hypot(dx, dy)) * 180) / Math.PI };
}

const isItem = (e: Entity) => !!e.item && e.solid !== 0;
const isHealth = (e: Entity) => isItem(e) && /^item_health/.test(e.classname ?? '');
const isTarget = (e: Entity) => !!e.takedamage && (e.health ?? 0) > 0 && (/^monster_/.test(e.classname ?? '') || e.classname === 'misc_explobox' || e.classname === 'func_explosive');

/** A usercmd as a route line (angles in floats, as a usercmd_t holds them). */
function line(cmd: { buttons: number; pitch: number; yaw: number; forward: number; side: number }, commands: string[]): string {
  const base = [25, cmd.buttons, f(cmd.pitch), f(cmd.yaw), 0, cmd.forward, cmd.side, 0].join(' ');
  return commands.length ? `${base} | ${commands.join(' | ')}` : base;
}

/** Makes a case from a seed by playing the TS game (see the file comment). */
export function generateCase(seed: number, opts: GenerateOptions = {}): FuzzCase {
  const rng = prng(seed);
  const picked = rng.pick(opts.maps ?? FUZZ_MAPS);
  const loop = opts.demo ? attractLoop() : undefined;
  const map = loop ? 'demo2' : picked === 'rand' ? `rand-${seed}` : picked;
  const ticks = opts.ticks ?? 600;
  const hunt = rng.chance(0.25);
  const god = hunt || rng.chance(0.15);
  const nomonsters = !hunt && rng.chance(0.15);
  const base: RunOptions = {
    hunt,
    god,
    nomonsters,
    readFile: opts.readFile,
    pakPath: opts.pakPath,
    deathmatch: opts.deathmatch,
  };
  let start: string | undefined;
  if (loop) {
    const p = loop[0]!;
    start = `${Math.round(p.origin.x)},${Math.round(p.origin.y)},${Math.round(p.origin.z)},${Math.round(p.yaw)}`;
  } else if (!opts.deathmatch && rng.chance(0.6)) {
    const spots = startSpots(new TsGame(map, base));
    if (spots.length) start = rng.pick(spots);
  }
  const game = new TsGame(map, { ...base, start });
  const lines: string[] = [];
  let view = { pitch: 0, yaw: game.host.player?.angles.y ?? 0 };
  let behaviour: Behaviour = 'wander';
  let left = 0;
  let wander = { forward: 400, side: 0, turn: 0, jump: 0, crouch: 0 };
  let target: Entity | undefined;
  let lastPos = { ...game.host.player!.origin };
  let stalled = 0;

  for (let t = 0; t < ticks; t++) {
    const player = game.host.player!;
    const commands: string[] = [];
    if (left-- <= 0) {
      const hurt = (player.health ?? 0) < (player.max_health || 100);
      const weights: [Behaviour, number][] = [
        ['wander', loop ? 1 : 3], ['fight', 3], ['seek', hurt ? 6 : 3], ['hurt', god ? 0 : 1.5], ['command', opts.commands ? 1.5 : 0], ['idle', loop ? 0 : 0.5], ['demo', loop ? 10 : 0],
      ];
      let r = rng.next() * weights.reduce((s, [, w]) => s + w, 0);
      behaviour = weights.find(([, w]) => (r -= w) < 0)?.[0] ?? 'wander';
      left = behaviour === 'demo' ? rng.int(100, 500) : rng.int(10, 120);
      target = undefined;
      if (behaviour === 'wander') {
        wander = { forward: rng.pick([400, 400, 200, 0, -200]), side: rng.pick([0, 0, 200, -200, 400, -400]), turn: (rng.next() - 0.5) * 12, jump: rng.chance(0.3) ? 0.08 : 0, crouch: rng.chance(0.2) ? 0.5 : 0 };
        view.pitch = rng.int(-30, 30);
      } else if (behaviour === 'fight') {
        target = nearest(game, isTarget, 1500);
      } else if (behaviour === 'seek') {
        target = (hurt ? nearest(game, isHealth, 1200) : undefined) ?? nearest(game, isItem, 1200) ?? nearest(game, isTarget, 800);
        if (!target) behaviour = 'wander';
      } else if (behaviour === 'hurt') {
        const dir = [rng.next() - 0.5, rng.next() - 0.5, rng.next() - 0.5].map((x) => Math.round(x * 100) / 100);
        const off = [rng.int(-16, 16), rng.int(-16, 16), rng.int(-24, 32)];
        commands.push(`!hurt ${rng.int(1, 45)} ${rng.int(0, 80)} ${rng.pick([0, 0, 2])} ${dir.join(' ')} ${off.join(' ')}`);
        left = rng.int(1, 20);
      } else if (behaviour === 'command') {
        commands.push(rng.pick(CLIENT_COMMANDS));
        left = rng.int(5, 60);
      }
    }

    let forward = 0;
    let side = 0;
    let buttons = 0;
    if (behaviour === 'demo' && loop) {
      const c = followDemo(loop, t * 0.025, player.origin, !!player.groundentity);
      forward = c.forward;
      side = c.side;
      buttons |= c.buttons;
      view = { pitch: c.pitch, yaw: c.yaw };
      if (rng.chance(0.04)) buttons |= 1;
    } else if (behaviour === 'wander') {
      view.yaw += wander.turn;
      forward = wander.forward;
      side = wander.side;
      if (rng.chance(wander.jump)) buttons |= 2;
      if (wander.crouch && t % 40 < 20) buttons |= 4;
      if (rng.chance(0.05)) buttons |= 1;
    } else if (behaviour === 'fight' || behaviour === 'seek') {
      if (target && target.inUse) view = aimAt(game, target);
      if (behaviour === 'fight') {
        buttons |= rng.chance(0.85) ? 1 : 0;
        side = t % 60 < 30 ? 200 : -200;
      } else {
        forward = 400;
        if (!target?.inUse || target.solid === 0) left = 0; // picked up: choose again
      }
      const moved = Math.hypot(player.origin.x - lastPos.x, player.origin.y - lastPos.y);
      stalled = moved < 2 && forward ? stalled + 1 : 0;
      if (stalled > 8) {
        buttons |= 2; // stuck on a step or a lip: jump
        side = rng.pick([400, -400]);
      }
    }
    lastPos = { ...player.origin };
    view.pitch = Math.max(-80, Math.min(80, view.pitch));
    const look = game.host.look(view.pitch, view.yaw);
    const l = line({ buttons, pitch: look.x, yaw: look.y, forward, side }, commands);
    lines.push(l);
    try {
      game.tick(routeCommand(l, t), routeCommands(l).filter((c) => c.startsWith('!')));
    } catch {
      // the TS game failing on a client command is the replay's to report; keep generating
    }
    if (game.exited) break;
  }
  return { map, seed, start, god, hunt, nomonsters, lines };
}

const HEADER = '# fuzz ';

/** A case as a route file, with its header and any notes (the differences it shows) as comments. */
export function caseText(c: FuzzCase, notes: string[] = []): string {
  const { lines, ...meta } = c;
  return [HEADER + JSON.stringify(meta), ...notes.map((n) => `# ${n}`), ...lines].join('\n') + '\n';
}

export function readCase(file: string): FuzzCase {
  const text = readFileSync(file, 'utf8').split('\n');
  const header = text.find((l) => l.startsWith(HEADER));
  if (!header) throw new Error(`${file}: no "${HEADER}{...}" header`);
  return { ...JSON.parse(header.slice(HEADER.length)), lines: text.filter((l) => l.trim() && !l.startsWith('#')) };
}

export const FUZZ_DIR = join(BUILD_DIR, 'fuzz');

export interface CaseResult {
  c: Run;
  ts: Run;
  differences: Difference[];
  firstVisualDiff?: SoftVisualDiffCapture;
  framesChecked: number;
  ticksChecked: number;
}

/** Runs a case through both games and compares them. `tag` keeps parallel runs' files apart. */
export function runCase(
  fc: FuzzCase,
  tag = `s${fc.seed}`,
  compare: CompareOptions & {
    display?: boolean;
    scene?: boolean;
    render?: boolean | SoftRenderCheckOptions;
    readFile?: (path: string) => Uint8Array | undefined;
    bspFile?: string;
    pakPath?: string;
    deathmatch?: boolean;
    assets?: ReturnType<typeof pakAssets>;
    timeoutMs?: number;
  } = { game: true, events: true, display: true, scene: true },
): CaseResult {
  mkdirSync(FUZZ_DIR, { recursive: true });
  const route = join(FUZZ_DIR, `${tag}.txt`);
  writeFileSync(route, caseText(fc));
  const opts: RunOptions = {
    route,
    god: fc.god,
    hunt: fc.hunt,
    nomonsters: fc.nomonsters,
    start: fc.start,
    tag,
    readFile: compare.readFile,
    bspFile: compare.bspFile,
    pakPath: compare.pakPath,
    deathmatch: compare.deathmatch,
    timeoutMs: compare.timeoutMs,
  };
  const c = runRerelease(fc.map, fc.lines.length, opts);
  let ts: Run;
  let scene: SceneCheck | undefined;
  try {
    ts = runTsGame(fc.map, fc.lines.length, {
      ...opts,
      observe: compare.scene || compare.render ? (game, t) => (scene ??= new SceneCheck(game, undefined, compare.render, compare.assets)).tick(t, game.events) : undefined,
    });
  } catch (e) {
    // the TS game threw: a difference at the tick it threw on
    const tick = (e as { tick?: number }).tick ?? 0;
    return {
      c,
      ts: { ticks: [], configstrings: new Map() },
      differences: [{ tick, key: 'ts.threw', row: `TS threw: ${(e as Error).message}` }],
      framesChecked: 0,
      ticksChecked: 0,
    };
  }
  const differences = compareRuns(c, ts, { ...compare, limit: compare.limit ?? 40 });
  if (compare.display) {
    const loadFile = compare.assets?.loadFile ?? (compare.readFile ? (p: string) => compare.readFile!(p) ?? null : undefined);
    differences.push(...displayDifferences(c, loadFile));
  }
  if (scene) differences.push(...scene.differences().filter((d) => (compare.scene ? true : d.key.startsWith('render.'))));
  return {
    c,
    ts,
    differences: differences.sort((a, b) => a.tick - b.tick),
    firstVisualDiff: scene?.getRenderCheck()?.firstVisualDiff,
    framesChecked: scene?.getRenderCheck()?.comparedFrameCount ?? 0,
    ticksChecked: Math.min(c.ticks.length, ts.ticks.length),
  };
}

/** Whether a case still shows the difference `key`. */
const SHRINK_COMPARE = { game: true, events: true, display: true, scene: true, limit: 100_000, firstOnly: true };
const shows = (fc: FuzzCase, key: string, tag: string) => runCase(fc, tag, { ...SHRINK_COMPARE, render: key.startsWith('render.') }).differences.some((d) => d.key === key);

/** A quiet tick: no movement, buttons or commands, the view held where the line had it. */
function quiet(l: string): string {
  const [msec, , pitch, yaw, roll] = l.split('|')[0]!.trim().split(/\s+/);
  return [msec, 0, pitch, yaw, roll, 0, 0, 0].join(' ');
}

/**
 * Shrinks a case that shows the difference `key`: cut it after the tick it first shows, drop the
 * options that are not needed (the monsters, hunt, god, the moved start), then quiet ever smaller
 * runs of ticks (ddmin), then cut again; at most `budget` runs of the pair.
 */
export function shrinkCase(fc: FuzzCase, key: string, budget = 60): FuzzCase {
  const tag = `shrink-s${fc.seed}`;
  let best = { ...fc, lines: [...fc.lines] };
  let runs = 0;
  const tryCase = (cand: FuzzCase) => {
    if (runs >= budget) return false;
    runs++;
    if (!shows(cand, key, tag)) return false;
    best = cand;
    return true;
  };
  const cut = () => {
    const first = runCase(best, tag, { ...SHRINK_COMPARE, render: key.startsWith('render.') }).differences.find((d) => d.key === key);
    runs++;
    if (!first || first.tick + 1 >= best.lines.length) return;
    // keep the cut only if it still shows the key (a crash reported at the wrong tick would lose it)
    const cand = { ...best, lines: best.lines.slice(0, first.tick + 1) };
    runs++;
    if (shows(cand, key, tag)) best = cand;
  };
  cut();
  if (!best.nomonsters && !best.hunt) tryCase({ ...best, nomonsters: true });
  if (best.hunt) tryCase({ ...best, hunt: false, god: true }) || tryCase({ ...best, hunt: false, god: true, nomonsters: true });
  if (best.god) tryCase({ ...best, god: false });
  if (best.start) tryCase({ ...best, start: undefined });
  // ddmin over runs of ticks: quiet a chunk, keep it quiet if the difference stays
  for (let size = Math.ceil(best.lines.length / 2); size >= 1 && runs < budget; size = Math.floor(size / 2)) {
    for (let at = 0; at < best.lines.length && runs < budget; at += size) {
      const chunk = best.lines.slice(at, at + size);
      if (chunk.every((l) => l === quiet(l))) continue;
      tryCase({ ...best, lines: [...best.lines.slice(0, at), ...chunk.map(quiet), ...best.lines.slice(at + size)] });
    }
    if (size === 1) break;
  }
  if (runs < budget) cut();
  return best;
}


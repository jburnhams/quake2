/**
 * demo1's walkthrough as a list of usercmds, for both sides of the rerelease lockstep to replay
 * (slice 3: items, doors, buttons, lifts and triggers). The e2e walker plays the TS game without
 * monsters from the start to the exit, and every usercmd it sends is kept, angles in floats as a
 * usercmd_t holds them. The C host reads the same file (host.cpp route=<file>).
 *
 * One line a tick: msec buttons pitch yaw roll forwardmove sidemove upmove.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import type { UserCommand } from '@quake2ts/shared';
import { walkObjective, type Objective } from '../../packages/e2e-tests/helpers/walker';
import { PAK_PATH } from './oracle';
import { withoutMonsters } from './rgame';

export const DEMO1_ROUTE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'demo1-route.txt');

const byTarget = (t: string) => (h: LocalHost) => h.map.game.entities.find((e) => e.inUse && e.target === t);
const byName = (t: string) => (h: LocalHost) => h.map.game.entities.find((e) => e.inUse && e.targetname === t);

/** The item of this class nearest (x, y), while it is still there to pick up. */
const item = (classname: string, x: number, y: number) => (h: LocalHost) => {
  let best: ReturnType<LocalHost['map']['game']['entities']['find']>;
  let bestD = Infinity;
  h.map.game.entities.forEachEntity((e) => {
    if (!e.inUse || e.classname !== classname || !e.solid) return;
    const d = Math.hypot(e.origin.x - x, e.origin.y - y);
    if (d < bestD) [best, bestD] = [e, d];
  });
  return bestD < 32 ? best : undefined; // (gone: picked up on the way to another)
};
const pickUp = (classname: string, x: number, y: number): Objective => ({ name: `pick up the ${classname} at (${x} ${y})`, find: item(classname, x, y) });

/**
 * demo1, start to exit: the armour shards and shells on the way (picked up), the health (walked
 * over at full health, so left), the button that calls the lift, then the lift down to the exit.
 * The level's secrets are out of the walker's reach: one is a button shot from the lift, the
 * others are past drops and a func_explosive.
 */
const OBJECTIVES: Objective[] = [
  pickUp('item_health_small', -384, 80),
  pickUp('item_armor_shard', -928, 264),
  pickUp('item_armor_shard', -976, 296),
  pickUp('item_health_large', -1176, 1520),
  pickUp('ammo_shells', -1644, 1584),
  pickUp('ammo_shells', -1644, 1624),
  { name: 'press the lift button', find: byTarget('t4'), press: true },
  { name: 'ride the lift down to the exit', find: byTarget('t37'), waitFor: (h) => byName('t4')(h)?.moveinfo?.state === 0, waitSeconds: 15 },
];

const f = Math.fround;

/** Walks demo1 without monsters and returns each tick's usercmd as a route line. */
export function recordDemo1Route(): string[] {
  const buf = readFileSync(PAK_PATH);
  const pak = PakArchive.fromArrayBuffer('pak.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const host = new LocalHost({ readFile: (p) => (pak.getEntry(p) ? pak.readFile(p) : undefined), entityString: withoutMonsters });
  host.loadMap('demo1');
  const lines: string[] = [];
  const game = host.map.game;
  const think = game.clientThink.bind(game);
  game.clientThink = (ent, cmd) => {
    const a = cmd.angles;
    lines.push([cmd.msec, cmd.buttons, f(a.x), f(a.y), f(a.z), cmd.forwardmove, cmd.sidemove, cmd.upmove].join(' '));
    think(ent, cmd);
  };
  host.run(0.5);
  const exited = () => host.serverCommands.some((c) => /^gamemap "demo2/.test(c));
  for (const objective of OBJECTIVES) {
    if (!objective.find(host)) continue; // picked up on the way to another
    const leg = walkObjective(host, objective);
    if (exited()) break; // the lift rides down into the exit trigger
    if (!leg.reached) throw new Error(`${leg.objective}: ${leg.failure}`);
  }
  host.run(1);
  if (!exited()) throw new Error('the walk did not reach the exit');
  return lines;
}

/**
 * A route line as the usercmd both games get (sequence and lightlevel as the script's). After the
 * usercmd, " | "-separated commands may follow: client commands ("weapnext", "use Shotgun", "give
 * all"), which both games run before the tick's usercmd, and the host's own ("!hurt ...", after
 * ClientThink; routeCommands).
 */
export function routeCommand(line: string, t: number): UserCommand {
  const [msec, buttons, pitch, yaw, roll, forwardmove, sidemove, upmove] = line.split('|')[0]!.trim().split(/\s+/).map(Number) as number[];
  return { msec, buttons, angles: { x: pitch, y: yaw, z: roll }, forwardmove, sidemove, upmove, sequence: t, lightlevel: 0, impulse: 0 } as UserCommand;
}

/** The commands after a route line's usercmd (routeCommand). */
export const routeCommands = (line: string): string[] => line.split('|').slice(1).map((c) => c.trim()).filter(Boolean);

/** A route file's lines, one a tick, less its # comments (a fuzz case's header). */
export const readRoute = (file = DEMO1_ROUTE) => readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#'));

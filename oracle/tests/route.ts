/**
 * demo1's walkthrough as a list of usercmds, for both sides of the rerelease lockstep to replay
 * (slice 3: items, doors, buttons, lifts and triggers). The e2e walker plays the TS game without
 * monsters from the start to the exit, and every usercmd it sends is kept, angles in floats as a
 * usercmd_t holds them. The C host reads the same file (host.cpp route=<file>).
 *
 * One line a tick: msec buttons pitch yaw roll forwardmove sidemove upmove.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PakArchive } from '@quake2ts/engine';
import { LocalHost } from '@quake2ts/server';
import type { UserCommand } from '@quake2ts/shared';
import { walkObjective, type Objective } from '../../packages/e2e-tests/helpers/walker';
import { PAK_PATH } from './oracle';
import { withoutMonsters } from './rgame';

export const DEMO1_ROUTE = join(__dirname, 'fixtures', 'demo1-route.txt');

const byTarget = (t: string) => (h: LocalHost) => h.map.game.entities.find((e) => e.inUse && e.target === t);
const byName = (t: string) => (h: LocalHost) => h.map.game.entities.find((e) => e.inUse && e.targetname === t);

/** demo1, start to exit: the button that calls the lift, then the lift down to the exit. */
const OBJECTIVES: Objective[] = [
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
    const leg = walkObjective(host, objective);
    if (exited()) break; // the lift rides down into the exit trigger
    if (!leg.reached) throw new Error(`${leg.objective}: ${leg.failure}`);
  }
  host.run(1);
  if (!exited()) throw new Error('the walk did not reach the exit');
  return lines;
}

/** A route line as the usercmd both games get (sequence and lightlevel as the script's). */
export function routeCommand(line: string, t: number): UserCommand {
  const [msec, buttons, pitch, yaw, roll, forwardmove, sidemove, upmove] = line.split(' ').map(Number) as number[];
  return { msec, buttons, angles: { x: pitch, y: yaw, z: roll }, forwardmove, sidemove, upmove, sequence: t, lightlevel: 0, impulse: 0 } as UserCommand;
}

export const readRoute = (file = DEMO1_ROUTE) => readFileSync(file, 'utf8').trim().split('\n');

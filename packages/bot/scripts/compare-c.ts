/**
 * One tape through the TS sim and through id's 3.21 game (oracle/build/q2game321, built by
 * oracle/build.sh), comparing the player every 100 ms server frame.
 * `node_modules/.bin/tsx packages/bot/scripts/compare-c.ts [seconds] [cmdMsec] [spawn]`
 * plays scripted inputs; `compare-c.ts run.q2rep [spawn]` plays a tape (play.ts writes one).
 *
 * LocalHost's 3.21 spawn is 9 units below the C game's, so by default the C player is started
 * where the TS one spawned; `spawn` leaves each game to its own.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deserializeReplay } from '@quake2ts/shared';
import { assertBotCommand, createBotSim, createTapeHost, playFrame } from '../src/sim/index.js';
import { drive, openPak, ROOT } from './common.js';

const BIN = process.env.Q2GAME321_BIN ?? resolve(ROOT, 'oracle/build/q2game321');
if (!existsSync(BIN)) throw new Error(`${BIN} is not built (oracle/build.sh)`);
const readFile = openPak();
const source = process.argv[2]?.endsWith('.q2rep') ? deserializeReplay(readFileSync(process.argv[2], 'utf8')) : undefined;
const args = process.argv.slice(source ? 3 : 2);
const ownSpawn = args[source ? 0 : 2] === 'spawn';

/** A longer cmd can run two server frames in one step, and only the second could be sampled. */
function checkMsec(msec: number): void {
  if (msec > 100) throw new RangeError(`cmdMsec must be at most 100 (one server frame), got ${msec}`);
}

/** The inputs: the given tape, or scripted play made here. */
function scripted() {
  const seconds = Number(args[0] ?? 20);
  const cmdMsec = Number(args[1] ?? 25);
  checkMsec(cmdMsec);
  const sim = createBotSim({ readFile, map: 'demo1', cmdMsec });
  for (let elapsed = 0; elapsed < seconds * 1000; elapsed += cmdMsec) drive(sim, 1, cmdMsec);
  return sim.tape();
}
const tape = source ?? scripted();
// before either game sees it: a tape from elsewhere could run any console command in them
if (tape.metadata.ruleset !== 'v321') throw new Error(`The C host is 3.21: cannot compare a "${tape.metadata.ruleset ?? 'rerelease'}" tape`);
for (const frame of tape.frames) {
  checkMsec(frame.cmd.msec);
  frame.commands?.forEach(assertBotCommand);
}
const map = tape.metadata.map;
const skill = tape.metadata.skill ?? 1;

const host = createTapeHost(tape.metadata, { readFile });
const spawn = host.player!;
const start = `start=${spawn.origin.x},${spawn.origin.y},${spawn.origin.z},${spawn.angles.y}`;
const ts: Array<{ origin: number[]; health: number }> = [];
let elapsed = 0;
for (const frame of tape.frames) {
  playFrame(host, frame);
  elapsed += frame.cmd.msec;
  while (ts.length < Math.floor(elapsed / 100)) {
    const p = host.player!;
    ts.push({ origin: [p.origin.x, p.origin.y, p.origin.z], health: p.health });
  }
}
const seconds = elapsed / 1000;

const dir = mkdtempSync(join(tmpdir(), 'bot-compare-'));
const bsp = join(dir, `${map}.bsp`);
const route = join(dir, 'route.txt');
const out = join(dir, 'c.jsonl');
writeFileSync(bsp, readFile(`maps/${map}.bsp`)!);
writeFileSync(
  route,
  tape.frames
    .map(({ cmd: c, commands = [] }) =>
      [`${c.msec} ${c.buttons} ${c.angles.x} ${c.angles.y} ${c.angles.z} ${c.forwardmove} ${c.sidemove} ${c.upmove} ${c.lightlevel}`, ...commands].join(' | '),
    )
    .join('\n') + '\n',
);
// wall time includes the C host's own map load and its per-frame JSON dump
const started = performance.now();
execFileSync(BIN, [bsp, map, String(tape.frames.length), out, `route=${route}`, 'god=0', `skill=${skill}`, `deathmatch=${tape.metadata.deathmatch ? 1 : 0}`, ...(ownSpawn ? [] : [start])], { stdio: ['ignore', 'ignore', 'pipe'] });
const cMs = performance.now() - started;

const c = readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { player: { origin: number[]; health: number } });
let worst = 0;
let first: string | null = null;
for (let i = 0; i < Math.max(ts.length, c.length); i++) {
  const a = ts[i];
  const b = c[i]?.player;
  if (!a || !b) {
    first ??= `frame ${i}: ${a ? 'C' : 'TS'} has no frame`;
    continue;
  }
  const d = Math.hypot(...a.origin.map((v, k) => v - b.origin[k]!));
  worst = Math.max(worst, d);
  if ((d > 0.01 || a.health !== b.health) && !first) {
    first = `frame ${i}: TS ${a.origin.map((v) => v.toFixed(3))} hp ${a.health}, C ${b.origin} hp ${b.health}`;
  }
}
const last = ts[ts.length - 1]!;
console.log(`${map}, ${tape.frames.length} usercmds (${seconds} s), ${ts.length} TS / ${c.length} C server frames, ends at ${last.origin.map((v) => v.toFixed(1))} hp ${last.health}`);
console.log(`first difference: ${first ?? 'none'}; worst origin difference ${worst.toFixed(4)} units`);
console.log(`C host: ${cMs.toFixed(0)} ms wall (${(seconds / (cMs / 1000)).toFixed(0)}x real time, including process start and map load)`);
console.log(`${ownSpawn ? 'own spawns' : start}; files in ${dir}`);

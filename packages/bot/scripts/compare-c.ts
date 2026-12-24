/**
 * One tape through the TS sim and through id's 3.21 game (oracle/build/q2game321, built by
 * oracle/build.sh), comparing the player every 100 ms server frame.
 * `node_modules/.bin/tsx packages/bot/scripts/compare-c.ts [seconds] [cmdMsec] [spawn]`
 *
 * LocalHost's 3.21 spawn is 9 units below the C game's, so by default the C player is started
 * where the TS one spawned; `spawn` leaves each game to its own.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBotSim } from '../src/sim/index.js';
import { drive, openPak, ROOT } from './common.js';

const BIN = process.env.Q2GAME321_BIN ?? resolve(ROOT, 'oracle/build/q2game321');
if (!existsSync(BIN)) throw new Error(`${BIN} is not built (oracle/build.sh)`);
const seconds = Number(process.argv[2] ?? 20);
const cmdMsec = Number(process.argv[3] ?? 25);
// a longer cmd can run two server frames in one step, and only the second could be sampled
if (cmdMsec > 100) throw new RangeError(`cmdMsec must be at most 100 (one server frame), got ${cmdMsec}`);
const map = 'demo1';
const readFile = openPak();

const ownSpawn = process.argv[4] === 'spawn';
const sim = createBotSim({ readFile, map, cmdMsec });
const spawn = sim.observe().player;
const start = `start=${spawn.origin.x},${spawn.origin.y},${spawn.origin.z},${sim.host.player!.angles.y}`;
const ts: Array<{ origin: number[]; health: number }> = [];
let elapsed = 0;
while (elapsed < seconds * 1000) {
  drive(sim, 1, cmdMsec);
  elapsed += cmdMsec;
  while (ts.length < Math.floor(elapsed / 100)) {
    const p = sim.host.player!;
    ts.push({ origin: [p.origin.x, p.origin.y, p.origin.z], health: p.health });
  }
}
const tape = sim.tape();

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
execFileSync(BIN, [bsp, map, String(tape.frames.length), out, `route=${route}`, 'god=0', 'skill=1', ...(ownSpawn ? [] : [start])], { stdio: ['ignore', 'ignore', 'pipe'] });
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
console.log(`${map}, ${tape.frames.length} usercmds of ${cmdMsec} ms, ${ts.length} TS / ${c.length} C server frames, ends at ${last.origin.map((v) => v.toFixed(1))} hp ${last.health}`);
console.log(`first difference: ${first ?? 'none'}; worst origin difference ${worst.toFixed(4)} units`);
console.log(`C host: ${cMs.toFixed(0)} ms wall (${(seconds / (cMs / 1000)).toFixed(0)}x real time, including process start and map load)`);
console.log(`${ownSpawn ? 'own spawns' : start}; files in ${dir}`);

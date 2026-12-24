/**
 * The segment search on a demo map, from the spawn towards its exit:
 * `node_modules/.bin/tsx packages/bot/scripts/play.ts [map] [seed] [out.q2rep]` (after `pnpm build`).
 * Writes the tape and checks that a fresh sim replays it to the same world.
 * `MAX_WALL` and `MAX_GAME` bound the search, in seconds.
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseBsp } from '@quake2ts/formats/bsp';
import { serializeReplay } from '@quake2ts/shared';
import { buildLevel, planRoute } from '../src/map/index.js';
import { buildTrack, searchRoute } from '../src/plan/index.js';
import { createBotSim, observe, replayTape } from '../src/sim/index.js';
import { openPak } from './common.js';

const map = process.argv[2] ?? 'demo1';
const seed = Number(process.argv[3] ?? 1);
const out = process.argv[4] ?? join(tmpdir(), `bot-${map}-${seed}.q2rep`);
const spawnpoint = ({ demo2: 'base1', demo3: 'base2a' } as Record<string, string>)[map];
const readFile = openPak();

let t = performance.now();
const level = buildLevel(readFile(`maps/${map}.bsp`)!.slice().buffer as ArrayBuffer, { skill: 1, spawnpoint });
const exit = level.goals.exits[0]!;
const route = planRoute(level, exit.id);
const track = buildTrack(level, route);
console.log(`graph and route: ${((performance.now() - t) / 1000).toFixed(1)} s; ${route.reached ? 'reaches' : `BLOCKED (${route.blocked}) short of`} ${exit.props['map']}, ${track.legs.length} legs, ${track.points.length} points, ${track.length.toFixed(0)} units, ${route.seconds.toFixed(1)} s of travel`);
if (!track.points.length) process.exit(1);

const sim = createBotSim({ readFile, map, skill: 1 });
const result = searchRoute(sim, track, {
  seed,
  maxGameSeconds: Number(process.env.MAX_GAME ?? 180),
  maxWallSeconds: Number(process.env.MAX_WALL ?? 600),
  log: (line) => console.log(line),
});
console.log(result);

const tape = sim.tape();
writeFileSync(out, serializeReplay(tape));
t = performance.now();
const replayed = observe(replayTape(tape, { readFile }));
const same = JSON.stringify(replayed) === JSON.stringify(sim.observe());
console.log(`${tape.frames.length} usercmds written to ${out}; fresh replay ${same ? 'ends in the same world' : 'DIFFERS'} (${((performance.now() - t) / 1000).toFixed(1)} s)`);
if (!same) process.exitCode = 1;

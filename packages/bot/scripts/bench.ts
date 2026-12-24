/**
 * TS sim throughput on demo1: `node_modules/.bin/tsx packages/bot/scripts/bench.ts`.
 * Speeds are game-seconds simulated per wall-second, on one thread.
 */
import { createBotSim, createTapeHost } from '../src/sim/index.js';
import { drive, openPak, withoutMonsters } from './common.js';

const readFile = openPak();
const time = (fn: () => void) => {
  const t = performance.now();
  fn();
  return performance.now() - t;
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
const create = (monsters: boolean, cmdMsec = 25) =>
  createBotSim({ readFile, map: 'demo1', cmdMsec, entityString: monsters ? undefined : withoutMonsters });

const { metadata } = create(true).tape(); // the first also hashes the BSP for the tape
const loads = Array.from({ length: 12 }, () => time(() => createTapeHost(metadata, { readFile })));
console.log(`map load: median ${median(loads).toFixed(0)} ms`);

const SECONDS = 60;
drive(create(true), 1200); // warm up the JIT
for (const monsters of [true, false]) {
  for (const cmdMsec of [25, 100]) {
    const runs: number[] = [];
    let note = '';
    for (let run = 0; run < 3; run++) {
      const sim = create(monsters, cmdMsec);
      // to the player's death, so a corpse in a quiet level does not count as play
      let ticks = 0;
      const ms = time(() => {
        for (; ticks * cmdMsec < SECONDS * 1000 && sim.host.player!.health > 0; ticks += 10) drive(sim, 10, cmdMsec);
      });
      const played = (ticks * cmdMsec) / 1000;
      runs.push(played / (ms / 1000));
      const o = sim.observe();
      note = `${played.toFixed(1)} s, health ${o.player.health}, ${o.monsters.filter((m) => m.alive && m.hunting).length} hunting, ${o.level.killedMonsters}/${o.level.totalMonsters} killed`;
    }
    console.log(`${monsters ? 'with' : 'without'} monsters, ${cmdMsec} ms cmds: ${median(runs).toFixed(0)}x real time (${note})`);
  }
}

{
  const sim = create(true);
  drive(sim, 400);
  const observeMs = time(() => {
    for (let i = 0; i < 1000; i++) sim.observe();
  });
  console.log(`observe(): ${(observeMs / 1000).toFixed(3)} ms`);
}

// restore by replay: branch off, so the store has to rebuild
for (const seconds of [1, 10, 30, 60]) {
  const sim = create(true);
  const start = sim.checkpoint();
  drive(sim, seconds * 40);
  const cp = sim.checkpoint();
  const ms = Array.from({ length: 3 }, () => {
    sim.restore(start);
    drive(sim, 1);
    return time(() => sim.restore(cp));
  });
  console.log(`restore at ${seconds} s of tape: ${median(ms).toFixed(0)} ms`);
}

// what a map load is made of
{
  const { parseBsp, collisionModelFromBsp } = await import('@quake2ts/engine');
  const bytes = readFile('maps/demo1.bsp')!;
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const parse = Array.from({ length: 5 }, () => time(() => collisionModelFromBsp(parseBsp(buffer))));
  console.log(`of a map load, BSP parse and collision model: ${median(parse).toFixed(0)} ms`);
}

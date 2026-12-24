/**
 * The ready-made runs the explorer offers on /bot and in /play: plans each and writes it to
 * apps/explorer/public/replays, keeping the other entries of its manifest. Run again after the planner changes:
 * `node_modules/.bin/tsx packages/bot/scripts/preplan.ts` (after `pnpm build`; needs the demo pak).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { serializeReplay } from '@quake2ts/shared';
import { buildLevel } from '../src/map/index.js';
import { planRun, WEIGHT_PRESETS } from '../src/plan/index.js';
import { createBotSim } from '../src/sim/index.js';
import { openPak, ROOT } from './common.js';

const out = resolve(ROOT, 'apps/explorer/public/replays');
const readFile = openPak();
const runs: object[] = [];
// written only once every plan has finished, so tapes and manifest always agree
const tapes: [file: string, text: string][] = [];
for (const map of ['demo1', 'demo3']) {
  const level = buildLevel(readFile(`maps/${map}.bsp`)!.slice().buffer as ArrayBuffer, { skill: 1 });
  for (const aim of ['fastest', 'most kills', 'safest'] as const) {
    const run = planRun(level, () => createBotSim({ readFile, map, skill: 1 }), {
      weights: WEIGHT_PRESETS[aim],
      maxGameSeconds: 400,
      maxWallSeconds: 900,
    });
    const r = run.result;
    if (!r.finished) throw new Error(`${map}, ${aim}: stopped short (${r.blocked})`);
    const file = `bot-${map}-${aim.replace(' ', '-')}.q2rep`;
    tapes.push([file, serializeReplay(run.sim.tape())]);
    const id = file.replace('.q2rep', '');
    const label = `Bot, ${map}, ${aim}: ${Math.round(r.gameSeconds)} s, ${r.kills} of ${r.monsters} killed`;
    runs.push({ id, label, map, file, hasDm2: false, bot: { aim, gameSeconds: r.gameSeconds, kills: r.kills, monsters: r.monsters, health: r.health } });
    console.log(file, r.gameSeconds, `${r.kills}/${r.monsters}`, r.health);
  }
}
for (const [file, text] of tapes) writeFileSync(resolve(out, file), text);
const manifest = resolve(out, 'manifest.json');
const others = (JSON.parse(readFileSync(manifest, 'utf8')) as { bot?: object }[]).filter((e) => !e.bot);
writeFileSync(manifest, `${JSON.stringify([...others, ...runs], null, 2)}\n`);

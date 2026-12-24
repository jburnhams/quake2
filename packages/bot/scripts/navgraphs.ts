/**
 * The movement maps smart monsters find their way by, one per level, named by the BSP's hash so
 * any copy of that level finds its own. Written to apps/explorer/public/nav. Run again after the
 * movement graph changes: `node_modules/.bin/tsx packages/bot/scripts/navgraphs.ts`
 * (after `pnpm build`; needs the demo pak).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hashBytesHex } from '@quake2ts/shared';
import { buildLevel, toNavData } from '../src/map/index.js';
import { openPak, ROOT } from './common.js';

const out = resolve(ROOT, 'apps/explorer/public/nav');
// the full demo, and the demo pak the explorer ships, whose demo1 is a different build
const paks = [openPak(), openPak(resolve(ROOT, 'pak.pak'))];
mkdirSync(out, { recursive: true });
for (const [pak, map] of paks.flatMap((pak) => ['demo1', 'demo2', 'demo3'].map((map) => [pak, map] as const))) {
  const bytes = pak(`maps/${map}.bsp`)?.slice();
  if (!bytes) continue;
  const data = toNavData(buildLevel(bytes.buffer as ArrayBuffer, { skill: 1 }).movement);
  const file = `${hashBytesHex(bytes)}.json`;
  writeFileSync(resolve(out, file), JSON.stringify(data));
  console.log(map, file, data.nodes.length / 3, 'nodes', data.edges.length / 3, 'edges');
}

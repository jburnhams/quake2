/**
 * The movement maps smart monsters find their way by, one per level, named by the BSP's hash so
 * any copy of that level finds its own. Written to apps/explorer/public/nav. Run again after the
 * movement graph changes: `node_modules/.bin/tsx packages/bot/scripts/navgraphs.ts`
 * (after `pnpm build`; reads optional demo PAKs plus `apps/explorer/public/outdoor.pk2`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { parseBsp } from '@quake2ts/formats/bsp';
import { NavGraph, packNavBinary, type NavData } from '@quake2ts/game';
import { hashBytesHex } from '@quake2ts/shared';
import { ZipArchive } from '../../strata-vfs/src/zipArchive.js';
import { allPlayerStarts, buildLevel, MapCollision, readEntities, toNavData } from '../src/map/index.js';
import { openPak, ROOT } from './common.js';

const outdoorOnly = process.argv.includes('--outdoor-only');
const out = resolve(ROOT, 'apps/explorer/public/nav');
mkdirSync(out, { recursive: true });

// 1. Legacy JSON nav graphs for demo1..demo3 (if the local PAKs are present)
if (!outdoorOnly) {
  const demoPakPaths = [resolve(ROOT, '.paks/baseq2/pak0.pak'), resolve(ROOT, 'pak.pak')];
  for (const pakPath of demoPakPaths) {
    if (!existsSync(pakPath)) continue;
    const pak = openPak(pakPath);
    for (const map of ['demo1', 'demo2', 'demo3']) {
      const bytes = pak(`maps/${map}.bsp`)?.slice();
      if (!bytes) continue;
      const data = toNavData(buildLevel(bytes.buffer as ArrayBuffer, { skill: 1 }).movement);
      const file = `${hashBytesHex(bytes)}.json`;
      writeFileSync(resolve(out, file), JSON.stringify(data));
      console.log(map, file, data.nodes.length / 3, 'nodes', data.edges.length / 3, 'edges');
    }
  }
}

/** Fraction of entity spots in the graph's largest bidirectional component (`up: 40, down: 192`). */
function spotCoverage(
  world: MapCollision,
  data: NavData,
  spots: readonly (readonly [number, number, number])[],
): number {
  if (spots.length === 0) return 1;
  const graph = new NavGraph(data);
  const mins = { x: -16, y: -16, z: -24 };
  const maxs = { x: 16, y: 16, z: 32 };
  // Drop floating entity origins onto the floor below before looking up the nearest nav node.
  const nodes = spots.map((p) => {
    const start = { x: p[0], y: p[1], z: p[2] + 9 };
    const end = { x: p[0], y: p[1], z: p[2] - 256 };
    const drop = world.trace(start, mins, maxs, end);
    const pos = !drop.startsolid ? drop.endpos : { x: p[0], y: p[1], z: p[2] };
    return graph.nearest(pos);
  });
  let best = 0;
  const tried = new Set<number>();
  for (const node of nodes) {
    if (node === undefined || tried.has(node)) continue;
    const part = graph.roundTrip(node, { up: 40, down: 192 });
    for (const other of part) tried.add(other);
    const within = nodes.filter((n) => n !== undefined && part.has(n)).length;
    if (within > best) best = within;
  }
  return best / spots.length;
}

// 2. Compact deflated binary `.q2nav` graphs for public outdoor maps in outdoor.pk2
const outdoorPk2Path = resolve(ROOT, 'apps/explorer/public/outdoor.pk2');
if (existsSync(outdoorPk2Path)) {
  const rawPk2 = readFileSync(outdoorPk2Path);
  const archive = ZipArchive.fromArrayBuffer(
    'outdoor.pk2',
    rawPk2.buffer.slice(rawPk2.byteOffset, rawPk2.byteOffset + rawPk2.byteLength) as ArrayBuffer,
  );
  const mapEntries = archive
    .listEntries()
    .map((e) => e.name)
    .filter((n) => n.startsWith('maps/') && n.endsWith('.bsp'))
    .sort();

  for (const entryPath of mapEntries) {
    const mapName = entryPath.slice('maps/'.length, -'.bsp'.length);
    const bytes = (await archive.readFile(entryPath)).slice();
    const bsp = parseBsp(bytes.buffer as ArrayBuffer);
    const entities = readEntities(bsp, 1);
    const allStarts = allPlayerStarts(entities);
    const spots = entities
      .filter((e) => /^(info_player_|item_|weapon_|ammo_)/.test(e.classname))
      .map((e) => e.position);

    let bestData: NavData | null = null;
    let bestSpacing = 64;
    let bestCov = -1;
    for (const spacing of [64, 48, 32]) {
      if (spacing === 32 && bestData && bestData.nodes.length / 3 >= 2000) break;
      const level = buildLevel(bsp, { skill: 1, spacing, extraStarts: allStarts });
      const data = toNavData(level.movement);
      const cov = spotCoverage(level.world, data, spots);
      if (data.nodes.length / 3 <= 65535 && cov > bestCov) {
        bestData = data;
        bestSpacing = spacing;
        bestCov = cov;
      }
      if (cov >= 0.7) break;
    }
    if (!bestData) throw new Error(`Failed to generate valid .q2nav for ${mapName}`);

    const rawBytes = packNavBinary(bestData);
    const packedBytes = packNavBinary(bestData, (raw) => deflateRawSync(raw, { level: 9 }));
    const file = `${hashBytesHex(bytes)}.q2nav`;
    writeFileSync(resolve(out, file), packedBytes);
    console.log(
      `${mapName} -> ${file} (spacing=${bestSpacing}): ${bestData.nodes.length / 3} nodes, ` +
        `${bestData.edges.length / 3} edges, coverage=${(bestCov * 100).toFixed(1)}%, ` +
        `raw=${rawBytes.byteLength}B -> q2nav=${packedBytes.byteLength}B`,
    );
  }
}

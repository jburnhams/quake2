// @vitest-environment node
// The level's movement map for smart monsters (game/src/ai/navGraph.ts): each searches only the
// steps it can make, and the map made for a level is the one its BSP's hash names.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { parseBsp } from '@quake2ts/formats/bsp';
import {
  NAV_DROP,
  NAV_JUMP,
  NAV_WALK,
  NavGraph,
  decodeNavBinary,
  encodeNavBinary,
  leapOf,
  packNavBinary,
  type Entity,
  type NavData,
} from '@quake2ts/game';
import { LocalHost } from '@quake2ts/server';
import { hashBytesHex } from '@quake2ts/shared';
import { ZipArchive } from 'strata-vfs';
import { OUTDOOR_MAPS } from '../src/library/context';
import { arenaSpots, withoutMonsters } from '../src/play/arena';
import { connected } from '../src/play/duel';
import { FreeForAll } from '../src/play/freeForAll';

const at = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)));

// a floor (0, 1), a ledge 32 up (2), and a long way round to it (3)
const data: NavData = {
  nodes: [0, 0, 0, 64, 0, 0, 96, 0, 32, 64, 128, 16],
  edges: [0, 1, NAV_WALK, 1, 2, NAV_JUMP, 2, 1, NAV_DROP, 1, 3, NAV_WALK, 3, 2, NAV_WALK],
};

describe('monster routes', () => {
  const graph = new NavGraph(data);
  const way = (up: number, down: number) => graph.route(0, 2, { up, down }, 100).map((s) => s.to);

  it('jumps where the monster can, and goes round where it cannot', () => {
    expect(way(40, 192)).toEqual([1, 2]);
    expect(way(0, 0)).toEqual([1, 3, 2]);
    expect(graph.route(2, 0, { up: 0, down: 0 }, 100)).toEqual([]);
  });

  it('counts a place only if the body can get back from it', () => {
    // a 64 fall from 0 to 1, with no way up
    const pit = new NavGraph({ nodes: [0, 0, 64, 64, 0, 0], edges: [0, 1, NAV_DROP] });
    expect([...pit.roundTrip(0, { up: 40, down: 192 })]).toEqual([0]);
    // the drop's own rise is judged, whichever way the search walks it
    expect([...graph.roundTrip(1, { up: 40, down: 192 })].sort()).toEqual([1, 2, 3]);
    expect([...graph.roundTrip(2, { up: 0, down: 32 })].sort()).toEqual([1, 2, 3]);
  });

  it('does not try again a leap that failed', () => {
    expect(graph.route(0, 2, { up: 40, down: 192 }, 100, new Set(['1>2'])).map((s) => s.to)).toEqual([1, 3, 2]);
  });

  it('gives agile monsters leaps their kind does not have', () => {
    const soldier = (agility?: number) => ({ monsterinfo: agility === undefined ? {} : { traits: { agility } } }) as unknown as Entity;
    expect(leapOf(soldier())).toEqual({ up: 0, down: 0 });
    expect(leapOf(soldier(2))).toEqual({ up: 0, down: 0 });
    expect(leapOf(soldier(5))).toEqual({ up: 40, down: 192 });
    expect(leapOf(soldier(10))).toEqual({ up: 68, down: 256 });
  });

  it('ships a map for demo1', () => {
    const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(at('../../../pak.pak')).buffer);
    const map = JSON.parse(at(`../public/nav/${hashBytesHex(pak.readFile('maps/demo1.bsp').slice())}.json`).toString()) as NavData;
    expect(new NavGraph(map).nearest({ x: 0, y: 0, z: 1e6 })).toBeUndefined();
    expect(map.nodes.length).toBeGreaterThan(3000);
  });

  it('round-trips compact .q2nav binary graphs (uncompressed and deflate-raw)', async () => {
    const raw = encodeNavBinary(data);
    expect(await decodeNavBinary(raw)).toEqual(data);

    const packed = packNavBinary(data, (buf) => deflateRawSync(buf, { level: 9 }));
    expect(await decodeNavBinary(packed)).toEqual(data);

    const badFlags = raw.slice();
    badFlags[5] = 0x02;
    await expect(decodeNavBinary(badFlags)).rejects.toThrow(/flags/i);

    const badReserved = raw.slice();
    badReserved[6] = 1;
    await expect(decodeNavBinary(badReserved)).rejects.toThrow(/reserved/i);
  });

  it('ships compact connected .q2nav graphs for all 5 outdoor maps and drives bots on beach', async () => {
    const pk2 = at('../public/outdoor.pk2');
    const archive = ZipArchive.fromArrayBuffer(
      'outdoor.pk2',
      pk2.buffer.slice(pk2.byteOffset, pk2.byteOffset + pk2.byteLength) as ArrayBuffer,
    );
    let beachBsp: Uint8Array | null = null;
    let beachNav: NavData | null = null;
    for (const mapName of OUTDOOR_MAPS) {
      const bytes = (await archive.readFile(`maps/${mapName}.bsp`)).slice();
      const hash = hashBytesHex(bytes);
      const navBytes = new Uint8Array(at(`../public/nav/${hash}.q2nav`));
      expect(navBytes.byteLength, `${mapName} compressed size`).toBeLessThan(80 * 1024);
      const nav = await decodeNavBinary(navBytes);
      expect(nav.nodes.length / 3, `${mapName} nodes`).toBeGreaterThan(500);
      expect(nav.edges.length / 3, `${mapName} edges`).toBeGreaterThan(2000);
      const bsp = parseBsp(bytes.buffer as ArrayBuffer);
      const spots = arenaSpots(bsp.entities.raw);
      const host = new LocalHost({
        readFile: () => bytes,
        seed: 1,
        skill: 1,
        entityString: withoutMonsters,
        deathmatch: true,
        bots: mapName === 'beach' ? 2 : 0,
        navigation: () => nav,
      });
      host.loadMap(mapName);
      const reach = connected(host, spots);
      expect(reach.length, `${mapName} connected spots`).toBeGreaterThanOrEqual(15);
      expect(reach.length / Math.max(1, spots.length), `${mapName} connected coverage`).toBeGreaterThan(0.4);
      if (mapName === 'beach') {
        beachBsp = bytes;
        beachNav = nav;
        const fight = new FreeForAll(host, 'regular', spots, true, () => 0.5);
        host.botCommand = (bot, msec) => fight.command(bot, msec);
        for (let i = 0; i < 10; i++) {
          host.frame();
          fight.tick();
        }
        expect(fight.bots).toHaveLength(2);
      }
    }
    expect(beachBsp).not.toBeNull();
    expect(beachNav).not.toBeNull();
  }, 60_000);
});

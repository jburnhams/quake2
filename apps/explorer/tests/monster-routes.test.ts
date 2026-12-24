// @vitest-environment node
// The level's movement map for smart monsters (game/src/ai/navGraph.ts): each searches only the
// steps it can make, and the map made for a level is the one its BSP's hash names.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { NAV_DROP, NAV_JUMP, NAV_WALK, NavGraph, leapOf, type Entity, type NavData } from '@quake2ts/game';
import { hashBytesHex } from '@quake2ts/shared';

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
});

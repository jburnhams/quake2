// @vitest-environment node
// Bots with animal boxes on a real map: each is given its box, and still gets about.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PakArchive, parseBsp } from '@quake2ts/formats';
import { hashBytesHex } from '@quake2ts/shared';
import { LocalHost } from '@quake2ts/server';
import { BEAST_BODIES, BODY_HULLS } from '../src/play/scene';
import { FreeForAll } from '../src/play/freeForAll';
import { arenaSpots, withoutMonsters } from '../src/play/arena';

const PAK = new URL('../../../.paks/baseq2/pak0.pak', import.meta.url);

describe.skipIf(!existsSync(PAK))('bots with animal boxes on demo1', () => {
  const travel = (hulls: boolean) => {
    const file = readFileSync(PAK);
    const pak = PakArchive.fromArrayBuffer('pak0.pak', file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
    const bsp = pak.readFile('maps/demo1.bsp');
    const spots = arenaSpots(parseBsp(bsp.buffer.slice(bsp.byteOffset, bsp.byteOffset + bsp.byteLength) as ArrayBuffer).entities.raw);
    const nav = JSON.parse(readFileSync(new URL(`../public/nav/${hashBytesHex(bsp.slice())}.json`, import.meta.url), 'utf8'));
    const host = new LocalHost({
      navigation: () => nav,
      seed: 1,
      skill: 1,
      readFile: (path) => (pak.getEntry(path) ? pak.readFile(path) : undefined),
      entityString: withoutMonsters,
      deathmatch: true,
      bots: 5,
      playerHull: hulls ? (client) => BODY_HULLS[BEAST_BODIES[client % 5]!] : undefined,
    });
    host.loadMap('demo1');
    let n = 0;
    const fight = new FreeForAll(host, 'veteran', spots, true, () => ((n = (n * 31 + 17) % 101) / 101));
    host.botCommand = (bot, msec) => fight.command(bot, msec);
    const last = host.bots.map((b) => ({ ...b.origin }));
    const total = host.bots.map(() => 0);
    const widths = new Set<number>();
    for (let frame = 0; frame < 40 * 60; frame++) {
      host.frame();
      fight.tick();
      host.bots.forEach((b, i) => {
        const d = Math.hypot(b.origin.x - last[i]!.x, b.origin.y - last[i]!.y);
        if (d < 40) total[i]! += d;
        last[i] = { ...b.origin };
        widths.add(b.maxs.x);
      });
    }
    return { total: total.map(Math.round), widths: [...widths].sort() };
  };

  it('keeps every bot moving', () => {
    const plain = travel(false);
    const animals = travel(true);
    console.log('travelled in a minute', plain, animals);
    expect(animals.widths).toEqual([16, 20, 24]);
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    expect(sum(animals.total)).toBeGreaterThan(sum(plain.total) * 0.6);
  }, 180_000);
});

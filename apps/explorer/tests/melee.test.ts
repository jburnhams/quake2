// @vitest-environment node
// Bots with no guns still close in and kill each other on demo1.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PakArchive, parseBsp } from '@quake2ts/formats';
import { hashBytesHex } from '@quake2ts/shared';
import { LocalHost } from '@quake2ts/server';
import { arenaSpots, withoutMonsters } from '../src/play/arena';
import { FreeForAll } from '../src/play/freeForAll';
import { MELEE, styleOf } from '../src/play/melee';

const at = (path: string) => readFileSync(new URL(path, import.meta.url));

describe('fighting without guns', () => {
  it('gives the sword, axe and knives no trigger, and the mage one spell', () => {
    expect(['knight', 'barbarian', 'rogue'].map((b) => styleOf(b).melee)).toEqual([true, true, true]);
    expect(styleOf('mage')).toEqual({ only: 'rocket launcher' });
    expect(styleOf('cow')).toEqual({});
    expect(styleOf(undefined)).toEqual({});
  });

  it('has melee bots score kills by hand', () => {
    const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(at('../../../pak.pak')).buffer);
    const bsp = pak.readFile('maps/demo1.bsp');
    const nav = JSON.parse(at(`../public/nav/${hashBytesHex(bsp.slice())}.json`).toString());
    const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, deathmatch: true, bots: 6, navigation: () => nav });
    host.loadMap('demo1');
    let n = 0;
    const bodies = Object.keys(MELEE);
    const fight = new FreeForAll(host, 'veteran', arenaSpots(parseBsp(new Uint8Array(bsp).buffer).entities.raw), false, () => ((n = (n * 31 + 17) % 101) / 101), bodies);
    host.botCommand = (bot, msec) => fight.command(bot, msec);
    for (let i = 0; i < 40 * 90; i++) {
      host.frame();
      fight.tick();
    }
    const frags = fight.scores().map((s) => s.frags);
    console.log('melee frags', frags);
    expect(frags.reduce((a, b) => a + Math.max(0, b), 0)).toBeGreaterThan(3);
  }, 180_000);
});

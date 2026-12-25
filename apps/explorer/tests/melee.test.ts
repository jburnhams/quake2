// @vitest-environment node
// Bots with no guns still close in and kill each other on demo1.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PakArchive, parseBsp } from '@quake2ts/formats';
import { BEASTS } from '@quake2ts/game';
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
    expect(styleOf('cow')).toEqual({ melee: true });
    expect(styleOf('hooded')).toEqual({});
    expect(styleOf(undefined)).toEqual({});
  });

  it('has a sound for every body that cries out', () => {
    const file = at('../public/sounds.pak');
    const pak = PakArchive.fromArrayBuffer('sounds', new Uint8Array(file).buffer);
    for (const body of Object.keys(MELEE)) expect(pak.getEntry(`sound/bodies/${body}/attack.wav`), body).toBeDefined();
    for (const beast of BEASTS) {
      for (const kind of ['sight', 'attack', 'pain', 'death', 'idle', 'walk', 'run', 'jump']) expect(pak.getEntry(`sound/bodies/${beast.id}/${kind}.wav`), beast.id).toBeDefined();
    }
  });

  it.each([['people', ['knight', 'barbarian', 'rogue']], ['animals', ['cow', 'bull', 'wolf', 'raptor', 'deer']]])('has %s score kills by hand', (_, bodies) => {
    const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(at('../../../pak.pak')).buffer);
    const bsp = pak.readFile('maps/demo1.bsp');
    const nav = JSON.parse(at(`../public/nav/${hashBytesHex(bsp.slice())}.json`).toString());
    const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, deathmatch: true, bots: 6, navigation: () => nav });
    host.loadMap('demo1');
    let n = 0;
    const fight = new FreeForAll(host, 'veteran', arenaSpots(parseBsp(new Uint8Array(bsp).buffer).entities.raw), false, () => ((n = (n * 31 + 17) % 101) / 101), bodies);
    host.botCommand = (bot, msec) => fight.command(bot, msec);
    for (let i = 0; i < 40 * 90; i++) {
      host.frame();
      fight.tick();
    }
    const frags = fight.scores().map((s) => s.frags);
    console.log('melee frags', bodies, frags);
    expect(frags.reduce((a, b) => a + Math.max(0, b), 0)).toBeGreaterThan(3);
  }, 180_000);
});

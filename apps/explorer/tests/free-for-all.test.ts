// @vitest-environment node
// Ten bots on demo1 with no one playing: they stay in the game and score, the watching player is
// untouched, and the camera follows one of them from a place it can see them.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { parseBsp } from '@quake2ts/formats/bsp';
import { MASK_OPAQUE, hashBytesHex } from '@quake2ts/shared';
import { LocalHost } from '@quake2ts/server';
import { arenaSpots, withoutMonsters } from '../src/play/arena';
import { Director } from '../src/play/director';
import { FreeForAll } from '../src/play/freeForAll';

const at = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)));
const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(at('../../../pak.pak')).buffer);

describe('bots fighting while you watch', () => {
  it('runs ten bots that fight, with a camera that keeps one in view', () => {
    const bsp = pak.readFile('maps/demo1.bsp');
    const nav = JSON.parse(at(`../public/nav/${hashBytesHex(bsp.slice())}.json`).toString());
    const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, deathmatch: true, bots: 10, navigation: () => nav });
    host.loadMap('demo1');
    let n = 0;
    const fight = new FreeForAll(host, 'veteran', arenaSpots(parseBsp(new Uint8Array(bsp).buffer).entities.raw), true, () => ((n = (n * 31 + 17) % 101) / 101));
    host.botCommand = (bot, msec) => fight.command(bot, msec);
    const director = new Director(host, () => fight.bots);
    expect(fight.bots.filter((b) => b.health > 0)).toHaveLength(10);
    const followed = new Set<unknown>();
    let seen = 0;
    const started = performance.now();
    const seconds = 40;
    for (let i = 0; i < seconds * 40; i++) {
      host.frame();
      fight.tick();
      const view = director.update(host.timeSeconds);
      const s = director.subject!;
      followed.add(s);
      const head = { x: s.origin.x, y: s.origin.y, z: s.origin.z + 24 };
      if (host.map.game.trace(view.origin, null, null, head, s, MASK_OPAQUE).fraction === 1) seen++;
    }
    console.log(`ten bots: ${((performance.now() - started) / (seconds * 40)).toFixed(1)} ms a frame, in view ${((seen / (seconds * 40)) * 100).toFixed(0)}%, frags ${fight.scores().map((s) => s.frags)}`);
    expect(fight.scores()[0]!.frags).toBeGreaterThan(2);
    expect(followed.size).toBeGreaterThan(2);
    expect(seen).toBeGreaterThan(seconds * 40 * 0.85);
    expect(host.player!.health).toBe(100);
    // chosen by the viewer, it stays with that one through deaths, until told to choose again
    const chosen = fight.bots[3]!;
    director.follow(chosen);
    for (let i = 0; i < 30 * 40; i++) {
      host.frame();
      fight.tick();
      director.update(host.timeSeconds);
      expect(director.subject).toBe(chosen);
    }
    director.follow(null);
    const after = new Set<unknown>();
    for (let i = 0; i < 20 * 40; i++) {
      host.frame();
      fight.tick();
      director.update(host.timeSeconds);
      after.add(director.subject);
    }
    expect(after.size).toBeGreaterThan(1);
  }, 600_000);
});

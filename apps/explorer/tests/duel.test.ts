// @vitest-environment node
// The deathmatch bot in the real game: it plays through usercmds, finds things, fights the other
// player when it sees them, and both come back after dying.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PakArchive, fallbackPlayerModelFor } from '@quake2ts/engine';
import { parseBsp } from '@quake2ts/formats/bsp';
import { hashBytesHex } from '@quake2ts/shared';
import { LocalHost } from '@quake2ts/server';
import { arenaSpots, withoutMonsters } from '../src/play/arena';
import { Duel } from '../src/play/duel';
import { PlayScene } from '../src/play/scene';

const at = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)));
const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(at('../../../pak.pak')).buffer);

function match(skills: string, seconds: number) {
  const bsp = pak.readFile('maps/demo1.bsp');
  const nav = JSON.parse(at(`../public/nav/${hashBytesHex(bsp.slice())}.json`).toString());
  const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, deathmatch: true, bots: 1, navigation: () => nav });
  host.loadMap('demo1');
  let n = 0;
  const duel = new Duel(host, skills, arenaSpots(parseBsp(new Uint8Array(bsp).buffer).entities.raw), true, () => ((n = (n * 31 + 17) % 101) / 101));
  host.botCommand = (_, msec) => duel.command(msec);
  const bot = host.bots[0]!;
  let travelled = 0;
  let last = { ...bot.origin };
  for (let i = 0; i < seconds * 40; i++) {
    host.frame();
    duel.tick();
    const step = Math.hypot(bot.origin.x - last.x, bot.origin.y - last.y);
    if (step < 100) travelled += step;
    last = { ...bot.origin };
  }
  return { score: duel.score, travelled, bot, player: host.player!, host };
}

describe('deathmatch bot', () => {
  it('is a second player that goes about the level and kills one that stands still', () => {
    const { score, travelled, bot, player } = match('elite,variety:0', 90);
    expect(bot).not.toBe(player);
    expect(travelled).toBeGreaterThan(2000);
    expect(score.deaths).toBeGreaterThan(0);
  }, 120_000);

  it('is drawn as a player where it stands', () => {
    const { bot, host, player } = match('regular', 1);
    const scene = new PlayScene(host);
    const name = scene.newModels().find((n) => n.startsWith('players/'))!;
    const model = fallbackPlayerModelFor(name)!.model;
    scene.models.set(name, model);
    player.origin = { x: bot.origin.x - 120, y: bot.origin.y, z: bot.origin.z };
    host.map.world.link(player);
    const frame = scene.build(host.timeSeconds, 0.025, 1000, { pitch: 0, yaw: 0 });
    expect(frame.entities.filter((e) => 'model' in e && e.model === model)).toHaveLength(1);
  });

  // both enter at the map's start, so this also shows neither is left telefragged there
  it('starts with both alive and apart, each staying where it was put', () => {
    const { score, player, host } = match('rookie', 0);
    expect({ kills: score.kills, deaths: score.deaths }).toEqual({ kills: 0, deaths: 0 });
    const put = { ...player.origin };
    expect(Math.hypot(put.x - host.bots[0]!.origin.x, put.y - host.bots[0]!.origin.y)).toBeGreaterThan(200);
    for (let i = 0; i < 4; i++) host.stepClientCmd({ msec: 25, buttons: 0, angles: { x: 0, y: 0, z: 0 }, forwardmove: 0, sidemove: 0, upmove: 0 } as never);
    expect(Math.hypot(player.origin.x - put.x, player.origin.y - put.y)).toBeLessThan(8);
    expect(player.health).toBeGreaterThan(0);
  });

  it('plays the same game the same way', () => {
    expect(match('regular', 15).bot.origin).toEqual(match('regular', 15).bot.origin);
  }, 120_000);
});

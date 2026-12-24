// @vitest-environment node
// The port's smarter monsters in the real game: on a level they find their way to a player they
// cannot see, and off (the default) the game is id's.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { parseBsp } from '@quake2ts/formats/bsp';
import { FoundTarget } from '@quake2ts/game';
import { LocalHost, validateStartPosition } from '@quake2ts/server';
import { arenaSpots, withoutMonsters } from '../src/play/arena';

const bytes = readFileSync(fileURLToPath(new URL('../../../pak.pak', import.meta.url)));
const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(bytes).buffer);

/** Guards woken across demo1 from a standing player: how many get near in half a minute. */
function reach(smartMonsters: boolean) {
  const bsp = pak.readFile('maps/demo1.bsp');
  const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, smartMonsters });
  host.loadMap('demo1');
  const player = host.player!;
  player.flags |= 0x10; // god
  const guards = arenaSpots(parseBsp(new Uint8Array(bsp).buffer).entities.raw)
    .map((spot) => validateStartPosition(host.map.world, spot, player))
    .filter((spot) => spot !== null)
    .filter((spot) => {
      const away = Math.hypot(spot.x - player.origin.x, spot.y - player.origin.y);
      return away > 500 && away < 1500;
    })
    .slice(0, 5)
    .map((spot) => host.spawn({ classname: 'monster_soldier', origin: `${spot.x} ${spot.y} ${spot.z}` })!);
  for (let i = 0; i < 20; i++) host.frame();
  for (const guard of guards) {
    guard.enemy = player;
    FoundTarget(guard, host.map.game.entities);
  }
  for (let i = 0; i < 30 * 40; i++) host.frame();
  return guards.filter((g) => Math.hypot(g.origin.x - player.origin.x, g.origin.y - player.origin.y, g.origin.z - player.origin.z) < 400).length;
}

describe('smarter monsters', () => {
  it("find their way to a player across the level, where id's do not", () => {
    expect(reach(true)).toBeGreaterThanOrEqual(reach(false) + 3);
  }, 120_000);
});

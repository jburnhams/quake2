// @vitest-environment node
// The port's smarter monsters in the real game: on a level they find their way to a player they
// cannot see, and off (the default) the game is id's.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { parseBsp } from '@quake2ts/formats/bsp';
import { FoundTarget, dropScent, smellNear, smellTrail } from '@quake2ts/game';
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

  it('does not know where a player went once they are out of sight and hearing', () => {
    const bsp = pak.readFile('maps/demo1.bsp');
    const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, smartMonsters: true });
    host.loadMap('demo1');
    const player = host.player!;
    player.flags |= 0x10;
    const spots = arenaSpots(parseBsp(new Uint8Array(bsp).buffer).entities.raw)
      .map((spot) => validateStartPosition(host.map.world, spot, player))
      .filter((spot) => spot !== null);
    const from = { ...player.origin };
    const away = (spot: { x: number; y: number }) => Math.hypot(spot.x - from.x, spot.y - from.y);
    const near = spots.find((spot) => away(spot) > 500 && away(spot) < 900)!;
    const guard = host.spawn({ classname: 'monster_soldier', origin: `${near.x} ${near.y} ${near.z}` })!;
    for (let i = 0; i < 20; i++) host.frame();
    guard.enemy = player;
    FoundTarget(guard, host.map.game.entities); // told once, here

    // the player is gone across the level without a sound
    const far = [...spots].sort((a, b) => away(b) - away(a))[0]!;
    player.origin = { ...far };
    host.map.world.link(player);
    const toOld = () => Math.hypot(guard.origin.x - from.x, guard.origin.y - from.y);
    const started = toOld();
    let closest = started;
    for (let i = 0; i < 20 * 40; i++) {
      host.frame();
      closest = Math.min(closest, toOld());
    }
    // it made for where it had word of them, not for where they are
    expect(closest).toBeLessThan(started - 200);
    expect(Math.hypot(guard.origin.x - far.x, guard.origin.y - far.y)).toBeGreaterThan(600);
  }, 120_000);

  it('smells a nearby player roughly, and follows the trail they leave', () => {
    const bsp = pak.readFile('maps/demo1.bsp');
    const host = new LocalHost({ readFile: () => bsp, seed: 1, skill: 1, entityString: withoutMonsters, smartMonsters: true });
    host.loadMap('demo1');
    const player = host.player!;
    const guard = host.spawn({ classname: 'monster_soldier', origin: '0 0 0' })!;
    const sys = host.map.game.entities;
    guard.origin = { x: player.origin.x - 100, y: player.origin.y - 90, z: player.origin.z };
    const near = smellNear(guard, player, sys)!;
    // one of eight directions, not the player's own place
    expect(Math.atan2(near.at.y - guard.origin.y, near.at.x - guard.origin.x)).toBeCloseTo(Math.PI / 4);
    expect(Math.hypot(near.at.x - player.origin.x, near.at.y - player.origin.y)).toBeGreaterThan(30);

    const from = { ...player.origin };
    for (let i = 0; i < 5; i++) {
      player.origin = { x: from.x + i * 80, y: from.y, z: from.z };
      dropScent(player, sys);
    }
    guard.origin = { ...from };
    expect(smellTrail(guard, player, -1, sys)!.at.x).toBeCloseTo(from.x + 80); // the freshest within reach
    guard.origin = { x: from.x + 80, y: from.y, z: from.z };
    expect(smellTrail(guard, player, -1, sys)!.at.x).toBeCloseTo(from.x + 160);
    guard.origin = { x: from.x, y: from.y + 500, z: from.z };
    expect(smellTrail(guard, player, -1, sys)).toBeNull();
    expect(smellNear(guard, player, sys)).toBeNull();
  });
});

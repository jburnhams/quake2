// @vitest-environment node
// Monster deathmatch on the demo's levels, with the real game: the level's monsters are gone, the
// chosen ones arrive and come for the player, and both sides come back after dying.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import { parseBsp } from '@quake2ts/formats/bsp';
import { LocalHost } from '@quake2ts/server';
import { Arena, arenaSpots, formatEnemies, parseEnemies, withoutMonsters } from '../src/play/arena';

const at = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
// The full demo (scripts/fetch-paks.sh) has all three levels; the committed PAK has demo1.
const full = existsSync(at('.paks/baseq2/pak0.pak'));
const bytes = readFileSync(at(full ? '.paks/baseq2/pak0.pak' : 'pak.pak'));
const pak = PakArchive.fromArrayBuffer('pak', new Uint8Array(bytes).buffer);
const maps = full ? ['demo1', 'demo2', 'demo3'] : ['demo1'];

function start(map: string, enemies: string) {
  const bsp = pak.readFile(`maps/${map}.bsp`);
  const host = new LocalHost({ readFile: (p) => (p === `maps/${map}.bsp` ? bsp : undefined), seed: 1, skill: 1, entityString: withoutMonsters });
  host.loadMap(map);
  const raw = parseBsp(new Uint8Array(bsp).buffer).entities.raw;
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return { host, arena: new Arena(host, { enemies: parseEnemies(enemies), skill: 1, arsenal: true }, arenaSpots(raw), null, rand) };
}

const monsters = (host: LocalHost) => {
  const found: ReturnType<LocalHost['spawn']>[] = [];
  host.map.game.entities.forEachEntity((e) => {
    if (e.classname.startsWith('monster_')) found.push(e);
  });
  return found.map((e) => e!);
};
const run = (host: LocalHost, arena: Arena, seconds: number) => {
  for (let i = 0; i < seconds * 40; i++) {
    host.frame();
    arena.tick();
  }
};

describe('the enemies parameter', () => {
  it('reads what it writes, drops what it does not know and caps the total', () => {
    expect(parseEnemies(formatEnemies({ soldier: 2, gunner: 1 }))).toEqual({ soldier: 2, gunner: 1 });
    expect(parseEnemies('dragon:3,soldier:x,light:100')).toEqual({ light: 24 });
  });

  it('excludes info_player_intermission and includes info_reinforcements_start in arenaSpots', () => {
    const raw = [
      '{ "classname" "info_player_intermission" "origin" "999 999 999" }',
      '{ "classname" "info_player_team1" "origin" "10 20 30" }',
      '{ "classname" "info_reinforcements_start" "origin" "40 50 60" }',
    ].join('\n');
    expect(arenaSpots(raw)).toEqual([
      { x: 10, y: 20, z: 30 },
      { x: 40, y: 50, z: 60 },
    ]);
  });
});

describe.each(maps)('monster deathmatch on %s', (map) => {
  it('puts only the chosen monsters in, and they come for the player', () => {
    const { host, arena } = start(map, 'soldier:2,infantry:1,gunner:1,berserk:1,tank:1');
    expect(monsters(host)).toHaveLength(6);
    expect(arena.score.alive).toBe(6);
    host.player!.flags |= 0x10; // god
    run(host, arena, 1);
    expect(monsters(host).every((m) => m.enemy === host.player)).toBe(true);
  });

  it('brings back the player and the monsters', () => {
    const { host, arena } = start(map, 'soldier:2');
    const victim = monsters(host)[0]!;
    victim.health = 0;
    host.player!.health = 0;
    host.player!.deadflag = 2;
    run(host, arena, 0.1);
    expect(arena.score).toMatchObject({ kills: 1, deaths: 1, alive: 1 });
    // looked at as the player comes back: a monster may hit them soon after
    for (let i = 0; i < 4 * 40 && host.player!.health <= 0; i++) run(host, arena, 1 / 40);
    expect(host.player!.health).toBe(100);
    run(host, arena, 1.5);
    expect(arena.score.alive).toBe(2);
    expect(host.player!.client!.inventory.ownedWeapons.size).toBeGreaterThan(5);
  });
});

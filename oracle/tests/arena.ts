/**
 * Arenas for the game fuzzer: a room made by bsp-tools' buildArena with the player at one end and
 * monsters at the other, so a case can fight any monster the game has, not only the demo maps'.
 * The map's name says who is there: `arena-brain` is one monster_brain, `arena-brain+mutant` two.
 * Both games load the same compiled BSP (id's from a file, the TS game through its readFile).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BspWriter, buildArena } from '@quake2ts/bsp-tools';
import { BUILD_DIR } from './oracle';

export const isArena = (map: string) => map.startsWith('arena-');

/** The monsters an arena's name asks for, as classnames. */
export const arenaMonsters = (map: string) => map.slice('arena-'.length).split('+').filter(Boolean).map((m) => (m.includes('_') ? m : `monster_${m}`));

const cache = new Map<string, Uint8Array>();

/** The arena's BSP: 1024 square, no pillars, the player at x -384 facing them, the monsters from x 256 in a row, facing the player. */
export function arenaBsp(map: string): Uint8Array {
  let bytes = cache.get(map);
  if (bytes) return bytes;
  const monsters = arenaMonsters(map);
  const entities = [
    { classname: 'info_player_start', properties: { origin: '-384 0 24', angle: '0' } },
    ...monsters.map((classname, i) => ({
      classname,
      properties: { origin: `256 ${(i - (monsters.length - 1) / 2) * 128} 40`, angle: '180' },
    })),
  ];
  bytes = BspWriter.write(buildArena({ size: 1024, height: 384, pillars: 0, entities }).bsp);
  cache.set(map, bytes);
  return bytes;
}

/** The arena written where q2rgame can read it. */
export function arenaFile(map: string): string {
  mkdirSync(BUILD_DIR, { recursive: true });
  const file = join(BUILD_DIR, `maps_${map}.bsp`);
  writeFileSync(file, arenaBsp(map));
  return file;
}

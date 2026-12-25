// @vitest-environment node
// people.pak holds a whole player model for each of the people, and they stand in for a missing marine.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PakArchive, parseMd2 } from '@quake2ts/formats';
import { chooseBodies, parseBodies, PEOPLE_BODIES } from '../src/play/scene';

const file = readFileSync(new URL('../public/people.pak', import.meta.url));
const pak = PakArchive.fromArrayBuffer('people.pak', file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
const files = (...have: string[]) => ({
  readFile: async (path: string) => {
    if (!have.includes(path)) throw new Error('not found');
    return new Uint8Array();
  },
});

describe('people.pak', () => {
  it.each(PEOPLE_BODIES)('has %s as a player model with id’s 198 frames and its skin', (name) => {
    const bytes = pak.readFile(`players/${name}/tris.md2`);
    const md2 = parseMd2(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(md2.frames).toHaveLength(198);
    expect(pak.getEntry(`players/${name}/skin.pcx`)).toBeDefined();
  });

  it('draws people only where the game has no marine', async () => {
    const knight = 'players/knight/tris.md2';
    expect(await chooseBodies(undefined, files(knight))).toEqual(PEOPLE_BODIES);
    expect(await chooseBodies(undefined, files(knight, 'players/male/tris.md2'))).toEqual([]);
    expect(await chooseBodies(undefined, files())).toEqual([]);
    expect(await chooseBodies(['cow'], files(knight))).toEqual(['cow']);
    expect(parseBodies('knight,cow,nobody')).toEqual(['knight', 'cow']);
  });
});

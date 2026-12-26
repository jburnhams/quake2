// @vitest-environment node
// people.pk2 holds a whole player model for each of the people, and they stand in for a missing marine.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildMd2Geometry } from '@quake2ts/engine';
import { parseMd2 } from '@quake2ts/formats';
import { ZipArchive } from 'strata-vfs';
import { chooseBodies, parseBodies, PEOPLE_BODIES } from '../src/play/scene';

const file = readFileSync(new URL('../public/people.pk2', import.meta.url));
const archive = ZipArchive.fromArrayBuffer(
  'people.pk2',
  file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer,
);
const entries = new Set(archive.listEntries().map((e) => e.name));
const files = (...have: string[]) => ({
  readFile: async (path: string) => {
    if (!have.includes(path)) throw new Error('not found');
    return new Uint8Array();
  },
});

describe('people.pk2', () => {
  it.each(PEOPLE_BODIES)('has %s as a player model with id’s 198 frames and its skin', async (name) => {
    const bytes = await archive.readFile(`players/${name}/tris.md2`);
    const md2 = parseMd2(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(md2.frames).toHaveLength(198);
    expect(md2.header.numGlCommands).toBe(0);
    expect(md2.glCommands).toHaveLength(0);
    const geo = buildMd2Geometry(md2);
    expect(geo.indices.length).toBeGreaterThan(0);
    expect(geo.vertices.every((v) => v.vertexIndex < md2.header.numVertices)).toBe(true);
    expect(entries.has(`players/${name}/skin.pcx`)).toBe(true);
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

// @vitest-environment node
// The beasts (strata-threedee's animals as monsters) in the real game on the lab's arena, and their
// models in the committed beasts.pk2.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildMd2Geometry } from '@quake2ts/engine';
import { BspWriter, buildArena } from '@quake2ts/bsp-tools';
import { parseMd2 } from '@quake2ts/formats';
import { ZipArchive } from 'strata-vfs';
import { BEASTS, BEAST_FRAMES } from '@quake2ts/game';
import { ArenaRun, ID_TUNING } from '../src/labs/monsters/run';
import { MONSTER_DEFAULTS } from '../src/labs/monsters/roster';
import { BEAST_BODIES } from '../src/play/scene';

const bytes = BspWriter.write(buildArena({ size: 2048, pillars: 0 }).bsp);
const file = readFileSync(new URL('../public/beasts.pk2', import.meta.url));
const archive = ZipArchive.fromArrayBuffer(
  'beasts.pk2',
  file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer,
);
const md2 = async (path: string) => {
  const data = await archive.readFile(path);
  return parseMd2(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
};

describe('beasts.pk2', () => {
  it('has every beast with the frames the game code names, and the player bodies with a player’s 198', async () => {
    for (const b of BEASTS) {
      const model = await md2(`models/monsters/${b.id}/tris.md2`);
      expect(model.header.numFrames, b.id).toBe(BEAST_FRAMES.death[1] + 1);
      expect(model.header.numGlCommands, b.id).toBe(0);
      expect(model.glCommands, b.id).toHaveLength(0);
      const geo = buildMd2Geometry(model);
      expect(geo.indices.length, b.id).toBeGreaterThan(0);
      expect(geo.vertices.every((v) => v.vertexIndex < model.header.numVertices), b.id).toBe(true);
    }
    for (const body of BEAST_BODIES) {
      const model = await md2(`players/${body}/tris.md2`);
      expect(model.header.numFrames, body).toBe(198);
      expect(model.header.numGlCommands, body).toBe(0);
      expect(model.glCommands, body).toHaveLength(0);
      const geo = buildMd2Geometry(model);
      expect(geo.indices.length, body).toBeGreaterThan(0);
      expect(geo.vertices.every((v) => v.vertexIndex < model.header.numVertices), body).toBe(true);
    }
  });
});

describe('beast monsters', () => {
  // Each starts across the arena from a player who stands: it must cross, and hurt them.
  it.each(BEASTS.map((b) => [b.id, b] as const))('%s has its own box and reaches and hurts the player', (id, b) => {
    const run = new ArenaRun(bytes, {
      roster: [{ kind: id, x: 0, y: 500, yaw: 270, ...MONSTER_DEFAULTS }],
      player: { mode: 'stand', x: 0, y: -200, god: false },
      tuning: ID_TUNING,
    });
    const start = run.at(0).monsters[0]!;
    expect(start.maxs).toEqual({ x: b.half, y: b.half, z: b.height - 24 });
    const frames = new Set<number>();
    for (let t = 0; t <= 30; t += 0.1) for (const e of run.at(t).entities) if (e.index === start.index) frames.add(e.frame ?? 0);
    expect(run.eventsUntil(30).some((e) => e.who === 'player' && /damage/.test(e.text))).toBe(true);
    // it struck up close, and used at least one of its special attacks' frames
    const used = (name: keyof typeof BEAST_FRAMES) => [...frames].some((f) => f >= BEAST_FRAMES[name][0] && f <= BEAST_FRAMES[name][1]!);
    expect(used('attack') || used('kick')).toBe(true);
    if (b.leap) expect(used('jump')).toBe(true);
  });
});

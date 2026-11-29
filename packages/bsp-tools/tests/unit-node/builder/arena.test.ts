import { describe, expect, it } from 'vitest';
import { arenaLayout, buildArena } from '../../../src/builder/arena.js';
import { BspWriter } from '../../../src/output/bspWriter.js';

describe('buildArena', () => {
  it('puts the pillars on a ring and a light every 512 units', () => {
    const layout = arenaLayout({ size: 2048, pillars: 4 });
    expect(layout.pillars).toHaveLength(4);
    for (const p of layout.pillars) expect(Math.hypot(p.origin.x, p.origin.y)).toBeCloseTo(512, -1);
    expect(layout.lights).toHaveLength(16);
  });

  it('compiles a lit room with its entities', () => {
    const { bsp, layout } = buildArena({ size: 1024, pillars: 3, entities: [{ classname: 'info_player_start', properties: { origin: '0 0 24' } }] });
    expect(layout.size).toBe(1024);
    expect(bsp.faces.length).toBeGreaterThan(20);
    expect(bsp.lightMaps.length).toBeGreaterThan(0);
    expect(bsp.entities.raw).toContain('"classname" "info_player_start"');
    expect(BspWriter.write(bsp).byteLength).toBeGreaterThan(1000);
  });

  it('is drawable: every face listed by an empty leaf, leaf and node boxes inside the room, node planes facing +', () => {
    const { bsp } = buildArena({ size: 2048, pillars: 6 });
    const listed = new Set(bsp.leafLists.leafFaces.flat());
    bsp.faces.forEach((_, f) => expect(listed.has(f)).toBe(true));
    bsp.leafLists.leafFaces.forEach((faces, l) => {
      if (faces.length) expect(bsp.leafs[l]!.cluster).toBeGreaterThanOrEqual(0);
      expect(bsp.leafs[l]!.numLeafFaces).toBe(faces.length);
    });
    for (const box of [...bsp.leafs, ...bsp.nodes]) {
      for (let a = 0; a < 3; a++) {
        expect(box.mins[a]).toBeGreaterThanOrEqual(-1056 - 32);
        expect(box.maxs[a]).toBeLessThanOrEqual(1056 + 32);
        expect(box.mins[a]).toBeLessThanOrEqual(box.maxs[a]!);
      }
    }
    // The engine reads an axial node plane as p[type] - dist (CM_PointLeafnum, R_RecursiveWorldNode).
    for (const node of bsp.nodes) {
      const plane = bsp.planes[node.planeIndex]!;
      if (plane.type < 3) expect([plane.normal.x, plane.normal.y, plane.normal.z][plane.type]).toBe(1);
    }
    for (const face of bsp.faces) {
      const plane = bsp.planes[face.planeIndex]!;
      if (plane.type < 3) expect([plane.normal.x, plane.normal.y, plane.normal.z][plane.type]).toBe(1);
    }
  });
});

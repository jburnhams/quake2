import { describe, expect, it } from 'vitest';
import { box } from '../../../src/builder/primitives.js';
import { buildArena } from '../../../src/builder/arena.js';
import { BspWriter } from '../../../src/output/bspWriter.js';
import type { BspData } from '../../../src/types/bsp.js';

/** The leaf the point is in below a model's head node, as CM_PointLeafnum finds it. */
function leafAt(bsp: BspData, head: number, p: { x: number; y: number; z: number }): number {
  let n = head;
  while (n >= 0) {
    const node = bsp.nodes[n]!;
    const plane = bsp.planes[node.planeIndex]!;
    n = node.children[plane.normal.x * p.x + plane.normal.y * p.y + plane.normal.z * p.z - plane.dist >= 0 ? 0 : 1];
  }
  return -n - 1;
}

describe('brush entities', () => {
  const door = { classname: 'func_door', properties: { targetname: 'd' }, brushes: [box({ origin: { x: 100, y: 0, z: 64 }, size: { x: 16, y: 128, z: 128 }, texture: 'door' })] };
  const button = { classname: 'func_button', properties: {}, brushes: [box({ origin: { x: -100, y: 0, z: 32 }, size: { x: 32, y: 32, z: 32 }, texture: 'button' })] };
  const { bsp } = buildArena({ size: 512, pillars: 0, entities: [{ classname: 'info_player_start', properties: { origin: '0 0 24' } }, door, button] });

  it('is a model of its own, named by the entity', () => {
    expect(bsp.models).toHaveLength(3);
    expect(bsp.entities.raw).toContain('"model" "*1"');
    expect(bsp.entities.raw).toContain('"model" "*2"');
    const [, m1, m2] = bsp.models;
    expect(m1!.mins.x).toBeLessThanOrEqual(92);
    expect(m1!.maxs.x).toBeGreaterThanOrEqual(108);
    expect(m2!.maxs.x).toBeLessThanOrEqual(-80);
    expect(m1!.numFaces).toBe(6);
    expect(m1!.firstFace + m1!.numFaces).toBeLessThanOrEqual(m2!.firstFace);
  });

  it('holds its brush: solid inside, empty outside, its brush in the leaf', () => {
    const m = bsp.models[1]!;
    const inside = bsp.leafs[leafAt(bsp, m.headNode, { x: 100, y: 0, z: 64 })]!;
    expect(inside.numLeafBrushes).toBeGreaterThan(0);
    const brush = bsp.leafLists.leafBrushes[leafAt(bsp, m.headNode, { x: 100, y: 0, z: 64 })]![0]!;
    expect(bsp.brushes[brush]!.contents & 1).toBe(1);
    expect(bsp.brushes[brush]!.numSides).toBe(6);
    expect(bsp.leafs[leafAt(bsp, m.headNode, { x: 0, y: 0, z: 64 })]!.numLeafBrushes).toBe(0);
    // the world does not contain the door
    expect(bsp.leafs[leafAt(bsp, 0, { x: 100, y: 0, z: 64 })]!.numLeafBrushes).toBe(0);
  });

  it('has faces whose edges are in range, and survives the writer', () => {
    for (const face of bsp.faces) {
      for (let i = 0; i < face.numEdges; i++) {
        const se = bsp.surfEdges[face.firstEdge + i]!;
        expect(se).not.toBe(0);
        const edge = bsp.edges[Math.abs(se)]!;
        for (const v of edge.vertices) expect(bsp.vertices[v]).toBeDefined();
      }
    }
    expect(BspWriter.write(bsp).byteLength).toBeGreaterThan(1000);
  });

  it('puts a brush entity with an origin key at the origin once: its model is relative to it', () => {
    const lift = { classname: 'func_plat', properties: { origin: '300 0 0' }, brushes: [box({ origin: { x: 300, y: 0, z: 32 }, size: { x: 64, y: 64, z: 16 }, texture: 'plat' })] };
    const { bsp: b } = buildArena({ size: 1024, pillars: 0, entities: [{ classname: 'info_player_start', properties: { origin: '0 0 24' } }, lift] });
    const m = b.models[1]!;
    expect(m.mins.x).toBeLessThanOrEqual(-32);
    expect(m.maxs.x).toBeLessThanOrEqual(40);
    expect(m.maxs.z).toBeGreaterThan(32);
  });
});

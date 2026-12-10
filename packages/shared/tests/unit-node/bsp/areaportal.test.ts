import { describe, expect, it } from 'vitest';
import {
  areasConnected,
  areasConnectedPoints,
  buildCollisionModel,
  setAreaPortalState,
  type CollisionModel,
} from '../../../src/bsp/collision.js';

function makeTwoRoomModel(portalNumber = 1): CollisionModel {
  return buildCollisionModel({
    planes: [{ normal: { x: 1, y: 0, z: 0 }, dist: 0, type: 0, signbits: 0 }],
    nodes: [{ planenum: 0, children: [-1, -2] }], // x >= 0 -> leaf 0 (area 1), x < 0 -> leaf 1 (area 2)
    leaves: [
      { contents: 0, cluster: 0, area: 1, firstLeafBrush: 0, numLeafBrushes: 0 },
      { contents: 0, cluster: 1, area: 2, firstLeafBrush: 0, numLeafBrushes: 0 },
    ],
    brushes: [],
    leafBrushes: [],
    bmodels: [],
    areas: [
      { numAreaPortals: 0, firstAreaPortal: 0 }, // area 0 (solid/outside)
      { numAreaPortals: 1, firstAreaPortal: 0 }, // area 1 -> portal -> area 2
      { numAreaPortals: 1, firstAreaPortal: 1 }, // area 2 -> portal -> area 1
    ],
    areaPortals: [
      { portalNumber, otherArea: 2 },
      { portalNumber, otherArea: 1 },
    ],
  });
}

describe('BSP area portal flood and connectivity', () => {
  it('starts closed for positive portal numbers and toggles via setAreaPortalState', () => {
    const model = makeTwoRoomModel(1);
    expect(areasConnected(model, 1, 2)).toBe(false);
    expect(areasConnectedPoints({ x: 32, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, model)).toBe(false);

    setAreaPortalState(model, 1, true);
    expect(areasConnected(model, 1, 2)).toBe(true);
    expect(areasConnectedPoints({ x: 32, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, model)).toBe(true);

    setAreaPortalState(model, 1, false);
    expect(areasConnected(model, 1, 2)).toBe(false);
    expect(areasConnectedPoints({ x: 32, y: 0, z: 0 }, { x: -32, y: 0, z: 0 }, model)).toBe(false);
  });

  it('treats equal areas (including area 0) as connected and out-of-range unequal areas as disconnected', () => {
    const model = makeTwoRoomModel(1);
    expect(areasConnected(model, 1, 1)).toBe(true);
    expect(areasConnected(model, 0, 0)).toBe(true);
    expect(areasConnected(model, 0, 1)).toBe(false);
    expect(areasConnected(model, 1, 99)).toBe(false);
  });

  it('treats portalNumber <= 0 as always open (matching renderer flood)', () => {
    const model = makeTwoRoomModel(0);
    expect(areasConnected(model, 1, 2)).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import type { BspMap } from '../../../src/assets/bsp.js';
import {
  computeSkyboxHorizonColor,
  parseQuakeFogFile,
  resolveEnhancedFog,
} from '../../../src/render/enhancedEnv.js';
import { buildContactShadowVertices, findEntityFloor } from '../../../src/render/contactShadow.js';
import { RF } from '../../../src/render/sceneEntities.js';
import type { RenderableMd2 } from '../../../src/render/scene.js';
import type { Md2Model } from '../../../src/assets/md2.js';

function makeSolidFace(r: number, g: number, b: number, size = 4): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  }
  return out;
}

function makeFloorBsp(minX: number, maxX: number, minY: number, maxY: number, z: number): BspMap {
  return {
    vertices: [
      [minX, minY, z],
      [maxX, minY, z],
      [maxX, maxY, z],
      [minX, maxY, z],
    ],
    edges: [
      { vertices: [0, 1] },
      { vertices: [1, 2] },
      { vertices: [2, 3] },
      { vertices: [3, 0] },
    ],
    surfEdges: [0, 1, 2, 3],
    planes: [{ normal: [0, 0, 1], dist: z, type: 2 }],
    faces: [{ planeIndex: 0, side: 0, firstEdge: 0, numEdges: 4, texInfo: 0, styles: [0, 255, 255, 255], lightOffset: 0 }],
    models: [{ mins: [minX, minY, z], maxs: [maxX, maxY, z], origin: [0, 0, 0], headNode: -1, firstFace: 0, numFaces: 1 }],
    nodes: [],
    leafs: [{ contents: 0, cluster: 0, area: 0, mins: [minX, minY, z], maxs: [maxX, maxY, z], firstLeafFace: 0, numLeafFaces: 1, firstLeafBrush: 0, numLeafBrushes: 0 }],
    leafLists: { leafFaces: [[0]], leafBrushes: [[]] },
  } as unknown as BspMap;
}

function makeDummyMd2(minX = -16, maxX = 16, minY = -16, maxY = 16, minZ = -24, maxZ = 32): Md2Model {
  return {
    header: {} as Md2Model['header'],
    skins: [{ name: 'models/monsters/soldier/skin.pcx' }],
    texCoords: [],
    triangles: [],
    glCommands: [],
    frames: [
      {
        name: 'stand1',
        vertices: [],
        minBounds: { x: minX, y: minY, z: minZ },
        maxBounds: { x: maxX, y: maxY, z: maxZ },
      },
    ],
  };
}

function makeMd2Entity(
  id: number,
  x: number,
  y: number,
  z: number,
  overrides: Partial<RenderableMd2> = {},
): RenderableMd2 {
  return {
    id,
    type: 'md2',
    model: makeDummyMd2(),
    blend: { frame0: 0, frame1: 0, lerp: 0 },
    transform: [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      x, y, z, 1,
    ],
    ...overrides,
  };
}

describe('parseQuakeFogFile', () => {
  it('parses real 007 .fog files cleanly', () => {
    const fog = parseQuakeFogFile('// comment\n\nbondlibrary 0.10  2  0.30 0.30 0.30 50 1000\n');
    expect(fog).not.toBeNull();
    expect(fog!.color).toEqual([0.3, 0.3, 0.3]);
    expect(fog!.start).toBe(50);
    expect(fog!.end).toBe(1000);
    expect(fog!.maxDensity).toBeCloseTo(0.42);
  });

  it('clamps extreme colors, density, and end <= start', () => {
    const fog = parseQuakeFogFile('caverns 5.0 2 1.5 -0.2 0.5 -10 -5');
    expect(fog).toEqual({
      color: [1, 0, 0.5],
      start: 0,
      end: 64,
      maxDensity: 0.85,
    });
  });

  it('returns null on blank, comment-only, or malformed text', () => {
    expect(parseQuakeFogFile('')).toBeNull();
    expect(parseQuakeFogFile('# only a comment\n// another')).toBeNull();
    expect(parseQuakeFogFile('broken 0.1 2 0.5')).toBeNull();
    expect(parseQuakeFogFile('bad nan 2 0.5 0.5 0.5 10 200')).toBeNull();
  });
});

describe('computeSkyboxHorizonColor', () => {
  it('averages only the 4 horizontal faces and ignores +Y/-Y', () => {
    const faces = [
      makeSolidFace(100, 100, 200), // +X
      makeSolidFace(100, 100, 200), // -X
      makeSolidFace(255, 0, 0),     // +Y (ignored)
      makeSolidFace(0, 255, 0),     // -Y (ignored)
      makeSolidFace(150, 150, 250), // +Z
      makeSolidFace(150, 150, 250), // -Z
    ] as const;
    const horizon = computeSkyboxHorizonColor(faces, 4);
    expect(horizon[0]).toBeCloseTo(125 / 255, 4);
    expect(horizon[1]).toBeCloseTo(125 / 255, 4);
    expect(horizon[2]).toBeCloseTo(225 / 255, 4);
  });
});

describe('resolveEnhancedFog', () => {
  it('disables fog when enhancedLighting is false', () => {
    const fog = resolveEnhancedFog({ fog: { color: [0.2, 0.3, 0.4], start: 10, end: 200, maxDensity: 0.6 } }, false);
    expect(fog.maxDensity).toBe(0);
  });

  it('prefers explicit map .fog over sky horizon fallback', () => {
    const custom = { color: [0.3, 0.3, 0.3] as const, start: 50, end: 1000, maxDensity: 0.42 };
    expect(resolveEnhancedFog({ fog: custom, skyHorizonColor: [0.9, 0.1, 0.1] }, true)).toBe(custom);
  });

  it('falls back to sky horizon color when no .fog file exists', () => {
    const fog = resolveEnhancedFog({ skyHorizonColor: [0.4, 0.5, 0.6] }, true);
    expect(fog.color).toEqual([0.4, 0.5, 0.6]);
    expect(fog.start).toBe(650);
    expect(fog.end).toBe(4200);
    expect(fog.maxDensity).toBe(0.4);
  });
});

describe('contactShadow', () => {
  it('finds floor directly below an entity and rejects points overhanging ledges', () => {
    const map = makeFloorBsp(-64, 64, -64, 64, 0);
    const hit = findEntityFloor(map, { x: 10, y: 10, z: 20 });
    expect(hit).not.toBeNull();
    expect(hit!.z).toBeCloseTo(0);
    expect(hit!.drop).toBeCloseTo(20);
    expect(hit!.normal).toEqual({ x: 0, y: 0, z: 1 });

    // Outside the quad polygon bounds -> null (no shadow overhang)
    expect(findEntityFloor(map, { x: 120, y: 0, z: 20 })).toBeNull();
  });

  it('traverses thin empty leaves between probe origin and solid floor', () => {
    // Node 0 splits at z=8 (front=upper air leaf 0, back=node 1).
    // Node 1 splits at z=0 (front=thin lower air leaf 1 owning floor face 0, back=solid leaf 2).
    const map = {
      vertices: [[-64, -64, 0], [64, -64, 0], [64, 64, 0], [-64, 64, 0]],
      edges: [{ vertices: [0, 1] }, { vertices: [1, 2] }, { vertices: [2, 3] }, { vertices: [3, 0] }],
      surfEdges: [0, 1, 2, 3],
      planes: [
        { normal: [0, 0, 1], dist: 8, type: 2 },
        { normal: [0, 0, 1], dist: 0, type: 2 },
      ],
      faces: [{ planeIndex: 1, side: 0, firstEdge: 0, numEdges: 4, texInfo: 0, styles: [0, 255, 255, 255], lightOffset: 0 }],
      models: [{ mins: [-64, -64, -64], maxs: [64, 64, 64], origin: [0, 0, 0], headNode: 0, firstFace: 0, numFaces: 1 }],
      nodes: [
        { planeIndex: 0, children: [-1, 1] },
        { planeIndex: 1, children: [-2, -3] },
      ],
      leafs: [
        { contents: 0, cluster: 0, area: 0, mins: [-64, -64, 8], maxs: [64, 64, 64], firstLeafFace: 0, numLeafFaces: 0, firstLeafBrush: 0, numLeafBrushes: 0 },
        { contents: 0, cluster: 0, area: 0, mins: [-64, -64, 0], maxs: [64, 64, 8], firstLeafFace: 0, numLeafFaces: 1, firstLeafBrush: 0, numLeafBrushes: 0 },
        { contents: 1, cluster: -1, area: 0, mins: [-64, -64, -64], maxs: [64, 64, 0], firstLeafFace: 0, numLeafFaces: 0, firstLeafBrush: 0, numLeafBrushes: 0 },
      ],
      leafLists: { leafFaces: [[], [0], []], leafBrushes: [[], [], []] },
    } as unknown as BspMap;

    const hit = findEntityFloor(map, { x: 0, y: 0, z: 12 }, 40);
    expect(hit).not.toBeNull();
    expect(hit!.z).toBeCloseTo(0);
    expect(hit!.drop).toBeCloseTo(12);
  });

  it('emits quads for grounded monsters, skips view/fullbright/tiny entities, and fades with height', () => {
    const map = makeFloorBsp(-128, 128, -128, 128, 0);
    const lowMonster = makeMd2Entity(1, 0, 0, 24);
    const highMonster = makeMd2Entity(2, 32, 0, 64);
    const viewWeapon = makeMd2Entity(3, 0, 0, 24, { flags: RF.WEAPONMODEL });
    const fullbrightEnt = makeMd2Entity(4, 0, 0, 24, { flags: RF.FULLBRIGHT });
    const tinyProj = makeMd2Entity(5, 0, 0, 24, { model: makeDummyMd2(-2, 2, -2, 2, -2, 2) });

    const verts = buildContactShadowVertices(map, [lowMonster, highMonster, viewWeapon, fullbrightEnt, tinyProj]);
    // Exactly 2 quads * 6 verts * 6 floats = 72 floats
    expect(verts.length).toBe(72);
    const lowAlpha = verts[5]!;
    const highAlpha = verts[36 + 5]!;
    expect(lowAlpha).toBeGreaterThan(highAlpha);
    expect(lowAlpha).toBeGreaterThan(0.25);
    expect(highAlpha).toBeGreaterThan(0.01);
  });
});

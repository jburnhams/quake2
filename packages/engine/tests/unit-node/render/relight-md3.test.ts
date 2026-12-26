import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockGPUDevice, setupWebGPUMocks } from '@quake2ts/test-utils/src/engine/mocks/webgpu';
import type { BspMap } from '../../../src/assets/bsp.js';
import type { Md3Model } from '../../../src/assets/md3.js';
import {
  computeSkyboxSunLight,
  mergeEnhancedDlights,
  parseBerserkerLitFile,
  synthesizeBspAccentLights,
} from '../../../src/render/enhancedEnv.js';
import { prepareModels, resolveMd3ShaderPath } from '../../../src/render/prepareModels.js';
import { prepareWorld } from '../../../src/render/prepareWorld.js';
import { modelEntitiesFromEntities, RF, viewWeaponEntity } from '../../../src/render/sceneEntities.js';
import { Md3PipelineGPU, Md3SurfaceMeshGPU } from '../../../src/render/webgpu/pipelines/md3.js';
import { buildContactShadowVertices } from '../../../src/render/contactShadow.js';
import type { RenderableMd3 } from '../../../src/render/scene.js';
import type { Texture2D } from '../../../src/render/webgpu/resources.js';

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

/** Builds a minimal valid binary IDP3 buffer (1 frame, 1 surface, 1 shader, 3 verts, 1 tri). */
function buildMinimalMd3(shaderName: string, surfaceName = 'tris'): Uint8Array {
  const headerSize = 108;
  const frameSize = 56;
  const surfHeaderSize = 108;
  const triSize = 12;
  const shaderSize = 68;
  const stSize = 3 * 8;
  const xyzSize = 3 * 8;
  const surfSize = surfHeaderSize + triSize + shaderSize + stSize + xyzSize;
  const totalSize = headerSize + frameSize + surfSize;
  const buf = new ArrayBuffer(totalSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i);
  };

  // MD3 header: 'IDP3' = 0x33504449, version 15
  view.setInt32(0, 0x33504449, true);
  view.setInt32(4, 15, true);
  writeStr(8, 'test.md3');
  view.setInt32(76, 1, true); // numFrames
  view.setInt32(80, 0, true); // numTags
  view.setInt32(84, 1, true); // numSurfaces
  view.setInt32(88, 0, true); // numSkins
  view.setInt32(92, headerSize, true); // ofsFrames
  view.setInt32(96, headerSize + frameSize, true); // ofsTags
  view.setInt32(100, headerSize + frameSize, true); // ofsSurfaces
  view.setInt32(104, totalSize, true); // ofsEnd

  // Frame 0 bounds (-16..16, -16..16, -24..32)
  view.setFloat32(headerSize + 0, -16, true);
  view.setFloat32(headerSize + 4, -16, true);
  view.setFloat32(headerSize + 8, -24, true);
  view.setFloat32(headerSize + 12, 16, true);
  view.setFloat32(headerSize + 16, 16, true);
  view.setFloat32(headerSize + 20, 32, true);
  writeStr(headerSize + 40, 'stand1');

  // Surface 0
  const sOff = headerSize + frameSize;
  view.setInt32(sOff + 0, 0x33504449, true);
  writeStr(sOff + 4, surfaceName);
  view.setInt32(sOff + 72, 1, true); // numFrames
  view.setInt32(sOff + 76, 1, true); // numShaders
  view.setInt32(sOff + 80, 3, true); // numVerts
  view.setInt32(sOff + 84, 1, true); // numTriangles
  const ofsTris = surfHeaderSize;
  const ofsShaders = ofsTris + triSize;
  const ofsSt = ofsShaders + shaderSize;
  const ofsXyz = ofsSt + stSize;
  view.setInt32(sOff + 88, ofsTris, true);
  view.setInt32(sOff + 92, ofsShaders, true);
  view.setInt32(sOff + 96, ofsSt, true);
  view.setInt32(sOff + 100, ofsXyz, true);
  view.setInt32(sOff + 104, surfSize, true);

  // Triangle 0
  view.setInt32(sOff + ofsTris + 0, 0, true);
  view.setInt32(sOff + ofsTris + 4, 1, true);
  view.setInt32(sOff + ofsTris + 8, 2, true);

  // Shader 0
  writeStr(sOff + ofsShaders, shaderName);
  view.setInt32(sOff + ofsShaders + 64, 0, true);

  // Vertices (3 non-zero verts)
  view.setInt16(sOff + ofsXyz + 8, 640, true);
  view.setInt16(sOff + ofsXyz + 18, 640, true);
  return bytes;
}

describe('computeSkyboxSunLight', () => {
  it('pinpoints a bright warm sun cluster in the upper hemisphere and maps to Quake world space', () => {
    const dark = makeSolidFace(10, 10, 15, 4);
    const brightTop = makeSolidFace(255, 220, 140, 4); // +Y face -> Quake +Z
    const faces = [dark, dark, brightTop, dark, dark, dark] as const;
    const sun = computeSkyboxSunLight(faces, 4);
    expect(sun.direction[2]).toBeGreaterThan(0.9);
    expect(sun.color[0]).toBeGreaterThan(sun.color[2]);
    expect(sun.color[0]).toBeCloseTo(1.0, 2);
  });

  it('falls back cleanly when the skybox is dark', () => {
    const black = makeSolidFace(0, 0, 0, 4);
    const sun = computeSkyboxSunLight([black, black, black, black, black, black], 4);
    expect(sun.direction[2]).toBeGreaterThan(0.8);
    expect(sun.color).toEqual([1.0, 0.96, 0.88]);
  });
});

describe('parseBerserkerLitFile', () => {
  it('parses worldspawn ambient, sun, and active lights while skipping spawnflags & 1', () => {
    const lit = `
// sample relight_v2
{
"classname" "worldspawn"
"ambient" "0.10 0.05 0.01"
}
{
"classname" "sun"
"origin" "-7598 -19356 9285"
}
//Light 0
{
"classname" "light"
"radius" "48 64 48"
"origin" "578 -125 63"
"color" "0.50 0.00 0.00"
}
//Light 1 (disabled initially)
{
"classname" "light"
"light" "200"
"origin" "0 0 0"
"spawnflags" "1"
}
//Light 2 (scalar light key)
{
"classname" "light"
"light" "180"
"origin" "100 200 300"
"color" "0.20 0.40 0.90"
}
`;
    const parsed = parseBerserkerLitFile(lit);
    expect(parsed.ambient).toEqual([0.1, 0.05, 0.01]);
    expect(parsed.sun).toBeDefined();
    expect(parsed.sun!.direction[2]).toBeGreaterThan(0.3);
    expect(parsed.lights.length).toBe(2);
    expect(parsed.lights[0]).toEqual({ origin: [578, -125, 63], color: [0.5, 0, 0], intensity: 64 });
    expect(parsed.lights[1]).toEqual({ origin: [100, 200, 300], color: [0.2, 0.4, 0.9], intensity: 180 });
  });
});

describe('synthesizeBspAccentLights & mergeEnhancedDlights', () => {
  it('extracts only saturated active light entities and merges bounded nearest lights only in Enhanced mode', () => {
    const map = {
      entities: {
        entities: [
          { classname: 'light', properties: { origin: '0 0 10', _color: '1 1 1', light: '200' } }, // desaturated, skipped
          { classname: 'light', properties: { origin: '10 0 10', _color: '1 0.1 0.1', light: '150', spawnflags: '1' } }, // off, skipped
          { classname: 'light', properties: { origin: '100 0 0', _color: '1 0.2 0.1', light: '160' } }, // near
          { classname: 'light', properties: { origin: '2500 0 0', _color: '0.1 0.2 1', light: '160' } }, // too far
        ],
      },
    } as unknown as BspMap;

    const accents = synthesizeBspAccentLights(map);
    expect(accents).toEqual([
      { origin: [100, 0, 0], color: [1, 0.2, 0.1], intensity: 160 },
      { origin: [2500, 0, 0], color: [0.1, 0.2, 1], intensity: 160 },
    ]);

    const live = [{ origin: { x: 1, y: 2, z: 3 }, color: { x: 1, y: 1, z: 1 }, intensity: 120, die: Infinity }];
    expect(mergeEnhancedDlights(live, accents, { x: 0, y: 0, z: 0 }, false)).toBe(live);

    const merged = mergeEnhancedDlights(live, accents, { x: 0, y: 0, z: 0 }, true)!;
    expect(merged.length).toBe(2);
    expect(merged[1]!.origin).toEqual({ x: 100, y: 0, z: 0 });
    expect(merged[1]!.intensity).toBeCloseTo(160 * 0.65);
  });
});

describe('Md3PipelineGPU pooling & depthFormat', () => {
  beforeEach(() => {
    setupWebGPUMocks();
  });

  it('forwards depthFormat and allocates distinct pooled uniform buffers for multiple draws in one frame', () => {
    const device = createMockGPUDevice();
    const pipeline = new Md3PipelineGPU(device, 'bgra8unorm', 'depth32float');
    const desc = (device.createRenderPipeline as ReturnType<typeof vi.fn>).mock.calls[0][0] as GPURenderPipelineDescriptor;
    expect(desc.depthStencil?.format).toBe('depth32float');

    const md3Bytes = buildMinimalMd3('models/x/skin.webp');
    const model = {
      header: {} as Md3Model['header'],
      frames: [{ minBounds: { x: -16, y: -16, z: -24 }, maxBounds: { x: 16, y: 16, z: 32 }, localOrigin: { x: 0, y: 0, z: 0 }, radius: 32, name: 'stand1' }],
      tags: [[]],
      surfaces: [{
        name: 'tris',
        flags: 0,
        numFrames: 1,
        shaders: [{ name: 'models/x/skin.webp', shaderIndex: 0 }],
        triangles: [{ indices: [0, 1, 2] }],
        texCoords: [{ s: 0, t: 0 }, { s: 1, t: 0 }, { s: 0, t: 1 }],
        vertices: [[
          { position: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
          { position: { x: 10, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
          { position: { x: 0, y: 10, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
        ]],
      }],
    } as Md3Model;
    expect(md3Bytes.length).toBeGreaterThan(100);

    const mesh = pipeline.getMesh(model, { frame0: 0, frame1: 0, lerp: 0 });
    const surfaceMesh = mesh.surfaces.get('tris') as Md3SurfaceMeshGPU;
    const tex = { createView: () => ({ label: 'tex' }) } as unknown as Texture2D;
    const pass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const vp = new Float32Array(16);
    const m1 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1]);
    const m2 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 99, 0, 0, 1]);

    pipeline.beginFrame();
    pipeline.draw(pass, surfaceMesh, { diffuseTexture: tex }, vp, m1);
    pipeline.draw(pass, surfaceMesh, { diffuseTexture: tex }, vp, m2);

    const ubCalls = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => (c[0] as { label?: string })?.label?.startsWith('md3-uniform-buffer-'),
    );
    expect(ubCalls.length).toBe(2);
    expect(ubCalls[0]![0]).not.toBe(ubCalls[1]![0]);
    expect(pass.drawIndexed).toHaveBeenCalledTimes(2);
    pipeline.destroy();
  });
});

describe('resolveMd3ShaderPath & prepareModels hiResModels override', () => {
  it('resolves bare and dot-relative MD3 shader paths cleanly', () => {
    expect(resolveMd3ShaderPath('models/hud/quakeguy.md3', 'quakeguy_skin.tga')).toBe('models/hud/quakeguy_skin.tga');
    expect(resolveMd3ShaderPath('models/monsters/berserk/gibs/g1.md3', '../pain.pcx')).toBe('models/monsters/berserk/pain.pcx');
    expect(resolveMd3ShaderPath('models/weapons/v_rail/tris.md3', 'models/weapons/v_rail/skin.tga')).toBe('models/weapons/v_rail/skin.tga');
  });

  it('overrides .md2 with .md3 when hiResModels is true and keeps .md2 when false', async () => {
    const md3Bytes = buildMinimalMd3('../pain.webp', 'body');
    const filesMap = new Map<string, Uint8Array>([
      ['models/monsters/berserk/gibs/g1.md3', md3Bytes],
      ['models/monsters/berserk/pain.webp', new Uint8Array([1, 2, 3, 4])],
    ]);
    const files = {
      hasFile: (p: string) => filesMap.has(p.toLowerCase()),
      readFile: async (p: string) => {
        const hit = filesMap.get(p.toLowerCase());
        if (!hit) throw new Error(`missing ${p}`);
        return hit;
      },
    };
    const decodeImage = async () => ({ width: 2, height: 2, rgba: new Uint8Array(16).fill(255) });

    const classic = await prepareModels(files, ['models/monsters/berserk/gibs/g1.md2'], { hiResModels: false, decodeImage });
    expect(classic.md3Models).toBeUndefined();
    expect(classic.missing).toContain('models/monsters/berserk/gibs/g1.md2');

    const enhanced = await prepareModels(files, ['models/monsters/berserk/gibs/g1.md2'], { hiResModels: true, decodeImage });
    expect(enhanced.md3Models?.has('models/monsters/berserk/gibs/g1.md2')).toBe(true);
    expect(enhanced.md3Skins?.get('models/monsters/berserk/gibs/g1.md2')?.get('body')).toBe('models/monsters/berserk/pain.webp');
    expect(enhanced.textures.has('models/monsters/berserk/pain.webp')).toBe(true);
  });
});

describe('buildContactShadowVertices for RenderableMd3', () => {
  it('emits contact shadows for non-viewmodel MD3 entities and skips viewmodels', () => {
    const map = {
      vertices: [[-128, -128, 0], [128, -128, 0], [128, 128, 0], [-128, 128, 0]],
      edges: [{ vertices: [0, 1] }, { vertices: [1, 2] }, { vertices: [2, 3] }, { vertices: [3, 0] }],
      surfEdges: [0, 1, 2, 3],
      planes: [{ normal: [0, 0, 1], dist: 0, type: 2 }],
      faces: [{ planeIndex: 0, side: 0, firstEdge: 0, numEdges: 4, texInfo: 0, styles: [0, 255, 255, 255], lightOffset: 0 }],
      models: [{ mins: [-128, -128, 0], maxs: [128, 128, 0], origin: [0, 0, 0], headNode: -1, firstFace: 0, numFaces: 1 }],
      nodes: [],
      leafs: [{ contents: 0, cluster: 0, area: 0, mins: [-128, -128, 0], maxs: [128, 128, 0], firstLeafFace: 0, numLeafFaces: 1, firstLeafBrush: 0, numLeafBrushes: 0 }],
      leafLists: { leafFaces: [[0]], leafBrushes: [[]] },
    } as unknown as BspMap;

    const model = {
      header: {} as Md3Model['header'],
      frames: [{ minBounds: { x: -16, y: -16, z: -24 }, maxBounds: { x: 16, y: 16, z: 32 }, localOrigin: { x: 0, y: 0, z: 0 }, radius: 32, name: 'stand1' }],
      tags: [],
      surfaces: [],
    } as Md3Model;

    const monster: RenderableMd3 = {
      type: 'md3',
      model,
      blend: { frame0: 0, frame1: 0, lerp: 0 },
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 24, 1],
    };
    const weapon: RenderableMd3 = { ...monster, isViewModel: true };
    const fullbrightMd3: RenderableMd3 = { ...monster, flags: RF.FULLBRIGHT };

    const verts = buildContactShadowVertices(map, [monster, weapon, fullbrightMd3]);
    expect(verts.length).toBe(36);
  });
});

describe('MD3 flags & .lit worldspawn ambient propagation', () => {
  it('preserves RF flags on MD3 entity overrides and view weapons', () => {
    const md3Model = {
      header: {} as Md3Model['header'],
      frames: [{ minBounds: { x: -8, y: -8, z: -8 }, maxBounds: { x: 8, y: 8, z: 8 }, localOrigin: { x: 0, y: 0, z: 0 }, radius: 12, name: 'idle' }],
      tags: [],
      surfaces: [{ name: 'body', flags: 0, numFrames: 1, shaders: [], triangles: [], texCoords: [], vertices: [[]] }],
    } as Md3Model;
    const md3Models = new Map([['models/items/test.md2', md3Model]]);
    const md3Skins = new Map([['models/items/test.md2', new Map([['body', 'models/items/skin.webp']])]]);

    const entities = modelEntitiesFromEntities(
      [{ modelindex: 1, origin: { x: 10, y: 20, z: 30 }, angles: { x: 0, y: 0, z: 0 }, inUse: true, renderfx: RF.GLOW }],
      (idx) => (idx === 1 ? 'models/items/test.md2' : undefined),
      { models: new Map(), md3Models, md3Skins },
    );
    expect(entities.length).toBe(1);
    expect(entities[0]!.type).toBe('md3');
    expect((entities[0] as RenderableMd3).flags).toBe(RF.GLOW);

    const viewModel = viewWeaponEntity({
      model: 'models/items/test.md2',
      models: new Map(),
      md3Models,
      md3Skins,
      origin: { x: 0, y: 0, z: 0 },
      angles: { x: 0, y: 0, z: 0 },
    });
    expect(viewModel?.type).toBe('md3');
    expect((viewModel as RenderableMd3).flags).toBe(RF.MINLIGHT | RF.DEPTHHACK | RF.WEAPONMODEL);
  });

  it('propagates worldspawn.ambient from a Berserker .lit file onto PreparedWorld', async () => {
    const map = {
      header: { version: 38, lumps: [] },
      entities: { entities: [], worldspawn: { classname: 'worldspawn', properties: {} } },
      planes: [],
      vertices: [],
      nodes: [],
      texInfo: [],
      faces: [],
      lightMaps: new Uint8Array(0),
      leafs: [],
      leafLists: { leafFaces: [], leafBrushes: [] },
      edges: [],
      surfEdges: [],
      models: [],
      brushes: [],
      brushSides: [],
      visibility: { numClusters: 0, clusters: [] },
      areas: [],
      areaPortals: [],
    } as unknown as BspMap;
    const litBytes = new TextEncoder().encode('{\n"classname" "worldspawn"\n"ambient" "0.12 0.08 0.04"\n}\n');
    const files = {
      hasFile: (p: string) => p.toLowerCase() === 'maps/test.lit',
      readFile: async (p: string) => {
        if (p.toLowerCase() === 'maps/test.lit') return litBytes;
        throw new Error(`missing ${p}`);
      },
    };
    const prepared = await prepareWorld(map, files, { mapName: 'test', palette: new Uint8Array(768) });
    expect(prepared.relightAmbient).toEqual([0.12, 0.08, 0.04]);
  });
});

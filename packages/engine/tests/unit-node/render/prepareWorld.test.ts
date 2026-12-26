import { describe, expect, it } from 'vitest';
import type { BspMap } from '../../../src/assets/bsp.js';
import { prepareWorld, type FileSource } from '../../../src/render/prepareWorld.js';

/** Builds a minimal valid Quake II WAL texture (all pixels palette index 1). */
function makeWal(name: string, width: number, height: number): Uint8Array {
  const m0 = width * height;
  const m1 = Math.max(1, width >> 1) * Math.max(1, height >> 1);
  const m2 = Math.max(1, width >> 2) * Math.max(1, height >> 2);
  const m3 = Math.max(1, width >> 3) * Math.max(1, height >> 3);
  const buf = new ArrayBuffer(100 + m0 + m1 + m2 + m3);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  for (let i = 0; i < Math.min(32, name.length); i++) bytes[i] = name.charCodeAt(i);
  view.setUint32(32, width, true);
  view.setUint32(36, height, true);
  const off0 = 100;
  view.setUint32(40, off0, true);
  view.setUint32(44, off0 + m0, true);
  view.setUint32(48, off0 + m0 + m1, true);
  view.setUint32(52, off0 + m0 + m1 + m2, true);
  bytes.fill(1, off0);
  return bytes;
}

/** Builds a 1-face quad BSP map referencing `texName`. */
function makeSingleFaceBsp(texName: string): BspMap {
  return {
    entities: {
      raw: '',
      entities: [],
      worldspawn: { classname: 'worldspawn', properties: { sky: 'unit1_' } },
    },
    planes: [{ normal: [0, 0, 1], dist: 0, type: 2 }],
    vertices: [
      [0, 0, 0],
      [64, 0, 0],
      [64, 64, 0],
      [0, 64, 0],
    ],
    edges: [
      { vertices: [0, 1] },
      { vertices: [1, 2] },
      { vertices: [2, 3] },
      { vertices: [3, 0] },
    ],
    surfEdges: [0, 1, 2, 3],
    texInfo: [
      {
        s: [1, 0, 0],
        sOffset: 0,
        t: [0, 1, 0],
        tOffset: 0,
        flags: 0,
        value: 0,
        texture: texName,
        nextTexInfo: 0,
      },
    ],
    faces: [
      {
        planeIndex: 0,
        side: 0,
        firstEdge: 0,
        numEdges: 4,
        texInfo: 0,
        styles: [0, 255, 255, 255],
        lightOffset: -1,
      },
    ],
    lightMaps: new Uint8Array(0),
    lightMapInfo: [{ offset: -1, length: 0 }],
    models: [{ mins: [0, 0, 0], maxs: [64, 64, 0], origin: [0, 0, 0], headNode: 0, firstFace: 0, numFaces: 1 }],
    nodes: [],
    leafs: [],
    leafLists: { leafFaces: [], leafBrushes: [] },
    brushes: [],
    brushSides: [],
    areas: [],
    areaPortals: [],
    visibility: { numClusters: 0, clusters: [] },
  } as unknown as BspMap;
}

describe('prepareWorld hi-res overrides and skybox loading', () => {
  it('preserves WAL UV dimensions when replaced by a higher-res PNG override', async () => {
    const map = makeSingleFaceBsp('e1u1/wall');
    const store = new Map<string, Uint8Array>([
      ['textures/e1u1/wall.wal', makeWal('e1u1/wall', 64, 64)],
      ['textures/e1u1/wall.png', new Uint8Array([9, 9, 9])],
    ]);
    const files: FileSource = {
      hasFile: (p) => store.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = store.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };
    const palette = new Uint8Array(768).fill(128);
    const prepared = await prepareWorld(map, files, {
      palette,
      decodeImage: async (_bytes, ext) =>
        ext === 'png' ? { width: 512, height: 512, rgba: new Uint8Array(512 * 512 * 4).fill(255) } : null,
    });

    const tex = prepared.textures.get('e1u1/wall');
    expect(tex?.source).toBe('png');
    expect(tex?.width).toBe(512);
    expect(prepared.skybox).toBeUndefined();

    // Vertex stride is 8 floats: pos(3), uv(2), lightUv(2), lightStep(1).
    // Vertex (64, 64, 0) must still have uv = (1.0, 1.0) using the 64x64 WAL size, NOT (0.125, 0.125)!
    const verts = prepared.geometry.surfaces[0]!.vertexData;
    const uList = [verts[3]!, verts[11]!, verts[19]!, verts[27]!];
    const vList = [verts[4]!, verts[12]!, verts[20]!, verts[28]!];
    expect(Math.max(...uList)).toBeCloseTo(1, 5);
    expect(Math.max(...vList)).toBeCloseTo(1, 5);
  });

  it('supports Berserker flat overrides/<basename>.* fallback and loads 6-face skybox', async () => {
    const map = makeSingleFaceBsp('e1u1/metal');
    const store = new Map<string, Uint8Array>([
      ['textures/e1u1/metal.wal', makeWal('e1u1/metal', 64, 64)],
      ['overrides/metal.jpg', new Uint8Array([7, 7, 7])],
    ]);
    for (const s of ['ft', 'bk', 'up', 'dn', 'lf', 'rt']) {
      store.set(`env/unit1_${s}.png`, new Uint8Array([3]));
    }
    const files: FileSource = {
      hasFile: (p) => store.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = store.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };
    const prepared = await prepareWorld(map, files, {
      palette: new Uint8Array(768).fill(128),
      decodeImage: async (_bytes, ext) =>
        ext === 'jpg'
          ? { width: 256, height: 256, rgba: new Uint8Array(256 * 256 * 4).fill(255) }
          : { width: 4, height: 4, rgba: new Uint8Array(4 * 4 * 4).fill(180) },
    });

    expect(prepared.textures.get('e1u1/metal')?.source).toBe('jpg');
    expect(prepared.textures.get('e1u1/metal')?.width).toBe(256);
    expect(prepared.skybox).toBeDefined();
    expect(prepared.skybox?.name).toBe('unit1_');
    expect(prepared.skybox?.size).toBe(4);
  });

  it('uses .wal when hiResTextures is false, but falls back to non-WAL images when no .wal exists', async () => {
    const map = makeSingleFaceBsp('e1u1/wall');
    const bothStore = new Map<string, Uint8Array>([
      ['textures/e1u1/wall.wal', makeWal('e1u1/wall', 64, 64)],
      ['textures/e1u1/wall.webp', new Uint8Array([9, 9, 9])],
    ]);
    const bothFiles: FileSource = {
      hasFile: (p) => bothStore.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = bothStore.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };
    const palette = new Uint8Array(768).fill(128);
    const decodeImage = async (_bytes: Uint8Array, ext: string) =>
      ext === 'webp' ? { width: 64, height: 64, rgba: new Uint8Array(64 * 64 * 4).fill(255) } : null;

    const withWal = await prepareWorld(map, bothFiles, { palette, hiResTextures: false, decodeImage });
    expect(withWal.textures.get('e1u1/wall')?.source).toBe('wal');

    const webpOnlyStore = new Map<string, Uint8Array>([['textures/e1u1/wall.webp', new Uint8Array([9, 9, 9])]]);
    const webpOnlyFiles: FileSource = {
      hasFile: (p) => webpOnlyStore.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = webpOnlyStore.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };
    const withoutWal = await prepareWorld(map, webpOnlyFiles, { palette, hiResTextures: false, decodeImage });
    expect(withoutWal.textures.get('e1u1/wall')?.source).toBe('webp');
    expect(withoutWal.missingTextures).toEqual([]);
  });

  it('reads textures/wal-sizes.json to preserve UV scaling when no .wal file exists', async () => {
    const map = makeSingleFaceBsp('e1u1/grass1_7');
    const manifest = new TextEncoder().encode(JSON.stringify({ 'e1u1/grass1_7': [64, 64] }));
    const store = new Map<string, Uint8Array>([
      ['textures/e1u1/grass1_7.webp', new Uint8Array([9, 9, 9])],
      ['textures/wal-sizes.json', manifest],
    ]);
    const files: FileSource = {
      hasFile: (p) => store.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = store.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };
    const prepared = await prepareWorld(map, files, {
      palette: new Uint8Array(768).fill(128),
      decodeImage: async (_bytes, ext) =>
        ext === 'webp' ? { width: 256, height: 256, rgba: new Uint8Array(256 * 256 * 4).fill(255) } : null,
    });
    expect(prepared.textures.get('e1u1/grass1_7')?.width).toBe(256);
    const verts = prepared.geometry.surfaces[0]!.vertexData;
    const uList = [verts[3]!, verts[11]!, verts[19]!, verts[27]!];
    const vList = [verts[4]!, verts[12]!, verts[20]!, verts[28]!];
    expect(Math.max(...uList)).toBeCloseTo(1, 5);
    expect(Math.max(...vList)).toBeCloseTo(1, 5);
  });

  it('uses textures/wal-sizes.json even when hiResTextures is false for non-WAL fallback textures', async () => {
    const map = makeSingleFaceBsp('e1u1/grass1_7');
    const manifest = new TextEncoder().encode(JSON.stringify({ 'e1u1/grass1_7': [64, 64] }));
    const store = new Map<string, Uint8Array>([
      ['textures/e1u1/grass1_7.webp', new Uint8Array([9, 9, 9])],
      ['textures/wal-sizes.json', manifest],
    ]);
    const files: FileSource = {
      hasFile: (p) => store.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = store.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };
    const prepared = await prepareWorld(map, files, {
      palette: new Uint8Array(768).fill(128),
      hiResTextures: false,
      decodeImage: async (_bytes, ext) =>
        ext === 'webp' ? { width: 256, height: 256, rgba: new Uint8Array(256 * 256 * 4).fill(255) } : null,
    });
    expect(prepared.textures.get('e1u1/grass1_7')?.width).toBe(256);
    const verts = prepared.geometry.surfaces[0]!.vertexData;
    const uList = [verts[3]!, verts[11]!, verts[19]!, verts[27]!];
    const vList = [verts[4]!, verts[12]!, verts[20]!, verts[28]!];
    expect(Math.max(...uList)).toBeCloseTo(1, 5);
    expect(Math.max(...vList)).toBeCloseTo(1, 5);
  });

  it('loads textures/*_light.* and overrides/*_light.* emissives unless loadEmissive is false', async () => {
    const mapTex = makeSingleFaceBsp('e1u1/lamp');
    const storeTex = new Map<string, Uint8Array>([
      ['textures/e1u1/lamp.wal', makeWal('e1u1/lamp', 64, 64)],
      ['textures/e1u1/lamp_light.webp', new Uint8Array([1, 2, 3])],
    ]);
    const filesTex: FileSource = {
      hasFile: (p) => storeTex.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = storeTex.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };
    const decodeImage = async (_bytes: Uint8Array, ext: string) => ({
      width: 16,
      height: 16,
      rgba: new Uint8Array(16 * 16 * 4).fill(ext === 'webp' ? 200 : 120),
    });

    const withEmissive = await prepareWorld(mapTex, filesTex, {
      palette: new Uint8Array(768).fill(128),
      decodeImage,
    });
    expect(withEmissive.emissiveTextures?.get('e1u1/lamp')?.source).toBe('webp');

    const withoutEmissive = await prepareWorld(mapTex, filesTex, {
      palette: new Uint8Array(768).fill(128),
      decodeImage,
      loadEmissive: false,
    });
    expect(withoutEmissive.emissiveTextures).toBeUndefined();

    const mapOvr = makeSingleFaceBsp('e1u1/panel');
    const storeOvr = new Map<string, Uint8Array>([
      ['textures/e1u1/panel.wal', makeWal('e1u1/panel', 64, 64)],
      ['overrides/panel_light.png', new Uint8Array([4, 5, 6])],
    ]);
    const filesOvr: FileSource = {
      hasFile: (p) => storeOvr.has(p.toLowerCase()),
      readFile: async (p) => {
        const b = storeOvr.get(p.toLowerCase());
        if (!b) throw new Error(`missing: ${p}`);
        return b;
      },
    };
    const withOvr = await prepareWorld(mapOvr, filesOvr, {
      palette: new Uint8Array(768).fill(128),
      decodeImage,
    });
    expect(withOvr.emissiveTextures?.get('e1u1/panel')?.source).toBe('png');
  });
});

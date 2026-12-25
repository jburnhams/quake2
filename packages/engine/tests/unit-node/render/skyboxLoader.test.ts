import { describe, expect, it } from 'vitest';
import type { BspMap } from '../../../src/assets/bsp.js';
import {
  flipRgbaX,
  flipRgbaY,
  loadPreparedSkybox,
  orientQuakeSkyboxFaces,
  type QuakeSkySuffix,
  type SkyboxFaceImage,
} from '../../../src/render/skyboxLoader.js';
import { computeSkyRotationQuake } from '../../../src/render/skybox.js';
import type { FileSource } from '../../../src/render/prepareWorld.js';

/** Matches id's ref_gl/gl_warp.c st_to_vec/skytexorder + Quake→GL G = (-y, z, -x). */
function quakeDirForFaceUv(suffix: QuakeSkySuffix, uImg: number, vImg: number): [number, number, number] {
  const s = uImg * 2 - 1;
  const t = 1 - vImg * 2;
  let vx: number, vy: number, vz: number;
  switch (suffix) {
    case 'rt': [vx, vy, vz] = [1, -s, t]; break;
    case 'lf': [vx, vy, vz] = [-1, s, t]; break;
    case 'bk': [vx, vy, vz] = [s, 1, t]; break;
    case 'ft': [vx, vy, vz] = [-s, -1, t]; break;
    case 'up': [vx, vy, vz] = [-t, -s, 1]; break;
    case 'dn': [vx, vy, vz] = [t, -s, -1]; break;
  }
  return [-vy, vz, -vx];
}

/** Standard GL/WebGPU cubemap sampling (returns [layer 0..5, u, v] in [0,1]). */
function sampleCubemapLayerUv(dir: [number, number, number]): { layer: number; u: number; v: number } {
  const [rx, ry, rz] = dir;
  const ax = Math.abs(rx);
  const ay = Math.abs(ry);
  const az = Math.abs(rz);
  let layer: number, sc: number, tc: number, ma: number;
  if (ax >= ay && ax >= az) {
    ma = ax;
    if (rx > 0) { layer = 0; sc = -rz; tc = -ry; }
    else { layer = 1; sc = rz; tc = -ry; }
  } else if (ay >= ax && ay >= az) {
    ma = ay;
    if (ry > 0) { layer = 2; sc = rx; tc = rz; }
    else { layer = 3; sc = rx; tc = -rz; }
  } else {
    ma = az;
    if (rz > 0) { layer = 4; sc = rx; tc = -ry; }
    else { layer = 5; sc = -rx; tc = -ry; }
  }
  return { layer, u: (sc / ma + 1) * 0.5, v: (tc / ma + 1) * 0.5 };
}

/** Encodes a normalized GL direction as RGB bytes so seam checks compare actual face colors. */
function makeDirectionalFace(suffix: QuakeSkySuffix, size: number): SkyboxFaceImage {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const v = y / (size - 1);
      const [gx, gy, gz] = quakeDirForFaceUv(suffix, u, v);
      const i = (y * size + x) * 4;
      rgba[i] = Math.round(((gx + 1) * 0.5) * 255);
      rgba[i + 1] = Math.round(((gy + 1) * 0.5) * 255);
      rgba[i + 2] = Math.round(((gz + 1) * 0.5) * 255);
      rgba[i + 3] = 255;
    }
  }
  return { width: size, height: size, rgba };
}

function fakeMap(props: Record<string, string>): BspMap {
  return {
    entities: {
      raw: '',
      entities: [],
      worldspawn: { classname: 'worldspawn', properties: props },
    },
  } as unknown as BspMap;
}

describe('skyboxLoader', () => {
  it('flips RGBA rows and columns cleanly', () => {
    const src = new Uint8Array([
      1, 0, 0, 255, 2, 0, 0, 255,
      3, 0, 0, 255, 4, 0, 0, 255,
    ]);
    expect(Array.from(flipRgbaX(src, 2, 2))).toEqual([
      2, 0, 0, 255, 1, 0, 0, 255,
      4, 0, 0, 255, 3, 0, 0, 255,
    ]);
    expect(Array.from(flipRgbaY(src, 2, 2))).toEqual([
      3, 0, 0, 255, 4, 0, 0, 255,
      1, 0, 0, 255, 2, 0, 0, 255,
    ]);
  });

  it('orients all 6 Quake sky faces so every direction and all 12 cube edges match', () => {
    const size = 9;
    const suffixes: QuakeSkySuffix[] = ['ft', 'bk', 'up', 'dn', 'lf', 'rt'];
    const raw = {} as Record<QuakeSkySuffix, SkyboxFaceImage>;
    for (const s of suffixes) raw[s] = makeDirectionalFace(s, size);

    const { size: outSize, faces } = orientQuakeSkyboxFaces(raw);
    expect(outSize).toBe(size);

    // Every Quake face pixel should land at the exact same GL direction in the cubemap.
    for (const s of suffixes) {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const u = x / (size - 1);
          const v = y / (size - 1);
          const dir = quakeDirForFaceUv(s, u, v);
          const hit = sampleCubemapLayerUv(dir);
          const px = Math.round(hit.u * (size - 1));
          const py = Math.round(hit.v * (size - 1));
          const idx = (py * size + px) * 4;
          const got = [faces[hit.layer]![idx]!, faces[hit.layer]![idx + 1]!, faces[hit.layer]![idx + 2]!];
          const want = [
            Math.round(((dir[0] + 1) * 0.5) * 255),
            Math.round(((dir[1] + 1) * 0.5) * 255),
            Math.round(((dir[2] + 1) * 0.5) * 255),
          ];
          expect(got).toEqual(want);
        }
      }
    }

    // Explicitly verify all 12 edge pairs agree across adjacent faces.
    const edgeDirs: [number, number, number][] = [];
    for (let i = 0; i < size; i++) {
      const t = (i / (size - 1)) * 2 - 1;
      for (const a of [-1, 1]) {
        edgeDirs.push([a, t, -1], [a, t, 1], [a, -1, t], [a, 1, t], [-1, a, t], [1, a, t]);
      }
    }
    const sampleFace = (layer: number, u: number, v: number) => {
      const px = Math.round(u * (size - 1));
      const py = Math.round(v * (size - 1));
      const idx = (py * size + px) * 4;
      return [faces[layer]![idx]!, faces[layer]![idx + 1]!, faces[layer]![idx + 2]!];
    };
    for (const [rx, ry, rz] of edgeDirs) {
      // Perturb slightly onto each of the two/three faces sharing this edge/corner
      const facesHit: number[][] = [];
      const eps = 1e-4;
      if (Math.abs(rx) === 1) {
        const h = sampleCubemapLayerUv([rx * (1 + eps), ry, rz]);
        facesHit.push(sampleFace(h.layer, h.u, h.v));
      }
      if (Math.abs(ry) === 1) {
        const h = sampleCubemapLayerUv([rx, ry * (1 + eps), rz]);
        facesHit.push(sampleFace(h.layer, h.u, h.v));
      }
      if (Math.abs(rz) === 1) {
        const h = sampleCubemapLayerUv([rx, ry, rz * (1 + eps)]);
        facesHit.push(sampleFace(h.layer, h.u, h.v));
      }
      for (let i = 1; i < facesHit.length; i++) {
        expect(facesHit[i]).toEqual(facesHit[0]);
      }
    }
  });

  it('prefers hi-res extensions over .pcx and returns undefined if any face is missing', async () => {
    const map = fakeMap({ sky: 'bluesky', skyrotate: '15', skyaxis: '0 0 1' });
    const store = new Map<string, Uint8Array>();
    for (const s of ['ft', 'bk', 'up', 'dn', 'lf', 'rt'] as const) {
      store.set(`env/bluesky${s}.pcx`, new Uint8Array([1]));
      store.set(`env/bluesky${s}.png`, new Uint8Array([2]));
    }
    const readPaths: string[] = [];
    const files: FileSource = {
      hasFile: (p) => store.has(p.toLowerCase()),
      readFile: async (p) => {
        readPaths.push(p.toLowerCase());
        const b = store.get(p.toLowerCase());
        if (!b) throw new Error('missing');
        return b;
      },
    };
    const sky = await loadPreparedSkybox(map, files, {
      decodeImage: async (_bytes, ext) =>
        ext === 'png' ? { width: 2, height: 2, rgba: new Uint8Array(16).fill(200) } : null,
    });
    expect(sky).toBeDefined();
    expect(sky?.name).toBe('bluesky');
    expect(sky?.size).toBe(2);
    expect(sky?.rotate).toBe(15);
    expect(sky?.axis).toEqual([0, 0, 1]);
    expect(readPaths.every((p) => p.endsWith('.png'))).toBe(true);

    // Delete one face -> must return undefined
    store.delete('env/blueskyrt.png');
    store.delete('env/blueskyrt.pcx');
    const missing = await loadPreparedSkybox(map, files, {
      decodeImage: async () => ({ width: 2, height: 2, rgba: new Uint8Array(16).fill(200) }),
    });
    expect(missing).toBeUndefined();
  });

  it('computes normalized Quake-space sky rotation parameters and skips no-op rotations', () => {
    expect(computeSkyRotationQuake(0, 15, [0, 0, 1])).toBeNull();
    expect(computeSkyRotationQuake(2, 0, [0, 0, 1])).toBeNull();
    expect(computeSkyRotationQuake(2, 15, [0, 0, 0])).toBeNull();
    const rot = computeSkyRotationQuake(2, 45, [0, 3, 4]);
    expect(rot).not.toBeNull();
    expect(rot!.angleRad).toBeCloseTo(Math.PI / 2, 6);
    expect(rot!.axis[0]).toBeCloseTo(0, 6);
    expect(rot!.axis[1]).toBeCloseTo(0.6, 6);
    expect(rot!.axis[2]).toBeCloseTo(0.8, 6);
  });
});

import { describe, expect, it } from 'vitest';
import { prepareModels } from '../../../src/render/prepareModels.js';
import type { FileSource } from '../../../src/render/prepareWorld.js';

/** Builds a minimal valid MD2 binary with a single embedded skin path and 1 frame. */
function makeMinimalMd2(skinName: string): Uint8Array {
  const headerSize = 68;
  const skinSize = 64;
  const frameSize = 40 + 4; // scale(12) + translate(12) + name(16) + 1 vertex(4)
  const ofsSkins = headerSize;
  const ofsSt = ofsSkins + skinSize;
  const ofsTris = ofsSt + 4;
  const ofsFrames = ofsTris + 12;
  const ofsGlCmds = ofsFrames + frameSize;
  const ofsEnd = ofsGlCmds + 4;

  const buf = new ArrayBuffer(ofsEnd);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  view.setInt32(0, 0x32504449, true); // IDP2
  view.setInt32(4, 8, true); // version
  view.setInt32(8, 16, true); // skinWidth
  view.setInt32(12, 16, true); // skinHeight
  view.setInt32(16, frameSize, true);
  view.setInt32(20, 1, true); // numSkins
  view.setInt32(24, 1, true); // numVertices
  view.setInt32(28, 1, true); // numTexCoords
  view.setInt32(32, 1, true); // numTriangles
  view.setInt32(36, 1, true); // numGlCommands
  view.setInt32(40, 1, true); // numFrames
  view.setInt32(44, ofsSkins, true);
  view.setInt32(48, ofsSt, true);
  view.setInt32(52, ofsTris, true);
  view.setInt32(56, ofsFrames, true);
  view.setInt32(60, ofsGlCmds, true);
  view.setInt32(64, ofsEnd, true);

  for (let i = 0; i < Math.min(63, skinName.length); i++) {
    bytes[ofsSkins + i] = skinName.charCodeAt(i);
  }
  view.setFloat32(ofsFrames, 1, true);
  view.setFloat32(ofsFrames + 4, 1, true);
  view.setFloat32(ofsFrames + 8, 1, true);
  return bytes;
}

/** Builds a minimal valid 2x2 8-bit PCX file. */
function makeMinimalPcx(): Uint8Array {
  const bytes = new Uint8Array(128 + 4 + 1 + 768);
  bytes[0] = 0x0a; // manufacturer
  bytes[1] = 5; // version
  bytes[2] = 1; // encoding RLE
  bytes[3] = 8; // bpp
  bytes[8] = 1; // xmax = 1 (width 2)
  bytes[10] = 1; // ymax = 1 (height 2)
  bytes[65] = 1; // color planes
  bytes[66] = 2; // bytes per line
  bytes.fill(1, 128, 132);
  bytes[132] = 0x0c; // palette marker
  bytes.fill(100, 133);
  return bytes;
}

function makeFiles(entries: [string, Uint8Array][]): FileSource {
  const map = new Map(entries.map(([k, v]) => [k.toLowerCase(), v]));
  return {
    hasFile: (p) => map.has(p.toLowerCase()),
    readFile: async (p) => {
      const b = map.get(p.toLowerCase());
      if (!b) throw new Error(`missing: ${p}`);
      return b;
    },
  };
}

describe('prepareModels hi-res skins and emissive maps', () => {
  const skinPath = 'models/items/healing/medium/skin.pcx';
  const modelPath = 'models/items/healing/medium/tris.md2';
  const decodeImage = async (_bytes: Uint8Array, ext: string) => ({
    width: 32,
    height: 32,
    rgba: new Uint8Array(32 * 32 * 4).fill(ext === 'webp' ? 220 : 180),
  });

  it('prefers hi-res skin overrides and loads *_light emissive maps by default', async () => {
    const files = makeFiles([
      [modelPath, makeMinimalMd2(skinPath)],
      [skinPath, makeMinimalPcx()],
      ['models/items/healing/medium/skin.webp', new Uint8Array([1, 2, 3])],
      ['models/items/healing/medium/skin_light.png', new Uint8Array([4, 5, 6])],
    ]);

    const prepared = await prepareModels(files, [modelPath], { decodeImage });
    expect(prepared.textures.get(skinPath)?.source).toBe('webp');
    expect(prepared.textures.get(skinPath)?.width).toBe(32);
    expect(prepared.emissiveTextures?.get(skinPath)?.source).toBe('png');
    expect(prepared.missing).toEqual([]);
  });

  it('falls back to PCX and skips emissives when hiResTextures and loadEmissive are false', async () => {
    const files = makeFiles([
      [modelPath, makeMinimalMd2(skinPath)],
      [skinPath, makeMinimalPcx()],
      ['models/items/healing/medium/skin.webp', new Uint8Array([1, 2, 3])],
      ['models/items/healing/medium/skin_light.webp', new Uint8Array([4, 5, 6])],
    ]);

    const prepared = await prepareModels(files, [modelPath], {
      decodeImage,
      hiResTextures: false,
      loadEmissive: false,
    });
    expect(prepared.textures.get(skinPath)?.source).toBe('pcx');
    expect(prepared.emissiveTextures).toBeUndefined();
    expect(prepared.missing).toEqual([]);
  });

  it('falls back to PCX when no hi-res override exists', async () => {
    const files = makeFiles([
      [modelPath, makeMinimalMd2(skinPath)],
      [skinPath, makeMinimalPcx()],
    ]);

    const prepared = await prepareModels(files, [modelPath], { decodeImage });
    expect(prepared.textures.get(skinPath)?.source).toBe('pcx');
    expect(prepared.emissiveTextures).toBeUndefined();
    expect(prepared.missing).toEqual([]);
  });
});

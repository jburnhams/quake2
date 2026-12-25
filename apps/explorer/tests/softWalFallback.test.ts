// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseWal } from '@quake2ts/formats';
import { buildPaletteLut, encodeWalFromRgba } from '../src/play/softWalFallback';

describe('softWalFallback', () => {
  it('encodes RGBA textures to valid 4-mip WAL files and reserves index 255 for alpha', () => {
    const palette = new Uint8Array(768);
    // Index 0 = black, index 1 = red, index 2 = green, index 3 = blue
    palette.set([255, 0, 0], 1 * 3);
    palette.set([0, 255, 0], 2 * 3);
    palette.set([0, 0, 255], 3 * 3);

    const w = 8;
    const h = 8;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      if (i === 0) {
        // Transparent pixel -> palette index 255
        rgba[o] = 0;
        rgba[o + 1] = 0;
        rgba[o + 2] = 0;
        rgba[o + 3] = 0;
      } else if (i % 3 === 1) {
        rgba.set([250, 5, 5, 255], o);
      } else if (i % 3 === 2) {
        rgba.set([5, 250, 5, 255], o);
      } else {
        rgba.set([5, 5, 250, 255], o);
      }
    }

    const lut = buildPaletteLut(palette);
    const bytes = encodeWalFromRgba('test/wall', w, h, rgba, palette, lut);
    const wal = parseWal(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);

    expect(wal.name).toBe('test/wall');
    expect(wal.width).toBe(8);
    expect(wal.height).toBe(8);
    expect(wal.mipmaps).toHaveLength(4);
    expect(wal.mipmaps[0]!.width).toBe(8);
    expect(wal.mipmaps[1]!.width).toBe(4);
    expect(wal.mipmaps[2]!.width).toBe(2);
    expect(wal.mipmaps[3]!.width).toBe(1);
    expect(wal.mipmaps[0]!.data[0]).toBe(255);
    expect(wal.mipmaps[0]!.data[1]).toBe(1);
    expect(wal.mipmaps[0]!.data[2]).toBe(2);
    expect(wal.mipmaps[0]!.data[3]).toBe(3);
  });
});

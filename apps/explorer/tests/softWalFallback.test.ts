// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseWal } from '@quake2ts/formats';
import { loadWal8 } from '@quake2ts/engine';
import { buildPaletteLut, encodeWalFromRgba, resampleRgba } from '../src/play/softWalFallback';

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

  it('produces WAL buffers accepted by both parseWal and ref_soft loadWal8 across odd dimensions', () => {
    const palette = new Uint8Array(768);
    palette.set([200, 100, 50], 1 * 3);
    const lut = buildPaletteLut(palette);

    for (const [w, h] of [[8, 8], [10, 10], [12, 6], [1, 1]] as const) {
      const rgba = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        rgba.set([200, 100, 50, 255], i * 4);
      }
      const bytes = encodeWalFromRgba(`odd/${w}x${h}`, w, h, rgba, palette, lut);
      const parsed = parseWal(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      const softWal = loadWal8(bytes);
      expect(parsed.width).toBe(w);
      expect(parsed.height).toBe(h);
      expect(softWal).not.toBeNull();
      expect(softWal!.width).toBe(w);
      expect(softWal!.height).toBe(h);
    }
  });

  it('resamples HD RGBA images back to target WAL dimensions', () => {
    const src = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      src.set([100, 150, 200, 255], i * 4);
    }
    expect(resampleRgba(src, 4, 4, 4, 4)).toBe(src);
    const out = resampleRgba(src, 4, 4, 2, 2);
    expect(out.byteLength).toBe(2 * 2 * 4);
    expect(Array.from(out.slice(0, 4))).toEqual([100, 150, 200, 255]);
  });
});

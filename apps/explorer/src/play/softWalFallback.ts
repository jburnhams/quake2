// Encodes RGBA texture bytes into Quake II's paletted 4-mip `.wal` format so the faithful C-port
// software renderer (`ref_soft`) can draw packs whose native textures are WebP/PNG/TGA/JPG.

const WAL_HEADER_BYTES = 100;
const WAL_NAME_BYTES = 32;
const LUT_SIZE = 32 * 32 * 32;

/**
 * Builds a 32,768-entry 5-bit RGB lookup table mapping `(r>>3, g>>3, b>>3)` to the nearest
 * opaque index in `palette` (`0..254`, reserving `255` for transparency).
 */
export function buildPaletteLut(palette: Uint8Array): Uint8Array {
  if (palette.byteLength < 765) {
    throw new Error(`Expected 768-byte RGB palette, got ${palette.byteLength} bytes`);
  }
  const lut = new Uint8Array(LUT_SIZE);
  for (let ri = 0; ri < 32; ri++) {
    const r = (ri << 3) + 4;
    for (let gi = 0; gi < 32; gi++) {
      const g = (gi << 3) + 4;
      for (let bi = 0; bi < 32; bi++) {
        const b = (bi << 3) + 4;
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < 255; i++) {
          const dr = r - palette[i * 3]!;
          const dg = g - palette[i * 3 + 1]!;
          const db = b - palette[i * 3 + 2]!;
          const dist = dr * dr + dg * dg + db * db;
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
            if (dist === 0) break;
          }
        }
        lut[(ri << 10) | (gi << 5) | bi] = bestIdx;
      }
    }
  }
  return lut;
}

function quantizeRgbaToIndices(rgba: Uint8Array, pixelCount: number, lut: Uint8Array): Uint8Array {
  const out = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    if (rgba[o + 3]! < 128) {
      out[i] = 255;
      continue;
    }
    const ri = rgba[o]! >> 3;
    const gi = rgba[o + 1]! >> 3;
    const bi = rgba[o + 2]! >> 3;
    out[i] = lut[(ri << 10) | (gi << 5) | bi]!;
  }
  return out;
}

function downsampleRgba(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8Array {
  const dst = new Uint8Array(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const y0 = Math.min(srcH - 1, y * 2);
    const y1 = Math.min(srcH - 1, y0 + 1);
    for (let x = 0; x < dstW; x++) {
      const x0 = Math.min(srcW - 1, x * 2);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const out = (y * dstW + x) * 4;
      dst[out] = (src[i00]! + src[i10]! + src[i01]! + src[i11]!) >> 2;
      dst[out + 1] = (src[i00 + 1]! + src[i10 + 1]! + src[i01 + 1]! + src[i11 + 1]!) >> 2;
      dst[out + 2] = (src[i00 + 2]! + src[i10 + 2]! + src[i01 + 2]! + src[i11 + 2]!) >> 2;
      dst[out + 3] = (src[i00 + 3]! + src[i10 + 3]! + src[i01 + 3]! + src[i11 + 3]!) >> 2;
    }
  }
  return dst;
}

/**
 * Encodes a row-major RGBA image as a 4-mip Quake II `.wal` file using `palette` (or a precomputed
 * `lut` from {@link buildPaletteLut}).
 */
export function encodeWalFromRgba(
  name: string,
  width: number,
  height: number,
  rgba: Uint8Array,
  palette: Uint8Array,
  lut: Uint8Array = buildPaletteLut(palette),
): Uint8Array {
  const mips: Uint8Array[] = [];
  let curRgba = rgba;
  let curW = width;
  let curH = height;
  for (let level = 0; level < 4; level++) {
    mips.push(quantizeRgbaToIndices(curRgba, curW * curH, lut));
    if (level < 3) {
      const nextW = Math.max(1, curW >> 1);
      const nextH = Math.max(1, curH >> 1);
      curRgba = downsampleRgba(curRgba, curW, curH, nextW, nextH);
      curW = nextW;
      curH = nextH;
    }
  }

  const totalBytes = WAL_HEADER_BYTES + mips.reduce((sum, m) => sum + m.byteLength, 0);
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  // Header name (32-byte null-padded ASCII)
  const nameLen = Math.min(name.length, WAL_NAME_BYTES - 1);
  for (let i = 0; i < nameLen; i++) {
    out[i] = name.charCodeAt(i) & 0x7f;
  }

  view.setUint32(32, width, true);
  view.setUint32(36, height, true);

  let offset = WAL_HEADER_BYTES;
  for (let level = 0; level < 4; level++) {
    view.setUint32(40 + level * 4, offset, true);
    out.set(mips[level]!, offset);
    offset += mips[level]!.byteLength;
  }
  return out;
}

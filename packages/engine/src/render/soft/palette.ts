import { loadPcx8 } from './image.js';
import { VID_GRADES, type SoftFileSource } from './types.js';

export interface SoftPalette {
  colormap: Uint8Array;
  alphamap: Uint8Array;
  basePaletteRgb: Uint8Array;
}

export interface SoftBlendState {
  modified: boolean;
}

/**
 * Port of ref_soft/r_main.c:Draw_GetPalette.
 * Loads pics/colormap.pcx and extracts colormap (64*256), alphamap (256*256),
 * and the 768-byte base RGB palette.
 */
export function loadColormap(files: SoftFileSource): SoftPalette {
  const bytes = files.readFile('pics/colormap.pcx');
  if (!bytes) {
    throw new Error("Couldn't load pics/colormap.pcx");
  }
  const pcx = loadPcx8(bytes);
  if (!pcx) {
    throw new Error("Couldn't load pics/colormap.pcx");
  }
  const colormapSize = VID_GRADES * 256;
  const alphamapSize = 256 * 256;
  if (pcx.pixels.length < colormapSize + alphamapSize) {
    throw new Error("Couldn't load pics/colormap.pcx");
  }

  return {
    colormap: pcx.pixels.slice(0, colormapSize),
    alphamap: pcx.pixels.slice(colormapSize, colormapSize + alphamapSize),
    basePaletteRgb: pcx.palette.slice(0, 768),
  };
}

/**
 * Port of ref_soft/r_main.c:Draw_BuildGammaTable.
 */
export function buildGammaTable(gamma: number): Uint8Array {
  const table = new Uint8Array(256);
  const g = Math.fround(gamma);

  if (g === 1.0) {
    for (let i = 0; i < 256; i++) {
      table[i] = i;
    }
    return table;
  }

  for (let i = 0; i < 256; i++) {
    let inf = Math.trunc(255 * Math.pow((i + 0.5) / 255.5, g) + 0.5);
    if (inf < 0) {
      inf = 0;
    }
    if (inf > 255) {
      inf = 255;
    }
    table[i] = inf;
  }
  return table;
}

/**
 * Port of ref_soft/r_main.c:R_GammaCorrectAndSetPalette (RGB triplet form).
 */
export function gammaCorrectPalette(
  paletteRgb: Uint8Array,
  gammaTable: Uint8Array,
  outRgb: Uint8Array,
): void {
  for (let i = 0; i < 256; i++) {
    const idx = i * 3;
    outRgb[idx] = gammaTable[paletteRgb[idx]!]!;
    outRgb[idx + 1] = gammaTable[paletteRgb[idx + 1]!]!;
    outRgb[idx + 2] = gammaTable[paletteRgb[idx + 2]!]!;
  }
}

/**
 * Port of ref_soft/r_main.c:R_CalcPalette.
 * Returns true if currentPaletteRgb was updated.
 */
export function calcPalette(
  blend: readonly [number, number, number, number],
  basePaletteRgb: Uint8Array,
  gammaTable: Uint8Array,
  currentPaletteRgb: Uint8Array,
  state: SoftBlendState,
): boolean {
  let alpha = Math.fround(blend[3]);
  if (alpha <= 0) {
    if (state.modified) {
      state.modified = false;
      gammaCorrectPalette(basePaletteRgb, gammaTable, currentPaletteRgb);
      return true;
    }
    return false;
  }

  state.modified = true;
  if (alpha > 1) {
    alpha = 1;
  }

  const premult0 = Math.fround(Math.fround(Math.fround(blend[0]) * alpha) * 255);
  const premult1 = Math.fround(Math.fround(Math.fround(blend[1]) * alpha) * 255);
  const premult2 = Math.fround(Math.fround(Math.fround(blend[2]) * alpha) * 255);
  const oneMinusAlpha = Math.fround(1.0 - alpha);

  const temp = new Uint8Array(768);
  for (let i = 0; i < 256; i++) {
    const idx = i * 3;

    let v0 = Math.trunc(Math.fround(premult0 + Math.fround(oneMinusAlpha * basePaletteRgb[idx]!)));
    if (v0 > 255) {
      v0 = 255;
    }
    temp[idx] = v0 & 0xff;

    let v1 = Math.trunc(Math.fround(premult1 + Math.fround(oneMinusAlpha * basePaletteRgb[idx + 1]!)));
    if (v1 > 255) {
      v1 = 255;
    }
    temp[idx + 1] = v1 & 0xff;

    let v2 = Math.trunc(Math.fround(premult2 + Math.fround(oneMinusAlpha * basePaletteRgb[idx + 2]!)));
    if (v2 > 255) {
      v2 = 255;
    }
    temp[idx + 2] = v2 & 0xff;
  }

  gammaCorrectPalette(temp, gammaTable, currentPaletteRgb);
  return true;
}

/**
 * Converts an 8-bit indexed framebuffer into packed RGBA using a 768-byte RGB palette.
 */
export function blitIndexedToRgba(
  buffer: Uint8Array,
  paletteRgb: Uint8Array,
  outRgba?: Uint8ClampedArray,
): Uint8ClampedArray {
  const out = outRgba ?? new Uint8ClampedArray(buffer.length * 4);
  for (let i = 0; i < buffer.length; i++) {
    const p = buffer[i]! * 3;
    const o = i * 4;
    out[o] = paletteRgb[p]!;
    out[o + 1] = paletteRgb[p + 1]!;
    out[o + 2] = paletteRgb[p + 2]!;
    out[o + 3] = 255;
  }
  return out;
}

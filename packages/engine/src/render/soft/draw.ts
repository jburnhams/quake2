import type { SoftImageManager } from './image.js';
import { TRANSPARENT_COLOR, type SoftImage, type SoftVidDef } from './types.js';

/**
 * Port of ref_soft/r_draw.c:Draw_Char.
 */
export function drawChar(
  vid: SoftVidDef,
  drawChars: SoftImage | null,
  x: number,
  y: number,
  num: number,
): void {
  if (!drawChars) {
    return;
  }

  num &= 255;

  if (num === 32 || num === 32 + 128) {
    return;
  }

  if (y <= -8) {
    return;
  }

  if (y + 8 > vid.height) {
    return;
  }

  const row = num >> 4;
  const col = num & 15;
  let srcOffset = (row << 10) + (col << 3);

  let drawline: number;
  if (y < 0) {
    drawline = 8 + y;
    srcOffset -= 128 * y;
    y = 0;
  } else {
    drawline = 8;
  }

  const src = drawChars.pixels[0]!;
  const dest = vid.buffer;
  let destOffset = y * vid.rowbytes + x;

  while (drawline-- > 0) {
    let b = src[srcOffset]!;
    if (b !== TRANSPARENT_COLOR) dest[destOffset] = b;
    b = src[srcOffset + 1]!;
    if (b !== TRANSPARENT_COLOR) dest[destOffset + 1] = b;
    b = src[srcOffset + 2]!;
    if (b !== TRANSPARENT_COLOR) dest[destOffset + 2] = b;
    b = src[srcOffset + 3]!;
    if (b !== TRANSPARENT_COLOR) dest[destOffset + 3] = b;
    b = src[srcOffset + 4]!;
    if (b !== TRANSPARENT_COLOR) dest[destOffset + 4] = b;
    b = src[srcOffset + 5]!;
    if (b !== TRANSPARENT_COLOR) dest[destOffset + 5] = b;
    b = src[srcOffset + 6]!;
    if (b !== TRANSPARENT_COLOR) dest[destOffset + 6] = b;
    b = src[srcOffset + 7]!;
    if (b !== TRANSPARENT_COLOR) dest[destOffset + 7] = b;
    srcOffset += 128;
    destOffset += vid.rowbytes;
  }
}

/**
 * Port of ref_soft/r_draw.c:Draw_GetPicSize.
 */
export function drawGetPicSize(
  images: SoftImageManager,
  name: string,
): { width: number; height: number } {
  const pic = images.findPic(name);
  if (!pic) {
    return { width: -1, height: -1 };
  }
  return { width: pic.width, height: pic.height };
}

/**
 * Port of ref_soft/r_draw.c:Draw_StretchPicImplementation.
 */
export function drawStretchPicImplementation(
  vid: SoftVidDef,
  x: number,
  y: number,
  w: number,
  h: number,
  picWidth: number,
  picHeight: number,
  pixels: Uint8Array,
): void {
  if (x < 0 || x + w > vid.width || y + h > vid.height) {
    throw new Error('Draw_Pic: bad coordinates');
  }

  if (w <= 0 || h <= 0) {
    return;
  }

  let height = h;
  let skip: number;
  if (y < 0) {
    skip = -y;
    height += y;
    y = 0;
  } else {
    skip = 0;
  }

  const dest = vid.buffer;
  let destOffset = y * vid.rowbytes + x;

  for (let v = 0; v < height; v++, destOffset += vid.rowbytes) {
    const sv = Math.trunc(((skip + v) * picHeight) / h);
    const srcOffset = sv * picWidth;
    if (w === picWidth) {
      dest.set(pixels.subarray(srcOffset, srcOffset + w), destOffset);
    } else {
      let f = 0;
      const fstep = Math.trunc((picWidth * 0x10000) / w);
      for (let u = 0; u < w; u += 4) {
        dest[destOffset + u] = pixels[srcOffset + (f >> 16)]!;
        f = (f + fstep) | 0;
        if (u + 1 < w) {
          dest[destOffset + u + 1] = pixels[srcOffset + (f >> 16)]!;
          f = (f + fstep) | 0;
        }
        if (u + 2 < w) {
          dest[destOffset + u + 2] = pixels[srcOffset + (f >> 16)]!;
          f = (f + fstep) | 0;
        }
        if (u + 3 < w) {
          dest[destOffset + u + 3] = pixels[srcOffset + (f >> 16)]!;
          f = (f + fstep) | 0;
        }
      }
    }
  }
}

/**
 * Port of ref_soft/r_draw.c:Draw_StretchPic.
 */
export function drawStretchPic(
  vid: SoftVidDef,
  images: SoftImageManager,
  x: number,
  y: number,
  w: number,
  h: number,
  name: string,
): void {
  const pic = images.findPic(name);
  if (!pic) {
    return;
  }
  drawStretchPicImplementation(vid, x, y, w, h, pic.width, pic.height, pic.pixels[0]!);
}

/**
 * Port of ref_soft/r_draw.c:Draw_StretchRaw.
 */
export function drawStretchRaw(
  vid: SoftVidDef,
  x: number,
  y: number,
  w: number,
  h: number,
  cols: number,
  rows: number,
  data: Uint8Array,
): void {
  drawStretchPicImplementation(vid, x, y, w, h, cols, rows, data);
}

/**
 * Port of ref_soft/r_draw.c:Draw_Pic.
 */
export function drawPic(
  vid: SoftVidDef,
  images: SoftImageManager,
  x: number,
  y: number,
  name: string,
): void {
  const pic = images.findPic(name);
  if (!pic) {
    return;
  }

  if (x < 0 || x + pic.width > vid.width || y + pic.height > vid.height) {
    return;
  }

  let height = pic.height;
  let srcOffset = 0;
  if (y < 0) {
    height += y;
    srcOffset += pic.width * -y;
    y = 0;
  }

  const src = pic.pixels[0]!;
  const dest = vid.buffer;
  let destOffset = y * vid.rowbytes + x;

  if (!pic.transparent) {
    for (let v = 0; v < height; v++) {
      dest.set(src.subarray(srcOffset, srcOffset + pic.width), destOffset);
      destOffset += vid.rowbytes;
      srcOffset += pic.width;
    }
  } else if (pic.width & 7) {
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < pic.width; u++) {
        const tbyte = src[srcOffset + u]!;
        if (tbyte !== TRANSPARENT_COLOR) {
          dest[destOffset + u] = tbyte;
        }
      }
      destOffset += vid.rowbytes;
      srcOffset += pic.width;
    }
  } else {
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < pic.width; u += 8) {
        let tbyte = src[srcOffset + u]!;
        if (tbyte !== TRANSPARENT_COLOR) dest[destOffset + u] = tbyte;
        tbyte = src[srcOffset + u + 1]!;
        if (tbyte !== TRANSPARENT_COLOR) dest[destOffset + u + 1] = tbyte;
        tbyte = src[srcOffset + u + 2]!;
        if (tbyte !== TRANSPARENT_COLOR) dest[destOffset + u + 2] = tbyte;
        tbyte = src[srcOffset + u + 3]!;
        if (tbyte !== TRANSPARENT_COLOR) dest[destOffset + u + 3] = tbyte;
        tbyte = src[srcOffset + u + 4]!;
        if (tbyte !== TRANSPARENT_COLOR) dest[destOffset + u + 4] = tbyte;
        tbyte = src[srcOffset + u + 5]!;
        if (tbyte !== TRANSPARENT_COLOR) dest[destOffset + u + 5] = tbyte;
        tbyte = src[srcOffset + u + 6]!;
        if (tbyte !== TRANSPARENT_COLOR) dest[destOffset + u + 6] = tbyte;
        tbyte = src[srcOffset + u + 7]!;
        if (tbyte !== TRANSPARENT_COLOR) dest[destOffset + u + 7] = tbyte;
      }
      destOffset += vid.rowbytes;
      srcOffset += pic.width;
    }
  }
}

/**
 * Port of ref_soft/r_draw.c:Draw_TileClear.
 * Repeats a 64x64 tile graphic to fill the specified rectangle.
 */
export function drawTileClear(
  vid: SoftVidDef,
  images: SoftImageManager,
  x: number,
  y: number,
  w: number,
  h: number,
  name: string,
): void {
  if (x < 0) {
    w += x;
    x = 0;
  }
  if (y < 0) {
    h += y;
    y = 0;
  }
  if (x + w > vid.width) {
    w = vid.width - x;
  }
  if (y + h > vid.height) {
    h = vid.height - y;
  }
  if (w <= 0 || h <= 0) {
    return;
  }

  const pic = images.findPic(name);
  if (!pic) {
    return;
  }

  const x2 = x + w;
  const src = pic.pixels[0]!;
  const dest = vid.buffer;
  let destOffset = y * vid.rowbytes;

  for (let i = 0; i < h; i++, destOffset += vid.rowbytes) {
    const srcOffset = pic.width * ((i + y) & 63);
    for (let j = x; j < x2; j++) {
      dest[destOffset + j] = src[srcOffset + (j & 63)]!;
    }
  }
}

/**
 * Port of ref_soft/r_draw.c:Draw_Fill.
 */
export function drawFill(
  vid: SoftVidDef,
  x: number,
  y: number,
  w: number,
  h: number,
  c: number,
): void {
  if (x + w > vid.width) {
    w = vid.width - x;
  }
  if (y + h > vid.height) {
    h = vid.height - y;
  }
  if (x < 0) {
    w += x;
    x = 0;
  }
  if (y < 0) {
    h += y;
    y = 0;
  }
  if (w < 0 || h < 0) {
    return;
  }

  const color = c & 0xff;
  const dest = vid.buffer;
  let destOffset = y * vid.rowbytes + x;
  for (let v = 0; v < h; v++, destOffset += vid.rowbytes) {
    for (let u = 0; u < w; u++) {
      dest[destOffset + u] = color;
    }
  }
}

/**
 * Port of ref_soft/r_draw.c:Draw_FadeScreen.
 */
export function drawFadeScreen(vid: SoftVidDef): void {
  const dest = vid.buffer;
  for (let y = 0; y < vid.height; y++) {
    const rowOffset = vid.rowbytes * y;
    const t = (y & 1) << 1;
    for (let x = 0; x < vid.width; x++) {
      if ((x & 3) !== t) {
        dest[rowOffset + x] = 0;
      }
    }
  }
}

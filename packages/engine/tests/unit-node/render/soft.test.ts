import { describe, expect, it } from 'vitest';
import { getBlocklights, rAddDynamicLights } from '../../../src/render/soft/light.js';
import { cFloatToInt32 } from '../../../src/render/soft/math.js';
import { dDrawZSpans } from '../../../src/render/soft/scan.js';
import { rDrawSurface } from '../../../src/render/soft/surf.js';
import type { SoftSurface } from '../../../src/render/soft/model.js';
import { RDF_NOWORLDMODEL, RF_TRANSLUCENT, SoftState } from '../../../src/render/soft/state.js';
import {
  MAXHEIGHT,
  MAXWIDTH,
  MAX_RIMAGES,
  SoftImageManager,
  SoftRenderer,
  TRANSPARENT_COLOR,
  VID_GRADES,
  VID_MODES,
  blitIndexedToRgba,
  buildGammaTable,
  calcPalette,
  calcSoftFovY,
  createNoTextureMip,
  drawChar,
  drawFadeScreen,
  drawFill,
  drawGetPicSize,
  drawPic,
  drawStretchPic,
  drawStretchPicImplementation,
  drawStretchRaw,
  drawTileClear,
  gammaCorrectPalette,
  getVidModeInfo,
  loadColormap,
  loadPcx8,
  loadWal8,
  type SoftFileSource,
  type SoftVidDef,
} from '../../../src/render/soft/index.js';

function encodePcx8(
  width: number,
  height: number,
  pixels: Uint8Array,
  palette: Uint8Array,
): Uint8Array {
  const out: number[] = new Array(128).fill(0);
  out[0] = 0x0a; // manufacturer
  out[1] = 5; // version
  out[2] = 1; // encoding
  out[3] = 8; // bits_per_pixel
  const view = new DataView(new ArrayBuffer(128));
  view.setUint16(4, 0, true); // xmin
  view.setUint16(6, 0, true); // ymin
  view.setUint16(8, width - 1, true); // xmax
  view.setUint16(10, height - 1, true); // ymax
  view.setUint16(12, width, true); // hres
  view.setUint16(14, height, true); // vres
  view.setUint16(66, width, true); // bytes_per_line
  view.setUint16(68, 2, true); // palette_type
  for (let i = 4; i < 70; i++) {
    out[i] = new Uint8Array(view.buffer)[i]!;
  }
  out[65] = 1; // color_planes

  for (let y = 0; y < height; y++) {
    let x = 0;
    while (x < width) {
      const value = pixels[y * width + x]!;
      let run = 1;
      while (x + run < width && run < 63 && pixels[y * width + x + run] === value) {
        run++;
      }
      if (run > 1 || (value & 0xc0) === 0xc0) {
        out.push(0xc0 | run, value);
      } else {
        out.push(value);
      }
      x += run;
    }
  }

  out.push(0x0c); // palette marker
  for (let i = 0; i < 768; i++) {
    out.push(palette[i] ?? 0);
  }
  return Uint8Array.from(out);
}

function makeTestPalette(): Uint8Array {
  const pal = new Uint8Array(768);
  for (let i = 0; i < 256; i++) {
    pal[i * 3] = i;
    pal[i * 3 + 1] = (i * 2) & 255;
    pal[i * 3 + 2] = 255 - i;
  }
  return pal;
}

function makeColormapPcx(palette = makeTestPalette()): Uint8Array {
  const width = 256;
  const height = 320;
  const pixels = new Uint8Array(width * height);
  for (let row = 0; row < VID_GRADES; row++) {
    for (let col = 0; col < 256; col++) {
      pixels[row * 256 + col] = (col + row) & 255;
    }
  }
  for (let i = 0; i < 256 * 256; i++) {
    pixels[VID_GRADES * 256 + i] = (i ^ (i >> 8)) & 255;
  }
  return encodePcx8(width, height, pixels, palette);
}

function makeConcharsPcx(palette = makeTestPalette()): Uint8Array {
  const pixels = new Uint8Array(128 * 128);
  pixels.fill(TRANSPARENT_COLOR);
  // Paint glyph 'A' (65 = row 4, col 1) with an 8x8 recognizable pattern
  const row = 65 >> 4;
  const col = 65 & 15;
  for (let py = 0; py < 8; py++) {
    for (let px = 0; px < 8; px++) {
      if ((px + py) % 2 === 0) {
        pixels[(row << 10) + (col << 3) + py * 128 + px] = 10 + py * 8 + px;
      }
    }
  }
  // Paint space (32) and high-bit space (160) with opaque pixels to prove Draw_Char skips them
  for (const ch of [32, 160]) {
    const r = ch >> 4;
    const c = ch & 15;
    for (let py = 0; py < 8; py++) {
      for (let px = 0; px < 8; px++) {
        pixels[(r << 10) + (c << 3) + py * 128 + px] = 99;
      }
    }
  }
  return encodePcx8(128, 128, pixels, palette);
}

function makeBacktilePcx(palette = makeTestPalette()): Uint8Array {
  const pixels = new Uint8Array(64 * 64);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      pixels[y * 64 + x] = (x + y * 3) & 255;
    }
  }
  return encodePcx8(64, 64, pixels, palette);
}

function makeWal16(): Uint8Array {
  const headerSize = 100;
  const mip0 = 16 * 16;
  const mip1 = 8 * 8;
  const mip2 = 4 * 4;
  const mip3 = 2 * 2;
  const total = headerSize + mip0 + mip1 + mip2 + mip3;
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  view.setUint32(32, 16, true); // width
  view.setUint32(36, 16, true); // height
  view.setUint32(40, headerSize, true); // offsets[0]
  view.setUint32(44, headerSize + mip0, true);
  view.setUint32(48, headerSize + mip0 + mip1, true);
  view.setUint32(52, headerSize + mip0 + mip1 + mip2, true);
  for (let i = 0; i < mip0; i++) buf[headerSize + i] = i & 255;
  for (let i = 0; i < mip1; i++) buf[headerSize + mip0 + i] = (i + 1) & 255;
  for (let i = 0; i < mip2; i++) buf[headerSize + mip0 + mip1 + i] = (i + 2) & 255;
  for (let i = 0; i < mip3; i++) buf[headerSize + mip0 + mip1 + mip2 + i] = (i + 3) & 255;
  return buf;
}

function makeFileSource(entries: Record<string, Uint8Array>): SoftFileSource {
  return {
    readFile(path: string): Uint8Array | null {
      return entries[path] ?? null;
    },
  };
}

function makeVid(width = 32, height = 24): SoftVidDef {
  return {
    width,
    height,
    rowbytes: width,
    buffer: new Uint8Array(width * height),
    colormap: new Uint8Array(VID_GRADES * 256),
    alphamap: new Uint8Array(256 * 256),
  };
}

describe('VID_MODES', () => {
  it('exposes the 10 exact vid_null.c modes', () => {
    expect(VID_MODES).toHaveLength(10);
    expect(getVidModeInfo(0)).toEqual({ description: 'Mode 0: 320x240', width: 320, height: 240, mode: 0 });
    expect(getVidModeInfo(3)).toEqual({ description: 'Mode 3: 640x480', width: 640, height: 480, mode: 3 });
    expect(getVidModeInfo(9)).toEqual({ description: 'Mode 9: 1600x1200', width: 1600, height: 1200, mode: 9 });
    expect(getVidModeInfo(-1)).toBeNull();
    expect(getVidModeInfo(10)).toBeNull();
  });
});

describe('image loading', () => {
  it('decodes RLE 8-bit PCX pixels and trailing palette', () => {
    const pal = makeTestPalette();
    const pixels = Uint8Array.from([
      0, 0, 0, 192, 200, 255,
      1, 2, 3, 3, 3, 4,
    ]);
    const encoded = encodePcx8(6, 2, pixels, pal);
    const decoded = loadPcx8(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.width).toBe(6);
    expect(decoded!.height).toBe(2);
    expect(decoded!.pixels).toEqual(pixels);
    expect(decoded!.palette).toEqual(pal);
  });

  it('rejects malformed or out-of-range PCX buffers', () => {
    expect(loadPcx8(new Uint8Array(10))).toBeNull();
    expect(loadPcx8(new Uint8Array(500))).toBeNull();

    const pal = makeTestPalette();
    const badMagic = encodePcx8(2, 2, new Uint8Array(4), pal);
    badMagic[0] = 0x0b;
    expect(loadPcx8(badMagic)).toBeNull();

    const badDim = encodePcx8(2, 2, new Uint8Array(4), pal);
    const view = new DataView(badDim.buffer);
    view.setUint16(8, 640, true); // xmax >= 640
    expect(loadPcx8(badDim)).toBeNull();

    const badMax = encodePcx8(2, 2, new Uint8Array(4), pal);
    new DataView(badMax.buffer).setUint16(10, 0xffff, true); // would be negative as signed short
    expect(loadPcx8(badMax)).toBeNull();

    const shortForHeaderAndPalette = encodePcx8(4, 4, new Uint8Array(16).fill(1), pal).slice(0, 768);
    expect(loadPcx8(shortForHeaderAndPalette)).toBeNull();

    const truncatedRle = new Uint8Array(128 + 768);
    truncatedRle[0] = 0x0a;
    truncatedRle[1] = 5;
    truncatedRle[2] = 1;
    truncatedRle[3] = 8;
    const tView = new DataView(truncatedRle.buffer);
    tView.setUint16(8, 39, true); // width = 40
    tView.setUint16(10, 39, true); // height = 40 (1600 pixels > 768 bytes left)
    expect(loadPcx8(truncatedRle)).toBeNull();
  });

  it('decodes 4 contiguous WAL mip levels', () => {
    const walBytes = makeWal16();
    const wal = loadWal8(walBytes);
    expect(wal).not.toBeNull();
    expect(wal!.width).toBe(16);
    expect(wal!.height).toBe(16);
    expect(wal!.pixels).toHaveLength(4);
    expect(wal!.pixels[0]!.length).toBe(256);
    expect(wal!.pixels[1]!.length).toBe(64);
    expect(wal!.pixels[2]!.length).toBe(16);
    expect(wal!.pixels[3]!.length).toBe(4);
    expect(wal!.pixels[0]![17]).toBe(17);
    expect(wal!.pixels[1]![5]).toBe(6);
    expect(wal!.pixels[2]![5]).toBe(7);
    expect(wal!.pixels[3]![3]).toBe(6);

    expect(loadWal8(new Uint8Array(20))).toBeNull();
    expect(loadWal8(walBytes.slice(0, 150))).toBeNull();
  });

  it('creates r_notexture_mip matching r_main.c R_InitTextures', () => {
    const notex = createNoTextureMip();
    expect(notex.width).toBe(16);
    expect(notex.height).toBe(16);
    expect(notex.pixels.map((p) => p.length)).toEqual([256, 64, 16, 4]);
    expect(notex.pixels[0]![0]).toBe(0xff); // (0,0)
    expect(notex.pixels[0]![8]).toBe(0); // (8,0)
    expect(notex.pixels[0]![8 * 16]).toBe(0); // (0,8)
    expect(notex.pixels[0]![8 * 16 + 8]).toBe(0xff); // (8,8)
    expect(Array.from(notex.pixels[3]!)).toEqual([0xff, 0, 0, 0xff]);
  });

  it('caches, tracks transparency, returns noTextureMip for missing WAL, and frees unused non-pics', () => {
    const pal = makeTestPalette();
    const opaque = encodePcx8(4, 2, Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), pal);
    const trans = encodePcx8(4, 2, Uint8Array.from([1, 255, 3, 4, 5, 6, 7, 8]), pal);
    const wal = makeWal16();
    const files = makeFileSource({
      'pics/opaque.pcx': opaque,
      'pics/trans.pcx': trans,
      'textures/e1u1/wall.wal': wal,
      'models/test/skin.pcx': opaque,
      'env/skyrt.tga': new Uint8Array(64),
    });
    const mgr = new SoftImageManager(files);

    expect(mgr.findImage('a.pc', 'pic')).toBeNull();
    expect(mgr.findImage('env/skyrt.tga', 'sky')).toBeNull();
    expect(mgr.findImage('env/skyrt.bmp', 'sky')).toBeNull();

    const p1 = mgr.findPic('opaque');
    const p2 = mgr.findPic('/pics/opaque.pcx');
    expect(p1).not.toBeNull();
    expect(p1).toBe(p2);
    expect(p1!.transparent).toBe(false);

    const pt = mgr.findPic('trans');
    expect(pt!.transparent).toBe(true);

    const foundWal = mgr.findImage('textures/e1u1/wall.wal', 'wall');
    expect(foundWal!.width).toBe(16);
    expect(foundWal!.pixels).toHaveLength(4);

    const missingWal = mgr.findImage('textures/missing.wal', 'wall');
    expect(missingWal).toBe(mgr.noTextureMip);

    const skin = mgr.registerSkin('models/test/skin.pcx');
    expect(skin).not.toBeNull();
    expect(skin!.type).toBe('skin');

    // Advance registration sequence, touch only wal, then free unused
    mgr.registrationSequence = 2;
    expect(mgr.findImage('textures/e1u1/wall.wal', 'wall')).toBe(foundWal);
    mgr.freeUnusedImages();

    // pics remain, touched wal remains, unused skin is freed
    expect(mgr.images.includes(p1)).toBe(true);
    expect(mgr.images.includes(foundWal)).toBe(true);
    expect(mgr.images.includes(skin)).toBe(false);

    mgr.shutdownImages();
    expect(mgr.images.every((img) => img === null)).toBe(true);
    expect(MAX_RIMAGES).toBe(1024);
  });
});

describe('palette and gamma', () => {
  it('loads colormap, alphamap, and base RGB palette', () => {
    const pal = makeTestPalette();
    const loaded = loadColormap(makeFileSource({ 'pics/colormap.pcx': makeColormapPcx(pal) }));
    expect(loaded.colormap.length).toBe(VID_GRADES * 256);
    expect(loaded.alphamap.length).toBe(256 * 256);
    expect(loaded.basePaletteRgb).toEqual(pal);
    expect(loaded.colormap[3 * 256 + 10]).toBe(13);
    expect(() => loadColormap(makeFileSource({}))).toThrow(/colormap\.pcx/);
  });

  it('builds gamma tables matching Draw_BuildGammaTable', () => {
    const linear = buildGammaTable(1.0);
    for (let i = 0; i < 256; i++) {
      expect(linear[i]).toBe(i);
    }

    const g = Math.fround(0.75);
    const brighter = buildGammaTable(g);
    expect(brighter[0]).toBe(Math.trunc(255 * Math.pow(0.5 / 255.5, g) + 0.5));
    expect(brighter[128]).toBe(Math.trunc(255 * Math.pow(128.5 / 255.5, g) + 0.5));
    expect(brighter[255]).toBe(255);
  });

  it('blends and resets palette matching R_CalcPalette', () => {
    const base = makeTestPalette();
    const gamma = buildGammaTable(1.0);
    const current = new Uint8Array(768);
    const state = { modified: false };

    gammaCorrectPalette(base, gamma, current);
    // alpha <= 0 when not modified => returns false
    expect(calcPalette([1, 0, 0, 0], base, gamma, current, state)).toBe(false);
    expect(state.modified).toBe(false);

    // apply red blend with alpha 0.5
    expect(calcPalette([1, 0, 0, 0.5], base, gamma, current, state)).toBe(true);
    expect(state.modified).toBe(true);
    expect(current[0]).toBe(Math.trunc(Math.fround(Math.fround(0.5 * 255) + Math.fround(0.5 * base[0]!))));
    expect(current[1]).toBe(Math.trunc(Math.fround(0.5 * base[1]!)));

    // alpha > 1 clamps to 1
    expect(calcPalette([0, 1, 0, 2.5], base, gamma, current, state)).toBe(true);
    expect(current[3]).toBe(0);
    expect(current[4]).toBe(255);
    expect(current[5]).toBe(0);

    // reset back to base palette when alpha <= 0 and modified was true
    expect(calcPalette([0, 0, 0, 0], base, gamma, current, state)).toBe(true);
    expect(state.modified).toBe(false);
    expect(current).toEqual(base);
    expect(calcPalette([0, 0, 0, 0], base, gamma, current, state)).toBe(false);
  });

  it('blits indexed pixels to RGBA with alpha 255', () => {
    const pal = makeTestPalette();
    const rgba = blitIndexedToRgba(Uint8Array.from([0, 10]), pal);
    expect(Array.from(rgba)).toEqual([0, 0, 255, 255, 10, 20, 245, 255]);
  });
});

describe('2D draw primitives (r_draw.c)', () => {
  it('drawChar skips spaces 32/160, respects transparency, and clips top/bottom', () => {
    const pal = makeTestPalette();
    const mgr = new SoftImageManager(makeFileSource({ 'pics/conchars.pcx': makeConcharsPcx(pal) }));
    const conchars = mgr.findPic('conchars');
    const vid = makeVid(16, 16);
    vid.buffer.fill(7);

    drawChar(vid, conchars, 0, 0, 32);
    drawChar(vid, conchars, 0, 0, 160);
    expect(vid.buffer.every((b) => b === 7)).toBe(true);

    // Totally off top or past bottom
    drawChar(vid, conchars, 0, -8, 65);
    drawChar(vid, conchars, 0, 9, 65);
    expect(vid.buffer.every((b) => b === 7)).toBe(true);

    // Draw 'A' at (2, 4)
    drawChar(vid, conchars, 2, 4, 65);
    expect(vid.buffer[4 * 16 + 2]).toBe(10); // (0,0) opaque
    expect(vid.buffer[4 * 16 + 3]).toBe(7); // (1,0) transparent

    // Clipped top: y = -2 draws rows 2..7 of glyph into screen rows 0..5
    vid.buffer.fill(7);
    drawChar(vid, conchars, 0, -2, 65);
    expect(vid.buffer[0]).toBe(10 + 2 * 8); // (0,2)
    expect(vid.buffer[1]).toBe(7); // (1,2) transparent
  });

  it('drawPic handles opaque, transparent (odd & multiple-of-8 widths), y-clip, and bounds', () => {
    const pal = makeTestPalette();
    const opaque = encodePcx8(4, 3, Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), pal);
    const transOdd = encodePcx8(3, 2, Uint8Array.from([10, 255, 12, 255, 14, 15]), pal);
    const trans8 = encodePcx8(
      8,
      1,
      Uint8Array.from([20, 255, 22, 255, 24, 25, 26, 255]),
      pal,
    );
    const mgr = new SoftImageManager(
      makeFileSource({
        'pics/opaque.pcx': opaque,
        'pics/transOdd.pcx': transOdd,
        'pics/trans8.pcx': trans8,
      }),
    );
    const vid = makeVid(16, 12);
    vid.buffer.fill(9);

    expect(drawGetPicSize(mgr, 'missing')).toEqual({ width: -1, height: -1 });
    expect(drawGetPicSize(mgr, 'opaque')).toEqual({ width: 4, height: 3 });

    // Out-of-bounds rejected silently
    drawPic(vid, mgr, -1, 0, 'opaque');
    drawPic(vid, mgr, 13, 0, 'opaque');
    drawPic(vid, mgr, 0, 10, 'opaque');
    expect(vid.buffer.every((b) => b === 9)).toBe(true);

    // Top-clipped opaque
    drawPic(vid, mgr, 2, -1, 'opaque');
    expect(Array.from(vid.buffer.subarray(2, 6))).toEqual([5, 6, 7, 8]);
    expect(Array.from(vid.buffer.subarray(16 + 2, 16 + 6))).toEqual([9, 10, 11, 12]);

    // Transparent odd width
    vid.buffer.fill(9);
    drawPic(vid, mgr, 1, 2, 'transOdd');
    expect(Array.from(vid.buffer.subarray(2 * 16 + 1, 2 * 16 + 4))).toEqual([10, 9, 12]);
    expect(Array.from(vid.buffer.subarray(3 * 16 + 1, 3 * 16 + 4))).toEqual([9, 14, 15]);

    // Transparent multiple-of-8 width
    vid.buffer.fill(9);
    drawPic(vid, mgr, 4, 5, 'trans8');
    expect(Array.from(vid.buffer.subarray(5 * 16 + 4, 5 * 16 + 12))).toEqual([
      20, 9, 22, 9, 24, 25, 26, 9,
    ]);
  });

  it('drawStretchPic / drawStretchRaw handles same-width, upscale, downscale, odd width, clipping, and bad coords', () => {
    const pal = makeTestPalette();
    const src = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]); // 4x2
    const mgr = new SoftImageManager(makeFileSource({ 'pics/s.pcx': encodePcx8(4, 2, src, pal) }));
    const vid = makeVid(16, 12);

    // Same width copy + vertical stretch
    drawStretchPic(vid, mgr, 0, 0, 4, 4, 's');
    expect(Array.from(vid.buffer.subarray(0, 4))).toEqual([1, 2, 3, 4]);
    expect(Array.from(vid.buffer.subarray(16, 20))).toEqual([1, 2, 3, 4]);
    expect(Array.from(vid.buffer.subarray(32, 36))).toEqual([5, 6, 7, 8]);
    expect(Array.from(vid.buffer.subarray(48, 52))).toEqual([5, 6, 7, 8]);

    // Upscale 4x2 -> 8x4
    vid.buffer.fill(0);
    drawStretchRaw(vid, 0, 0, 8, 4, 4, 2, src);
    expect(Array.from(vid.buffer.subarray(0, 8))).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(Array.from(vid.buffer.subarray(2 * 16, 2 * 16 + 8))).toEqual([5, 5, 6, 6, 7, 7, 8, 8]);

    // Downscale 4x2 -> 2x1
    vid.buffer.fill(0);
    drawStretchRaw(vid, 1, 1, 2, 1, 4, 2, src);
    expect(Array.from(vid.buffer.subarray(16 + 1, 16 + 3))).toEqual([1, 3]);

    // Top-clipped stretch
    vid.buffer.fill(0);
    drawStretchPicImplementation(vid, 0, -2, 4, 4, 4, 2, src);
    expect(Array.from(vid.buffer.subarray(0, 4))).toEqual([5, 6, 7, 8]);

    // Bad coordinates throw
    expect(() => drawStretchRaw(vid, -1, 0, 4, 2, 4, 2, src)).toThrow(/bad coordinates/);
    expect(() => drawStretchRaw(vid, 13, 0, 4, 2, 4, 2, src)).toThrow(/bad coordinates/);
    expect(() => drawStretchRaw(vid, 0, 11, 4, 2, 4, 2, src)).toThrow(/bad coordinates/);
  });

  it('drawTileClear clips and wraps with & 63', () => {
    const pal = makeTestPalette();
    const mgr = new SoftImageManager(makeFileSource({ 'pics/backtile.pcx': makeBacktilePcx(pal) }));
    const vid = makeVid(10, 8);
    drawTileClear(vid, mgr, -2, -1, 8, 5, 'backtile');
    // Visible region is x=[0,6), y=[0,4)
    expect(vid.buffer[0]).toBe(0);
    expect(vid.buffer[5]).toBe(5);
    expect(vid.buffer[3 * 10 + 4]).toBe((4 + 3 * 3) & 255);
    expect(vid.buffer[4 * 10]).toBe(0);
    expect(vid.buffer[6]).toBe(0);
  });

  it('drawFill clips in exact r_draw.c order and masks color to 8 bits', () => {
    const vid = makeVid(10, 8);
    drawFill(vid, -2, -1, 5, 4, 0x123);
    // Visible region x=[0,3), y=[0,3) filled with 0x23
    expect(vid.buffer[0]).toBe(0x23);
    expect(vid.buffer[2 * 10 + 2]).toBe(0x23);
    expect(vid.buffer[3]).toBe(0);
    expect(vid.buffer[3 * 10]).toBe(0);

    // Clip right/bottom
    vid.buffer.fill(0);
    drawFill(vid, 8, 6, 10, 10, 42);
    expect(vid.buffer[6 * 10 + 8]).toBe(42);
    expect(vid.buffer[7 * 10 + 9]).toBe(42);
    expect(vid.buffer[6 * 10 + 7]).toBe(0);
  });

  it('drawFadeScreen clears pixels where (x & 3) !== ((y & 1) << 1)', () => {
    const vid = makeVid(8, 4);
    vid.buffer.fill(55);
    drawFadeScreen(vid);
    for (let y = 0; y < 4; y++) {
      const t = (y & 1) << 1;
      for (let x = 0; x < 8; x++) {
        expect(vid.buffer[y * 8 + x]).toBe((x & 3) === t ? 55 : 0);
      }
    }
  });
});

describe('SoftRenderer', () => {
  it('initializes, executes draw commands, adjusts gamma/blend/cinematic palette, and blits RGBA', () => {
    const pal = makeTestPalette();
    const files = makeFileSource({
      'pics/colormap.pcx': makeColormapPcx(pal),
      'pics/conchars.pcx': makeConcharsPcx(pal),
      'pics/backtile.pcx': makeBacktilePcx(pal),
      'pics/box.pcx': encodePcx8(2, 2, Uint8Array.from([1, 2, 3, 4]), pal),
    });

    const renderer = new SoftRenderer(files, { mode: 0, gamma: 1.0 });
    expect(renderer.width).toBe(320);
    expect(renderer.height).toBe(240);
    expect(renderer.currentPaletteRgb).toEqual(pal);

    renderer.executeDrawCmds([
      ['fill', 0, 0, 10, 10, 5],
      ['pic', 2, 2, 'box'],
      ['stretch', 10, 0, 4, 4, 'box'],
      ['char', 20, 0, 65],
      ['tile', 0, 20, 4, 4, 'backtile'],
      ['fade'],
    ]);
    // On y=0, t=0, so x=0 survives fade and x=1 is zeroed
    expect(renderer.buffer[0]).toBe(5);
    expect(renderer.buffer[1]).toBe(0);
    // On y=2, t=0, x=2 zeroed; on y=2, t=0, x=4 zeroed; on y=3, t=2, x=2 survives
    expect(renderer.buffer[3 * 320 + 2]).toBe(3);

    expect(renderer.calcPalette([1, 0, 0, 0.5])).toBe(true);
    expect(renderer.currentPaletteRgb[0]).not.toBe(pal[0]);
    expect(renderer.calcPalette([0, 0, 0, 0])).toBe(true);
    expect(renderer.currentPaletteRgb).toEqual(pal);

    const cinPal = new Uint8Array(768);
    cinPal.fill(123);
    renderer.cinematicSetPalette(cinPal);
    expect(renderer.buffer.every((b) => b === 0)).toBe(true);
    expect(renderer.currentPaletteRgb).toEqual(cinPal);

    renderer.cinematicSetPalette(null);
    expect(renderer.currentPaletteRgb).toEqual(pal);

    const rgba = renderer.blitRgba();
    expect(rgba.length).toBe(320 * 240 * 4);
    expect(Array.from(rgba.subarray(0, 4))).toEqual([0, 0, 255, 255]);

    renderer.setMode(1);
    expect(renderer.width).toBe(400);
    expect(renderer.height).toBe(300);
    renderer.setGamma(0.5);
    expect(renderer.gammaTable[128]).toBe(buildGammaTable(0.5)[128]);
    expect(() => renderer.setMode(99)).toThrow();
  });

  it('supports arbitrary widescreen setSize, clamping, and calcSoftFovY', () => {
    const pal = makeTestPalette();
    const files = makeFileSource({
      'pics/colormap.pcx': makeColormapPcx(pal),
    });
    const renderer = new SoftRenderer(files, { mode: 0, gamma: 1.0 });

    renderer.setSize(640, 360);
    expect(renderer.width).toBe(640);
    expect(renderer.height).toBe(360);
    expect(renderer.buffer.length).toBe(640 * 360);
    expect(renderer.zbuffer.length).toBe(640 * 360);
    expect(renderer.blitRgba().length).toBe(640 * 360 * 4);

    renderer.setSize(0, -10);
    expect(renderer.width).toBe(1);
    expect(renderer.height).toBe(1);

    renderer.setSize(MAXWIDTH + 500, MAXHEIGHT + 500);
    expect(renderer.width).toBe(MAXWIDTH);
    expect(renderer.height).toBe(MAXHEIGHT);

    expect(calcSoftFovY(90, 320, 240)).toBeCloseTo(73.739795, 5);
    expect(calcSoftFovY(90, 640, 360)).toBeCloseTo(58.715507, 4);
    expect(calcSoftFovY(0, 320, 240)).toBeCloseTo(73.739795, 5);
  });

  it('matches C unsigned += float promotion in rAddDynamicLights', () => {
    const files = makeFileSource({});
    const state = new SoftState(files, new SoftImageManager(files), makeVid());
    const blocklights = getBlocklights(state);
    blocklights[0] = 60000;

    const surf: SoftSurface = {
      visframe: 0,
      dlightframe: 0,
      dlightbits: 1,
      plane: { normal: [0, 0, 1], dist: 0, type: 2, signbits: 0 },
      flags: 0,
      firstedge: 0,
      numedges: 0,
      cachespots: [null, null, null, null],
      texturemins: [0, 0],
      extents: [0, 0],
      texinfo: {
        vecs: [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
        ],
        mipadjust: 0,
        image: null,
        flags: 0,
        numframes: 0,
        next: null,
      },
      styles: new Uint8Array([0, 255, 255, 255]),
      samples: null,
      nextalphasurface: null,
    };

    const intensity = Math.fround(32 + 1023 / 262144);
    const delta = Math.fround(intensity * 256);
    expect(60000 + Math.trunc(delta)).toBe(68192);
    expect(Math.trunc(Math.fround(Math.fround(60000) + delta))).toBe(68193);

    state.r_drawsurf.surf = surf;
    state.r_newrefdef.dlights = [{ origin: [0, 0, 0], color: [1, 1, 1], intensity }];
    rAddDynamicLights(state);
    expect(blocklights[0]).toBe(68193);

    // Negative light branch: float32 subtraction rounding and < minlight clamp.
    blocklights[0] = 68193;
    state.r_newrefdef.dlights = [{ origin: [0, 0, 0], color: [1, 1, 1], intensity: -intensity }];
    rAddDynamicLights(state);
    expect(blocklights[0]).toBe(60000);

    blocklights[0] = 8833;
    state.r_newrefdef.dlights = [{ origin: [0, 0, 0], color: [1, 1, 1], intensity: -34.5 }];
    rAddDynamicLights(state);
    expect(blocklights[0]).toBe(2);
  });

  it('matches x86 cvttss2si overflow semantics in cFloatToInt32', () => {
    expect(cFloatToInt32(0)).toBe(0);
    expect(cFloatToInt32(123.9)).toBe(123);
    expect(cFloatToInt32(-123.9)).toBe(-123);
    expect(cFloatToInt32(2147483520)).toBe(2147483520);
    expect(cFloatToInt32(2147483648)).toBe(-2147483648);
    expect(cFloatToInt32(10397886464)).toBe(-2147483648);
    expect(cFloatToInt32(-2147483648)).toBe(-2147483648);
    expect(cFloatToInt32(-2147483649)).toBe(-2147483648);
    expect(cFloatToInt32(Number.NaN)).toBe(-2147483648);
    expect(cFloatToInt32(Number.POSITIVE_INFINITY)).toBe(-2147483648);
    expect(cFloatToInt32(Number.NEGATIVE_INFINITY)).toBe(-2147483648);
  });

  it('matches ref_soft/r_scan.c:575 signed shift in dDrawZSpans packing', () => {
    const files = makeFileSource({});
    const state = new SoftState(files, new SoftImageManager(files), makeVid());
    const zbuf = new Int16Array(16);
    state.d_pzbuffer = zbuf;
    state.zspantable = [0];

    // Overflowing zi -> cvttss2si returns -2147483648 (0x80000000).
    // Signed `izi >> 16` yields 0xFFFF8000, so `ltemp |= izi & 0xFFFF0000`
    // leaves the second sample in the even-aligned pair as -1 (0xFFFF).
    state.d_ziorigin = 1e10;
    state.d_zistepu = 0;
    state.d_zistepv = 0;
    dDrawZSpans(state, { u: 0, v: 0, count: 2, pnext: null });
    expect(zbuf[0]).toBe(-32768);
    expect(zbuf[1]).toBe(-1);

    // Normal positive zi pair.
    zbuf.fill(0);
    state.d_ziorigin = 0.25;
    state.d_zistepu = 0.0625;
    state.d_zistepv = 0;
    dDrawZSpans(state, { u: 0, v: 0, count: 2, pnext: null });
    expect(zbuf[0]).toBe(8192);
    expect(zbuf[1]).toBe(10240);
  });

  it('loads odd-dimension WAL files matching ref_soft R_LoadWal', () => {
    const makeWal = (w: number, h: number) => {
      const m0 = w * h;
      const m1 = (w >> 1) * (h >> 1);
      const m2 = (w >> 2) * (h >> 2);
      const m3 = (w >> 3) * (h >> 3);
      const bytes = new Uint8Array(100 + m0 + m1 + m2 + m3);
      const view = new DataView(bytes.buffer);
      view.setUint32(32, w, true);
      view.setUint32(36, h, true);
      view.setUint32(40, 100, true);
      bytes[100] = 42;
      bytes[100 + m0 + m1 + m2 + m3 - 1] = 99;
      return bytes;
    };

    const wal73 = makeWal(73, 72);
    expect(wal73.length).toBe(7057);
    const d73 = loadWal8(wal73);
    expect(d73).not.toBeNull();
    expect(d73!.width).toBe(73);
    expect(d73!.height).toBe(72);
    expect(d73!.pixels[0]![0]).toBe(42);

    const wal125 = makeWal(125, 125);
    expect(wal125.length).toBe(20755);
    const d125 = loadWal8(wal125);
    expect(d125).not.toBeNull();
    expect(d125!.width).toBe(125);
    expect(d125!.height).toBe(125);
    expect(d125!.pixels[0]![0]).toBe(42);
  });

  it('overreads contiguous mip1 pixels on odd-dimension WAL blocks matching ref_soft R_DrawSurface', () => {
    const w = 125;
    const h = 125;
    const m0 = w * h;
    const m1 = (w >> 1) * (h >> 1);
    const m2 = (w >> 2) * (h >> 2);
    const m3 = (w >> 3) * (h >> 3);
    const bytes = new Uint8Array(100 + m0 + m1 + m2 + m3);
    const view = new DataView(bytes.buffer);
    view.setUint32(32, w, true);
    view.setUint32(36, h, true);
    view.setUint32(40, 100, true);
    bytes.fill(11, 100, 100 + m0);
    bytes.fill(77, 100 + m0, 100 + m0 + m1);
    const wal = loadWal8(bytes)!;

    const files = makeFileSource({});
    const vid = makeVid();
    vid.colormap = Uint8Array.from({ length: 256 * 64 }, (_, i) => i & 0xff);
    const state = new SoftState(files, new SoftImageManager(files), vid);
    const surfdat = new Uint8Array(16 * 128);
    state.r_drawsurf.image = {
      name: 'odd125',
      type: 'wall',
      width: w,
      height: h,
      registration_sequence: 1,
      transparent: false,
      pixels: wal.pixels,
    };
    state.r_drawsurf.surf = {
      texturemins: [0, 0],
      extents: [16, 128],
    } as SoftSurface;
    state.r_drawsurf.surfdat = surfdat;
    state.r_drawsurf.surfmip = 0;
    state.r_drawsurf.surfwidth = 16;
    state.r_drawsurf.surfheight = 128;
    state.r_drawsurf.rowbytes = 16;

    rDrawSurface(state);
    expect(surfdat[124 * 16]).toBe(11);
    expect(surfdat[125 * 16]).toBe(77);
    expect(surfdat[126 * 16]).toBe(77);
    expect(surfdat[127 * 16]).toBe(77);
  });

  it('rTextureAnimation falls back to r_worldentity frame when currententity is null', () => {
    const files = makeFileSource({});
    const vid = makeVid();
    const state = new SoftState(files, new SoftImageManager(files), vid);
    const img0 = { name: 'f0', type: 'wall' as const, width: 16, height: 16, registration_sequence: 1, transparent: false, pixels: [] };
    const img1 = { name: 'f1', type: 'wall' as const, width: 16, height: 16, registration_sequence: 1, transparent: false, pixels: [] };
    const tex1 = { image: img1, numframes: 2, next: null } as unknown as Parameters<SoftState['rTextureAnimation']>[0];
    const tex0 = { image: img0, numframes: 2, next: tex1 } as unknown as Parameters<SoftState['rTextureAnimation']>[0];
    tex1.next = tex0;

    state.currententity = null;
    state.r_worldentity.frame = 3;
    expect(state.rTextureAnimation(tex0)).toBe(img1);

    state.r_worldentity.frame = 4;
    expect(state.rTextureAnimation(tex0)).toBe(img0);
  });

  it('drawEntitiesOnList leaves currententity on the trailing entity for rTextureAnimation matching r_main.c', () => {
    const pal = makeTestPalette();
    const files = makeFileSource({
      'pics/colormap.pcx': makeColormapPcx(pal),
    });
    const renderer = new SoftRenderer(files, { mode: 0, gamma: 1.0 });

    renderer.renderFrame({
      rdflags: RDF_NOWORLDMODEL,
      entities: [
        { frame: 1, flags: RF_TRANSLUCENT },
        { frame: 2, flags: 0 },
      ],
    });

    expect(renderer.state.currententity).toBe(renderer.state.r_newrefdef.entities[1]);
    expect(renderer.state.currententity?.frame).toBe(2);

    const img0 = { name: 'f0', type: 'wall' as const, width: 16, height: 16, registration_sequence: 1, transparent: false, pixels: [] };
    const img1 = { name: 'f1', type: 'wall' as const, width: 16, height: 16, registration_sequence: 1, transparent: false, pixels: [] };
    const img2 = { name: 'f2', type: 'wall' as const, width: 16, height: 16, registration_sequence: 1, transparent: false, pixels: [] };
    const tex2 = { image: img2, numframes: 3, next: null } as unknown as Parameters<SoftState['rTextureAnimation']>[0];
    const tex1 = { image: img1, numframes: 3, next: tex2 } as unknown as Parameters<SoftState['rTextureAnimation']>[0];
    const tex0 = { image: img0, numframes: 3, next: tex1 } as unknown as Parameters<SoftState['rTextureAnimation']>[0];
    tex2.next = tex0;

    expect(renderer.state.rTextureAnimation(tex0)).toBe(img2);
  });
});

import {
  MAX_QPATH,
  MAX_RIMAGES,
  TRANSPARENT_COLOR,
  type SoftFileSource,
  type SoftImage,
  type SoftImageType,
} from './types.js';

export interface DecodedPcx8 {
  pixels: Uint8Array;
  palette: Uint8Array;
  width: number;
  height: number;
}

export interface DecodedWal8 {
  width: number;
  height: number;
  pixels: Uint8Array[];
}

/**
 * Port of ref_soft/r_image.c:LoadPCX.
 * Validates the 128-byte header, RLE-decodes 8-bit pixels, and copies the
 * trailing 768-byte RGB palette.
 */
export function loadPcx8(bytes: Uint8Array): DecodedPcx8 | null {
  if (bytes.length < 128 + 768) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const manufacturer = bytes[0]!;
  const version = bytes[1]!;
  const encoding = bytes[2]!;
  const bitsPerPixel = bytes[3]!;
  const xmax = view.getUint16(8, true);
  const ymax = view.getUint16(10, true);

  if (
    manufacturer !== 0x0a ||
    version !== 5 ||
    encoding !== 1 ||
    bitsPerPixel !== 8 ||
    xmax >= 640 ||
    ymax >= 480
  ) {
    return null;
  }

  const width = xmax + 1;
  const height = ymax + 1;
  const pixels = new Uint8Array(width * height);
  const palette = bytes.slice(bytes.length - 768);

  let rawPos = 128;
  for (let y = 0; y <= ymax; y++) {
    const rowOffset = y * width;
    for (let x = 0; x <= xmax; ) {
      if (rawPos >= bytes.length) {
        return null;
      }
      let dataByte = bytes[rawPos++]!;
      let runLength: number;
      if ((dataByte & 0xc0) === 0xc0) {
        runLength = dataByte & 0x3f;
        if (rawPos >= bytes.length) {
          return null;
        }
        dataByte = bytes[rawPos++]!;
      } else {
        runLength = 1;
      }

      while (runLength-- > 0) {
        if (x < width) {
          pixels[rowOffset + x] = dataByte;
        }
        x++;
      }
    }
  }

  if (rawPos > bytes.length) {
    return null;
  }

  return { pixels, palette, width, height };
}

/**
 * Port of ref_soft/r_image.c:R_LoadWal (raw file decode).
 * Reads little-endian width (32), height (36), offsets[0] (40) and slices
 * four contiguous mip levels starting at offsets[0].
 */
export function loadWal8(bytes: Uint8Array): DecodedWal8 | null {
  if (bytes.length < 44) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(32, true);
  const height = view.getUint32(36, true);
  const ofs = view.getUint32(40, true);

  if (width === 0 || height === 0) {
    return null;
  }

  const mip0Size = width * height;
  const size = Math.trunc((mip0Size * (256 + 64 + 16 + 4)) / 256);
  const actualMipSum =
    mip0Size +
    (width >> 1) * (height >> 1) +
    (width >> 2) * (height >> 2) +
    (width >> 3) * (height >> 3);
  if (!Number.isSafeInteger(mip0Size) || !Number.isSafeInteger(ofs + size) || ofs + actualMipSum > bytes.length) {
    return null;
  }

  // Intentional C ref_soft parity (ref_soft/r_image.c:470-476): pixels[1..3] are sliced by
  // mip0Size / 4 and / 16 while actualMipSum only validates compact retail odd-size WALs
  // (e.g. 73x72 len=7057, 125x125 len=20755) without over-reading past bytes.length.
  const mip1Size = Math.trunc(mip0Size / 4);
  const mip2Size = Math.trunc(mip0Size / 16);

  const raw = new Uint8Array(size);
  raw.set(bytes.subarray(ofs, Math.min(bytes.length, ofs + size)));
  const p0 = raw.subarray(0, mip0Size);
  const p1 = raw.subarray(mip0Size, mip0Size + mip1Size);
  const p2 = raw.subarray(mip0Size + mip1Size, mip0Size + mip1Size + mip2Size);
  const p3 = raw.subarray(mip0Size + mip1Size + mip2Size, size);

  return {
    width,
    height,
    pixels: [p0, p1, p2, p3],
  };
}

/**
 * Port of ref_soft/r_main.c:R_InitTextures (`r_notexture_mip`).
 * Creates the 16x16 4-mip checkerboard fallback texture.
 */
export function createNoTextureMip(): SoftImage {
  const totalSize = 16 * 16 + 8 * 8 + 4 * 4 + 2 * 2;
  const buffer = new Uint8Array(totalSize);
  const pixels: Uint8Array[] = [
    buffer.subarray(0, 16 * 16),
    buffer.subarray(16 * 16, 16 * 16 + 8 * 8),
    buffer.subarray(16 * 16 + 8 * 8, 16 * 16 + 8 * 8 + 4 * 4),
    buffer.subarray(16 * 16 + 8 * 8 + 4 * 4, totalSize),
  ];

  for (let m = 0; m < 4; m++) {
    const dest = pixels[m]!;
    const dim = 16 >> m;
    const half = 8 >> m;
    let idx = 0;
    for (let y = 0; y < dim; y++) {
      for (let x = 0; x < dim; x++) {
        dest[idx++] = (y < half) !== (x < half) ? 0 : 0xff;
      }
    }
  }

  return {
    name: '',
    type: 'wall',
    width: 16,
    height: 16,
    transparent: false,
    registrationSequence: 0,
    pixels,
  };
}

/**
 * Port of ref_soft/r_image.c image registry and Draw_FindPic.
 */
export class SoftImageManager {
  private readonly files: SoftFileSource;
  private readonly rImages: (SoftImage | null)[] = [];
  private numrImages = 0;

  registrationSequence = 1;
  readonly noTextureMip: SoftImage = createNoTextureMip();

  constructor(files: SoftFileSource) {
    this.files = files;
  }

  get images(): readonly (SoftImage | null)[] {
    return this.rImages;
  }

  private findFreeSlot(): number {
    for (let i = 0; i < this.numrImages; i++) {
      const image = this.rImages[i];
      if (!image || image.registrationSequence === 0) {
        return i;
      }
    }
    if (this.numrImages === MAX_RIMAGES) {
      throw new Error('MAX_RIMAGES');
    }
    const idx = this.numrImages;
    this.numrImages++;
    this.rImages[idx] = null;
    return idx;
  }

  /**
   * Port of ref_soft/r_image.c:GL_LoadPic.
   */
  loadPic(name: string, pic: Uint8Array, width: number, height: number, type: SoftImageType): SoftImage {
    if (name.length >= MAX_QPATH) {
      throw new Error(`Draw_LoadPic: "${name}" is too long`);
    }

    const slot = this.findFreeSlot();
    const count = width * height;
    const copy = new Uint8Array(count);
    let transparent = false;
    for (let i = 0; i < count; i++) {
      const b = pic[i]!;
      if (b === TRANSPARENT_COLOR) {
        transparent = true;
      }
      copy[i] = b;
    }

    const image: SoftImage = {
      name,
      type,
      width,
      height,
      transparent,
      registrationSequence: this.registrationSequence,
      pixels: [copy],
    };
    this.rImages[slot] = image;
    return image;
  }

  /**
   * Port of ref_soft/r_image.c:R_LoadWal.
   */
  private loadWal(name: string): SoftImage {
    const bytes = this.files.readFile(name);
    if (!bytes) {
      return this.noTextureMip;
    }
    const decoded = loadWal8(bytes);
    if (!decoded) {
      return this.noTextureMip;
    }

    const slot = this.findFreeSlot();
    const image: SoftImage = {
      name,
      type: 'wall',
      width: decoded.width,
      height: decoded.height,
      transparent: false,
      registrationSequence: this.registrationSequence,
      pixels: decoded.pixels,
    };
    this.rImages[slot] = image;
    return image;
  }

  /**
   * Port of ref_soft/r_image.c:R_FindImage.
   */
  findImage(name: string, type: SoftImageType): SoftImage | null {
    if (!name || name.length < 5) {
      return null;
    }

    for (let i = 0; i < this.numrImages; i++) {
      const image = this.rImages[i];
      if (image && image.registrationSequence !== 0 && image.name === name) {
        image.registrationSequence = this.registrationSequence;
        return image;
      }
    }

    const ext = name.slice(name.length - 4);
    if (ext === '.pcx') {
      const bytes = this.files.readFile(name);
      if (!bytes) {
        return null;
      }
      const decoded = loadPcx8(bytes);
      if (!decoded) {
        return null;
      }
      return this.loadPic(name, decoded.pixels, decoded.width, decoded.height, type);
    }

    if (ext === '.wal') {
      return this.loadWal(name);
    }

    if (ext === '.tga') {
      return null;
    }

    return null;
  }

  /**
   * Port of ref_soft/r_draw.c:Draw_FindPic.
   */
  findPic(name: string): SoftImage | null {
    if (!name) {
      return null;
    }
    if (name[0] !== '/' && name[0] !== '\\') {
      return this.findImage(`pics/${name}.pcx`, 'pic');
    }
    return this.findImage(name.slice(1), 'pic');
  }

  /**
   * Port of ref_soft/r_image.c:R_RegisterSkin.
   */
  registerSkin(name: string): SoftImage | null {
    return this.findImage(name, 'skin');
  }

  /**
   * Port of ref_soft/r_image.c:R_FreeUnusedImages.
   */
  freeUnusedImages(): void {
    for (let i = 0; i < this.numrImages; i++) {
      const image = this.rImages[i];
      if (!image || image.registrationSequence === 0) {
        continue;
      }
      if (image.registrationSequence === this.registrationSequence) {
        continue;
      }
      if (image.type === 'pic') {
        continue;
      }
      this.rImages[i] = null;
    }
  }

  /**
   * Port of ref_soft/r_image.c:R_ShutdownImages.
   */
  shutdownImages(): void {
    for (let i = 0; i < this.numrImages; i++) {
      this.rImages[i] = null;
    }
  }
}

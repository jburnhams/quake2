/**
 * Unified texture decoding for Quake II native formats (WAL, PCX, TGA) and modern hi-res
 * replacement formats (PNG, JPG/JPEG, WebP). Browser decoding uses `createImageBitmap` +
 * `OffscreenCanvas` (or HTML `<canvas>` fallback); Node callers can inject a custom `ImageDecoder`.
 */
import { parsePcx } from './pcx.js';
import { parseTga } from './tga.js';
import { parseWalTexture, preparePcxTexture, prepareTgaTexture, type PreparedTexture } from './texture.js';

export interface DecodedRgbaImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export type ImageDecoder = (bytes: Uint8Array, ext: string) => Promise<DecodedRgbaImage | null>;

const toArrayBuffer = (bytes: Uint8Array | ArrayBuffer): ArrayBuffer =>
  bytes instanceof ArrayBuffer
    ? bytes
    : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);

const toUint8Array = (bytes: Uint8Array | ArrayBuffer): Uint8Array =>
  bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;

function mimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Decodes PNG, JPG/JPEG, or WebP bytes into top-left row-major RGBA using browser APIs.
 * Returns `null` cleanly in environments without `createImageBitmap` / `Blob` / canvas.
 */
export async function decodeImageWithBrowser(bytes: Uint8Array, ext: string): Promise<DecodedRgbaImage | null> {
  const normalized = ext.toLowerCase();
  if (normalized !== 'png' && normalized !== 'jpg' && normalized !== 'jpeg' && normalized !== 'webp') {
    return null;
  }
  if (typeof createImageBitmap !== 'function' || typeof Blob === 'undefined') {
    return null;
  }
  const blob = new Blob([bytes as unknown as BlobPart], { type: mimeForExt(normalized) });
  const bitmap = await createImageBitmap(blob);
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      ctx = canvas.getContext('2d');
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      ctx = canvas.getContext('2d');
    }
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, width, height);
    return {
      width,
      height,
      rgba: new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength).slice(),
    };
  } finally {
    bitmap.close();
  }
}

export interface DecodeTextureOptions {
  readonly palette?: Uint8Array;
  readonly decodeImage?: ImageDecoder;
}

/** Decodes raw image bytes of the given extension (without leading dot) into a `PreparedTexture`. */
export async function decodeTextureBytes(
  bytes: Uint8Array | ArrayBuffer,
  ext: string,
  options: DecodeTextureOptions = {},
): Promise<PreparedTexture | null> {
  const normalized = ext.toLowerCase();
  if (normalized === 'wal') {
    if (!options.palette) return null;
    return parseWalTexture(toArrayBuffer(bytes), options.palette);
  }
  if (normalized === 'pcx') {
    return preparePcxTexture(parsePcx(toArrayBuffer(bytes)));
  }
  if (normalized === 'tga') {
    return prepareTgaTexture(parseTga(toArrayBuffer(bytes)));
  }
  if (normalized === 'png' || normalized === 'jpg' || normalized === 'jpeg' || normalized === 'webp') {
    const decoder = options.decodeImage ?? decodeImageWithBrowser;
    const decoded = await decoder(toUint8Array(bytes), normalized);
    if (!decoded) return null;
    const source: PreparedTexture['source'] = normalized === 'jpeg' ? 'jpg' : normalized;
    return {
      width: decoded.width,
      height: decoded.height,
      levels: [{ level: 0, width: decoded.width, height: decoded.height, rgba: decoded.rgba }],
      source,
    };
  }
  return null;
}

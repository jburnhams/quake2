// Loads Quake II HUD sprites (`pics/num_*`, `pics/anum_*`, `pics/i_*`, `pics/a_*`, `pics/k_*`, `pics/p_*`)
// from the active FileSource, preferring compressed HD WebP/PNG/TGA/JPG overrides when enabled.
import type { FileSource } from '@quake2ts/engine';
import { parsePcx, parseTga, pcxToRgba } from '@quake2ts/formats';

export interface ResolvedHudPic {
  readonly url: string;
  readonly hiRes: boolean;
  readonly width?: number;
  readonly height?: number;
}

const HIRES_FORMATS: readonly { readonly ext: string; readonly mime?: string }[] = [
  { ext: 'webp', mime: 'image/webp' },
  { ext: 'png', mime: 'image/png' },
  { ext: 'tga' },
  { ext: 'jpg', mime: 'image/jpeg' },
  { ext: 'jpeg', mime: 'image/jpeg' },
];

export function normalizePicStem(name: string): string {
  return name
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .toLowerCase()
    .replace(/^pics\//, '')
    .replace(/\.(pcx|webp|png|tga|jpg|jpeg)$/i, '');
}

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function rgbaToDataUrl(rgba: Uint8Array, width: number, height: number): string | null {
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imageData = ctx.createImageData(width, height);
  imageData.data.set(rgba);
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

export class HudPicCache {
  private readonly cache = new Map<string, ResolvedHudPic | null>();
  private readonly pending = new Map<string, Promise<ResolvedHudPic | null>>();
  private readonly objectUrls: string[] = [];
  private disposed = false;

  constructor(
    private readonly files: FileSource,
    private readonly hiResTextures: boolean,
  ) {}

  peek(name: string): ResolvedHudPic | null | undefined {
    const stem = normalizePicStem(name);
    if (!stem) return null;
    return this.cache.get(stem);
  }

  load(name: string): Promise<ResolvedHudPic | null> {
    const stem = normalizePicStem(name);
    if (!stem || this.disposed) return Promise.resolve(null);
    if (this.cache.has(stem)) return Promise.resolve(this.cache.get(stem) ?? null);
    const existing = this.pending.get(stem);
    if (existing) return existing;

    const promise = this.resolve(stem).then((pic) => {
      this.pending.delete(stem);
      if (this.disposed) {
        if (pic?.url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(pic.url);
        }
        return null;
      }
      this.cache.set(stem, pic);
      return pic;
    });
    this.pending.set(stem, promise);
    return promise;
  }

  private toBlobOrDataUrl(bytes: Uint8Array, mime: string): string {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
      try {
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
        if (typeof url === 'string' && url.length > 0) {
          this.objectUrls.push(url);
          return url;
        }
      } catch {
        // Fall back to base64 data URL when createObjectURL is unsupported (e.g. JSDOM).
      }
    }
    return `data:${mime};base64,${bytesToBase64(bytes)}`;
  }

  private async resolve(stem: string): Promise<ResolvedHudPic | null> {
    if (this.hiResTextures) {
      for (const fmt of HIRES_FORMATS) {
        const path = `pics/${stem}.${fmt.ext}`;
        if (this.files.hasFile && !this.files.hasFile(path)) continue;
        try {
          const bytes = await this.files.readFile(path);
          if (fmt.mime) {
            return { url: this.toBlobOrDataUrl(bytes, fmt.mime), hiRes: true };
          }
          const tga = parseTga(toArrayBuffer(bytes));
          const url = rgbaToDataUrl(tga.pixels, tga.width, tga.height);
          if (url) return { url, hiRes: true, width: tga.width, height: tga.height };
        } catch {
          // Try next extension.
        }
      }
    }

    const pcxPath = `pics/${stem}.pcx`;
    if (this.files.hasFile && !this.files.hasFile(pcxPath)) return null;
    try {
      const bytes = await this.files.readFile(pcxPath);
      const pcx = parsePcx(toArrayBuffer(bytes));
      const rgba = pcxToRgba(pcx);
      const url = rgbaToDataUrl(rgba, pcx.width, pcx.height);
      if (url) return { url, hiRes: false, width: pcx.width, height: pcx.height };
    } catch {
      // Missing or unreadable PCX.
    }
    return null;
  }

  dispose(): void {
    this.disposed = true;
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of this.objectUrls) URL.revokeObjectURL(url);
    }
    this.objectUrls.length = 0;
    this.cache.clear();
    this.pending.clear();
  }
}

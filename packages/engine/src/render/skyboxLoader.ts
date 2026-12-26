/**
 * Loads a map's 6-face skybox (`env/<sky>{rt,bk,lf,ft,up,dn}.{png,tga,jpg,jpeg,webp,pcx}`) and
 * reorients the faces from Quake II's 3DS/GL convention into standard GL/WebGPU cubemap layers
 * (0:+X, 1:-X, 2:+Y, 3:-Y, 4:+Z, 5:-Z).
 *
 * Orientation derivation from id's `ref_gl/gl_warp.c` (`st_to_vec` / `skytexorder`) combined with
 * this engine's Quake→GL cubemap transform `G = (-quake.y, quake.z, -quake.x)`:
 *   - Layer 0 (+X): `ft`, flip X
 *   - Layer 1 (-X): `bk`, flip X
 *   - Layer 2 (+Y): `up`, flip Y
 *   - Layer 3 (-Y): `dn`, flip Y
 *   - Layer 4 (+Z): `lf`, flip X
 *   - Layer 5 (-Z): `rt`, flip X
 */
import type { BspMap } from '../assets/bsp.js';
import { decodeTextureBytes, type ImageDecoder } from '../assets/imageDecode.js';
import { computeSkyboxHorizonColor, computeSkyboxSunLight, type WorldSunLight } from './enhancedEnv.js';
import type { FileSource } from './prepareWorld.js';

export type QuakeSkySuffix = 'ft' | 'bk' | 'up' | 'dn' | 'lf' | 'rt';

export interface SkyboxFaceImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface PreparedSkybox {
  readonly name: string;
  readonly size: number;
  /** 6 square RGBA faces in GL/WebGPU cubemap order: 0:+X, 1:-X, 2:+Y, 3:-Y, 4:+Z, 5:-Z. */
  readonly faces: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  readonly horizonColor?: readonly [number, number, number];
  readonly sunLight?: WorldSunLight;
  readonly rotate: number;
  readonly axis: readonly [number, number, number];
}

const SKY_EXTENSIONS = ['png', 'tga', 'jpg', 'jpeg', 'webp', 'pcx'] as const;

const CUBEMAP_FACE_SPECS: readonly { readonly suffix: QuakeSkySuffix; readonly flip: 'x' | 'y' }[] = [
  { suffix: 'ft', flip: 'x' }, // layer 0: +X
  { suffix: 'bk', flip: 'x' }, // layer 1: -X
  { suffix: 'up', flip: 'y' }, // layer 2: +Y
  { suffix: 'dn', flip: 'y' }, // layer 3: -Y
  { suffix: 'lf', flip: 'x' }, // layer 4: +Z
  { suffix: 'rt', flip: 'x' }, // layer 5: -Z
];

/** Horizontally mirrors a row-major RGBA image (`dst[y][w - 1 - x] = src[y][x]`). */
export function flipRgbaX(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowBase = y * width * 4;
    for (let x = 0; x < width; x++) {
      const src = rowBase + x * 4;
      const dst = rowBase + (width - 1 - x) * 4;
      out[dst] = rgba[src]!;
      out[dst + 1] = rgba[src + 1]!;
      out[dst + 2] = rgba[src + 2]!;
      out[dst + 3] = rgba[src + 3]!;
    }
  }
  return out;
}

/** Vertically mirrors a row-major RGBA image (`dst[h - 1 - y][x] = src[y][x]`). */
export function flipRgbaY(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const srcStart = y * stride;
    const dstStart = (height - 1 - y) * stride;
    out.set(rgba.subarray(srcStart, srcStart + stride), dstStart);
  }
  return out;
}

/** Bilinearly resamples an RGBA image to a square `targetSize x targetSize` buffer. */
function resampleRgbaSquare(face: SkyboxFaceImage, targetSize: number): Uint8Array {
  if (face.width === targetSize && face.height === targetSize) {
    return face.rgba;
  }
  const out = new Uint8Array(targetSize * targetSize * 4);
  const { width, height, rgba } = face;
  for (let y = 0; y < targetSize; y++) {
    const sy = height > 1 ? (y / (targetSize - 1 || 1)) * (height - 1) : 0;
    const y0 = Math.floor(sy);
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < targetSize; x++) {
      const sx = width > 1 ? (x / (targetSize - 1 || 1)) * (width - 1) : 0;
      const x0 = Math.floor(sx);
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = sx - x0;
      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;
      const dst = (y * targetSize + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = rgba[i00 + c]! * (1 - fx) + rgba[i10 + c]! * fx;
        const bot = rgba[i01 + c]! * (1 - fx) + rgba[i11 + c]! * fx;
        out[dst + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  return out;
}

/**
 * Reorients 6 decoded Quake II skybox faces (keyed by `ft/bk/up/dn/lf/rt`) into square
 * GL/WebGPU cubemap layers `0..5` (+X, -X, +Y, -Y, +Z, -Z).
 */
export function orientQuakeSkyboxFaces(
  rawFaces: Readonly<Record<QuakeSkySuffix, SkyboxFaceImage>>,
): { size: number; faces: [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array] } {
  let size = 1;
  for (const spec of CUBEMAP_FACE_SPECS) {
    const face = rawFaces[spec.suffix];
    size = Math.max(size, face.width, face.height);
  }
  const faces = CUBEMAP_FACE_SPECS.map((spec) => {
    const squared = resampleRgbaSquare(rawFaces[spec.suffix], size);
    return spec.flip === 'x' ? flipRgbaX(squared, size, size) : flipRgbaY(squared, size, size);
  }) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  return { size, faces };
}

function parseSkyAxis(value: string | undefined): readonly [number, number, number] {
  if (!value) return [0, 0, 0];
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
    return [parts[0]!, parts[1]!, parts[2]!];
  }
  return [0, 0, 0];
}

async function readSkyFace(
  skyName: string,
  suffix: QuakeSkySuffix,
  files: FileSource,
  decodeImage?: ImageDecoder,
): Promise<SkyboxFaceImage | null> {
  for (const ext of SKY_EXTENSIONS) {
    const path = `env/${skyName}${suffix}.${ext}`;
    if (files.hasFile && !files.hasFile(path)) continue;
    try {
      const bytes = await files.readFile(path);
      const tex = await decodeTextureBytes(bytes, ext, { decodeImage });
      if (tex && tex.levels[0] && tex.width > 0 && tex.height > 0) {
        return { width: tex.width, height: tex.height, rgba: tex.levels[0].rgba };
      }
    } catch {
      // Try next extension.
    }
  }
  return null;
}

/**
 * Loads all 6 skybox faces named by `worldspawn.sky` (default `'unit1_'`).
 * Returns `undefined` when any face is absent or undecodable, keeping maps without a complete
 * skybox (such as the minimal `pak.pak` demo slice) unchanged.
 */
export async function loadPreparedSkybox(
  map: BspMap,
  files: FileSource,
  options: { readonly decodeImage?: ImageDecoder } = {},
): Promise<PreparedSkybox | undefined> {
  const props = map.entities.worldspawn?.properties ?? {};
  const name = props.sky?.trim() || 'unit1_';
  const rotate = Number(props.skyrotate) || 0;
  const axis = parseSkyAxis(props.skyaxis);

  const loaded = await Promise.all(
    CUBEMAP_FACE_SPECS.map(async (spec) => ({
      suffix: spec.suffix,
      image: await readSkyFace(name, spec.suffix, files, options.decodeImage),
    })),
  );

  const rawFaces = {} as Record<QuakeSkySuffix, SkyboxFaceImage>;
  for (const item of loaded) {
    if (!item.image) return undefined;
    rawFaces[item.suffix] = item.image;
  }

  const { size, faces } = orientQuakeSkyboxFaces(rawFaces);
  const horizonColor = computeSkyboxHorizonColor(faces, size);
  const sunLight = computeSkyboxSunLight(faces, size);
  return { name, size, faces, horizonColor, sunLight, rotate, axis };
}

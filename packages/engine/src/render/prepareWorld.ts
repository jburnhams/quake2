/**
 * Turns a parsed BSP and the files it names into everything a renderer needs to draw the
 * world, with no GPU or DOM calls, so it runs in a worker, in Node tests, or in the browser,
 * and both the WebGL and the WebGPU backends upload the same data.
 *
 * Why it exists: world geometry used to be built only through `buildBspGeometry(gl, ...)`,
 * so WebGPU could not load a map without a WebGL context, and every caller (client,
 * explorer, tests) found and decoded textures in its own way.
 */
import type { BspMap } from '../assets/bsp.js';
import { decodeTextureBytes, type ImageDecoder } from '../assets/imageDecode.js';
import { parsePcx } from '../assets/pcx.js';
import { parseWal } from '../assets/wal.js';
import { walToRgba, type PreparedTexture } from '../assets/texture.js';
import { createBspSurfaces, packBspGeometry, type BspBuildOptions, type PackedBspGeometry } from './bsp.js';
import {
  parseBerserkerLitFile,
  parseQuakeFogFile,
  synthesizeBspAccentLights,
  type WorldAccentLight,
  type WorldFogConfig,
  type WorldRelightData,
  type WorldSunLight,
} from './enhancedEnv.js';
import { loadPreparedSkybox, type PreparedSkybox } from './skyboxLoader.js';

/** Anything that can read a game file by its path inside the game directory (a VFS, a PAK, the explorer's library). */
export interface FileSource {
  readFile(path: string): Promise<Uint8Array>;
  /** Optional synchronous existence check (e.g. VFS.hasFile) to avoid probing missing overrides. */
  hasFile?(path: string): boolean;
}

export interface PreparedWorld {
  readonly map: BspMap;
  readonly geometry: PackedBspGeometry;
  /** RGBA textures by the name the BSP uses (`e1u1/floor1_3`), mip levels included. */
  readonly textures: ReadonlyMap<string, PreparedTexture>;
  /** Optional emissive/glow textures (`*_light.*`) by BSP texture name, for Enhanced lighting. */
  readonly emissiveTextures?: ReadonlyMap<string, PreparedTexture>;
  /** Texture names the map uses that the file source could not provide or decode. */
  readonly missingTextures: readonly string[];
  /** Light style values (0..n) at time 0: style 0 is normal light. */
  readonly lightStyles: readonly number[];
  /** Optional 6-face cubemap skybox loaded from `env/<sky>{rt,bk,lf,ft,up,dn}.*`. */
  readonly skybox?: PreparedSkybox;
  /** Optional map-authored atmospheric fog loaded from `maps/<mapName>.fog`. */
  readonly fog?: WorldFogConfig;
  /** Optional directional sun derived from a `.lit` file or the skybox upper hemisphere. */
  readonly sunLight?: WorldSunLight;
  /** Optional ambient color floor loaded from a Berserker `.lit` `worldspawn.ambient`. */
  readonly relightAmbient?: readonly [number, number, number];
  /** Optional accent lights from a `.lit` file or saturated colored BSP `light` entities. */
  readonly relightLights?: readonly WorldAccentLight[];
}

export interface PrepareWorldOptions extends BspBuildOptions {
  /** Optional map name used to probe `maps/<mapName>.fog`. */
  readonly mapName?: string;
  /** A 768-byte RGB palette; read from `pics/colormap.pcx` when not given. */
  readonly palette?: Uint8Array;
  /** Optional decoder for PNG/JPG/JPEG/WebP textures (defaults to browser `createImageBitmap`). */
  readonly decodeImage?: ImageDecoder;
  /** Probe hi-res texture replacements (.png/.tga/.jpg/.webp) and Berserker `overrides/` fallbacks. Default: true. */
  readonly hiResTextures?: boolean;
  /** Probe optional emissive glow maps (`*_light.*`). Defaults to `hiResTextures !== false`. */
  readonly loadEmissive?: boolean;
  /** Load the 6-face skybox named by `worldspawn.sky`. Default: true. */
  readonly loadSkybox?: boolean;
}

const HIRES_EXTENSIONS = ['png', 'tga', 'jpg', 'jpeg', 'webp'] as const;
const EMISSIVE_EXTENSIONS = ['webp', 'png', 'tga', 'jpg', 'jpeg'] as const;
const BERSERKER_OVERRIDE_EXTENSIONS = ['png', 'tga', 'jpg', 'jpeg'] as const;

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** Reads width/height from a Quake II `.wal` header (uint32 LE at offsets 32 and 36). */
function readWalDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 40) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(32, true);
  const height = view.getUint32(36, true);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

/** Reads the game palette from `pics/colormap.pcx`, as the original renderer does (Draw_GetPalette). */
export async function loadPalette(files: FileSource): Promise<Uint8Array> {
  const pcx = parsePcx(toArrayBuffer(await files.readFile('pics/colormap.pcx')));
  return pcx.palette;
}

/** Collects the texture names a map uses, including every frame of animated (`+0name`) chains. */
export function mapTextureNames(map: BspMap): string[] {
  const names = new Set<string>();
  for (const info of map.texInfo) {
    if (info?.texture) names.add(info.texture);
  }
  return [...names];
}

async function tryLoadHiResTexture(
  name: string,
  files: FileSource,
  decodeImage?: ImageDecoder,
): Promise<PreparedTexture | null> {
  const candidates: { path: string; ext: string }[] = [];
  for (const ext of HIRES_EXTENSIONS) {
    candidates.push({ path: `textures/${name}.${ext}`, ext });
  }
  const slash = name.lastIndexOf('/');
  if (slash !== -1) {
    const basename = name.slice(slash + 1);
    for (const ext of BERSERKER_OVERRIDE_EXTENSIONS) {
      candidates.push({ path: `overrides/${basename}.${ext}`, ext });
    }
  }
  for (const candidate of candidates) {
    if (files.hasFile && !files.hasFile(candidate.path)) continue;
    try {
      const bytes = await files.readFile(candidate.path);
      const decoded = await decodeTextureBytes(bytes, candidate.ext, { decodeImage });
      if (decoded) return decoded;
    } catch {
      // Try next candidate override.
    }
  }
  return null;
}

async function tryLoadEmissiveTexture(
  name: string,
  files: FileSource,
  decodeImage?: ImageDecoder,
): Promise<PreparedTexture | null> {
  const candidates: { path: string; ext: string }[] = [];
  for (const ext of EMISSIVE_EXTENSIONS) {
    candidates.push({ path: `textures/${name}_light.${ext}`, ext });
  }
  const slash = name.lastIndexOf('/');
  if (slash !== -1) {
    const basename = name.slice(slash + 1);
    for (const ext of EMISSIVE_EXTENSIONS) {
      candidates.push({ path: `overrides/${basename}_light.${ext}`, ext });
    }
  }
  for (const candidate of candidates) {
    if (files.hasFile && !files.hasFile(candidate.path)) continue;
    try {
      const bytes = await files.readFile(candidate.path);
      const decoded = await decodeTextureBytes(bytes, candidate.ext, { decodeImage });
      if (decoded) return decoded;
    } catch {
      // Try next emissive candidate.
    }
  }
  return null;
}

export async function loadWalSizeManifest(files: FileSource): Promise<Map<string, { width: number; height: number }>> {
  const sizes = new Map<string, { width: number; height: number }>();
  const path = 'textures/wal-sizes.json';
  if (files.hasFile && !files.hasFile(path)) return sizes;
  try {
    const raw = await files.readFile(path);
    const parsed = JSON.parse(new TextDecoder().decode(raw)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return sizes;
    for (const [key, value] of Object.entries(parsed)) {
      if (
        Array.isArray(value) &&
        value.length === 2 &&
        typeof value[0] === 'number' &&
        typeof value[1] === 'number' &&
        value[0] > 0 &&
        value[1] > 0
      ) {
        sizes.set(key.toLowerCase(), { width: value[0], height: value[1] });
      }
    }
  } catch {
    // Optional manifest absent or unreadable.
  }
  return sizes;
}

export async function prepareWorld(
  map: BspMap,
  files: FileSource,
  options: PrepareWorldOptions = {}
): Promise<PreparedWorld> {
  const palette = options.palette ?? (await loadPalette(files));
  const useHiRes = options.hiResTextures !== false;
  const shouldLoadEmissive = options.loadEmissive ?? useHiRes;
  const shouldLoadSkybox = options.loadSkybox !== false;

  const textures = new Map<string, PreparedTexture>();
  const emissiveTextures = new Map<string, PreparedTexture>();
  const walSizes = new Map<string, { width: number; height: number }>();
  const missingTextures: string[] = [];
  const walSizeManifest = await loadWalSizeManifest(files);

  const texturePromise = Promise.all(
    mapTextureNames(map).map(async (name) => {
      const emissivePromise = shouldLoadEmissive
        ? tryLoadEmissiveTexture(name, files, options.decodeImage).then((em) => {
            if (em) emissiveTextures.set(name, em);
          })
        : Promise.resolve();

      let walBytes: Uint8Array | null = null;
      let walSize: { width: number; height: number } | null = null;
      const walPath = `textures/${name}.wal`;
      if (!files.hasFile || files.hasFile(walPath)) {
        try {
          walBytes = await files.readFile(walPath);
          walSize = readWalDimensions(walBytes);
          if (walSize) walSizes.set(name, walSize);
        } catch {
          walBytes = null;
        }
      }

      if (useHiRes) {
        const hiRes = await tryLoadHiResTexture(name, files, options.decodeImage);
        if (hiRes) {
          textures.set(name, hiRes);
          // Preserve original WAL dimensions for BSP texel-space UV scaling when a hi-res override replaces it.
          if (!walSize) {
            walSizes.set(name, walSizeManifest.get(name.toLowerCase()) ?? { width: hiRes.width, height: hiRes.height });
          }
          await emissivePromise;
          return;
        }
      }

      if (walBytes) {
        try {
          const decoded = walToRgba(parseWal(toArrayBuffer(walBytes)), palette);
          textures.set(name, decoded);
          walSizes.set(name, { width: decoded.width, height: decoded.height });
          await emissivePromise;
          return;
        } catch {
          // Fall through to non-WAL fallback or missing.
        }
      }

      // When hiResTextures is false, still load native non-WAL textures (e.g. WebP-only packs) if no .wal exists.
      if (!useHiRes) {
        const fallback = await tryLoadHiResTexture(name, files, options.decodeImage);
        if (fallback) {
          textures.set(name, fallback);
          if (!walSize) {
            walSizes.set(name, walSizeManifest.get(name.toLowerCase()) ?? { width: fallback.width, height: fallback.height });
          }
          await emissivePromise;
          return;
        }
      }

      missingTextures.push(name);
      await emissivePromise;
    }),
  );

  const skyboxPromise = shouldLoadSkybox
    ? loadPreparedSkybox(map, files, { decodeImage: options.decodeImage })
    : Promise.resolve(undefined);

  const fogPromise = (async (): Promise<WorldFogConfig | undefined> => {
    if (!options.mapName) return undefined;
    const stem = options.mapName.replace(/^maps\//i, '').replace(/\.bsp$/i, '').trim();
    if (!stem) return undefined;
    const fogPath = `maps/${stem}.fog`;
    if (files.hasFile && !files.hasFile(fogPath)) return undefined;
    try {
      const bytes = await files.readFile(fogPath);
      const text = new TextDecoder('latin1').decode(bytes);
      return parseQuakeFogFile(text) ?? undefined;
    } catch {
      return undefined;
    }
  })();

  const litPromise = (async (): Promise<WorldRelightData | undefined> => {
    if (!options.mapName) return undefined;
    const stem = options.mapName.replace(/^maps\//i, '').replace(/\.bsp$/i, '').trim();
    if (!stem) return undefined;
    const litPath = `maps/${stem}.lit`;
    if (files.hasFile && !files.hasFile(litPath)) return undefined;
    try {
      const bytes = await files.readFile(litPath);
      const text = new TextDecoder('latin1').decode(bytes);
      return parseBerserkerLitFile(text);
    } catch {
      return undefined;
    }
  })();

  const [, skybox, fog, litData] = await Promise.all([texturePromise, skyboxPromise, fogPromise, litPromise]);
  missingTextures.sort();

  const sunLight = litData?.sun ?? skybox?.sunLight;
  const relightLights = litData?.lights.length ? litData.lights : synthesizeBspAccentLights(map);

  const textureSizes = new Map<string, { width: number; height: number }>(walSizes);
  const geometry = packBspGeometry(createBspSurfaces(map), map, { ...options, textureSizes });

  // Style 0 is "m" (normal) in every map; the rest animate and are set by the game.
  const lightStyles = new Array(256).fill(1);
  return {
    map,
    geometry,
    textures,
    ...(emissiveTextures.size > 0 ? { emissiveTextures } : {}),
    missingTextures,
    lightStyles,
    ...(skybox ? { skybox } : {}),
    ...(fog ? { fog } : {}),
    ...(sunLight ? { sunLight } : {}),
    ...(litData?.ambient ? { relightAmbient: litData.ambient } : {}),
    ...(relightLights.length > 0 ? { relightLights } : {}),
  };
}

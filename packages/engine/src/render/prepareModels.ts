/**
 * Loads the MD2 models a level uses (monsters, items, weapons, the view weapon), optional HD MD3
 * model overrides (`.md2` -> `.md3` when `hiResModels` is true), and sprites (`.sp2`), and decodes
 * their skins and frames' pictures with no GPU or DOM calls, like prepareWorld.
 */
import { decodeTextureBytes, type ImageDecoder } from '../assets/imageDecode.js';
import { parseMd2, type Md2Model } from '../assets/md2.js';
import { parseMd3, type Md3Model } from '../assets/md3.js';
import { parsePcx } from '../assets/pcx.js';
import { parseSprite, type SpriteModel } from '../assets/sprite.js';
import { preparePcxTexture, type PreparedTexture } from '../assets/texture.js';
import { fallbackPlayerModelFor } from './fallbackPlayerModel.js';
import type { FileSource } from './prepareWorld.js';

export interface PrepareModelsOptions {
  /** Optional decoder for WebP/PNG/JPG/JPEG skin overrides (defaults to browser `createImageBitmap`). */
  readonly decodeImage?: ImageDecoder;
  /** Probe hi-res skin overrides (`<stem>.{webp,png,tga,jpg,jpeg}`). Default: true. */
  readonly hiResTextures?: boolean;
  /** Probe optional emissive/glow skin maps (`<stem>_light.{webp,png,tga,jpg,jpeg}`). Default: true. */
  readonly loadEmissive?: boolean;
  /** Probe `.md3` HD model replacements for requested `.md2` paths. Default: false (Classic stays MD2). */
  readonly hiResModels?: boolean;
}

export interface PreparedModels {
  /** Models by the path the game names them with ("models/monsters/soldier/tris.md2"). */
  readonly models: ReadonlyMap<string, Md2Model>;
  /** Optional HD MD3 overrides keyed by the original `.md2` path they replace. */
  readonly md3Models?: ReadonlyMap<string, Md3Model>;
  /** Per-MD3 surface-name -> resolved texture path map, keyed by original `.md2` path. */
  readonly md3Skins?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Sprites by the path the game names them with ("sprites/s_bfg1.sp2"); each frame's picture is in `textures`. */
  readonly sprites: ReadonlyMap<string, SpriteModel>;
  /** Skins by the path the model names them with, ready for `uploadTextures`. */
  readonly textures: ReadonlyMap<string, PreparedTexture>;
  /** Optional emissive/glow skin maps (`*_light.*`) by model skin path, for Enhanced lighting. */
  readonly emissiveTextures?: ReadonlyMap<string, PreparedTexture>;
  /** Models or skins the file source could not provide or decode. */
  readonly missing: readonly string[];
}

const SKIN_OVERRIDE_EXTENSIONS = ['webp', 'png', 'tga', 'jpg', 'jpeg'] as const;

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** Resolves an MD3 surface shader path relative to `modelPath` when bare or dot-relative (e.g. `../pain.pcx`). */
export function resolveMd3ShaderPath(modelPath: string, shaderName: string): string {
  const cleanShader = shaderName.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleanShader) return '';
  const needsRelative = !cleanShader.includes('/') || cleanShader.startsWith('.');
  const raw = needsRelative
    ? `${modelPath.replace(/\\/g, '/').replace(/\/[^/]*$/, '')}/${cleanShader}`
    : cleanShader;
  const parts: string[] = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/').toLowerCase();
}

async function tryLoadSkinVariant(
  stem: string,
  suffix: string,
  files: FileSource,
  decodeImage?: ImageDecoder,
): Promise<PreparedTexture | null> {
  for (const ext of SKIN_OVERRIDE_EXTENSIONS) {
    const path = `${stem}${suffix}.${ext}`;
    if (files.hasFile && !files.hasFile(path)) continue;
    try {
      const bytes = await files.readFile(path);
      const decoded = await decodeTextureBytes(bytes, ext, { decodeImage });
      if (decoded) return decoded;
    } catch {
      // Try next override extension.
    }
  }
  return null;
}

/** Loads every `.md2` (optionally overridden by `.md3`) and `.sp2` among `names`, with their pictures. */
export async function prepareModels(
  files: FileSource,
  names: Iterable<string>,
  options: PrepareModelsOptions = {},
): Promise<PreparedModels> {
  const models = new Map<string, Md2Model>();
  const md3Models = new Map<string, Md3Model>();
  const md3Skins = new Map<string, ReadonlyMap<string, string>>();
  const textures = new Map<string, PreparedTexture>();
  const emissiveTextures = new Map<string, PreparedTexture>();
  const missing: string[] = [];
  const sprites = new Map<string, SpriteModel>();
  const useHiRes = options.hiResTextures !== false;
  const useHiResModels = options.hiResModels === true;
  const shouldLoadEmissive = options.loadEmissive !== false;
  const unique = [...new Set(names)];
  const wanted = unique.filter((name) => name.toLowerCase().endsWith('.md2'));

  await Promise.all(
    wanted.map(async (name) => {
      if (useHiResModels) {
        const md3Path = name.replace(/\.md2$/i, '.md3');
        if (!files.hasFile || files.hasFile(md3Path)) {
          try {
            const md3Bytes = await files.readFile(md3Path);
            const md3 = parseMd3(toArrayBuffer(md3Bytes));
            md3Models.set(name, md3);
            const surfaceMap = new Map<string, string>();
            for (const surface of md3.surfaces) {
              const rawShader = surface.shaders[0]?.name;
              if (!rawShader) continue;
              const resolved = resolveMd3ShaderPath(md3Path, rawShader);
              if (resolved) surfaceMap.set(surface.name, resolved);
            }
            md3Skins.set(name, surfaceMap);
            return;
          } catch {
            // Fall through to MD2 when MD3 override is absent or invalid.
          }
        }
      }

      let bytes: Uint8Array;
      try {
        bytes = await files.readFile(name);
      } catch {
        const fallback = fallbackPlayerModelFor(name);
        if (fallback) {
          models.set(name, fallback.model);
          textures.set(fallback.skinName, fallback.texture);
        } else {
          missing.push(name);
        }
        return;
      }
      try {
        models.set(name, parseMd2(toArrayBuffer(bytes)));
      } catch {
        missing.push(name);
      }
    }),
  );

  await Promise.all(
    unique.filter((name) => name.toLowerCase().endsWith('.sp2')).map(async (name) => {
      try {
        sprites.set(name, parseSprite(toArrayBuffer(await files.readFile(name))));
      } catch {
        missing.push(name);
      }
    }),
  );

  const skins = new Set<string>();
  for (const model of models.values()) for (const skin of model.skins) skins.add(skin.name);
  for (const surfaceMap of md3Skins.values()) for (const skinName of surfaceMap.values()) skins.add(skinName);
  for (const sprite of sprites.values()) for (const frame of sprite.frames) skins.add(frame.name);
  await Promise.all(
    [...skins].map(async (name) => {
      if (textures.has(name)) return;
      const stem = name.replace(/\.[^/.]+$/, '');
      const extMatch = /\.([^/.]+)$/.exec(name);
      const ext = extMatch ? extMatch[1]!.toLowerCase() : '';
      const emissivePromise = shouldLoadEmissive
        ? tryLoadSkinVariant(stem, '_light', files, options.decodeImage).then((em) => {
            if (em) emissiveTextures.set(name, em);
          })
        : Promise.resolve();

      if (useHiRes) {
        const hiRes = await tryLoadSkinVariant(stem, '', files, options.decodeImage);
        if (hiRes) {
          textures.set(name, hiRes);
          await emissivePromise;
          return;
        }
      }

      if (ext && ext !== 'pcx') {
        try {
          const decoded = await decodeTextureBytes(await files.readFile(name), ext, { decodeImage: options.decodeImage });
          if (decoded) {
            textures.set(name, decoded);
            await emissivePromise;
            return;
          }
        } catch {
          // Try PCX fallback below.
        }
      }

      try {
        textures.set(name, preparePcxTexture(parsePcx(toArrayBuffer(await files.readFile(name)))));
      } catch {
        missing.push(name);
      }
      await emissivePromise;
    }),
  );

  missing.sort();
  return {
    models,
    ...(md3Models.size > 0 ? { md3Models } : {}),
    ...(md3Skins.size > 0 ? { md3Skins } : {}),
    sprites,
    textures,
    ...(emissiveTextures.size > 0 ? { emissiveTextures } : {}),
    missing,
  };
}

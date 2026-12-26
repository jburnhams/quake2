/**
 * Loads the MD2 models a level uses (monsters, items, weapons, the view weapon) and its sprites
 * (`.sp2`: the BFG's ball and explosions), and decodes their skins and frames' pictures, with no
 * GPU or DOM calls, like prepareWorld. The skins go to the renderer with
 * `uploadTextures`, by the names the models give them, which is how both backends find a
 * model's skin at draw time.
 */
import { decodeTextureBytes, type ImageDecoder } from '../assets/imageDecode.js';
import { parseMd2, type Md2Model } from '../assets/md2.js';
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
}

export interface PreparedModels {
  /** Models by the path the game names them with ("models/monsters/soldier/tris.md2"). */
  readonly models: ReadonlyMap<string, Md2Model>;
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

/** Loads every `.md2` and `.sp2` among `names` (other names, such as "*3", are skipped), with their pictures. */
export async function prepareModels(
  files: FileSource,
  names: Iterable<string>,
  options: PrepareModelsOptions = {},
): Promise<PreparedModels> {
  const models = new Map<string, Md2Model>();
  const textures = new Map<string, PreparedTexture>();
  const emissiveTextures = new Map<string, PreparedTexture>();
  const missing: string[] = [];
  const sprites = new Map<string, SpriteModel>();
  const useHiRes = options.hiResTextures !== false;
  const shouldLoadEmissive = options.loadEmissive !== false;
  const unique = [...new Set(names)];
  const wanted = unique.filter((name) => name.toLowerCase().endsWith('.md2'));

  await Promise.all(
    wanted.map(async (name) => {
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
    })
  );

  await Promise.all(
    unique.filter((name) => name.toLowerCase().endsWith('.sp2')).map(async (name) => {
      try {
        sprites.set(name, parseSprite(toArrayBuffer(await files.readFile(name))));
      } catch {
        missing.push(name);
      }
    })
  );

  const skins = new Set<string>();
  for (const model of models.values()) for (const skin of model.skins) skins.add(skin.name);
  for (const sprite of sprites.values()) for (const frame of sprite.frames) skins.add(frame.name);
  await Promise.all(
    [...skins].map(async (name) => {
      if (textures.has(name)) return;
      const stem = name.replace(/\.[^/.]+$/, '');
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

      try {
        textures.set(name, preparePcxTexture(parsePcx(toArrayBuffer(await files.readFile(name)))));
      } catch {
        missing.push(name);
      }
      await emissivePromise;
    })
  );

  missing.sort();
  return {
    models,
    sprites,
    textures,
    ...(emissiveTextures.size > 0 ? { emissiveTextures } : {}),
    missing,
  };
}

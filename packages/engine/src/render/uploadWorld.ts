/**
 * WebGL upload of a `PreparedWorld` (see prepareWorld.ts): the geometry, lightmap atlases and
 * every texture the map uses, returned as the `WorldRenderState` that `renderFrame` takes.
 * The WebGPU backend has its own `uploadWorld` with the same input.
 */
import type { PreparedTexture } from '../assets/texture.js';
import { uploadBspGeometry } from './bsp.js';
import type { WorldRenderState } from './frame.js';
import type { PreparedWorld } from './prepareWorld.js';
import { Texture2D, TextureCubeMap } from './resources.js';
import type { PreparedSkybox } from './skyboxLoader.js';

/** Applies EXT_texture_filter_anisotropic to a bound/existing 2D texture when supported. */
export function applyTextureAnisotropy(
  gl: WebGL2RenderingContext,
  texture: Texture2D,
  maxAnisotropy: number,
): void {
  if (typeof gl.getExtension !== 'function' || typeof gl.texParameterf !== 'function') return;
  const ext =
    gl.getExtension('EXT_texture_filter_anisotropic') ||
    gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic') ||
    gl.getExtension('MOZ_EXT_texture_filter_anisotropic');
  if (!ext || ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT === undefined || ext.TEXTURE_MAX_ANISOTROPY_EXT === undefined) return;
  if (typeof texture?.bind !== 'function') return;
  const maxSupported = Number(gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1;
  const level = Math.max(1, Math.min(maxAnisotropy, maxSupported));
  texture.bind(0);
  gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, level);
}

/** Uploads every mip level with repeat wrapping and trilinear filtering, as surfaces tile. */
export function uploadWorldTexture(
  gl: WebGL2RenderingContext,
  prepared: PreparedTexture,
  maxAnisotropy = 1,
): Texture2D {
  const texture = new Texture2D(gl);
  const singleLevel = prepared.levels.length === 1;
  texture.setParameters({
    wrapS: gl.REPEAT,
    wrapT: gl.REPEAT,
    minFilter: gl.LINEAR_MIPMAP_LINEAR,
    magFilter: gl.LINEAR,
  });
  for (const level of prepared.levels) {
    texture.uploadImage(level.level, gl.RGBA, level.width, level.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, level.rgba);
  }
  if (singleLevel) {
    gl.generateMipmap(gl.TEXTURE_2D);
  } else if (prepared.levels.length > 1) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, prepared.levels.length - 1);
  }
  if (maxAnisotropy > 1) {
    applyTextureAnisotropy(gl, texture, maxAnisotropy);
  }
  return texture;
}

/** Uploads a 6-face prepared skybox cubemap (layers 0..5 = +X, -X, +Y, -Y, +Z, -Z). */
export function uploadWorldSkybox(gl: WebGL2RenderingContext, skybox: PreparedSkybox): TextureCubeMap {
  const cubemap = new TextureCubeMap(gl);
  cubemap.setParameters({
    minFilter: gl.LINEAR,
    magFilter: gl.LINEAR,
    wrapS: gl.CLAMP_TO_EDGE,
    wrapT: gl.CLAMP_TO_EDGE,
    wrapR: gl.CLAMP_TO_EDGE,
  });
  for (let i = 0; i < 6; i++) {
    cubemap.uploadFace(
      gl.TEXTURE_CUBE_MAP_POSITIVE_X + i,
      0,
      gl.RGBA,
      skybox.size,
      skybox.size,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      skybox.faces[i]!,
    );
  }
  return cubemap;
}

export function uploadWorldWebGL(
  gl: WebGL2RenderingContext,
  world: PreparedWorld,
  options: { readonly maxAnisotropy?: number } = {},
): WorldRenderState {
  const maxAnisotropy = options.maxAnisotropy ?? 1;
  const { surfaces, lightmaps } = uploadBspGeometry(gl, world.geometry);
  const textures = new Map<string, Texture2D>();
  for (const [name, prepared] of world.textures) {
    textures.set(name, uploadWorldTexture(gl, prepared, maxAnisotropy));
  }
  const emissiveTextures = new Map<string, Texture2D>();
  if (world.emissiveTextures) {
    for (const [name, prepared] of world.emissiveTextures) {
      emissiveTextures.set(name, uploadWorldTexture(gl, prepared));
    }
  }
  const skybox = world.skybox ? uploadWorldSkybox(gl, world.skybox) : undefined;
  return {
    map: world.map,
    surfaces,
    lightmaps,
    textures,
    ...(emissiveTextures.size > 0 ? { emissiveTextures } : {}),
    lightStyles: world.lightStyles,
    ...(skybox && world.skybox
      ? {
          skybox,
          skyboxRotate: world.skybox.rotate,
          skyboxAxis: world.skybox.axis,
          ...(world.skybox.horizonColor ? { skyHorizonColor: world.skybox.horizonColor } : {}),
        }
      : {}),
    ...(world.fog ? { fog: world.fog } : {}),
    ...(world.sunLight ? { sunLight: world.sunLight } : world.skybox?.sunLight ? { sunLight: world.skybox.sunLight } : {}),
    ...(world.relightAmbient ? { relightAmbient: world.relightAmbient } : {}),
    ...(world.relightLights?.length ? { relightLights: world.relightLights } : {}),
  };
}

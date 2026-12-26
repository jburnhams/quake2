// Renderer backend selection and lifecycle for /play: WebGL2, WebGPU, or id's ported ref_soft.
import {
  DecalPool,
  MAXHEIGHT,
  MAXWIDTH,
  RDF_UNDERWATER,
  SoftRenderer,
  calcSoftFovY,
  createRenderer,
  createWebGPURenderer,
  decodeTextureBytes,
  evaluateLightStyle,
  getRenderPresetConfig,
  loadWalSizeManifest,
  mapTextureNames,
  parseRenderQualityPreset,
  prepareWorld,
  type BspMap,
  type Camera,
  type FileSource,
  type ParticleSystem,
  type PreparedModels,
  type RenderQualityPreset,
  type SoftDLight,
  type SoftEntityInput,
  type SoftFileSource,
  type SoftModel,
} from '@quake2ts/engine';
import { MAX_LIGHTSTYLES } from '@quake2ts/shared';
import type { SceneFrame } from './scene';
import { buildPaletteLut, encodeWalFromRgba, resampleRgba } from './softWalFallback';

export type RendererKind = 'webgl' | 'webgpu' | 'soft';

export const RENDERER_CHOICES: readonly { readonly id: RendererKind; readonly label: string }[] = [
  { id: 'webgl', label: 'WebGL' },
  { id: 'webgpu', label: 'WebGPU' },
  { id: 'soft', label: 'Software (ref_soft)' },
];

export function parseRendererKind(value: string | null | undefined): RendererKind {
  if (value === 'webgpu') return 'webgpu';
  if (value === 'soft') return 'soft';
  return 'webgl';
}

export function rendererLabel(kind: RendererKind): string {
  if (kind === 'webgpu') return 'WebGPU';
  if (kind === 'soft') return 'Software';
  return 'WebGL';
}

export const SOFT_MAX_HEIGHT = 360;
const SOFT_MAX_WIDTH = Math.min(1024, MAXWIDTH);
const SKY_SUFFIXES = ['rt', 'bk', 'lf', 'ft', 'up', 'dn'] as const;

/**
 * Computes the software framebuffer size for a target canvas pixel size: preserves aspect ratio,
 * caps height at `maxHeight` (and width at `maxWidth`), and never upscales small viewports.
 */
export function softResolution(
  targetWidth: number,
  targetHeight: number,
  maxHeight = SOFT_MAX_HEIGHT,
  maxWidth = SOFT_MAX_WIDTH,
): { width: number; height: number } {
  const w = Number.isFinite(targetWidth) ? Math.max(1, Math.trunc(targetWidth)) : 1;
  const h = Number.isFinite(targetHeight) ? Math.max(1, Math.trunc(targetHeight)) : 1;
  const capW = Math.min(maxWidth, MAXWIDTH);
  const scale = Math.min(1, maxHeight / h, capW / w);
  return {
    width: Math.max(1, Math.min(MAXWIDTH, Math.round(w * scale))),
    height: Math.max(1, Math.min(MAXHEIGHT, Math.round(h * scale))),
  };
}

function normalizeSoftPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

/**
 * Async-preloaded synchronous FileSource adapter for SoftRenderer, keyed by normalized lowercase path.
 */
export class SoftAssetCache implements SoftFileSource {
  private readonly entries = new Map<string, Uint8Array | null>();

  set(path: string, bytes: Uint8Array | null): void {
    this.entries.set(normalizeSoftPath(path), bytes);
  }

  readFile(path: string): Uint8Array | null {
    return this.entries.get(normalizeSoftPath(path)) ?? null;
  }

  async preload(files: FileSource, path: string): Promise<Uint8Array | null> {
    const key = normalizeSoftPath(path);
    if (this.entries.has(key)) {
      return this.entries.get(key) ?? null;
    }
    try {
      const bytes = await files.readFile(path);
      this.entries.set(key, bytes);
      return bytes;
    } catch {
      this.entries.set(key, null);
      return null;
    }
  }

  async preloadMany(files: FileSource, paths: Iterable<string>): Promise<void> {
    const unique = new Map<string, string>();
    for (const path of paths) {
      if (!path) continue;
      const key = normalizeSoftPath(path);
      if (!this.entries.has(key) && !unique.has(key)) {
        unique.set(key, path);
      }
    }
    await Promise.all([...unique.values()].map((path) => this.preload(files, path)));
  }
}

export interface PlayRendererBackend {
  readonly kind: RendererKind;
  resize(width: number, height: number): void;
  uploadModels(prepared: PreparedModels, names: readonly string[]): Promise<void>;
  render(frame: SceneFrame, camera: Camera, deltaTime: number, underwater: boolean): void;
  dispose(): void;
}

export interface CreatePlayRendererBackendOptions {
  readonly canvas: HTMLCanvasElement;
  readonly files: FileSource;
  readonly map: string;
  readonly bsp: BspMap;
  readonly bspBytes: Uint8Array;
  readonly palette: Uint8Array;
  readonly hiResTextures?: boolean;
  readonly preset?: RenderQualityPreset;
}

export function classifyEnhancedParticle(r: number, g: number, b: number): { readonly blendMode: 'alpha' | 'additive'; readonly size: number } {
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
  const isDeepRed = r > 0.32 && g < 0.18 && b < 0.18;
  if (!isDeepRed && ((maxC >= 0.72 && sat >= 0.35) || (r > 0.85 && g > 0.78 && b > 0.55))) {
    return { blendMode: 'additive', size: 3.4 };
  }
  return { blendMode: 'alpha', size: 2.5 };
}

function syncParticles(system: ParticleSystem, particles: SceneFrame['particles'], palette: Uint8Array, enhanced = false): void {
  system.killAll();
  for (const p of particles) {
    const i = (p.color & 255) * 3;
    const r = palette[i]! / 255;
    const g = palette[i + 1]! / 255;
    const b = palette[i + 2]! / 255;
    if (!enhanced) {
      system.spawn({
        position: { x: p.origin[0], y: p.origin[1], z: p.origin[2] },
        color: [r, g, b, p.alpha],
        size: 2,
        lifetime: 1,
        gravity: 0,
        fade: false,
      });
      continue;
    }
    const { blendMode, size } = classifyEnhancedParticle(r, g, b);
    system.spawn({
      position: { x: p.origin[0], y: p.origin[1], z: p.origin[2] },
      color: [r, g, b, blendMode === 'additive' ? Math.min(1, p.alpha * 0.95) : p.alpha],
      size,
      blendMode,
      lifetime: 1,
      gravity: 0,
      fade: false,
    });
  }
}

/**
 * CL_SetLightstyle: forwards changed CS_LIGHTS patterns to a GPU renderer.
 */
function syncLightStyles(
  lastLightStyles: (string | null | undefined)[],
  patterns: readonly (string | null)[],
  setLightStyle: (index: number, pattern: string | null) => void,
): void {
  for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
    const pattern = patterns[i] ?? null;
    if (pattern === lastLightStyles[i]) continue;
    lastLightStyles[i] = pattern;
    setLightStyle(i, pattern);
  }
}

function parseSkyAxis(value: string | undefined): readonly [number, number, number] {
  if (!value) return [0, 0, 0];
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
    return [parts[0]!, parts[1]!, parts[2]!];
  }
  return [0, 0, 0];
}

export async function createPlayRendererBackend(
  kind: RendererKind,
  opts: CreatePlayRendererBackendOptions,
): Promise<PlayRendererBackend> {
  const { canvas, files, map, bsp, bspBytes, palette } = opts;
  const presetCfg = getRenderPresetConfig(parseRenderQualityPreset(opts.preset));

  if (kind === 'webgl') {
    const gl = canvas.getContext('webgl2', { antialias: true });
    if (!gl) throw new Error('This browser has no WebGL 2, which the WebGL renderer requires.');
    const prepared = await prepareWorld(bsp, files, {
      mapName: map,
      palette,
      hiResTextures: opts.hiResTextures,
      loadEmissive: presetCfg.enhancedLighting,
    });
    const renderer = createRenderer(gl);
    renderer.setBloom?.(presetCfg.bloom);
    renderer.setBloomIntensity?.(presetCfg.bloomIntensity);
    renderer.setEnhancedLighting?.(presetCfg.enhancedLighting);
    const world = renderer.uploadWorld(prepared);
    const decalPool = presetCfg.enhancedLighting ? new DecalPool() : undefined;
    const lastLightStyles: (string | null | undefined)[] = [];
    return {
      kind: 'webgl',
      resize(width, height) {
        if (canvas.width === width && canvas.height === height) return;
        canvas.width = width;
        canvas.height = height;
      },
      async uploadModels(preparedModels) {
        renderer.uploadModels(world, preparedModels);
      },
      render(frame, camera, deltaTime, underwater) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        renderer.setUnderwaterWarp?.(presetCfg.underwaterWarp && underwater);
        syncLightStyles(lastLightStyles, frame.lightStyles, (i, pattern) => renderer.setLightStyle(i, pattern));
        if (decalPool && frame.impacts.length > 0) {
          for (const impact of frame.impacts) decalPool.addImpact(bsp, impact, frame.timeSeconds);
        }
        syncParticles(renderer.particleSystem, frame.particles, palette, presetCfg.enhancedLighting);
        renderer.renderFrame(
          {
            camera,
            world,
            clearColor: [0, 0, 0, 1],
            timeSeconds: frame.timeSeconds,
            deltaTime,
            dlights: frame.dlights,
            brushModels: frame.brushModels,
            sprites: frame.sprites,
            beams: frame.beams.map((b) => ({
              start: { x: b.start[0], y: b.start[1], z: b.start[2] },
              end: { x: b.end[0], y: b.end[1], z: b.end[2] },
              diameter: b.diameter,
              color: [palette[b.color * 3]! / 255, palette[b.color * 3 + 1]! / 255, palette[b.color * 3 + 2]! / 255] as const,
              alpha: b.alpha,
            })),
            // V_RenderView's screen blend (R_PolyBlend): damage, drowning, powerups
            ...(frame.view.blend[3] > 0 ? { waterTint: frame.view.blend } : {}),
            ...(decalPool ? { decals: decalPool } : {}),
            enhancedLighting: presetCfg.enhancedLighting,
          },
          frame.entities,
        );
      },
      dispose() {
        decalPool?.clear();
        renderer.dispose?.();
      },
    };
  }

  if (kind === 'webgpu') {
    if (typeof navigator === 'undefined' || !('gpu' in navigator) || !(navigator as Navigator & { gpu?: unknown }).gpu) {
      throw new Error('This browser has no WebGPU, which the WebGPU renderer requires.');
    }
    const prepared = await prepareWorld(bsp, files, {
      mapName: map,
      palette,
      hiResTextures: opts.hiResTextures,
      loadEmissive: presetCfg.enhancedLighting,
    });
    const renderer = await createWebGPURenderer(canvas);
    renderer.setBloom?.(presetCfg.bloom);
    renderer.setBloomIntensity?.(presetCfg.bloomIntensity);
    renderer.setEnhancedLighting?.(presetCfg.enhancedLighting);
    const world = renderer.uploadWorld(prepared);
    const decalPool = presetCfg.enhancedLighting ? new DecalPool() : undefined;
    const lastLightStyles: (string | null | undefined)[] = [];
    return {
      kind: 'webgpu',
      resize(width, height) {
        if (canvas.width === width && canvas.height === height) return;
        canvas.width = width;
        canvas.height = height;
        renderer.resize(width, height);
      },
      async uploadModels(preparedModels) {
        renderer.uploadModels(world, preparedModels);
      },
      render(frame, camera, deltaTime, underwater) {
        renderer.setUnderwaterWarp?.(presetCfg.underwaterWarp && underwater);
        syncLightStyles(lastLightStyles, frame.lightStyles, (i, pattern) => renderer.setLightStyle(i, pattern));
        if (decalPool && frame.impacts.length > 0) {
          for (const impact of frame.impacts) decalPool.addImpact(bsp, impact, frame.timeSeconds);
        }
        syncParticles(renderer.particleSystem, frame.particles, palette, presetCfg.enhancedLighting);
        renderer.renderFrame(
          {
            camera,
            world,
            clearColor: [0, 0, 0, 1],
            timeSeconds: frame.timeSeconds,
            deltaTime,
            dlights: frame.dlights,
            brushModels: frame.brushModels,
            sprites: frame.sprites,
            beams: frame.beams.map((b) => ({
              start: { x: b.start[0], y: b.start[1], z: b.start[2] },
              end: { x: b.end[0], y: b.end[1], z: b.end[2] },
              diameter: b.diameter,
              color: [palette[b.color * 3]! / 255, palette[b.color * 3 + 1]! / 255, palette[b.color * 3 + 2]! / 255] as const,
              alpha: b.alpha,
            })),
            ...(frame.view.blend[3] > 0 ? { waterTint: frame.view.blend } : {}),
            ...(decalPool ? { decals: decalPool } : {}),
            bloom: presetCfg.bloom,
            bloomIntensity: presetCfg.bloomIntensity,
            enhancedLighting: presetCfg.enhancedLighting,
            underwaterWarp: presetCfg.underwaterWarp && underwater,
          },
          frame.entities,
        );
      },
      dispose() {
        decalPool?.clear();
        renderer.dispose();
      },
    };
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser could not create a 2D canvas context for the software renderer.');

  const cache = new SoftAssetCache();
  cache.set(`maps/${map}.bsp`, bspBytes);
  const props = bsp.entities.worldspawn?.properties ?? {};
  const skyName = props.sky?.trim() || 'unit1_';
  const skyRotate = Number(props.skyrotate) || 0;
  const skyAxis = parseSkyAxis(props.skyaxis);

  const textureNames = mapTextureNames(bsp);
  await cache.preloadMany(files, [
    'pics/colormap.pcx',
    'pics/conchars.pcx',
    ...textureNames.map((name) => `textures/${name}.wal`),
    ...SKY_SUFFIXES.map((suf) => `env/${skyName}${suf}.pcx`),
  ]);

  // Synthesize paletted 4-mip `.wal` buffers for packs whose native textures are WebP/PNG/TGA/JPG.
  const missingWalNames = textureNames.filter((name) => !cache.readFile(`textures/${name}.wal`));
  if (missingWalNames.length > 0) {
    const lut = buildPaletteLut(palette);
    const walSizeManifest = await loadWalSizeManifest(files);
    const exts = ['webp', 'png', 'tga', 'jpg', 'jpeg'] as const;
    await Promise.all(
      missingWalNames.map(async (name) => {
        for (const ext of exts) {
          const path = `textures/${name}.${ext}`;
          if (files.hasFile && !files.hasFile(path)) continue;
          try {
            const bytes = await files.readFile(path);
            const decoded = await decodeTextureBytes(bytes, ext);
            const rgba = decoded?.levels[0]?.rgba;
            if (decoded && rgba && decoded.width > 0 && decoded.height > 0) {
              const target = walSizeManifest.get(name.toLowerCase());
              const targetW = target?.width ?? decoded.width;
              const targetH = target?.height ?? decoded.height;
              const resampled = resampleRgba(rgba, decoded.width, decoded.height, targetW, targetH);
              cache.set(`textures/${name}.wal`, encodeWalFromRgba(name, targetW, targetH, resampled, palette, lut));
              return;
            }
          } catch {
            // Try next extension.
          }
        }
      }),
    );
  }

  const soft = new SoftRenderer(cache);
  const initial = softResolution(canvas.width || 640, canvas.height || 360, presetCfg.softMaxHeight, presetCfg.softMaxWidth);
  canvas.width = initial.width;
  canvas.height = initial.height;
  if (canvas.style) canvas.style.imageRendering = presetCfg.softPixelated ? 'pixelated' : '';
  soft.setSize(initial.width, initial.height);
  let imageData = ctx.createImageData(initial.width, initial.height);

  soft.beginRegistration(map);
  soft.setSky(skyName, skyRotate, skyAxis);
  soft.endRegistration();

  const registeredModels = new Map<string, SoftModel | null>();
  const lightstyles: [number, number, number][] = Array.from({ length: MAX_LIGHTSTYLES }, () => [1, 1, 1]);

  return {
    kind: 'soft',
    resize(width, height) {
      const next = softResolution(width, height, presetCfg.softMaxHeight, presetCfg.softMaxWidth);
      if (canvas.style) canvas.style.imageRendering = presetCfg.softPixelated ? 'pixelated' : '';
      if (canvas.width === next.width && canvas.height === next.height && soft.width === next.width && soft.height === next.height) {
        return;
      }
      canvas.width = next.width;
      canvas.height = next.height;
      soft.setSize(next.width, next.height);
      imageData = ctx.createImageData(next.width, next.height);
    },
    async uploadModels(preparedModels, names) {
      const paths: string[] = [];
      for (const name of names) {
        paths.push(name);
        const md2 = preparedModels.models.get(name);
        if (md2) {
          for (const skin of md2.skins) {
            if (skin.name) paths.push(skin.name);
          }
        }
        const sprite = preparedModels.sprites.get(name);
        if (sprite) {
          for (const spriteFrame of sprite.frames) {
            if (spriteFrame.name) paths.push(spriteFrame.name);
          }
        }
      }
      await cache.preloadMany(files, paths);
      for (const name of names) {
        if (registeredModels.has(name)) continue;
        try {
          registeredModels.set(name, soft.registerModel(name));
        } catch {
          registeredModels.set(name, null);
        }
      }
    },
    render(frame, _camera, _deltaTime, underwater) {
      const entities: SoftEntityInput[] = [];
      for (const e of frame.softEntities) {
        if (e.model === null || (typeof e.model === 'string' && e.model.startsWith('*'))) {
          entities.push(e);
          continue;
        }
        if (typeof e.model === 'string') {
          const model = registeredModels.get(e.model);
          if (!model) continue;
          entities.push({ ...e, model });
          continue;
        }
        entities.push(e);
      }

      for (let i = 0; i < MAX_LIGHTSTYLES; i++) {
        const v = evaluateLightStyle(frame.lightStyles[i] || 'm', frame.timeSeconds);
        const entry = lightstyles[i]!;
        entry[0] = v;
        entry[1] = v;
        entry[2] = v;
      }

      const dlights: SoftDLight[] = frame.dlights.map((d) => ({
        origin: [d.origin.x, d.origin.y, d.origin.z],
        color: [d.color.x, d.color.y, d.color.z],
        intensity: d.intensity,
      }));

      soft.renderFrame({
        x: 0,
        y: 0,
        width: soft.width,
        height: soft.height,
        fovX: frame.view.fov,
        fovY: calcSoftFovY(frame.view.fov, soft.width, soft.height),
        vieworg: [frame.view.origin.x, frame.view.origin.y, frame.view.origin.z],
        viewangles: [frame.view.angles.x, frame.view.angles.y, frame.view.angles.z],
        blend: frame.view.blend,
        time: frame.timeSeconds,
        rdflags: underwater ? RDF_UNDERWATER : 0,
        lightstyles,
        entities,
        dlights,
        particles: frame.particles,
      });

      if (imageData.width !== soft.width || imageData.height !== soft.height) {
        imageData = ctx.createImageData(soft.width, soft.height);
      }
      soft.blitRgba(imageData.data);
      ctx.putImageData(imageData, 0, 0);
    },
    dispose() {
      // Nothing to destroy explicitly; typed arrays are garbage-collected.
    },
  };
}

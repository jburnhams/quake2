import type { Beam } from './beam.js';
import type { WorldSprite } from './worldSprite.js';
import type { ParticleSystem } from './particleSystem.js';
import type { DecalSource } from './decal.js';
import type { BspMap } from '../assets/bsp.js';
import { applySurfaceState, BspSurfacePipeline } from './bspPipeline.js';
import { gatherVisibleFaces } from './bspTraversal.js';
import { buildWorldDrawList, type BrushModelInstance, type WorldBatch, type WorldDraw, type WorldDrawSurface } from './worldDrawList.js';
import { extractFrustumPlanes } from './culling.js';
import { Camera } from './camera.js';
import { CameraState } from './types/camera.js';
import type { BspSurfaceGeometry, LightmapAtlas } from './bsp.js';
import { IndexBuffer, Texture2D, TextureCubeMap } from './resources.js';
import type { MaterialManager } from './materials.js';
import {
  computeSkyScroll,
  removeViewTranslation,
  SkyboxPipeline,
  type SkyboxBindOptions,
} from './skybox.js';
import { mat4 } from 'gl-matrix';
import { SURF_WARP } from '@quake2ts/shared';
import { DLight } from './dlight.js';
import { PostProcessPipeline } from './postprocessing/pipeline.js';
import { BloomPipeline } from './bloom.js';
import {
  resolveEnhancedFog,
  type WorldAccentLight,
  type WorldFogConfig,
  type WorldSunLight,
} from './enhancedEnv.js';

export type { FrameRenderStats, FrameRenderOptions };

interface SkyRenderState {
  readonly scrollSpeeds?: readonly [number, number];
  readonly textureUnit?: number;
  readonly cubemap?: TextureCubeMap;
  readonly rotate?: number;
  readonly axis?: readonly [number, number, number];
}

export interface ViewModelRenderState {
  readonly fov?: number;
  readonly depthRange?: readonly [number, number];
  readonly draw: (viewProjection: Float32Array) => void;
}

interface FrameRenderStats {
  batches: number;
  facesDrawn: number;
  drawCalls: number;
  skyDrawn: boolean;
  viewModelDrawn: boolean;
  fps: number;
  vertexCount: number;
}

/**
 * An uploaded world, as `uploadWorld` returns it. Generic over the backend's texture and surface
 * types; the defaults are WebGL's. `surfaces` is indexed by BSP face number.
 */
export interface WorldRenderState<TTexture = Texture2D, TSurface extends WorldDrawSurface = BspSurfaceGeometry, TSkybox = TextureCubeMap> {
  readonly map: BspMap;
  readonly surfaces: readonly TSurface[];
  readonly lightmaps?: readonly (Omit<LightmapAtlas, 'texture'> & { readonly texture: TTexture })[];
  readonly textures?: ReadonlyMap<string, TTexture>;
  readonly emissiveTextures?: ReadonlyMap<string, TTexture>;
  readonly materials?: MaterialManager;
  readonly lightStyles?: ReadonlyArray<number>;
  readonly skybox?: TSkybox;
  readonly skyboxRotate?: number;
  readonly skyboxAxis?: readonly [number, number, number];
  readonly skyHorizonColor?: readonly [number, number, number];
  readonly fog?: WorldFogConfig;
  readonly sunLight?: WorldSunLight;
  readonly relightAmbient?: readonly [number, number, number];
  readonly relightLights?: readonly WorldAccentLight[];
}

/** `worldpos-debug` and `distance-debug` are drawn by the WebGPU backend only. */
export type RenderMode = 'textured' | 'wireframe' | 'solid' | 'solid-faceted' | 'worldpos-debug' | 'distance-debug';

export interface RenderModeConfig {
  readonly mode: RenderMode;
  readonly applyToAll: boolean; // if false, only applies to missing textures
  readonly color?: readonly [number, number, number, number]; // Global override color
  readonly generateRandomColor?: boolean; // If true, generates color from entity ID
}

interface FrameRenderOptions {
  readonly camera: Camera;
  readonly cameraState?: CameraState;
  readonly world?: WorldRenderState;
  /** Skybox override; pass `null` to suppress `world.skybox`. */
  readonly sky?: SkyRenderState | null;
  readonly viewModel?: ViewModelRenderState;
  readonly dlights?: readonly DLight[];
  readonly timeSeconds?: number;
  /** Seconds since the last frame: the particles drawn are moved on by it first. */
  readonly deltaTime?: number;
  /**
   * The particles to draw, when the caller owns them (a client's effects, a test with a seeded
   * generator); left out, the renderer's own `particleSystem`.
   */
  readonly particles?: ParticleSystem;
  readonly clearColor?: readonly [number, number, number, number];
  readonly renderMode?: RenderModeConfig;
  readonly disableLightmaps?: boolean; // New option to toggle lightmaps
  readonly lightmapOnly?: boolean;
  readonly brightness?: number;
  readonly gamma?: number;
  readonly fullbright?: boolean;
  readonly ambient?: number;
  readonly lightStyleOverrides?: Map<number, string>; // Pattern overrides
  readonly waterTint?: readonly [number, number, number, number]; // New option for underwater tint
  readonly underwaterWarp?: boolean; // Enable underwater distortion
  readonly bloom?: boolean; // Enable bloom
  readonly bloomIntensity?: number; // Bloom intensity (default 0.5)
  readonly enhancedLighting?: boolean; // Enable procedural relief, specular, and emissive glow
  readonly portalState?: ReadonlyArray<boolean>; // Portal visibility state
  /** Lasers and other RF_BEAM entities (R_DrawBeam), drawn with the translucent entities. */
  readonly beams?: readonly Beam[];
  /** Sprite entities and effects (R_DrawSpriteModel), drawn facing the view after the opaque entities. */
  readonly sprites?: readonly WorldSprite[];
  /** Doors, lifts and other brush-model entities, each drawn at its entity's position. */
  readonly brushModels?: readonly BrushModelInstance[];
  /** Optional persistent procedural surface decals (Enhanced mode only). */
  readonly decals?: DecalSource;

  // Injected matrices from adapter (internal use)
  readonly _viewMatrix?: mat4;
  readonly _projectionMatrix?: mat4;
  readonly _viewProjectionMatrix?: mat4;
}

interface FrameRendererDependencies {
  readonly gatherVisibleFaces: typeof gatherVisibleFaces;
  readonly extractFrustumPlanes: typeof extractFrustumPlanes;
  readonly computeSkyScroll: typeof computeSkyScroll;
  readonly removeViewTranslation: typeof removeViewTranslation;
}

const DEFAULT_DEPS: FrameRendererDependencies = {
  gatherVisibleFaces,
  extractFrustumPlanes,
  computeSkyScroll,
  removeViewTranslation,
};

function renderSky(
  skyboxPipeline: SkyboxPipeline,
  cameraState: CameraState,
  timeSeconds: number,
  options: SkyRenderState | undefined,
  deps: FrameRendererDependencies
): void {
  if (!options) {
    return;
  }

  const scroll = deps.computeSkyScroll(timeSeconds, options.scrollSpeeds ?? [0.01, 0.02]);

  skyboxPipeline.bind({
    cameraState,
    scroll,
    textureUnit: options.textureUnit ?? 0,
    cubemap: options.cubemap,
    rotate: options.rotate,
    axis: options.axis,
    timeSeconds,
  } satisfies SkyboxBindOptions);

  skyboxPipeline.draw();

  // Ensure subsequent passes can write depth.
  skyboxPipeline.gl.depthMask(true);
}

interface TextureBindingCache {
  diffuse?: Texture2D;
  lightmap?: Texture2D;
  refraction?: Texture2D;
  emissive?: Texture2D;
}

interface ResolvedSurfaceTextures {
  diffuse?: Texture2D;
  lightmap?: Texture2D;
  refraction?: Texture2D;
  emissive?: Texture2D;
}

function bindSurfaceTextures(
  geometry: BspSurfaceGeometry,
  world: WorldRenderState | undefined,
  cache: TextureBindingCache,
  resolved: ResolvedSurfaceTextures
): { diffuse?: number; lightmap?: number; refraction?: number; emissive?: number } {
  const diffuse = resolved.diffuse;

  if (diffuse && cache.diffuse !== diffuse) {
    diffuse.bind(0);
    cache.diffuse = diffuse;
  }

  const lightmap = resolved.lightmap;
  if (lightmap && cache.lightmap !== lightmap) {
    lightmap.bind(1);
    cache.lightmap = lightmap;
  }
  if (!lightmap) {
    cache.lightmap = undefined;
  }

  const refraction = resolved.refraction;
  let refractionSampler: number | undefined;
  if (refraction && (geometry.surfaceFlags & SURF_WARP)) {
      if (cache.refraction !== refraction) {
          refraction.bind(2);
          cache.refraction = refraction;
      }
      refractionSampler = 2;
  } else {
      cache.refraction = undefined;
  }

  const emissive = resolved.emissive;
  let emissiveSampler: number | undefined;
  if (emissive) {
      if (cache.emissive !== emissive) {
          emissive.bind(3);
          cache.emissive = emissive;
      }
      emissiveSampler = 3;
  } else {
      cache.emissive = undefined;
  }

  return { diffuse: 0, lightmap: lightmap ? 1 : undefined, refraction: refractionSampler, emissive: emissiveSampler };
}

export interface FrameRenderer {
  renderFrame(options: FrameRenderOptions): FrameRenderStats;
  applyBloom?(intensity: number, tonemap?: boolean): void;
}

function renderViewModel(
  gl: WebGL2RenderingContext,
  camera: Camera,
  viewModel: ViewModelRenderState | undefined,
  removeTranslation: typeof removeViewTranslation,
  injectedView?: mat4,
  injectedProjection?: mat4
): boolean {
  if (!viewModel) {
    return false;
  }

  let projection: mat4;
  let view: mat4;

  // Use injected matrices if available, otherwise fallback to Camera
  if (injectedProjection && injectedView) {
      // For viewmodel, we often change FOV (projection) or remove translation (view)
      // If injectedProjection is standard FOV, we might need to recalc if viewModel.fov is set.
      // But typically viewModel.fov overrides.
      // And we need view without translation.

      // If we rely on Camera methods, we are coupling.
      // For now, let's keep using Camera methods for projection if FOV is different,
      // but use injectedView (cleaned) for view.

      projection = viewModel.fov ? camera.getViewmodelProjectionMatrix(viewModel.fov) : injectedProjection;
      view = removeTranslation(injectedView);
  } else {
      projection = viewModel.fov ? camera.getViewmodelProjectionMatrix(viewModel.fov) : camera.projectionMatrix;
      view = removeTranslation(camera.viewMatrix);
  }

  const viewProjection = mat4.create();
  mat4.multiply(viewProjection, projection, view);

  if (viewModel.depthRange) {
    gl.depthRange(viewModel.depthRange[0], viewModel.depthRange[1]);
  }

  viewModel.draw(new Float32Array(viewProjection));

  if (viewModel.depthRange) {
    gl.depthRange(0, 1);
  }

  return true;
}



export const createFrameRenderer = (
  gl: WebGL2RenderingContext,
  bspPipeline: BspSurfacePipeline,
  skyboxPipeline: SkyboxPipeline,
  deps: FrameRendererDependencies = DEFAULT_DEPS
): FrameRenderer => {
  const postProcess = new PostProcessPipeline(gl);
  const bloomPipeline = new BloomPipeline(gl);
  let lastFrameTime = 0;

  /** The frame's world indices (both passes), refilled each frame from the draw list. */
  let worldIndexBuffer: IndexBuffer | undefined;

  // Texture State for copies (Refraction and PostProcess)
  let copyTexture: Texture2D | undefined;
  let copyTextureWidth = 0;
  let copyTextureHeight = 0;

  const ensureCopyTexture = (width: number, height: number): Texture2D => {
      if (!copyTexture || copyTextureWidth !== width || copyTextureHeight !== height) {
          copyTexture = new Texture2D(gl);
          copyTexture.upload(width, height, null); // Empty texture
          copyTexture.setParameters({
              minFilter: gl.LINEAR,
              magFilter: gl.LINEAR,
              wrapS: gl.CLAMP_TO_EDGE,
              wrapT: gl.CLAMP_TO_EDGE
          });
          copyTextureWidth = width;
          copyTextureHeight = height;
      }
      return copyTexture;
  };

  const applyBloom = (intensity: number, tonemap = false): void => {
    const width = gl.canvas.width;
    const height = gl.canvas.height;
    bloomPipeline.resize(width, height);
    const rt = ensureCopyTexture(width, height);
    rt.bind(0);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, width, height, 0);
    bloomPipeline.render(rt, intensity, tonemap);
  };

  const renderFrame = (options: FrameRenderOptions): FrameRenderStats => {
    const now = performance.now();
    const fps = lastFrameTime > 0 ? 1000 / (now - lastFrameTime) : 0;
    lastFrameTime = now;

    const stats: FrameRenderStats = {
      batches: 0,
      facesDrawn: 0,
      drawCalls: 0,
      skyDrawn: false,
      viewModelDrawn: false,
      fps: Math.round(fps),
      vertexCount: 0,
    };

    const {
        camera,
        world,
        sky,
        clearColor = [0, 0, 0, 1],
        timeSeconds = 0,
        viewModel,
        dlights,
        renderMode,
        disableLightmaps,
        lightmapOnly,
        brightness,
        gamma,
        fullbright,
        ambient,
        lightStyleOverrides,
        waterTint,
        underwaterWarp,
        bloom,
        bloomIntensity,
        enhancedLighting,
        portalState,
        _viewMatrix,
        _projectionMatrix,
        _viewProjectionMatrix
    } = options;

    const cameraState = options.cameraState ?? camera.toState();

    // Use injected matrix if available, otherwise fallback to camera
    const viewProjection = _viewProjectionMatrix
        ? new Float32Array(_viewProjectionMatrix)
        : new Float32Array(camera.viewProjectionMatrix);

    gl.clearColor(clearColor[0], clearColor[1], clearColor[2], clearColor[3]);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const effectiveSky: SkyRenderState | undefined =
      sky === null
        ? undefined
        : sky !== undefined
          ? sky
          : world?.skybox
            ? { cubemap: world.skybox, scrollSpeeds: [0, 0], rotate: world.skyboxRotate, axis: world.skyboxAxis }
            : undefined;
    renderSky(skyboxPipeline, cameraState, timeSeconds, effectiveSky, deps);
    stats.skyDrawn = Boolean(effectiveSky);

    if (world) {
      const drawList = buildWorldDrawList(world, {
        cameraPosition: { x: camera.position[0] ?? 0, y: camera.position[1] ?? 0, z: camera.position[2] ?? 0 },
        viewProjection,
        timeSeconds,
        portalState,
        lightStyleOverrides,
        renderMode,
        disableLightmaps,
        hasTexture: (name) => Boolean(world.textures?.get(name)),
        brushModels: options.brushModels,
        gatherVisibleFaces: deps.gatherVisibleFaces,
        extractFrustumPlanes: deps.extractFrustumPlanes,
      });

      // One upload of the frame's indices; each batch is then one draw from the world's buffer.
      const batched = drawList.indices && renderMode?.mode !== 'wireframe';
      if (batched) {
        worldIndexBuffer ??= new IndexBuffer(gl, gl.DYNAMIC_DRAW);
        worldIndexBuffer.upload(drawList.indices as unknown as BufferSource, gl.DYNAMIC_DRAW);
      }

      const runPass = (
        draws: readonly WorldDraw<BspSurfaceGeometry>[],
        batches: readonly WorldBatch[],
        refraction: Texture2D | undefined
      ) => {
        const cache: TextureBindingCache = {};
        for (const batch of batches) {
          // Every draw in a batch shares the values bound here (the front end's batch key).
          const draw = draws[batch.first];
          const geometry = draw.surface;
          const textures: ResolvedSurfaceTextures = {
            diffuse: (world.materials?.getMaterial(geometry.texture)?.texture as Texture2D | null | undefined) ?? world.textures?.get(draw.texture),
            lightmap: draw.lightmapAtlas !== undefined ? world.lightmaps?.[draw.lightmapAtlas]?.texture : undefined,
            refraction,
            emissive: enhancedLighting ? world.emissiveTextures?.get(draw.texture) : undefined,
          };
          cache.diffuse = undefined;
          cache.lightmap = undefined;
          cache.refraction = undefined;
          cache.emissive = undefined;
          const units = bindSurfaceTextures(geometry, world, cache, textures);
          const state = bspPipeline.bind({
            cameraState,
            modelViewProjection: _viewProjectionMatrix ? viewProjection : undefined,
            modelMatrix: draw.transform,
            styleIndices: draw.styleIndices,
            styleLayers: draw.styleLayers,
            styleValues: drawList.lightStyles,
            surfaceFlags: geometry.surfaceFlags,
            timeSeconds,
            diffuseSampler: units.diffuse ?? 0,
            lightmapSampler: units.lightmap,
            refractionSampler: units.refraction,
            emissiveSampler: units.emissive,
            enhancedLighting,
            fog: resolveEnhancedFog(world, Boolean(enhancedLighting)),
            sunLight: enhancedLighting ? world?.sunLight : undefined,
            texScroll: draw.texScroll,
            warp: draw.warp,
            dlights,
            renderMode: draw.renderMode,
            lightmapOnly,
            brightness,
            gamma,
            fullbright,
            ambient: enhancedLighting && world.relightAmbient
              ? Math.max(ambient ?? 0, (world.relightAmbient[0] + world.relightAmbient[1] + world.relightAmbient[2]) / 3)
              : ambient,
          });
          applySurfaceState(gl, state);
          stats.facesDrawn += batch.count;
          if (batched && worldIndexBuffer && geometry.worldVao) {
            bspPipeline.drawRange(geometry.worldVao, worldIndexBuffer, batch.firstIndex, batch.indexCount);
            stats.drawCalls += 1;
          } else {
            // Faces built by hand (no world buffer), or wireframe: one draw a face.
            for (let i = batch.first; i < batch.first + batch.count; i++) {
              bspPipeline.draw(draws[i].surface, draws[i].renderMode);
              stats.drawCalls += 1;
            }
          }
        }
      };

      runPass(drawList.opaque, drawList.opaqueBatches, undefined);

      // Water refracts what is behind it: copy the opaque result for the transparent pass.
      if (drawList.transparent.length > 0) {
        const width = gl.canvas.width;
        const height = gl.canvas.height;
        const rt = ensureCopyTexture(width, height);
        rt.bind(2);
        gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, width, height, 0);
      }
      runPass(drawList.transparent, drawList.transparentBatches, copyTexture);

      stats.batches = drawList.batches;
      stats.vertexCount = drawList.vertexCount;
    }

    if (renderViewModel(gl, camera, viewModel, deps.removeViewTranslation, _viewMatrix, _projectionMatrix)) {
      stats.viewModelDrawn = true;
    }

    // 4. Underwater Distortion Post-Process
    if (underwaterWarp) {
        const width = gl.canvas.width;
        const height = gl.canvas.height;
        const rt = ensureCopyTexture(width, height);

        // Copy current framebuffer to texture
        rt.bind(0);
        gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, width, height, 0);

        // Render full screen quad with distortion
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        postProcess.render(rt.texture, timeSeconds);
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
    }

    // 5. Bloom Post-Process
    if (bloom) {
        applyBloom(bloomIntensity ?? 0.5);
    }

    return stats;
  };

  return {
    renderFrame,
    applyBloom,
  };
};

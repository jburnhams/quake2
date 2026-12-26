import { Vec3 } from '@quake2ts/shared';
import {
  EngineHost,
  type ClientRenderer,
  type EngineHostOptions,
  type GameFrameResult,
  type GameRenderSample,
  type GameSimulation,
} from './host.js';
import { ConfigStringRegistry } from './configstrings.js';
import { FixedTimestepLoop, type LoopCallbacks, type LoopOptions } from './loop.js';
import { EngineRuntime, createEngineRuntime } from './runtime.js';
import { AssetManager } from './assets/manager.js';

import { PmoveTraceResult } from '@quake2ts/shared';

export interface TraceResult extends PmoveTraceResult {
  readonly start: Vec3;
  readonly end: Vec3;
  readonly hit?: Vec3;
}

import { Renderer } from './render/renderer.js';
import { AudioApi } from './audio/api.js';

export interface EngineImports {
  trace(start: Vec3, end: Vec3, mins?: Vec3, maxs?: Vec3): TraceResult;
  renderer?: Renderer;
  audio?: AudioApi;
  assets?: AssetManager;
}

export interface EngineExports {
  init(): void;
  shutdown(): void;
  createMainLoop(callbacks: LoopCallbacks, options?: Partial<LoopOptions>): FixedTimestepLoop;
  setAreaPortalState(portalNum: number, open: boolean): void;
}

export function createEngine(imports: EngineImports): EngineExports {
  return {
    init() {
      void imports.trace({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
    },
    shutdown() {
      /* no-op for bootstrap */
    },
    createMainLoop(callbacks: LoopCallbacks, options?: Partial<LoopOptions>): FixedTimestepLoop {
      return new FixedTimestepLoop(callbacks, options);
    },
    setAreaPortalState(portalNum: number, open: boolean): void {
      if (imports.renderer && imports.renderer.setAreaPortalState) {
          imports.renderer.setAreaPortalState(portalNum, open);
      }
    }
  };
}

export { FixedTimestepLoop };
export { ConfigStringRegistry, type ConfigStringEntry } from './configstrings.js';
export { Cvar, CvarRegistry, type CvarChangeHandler } from './cvars.js';
export { Command, CommandRegistry, type CommandCallback } from './commands.js';
export type { FixedStepContext, LoopCallbacks, LoopOptions, RenderContext } from './loop.js';
export { PakArchive, PakParseError, calculatePakChecksum } from './assets/pak.js';
export { StreamingPakArchive } from './assets/streamingPak.js';
export { PakWriter } from './assets/pakWriter.js';
export { ResourceLoadTracker, ResourceType, type ResourceLoadLog, type ResourceLoadEntry } from './assets/resourceTracker.js';
export { VirtualFileSystem } from './assets/vfs.js';
export {
  ingestPaks,
  PakIngestionError,
  type PakIngestionOptions,
  type PakIngestionProgress,
  type PakIngestionResult,
  type PakSource,
} from './assets/ingestion.js';
export { LruCache } from './assets/cache.js';
export { collisionModelFromBsp } from './assets/bspCollision.js';
export { filesToPakSources, ingestPakFiles, wireDropTarget, wireFileInput } from './assets/browserIngestion.js';
export {
  BspLoader,
  BspParseError,
  parseBsp,
  createFaceLightmap,
  type BspMap,
  type BspHeader,
  type BspEntities,
  type BspEntity,
  type BspLumpInfo,
  type BspFace,
  type BspLeaf,
  type BspNode,
  type BspPlane,
  type BspTexInfo,
  type BspModel,
  type BspVisibility,
  type BspVisibilityCluster,
  type BspEdge,
  type BspLightmapInfo,
  type BspLeafLists,
  type BspData,
  type BspBrush,
  type BspBrushSide,
  type BspArea,
  type BspAreaPortal,
  BspLump,
  surfaceExtents,
  pointInLeaf,
  textureAnimationFrames,
  type SurfaceExtents,
} from './assets/bsp.js';
export {
  Md2Loader,
  Md2ParseError,
  groupMd2Animations,
  parseMd2,
  type Md2Animation,
  type Md2Frame,
  type Md2GlCommand,
  type Md2GlCommandVertex,
  type Md2Header,
  type Md2Model,
  type Md2Skin,
  type Md2TexCoord,
  type Md2Triangle,
  type Md2Vertex,
} from './assets/md2.js';
export {
  Md3Loader,
  Md3ParseError,
  parseMd3,
  type Md3Frame,
  type Md3Model,
  type Md3Surface,
} from './assets/md3.js';
export {
  SpriteLoader,
  SpriteParseError,
  parseSprite,
  type SpriteFrame,
  type SpriteModel,
} from './assets/sprite.js';
export {
  advanceAnimation,
  computeFrameBlend,
  createAnimationState,
  interpolateVec3,
  type AnimationSequence,
  type AnimationState,
  type FrameBlend,
} from './assets/animation.js';
export { parseWal, type WalTexture } from './assets/wal.js';
export { parsePcx, pcxToRgba, type PcxImage } from './assets/pcx.js';
export * from './assets/tga.js';
export {
  parseWalTexture,
  preparePcxTexture,
  TextureCache,
  walToRgba,
  type PreparedTexture,
  type TextureLevel,
} from './assets/texture.js';
export {
  decodeImageWithBrowser,
  decodeTextureBytes,
  type DecodedRgbaImage,
  type DecodeTextureOptions,
  type ImageDecoder,
} from './assets/imageDecode.js';
export { parseWav, type WavData } from './assets/wav.js';
export { decodeOgg, type OggAudio } from './assets/ogg.js';
export { AudioRegistry, AudioRegistryError, type DecodedAudio } from './assets/audio.js';
export { PakIndexStore, type StoredPakIndex } from './assets/pakIndexStore.js';
export {
  PakValidationError,
  PakValidator,
  RERELEASE_KNOWN_PAKS,
  type KnownPakChecksum,
  type PakValidationOutcome,
} from './assets/pakValidation.js';
export {
  AssetDependencyError,
  AssetDependencyTracker,
  AssetManager,
  type AssetManagerOptions,
} from './assets/manager.js';
export {
  ATTN_IDLE,
  ATTN_LOOP_NONE,
  ATTN_NONE,
  ATTN_NORM,
  ATTN_STATIC,
  MAX_SOUND_CHANNELS,
  SOUND_FULLVOLUME,
  SOUND_LOOP_ATTENUATE,
  SoundChannel,
  attenuationToDistanceMultiplier,
  calculateMaxAudibleDistance,
} from './audio/constants.js';
export {
  AudioContextController,
  createAudioGraph,
  type AudioBufferLike,
  type AudioContextLike,
  type AudioGraph,
  type AudioNodeLike,
  type GainNodeLike,
  type BiquadFilterNodeLike,
  type PannerNodeLike,
  type AudioDestinationNodeLike,
  type AudioParamLike,
  type AudioBufferSourceNodeLike,
  type DynamicsCompressorNodeLike,
} from './audio/context.js';
export { SoundRegistry } from './audio/registry.js';
export { SoundPrecache, type SoundPrecacheOptions, type SoundPrecacheReport } from './audio/precache.js';
export { AudioSystem, type AudioSystemOptions, type SoundRequest, type ActiveSound, type ListenerState } from './audio/system.js';
export { createOcclusionResolver, AudioOcclusion, type TraceFn } from './audio/occlusion.js';
export { createInitialChannels, pickChannel, type ChannelState } from './audio/channels.js';
export { MusicSystem, type MusicSystemOptions, type MusicState, type AudioElementLike } from './audio/music.js';
export { AudioApi, type AudioApiOptions, type SubtitleClient } from './audio/api.js';
export {
  EngineHost,
  type ClientRenderer,
  type EngineHostOptions,
  type GameFrameResult,
  type GameRenderSample,
  type GameSimulation,
};
export { EngineRuntime, createEngineRuntime };
export { createWebGLContext, type WebGLContextInitOptions, type WebGLContextState } from './render/context.js';
export { ShaderProgram, createProgramFromSources, type ShaderSources } from './render/shaderProgram.js';
export {
  Framebuffer,
  IndexBuffer,
  Texture2D,
  TextureCubeMap,
  VertexArray,
  VertexBuffer,
  type BufferUsage,
  type TextureParameters,
  type VertexAttributeLayout,
} from './render/resources.js';
export {
  BSP_VERTEX_LAYOUT,
  createBspSurfaces,
  buildBspGeometry,
  packBspGeometry,
  uploadBspGeometry,
  type PackedBspGeometry,
  type PackedBspSurface,
  type PackedLightmapAtlas,
  type BspGeometryBuildResult,
  type BspLightmapData,
  type BspSurfaceGeometry,
  type BspSurfaceInput,
  type LightmapAtlas,
  type LightmapPlacement,
} from './render/bsp.js';
export {
  prepareWorld,
  loadPalette,
  loadWalSizeManifest,
  mapTextureNames,
  type FileSource,
  type PreparedWorld,
  type PrepareWorldOptions,
} from './render/prepareWorld.js';
export { uploadWorldWebGL, uploadWorldTexture, uploadWorldSkybox, applyTextureAnisotropy } from './render/uploadWorld.js';
export {
  parseQuakeFogFile,
  computeSkyboxHorizonColor,
  computeSkyboxSunLight,
  parseBerserkerLitFile,
  synthesizeBspAccentLights,
  mergeEnhancedDlights,
  resolveEnhancedFog,
  type WorldFogConfig,
  type WorldSunLight,
  type WorldAccentLight,
  type WorldRelightData,
} from './render/enhancedEnv.js';
export {
  findEntityFloor,
  buildContactShadowVertices,
  ContactShadowRenderer,
  type EntityFloorHit,
} from './render/contactShadow.js';
export {
  DecalKind,
  DecalPool,
  DecalRenderer,
  clipDecalPolygonToFace,
  findImpactSurface,
  mapTempEntityToDecal,
  type DecalPolygonVertex,
  type DecalSource,
  type DecalSpec,
  type ImpactEvent,
  type ImpactSurfaceHit,
  type SurfaceDecal,
} from './render/decal.js';
export {
  flipRgbaX,
  flipRgbaY,
  loadPreparedSkybox,
  orientQuakeSkyboxFaces,
  type PreparedSkybox,
  type QuakeSkySuffix,
  type SkyboxFaceImage,
} from './render/skyboxLoader.js';
export {
  buildWorldDrawList,
  brushModelTransform,
  rotateForEntity,
  type BrushModelInstance,
  type WorldDraw,
  type WorldDrawList,
  type WorldDrawListOptions,
} from './render/worldDrawList.js';
export {
  aliasModelLight,
  aliasModelTransform,
  frameBlend,
  animatedFrame,
  brushModelsFromEntities,
  RF,
  modelEntitiesFromEntities,
  spriteEntitiesFromEntities,
  spriteFrame,
  viewWeaponEntity,
  type ModelEntitiesOptions,
  type SceneSprite,
  type SceneEntitySource,
  type ViewWeaponOptions,
} from './render/sceneEntities.js';
export { prepareModels, resolveMd3ShaderPath, type PreparedModels, type PrepareModelsOptions } from './render/prepareModels.js';
export {
  FALLBACK_PLAYER_SKIN,
  FALLBACK_WEAPON_SKIN,
  PLAYER_FRAME_COUNT,
  createFallbackPlayerModel,
  createFallbackPlayerWeaponModel,
  fallbackPlayerModelFor,
  type FallbackModelAsset,
} from './render/fallbackPlayerModel.js';
export { ANIMATION_STEP_MS, FrameLerpTracker, type FrameBlendSample } from './render/frameLerp.js';
export { extractFrustumPlanes, boxIntersectsFrustum, type FrustumPlane } from './render/culling.js';
export { calculateReachableAreas, findLeafForPoint, findViewPoint, gatherVisibleFaces, isClusterInView, isClusterVisible, reachableAreasFrom, type ViewPoint, type VisibleFace } from './render/bspTraversal.js';
export {
  applySurfaceState,
  BspSurfacePipeline,
  BSP_SURFACE_FRAGMENT_SOURCE,
  BSP_SURFACE_VERTEX_SOURCE,
  deriveSurfaceRenderState,
  resolveLightStyles,
  type BspSurfaceBindOptions,
  type SurfaceRenderState,
} from './render/bspPipeline.js';
export {
  SKYBOX_FRAGMENT_SHADER,
  SKYBOX_VERTEX_SHADER,
  SkyboxPipeline,
  computeSkyRotationQuake,
  computeSkyScroll,
  removeViewTranslation,
  type SkyboxBindOptions, // Exported
} from './render/skybox.js';
export {
  MD2_FRAGMENT_SHADER,
  MD2_VERTEX_SHADER,
  Md2MeshBuffers,
  Md2Pipeline,
  buildMd2Geometry,
  buildMd2VertexData,
  type Md2BindOptions,
  type Md2FrameBlend,
  type Md2Geometry,
  type Md2DrawVertex,
} from './render/md2Pipeline.js';
export { Camera } from './render/camera.js';
export { type DLight, DynamicLightManager } from './render/dlight.js';
export {
  MD3_FRAGMENT_SHADER,
  MD3_VERTEX_SHADER,
  Md3ModelMesh,
  Md3Pipeline,
  Md3SurfaceMesh,
  buildMd3SurfaceGeometry,
  buildMd3VertexData,
  interpolateMd3Tag,
  type Md3FrameBlend,
  type Md3LightingOptions,
  type Md3SurfaceMaterial,
  type Md3TagTransform,
} from './render/md3Pipeline.js';
export {
  PARTICLE_FRAGMENT_SHADER,
  PARTICLE_VERTEX_SHADER,
  ParticleRenderer,
  ParticleSystem,
  spawnBlood,
  spawnBulletImpact,
  spawnExplosion,
  spawnMuzzleFlash,
  spawnTeleportFlash,
  spawnTrail,
  spawnSplash,
  spawnSteam,
  spawnRailTrail,
  spawnSparks,
  spawnBlasterImpact,
  spawnBfgExplosion,
  type ParticleBlendMode,
  type ParticleEffectContext,
  type ParticleMesh,
  type ParticleRenderOptions,
  type ParticleSimulationOptions,
  type ParticleSpawnOptions,
  type RailTrailContext,
  type SparksContext,
  type BlasterImpactContext,
} from './render/particleSystem.js';
export { beamTriangles, BeamRenderer, type Beam } from './render/beam.js';
export { spriteQuad, WorldSpriteRenderer, type WorldSprite } from './render/worldSprite.js';
export { createRenderer, type Pic, type Renderer } from './render/renderer.js';
export { createWebGPURenderer } from './render/webgpu/renderer.js';
export { type FrameRenderStats, type FrameRenderOptions, type WorldRenderState, type FrameRenderer, type RenderModeConfig } from './render/frame.js'; // Export FrameRenderer and RenderModeConfig
export { SpriteRenderer } from './render/sprite.js'; // Export SpriteRenderer
export {
  RENDER_PRESET_CHOICES,
  getRenderPresetConfig,
  parseRenderQualityPreset,
  type RenderOptions,
  type RenderPresetConfig,
  type RenderQualityPreset,
} from './render/options.js'; // Export RenderOptions and quality presets
export type { RenderableEntity } from './render/scene.js'; // Added export
export { DemoPlaybackController, PlaybackState, DemoReader, DemoRecorder, NetworkMessageParser, UnsupportedProtocolError, UNSUPPORTED_PROTOCOLS } from './demo/index.js';
export { MessageWriter } from './demo/writer.js'; // Exporting MessageWriter
export { DemoValidator, type DemoValidationResult } from './demo/validator.js';
export { DemoAnalyzer } from './demo/analyzer.js';
export { DemoEventType } from './demo/analysis.js';
export { DemoCameraMode } from './demo/camera.js';
export type { DemoCameraState } from './demo/camera.js';
export { DemoClipper, type WorldState, type ServerDataMessage } from './demo/clipper.js';
export type { DemoEvent, EventSummary, DemoHeader, ServerInfo, DemoStatistics, PlayerStatistics, WeaponStatistics, FrameDiff } from './demo/analysis.js';
export {
    PROTOCOL_VERSION_RERELEASE,
    createEmptyEntityState,
    createEmptyProtocolPlayerState,
    U_ORIGIN1, U_ORIGIN2, U_ORIGIN3,
    U_ANGLE1, U_ANGLE2, U_ANGLE3,
    U_MODEL, U_MODEL2, U_MODEL3, U_MODEL4,
    U_FRAME8, U_FRAME16,
    U_SKIN8, U_SKIN16,
    U_EFFECTS8, U_EFFECTS16,
    U_RENDERFX8, U_RENDERFX16,
    U_OLDORIGIN,
    U_SOUND,
    U_EVENT,
    U_SOLID,
    U_REMOVE,
    U_ALPHA,
    U_SCALE,
    U_INSTANCE_BITS,
    U_LOOP_VOLUME,
    U_LOOP_ATTENUATION_HIGH,
    U_OWNER_HIGH,
    U_OLD_FRAME_HIGH
} from './demo/parser.js';
export type {
    NetworkMessageHandler,
    EntityState,
    FrameData,
    ProtocolPlayerState,
    FogData,
    DamageIndicator
} from './demo/parser.js';
export { applyEntityDelta } from './demo/delta.js';
export { FileType, detectFileType, isTextFile, isBinaryFile } from './assets/fileType.js';
export { AssetPreviewGenerator } from './assets/preview.js';
export { MapAnalyzer, type MapStatistics } from './assets/mapStatistics.js';

// Export ENT tools
export { parseEntLump, serializeEntLump, validateEntity, type EntEntity, type ValidationResult } from './assets/ent.js';

// WebGPU
export { createWebGPUContext, queryCapabilities, type WebGPUContextOptions, type WebGPUContextState, type WebGPUCapabilities } from './render/webgpu/context.js';
export { createHeadlessRenderTarget, captureRenderTarget, type HeadlessRenderTarget } from './render/webgpu/headless.js';
export type { IRenderer } from './render/interface.js';
export { NullRenderer } from './render/null/renderer.js';
export { LoggingRenderer, type LoggingRendererOptions } from './render/logging/renderer.js';
export { CoordinateSystem } from './render/types/coordinates.js';

export { ClientConnection, ConnectionState, type ConnectionEvents, type ClientConnectionOptions } from './network/clientConnection.js';
export { ClientFrames, copyEntities, deltaEntity, deltaPlayerState, type ClientFrame } from './network/frames.js';
export {
  CinematicDirector,
  DEFAULT_CINEMATIC_CONFIG,
  LIVE_CINEMATIC_CONFIG,
  anglesFromLookAt,
  classifyModelKind,
  createBspWorldQuery,
  createLiveCinematicSource,
  evaluateCandidate,
  extractSalience,
  generateCandidates,
  projectToNdc,
  type CameraCandidate,
  type CandidateKind,
  type CinematicConfig,
  type CinematicDebugFrame,
  type CinematicEntity,
  type CinematicEntityKind,
  type CinematicEvent,
  type CinematicFrame,
  type CinematicPathPoint,
  type CinematicPose,
  type CinematicSource,
  type CinematicVec3,
  type CinematicWorldQuery,
  type SaliencePoint,
} from './cinematic/index.js';

export { mat4, vec3, vec2, quat } from 'gl-matrix';
export { DebugMode } from './render/debugMode.js';
export { evaluateLightStyle, prepareLightStyles } from './render/utils/lighting.js';
export * from './render/soft/index.js';

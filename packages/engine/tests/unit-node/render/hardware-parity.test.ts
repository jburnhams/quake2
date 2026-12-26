import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockGPUDevice, setupWebGPUMocks } from '@quake2ts/test-utils/src/engine/mocks/webgpu';
import { createMockWebGL2Context } from '@quake2ts/test-utils';
import { RF } from '../../../src/render/sceneEntities.js';
import {
  MD2_FRAGMENT_SHADER,
  MD2_VERTEX_SHADER,
  Md2Pipeline as WebGLMd2Pipeline,
  POWERSUIT_SCALE,
  shellColorForFlags,
} from '../../../src/render/md2Pipeline.js';
import { BEAM_UNIFORM_SIZE, BeamRenderer } from '../../../src/render/webgpu/pipelines/beam.js';
import {
  WORLD_SPRITE_UNIFORM_SIZE,
  WorldSpriteRenderer,
} from '../../../src/render/webgpu/pipelines/worldSprite.js';
import { ContactShadowPipeline } from '../../../src/render/webgpu/pipelines/contactShadow.js';
import { ContactShadowRenderer } from '../../../src/render/contactShadow.js';
import { WebGPUMatrixBuilder } from '../../../src/render/matrix/webgpu.js';
import { mat4 } from 'gl-matrix';
import type { BspMap } from '../../../src/assets/bsp.js';
import type { Md2Model } from '../../../src/assets/md2.js';
import type { RenderableMd2 } from '../../../src/render/scene.js';
import {
  BSP_SURFACE_FRAGMENT_SOURCE,
  getRenderPresetConfig,
} from '../../../src/index.js';
import bspWgsl from '../../../src/render/webgpu/shaders/bsp.wgsl?raw';
import {
  POST_PROCESS_UNIFORM_SIZE,
  PostProcessPipeline,
} from '../../../src/render/webgpu/pipelines/postProcess.js';
import { Md2Pipeline as WebGPUMd2Pipeline } from '../../../src/render/webgpu/pipelines/md2Pipeline.js';
import { FrameRenderer } from '../../../src/render/webgpu/frame.js';
import { createWebGPURenderer } from '../../../src/render/webgpu/renderer.js';
import { Camera } from '../../../src/render/camera.js';
import type { Texture2D } from '../../../src/render/webgpu/resources.js';
import type { Beam } from '../../../src/render/beam.js';
import type { WorldSprite } from '../../../src/render/worldSprite.js';
import postProcessWgsl from '../../../src/render/webgpu/shaders/postProcess.wgsl?raw';
import md2Wgsl from '../../../src/render/webgpu/shaders/md2.wgsl?raw';
import beamWgsl from '../../../src/render/webgpu/shaders/beam.wgsl?raw';
import worldSpriteWgsl from '../../../src/render/webgpu/shaders/worldSprite.wgsl?raw';

describe('shellColorForFlags (ref_gl R_DrawAliasModel parity)', () => {
  it('uses POWERSUIT_SCALE = 4.0', () => {
    expect(POWERSUIT_SCALE).toBe(4.0);
  });

  it('returns null when no RF_SHELL_* bits are set', () => {
    expect(shellColorForFlags(0)).toBeNull();
    expect(shellColorForFlags(RF.GLOW | RF.FULLBRIGHT | RF.TRANSLUCENT | RF.MINLIGHT)).toBeNull();
  });

  it('maps individual shell flags accurately', () => {
    expect(shellColorForFlags(RF.SHELL_RED)).toEqual([1.0, 0.0, 0.0]);
    expect(shellColorForFlags(RF.SHELL_GREEN)).toEqual([0.0, 1.0, 0.0]);
    expect(shellColorForFlags(RF.SHELL_BLUE)).toEqual([0.0, 0.0, 1.0]);
    expect(shellColorForFlags(RF.SHELL_DOUBLE)).toEqual([0.9, 0.7, 0.0]);
    expect(shellColorForFlags(RF.SHELL_HALF_DAM)).toEqual([0.56, 0.59, 0.45]);
  });

  it('maps combined shell flags accurately', () => {
    // Godmode special case
    expect(shellColorForFlags(RF.SHELL_RED | RF.SHELL_GREEN | RF.SHELL_BLUE)).toEqual([1.0, 1.0, 1.0]);
    expect(shellColorForFlags(RF.SHELL_RED | RF.SHELL_BLUE)).toEqual([1.0, 0.0, 1.0]);
    expect(shellColorForFlags(RF.SHELL_RED | RF.SHELL_DOUBLE)).toEqual([1.0, 0.0, 1.0]);
    expect(shellColorForFlags(RF.SHELL_RED | RF.SHELL_BLUE | RF.SHELL_DOUBLE)).toEqual([1.0, 0.0, 1.0]);
    expect(shellColorForFlags(RF.SHELL_BLUE | RF.SHELL_DOUBLE)).toEqual([0.0, 1.0, 1.0]);
    expect(shellColorForFlags(RF.SHELL_HALF_DAM | RF.SHELL_GREEN)).toEqual([0.56, 1.0, 0.45]);
    // Matches gl_mesh.c precedence: RED/BLUE/DOUBLE branch runs before HALF_DAM/GREEN
    expect(shellColorForFlags(RF.SHELL_RED | RF.SHELL_GREEN)).toEqual([1.0, 0.0, 0.0]);
    expect(shellColorForFlags(RF.SHELL_BLUE | RF.SHELL_HALF_DAM)).toEqual([0.0, 0.0, 1.0]);
    expect(shellColorForFlags(RF.SHELL_DOUBLE | RF.SHELL_GREEN)).toEqual([0.9, 0.7, 0.0]);
  });
});

function createSpyPassEncoder() {
  return {
    setPipeline: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    setBindGroup: vi.fn(),
    draw: vi.fn(),
    drawIndexed: vi.fn(),
    end: vi.fn(),
  } as unknown as GPURenderPassEncoder;
}

function makeMockWebGPUTexture(): Texture2D {
  return {
    createView: vi.fn(() => ({ label: 'mock-view' })),
  } as unknown as Texture2D;
}

function makeIdentityVp(): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

describe('WebGPU BeamRenderer', () => {
  beforeEach(() => {
    setupWebGPUMocks();
  });

  it('configures flat alpha-blended depth-tested no-cull pipeline', () => {
    const device = createMockGPUDevice();
    const renderer = new BeamRenderer(device, 'bgra8unorm', 'depth24plus');

    const desc = (device.createRenderPipeline as ReturnType<typeof vi.fn>).mock.calls[0][0] as GPURenderPipelineDescriptor;
    expect(desc.primitive?.cullMode).toBe('none');
    expect(desc.depthStencil?.depthWriteEnabled).toBe(false);
    expect(desc.depthStencil?.depthCompare).toBe('less');
    expect(desc.depthStencil?.format).toBe('depth24plus');
    const target = desc.fragment?.targets[0] as GPUColorTargetState;
    expect(target.blend?.color.srcFactor).toBe('src-alpha');
    expect(target.blend?.color.dstFactor).toBe('one-minus-src-alpha');
    expect(target.blend?.alpha.srcFactor).toBe('zero');
    expect(target.blend?.alpha.dstFactor).toBe('one');
    expect(beamWgsl).toContain('uniforms.color');

    renderer.dispose();
  });

  it('skips empty and zero-length beams', () => {
    const device = createMockGPUDevice();
    const renderer = new BeamRenderer(device, 'bgra8unorm');
    const pass = createSpyPassEncoder();
    const vp = makeIdentityVp();

    renderer.render(pass, vp, []);
    renderer.render(pass, vp, [
      { start: { x: 1, y: 2, z: 3 }, end: { x: 1, y: 2, z: 3 }, diameter: 4, color: [1, 0, 0], alpha: 0.5 },
    ]);

    expect(pass.draw).not.toHaveBeenCalled();
    renderer.dispose();
  });

  it('packs multiple beams with distinct offsets and 80-byte uniform buffers and disposes cleanly', () => {
    const device = createMockGPUDevice();
    const renderer = new BeamRenderer(device, 'bgra8unorm');
    const pass = createSpyPassEncoder();
    const vp = makeIdentityVp();
    const beams: Beam[] = [
      { start: { x: 0, y: 0, z: 0 }, end: { x: 100, y: 0, z: 0 }, diameter: 4, color: [1, 0, 0], alpha: 0.3 },
      { start: { x: 0, y: 10, z: 0 }, end: { x: 0, y: 110, z: 0 }, diameter: 6, color: [0, 0.5, 1], alpha: 0.8 },
    ];

    renderer.render(pass, vp, beams);

    expect(pass.draw).toHaveBeenCalledTimes(2);
    expect(pass.draw).toHaveBeenNthCalledWith(1, 36, 1, 0);
    expect(pass.draw).toHaveBeenNthCalledWith(2, 36, 1, 36);

    const writeCalls = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls;
    // Call 0: packed vertices, Call 1: beam 0 uniforms, Call 2: beam 1 uniforms
    expect(writeCalls.length).toBe(3);
    const u0 = writeCalls[1][2] as Float32Array;
    const u1 = writeCalls[2][2] as Float32Array;
    expect(u0.byteLength).toBe(BEAM_UNIFORM_SIZE);
    expect(Array.from(u0.slice(16, 20)).map((v) => Number(v.toFixed(2)))).toEqual([1, 0, 0, 0.3]);
    expect(Array.from(u1.slice(16, 20)).map((v) => Number(v.toFixed(2)))).toEqual([0, 0.5, 1, 0.8]);

    const createdBuffers = (device.createBuffer as ReturnType<typeof vi.fn>).mock.results.map((r) => r.value as GPUBuffer);
    renderer.dispose();
    for (const buf of createdBuffers) {
      expect(buf.destroy).toHaveBeenCalledTimes(1);
    }
  });
});

describe('WebGPU WorldSpriteRenderer', () => {
  beforeEach(() => {
    setupWebGPUMocks();
  });

  it('creates alpha-tested opaque and alpha-blended pipelines with cullMode none', () => {
    const device = createMockGPUDevice();
    const renderer = new WorldSpriteRenderer(device, 'bgra8unorm', 'depth24plus');

    const calls = (device.createRenderPipeline as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(2);

    const opaqueDesc = calls[0][0] as GPURenderPipelineDescriptor;
    const blendedDesc = calls[1][0] as GPURenderPipelineDescriptor;

    expect(opaqueDesc.primitive?.cullMode).toBe('none');
    expect(opaqueDesc.depthStencil?.depthWriteEnabled).toBe(true);
    expect(opaqueDesc.depthStencil?.depthCompare).toBe('less');
    expect((opaqueDesc.fragment?.targets[0] as GPUColorTargetState).blend).toBeUndefined();

    expect(blendedDesc.primitive?.cullMode).toBe('none');
    expect(blendedDesc.depthStencil?.depthWriteEnabled).toBe(false);
    expect(blendedDesc.depthStencil?.depthCompare).toBe('less');
    const blend = (blendedDesc.fragment?.targets[0] as GPUColorTargetState).blend!;
    expect(blend.color.srcFactor).toBe('src-alpha');
    expect(blend.color.dstFactor).toBe('one-minus-src-alpha');
    expect(blend.alpha.srcFactor).toBe('zero');
    expect(blend.alpha.dstFactor).toBe('one');

    expect(worldSpriteWgsl).toContain('0.666');
    expect(worldSpriteWgsl).toContain('discard');

    renderer.dispose();
  });

  it('selects opaque alpha-test for alpha === 1, blended for alpha < 1, and skips missing textures', () => {
    const device = createMockGPUDevice();
    const opaquePipeline = { label: 'opaque' } as unknown as GPURenderPipeline;
    const blendedPipeline = { label: 'blended' } as unknown as GPURenderPipeline;
    (device.createRenderPipeline as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(opaquePipeline)
      .mockReturnValueOnce(blendedPipeline);

    const renderer = new WorldSpriteRenderer(device, 'bgra8unorm');
    const pass = createSpyPassEncoder();
    const tex = makeMockWebGPUTexture();
    const textures = new Map<string, Texture2D>([['sprites/a.pcx', tex]]);
    const sprites: WorldSprite[] = [
      { origin: { x: 0, y: 0, z: 0 }, width: 16, height: 16, originX: 8, originY: 8, texture: 'sprites/a.pcx', alpha: 1 },
      { origin: { x: 10, y: 0, z: 0 }, width: 16, height: 16, originX: 8, originY: 8, texture: 'sprites/missing.pcx', alpha: 0.5 },
      { origin: { x: 20, y: 0, z: 0 }, width: 16, height: 16, originX: 8, originY: 8, texture: 'sprites/a.pcx', alpha: 0.3 },
    ];

    renderer.render(pass, makeIdentityVp(), sprites, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, textures);

    expect(pass.draw).toHaveBeenCalledTimes(2);
    expect(pass.draw).toHaveBeenNthCalledWith(1, 6, 1, 0);
    expect(pass.draw).toHaveBeenNthCalledWith(2, 6, 1, 6);
    expect(pass.setPipeline).toHaveBeenNthCalledWith(1, opaquePipeline);
    expect(pass.setPipeline).toHaveBeenNthCalledWith(2, blendedPipeline);

    const writeCalls = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls;
    const u0 = writeCalls[1][2] as ArrayBuffer;
    const u1 = writeCalls[2][2] as ArrayBuffer;
    expect(u0.byteLength).toBe(WORLD_SPRITE_UNIFORM_SIZE);
    expect(new Float32Array(u0)[16]).toBe(1);
    expect(new Uint32Array(u0)[17]).toBe(1); // alphaTest enabled
    expect(new Float32Array(u1)[16]).toBeCloseTo(0.3);
    expect(new Uint32Array(u1)[17]).toBe(0); // alphaTest disabled

    const createdBuffers = (device.createBuffer as ReturnType<typeof vi.fn>).mock.results.map((r) => r.value as GPUBuffer);
    renderer.dispose();
    for (const buf of createdBuffers) {
      expect(buf.destroy).toHaveBeenCalledTimes(1);
    }
  });
});

describe('WebGPU PostProcessPipeline waterTint, bloom, and tonemap layout', () => {
  beforeEach(() => {
    setupWebGPUMocks();
  });

  it('allocates a 64-byte 16-byte-aligned uniform buffer and writes waterTint, bloom, and tonemap fields', () => {
    const device = createMockGPUDevice();
    const pipeline = new PostProcessPipeline(device, 'bgra8unorm');

    expect(POST_PROCESS_UNIFORM_SIZE).toBe(64);
    expect(POST_PROCESS_UNIFORM_SIZE % 16).toBe(0);
    expect(device.createBuffer).toHaveBeenCalledWith(
      expect.objectContaining({ size: 64, label: 'PostProcess Uniforms' }),
    );
    expect(postProcessWgsl).toContain('waterTint: vec4f');
    expect(postProcessWgsl).toContain('mix(color.rgb, uniforms.waterTint.rgb, uniforms.waterTint.a)');
    expect(postProcessWgsl).toContain('bloomIntensity: f32');
    expect(postProcessWgsl).toContain('bloomThreshold: f32');
    expect(postProcessWgsl).toContain('texelSize: vec2f');
    expect(postProcessWgsl).toContain('tonemap: f32');
    expect(postProcessWgsl).toContain('applyEnhancedTonemap');

    const pass = createSpyPassEncoder();
    const view = { label: 'src' } as unknown as GPUTextureView;
    const sampler = { label: 'smp' } as unknown as GPUSampler;

    pipeline.render(pass, view, sampler, {
      time: 2.5,
      strength: 0,
      gamma: 1.0,
      brightness: 1.0,
      waterTint: [0.1, 0.3, 0.6, 0.25],
      bloomIntensity: 0.45,
      bloomThreshold: 0.7,
      texelSize: [1 / 640, 1 / 480],
      tonemap: true,
    });

    const data = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls[0][2] as Float32Array;
    expect(data.byteLength).toBe(64);
    expect(data[0]).toBeCloseTo(2.5);
    expect(data[1]).toBe(0);
    expect(data[2]).toBe(1.0);
    expect(data[3]).toBe(1.0);
    expect(data[4]).toBeCloseTo(0.1);
    expect(data[5]).toBeCloseTo(0.3);
    expect(data[6]).toBeCloseTo(0.6);
    expect(data[7]).toBeCloseTo(0.25);
    expect(data[8]).toBeCloseTo(0.45);
    expect(data[9]).toBeCloseTo(0.7);
    expect(data[10]).toBeCloseTo(1 / 640);
    expect(data[11]).toBeCloseTo(1 / 480);
    expect(data[12]).toBe(1.0);

    pipeline.render(pass, view, sampler, {
      time: 0,
      strength: 0,
      gamma: 1,
      brightness: 1,
    });
    const defaulted = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls[1][2] as Float32Array;
    expect(Array.from(defaulted.slice(4, 9))).toEqual([0, 0, 0, 0, 0]);
    expect(defaulted[9]).toBeCloseTo(0.7);
    expect(Array.from(defaulted.slice(10, 16))).toEqual([0, 0, 0, 0, 0, 0]);

    pipeline.destroy();
  });
});

describe('Enhanced lighting preset and shader support', () => {
  it('enables enhancedLighting, anisotropy, tonemap, atmosphericFog, and contactShadows only in enhanced preset', () => {
    const classic = getRenderPresetConfig('classic');
    const enhanced = getRenderPresetConfig('enhanced');
    expect(classic.enhancedLighting).toBe(false);
    expect(classic.anisotropy).toBe(1);
    expect(classic.tonemap).toBe(false);
    expect(classic.atmosphericFog).toBe(false);
    expect(classic.contactShadows).toBe(false);
    expect(enhanced.enhancedLighting).toBe(true);
    expect(enhanced.anisotropy).toBe(16);
    expect(enhanced.tonemap).toBe(true);
    expect(enhanced.atmosphericFog).toBe(true);
    expect(enhanced.contactShadows).toBe(true);
    expect(BSP_SURFACE_FRAGMENT_SOURCE).toContain('u_enhancedDetail');
    expect(BSP_SURFACE_FRAGMENT_SOURCE).toContain('u_emissiveMap');
    expect(BSP_SURFACE_FRAGMENT_SOURCE).toContain('u_fogColorDensity');
    expect(BSP_SURFACE_FRAGMENT_SOURCE).toContain('valueNoise');
    expect(BSP_SURFACE_FRAGMENT_SOURCE).toContain('caustic');
    expect(MD2_FRAGMENT_SHADER).toContain('u_enhancedDetail');
    expect(MD2_FRAGMENT_SHADER).toContain('u_emissiveMap');
    expect(MD2_FRAGMENT_SHADER).toContain('u_fogColorDensity');
    expect(bspWgsl).toContain('enhancedDetail: f32');
    expect(bspWgsl).toContain('emissiveMap: texture_2d<f32>');
    expect(bspWgsl).toContain('fogColorDensity: vec4<f32>');
    expect(bspWgsl).toContain('valueNoise');
    expect(bspWgsl).toContain('caustic');
    expect(md2Wgsl).toContain('enhancedDetail: f32');
    expect(md2Wgsl).toContain('t_emissive: texture_2d<f32>');
    expect(md2Wgsl).toContain('fogColorDensity: vec4<f32>');
  });
});

describe('WebGPU FrameRenderer parity plumbing', () => {
  beforeEach(() => {
    setupWebGPUMocks();
  });

  function makeContextState(device: GPUDevice) {
    return {
      device,
      context: {
        getCurrentTexture: () => ({ createView: () => ({ label: 'rt' }) }),
      },
      format: 'bgra8unorm' as GPUTextureFormat,
      width: 640,
      height: 480,
      isHeadless: false,
    } as any;
  }

  function makePipelines() {
    return {
      sprite: { isActive: false, setProjection: vi.fn(), begin: vi.fn(), end: vi.fn() },
      skybox: { draw: vi.fn() },
      bsp: { beginFrame: vi.fn(), bind: vi.fn(), drawRange: vi.fn(), draw: vi.fn() },
      md2: { beginFrame: vi.fn(), getMesh: vi.fn(), bind: vi.fn(), draw: vi.fn() },
      postProcess: { render: vi.fn() },
      particles: { render: vi.fn() },
      beam: { render: vi.fn() },
      worldSprite: { render: vi.fn() },
    };
  }

  it('runs postProcess when only waterTint.a > 0 and skips when waterTint.a === 0', () => {
    const device = createMockGPUDevice();
    const pipelines = makePipelines();
    const frameRenderer = new FrameRenderer(makeContextState(device), pipelines as any);
    const camera = new Camera(640, 480);

    frameRenderer.renderFrame({
      camera,
      underwaterWarp: false,
      gamma: 1.0,
      brightness: 1.0,
      waterTint: [0, 0.2, 0.8, 0],
    });
    expect(pipelines.postProcess.render).not.toHaveBeenCalled();

    frameRenderer.renderFrame({
      camera,
      underwaterWarp: false,
      gamma: 1.0,
      brightness: 1.0,
      waterTint: [0, 0.2, 0.8, 0.4],
    });
    expect(pipelines.postProcess.render).toHaveBeenCalledTimes(1);
    expect(pipelines.postProcess.render).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      {
        time: 0,
        strength: 0,
        gamma: 1.0,
        brightness: 1.0,
        waterTint: [0, 0.2, 0.8, 0.4],
        bloomIntensity: 0,
        bloomThreshold: 0.7,
        texelSize: [1 / 640, 1 / 480],
        tonemap: false,
      },
    );

    (pipelines.postProcess.render as ReturnType<typeof vi.fn>).mockClear();
    frameRenderer.renderFrame({
      camera,
      underwaterWarp: false,
      gamma: 1.0,
      brightness: 1.0,
      bloom: true,
      bloomIntensity: 0.45,
    });
    expect(pipelines.postProcess.render).toHaveBeenCalledTimes(1);
    expect(pipelines.postProcess.render).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        bloomIntensity: 0.45,
        bloomThreshold: 0.7,
        texelSize: [1 / 640, 1 / 480],
      }),
    );
  });

  it('invokes beam and worldSprite pipelines even without a world', () => {
    const device = createMockGPUDevice();
    const pipelines = makePipelines();
    const frameRenderer = new FrameRenderer(makeContextState(device), pipelines as any);
    const camera = new Camera(640, 480);
    const beams: Beam[] = [
      { start: { x: 0, y: 0, z: 0 }, end: { x: 10, y: 0, z: 0 }, diameter: 2, color: [1, 0, 0], alpha: 0.5 },
    ];
    const sprites: WorldSprite[] = [
      { origin: { x: 5, y: 0, z: 0 }, width: 8, height: 8, originX: 4, originY: 4, texture: 'sprites/x.pcx', alpha: 1 },
    ];

    frameRenderer.renderFrame({ camera, beams, sprites });

    expect(pipelines.beam.render).toHaveBeenCalledTimes(1);
    expect(pipelines.beam.render.mock.calls[0][2]).toBe(beams);
    expect(pipelines.worldSprite.render).toHaveBeenCalledTimes(1);
    expect(pipelines.worldSprite.render.mock.calls[0][2]).toBe(sprites);
  });

  it('wires shell pass for RF_SHELL_* MD2 entities and skips shell pass for regular MD2 entities', () => {
    const device = createMockGPUDevice();
    const pipelines = makePipelines();
    const mockMesh = { update: vi.fn() };
    pipelines.md2.getMesh.mockReturnValue(mockMesh);
    const frameRenderer = new FrameRenderer(makeContextState(device), pipelines as any);
    const camera = new Camera(640, 480);
    const tex = makeMockWebGPUTexture();
    const world = {
      map: {
        nodes: [],
        planes: [],
        faces: [],
        leafs: [],
        leafLists: { leafFaces: [] },
        models: [],
        texInfo: [],
        vertices: [],
        edges: [],
        surfEdges: [],
        entities: { worldspawn: { properties: {} } },
      },
      surfaces: [],
      textures: new Map([['models/skin.pcx', tex]]),
    } as any;
    const baseEntity = {
      type: 'md2' as const,
      model: { skins: [{ name: 'models/skin.pcx' }], frames: [{}] },
      blend: { frame0: 0, frame1: 0, lerp: 0 },
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      skin: 'models/skin.pcx',
      ambientLight: 0.5,
    };

    const statsPlain = frameRenderer.renderFrame({ camera, world }, [baseEntity as any]);
    expect(pipelines.md2.bind).toHaveBeenCalledTimes(1);
    expect(pipelines.md2.draw).toHaveBeenCalledTimes(1);
    expect(statsPlain.drawCalls).toBe(1);

    pipelines.md2.bind.mockClear();
    pipelines.md2.draw.mockClear();

    const statsShell = frameRenderer.renderFrame({ camera, world }, [
      { ...baseEntity, flags: RF.SHELL_RED | RF.SHELL_DOUBLE } as any,
    ]);
    expect(pipelines.md2.bind).toHaveBeenCalledTimes(2);
    expect(pipelines.md2.draw).toHaveBeenCalledTimes(2);
    expect(pipelines.md2.bind.mock.calls[0][1].shellFlags).toBeUndefined();
    expect(pipelines.md2.bind.mock.calls[1][1].shellFlags).toBe(RF.SHELL_RED | RF.SHELL_DOUBLE);
    expect(pipelines.md2.bind.mock.calls[1][1].tint).toEqual([1, 1, 1, 0.3]);
    expect(statsShell.drawCalls).toBe(2);
  });

  it('creates and disposes beam and worldSprite pipelines in createWebGPURenderer', async () => {
    const renderer = await createWebGPURenderer();
    expect(renderer.pipelines.beam).toBeDefined();
    expect(renderer.pipelines.worldSprite).toBeDefined();
    const beamDispose = vi.spyOn(renderer.pipelines.beam, 'dispose');
    const spriteDispose = vi.spyOn(renderer.pipelines.worldSprite, 'dispose');
    renderer.dispose();
    expect(beamDispose).toHaveBeenCalledTimes(1);
    expect(spriteDispose).toHaveBeenCalledTimes(1);
  });

  it('honors headless options.width and options.height in createWebGPURenderer', async () => {
    const sized = await createWebGPURenderer(undefined, { width: 320, height: 240, headless: true });
    expect(sized.width).toBe(320);
    expect(sized.height).toBe(240);
    sized.dispose();

    const defaulted = await createWebGPURenderer(undefined, { headless: true });
    expect(defaulted.width).toBe(800);
    expect(defaulted.height).toBe(600);
    defaulted.dispose();
  });
});

describe('WebGL & WebGPU MD2 shell uniform plumbing', () => {
  it('binds shell uniforms in WebGL Md2Pipeline without altering non-shell path', () => {
    const gl = createMockWebGL2Context();
    const names = [
      'u_modelViewProjection',
      'u_modelMatrix',
      'u_lightDir',
      'u_ambient',
      'u_tint',
      'u_diffuseMap',
      'u_renderMode',
      'u_solidColor',
      'u_brightness',
      'u_gamma',
      'u_fullbright',
      'u_globalAmbient',
      'u_shellScale',
      'u_shellEnabled',
      'u_shellColor',
    ];
    names.forEach((n) => gl.uniformLocations.set(n, { name: n } as unknown as WebGLUniformLocation));

    expect(MD2_VERTEX_SHADER).toContain('u_shellScale');
    expect(MD2_FRAGMENT_SHADER).toContain('u_shellEnabled');
    expect(MD2_FRAGMENT_SHADER).toContain('u_shellColor');

    const pipeline = new WebGLMd2Pipeline(gl as unknown as WebGL2RenderingContext);
    const cameraState = {
      position: [0, 0, 0] as [number, number, number],
      angles: [0, 0, 0] as [number, number, number],
      fov: 90,
      aspect: 1,
      near: 1,
      far: 1000,
    };

    pipeline.bind({ cameraState });
    expect(gl.uniform1f).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellScale'), 0);
    expect(gl.uniform1i).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellEnabled'), 0);
    expect(gl.uniform3f).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellColor'), 0, 0, 0);

    vi.clearAllMocks();
    pipeline.bind({ cameraState, shellFlags: RF.SHELL_BLUE | RF.SHELL_DOUBLE });
    expect(gl.uniform1f).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellScale'), POWERSUIT_SCALE);
    expect(gl.uniform1i).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellEnabled'), 1);
    expect(gl.uniform3f).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellColor'), 0, 1, 1);

    vi.clearAllMocks();
    pipeline.bind({ cameraState, shellColor: [0.2, 0.4, 0.8], shellScale: 2.5 });
    expect(gl.uniform1f).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellScale'), 2.5);
    expect(gl.uniform1i).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellEnabled'), 1);
    expect(gl.uniform3f).toHaveBeenCalledWith(gl.uniformLocations.get('u_shellColor'), 0.2, 0.4, 0.8);

    pipeline.dispose();
  });

  it('writes aligned shell uniforms and switches to additive shell pipeline in WebGPU Md2Pipeline', () => {
    setupWebGPUMocks();
    const device = createMockGPUDevice();
    const basePipeline = { label: 'md2-pipeline' } as unknown as GPURenderPipeline;
    const shellPipeline = { label: 'md2-shell-pipeline' } as unknown as GPURenderPipeline;
    (device.createRenderPipeline as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(basePipeline)
      .mockReturnValueOnce(shellPipeline);

    expect(md2Wgsl).toContain('shellEnabled: u32');
    expect(md2Wgsl).toContain('shellScale: f32');
    expect(md2Wgsl).toContain('shellColor: vec4<f32>');

    const pipeline = new WebGPUMd2Pipeline(device, 'bgra8unorm', 'depth24plus');
    const shellDesc = (device.createRenderPipeline as ReturnType<typeof vi.fn>).mock.calls[1][0] as GPURenderPipelineDescriptor;
    expect(shellDesc.depthStencil?.depthWriteEnabled).toBe(false);
    const blend = (shellDesc.fragment?.targets[0] as GPUColorTargetState).blend!;
    expect(blend.color.srcFactor).toBe('src-alpha');
    expect(blend.color.dstFactor).toBe('one');

    const pass = createSpyPassEncoder();
    const tex = makeMockWebGPUTexture();
    const cameraState = {
      position: [0, 0, 0] as [number, number, number],
      angles: [0, 0, 0] as [number, number, number],
      fov: 90,
      aspect: 1,
      near: 1,
      far: 1000,
    };
    const dlight = { origin: { x: 10, y: 20, z: 30 }, color: { x: 1, y: 0.5, z: 0.25 }, intensity: 200 };

    pipeline.beginFrame();
    pipeline.bind(pass, { cameraState, dlights: [dlight] }, tex, 0);
    expect(pass.setPipeline).toHaveBeenLastCalledWith(basePipeline);
    const baseBuf = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls[0][2] as ArrayBuffer;
    expect(new Uint32Array(baseBuf)[212 / 4]).toBe(0);
    expect(new Float32Array(baseBuf)[216 / 4]).toBe(0);
    // cameraPosition sits at byte offset 240, fogColorDensity at 256, dlight[0] sits at byte offset 272
    expect(new Float32Array(baseBuf)[272 / 4]).toBe(10);
    expect(new Float32Array(baseBuf)[288 / 4]).toBe(1);
    expect(new Float32Array(baseBuf)[300 / 4]).toBe(200);

    pipeline.bind(pass, { cameraState, shellFlags: RF.SHELL_RED | RF.SHELL_DOUBLE, tint: [1, 1, 1, 0.3], enhancedLighting: true }, tex, 0.5);
    expect(pass.setPipeline).toHaveBeenLastCalledWith(shellPipeline);
    const shellBuf = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls[2][2] as ArrayBuffer;
    expect(new Float32Array(shellBuf)[164 / 4]).toBe(1);
    expect(new Uint32Array(shellBuf)[168 / 4]).toBe(0);
    expect(new Uint32Array(shellBuf)[212 / 4]).toBe(1);
    expect(new Float32Array(shellBuf)[216 / 4]).toBe(POWERSUIT_SCALE);
    expect(Array.from(new Float32Array(shellBuf).slice(224 / 4, 240 / 4))).toEqual([1, 0, 1, 1]);

    pipeline.dispose();
  });
});

describe('ContactShadow WebGL & WebGPU fixes', () => {
  beforeEach(() => {
    setupWebGPUMocks();
  });

  function makeFloorMap(): BspMap {
    return {
      vertices: [[-128, -128, 0], [128, -128, 0], [128, 128, 0], [-128, 128, 0]],
      edges: [{ vertices: [0, 1] }, { vertices: [1, 2] }, { vertices: [2, 3] }, { vertices: [3, 0] }],
      surfEdges: [0, 1, 2, 3],
      planes: [{ normal: [0, 0, 1], dist: 0, type: 2 }],
      faces: [{ planeIndex: 0, side: 0, firstEdge: 0, numEdges: 4, texInfo: 0, styles: [0, 255, 255, 255], lightOffset: 0 }],
      models: [{ mins: [-128, -128, 0], maxs: [128, 128, 0], origin: [0, 0, 0], headNode: -1, firstFace: 0, numFaces: 1 }],
      nodes: [],
      leafs: [{ contents: 0, cluster: 0, area: 0, mins: [-128, -128, 0], maxs: [128, 128, 0], firstLeafFace: 0, numLeafFaces: 1, firstLeafBrush: 0, numLeafBrushes: 0 }],
      leafLists: { leafFaces: [[0]], leafBrushes: [[]] },
    } as unknown as BspMap;
  }

  function makeMonster(): RenderableMd2 {
    const model = {
      header: {} as Md2Model['header'],
      skins: [{ name: 'skin.pcx' }],
      texCoords: [],
      triangles: [],
      glCommands: [],
      frames: [{ name: 'stand1', vertices: [], minBounds: { x: -16, y: -16, z: -24 }, maxBounds: { x: 16, y: 16, z: 32 } }],
    };
    return {
      id: 1,
      type: 'md2',
      model,
      blend: { frame0: 0, frame1: 0, lerp: 0 },
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 24, 1],
    };
  }

  it('ContactShadowPipeline builds WebGPU [0, 1] NDC viewProjection from cameraState and draws one batch', () => {
    const device = createMockGPUDevice();
    const pipeline = new ContactShadowPipeline(device, 'bgra8unorm', 'depth24plus');
    const pass = createSpyPassEncoder();
    const cameraState = {
      position: [0, -100, 40] as [number, number, number],
      angles: [0, 90, 0] as [number, number, number],
      fov: 90,
      aspect: 4 / 3,
      near: 1,
      far: 1000,
    };
    const builder = new WebGPUMatrixBuilder();
    const expectedVp = mat4.create();
    mat4.multiply(expectedVp, builder.buildProjectionMatrix(cameraState), builder.buildViewMatrix(cameraState));

    const bogusGlVp = new Float32Array(16).fill(99);
    const drawCalls = pipeline.render(pass, bogusGlVp, makeFloorMap(), [makeMonster()], cameraState);
    expect(drawCalls).toBe(1);
    const writtenVp = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls[0][2] as Float32Array;
    expect(Array.from(writtenVp)).toEqual(Array.from(expectedVp));
    expect(pass.draw).toHaveBeenCalledWith(6);
    pipeline.dispose();
  });

  it('ContactShadowRenderer restores prior DEPTH_WRITEMASK when initially false', () => {
    const gl = createMockWebGL2Context();
    (gl as any).createVertexArray = vi.fn(() => ({}));
    (gl as any).bindVertexArray = vi.fn();
    (gl as any).createBuffer = vi.fn(() => ({}));
    (gl as any).bindBuffer = vi.fn();
    (gl as any).bufferData = vi.fn();
    (gl as any).enableVertexAttribArray = vi.fn();
    (gl as any).vertexAttribPointer = vi.fn();
    (gl as any).deleteVertexArray = vi.fn();
    (gl as any).deleteBuffer = vi.fn();
    (gl as any).uniformMatrix4fv = vi.fn();
    (gl as any).drawArrays = vi.fn();
    (gl as any).isEnabled = vi.fn(() => false);
    (gl as any).getParameter = vi.fn((pname: number) => (pname === gl.DEPTH_WRITEMASK ? false : null));
    (gl as any).depthMask = vi.fn();
    (gl as any).blendFuncSeparate = vi.fn();
    (gl as any).polygonOffset = vi.fn();
    (gl as any).uniformLocations?.set('u_viewProjection', {});

    const renderer = new ContactShadowRenderer(gl as unknown as WebGL2RenderingContext);
    const drawCalls = renderer.render(new Float32Array(16), makeFloorMap(), [makeMonster()]);
    expect(drawCalls).toBe(1);
    expect((gl as any).depthMask).toHaveBeenNthCalledWith(1, false);
    expect((gl as any).depthMask).toHaveBeenNthCalledWith(2, false);
    renderer.dispose();
  });

  it('WebGPU FrameRenderer recreates intermediateTexture when frame size changes', () => {
    const device = createMockGPUDevice();
    const ctx = {
      device,
      context: { getCurrentTexture: () => ({ createView: () => ({ label: 'rt' }) }) },
      format: 'bgra8unorm' as GPUTextureFormat,
      width: 640,
      height: 480,
    };
    const pipelines = {
      sprite: {},
      skybox: { draw: vi.fn() },
      bsp: { beginFrame: vi.fn(), bind: vi.fn(), drawRange: vi.fn(), draw: vi.fn() },
      md2: { beginFrame: vi.fn(), bind: vi.fn(), draw: vi.fn(), getMesh: vi.fn() },
      postProcess: { render: vi.fn() },
      particles: { render: vi.fn() },
    } as any;
    const frameRenderer = new FrameRenderer(ctx as any, pipelines);
    const camera = new Camera(90, 4 / 3, 1, 1000);

    frameRenderer.renderFrame({ camera, enhancedLighting: true });
    const countAfterFirst = (device.createTexture as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => c[0]?.label === 'intermediate-texture',
    ).length;
    expect(countAfterFirst).toBe(1);

    ctx.width = 800;
    ctx.height = 600;
    frameRenderer.renderFrame({ camera, enhancedLighting: true });
    const intermediateCalls = (device.createTexture as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => c[0]?.label === 'intermediate-texture',
    );
    expect(intermediateCalls.length).toBe(2);
    expect(intermediateCalls[1][0].size).toEqual([800, 600]);
  });
});

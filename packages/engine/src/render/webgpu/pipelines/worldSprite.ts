/**
 * World sprites on WebGPU, matching ref_gl's R_DrawSpriteModel and the WebGL WorldSpriteRenderer:
 * reuses the GPU-free `spriteQuad` geometry. Sprites at alpha 1 are alpha-tested at 0.666 and
 * write depth; sprites with alpha < 1 are alpha-blended (preserving framebuffer alpha) without
 * writing depth. Both paths are depth tested with `cullMode: 'none'`.
 */
import { mat4 } from 'gl-matrix';
import { spriteQuad, type WorldSprite } from '../../worldSprite.js';
import { particleViewBasis } from '../../particleSystem.js';
import { WebGPUMatrixBuilder } from '../../matrix/webgpu.js';
import type { CameraState } from '../../types/camera.js';
import { createClampSampler, type Sampler, type Texture2D } from '../resources.js';
import worldSpriteShader from '../shaders/worldSprite.wgsl?raw';

/** Uniform buffer size: mat4x4 (64) + alpha (4) + alphaTest (4) + pad (8) = 80 bytes. */
export const WORLD_SPRITE_UNIFORM_SIZE = 80;

type Vec = { readonly x: number; readonly y: number; readonly z: number };

interface SpriteDrawRange {
  readonly firstVertex: number;
  readonly texture: Texture2D;
  readonly alpha: number;
  readonly blended: boolean;
}

export class WorldSpriteRenderer {
  private readonly device: GPUDevice;
  private readonly pipelineOpaque: GPURenderPipeline;
  private readonly pipelineBlended: GPURenderPipeline;
  private readonly uniformBindGroupLayout: GPUBindGroupLayout;
  private readonly textureBindGroupLayout: GPUBindGroupLayout;
  private readonly sampler: Sampler;
  private readonly matrixBuilder = new WebGPUMatrixBuilder();
  private readonly tempVpMatrix: mat4 = mat4.create();

  private vertexBuffer: GPUBuffer | null = null;
  private uniformPool: GPUBuffer[] = [];
  private bindGroupPool: GPUBindGroup[] = [];
  private textureBindGroups = new WeakMap<Texture2D, GPUBindGroup>();

  constructor(
    device: GPUDevice,
    format: GPUTextureFormat,
    depthStencilFormat: GPUTextureFormat = 'depth24plus',
  ) {
    this.device = device;
    const module = device.createShaderModule({ code: worldSpriteShader, label: 'world-sprite-shader' });

    this.uniformBindGroupLayout = device.createBindGroupLayout({
      label: 'WorldSprite.UniformBindGroupLayout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.textureBindGroupLayout = device.createBindGroupLayout({
      label: 'WorldSprite.TextureBindGroupLayout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const layout = device.createPipelineLayout({
      label: 'WorldSprite.PipelineLayout',
      bindGroupLayouts: [this.uniformBindGroupLayout, this.textureBindGroupLayout],
    });

    const vertex: GPUVertexState = {
      module,
      entryPoint: 'vertexMain',
      buffers: [
        {
          arrayStride: 20,
          stepMode: 'vertex',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x2' },
          ],
        },
      ],
    };

    const makePipeline = (label: string, blended: boolean) =>
      device.createRenderPipeline({
        label,
        layout,
        vertex,
        fragment: {
          module,
          entryPoint: 'fragmentMain',
          targets: [
            blended
              ? {
                  format,
                  blend: {
                    color: {
                      srcFactor: 'src-alpha',
                      dstFactor: 'one-minus-src-alpha',
                      operation: 'add',
                    },
                    // Keep the render target opaque, matching WebGL's blendFuncSeparate(..., ZERO, ONE).
                    alpha: {
                      srcFactor: 'zero',
                      dstFactor: 'one',
                      operation: 'add',
                    },
                  },
                }
              : { format },
          ],
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'none',
        },
        depthStencil: {
          format: depthStencilFormat,
          depthWriteEnabled: !blended,
          depthCompare: 'less',
        },
      });

    this.pipelineOpaque = makePipeline('WorldSprite.Opaque', false);
    this.pipelineBlended = makePipeline('WorldSprite.Blended', true);
    this.sampler = createClampSampler(device);
  }

  private ensureVertexBuffer(bytes: number): GPUBuffer {
    if (this.vertexBuffer && this.vertexBuffer.size >= bytes) {
      return this.vertexBuffer;
    }
    this.vertexBuffer?.destroy();
    this.vertexBuffer = this.device.createBuffer({
      label: 'world-sprite-vertices',
      size: Math.max(bytes, 1024),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    return this.vertexBuffer;
  }

  private takeUniforms(index: number): { buffer: GPUBuffer; bindGroup: GPUBindGroup } {
    if (!this.uniformPool[index]) {
      const buffer = this.device.createBuffer({
        label: `world-sprite-uniforms-${index}`,
        size: WORLD_SPRITE_UNIFORM_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const bindGroup = this.device.createBindGroup({
        layout: this.uniformBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer } }],
      });
      this.uniformPool[index] = buffer;
      this.bindGroupPool[index] = bindGroup;
    }
    return { buffer: this.uniformPool[index], bindGroup: this.bindGroupPool[index] };
  }

  private textureBindGroupFor(texture: Texture2D): GPUBindGroup {
    let group = this.textureBindGroups.get(texture);
    if (!group) {
      group = this.device.createBindGroup({
        layout: this.textureBindGroupLayout,
        entries: [
          { binding: 0, resource: texture.createView() },
          { binding: 1, resource: this.sampler.sampler },
        ],
      });
      this.textureBindGroups.set(texture, group);
    }
    return group;
  }

  /**
   * Draws world sprites facing the viewer. With `cameraState`, both the matrix and the `(right, up)`
   * basis come from it (matching WebGPU ParticleRenderer); otherwise the given matrix and vectors are used.
   * A sprite whose picture is not present in `textures` is skipped.
   */
  render(
    passEncoder: GPURenderPassEncoder,
    viewProjection: Float32Array,
    sprites: readonly WorldSprite[],
    right: Vec,
    up: Vec,
    textures: ReadonlyMap<string, Texture2D> | undefined,
    cameraState?: CameraState,
  ): void {
    if (!sprites.length || !textures) return;

    let vp: Float32Array = viewProjection;
    let viewRight = right;
    let viewUp = up;
    if (cameraState) {
      const view = this.matrixBuilder.buildViewMatrix(cameraState);
      const proj = this.matrixBuilder.buildProjectionMatrix(cameraState);
      mat4.multiply(this.tempVpMatrix, proj, view);
      vp = this.tempVpMatrix as Float32Array;
      ({ right: viewRight, up: viewUp } = particleViewBasis(cameraState.angles));
    }

    const quads: Float32Array[] = [];
    const draws: SpriteDrawRange[] = [];
    for (const sprite of sprites) {
      const texture = textures.get(sprite.texture);
      if (!texture) continue;
      quads.push(spriteQuad(sprite, viewRight, viewUp));
      draws.push({
        firstVertex: draws.length * 6,
        texture,
        alpha: sprite.alpha,
        blended: sprite.alpha < 1,
      });
    }

    if (!draws.length) return;

    const packed = new Float32Array(quads.length * 30);
    for (let i = 0; i < quads.length; i++) {
      packed.set(quads[i], i * 30);
    }

    const vb = this.ensureVertexBuffer(packed.byteLength);
    this.device.queue.writeBuffer(vb, 0, packed as unknown as BufferSource);

    passEncoder.setVertexBuffer(0, vb);

    for (let i = 0; i < draws.length; i++) {
      const draw = draws[i];
      const { buffer, bindGroup } = this.takeUniforms(i);
      const uniformData = new ArrayBuffer(WORLD_SPRITE_UNIFORM_SIZE);
      const f32 = new Float32Array(uniformData);
      const u32 = new Uint32Array(uniformData);
      f32.set(vp, 0);
      f32[16] = draw.alpha;
      u32[17] = draw.blended ? 0 : 1;
      this.device.queue.writeBuffer(buffer, 0, uniformData);

      passEncoder.setPipeline(draw.blended ? this.pipelineBlended : this.pipelineOpaque);
      passEncoder.setBindGroup(0, bindGroup);
      passEncoder.setBindGroup(1, this.textureBindGroupFor(draw.texture));
      passEncoder.draw(6, 1, draw.firstVertex);
    }
  }

  dispose(): void {
    this.vertexBuffer?.destroy();
    this.vertexBuffer = null;
    for (const buffer of this.uniformPool) {
      buffer.destroy();
    }
    this.uniformPool = [];
    this.bindGroupPool = [];
    this.textureBindGroups = new WeakMap<Texture2D, GPUBindGroup>();
  }
}

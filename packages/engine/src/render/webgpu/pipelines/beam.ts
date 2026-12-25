/**
 * Beams on WebGPU, matching ref_gl's R_DrawBeam and the WebGL BeamRenderer: reuses the GPU-free
 * `beamTriangles` geometry, renders flat RGBA color with src-alpha / one-minus-src-alpha blending
 * (preserving framebuffer alpha), both faces (`cullMode: 'none'`), depth tested without writing depth.
 */
import { mat4 } from 'gl-matrix';
import { beamTriangles, type Beam } from '../../beam.js';
import { WebGPUMatrixBuilder } from '../../matrix/webgpu.js';
import type { CameraState } from '../../types/camera.js';
import beamShader from '../shaders/beam.wgsl?raw';

/** Uniform buffer size: mat4x4 (64 bytes) + vec4 color (16 bytes) = 80 bytes. */
export const BEAM_UNIFORM_SIZE = 80;

interface BeamDrawRange {
  readonly firstVertex: number;
  readonly vertexCount: number;
  readonly color: readonly [number, number, number, number];
}

export class BeamRenderer {
  private readonly device: GPUDevice;
  private readonly pipeline: GPURenderPipeline;
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly matrixBuilder = new WebGPUMatrixBuilder();
  private readonly tempVpMatrix: mat4 = mat4.create();

  private vertexBuffer: GPUBuffer | null = null;
  private uniformPool: GPUBuffer[] = [];
  private bindGroupPool: GPUBindGroup[] = [];

  constructor(
    device: GPUDevice,
    format: GPUTextureFormat,
    depthStencilFormat: GPUTextureFormat = 'depth24plus',
  ) {
    this.device = device;
    const module = device.createShaderModule({ code: beamShader, label: 'beam-shader' });

    this.bindGroupLayout = device.createBindGroupLayout({
      label: 'Beam.BindGroupLayout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const layout = device.createPipelineLayout({
      label: 'Beam.PipelineLayout',
      bindGroupLayouts: [this.bindGroupLayout],
    });

    this.pipeline = device.createRenderPipeline({
      label: 'Beam.Pipeline',
      layout,
      vertex: {
        module,
        entryPoint: 'vertexMain',
        buffers: [
          {
            arrayStride: 12,
            stepMode: 'vertex',
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [
          {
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
          },
        ],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
      },
      depthStencil: {
        format: depthStencilFormat,
        depthWriteEnabled: false,
        depthCompare: 'less',
      },
    });
  }

  private ensureVertexBuffer(bytes: number): GPUBuffer {
    if (this.vertexBuffer && this.vertexBuffer.size >= bytes) {
      return this.vertexBuffer;
    }
    this.vertexBuffer?.destroy();
    this.vertexBuffer = this.device.createBuffer({
      label: 'beam-vertices',
      size: Math.max(bytes, 1024),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    return this.vertexBuffer;
  }

  private takeUniforms(index: number): { buffer: GPUBuffer; bindGroup: GPUBindGroup } {
    if (!this.uniformPool[index]) {
      const buffer = this.device.createBuffer({
        label: `beam-uniforms-${index}`,
        size: BEAM_UNIFORM_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const bindGroup = this.device.createBindGroup({
        layout: this.bindGroupLayout,
        entries: [{ binding: 0, resource: { buffer } }],
      });
      this.uniformPool[index] = buffer;
      this.bindGroupPool[index] = bindGroup;
    }
    return { buffer: this.uniformPool[index], bindGroup: this.bindGroupPool[index] };
  }

  render(
    passEncoder: GPURenderPassEncoder,
    viewProjection: Float32Array,
    beams: readonly Beam[],
    cameraState?: CameraState,
  ): void {
    if (!beams.length) return;

    const meshes: Float32Array[] = [];
    const draws: BeamDrawRange[] = [];
    let totalFloats = 0;

    for (const beam of beams) {
      const tris = beamTriangles(beam);
      if (!tris.length) continue;
      draws.push({
        firstVertex: totalFloats / 3,
        vertexCount: tris.length / 3,
        color: [beam.color[0], beam.color[1], beam.color[2], beam.alpha],
      });
      meshes.push(tris);
      totalFloats += tris.length;
    }

    if (!draws.length) return;

    const packed = new Float32Array(totalFloats);
    let offset = 0;
    for (const tris of meshes) {
      packed.set(tris, offset);
      offset += tris.length;
    }

    const vb = this.ensureVertexBuffer(packed.byteLength);
    this.device.queue.writeBuffer(vb, 0, packed as unknown as BufferSource);

    let vp: Float32Array = viewProjection;
    if (cameraState) {
      const view = this.matrixBuilder.buildViewMatrix(cameraState);
      const proj = this.matrixBuilder.buildProjectionMatrix(cameraState);
      mat4.multiply(this.tempVpMatrix, proj, view);
      vp = this.tempVpMatrix as Float32Array;
    }

    passEncoder.setPipeline(this.pipeline);
    passEncoder.setVertexBuffer(0, vb);

    for (let i = 0; i < draws.length; i++) {
      const draw = draws[i];
      const { buffer, bindGroup } = this.takeUniforms(i);
      const uniformData = new Float32Array(BEAM_UNIFORM_SIZE / 4);
      uniformData.set(vp, 0);
      uniformData[16] = draw.color[0];
      uniformData[17] = draw.color[1];
      uniformData[18] = draw.color[2];
      uniformData[19] = draw.color[3];
      this.device.queue.writeBuffer(buffer, 0, uniformData as unknown as BufferSource);

      passEncoder.setBindGroup(0, bindGroup);
      passEncoder.draw(draw.vertexCount, 1, draw.firstVertex);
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
  }
}

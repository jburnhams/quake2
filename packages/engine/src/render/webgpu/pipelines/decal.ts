/**
 * Batched WebGPU renderer for persistent procedural surface decals (Enhanced mode only).
 * Reuses `DecalSource` / `DecalPool` from decal.ts.
 */
import { mat4 } from 'gl-matrix';
import type { DecalSource } from '../../decal.js';
import { WebGPUMatrixBuilder } from '../../matrix/webgpu.js';
import type { CameraState } from '../../types/camera.js';
import decalShader from '../shaders/decal.wgsl?raw';

const FLOATS_PER_VERTEX = 9;
const VERTS_PER_TRI = 3;

export class DecalPipeline {
  private readonly device: GPUDevice;
  private readonly pipeline: GPURenderPipeline;
  private readonly uniformBuffer: GPUBuffer;
  private readonly bindGroup: GPUBindGroup;
  private readonly matrixBuilder = new WebGPUMatrixBuilder();
  private readonly tempVpMatrix: mat4 = mat4.create();
  private vertexBuffer: GPUBuffer | null = null;

  constructor(
    device: GPUDevice,
    format: GPUTextureFormat,
    depthStencilFormat: GPUTextureFormat = 'depth24plus',
  ) {
    this.device = device;
    const module = device.createShaderModule({
      label: 'decal-shader',
      code: decalShader,
    });

    const bindGroupLayout = device.createBindGroupLayout({
      label: 'Decal.BindGroupLayout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        },
      ],
    });

    this.uniformBuffer = device.createBuffer({
      label: 'decal-uniforms',
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.bindGroup = device.createBindGroup({
      layout: bindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.uniformBuffer } }],
    });

    const layout = device.createPipelineLayout({
      label: 'Decal.PipelineLayout',
      bindGroupLayouts: [bindGroupLayout],
    });

    this.pipeline = device.createRenderPipeline({
      label: 'Decal.Pipeline',
      layout,
      vertex: {
        module,
        entryPoint: 'vertexMain',
        buffers: [
          {
            arrayStride: FLOATS_PER_VERTEX * 4,
            stepMode: 'vertex',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x2' },
              { shaderLocation: 2, offset: 20, format: 'float32x4' },
            ],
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
        depthBias: -2,
        depthBiasSlopeScale: -1,
      },
    });
  }

  private ensureVertexBuffer(bytes: number): GPUBuffer {
    if (this.vertexBuffer && this.vertexBuffer.size >= bytes) {
      return this.vertexBuffer;
    }
    this.vertexBuffer?.destroy();
    this.vertexBuffer = this.device.createBuffer({
      label: 'decal-vertices',
      size: Math.max(bytes, 4096),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    return this.vertexBuffer;
  }

  render(
    passEncoder: GPURenderPassEncoder,
    viewProjection: Float32Array,
    decals: DecalSource,
    timeSeconds: number,
    cameraState?: CameraState,
  ): number {
    const verts = decals.buildVertices(timeSeconds);
    const vertCount = verts.length / FLOATS_PER_VERTEX;
    if (vertCount < VERTS_PER_TRI) return 0;

    let vp: Float32Array = viewProjection;
    if (cameraState) {
      const view = this.matrixBuilder.buildViewMatrix(cameraState);
      const proj = this.matrixBuilder.buildProjectionMatrix(cameraState);
      mat4.multiply(this.tempVpMatrix, proj, view);
      vp = this.tempVpMatrix as Float32Array;
    }

    const vb = this.ensureVertexBuffer(verts.byteLength);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, vp as unknown as BufferSource);
    this.device.queue.writeBuffer(vb, 0, verts as unknown as BufferSource);

    passEncoder.setPipeline(this.pipeline);
    passEncoder.setBindGroup(0, this.bindGroup);
    passEncoder.setVertexBuffer(0, vb);
    passEncoder.draw(vertCount);
    return 1;
  }

  dispose(): void {
    this.vertexBuffer?.destroy();
    this.uniformBuffer.destroy();
  }
}

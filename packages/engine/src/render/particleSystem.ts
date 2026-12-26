import { Vec3, angleVectors } from '@quake2ts/shared';
import { IndexBuffer, VertexArray, VertexBuffer } from './resources.js';
import { ShaderProgram } from './shaderProgram.js';
import { RandomGenerator } from '@quake2ts/shared';
import { CameraState } from './types/camera.js';
import { WebGLMatrixBuilder } from './matrix/webgl.js';
import { buildMatrices } from './matrix/builders.js';

export type ParticleBlendMode = 'alpha' | 'additive';

export interface ParticleSpawnOptions {
  readonly position: Vec3;
  readonly velocity?: Vec3;
  readonly color?: readonly [number, number, number, number];
  readonly size?: number;
  readonly lifetime: number;
  readonly gravity?: number;
  readonly damping?: number;
  readonly bounce?: number;
  readonly blendMode?: ParticleBlendMode;
  /**
   * When true, fades alpha from 1 to 0 across the lifetime instead of remaining constant.
   */
  readonly fade?: boolean;
  /**
   * Texture index to use for the particle. If undefined, uses the default (0).
   */
  readonly textureIndex?: number;
}

export interface ParticleSimulationOptions {
  readonly floorZ?: number;
}

export interface ParticleMeshBatch {
  readonly blendMode: ParticleBlendMode;
  /** The texture the batch's particles name (0, the default, is the soft dot). */
  readonly textureIndex: number;
  /** First index and index count, in the mesh's index buffer. */
  readonly start: number;
  readonly count: number;
}

export interface ParticleMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly batches: readonly ParticleMeshBatch[];
}

const DEFAULT_COLOR: [number, number, number, number] = [1, 1, 1, 1];

export class ParticleSystem {
  readonly maxParticles: number;
  readonly rng: RandomGenerator;

  private readonly alive: Uint8Array;
  private readonly positionX: Float32Array;
  private readonly positionY: Float32Array;
  private readonly positionZ: Float32Array;
  private readonly velocityX: Float32Array;
  private readonly velocityY: Float32Array;
  private readonly velocityZ: Float32Array;
  private readonly colorR: Float32Array;
  private readonly colorG: Float32Array;
  private readonly colorB: Float32Array;
  private readonly colorA: Float32Array;
  private readonly size: Float32Array;
  private readonly lifetime: Float32Array;
  private readonly remaining: Float32Array;
  private readonly gravity: Float32Array;
  private readonly damping: Float32Array;
  private readonly bounce: Float32Array;
  private readonly fade: Uint8Array;
  private readonly blendMode: Uint8Array; // 0 alpha, 1 additive
  private readonly textureIndex: Int16Array;

  constructor(maxParticles: number, rng: RandomGenerator) {
    this.maxParticles = maxParticles;
    this.rng = rng;
    this.alive = new Uint8Array(maxParticles);
    this.positionX = new Float32Array(maxParticles);
    this.positionY = new Float32Array(maxParticles);
    this.positionZ = new Float32Array(maxParticles);
    this.velocityX = new Float32Array(maxParticles);
    this.velocityY = new Float32Array(maxParticles);
    this.velocityZ = new Float32Array(maxParticles);
    this.colorR = new Float32Array(maxParticles);
    this.colorG = new Float32Array(maxParticles);
    this.colorB = new Float32Array(maxParticles);
    this.colorA = new Float32Array(maxParticles);
    this.size = new Float32Array(maxParticles);
    this.lifetime = new Float32Array(maxParticles);
    this.remaining = new Float32Array(maxParticles);
    this.gravity = new Float32Array(maxParticles);
    this.damping = new Float32Array(maxParticles);
    this.bounce = new Float32Array(maxParticles);
    this.fade = new Uint8Array(maxParticles);
    this.blendMode = new Uint8Array(maxParticles);
    this.textureIndex = new Int16Array(maxParticles);
  }

  spawn(options: ParticleSpawnOptions): number | null {
    const index = this.findFreeSlot();
    if (index === -1) {
      return null;
    }

    const color = options.color ?? DEFAULT_COLOR;
    const velocity = options.velocity ?? { x: 0, y: 0, z: 0 };

    this.alive[index] = 1;
    this.positionX[index] = options.position.x;
    this.positionY[index] = options.position.y;
    this.positionZ[index] = options.position.z;
    this.velocityX[index] = velocity.x;
    this.velocityY[index] = velocity.y;
    this.velocityZ[index] = velocity.z;
    this.colorR[index] = color[0];
    this.colorG[index] = color[1];
    this.colorB[index] = color[2];
    this.colorA[index] = color[3];
    this.size[index] = options.size ?? 2.5;
    this.lifetime[index] = options.lifetime;
    this.remaining[index] = options.lifetime;
    this.gravity[index] = options.gravity ?? 800;
    this.damping[index] = options.damping ?? 0;
    this.bounce[index] = options.bounce ?? 0.25;
    this.fade[index] = options.fade ? 1 : 0;
    this.blendMode[index] = options.blendMode === 'additive' ? 1 : 0;
    this.textureIndex[index] = options.textureIndex ?? 0;

    return index;
  }

  update(dt: number, options: ParticleSimulationOptions = {}): void {
    const floorZ = options.floorZ ?? -Infinity;
    for (let i = 0; i < this.maxParticles; i += 1) {
      if (!this.alive[i]) {
        continue;
      }

      this.remaining[i] -= dt;
      if (this.remaining[i] <= 0) {
        this.alive[i] = 0;
        continue;
      }

      const damping = Math.max(0, 1 - this.damping[i] * dt);
      this.velocityX[i] *= damping;
      this.velocityY[i] *= damping;
      this.velocityZ[i] = this.velocityZ[i] * damping - this.gravity[i] * dt;

      this.positionX[i] += this.velocityX[i] * dt;
      this.positionY[i] += this.velocityY[i] * dt;
      this.positionZ[i] += this.velocityZ[i] * dt;

      if (this.positionZ[i] < floorZ) {
        this.positionZ[i] = floorZ;
        this.velocityZ[i] = -this.velocityZ[i] * this.bounce[i];
        this.velocityX[i] *= 0.7;
        this.velocityY[i] *= 0.7;
      }
    }
  }

  killAll(): void {
    this.alive.fill(0);
    this.searchFrom = 0;
  }

  aliveCount(): number {
    let count = 0;
    for (let i = 0; i < this.maxParticles; i += 1) {
      if (this.alive[i]) {
        count += 1;
      }
    }
    return count;
  }

  getState(index: number): {
    readonly alive: boolean;
    readonly position: Vec3;
    readonly velocity: Vec3;
    readonly remaining: number;
    readonly lifetime: number;
    readonly fade: boolean;
    readonly color: readonly [number, number, number, number];
    readonly size: number;
    readonly blendMode: ParticleBlendMode;
    readonly textureIndex: number;
  } {
    return {
      alive: this.alive[index] === 1,
      position: {
        x: this.positionX[index],
        y: this.positionY[index],
        z: this.positionZ[index],
      },
      velocity: {
        x: this.velocityX[index],
        y: this.velocityY[index],
        z: this.velocityZ[index],
      },
      remaining: this.remaining[index],
      lifetime: this.lifetime[index],
      fade: this.fade[index] === 1,
      color: [this.colorR[index], this.colorG[index], this.colorB[index], this.colorA[index]],
      size: this.size[index],
      blendMode: this.blendMode[index] === 1 ? 'additive' : 'alpha',
      textureIndex: this.textureIndex[index],
    };
  }

  /**
   * The camera-facing quads both backends draw: four vertices a particle (position, uv, colour
   * with the fade applied), alpha-blended batches first, then additive ones, each split by texture.
   */
  buildMesh(viewRight: Vec3, viewUp: Vec3): ParticleMesh {
    const vertices: number[] = [];
    const indices: number[] = [];
    const batches: ParticleMeshBatch[] = [];

    const buildBatches = (mode: ParticleBlendMode): void => {
      const order: number[] = [];
      for (let i = 0; i < this.maxParticles; i += 1) {
        if (this.alive[i] && (mode === 'additive' ? 1 : 0) === this.blendMode[i]) order.push(i);
      }
      order.sort((a, b) => this.textureIndex[a] - this.textureIndex[b] || a - b);
      let batchStart = indices.length;
      for (let n = 0; n < order.length; n += 1) {
        const i = order[n];
        const baseVertex = vertices.length / 9;
        const size = this.size[i] * 0.5;
        const fade = this.fade[i] ? Math.max(this.remaining[i] / this.lifetime[i], 0) : 1;
        const colorScale = this.blendMode[i] === 1 ? 1.2 : 1;

        const cR = this.colorR[i] * colorScale;
        const cG = this.colorG[i] * colorScale;
        const cB = this.colorB[i] * colorScale;
        const cA = this.colorA[i] * fade;

        const px = this.positionX[i];
        const py = this.positionY[i];
        const pz = this.positionZ[i];

        const rightX = viewRight.x * size;
        const rightY = viewRight.y * size;
        const rightZ = viewRight.z * size;
        const upX = viewUp.x * size;
        const upY = viewUp.y * size;
        const upZ = viewUp.z * size;

        const corners: readonly Vec3[] = [
          { x: px - rightX - upX, y: py - rightY - upY, z: pz - rightZ - upZ },
          { x: px + rightX - upX, y: py + rightY - upY, z: pz + rightZ - upZ },
          { x: px - rightX + upX, y: py - rightY + upY, z: pz - rightZ + upZ },
          { x: px + rightX + upX, y: py + rightY + upY, z: pz + rightZ + upZ },
        ];

        const uvs: readonly [number, number][] = [
          [0, 1],
          [1, 1],
          [0, 0],
          [1, 0],
        ];

        corners.forEach((corner, cornerIndex) => {
          vertices.push(
            corner.x,
            corner.y,
            corner.z,
            uvs[cornerIndex]?.[0] ?? 0,
            uvs[cornerIndex]?.[1] ?? 0,
            cR,
            cG,
            cB,
            cA
          );
        });

        indices.push(baseVertex, baseVertex + 1, baseVertex + 2, baseVertex + 2, baseVertex + 1, baseVertex + 3);
        const next = order[n + 1];
        if (next === undefined || this.textureIndex[next] !== this.textureIndex[i]) {
          batches.push({ blendMode: mode, textureIndex: this.textureIndex[i], start: batchStart, count: indices.length - batchStart });
          batchStart = indices.length;
        }
      }
    };

    buildBatches('alpha');
    buildBatches('additive');

    return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices), batches };
  }

  /**
   * Where the search for a free slot starts: after the last slot taken, so refilling the system
   * (killAll, then a spawn for each particle a client drew) is linear, not quadratic.
   */
  private searchFrom = 0;

  private findFreeSlot(): number {
    const n = this.maxParticles;
    for (let k = 0; k < n; k += 1) {
      const i = (this.searchFrom + k) % n;
      if (!this.alive[i]) {
        this.searchFrom = (i + 1) % n;
        return i;
      }
    }
    return -1;
  }
}

/**
 * The view's right and up vectors in world space, from the camera's Quake angles (AngleVectors,
 * as ref_gl's GL_DrawParticles takes vright and vup), so a particle quad faces the camera in
 * every backend whatever its matrix conventions.
 */
export function particleViewBasis(angles: ArrayLike<number>): { right: Vec3; up: Vec3 } {
  const { right, up } = angleVectors({ x: angles[0] ?? 0, y: angles[1] ?? 0, z: angles[2] ?? 0 });
  return { right, up };
}

export const PARTICLE_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in vec4 a_color;

uniform mat4 u_viewProjection;

out vec2 v_uv;
out vec4 v_color;

void main() {
  v_uv = a_uv;
  v_color = a_color;
  gl_Position = u_viewProjection * vec4(a_position, 1.0);
}`;

export const PARTICLE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
in vec4 v_color;

uniform float u_enhanced;

out vec4 o_color;

void main() {
  float dist = distance(v_uv, vec2(0.5));
  if (u_enhanced > 0.5) {
    float softMask = clamp(1.0 - dist * 2.0, 0.0, 1.0);
    float halo = softMask * softMask;
    float core = exp(-dist * dist * 28.0) * smoothstep(0.5, 0.32, dist);
    float maxC = max(max(v_color.r, v_color.g), v_color.b);
    vec3 rgb = v_color.rgb + vec3(0.35 * core * maxC);
    float alpha = v_color.a * clamp(halo * 0.72 + core * 0.45, 0.0, 1.0);
    o_color = vec4(rgb, alpha);
    return;
  }
  float alpha = v_color.a * (1.0 - smoothstep(0.35, 0.5, dist));
  o_color = vec4(v_color.rgb, alpha);
}`;

export interface ParticleRenderOptions {
  readonly cameraState: CameraState; // Required for native coordinate system rendering
  readonly viewProjection?: Float32List; // Optional override, prefer CameraState
  readonly viewRight?: Vec3; // Optional override, extracted from view matrix if not provided
  readonly viewUp?: Vec3; // Optional override, extracted from view matrix if not provided
  /** The particles to draw instead of the system the renderer was made with. */
  readonly system?: ParticleSystem;
  /** Soft radial halo and hot core when Enhanced lighting is active. */
  readonly enhancedLighting?: boolean;
}

export class ParticleRenderer {
  readonly gl: WebGL2RenderingContext;
  readonly program: ShaderProgram;
  readonly system: ParticleSystem;
  readonly vertexBuffer: VertexBuffer;
  readonly indexBuffer: IndexBuffer;
  readonly vertexArray: VertexArray;
  private matrixBuilder = new WebGLMatrixBuilder();

  private vertexCapacity = 0;
  private indexCapacity = 0;

  constructor(gl: WebGL2RenderingContext, system: ParticleSystem) {
    this.gl = gl;
    this.system = system;
    this.program = ShaderProgram.create(gl, { vertex: PARTICLE_VERTEX_SHADER, fragment: PARTICLE_FRAGMENT_SHADER });
    this.vertexBuffer = new VertexBuffer(gl, gl.DYNAMIC_DRAW);
    this.indexBuffer = new IndexBuffer(gl, gl.DYNAMIC_DRAW);
    this.vertexArray = new VertexArray(gl);
    this.vertexArray.configureAttributes(
      [
        { index: 0, size: 3, type: gl.FLOAT, stride: 36, offset: 0 },
        { index: 1, size: 2, type: gl.FLOAT, stride: 36, offset: 12 },
        { index: 2, size: 4, type: gl.FLOAT, stride: 36, offset: 20 },
      ],
      this.vertexBuffer
    );
  }

  get shaderSize(): number {
    return this.program.sourceSize;
  }

  render(options: ParticleRenderOptions): void {
    const {
      cameraState,
      viewProjection: overrideVp,
      viewRight: overrideRight,
      viewUp: overrideUp
    } = options;

    // Build matrices and extract vectors from CameraState unless override provided
    let vp: Float32List;
    let viewRight: Vec3;
    let viewUp: Vec3;

    if (overrideVp) {
      vp = overrideVp;
      // If overrides provided, must provide all of them
      if (!overrideRight || !overrideUp) {
        throw new Error('If viewProjection is overridden, viewRight and viewUp must also be provided');
      }
      viewRight = overrideRight;
      viewUp = overrideUp;
    } else {
      const matrices = buildMatrices(this.matrixBuilder, cameraState);
      vp = matrices.viewProjection as Float32Array;
      ({ right: viewRight, up: viewUp } = particleViewBasis(cameraState.angles));
    }

    const mesh = (options.system ?? this.system).buildMesh(viewRight, viewUp);
    if (mesh.indices.length === 0) {
      return;
    }

    const vertexData = mesh.vertices as unknown as BufferSource;
    if (mesh.vertices.byteLength > this.vertexCapacity) {
      this.vertexCapacity = mesh.vertices.byteLength;
      this.vertexBuffer.upload(vertexData, this.gl.DYNAMIC_DRAW);
    } else {
      this.vertexBuffer.update(vertexData);
    }

    const indexData = mesh.indices as unknown as BufferSource;
    if (mesh.indices.byteLength > this.indexCapacity) {
      this.indexCapacity = mesh.indices.byteLength;
      this.indexBuffer.upload(indexData, this.gl.DYNAMIC_DRAW);
    } else {
      this.indexBuffer.update(indexData);
    }

    // Particles are depth tested against the world but write no depth, and blend without
    // touching the framebuffer's alpha, as every other translucent draw here does.
    this.gl.enable(this.gl.DEPTH_TEST);
    this.gl.depthMask(false);
    this.gl.enable(this.gl.BLEND);
    this.program.use();
    const vpLoc = this.program.getUniformLocation('u_viewProjection');
    this.gl.uniformMatrix4fv(vpLoc, false, vp);
    const enhLoc = this.program.getUniformLocation('u_enhanced');
    if (enhLoc !== null && typeof this.gl.uniform1f === 'function') {
      this.gl.uniform1f(enhLoc, options.enhancedLighting ? 1.0 : 0.0);
    }
    // The element buffer binding belongs to the bound vertex array; the upload above may have
    // bound it to another one, so bind it again with this one.
    this.vertexArray.bind();
    this.indexBuffer.bind();

    for (const batch of mesh.batches) {
      const gl = this.gl;
      if (batch.blendMode === 'additive') {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
      } else {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
      }
      this.gl.drawElements(this.gl.TRIANGLES, batch.count, this.gl.UNSIGNED_SHORT, batch.start * 2);
    }

    this.gl.disable(this.gl.BLEND);
    this.gl.depthMask(true);
  }

  dispose(): void {
    this.program.dispose();
    this.vertexBuffer.dispose();
    this.indexBuffer.dispose();
    this.vertexArray.dispose();
  }
}

export interface ParticleEffectContext {
  readonly system: ParticleSystem;
  readonly origin: Vec3;
  readonly normal?: Vec3;
  readonly direction?: Vec3;
}

export function spawnBulletImpact(context: ParticleEffectContext): void {
  const { system, origin, normal = { x: 0, y: 0, z: 1 } } = context;
  for (let i = 0; i < 12; i += 1) {
    const speed = 200 + system.rng.frandom() * 180;
    const spread = system.rng.frandom() * 0.35;
    system.spawn({
      position: origin,
      velocity: {
        x: normal.x * speed + (system.rng.frandom() - 0.5) * 80,
        y: normal.y * speed + (system.rng.frandom() - 0.5) * 80,
        z: Math.max(normal.z * speed, 120) + spread * 80,
      },
      color: [1, 0.8, 0.4, 1],
      size: 2.5,
      lifetime: 0.45 + system.rng.frandom() * 0.1,
      gravity: 600,
      damping: 2,
      bounce: 0.45,
      blendMode: 'additive',
      fade: true,
    });
  }

  for (let i = 0; i < 8; i += 1) {
    system.spawn({
      position: origin,
      velocity: { x: (system.rng.frandom() - 0.5) * 40, y: (system.rng.frandom() - 0.5) * 40, z: 80 + system.rng.frandom() * 40 },
      color: [0.45, 0.45, 0.45, 0.75],
      size: 6,
      lifetime: 0.6,
      gravity: 200,
      damping: 4,
      bounce: 0.15,
      blendMode: 'alpha',
      fade: true,
    });
  }
}

export function spawnExplosion(context: ParticleEffectContext): void {
  const { system, origin } = context;
  for (let i = 0; i < 40; i += 1) {
    const theta = system.rng.frandom() * Math.PI * 2;
    const phi = Math.acos(2 * system.rng.frandom() - 1);
    const speed = 220 + system.rng.frandom() * 260;
    const dir = {
      x: Math.sin(phi) * Math.cos(theta),
      y: Math.sin(phi) * Math.sin(theta),
      z: Math.cos(phi),
    };
    system.spawn({
      position: origin,
      velocity: { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed },
      color: [1, 0.6, 0.2, 1],
      size: 5,
      lifetime: 0.9,
      gravity: 700,
      damping: 1,
      bounce: 0.35,
      blendMode: 'additive',
      fade: true,
    });
  }

  for (let i = 0; i < 16; i += 1) {
    system.spawn({
      position: origin,
      velocity: { x: (system.rng.frandom() - 0.5) * 30, y: (system.rng.frandom() - 0.5) * 30, z: 120 + system.rng.frandom() * 120 },
      color: [0.25, 0.25, 0.25, 0.9],
      size: 12,
      lifetime: 1.2,
      gravity: 300,
      damping: 3,
      blendMode: 'alpha',
      fade: true,
    });
  }
}

export function spawnBlood(context: ParticleEffectContext): void {
  const { system, origin, direction = { x: 0, y: 0, z: 1 } } = context;
  for (let i = 0; i < 24; i += 1) {
    const speed = 120 + system.rng.frandom() * 180;
    system.spawn({
      position: origin,
      velocity: {
        x: direction.x * speed + (system.rng.frandom() - 0.5) * 70,
        y: direction.y * speed + (system.rng.frandom() - 0.5) * 70,
        z: direction.z * speed + system.rng.frandom() * 80,
      },
      color: [0.6, 0, 0, 0.95],
      size: 3,
      lifetime: 0.8,
      gravity: 900,
      damping: 1,
      bounce: 0.2,
      blendMode: 'alpha',
      fade: true,
    });
  }
}

export function spawnTeleportFlash(context: ParticleEffectContext): void {
  const { system, origin } = context;
  for (let i = 0; i < 30; i += 1) {
    const angle = system.rng.frandom() * Math.PI * 2;
    const radius = 8 + system.rng.frandom() * 8;
    system.spawn({
      position: origin,
      velocity: { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, z: 100 + system.rng.frandom() * 80 },
      color: [0.4, 0.6, 1, 0.9],
      size: 4,
      lifetime: 0.5,
      gravity: 300,
      damping: 2,
      blendMode: 'additive',
      fade: true,
    });
  }
}

export function spawnMuzzleFlash(context: ParticleEffectContext): void {
  const { system, origin, direction = { x: 1, y: 0, z: 0 } } = context;
  for (let i = 0; i < 10; i += 1) {
    const speed = 350 + system.rng.frandom() * 100;
    system.spawn({
      position: origin,
      velocity: {
        x: direction.x * speed + (system.rng.frandom() - 0.5) * 30,
        y: direction.y * speed + (system.rng.frandom() - 0.5) * 30,
        z: direction.z * speed + (system.rng.frandom() - 0.5) * 30,
      },
      color: [1, 0.8, 0.3, 1],
      size: 3,
      lifetime: 0.25,
      gravity: 200,
      damping: 1,
      blendMode: 'additive',
      fade: true,
    });
  }
}

export function spawnTrail(context: ParticleEffectContext): void {
  const { system, origin, direction = { x: 0, y: 0, z: 0 } } = context;
  for (let i = 0; i < 6; i += 1) {
    system.spawn({
      position: {
        x: origin.x + direction.x * i * 2,
        y: origin.y + direction.y * i * 2,
        z: origin.z + direction.z * i * 2,
      },
      velocity: { x: (system.rng.frandom() - 0.5) * 15, y: (system.rng.frandom() - 0.5) * 15, z: 20 + system.rng.frandom() * 15 },
      color: [0.6, 0.6, 0.6, 0.8],
      size: 2.2,
      lifetime: 0.6,
      gravity: 200,
      damping: 1.5,
      blendMode: 'alpha',
      fade: true,
    });
  }
}

export function spawnSplash(context: ParticleEffectContext): void {
    const { system, origin, normal = { x: 0, y: 0, z: 1 } } = context;
    for (let i = 0; i < 30; i += 1) {
        const speed = 100 + system.rng.frandom() * 150;
        system.spawn({
            position: origin,
            velocity: {
                x: normal.x * speed + (system.rng.frandom() - 0.5) * 80,
                y: normal.y * speed + (system.rng.frandom() - 0.5) * 80,
                z: 100 + system.rng.frandom() * 120,
            },
            color: [0.5, 0.6, 0.8, 0.5],
            size: 3,
            lifetime: 0.5 + system.rng.frandom() * 0.3,
            gravity: 800,
            damping: 1.5,
            blendMode: 'alpha',
            fade: true,
        });
    }
}

export function spawnSteam(context: ParticleEffectContext): void {
    const { system, origin } = context;
    for (let i = 0; i < 8; i += 1) {
        system.spawn({
            position: {
                x: origin.x + (system.rng.frandom() - 0.5) * 10,
                y: origin.y + (system.rng.frandom() - 0.5) * 10,
                z: origin.z + (system.rng.frandom() - 0.5) * 10,
            },
            velocity: {
                x: (system.rng.frandom() - 0.5) * 20,
                y: (system.rng.frandom() - 0.5) * 20,
                z: 40 + system.rng.frandom() * 20,
            },
            color: [0.8, 0.8, 0.8, 0.3],
            size: 5 + system.rng.frandom() * 4,
            lifetime: 1.5 + system.rng.frandom() * 0.5,
            gravity: -50, // Negative gravity for rising steam
            damping: 0.5,
            blendMode: 'alpha',
            fade: true,
        });
    }
}

// ============================================================================
// New Particle Helpers for Weapon Impacts & Effects
// ============================================================================

export interface RailTrailContext {
  readonly system: ParticleSystem;
  readonly start: Vec3;
  readonly end: Vec3;
}

export function spawnRailTrail(context: RailTrailContext): void {
    const { system, start, end } = context;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dz = end.z - start.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (dist < 1) return;

    // Normalize direction
    const dir = { x: dx / dist, y: dy / dist, z: dz / dist };

    // Core trail particles
    const step = 8; // Density
    for (let d = 0; d < dist; d += step) {
        const x = start.x + dir.x * d;
        const y = start.y + dir.y * d;
        const z = start.z + dir.z * d;

        // Spiral effect
        // d acts as "time" or distance along axis
        // We want a spiral around the axis.
        // For simplicity, let's just do a glowing core + some random jitter for now.
        // A true spiral requires constructing perpendicular vectors.

        // Inner blue core
        system.spawn({
            position: { x, y, z },
            velocity: { x: 0, y: 0, z: 0 }, // Static
            color: [0.4, 0.4, 1, 0.8],
            size: 2,
            lifetime: 0.6,
            blendMode: 'additive',
            fade: true
        });

        // Outer spiral/jitter
        const radius = 3;
        const theta = d * 0.5; // Twist
        // This is not a true spiral around the vector, but simple jitter around point
        // To do true spiral, we need basis vectors.
        // For now, simple jitter is "good enough" for Quake 2 feel usually.
        // Or we can try to improve visuals later.
        system.spawn({
            position: {
                x: x + (system.rng.frandom() - 0.5) * 6,
                y: y + (system.rng.frandom() - 0.5) * 6,
                z: z + (system.rng.frandom() - 0.5) * 6
            },
            velocity: {
                x: (system.rng.frandom() - 0.5) * 10,
                y: (system.rng.frandom() - 0.5) * 10,
                z: (system.rng.frandom() - 0.5) * 10
            },
            color: [0.1, 0.1, 0.8, 0.6],
            size: 3,
            lifetime: 0.8 + system.rng.frandom() * 0.2,
            blendMode: 'additive',
            fade: true
        });
    }
}

export interface SparksContext extends ParticleEffectContext {
    readonly count?: number;
    readonly color?: readonly [number, number, number, number];
}

export function spawnSparks(context: SparksContext): void {
    const { system, origin, normal = { x: 0, y: 0, z: 1 }, count = 12, color = [1, 0.9, 0.2, 1] } = context;

    for (let i = 0; i < count; i++) {
        const speed = 100 + system.rng.frandom() * 200;
        const spread = 0.5;

        system.spawn({
            position: origin,
            velocity: {
                x: normal.x * speed + (system.rng.frandom() - 0.5) * 100 * spread,
                y: normal.y * speed + (system.rng.frandom() - 0.5) * 100 * spread,
                z: normal.z * speed + (system.rng.frandom() - 0.5) * 100 * spread
            },
            color: color,
            size: 1.5,
            lifetime: 0.3 + system.rng.frandom() * 0.2,
            gravity: 800,
            bounce: 0.5,
            damping: 1,
            blendMode: 'additive',
            fade: true
        });
    }
}

export interface BlasterImpactContext extends ParticleEffectContext {
    readonly color?: readonly [number, number, number, number];
}

export function spawnBlasterImpact(context: BlasterImpactContext): void {
    const { system, origin, normal = { x: 0, y: 0, z: 1 }, color = [1, 0.8, 0.0, 1] } = context;

    // Flash
    system.spawn({
        position: origin,
        velocity: { x: 0, y: 0, z: 0 },
        color: color,
        size: 8,
        lifetime: 0.2,
        blendMode: 'additive',
        fade: true
    });

    // Sparks
    for (let i = 0; i < 8; i++) {
         const speed = 150 + system.rng.frandom() * 150;
         system.spawn({
            position: origin,
            velocity: {
                x: normal.x * speed + (system.rng.frandom() - 0.5) * 120,
                y: normal.y * speed + (system.rng.frandom() - 0.5) * 120,
                z: normal.z * speed + (system.rng.frandom() - 0.5) * 120
            },
            color: color,
            size: 2,
            lifetime: 0.4 + system.rng.frandom() * 0.2,
            gravity: 400,
            blendMode: 'additive',
            fade: true
         });
    }
}

export function spawnBfgExplosion(context: ParticleEffectContext): void {
    const { system, origin } = context;

    // Core Flash
    system.spawn({
        position: origin,
        velocity: { x: 0, y: 0, z: 0 },
        color: [0.2, 1.0, 0.2, 1], // Green
        size: 30,
        lifetime: 0.5,
        blendMode: 'additive',
        fade: true
    });

    // Radiating green rays/particles
    for (let i = 0; i < 60; i++) {
        const theta = system.rng.frandom() * Math.PI * 2;
        const phi = Math.acos(2 * system.rng.frandom() - 1);
        const speed = 300 + system.rng.frandom() * 400;
        const dir = {
            x: Math.sin(phi) * Math.cos(theta),
            y: Math.sin(phi) * Math.sin(theta),
            z: Math.cos(phi),
        };

        system.spawn({
            position: origin,
            velocity: { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed },
            color: [0.2, 1.0, 0.2, 0.8],
            size: 4,
            lifetime: 1.0,
            gravity: 100, // Low gravity
            damping: 1,
            blendMode: 'additive',
            fade: true
        });
    }
}

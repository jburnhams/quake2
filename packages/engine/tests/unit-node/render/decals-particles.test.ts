import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RandomGenerator, TempEntity } from '@quake2ts/shared';
import { createMockGPUDevice, setupWebGPUMocks } from '@quake2ts/test-utils/src/engine/mocks/webgpu';
import { createMockWebGL2Context } from '@quake2ts/test-utils';
import type { BspMap } from '../../../src/assets/bsp.js';
import {
  DecalKind,
  DecalPool,
  DecalRenderer,
  clipDecalPolygonToFace,
  findImpactSurface,
  mapTempEntityToDecal,
} from '../../../src/render/decal.js';
import { DecalPipeline } from '../../../src/render/webgpu/pipelines/decal.js';
import { ParticleRenderer, ParticleSystem } from '../../../src/render/particleSystem.js';
import { ParticleRenderer as WebGPUParticleRenderer } from '../../../src/render/webgpu/pipelines/particleSystem.js';

function makeWallAndFloorMap(options?: { wallFlags?: number; floorFlags?: number }): BspMap {
  // Single leaf (headNode = -1) with wall at x=0 facing +x (verts 0..3) and floor at z=0 facing +z (verts 4..7).
  return {
    vertices: [
      [0, -64, 0],
      [0, 64, 0],
      [0, 64, 128],
      [0, -64, 128],
      [-64, -64, 0],
      [64, -64, 0],
      [64, 64, 0],
      [-64, 64, 0],
    ],
    edges: [
      { vertices: [0, 1] },
      { vertices: [1, 2] },
      { vertices: [2, 3] },
      { vertices: [3, 0] },
      { vertices: [4, 5] },
      { vertices: [5, 6] },
      { vertices: [6, 7] },
      { vertices: [7, 4] },
    ],
    surfEdges: [0, 1, 2, 3, 4, 5, 6, 7],
    planes: [
      { normal: [1, 0, 0], dist: 0, type: 0 },
      { normal: [0, 0, 1], dist: 0, type: 2 },
    ],
    texInfo: [
      { flags: options?.wallFlags ?? 0 },
      { flags: options?.floorFlags ?? 0 },
    ],
    faces: [
      { planeIndex: 0, side: 0, firstEdge: 0, numEdges: 4, texInfo: 0, styles: [0, 255, 255, 255], lightOffset: 0 },
      { planeIndex: 1, side: 0, firstEdge: 4, numEdges: 4, texInfo: 1, styles: [0, 255, 255, 255], lightOffset: 0 },
    ],
    models: [{ mins: [-64, -64, 0], maxs: [64, 64, 128], origin: [0, 0, 0], headNode: -1, firstFace: 0, numFaces: 2 }],
    nodes: [],
    leafs: [{ contents: 0, cluster: 0, area: 0, mins: [-64, -64, 0], maxs: [64, 64, 128], firstLeafFace: 0, numLeafFaces: 2, firstLeafBrush: 0, numLeafBrushes: 0 }],
    leafLists: { leafFaces: [[0, 1]], leafBrushes: [[]] },
  } as unknown as BspMap;
}

describe('mapTempEntityToDecal', () => {
  it('maps weapon, energy, explosion, and blood events and ignores non-decal effects', () => {
    expect(mapTempEntityToDecal(TempEntity.GUNSHOT)?.kind).toBe(DecalKind.Bullet);
    expect(mapTempEntityToDecal(TempEntity.BLASTER)?.kind).toBe(DecalKind.Scorch);
    expect(mapTempEntityToDecal(TempEntity.ROCKET_EXPLOSION)?.kind).toBe(DecalKind.Blast);
    expect(mapTempEntityToDecal(TempEntity.BLOOD)?.kind).toBe(DecalKind.Blood);
    expect(mapTempEntityToDecal(TempEntity.GREENBLOOD)?.kind).toBe(DecalKind.GreenBlood);
    expect(mapTempEntityToDecal(TempEntity.SPLASH)).toBeNull();
    expect(mapTempEntityToDecal(TempEntity.BUBBLETRAIL)).toBeNull();
    expect(mapTempEntityToDecal(TempEntity.TELEPORT_EFFECT)).toBeNull();
  });
});

describe('clipDecalPolygonToFace', () => {
  it('clips overhanging quads identically for CCW and CW faces and rejects slivers', () => {
    const center = { x: 0, y: 0, z: 0 };
    const normal = { x: 0, y: 0, z: 1 };
    const tangent = { x: 1, y: 0, z: 0 };
    const bitangent = { x: 0, y: 1, z: 0 };
    const ccwFace = [
      { x: -10, y: -10, z: 0 },
      { x: 5, y: -10, z: 0 },
      { x: 5, y: 10, z: 0 },
      { x: -10, y: 10, z: 0 },
    ];
    const cwFace = [...ccwFace].reverse();

    const clippedCcw = clipDecalPolygonToFace(center, normal, tangent, bitangent, 10, ccwFace);
    const clippedCw = clipDecalPolygonToFace(center, normal, tangent, bitangent, 10, cwFace);
    expect(clippedCcw).not.toBeNull();
    expect(clippedCw).not.toBeNull();
    expect(clippedCcw!.length).toBe(4);
    expect(clippedCw!.length).toBe(4);
    for (const v of clippedCcw!) {
      expect(v.x).toBeLessThanOrEqual(5.01);
      expect(v.z).toBeCloseTo(0.5);
    }

    const sliver = [
      { x: -1, y: -1, z: 0 },
      { x: 1, y: -1, z: 0 },
      { x: 1, y: 1, z: 0 },
      { x: -1, y: 1, z: 0 },
    ];
    expect(clipDecalPolygonToFace(center, normal, tangent, bitangent, 10, sliver)).toBeNull();
  });
});

describe('findImpactSurface', () => {
  it('hits valid BSP walls, skips sky/warp/trans faces, and drops midair blood onto the floor', () => {
    const solidMap = makeWallAndFloorMap();
    const wallHit = findImpactSurface(solidMap, { x: 2, y: 0, z: 64 }, { x: 1, y: 0, z: 0 }, DecalKind.Bullet, 5);
    expect(wallHit).not.toBeNull();
    expect(wallHit!.normal).toEqual({ x: 1, y: 0, z: 0 });
    expect(wallHit!.center.x).toBeCloseTo(0);

    const skyMap = makeWallAndFloorMap({ wallFlags: 0x4 }); // SURF_SKY
    expect(findImpactSurface(skyMap, { x: 2, y: 0, z: 64 }, { x: 1, y: 0, z: 0 }, DecalKind.Bullet, 5)).toBeNull();
    const warpMap = makeWallAndFloorMap({ wallFlags: 0x8 }); // SURF_WARP
    expect(findImpactSurface(warpMap, { x: 2, y: 0, z: 64 }, { x: 1, y: 0, z: 0 }, DecalKind.Bullet, 5)).toBeNull();
    const transMap = makeWallAndFloorMap({ wallFlags: 0x10 }); // SURF_TRANS33
    expect(findImpactSurface(transMap, { x: 2, y: 0, z: 64 }, { x: 1, y: 0, z: 0 }, DecalKind.Bullet, 5)).toBeNull();

    // Blood in midair with no wall behind falls onto the floor.
    const bloodFloor = findImpactSurface(solidMap, { x: 20, y: 0, z: 40 }, { x: 0, y: 1, z: 0 }, DecalKind.Blood, 12);
    expect(bloodFloor).not.toBeNull();
    expect(bloodFloor!.normal).toEqual({ x: 0, y: 0, z: 1 });
    expect(bloodFloor!.center.z).toBeCloseTo(0);
  });
});

describe('DecalPool', () => {
  it('deduplicates rapid hits, enforces maxDecals, cools heat, fades alpha, and expires', () => {
    const map = makeWallAndFloorMap();
    const pool = new DecalPool(2);

    expect(pool.addImpact(map, { type: TempEntity.BLASTER, pos: { x: 1, y: 0, z: 64 }, dir: { x: 1, y: 0, z: 0 } }, 10)).toBe(true);
    // Duplicate hit at same spot within 0.25s is skipped.
    expect(pool.addImpact(map, { type: TempEntity.BLASTER, pos: { x: 1, y: 0.2, z: 64 }, dir: { x: 1, y: 0, z: 0 } }, 10.1)).toBe(false);
    // Distinct hits evict oldest past cap 2.
    expect(pool.addImpact(map, { type: TempEntity.GUNSHOT, pos: { x: 1, y: -30, z: 64 }, dir: { x: 1, y: 0, z: 0 } }, 11)).toBe(true);
    expect(pool.addImpact(map, { type: TempEntity.GUNSHOT, pos: { x: 1, y: 30, z: 64 }, dir: { x: 1, y: 0, z: 0 } }, 12)).toBe(true);
    expect(pool.count()).toBe(2);

    // Check fresh ember heat on a scorch decal.
    const heatPool = new DecalPool(4);
    expect(heatPool.addImpact(map, { type: TempEntity.BLASTER, pos: { x: 1, y: 0, z: 64 }, dir: { x: 1, y: 0, z: 0 } }, 0)).toBe(true);
    const vHot = heatPool.buildVertices(0);
    expect(vHot[7]).toBeCloseTo(1.0); // heat at t=0
    expect(vHot[6]).toBeCloseTo(1.0); // full alpha at t=0

    const vCool = heatPool.buildVertices(3.0);
    expect(vCool[7]).toBeCloseTo(0.0); // cooled after heatDuration=2.8s

    const vFade = heatPool.buildVertices(41.0);
    expect(vFade[6]).toBeCloseTo(0.5); // halfway through final 8s fade (45 - 41 = 4)

    const vExpired = heatPool.buildVertices(46.0);
    expect(vExpired.length).toBe(0);
    expect(heatPool.count()).toBe(0);
  });
});

describe('DecalRenderer (WebGL2) & DecalPipeline (WebGPU)', () => {
  beforeEach(() => {
    setupWebGPUMocks();
  });

  it('draws decals in one batch and restores GL state including DEPTH_WRITEMASK', () => {
    const gl = createMockWebGL2Context();
    const origGetParam = gl.getParameter.bind(gl);
    gl.isEnabled = vi.fn((cap: number) => cap === gl.CULL_FACE || cap === gl.DEPTH_TEST);
    gl.getParameter = vi.fn((pname: number) => (pname === gl.DEPTH_WRITEMASK ? false : origGetParam(pname)));
    gl.polygonOffset = vi.fn();

    const map = makeWallAndFloorMap();
    const pool = new DecalPool(4);
    pool.addImpact(map, { type: TempEntity.GUNSHOT, pos: { x: 1, y: 0, z: 64 }, dir: { x: 1, y: 0, z: 0 } }, 0);

    const renderer = new DecalRenderer(gl as unknown as WebGL2RenderingContext);
    const calls = renderer.render(new Float32Array(16), pool, 0);
    expect(calls).toBe(1);
    expect(gl.polygonOffset).toHaveBeenCalledWith(-2, -2);
    expect(gl.polygonOffset).toHaveBeenCalledWith(0, 0);
    expect(gl.calls).toContain('depthMask:false');
    expect(gl.calls.filter((c) => c === 'depthMask:true').length).toBe(0);
    renderer.dispose();
  });

  it('forwards depthFormat and uses WebGPUMatrixBuilder NDC matrix when cameraState is provided', () => {
    const device = createMockGPUDevice();
    const pipeline = new DecalPipeline(device, 'bgra8unorm', 'depth32float');
    const desc = (device.createRenderPipeline as ReturnType<typeof vi.fn>).mock.calls[0][0] as GPURenderPipelineDescriptor;
    expect(desc.depthStencil?.format).toBe('depth32float');

    const map = makeWallAndFloorMap();
    const pool = new DecalPool(4);
    pool.addImpact(map, { type: TempEntity.GUNSHOT, pos: { x: 1, y: 0, z: 64 }, dir: { x: 1, y: 0, z: 0 } }, 0);

    const pass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      draw: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    const sentinelVp = new Float32Array(16).fill(99);
    const draws = pipeline.render(pass, sentinelVp, pool, 0, {
      position: [40, 0, 64],
      angles: [0, 180, 0],
      fov: 90,
      aspect: 16 / 9,
      near: 1,
      far: 4096,
    });
    expect(draws).toBe(1);
    const ubCall = (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => (c[0] as { label?: string })?.label === 'decal-uniforms',
    );
    expect(ubCall).toBeDefined();
    expect((ubCall![2] as Float32Array)[0]).not.toBe(99);
    expect(pass.draw).toHaveBeenCalledTimes(1);
    pipeline.dispose();
  });
});

describe('Enhanced particle shader toggle (WebGL2 & WebGPU)', () => {
  beforeEach(() => {
    setupWebGPUMocks();
  });

  it('sets u_enhanced on WebGL and params.x on WebGPU to 0 in Classic and 1 in Enhanced', () => {
    const gl = createMockWebGL2Context();
    gl.getUniformLocation = vi.fn((_p: unknown, name: string) => ({ name } as unknown as WebGLUniformLocation));
    gl.uniform1f = vi.fn();
    const system = new ParticleSystem(4, new RandomGenerator(1));
    system.spawn({ position: { x: 0, y: 0, z: 0 }, lifetime: 1, gravity: 0 });
    const glRenderer = new ParticleRenderer(gl as unknown as WebGL2RenderingContext, system);
    const cameraState = { position: [0, 0, 0] as [number, number, number], angles: [0, 0, 0] as [number, number, number], fov: 90, aspect: 1, near: 1, far: 100 };

    glRenderer.render({ cameraState, viewProjection: new Float32Array(16), viewRight: { x: 1, y: 0, z: 0 }, viewUp: { x: 0, y: 1, z: 0 }, enhancedLighting: false });
    expect((gl.uniform1f as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]).toBe(0.0);

    glRenderer.render({ cameraState, viewProjection: new Float32Array(16), viewRight: { x: 1, y: 0, z: 0 }, viewUp: { x: 0, y: 1, z: 0 }, enhancedLighting: true });
    expect((gl.uniform1f as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]).toBe(1.0);
    glRenderer.dispose();

    const device = createMockGPUDevice();
    const gpuRenderer = new WebGPUParticleRenderer(device, 'bgra8unorm', 'depth24plus');
    const pass = {
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      setPipeline: vi.fn(),
      drawIndexed: vi.fn(),
    } as unknown as GPURenderPassEncoder;

    gpuRenderer.render(pass, new Float32Array(16), { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, system, undefined, undefined, false);
    const calls = () => (device.queue.writeBuffer as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => (c[0] as { label?: string })?.label === 'particle-uniforms',
    );
    expect((calls().at(-1)![2] as Float32Array).length).toBe(20);
    expect((calls().at(-1)![2] as Float32Array)[16]).toBe(0.0);

    gpuRenderer.render(pass, new Float32Array(16), { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, system, undefined, undefined, true);
    expect((calls().at(-1)![2] as Float32Array)[16]).toBe(1.0);
    gpuRenderer.dispose();
  });
});

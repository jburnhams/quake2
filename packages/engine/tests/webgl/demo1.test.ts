/**
 * demo1 render gate, WebGL backend (Chromium through Playwright). See tests/demo1/shots.ts.
 * The page loads the built engine bundle and fetches the demo pak from the test server.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Page } from 'playwright';
import { createWebGLPlaywrightSetup } from '@quake2ts/test-utils';
import {
  DEMO1_SHOTS, SHOT_WIDTH, SHOT_HEIGHT, CLEAR_COLOR, SHOT_EXPECTATIONS,
  analyseShot, demoPakAvailable, expectShotBaseline, shotBrushModels, shotModelEntities, shotParticles, DEMO_PAK, type Demo1Shot,
} from '../demo1/shots.js';
import fs from 'node:fs';
import { PakArchive } from '../../src/assets/pak.js';
import { parseBsp, type BspMap } from '../../src/assets/bsp.js';
import type { BrushModelInstance } from '../../src/render/worldDrawList.js';
import type { SceneEntitySource } from '../../src/render/sceneEntities.js';
import type { ParticleSpawnOptions } from '../../src/render/particleSystem.js';

interface PageResult {
  readonly pixels: string; // base64 RGBA, top row first
  readonly glErrors: number[];
  readonly missingTextures: string[];
  readonly drawCalls: number;
  readonly batches: number;
}

async function renderShotInPage(
  page: Page,
  shot: Demo1Shot,
  brushModels: BrushModelInstance[],
  scene: { names: string[]; entities: SceneEntitySource[] },
  particles: ParticleSpawnOptions[],
  extra?: { enhancedLighting?: boolean; bloom?: boolean; bloomIntensity?: number },
): Promise<PageResult> {
  return page.evaluate(async ({ shot, width, height, clearColor, brushModels, scene, particles, extra }) => {
    const w = window as any;
    const E = w.Quake2Engine;
    const canvas: HTMLCanvasElement = w.testCanvas;
    const gl: WebGL2RenderingContext = w.testGl;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    if (!w.demo1World) {
      const response = await fetch('/.paks/baseq2/pak0.pak');
      if (!response.ok) throw new Error(`pak0.pak: HTTP ${response.status}`);
      const pak = E.PakArchive.fromArrayBuffer('pak0.pak', await response.arrayBuffer());
      const files = { readFile: async (p: string) => pak.readFile(p) };
      w.demo1Files = files;
      const bsp = await files.readFile('maps/demo1.bsp');
      const map = E.parseBsp(bsp.buffer.slice(bsp.byteOffset, bsp.byteOffset + bsp.byteLength));
      const prepared = await E.prepareWorld(map, files);
      w.demo1Missing = prepared.missingTextures;
      w.demo1World = w.testRenderer.uploadWorld(prepared);
    }
    while (gl.getError() !== gl.NO_ERROR) { /* drain */ }

    const camera = new E.Camera(width, height);
    camera.fov = 90;
    camera.setPosition(...shot.origin);
    camera.setRotation(...shot.angles);
    gl.viewport(0, 0, width, height);
    const models = await E.prepareModels(w.demo1Files, [...scene.names, ...(shot.viewWeapon ? [shot.viewWeapon.model] : [])]);
    w.testRenderer.uploadModels(w.demo1World, models);
    const entities = E.modelEntitiesFromEntities(scene.entities, (i: number) => scene.names[i], { models: models.models });
    const weapon = E.viewWeaponEntity({
      origin: { x: shot.origin[0], y: shot.origin[1], z: shot.origin[2] },
      angles: { x: shot.angles[0], y: shot.angles[1], z: shot.angles[2] },
      model: shot.viewWeapon?.model, frame: shot.viewWeapon?.frame ?? 0, oldFrame: shot.viewWeapon?.oldFrame, frameLerp: shot.viewWeapon?.frameLerp, models: models.models,
    });
    if (weapon) entities.push(weapon);
    w.testRenderer.particleSystem.killAll();
    for (const particle of particles) w.testRenderer.particleSystem.spawn(particle);
    w.testRenderer.renderFrame({ camera, world: w.demo1World, clearColor, timeSeconds: 0, brushModels, ...extra }, entities);

    const glErrors: number[] = [];
    for (let e = gl.getError(); e !== gl.NO_ERROR; e = gl.getError()) glErrors.push(e);

    const raw = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    // readPixels is bottom row first; flip to match the WebGPU capture.
    const flipped = new Uint8Array(raw.length);
    const row = width * 4;
    for (let y = 0; y < height; y++) flipped.set(raw.subarray((height - 1 - y) * row, (height - y) * row), y * row);
    let binary = '';
    for (let i = 0; i < flipped.length; i += 0x8000) binary += String.fromCharCode(...flipped.subarray(i, i + 0x8000));
    const report = w.testRenderer.getPerformanceReport();
    return { pixels: btoa(binary), glErrors, missingTextures: w.demo1Missing, drawCalls: report.drawCalls, batches: report.textureBinds };
  }, { shot, width: SHOT_WIDTH, height: SHOT_HEIGHT, clearColor: CLEAR_COLOR, brushModels, scene, particles, extra });
}

describe.skipIf(!demoPakAvailable())('demo1 (WebGL)', () => {
  let page: Page;
  let map: BspMap;

  beforeAll(async () => {
    // The brush models' placement is read from the entity lump in Node and handed to the page.
    const bytes = fs.readFileSync(DEMO_PAK);
    const pak = PakArchive.fromArrayBuffer('pak0.pak', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const bsp = pak.readFile('maps/demo1.bsp');
    map = parseBsp(bsp.buffer.slice(bsp.byteOffset, bsp.byteOffset + bsp.byteLength) as ArrayBuffer);
    const setup = await createWebGLPlaywrightSetup({ width: SHOT_WIDTH, height: SHOT_HEIGHT });
    page = setup.page;
  }, 60_000);

  for (const shot of DEMO1_SHOTS) {
    it(`renders ${shot.name} textured and lit`, async () => {
      const result = await renderShotInPage(page, shot, shotBrushModels(map, shot), shotModelEntities(map, shot), shotParticles(shot));
      expect(result.missingTextures).toEqual([]);
      expect(result.glErrors).toEqual([]);
      // The world is drawn a batch at a time from one buffer: one draw call per batch.
      if (!shot.entities && !shot.viewWeapon) expect(result.drawCalls).toBe(result.batches);

      const pixels = new Uint8ClampedArray(Buffer.from(result.pixels, 'base64'));
      const stats = analyseShot(pixels, SHOT_WIDTH, SHOT_HEIGHT);
      console.log(`webgl ${shot.name}`, JSON.stringify(stats));
      await expectShotBaseline('webgl', shot.name, pixels);

      expect(stats.coverage).toBeGreaterThanOrEqual(SHOT_EXPECTATIONS.minCoverage - (shot.sky ?? 0));
      expect(stats.distinctColors).toBeGreaterThanOrEqual(SHOT_EXPECTATIONS.minDistinctColors);
      expect(stats.meanLuminance).toBeGreaterThanOrEqual(SHOT_EXPECTATIONS.minLuminance);
      expect(stats.meanLuminance).toBeLessThanOrEqual(SHOT_EXPECTATIONS.maxLuminance);
      expect(stats.detail).toBeGreaterThanOrEqual(SHOT_EXPECTATIONS.minDetail);
    }, 60_000);
  }

  it('renders enhanced lighting and bloom cleanly without GL errors and differs from classic', async () => {
    const shot = DEMO1_SHOTS.find((s) => s.name === 'view-blaster') ?? DEMO1_SHOTS[0]!;
    const classicRes = await renderShotInPage(
      page,
      shot,
      shotBrushModels(map, shot),
      shotModelEntities(map, shot),
      shotParticles(shot),
      { enhancedLighting: false, bloom: false },
    );
    const enhancedRes = await renderShotInPage(
      page,
      shot,
      shotBrushModels(map, shot),
      shotModelEntities(map, shot),
      shotParticles(shot),
      { enhancedLighting: true, bloom: true, bloomIntensity: 0.45 },
    );
    expect(classicRes.glErrors).toEqual([]);
    expect(enhancedRes.glErrors).toEqual([]);

    const c = Buffer.from(classicRes.pixels, 'base64');
    const e = Buffer.from(enhancedRes.pixels, 'base64');
    let changed = 0;
    for (let i = 0; i < c.length; i += 4) {
      if (Math.abs(c[i]! - e[i]!) + Math.abs(c[i + 1]! - e[i + 1]!) + Math.abs(c[i + 2]! - e[i + 2]!) > 2) {
        changed++;
      }
    }
    console.log(`webgl enhanced vs classic changed pixels: ${changed}`);
    expect(changed).toBeGreaterThan(100);
  }, 60_000);
});

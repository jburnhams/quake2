/**
 * Differential visual parity tests for id's unmodified C `ref_gl` (`oracle/build/q2ref-gl`):
 *   a. C `q2ref-gl` (headless EGL pbuffer or OSMesa, RGBA8888 flipped top-to-bottom),
 *   b. TS `SoftRenderer` (converted via `blitRgba()`), and
 *   c. Headless WebGPU (`createWebGPURenderer` via `setupHeadlessWebGPUEnv()` + `captureTexture()`,
 *      skipping gracefully if Dawn/WebGPU initialization is unavailable).
 *
 * Reports quantitative metrics (MAE, RMSE, mean luminance delta, Pearson r) on demo1 scenes
 * covering world BSP, skybox, water, dlights, brush models, MD2 entities, sprites, beams,
 * particles, screen blend, and 2D HUD.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  Camera,
  PakArchive,
  ParticleSystem,
  RF_BEAM,
  RF_FULLBRIGHT,
  RF_GLOW,
  RF_MINLIGHT,
  RF_SHELL_BLUE,
  RF_SHELL_DOUBLE,
  RF_SHELL_RED,
  RF_TRANSLUCENT,
  RDF_UNDERWATER,
  SoftRenderer,
  createWebGPURenderer,
  parseBsp,
  parsePcx,
  pcxToRgba,
  prepareModels,
  prepareWorld,
  type Beam,
  type BrushModelInstance,
  type DLight,
  type PreparedModels,
  type PreparedTexture,
  type RenderableEntity,
  type SoftEntityInput,
  type SoftFileSource,
  type SoftFrameInput,
  type WebGPURenderer,
  type WorldRenderState,
  type WorldSprite,
} from '@quake2ts/engine';
import { RandomGenerator } from '@quake2ts/shared';
import { captureTexture, setupHeadlessWebGPUEnv } from '@quake2ts/test-utils';
import { aliasModelTransform, frameBlend } from '../../packages/engine/src/render/sceneEntities';
import { TextureCubeMap } from '../../packages/engine/src/render/webgpu/resources';
import { FULL_PAK_PATH } from './oracle';

const ORACLE_DIR = resolve(__dirname, '..');
const GL_BIN = process.env.Q2REF_GL_BIN ?? join(ORACLE_DIR, 'build', 'q2ref-gl');
const HAS_FULL_PAK = existsSync(FULL_PAK_PATH);
const HAS_GL_BIN = existsSync(GL_BIN);

const WIDTH = 320;
const HEIGHT = 240;
const FOV_X = 90;
const FOV_Y = 73.739795;

interface ImageMetrics {
  mae: number;
  rmse: number;
  meanLumA: number;
  meanLumB: number;
  meanLumDelta: number;
  pearsonR: number;
  nonBlackFracA: number;
  nonBlackFracB: number;
}

interface GlSceneSpec {
  name: string;
  frame: SoftFrameInput;
  cvars?: Record<string, number>;
  draw2d?: string[];
  gpuMinR?: number;
  gpuMaxMae: number;
}

function b64(s: string): Uint8Array {
  return Buffer.from(s, 'base64');
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function pakSource(pak: PakArchive): SoftFileSource {
  return {
    readFile: (path: string) => {
      const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
      return pak.getEntry(normalized) ? pak.readFile(normalized) : null;
    },
  };
}

function asyncPakSource(pak: PakArchive) {
  return {
    readFile: async (path: string): Promise<Uint8Array> => {
      const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!pak.getEntry(normalized)) {
        throw new Error(`missing pak entry: ${normalized}`);
      }
      return pak.readFile(normalized);
    },
  };
}

function runGl(commands: readonly string[], pakArg = FULL_PAK_PATH): any[] {
  const res = spawnSync(GL_BIN, [pakArg], {
    input: commands.join('\n') + '\n',
    maxBuffer: 512 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`q2ref-gl failed (status ${res.status}): ${res.stderr.toString()}`);
  }
  const lines = res.stdout.toString().trim().split('\n').filter(Boolean);
  if (lines.length !== commands.length) {
    throw new Error(`q2ref-gl returned ${lines.length} responses for ${commands.length} commands`);
  }
  return lines.map((line) => JSON.parse(line));
}

function frameToJson(input: SoftFrameInput, w: number, h: number): string {
  const obj: Record<string, unknown> = {
    x: input.x ?? 0,
    y: input.y ?? 0,
    w: input.width ?? w,
    h: input.height ?? h,
    fov: [input.fovX ?? FOV_X, input.fovY ?? FOV_Y],
    org: input.vieworg ?? [0, 0, 0],
    ang: input.viewangles ?? [0, 0, 0],
    blend: input.blend ?? [0, 0, 0, 0],
    time: input.time ?? 0,
    rdflags: input.rdflags ?? 0,
  };
  if (input.areabits) {
    obj.areas = Buffer.from(input.areabits.subarray(0, 32)).toString('hex');
  }
  if (input.lightstyles) {
    obj.styles = input.lightstyles.map((s) => (Array.isArray(s) ? s : s.rgb));
  }
  if (input.entities) {
    obj.ents = input.entities.map((e: SoftEntityInput) => ({
      model: typeof e.model === 'string' ? e.model : null,
      frame: e.frame ?? 0,
      oldframe: e.oldframe ?? 0,
      backlerp: e.backlerp ?? 0,
      origin: e.origin ?? [0, 0, 0],
      oldorigin: e.oldorigin ?? [0, 0, 0],
      angles: e.angles ?? [0, 0, 0],
      skinnum: (e.skinnum ?? 0) | 0,
      skin: typeof e.skin === 'string' ? e.skin : null,
      flags: e.flags ?? 0,
      lightstyle: e.lightstyle ?? 0,
      alpha: e.alpha ?? 0,
    }));
  }
  if (input.dlights) obj.dlights = input.dlights;
  if (input.particles) {
    obj.particles = input.particles.map((p) => [p.origin[0], p.origin[1], p.origin[2], p.color, p.alpha]);
  }
  return JSON.stringify(obj);
}

function readDemo1Sky(pak: PakArchive): { name: string; rotate: number; axis: [number, number, number] } {
  const bsp = pak.readFile('maps/demo1.bsp');
  const map = parseBsp(toArrayBuffer(bsp));
  const props = map.entities.worldspawn?.properties ?? {};
  const name = props.sky ?? 'unit1_';
  const rotate = Number(props.skyrotate ?? 0);
  const axisParts = (props.skyaxis ?? '0 0 1').split(/\s+/).map(Number);
  return { name, rotate, axis: [axisParts[0] || 0, axisParts[1] || 0, axisParts[2] || 1] };
}

function frameStats(rgba: Uint8Array | Uint8ClampedArray): { meanLum: number; nonBlackFrac: number; uniqueSample: number } {
  const px = rgba.length >> 2;
  let sumLum = 0;
  let nonBlack = 0;
  const seen = new Set<number>();
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    sumLum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (r || g || b) nonBlack++;
    if (seen.size < 256) seen.add((r << 16) | (g << 8) | b);
  }
  return {
    meanLum: px > 0 ? sumLum / px : 0,
    nonBlackFrac: px > 0 ? nonBlack / px : 0,
    uniqueSample: seen.size,
  };
}

function compareRgba(a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray): ImageMetrics {
  expect(a.length).toBe(b.length);
  const px = a.length >> 2;
  const n = px * 3;
  let sumAbs = 0;
  let sumSq = 0;
  let sumA = 0;
  let sumB = 0;
  let sumLumA = 0;
  let sumLumB = 0;
  let nonBlackA = 0;
  let nonBlackB = 0;

  for (let i = 0; i < a.length; i += 4) {
    const ar = a[i], ag = a[i + 1], ab = a[i + 2];
    const br = b[i], bg = b[i + 1], bb = b[i + 2];
    sumAbs += Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb);
    sumSq += (ar - br) ** 2 + (ag - bg) ** 2 + (ab - bb) ** 2;
    sumA += ar + ag + ab;
    sumB += br + bg + bb;
    sumLumA += 0.2126 * ar + 0.7152 * ag + 0.0722 * ab;
    sumLumB += 0.2126 * br + 0.7152 * bg + 0.0722 * bb;
    if (ar || ag || ab) nonBlackA++;
    if (br || bg || bb) nonBlackB++;
  }

  const meanA = sumA / n;
  const meanB = sumB / n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const da = a[i + c] - meanA;
      const db = b[i + c] - meanB;
      cov += da * db;
      varA += da * da;
      varB += db * db;
    }
  }
  const denom = Math.sqrt(varA * varB);
  const meanLumA = sumLumA / px;
  const meanLumB = sumLumB / px;

  return {
    mae: sumAbs / n,
    rmse: Math.sqrt(sumSq / n),
    meanLumA,
    meanLumB,
    meanLumDelta: meanLumB - meanLumA,
    pearsonR: denom > 1e-9 ? cov / denom : 0,
    nonBlackFracA: nonBlackA / px,
    nonBlackFracB: nonBlackB / px,
  };
}

function fmtMetrics(label: string, m: ImageMetrics): string {
  return (
    `${label.padEnd(28)} ` +
    `MAE=${m.mae.toFixed(2).padStart(6)} ` +
    `RMSE=${m.rmse.toFixed(2).padStart(6)} ` +
    `lumA=${m.meanLumA.toFixed(2).padStart(6)} ` +
    `lumB=${m.meanLumB.toFixed(2).padStart(6)} ` +
    `dLum=${m.meanLumDelta.toFixed(2).padStart(7)} ` +
    `r=${m.pearsonR.toFixed(3).padStart(6)}`
  );
}

function pcxToPreparedTexture(pak: PakArchive, path: string): PreparedTexture {
  const bytes = pak.readFile(path);
  const pcx = parsePcx(toArrayBuffer(bytes));
  const rgba = pcxToRgba(pcx);
  return {
    width: pcx.width,
    height: pcx.height,
    levels: [{ level: 0, width: pcx.width, height: pcx.height, rgba }],
  };
}

function buildSkyCubemap(device: GPUDevice, pak: PakArchive, skyName: string): TextureCubeMap {
  // Match packages/engine/tests/webgpu/visual/skybox.test.ts:
  // Face 0 (+X GL): Quake -Y (rt)
  // Face 1 (-X GL): Quake +Y (lf)
  // Face 2 (+Y GL): Quake +Z (up)
  // Face 3 (-Y GL): Quake -Z (dn)
  // Face 4 (+Z GL): Quake -X (bk)
  // Face 5 (-Z GL): Quake +X (ft)
  const suffixes = ['rt', 'lf', 'up', 'dn', 'bk', 'ft'] as const;
  const decoded = suffixes.map((s) => {
    const pcx = parsePcx(toArrayBuffer(pak.readFile(`env/${skyName}${s}.pcx`)));
    return { width: pcx.width, height: pcx.height, rgba: pcxToRgba(pcx) };
  });
  const size = decoded[0].width;
  const cubemap = new TextureCubeMap(device, {
    size,
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  for (let i = 0; i < 6; i++) {
    cubemap.uploadFace(i, decoded[i].rgba);
  }
  return cubemap;
}

describe.skipIf(!HAS_FULL_PAK || !HAS_GL_BIN)('C ref_gl differential visual parity (demo1)', () => {
  let pak: PakArchive;
  let softFiles: SoftFileSource;
  let sky: { name: string; rotate: number; axis: [number, number, number] };
  let paletteRgb: Uint8Array;
  let firstSprite: string | null = null;
  let scenes: GlSceneSpec[];

  // Optional headless WebGPU state (skips gracefully if Dawn/WebGPU init is unavailable).
  let gpuRenderer: WebGPURenderer | null = null;
  let gpuWorld: WorldRenderState | null = null;
  let gpuModels: PreparedModels | null = null;
  let gpuSky: TextureCubeMap | null = null;
  let gpuUnavailableReason: string | null = null;
  let gpuHealthPic: any = null;

  const soldier = 'models/monsters/soldier/tris.md2';
  const armor = 'models/items/armor/jacket/tris.md2';

  beforeAll(async () => {
    const buf = readFileSync(FULL_PAK_PATH);
    pak = PakArchive.fromArrayBuffer('pak0.pak', toArrayBuffer(buf));
    softFiles = pakSource(pak);
    sky = readDemo1Sky(pak);
    paletteRgb = parsePcx(toArrayBuffer(pak.readFile('pics/colormap.pcx'))).palette;
    const sp2 = pak.listEntries().find((e) => e.name.toLowerCase().endsWith('.sp2'));
    firstSprite = sp2 ? sp2.name.replace(/\\/g, '/') : null;

    scenes = [
      {
        name: 'world-player-start',
        cvars: { r_drawentities: 0 },
        frame: { vieworg: [128, -320, 54], viewangles: [0, 135, 0] },
        gpuMinR: 0.92,
        gpuMaxMae: 3,
      },
      {
        name: 'courtyard-sky',
        cvars: { r_drawentities: 0 },
        frame: { vieworg: [480, 272, -18], viewangles: [0, 180, 0] },
        gpuMinR: 0.9,
        gpuMaxMae: 3,
      },
      {
        name: 'west-water',
        cvars: { r_drawentities: 0 },
        frame: { vieworg: [-392, 840, -82], viewangles: [0, 0, 0], time: 0.9 },
        gpuMinR: 0.75,
        gpuMaxMae: 10,
      },
      {
        name: 'dlights',
        cvars: { r_drawentities: 0 },
        frame: {
          vieworg: [128, -320, 54],
          viewangles: [0, 135, 0],
          time: 1.75,
          dlights: [
            { origin: [60, -240, 40], color: [1, 0.5, 0.1], intensity: 250 },
            { origin: [180, -360, 80], color: [0.2, 0.6, 1], intensity: 180 },
          ],
        },
        gpuMinR: 0.85,
        gpuMaxMae: 10,
      },
      {
        name: 'brush-model',
        cvars: { r_drawentities: 1 },
        frame: {
          vieworg: [-1000, 1632, 0],
          viewangles: [0, 180, 0],
          entities: [{ model: '*19', origin: [0, 0, 48], angles: [0, 15, 0] }],
        },
        gpuMinR: 0.9,
        gpuMaxMae: 3,
      },
      {
        name: 'md2-entities',
        cvars: { r_drawentities: 1 },
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [0, 180, 0],
          entities: [
            { model: soldier, origin: [360, 272, -40], angles: [0, 20, 0], frame: 0, oldframe: 0, backlerp: 0, skinnum: 0 },
            { model: soldier, origin: [360, 210, -40], angles: [0, 340, 0], frame: 6, oldframe: 5, backlerp: 0.5, skinnum: 2, flags: RF_GLOW },
            { model: soldier, origin: [360, 330, -40], angles: [0, 90, 0], frame: 2, oldframe: 1, backlerp: 0.25, skinnum: 4, flags: RF_FULLBRIGHT },
            { model: armor, origin: [410, 272, -40], angles: [0, 45, 0], frame: 0, flags: RF_MINLIGHT },
            { model: armor, origin: [410, 230, -40], angles: [0, 90, 0], frame: 0, flags: RF_TRANSLUCENT, alpha: 0.5 },
          ],
        },
        gpuMinR: 0.78,
        gpuMaxMae: 5,
      },
      {
        name: 'powerup-shells',
        cvars: { r_drawentities: 1 },
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [0, 180, 0],
          entities: [
            { model: soldier, origin: [360, 272, -40], angles: [0, 20, 0], frame: 0, flags: RF_SHELL_RED },
            { model: soldier, origin: [360, 210, -40], angles: [0, 340, 0], frame: 0, flags: RF_SHELL_BLUE },
            { model: soldier, origin: [360, 330, -40], angles: [0, 90, 0], frame: 0, flags: RF_SHELL_DOUBLE },
          ],
        },
        gpuMinR: 0.78,
        gpuMaxMae: 10,
      },
      {
        name: 'sprites-beams-particles',
        cvars: { r_drawentities: 1 },
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [0, 180, 0],
          entities: [
            ...(firstSprite
              ? [{ model: firstSprite, origin: [380, 272, -10] as [number, number, number], angles: [0, 0, 0] as [number, number, number], frame: 0 }]
              : []),
            {
              model: null,
              origin: [320, 210, -30],
              oldorigin: [320, 340, 20],
              frame: 4,
              skinnum: 0xf2f2f0f0,
              flags: RF_BEAM | RF_TRANSLUCENT,
              alpha: 0.3,
            },
          ],
          particles: [
            { origin: [400, 272, -18], color: 224, alpha: 1.0 },
            { origin: [400, 260, -18], color: 232, alpha: 0.5 },
            { origin: [400, 284, -18], color: 210, alpha: 0.25 },
            { origin: [360, 272, 0], color: 110, alpha: 1.0 },
            { origin: [360, 250, -30], color: 240, alpha: 0.6 },
          ],
        },
        gpuMinR: 0.9,
        gpuMaxMae: 4,
      },
      {
        name: 'screen-blend',
        cvars: { r_drawentities: 0 },
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [15, 180, 0],
          time: 2.3,
          rdflags: RDF_UNDERWATER,
          blend: [0.2, 0.3, 0.5, 0.35],
        },
        gpuMinR: 0.88,
        gpuMaxMae: 4,
      },
      {
        name: 'hud-2d',
        cvars: { r_drawentities: 0 },
        frame: { vieworg: [128, -320, 54], viewangles: [0, 135, 0] },
        draw2d: [
          'draw_fill 8 8 64 24 120',
          'draw_tile 200 16 48 48 backtile',
          'draw_pic 16 196 i_health',
          'draw_stretch 56 196 32 32 i_health',
          'draw_char 104 204 65',
          'draw_char 112 204 66',
        ],
        gpuMinR: 0.72,
        gpuMaxMae: 5,
      },
    ];

    try {
      await setupHeadlessWebGPUEnv();
      gpuRenderer = await createWebGPURenderer(undefined, {
        width: WIDTH,
        height: HEIGHT,
        headless: true,
      });
      const asyncFiles = asyncPakSource(pak);
      const bsp = parseBsp(toArrayBuffer(pak.readFile('maps/demo1.bsp')));
      const preparedWorld = await prepareWorld(bsp, asyncFiles);
      gpuWorld = gpuRenderer.uploadWorld(preparedWorld);
      gpuModels = await prepareModels(asyncFiles, [soldier, armor, ...(firstSprite ? [firstSprite] : [])]);
      gpuRenderer.uploadModels(gpuWorld, gpuModels);
      gpuSky = buildSkyCubemap(gpuRenderer.device, pak, sky.name);
      gpuHealthPic = gpuRenderer.registerTexture('i_health', pcxToPreparedTexture(pak, 'pics/i_health.pcx'));
    } catch (err) {
      gpuUnavailableReason = err instanceof Error ? err.message : String(err);
      gpuRenderer = null;
      console.warn(`WebGPU unavailable, skipping WebGPU parity checks: ${gpuUnavailableReason}`);
    }
  });

  afterAll(() => {
    if (gpuRenderer) {
      gpuRenderer.dispose();
      gpuRenderer = null;
    }
  });

  it('protocol commands: init, mode, gamma, clear, draw_fade return valid RGBA8888 frames', () => {
    const out = runGl([
      'init 0 1',
      'clear 55',
      'dump',
      'draw_fade',
      'dump',
      'begin_reg demo1',
      `set_sky ${sky.name} ${sky.rotate} ${sky.axis.join(' ')}`,
      'end_reg',
      `render ${frameToJson({ vieworg: [128, -320, 54], viewangles: [0, 135, 0] }, WIDTH, HEIGHT)}`,
      'gamma 0.7',
      `render ${frameToJson({ vieworg: [128, -320, 54], viewangles: [0, 135, 0] }, WIDTH, HEIGHT)}`,
      'mode 3',
      `render ${frameToJson({ vieworg: [480, 272, -18], viewangles: [0, 180, 0] }, 640, 480)}`,
    ]);

    expect(out[0].ok).toBe(true);
    expect(out[0].width).toBe(WIDTH);
    expect(out[0].height).toBe(HEIGHT);
    expect(out[0].format).toBe('rgba8888');
    expect(['egl', 'osmesa']).toContain(out[0].backend);

    const cleared = b64(out[2].pixels);
    expect(out[2].format).toBe('rgba8888');
    expect(cleared.length).toBe(WIDTH * HEIGHT * 4);
    expect([cleared[0], cleared[1], cleared[2]]).toEqual([
      paletteRgb[55 * 3],
      paletteRgb[55 * 3 + 1],
      paletteRgb[55 * 3 + 2],
    ]);

    const faded = b64(out[4].pixels);
    expect(frameStats(faded).meanLum).toBeLessThan(frameStats(cleared).meanLum * 0.35);

    const g1 = frameStats(b64(out[8].pixels));
    const g07 = frameStats(b64(out[10].pixels));
    expect(g07.meanLum).toBeGreaterThan(g1.meanLum);

    expect(out[11].width).toBe(640);
    expect(out[11].height).toBe(480);
    expect(out[12].width).toBe(640);
    expect(out[12].height).toBe(480);
    expect(b64(out[12].pixels).length).toBe(640 * 480 * 4);
    expect(frameStats(b64(out[12].pixels)).nonBlackFrac).toBeGreaterThan(0.5);
  });

  it('compares C ref_gl against TS SoftRenderer and headless WebGPU across demo1 scenes', async () => {
    const glCmds: string[] = [
      'init 0 1',
      'begin_reg demo1',
      `set_sky ${sky.name} ${sky.rotate} ${sky.axis.join(' ')}`,
      'end_reg',
    ];
    const glResultIdx: number[] = [];

    const tsSoft = new SoftRenderer(softFiles, { mode: 0, gamma: 1 });
    tsSoft.beginRegistration('demo1');
    tsSoft.setSky(sky.name, sky.rotate, sky.axis);
    tsSoft.endRegistration();

    const softFrames: Uint8ClampedArray[] = [];
    for (const scene of scenes) {
      if (scene.cvars) {
        for (const [k, v] of Object.entries(scene.cvars)) {
          glCmds.push(`cvar ${k} ${v}`);
          tsSoft.setCvar(k, v);
        }
      }
      tsSoft.renderFrame(scene.frame);
      if (scene.draw2d) {
        glCmds.push(`render ${frameToJson(scene.frame, WIDTH, HEIGHT)}`);
        for (const cmd of scene.draw2d) {
          glCmds.push(cmd);
          const toks = cmd.split(/\s+/);
          if (toks[0] === 'draw_fill') tsSoft.drawFill(Number(toks[1]), Number(toks[2]), Number(toks[3]), Number(toks[4]), Number(toks[5]));
          else if (toks[0] === 'draw_tile') tsSoft.drawTileClear(Number(toks[1]), Number(toks[2]), Number(toks[3]), Number(toks[4]), toks[5]);
          else if (toks[0] === 'draw_pic') tsSoft.drawPic(Number(toks[1]), Number(toks[2]), toks[3]);
          else if (toks[0] === 'draw_stretch') tsSoft.drawStretchPic(Number(toks[1]), Number(toks[2]), Number(toks[3]), Number(toks[4]), toks[5]);
          else if (toks[0] === 'draw_char') tsSoft.drawChar(Number(toks[1]), Number(toks[2]), Number(toks[3]));
          else if (toks[0] === 'draw_fade') tsSoft.drawFadeScreen();
        }
        glResultIdx.push(glCmds.length);
        glCmds.push('dump');
      } else {
        glResultIdx.push(glCmds.length);
        glCmds.push(`render ${frameToJson(scene.frame, WIDTH, HEIGHT)}`);
      }
      softFrames.push(new Uint8ClampedArray(tsSoft.blitRgba()));
    }

    const glOut = runGl(glCmds);
    console.log(`\n=== q2ref-gl (${glOut[0].backend}) vs TS SoftRenderer (demo1 ${WIDTH}x${HEIGHT}) ===`);

    const glFrames: Uint8Array[] = [];
    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i];
      const res = glOut[glResultIdx[i]];
      expect(res.error, `q2ref-gl error on ${scene.name}`).toBeUndefined();
      expect(res.format).toBe('rgba8888');
      expect(res.width).toBe(WIDTH);
      expect(res.height).toBe(HEIGHT);

      const glRgba = b64(res.pixels);
      glFrames.push(glRgba);
      const glStats = frameStats(glRgba);
      expect(glRgba.length).toBe(WIDTH * HEIGHT * 4);
      expect(glStats.nonBlackFrac, `${scene.name} ref_gl non-blank`).toBeGreaterThan(0.5);
      expect(glStats.uniqueSample, `${scene.name} ref_gl not flat`).toBeGreaterThan(16);

      const softRgba = softFrames[i];
      const softStats = frameStats(softRgba);
      expect(softStats.nonBlackFrac, `${scene.name} SoftRenderer non-blank`).toBeGreaterThan(0.5);

      const m = compareRgba(glRgba, softRgba);
      console.log(fmtMetrics(scene.name, m));
      expect(m.pearsonR, `${scene.name} ref_gl vs SoftRenderer Pearson r`).toBeGreaterThan(0.65);
      expect(m.mae, `${scene.name} ref_gl vs SoftRenderer MAE`).toBeLessThan(30);
      expect(m.rmse, `${scene.name} ref_gl vs SoftRenderer RMSE`).toBeLessThan(35);
    }

    if (!gpuRenderer || !gpuWorld || !gpuModels || !gpuSky) {
      console.log(`=== WebGPU parity skipped: ${gpuUnavailableReason ?? 'not initialized'} ===`);
      return;
    }

    console.log(`\n=== q2ref-gl (${glOut[0].backend}) vs Headless WebGPU (demo1 ${WIDTH}x${HEIGHT}) ===`);
    const camera = new Camera(WIDTH, HEIGHT);
    const frameRenderer = (gpuRenderer as any).frameRenderer;

    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i];
      const f = scene.frame;
      const org = f.vieworg ?? [0, 0, 0];
      const ang = f.viewangles ?? [0, 0, 0];
      camera.setPerspective(FOV_Y, WIDTH / HEIGHT, 4, 4096);
      camera.setPosition(org[0], org[1], org[2]);
      camera.setRotation(ang[0], ang[1], ang[2]);

      const brushModels: BrushModelInstance[] = [];
      const renderEntities: RenderableEntity[] = [];
      const beams: Beam[] = [];
      const sprites: WorldSprite[] = [];
      for (const e of f.entities ?? []) {
        if ((e.flags ?? 0) & RF_BEAM) {
          const ci = (e.skinnum ?? 0) & 0xff;
          beams.push({
            start: { x: e.origin?.[0] ?? 0, y: e.origin?.[1] ?? 0, z: e.origin?.[2] ?? 0 },
            end: { x: e.oldorigin?.[0] ?? 0, y: e.oldorigin?.[1] ?? 0, z: e.oldorigin?.[2] ?? 0 },
            diameter: e.frame ?? 4,
            color: [paletteRgb[ci * 3] / 255, paletteRgb[ci * 3 + 1] / 255, paletteRgb[ci * 3 + 2] / 255],
            alpha: (e.flags ?? 0) & RF_TRANSLUCENT ? (e.alpha ?? 0.3) : 1,
          });
        } else if (typeof e.model === 'string' && e.model.endsWith('.sp2')) {
          const sp = gpuModels.sprites.get(e.model);
          const sf = sp ? sp.frames[(e.frame ?? 0) % sp.frames.length] : undefined;
          if (!sf) continue;
          sprites.push({
            origin: { x: e.origin?.[0] ?? 0, y: e.origin?.[1] ?? 0, z: e.origin?.[2] ?? 0 },
            width: sf.width,
            height: sf.height,
            originX: sf.originX,
            originY: sf.originY,
            texture: sf.name,
            alpha: (e.flags ?? 0) & RF_TRANSLUCENT ? (e.alpha ?? 1) : 1,
          });
        } else if (typeof e.model === 'string' && e.model.startsWith('*')) {
          brushModels.push({
            model: Number(e.model.slice(1)),
            origin: { x: e.origin?.[0] ?? 0, y: e.origin?.[1] ?? 0, z: e.origin?.[2] ?? 0 },
            angles: { x: e.angles?.[0] ?? 0, y: e.angles?.[1] ?? 0, z: e.angles?.[2] ?? 0 },
            frame: e.frame,
          });
        } else if (typeof e.model === 'string' && e.model.endsWith('.md2')) {
          const md2 = gpuModels.models.get(e.model);
          if (!md2) continue;
          const skinIdx = e.skinnum ?? 0;
          const skinName = md2.skins[skinIdx]?.name ?? md2.skins[0]?.name;
          const lerp = 1 - (e.backlerp ?? 0);
          renderEntities.push({
            type: 'md2',
            model: md2,
            blend: frameBlend(md2, e.frame ?? 0, e.oldframe, lerp),
            transform: aliasModelTransform(
              { x: e.origin?.[0] ?? 0, y: e.origin?.[1] ?? 0, z: e.origin?.[2] ?? 0 },
              { x: e.angles?.[0] ?? 0, y: e.angles?.[1] ?? 0, z: e.angles?.[2] ?? 0 },
            ),
            skin: skinName,
            flags: e.flags ?? 0,
            alpha: (e.flags ?? 0) & RF_TRANSLUCENT ? (e.alpha ?? 0.5) : undefined,
          });
        }
      }

      const dlights: DLight[] = (f.dlights ?? []).map((d) => ({
        origin: { x: d.origin[0], y: d.origin[1], z: d.origin[2] },
        color: { x: d.color[0], y: d.color[1], z: d.color[2] },
        intensity: d.intensity,
        die: 0,
      }));

      let particles: ParticleSystem | undefined;
      if (f.particles && f.particles.length > 0) {
        particles = new ParticleSystem(64, new RandomGenerator({ seed: 1 }));
        for (const p of f.particles) {
          const ci = p.color & 255;
          particles.spawn({
            position: { x: p.origin[0], y: p.origin[1], z: p.origin[2] },
            color: [
              paletteRgb[ci * 3] / 255,
              paletteRgb[ci * 3 + 1] / 255,
              paletteRgb[ci * 3 + 2] / 255,
              p.alpha,
            ],
            size: 2.5,
            lifetime: 10,
            gravity: 0,
          });
        }
      }

      gpuRenderer.setUnderwaterWarp(Boolean((f.rdflags ?? 0) & RDF_UNDERWATER));
      gpuRenderer.renderFrame(
        {
          camera,
          world: gpuWorld,
          sky: { cubemap: gpuSky },
          timeSeconds: f.time ?? 0,
          dlights,
          particles,
          brushModels,
          beams,
          sprites,
          ...(f.blend && f.blend[3] > 0 ? { waterTint: f.blend as [number, number, number, number] } : {}),
          onDraw2D: scene.draw2d
            ? () => {
                gpuRenderer!.begin2D();
                const c = paletteRgb;
                gpuRenderer!.drawfillRect(8, 8, 64, 24, [c[120 * 3] / 255, c[120 * 3 + 1] / 255, c[120 * 3 + 2] / 255, 1]);
                if (gpuHealthPic) gpuRenderer!.drawPic(16, 196, gpuHealthPic);
                gpuRenderer!.end2D();
              }
            : undefined,
        },
        renderEntities,
      );

      const gpuRgba = await captureTexture(gpuRenderer.device, frameRenderer.headlessTarget, WIDTH, HEIGHT);
      const gpuStats = frameStats(gpuRgba);
      const m = compareRgba(glFrames[i], gpuRgba);
      console.log(
        `${fmtMetrics(scene.name, m)} nb=(${(m.nonBlackFracA * 100).toFixed(0)}%,${(m.nonBlackFracB * 100).toFixed(0)}%) uniq=${gpuStats.uniqueSample}`,
      );
      expect(gpuStats.nonBlackFrac, `${scene.name} WebGPU non-blank`).toBeGreaterThan(0.5);
      expect(gpuStats.uniqueSample, `${scene.name} WebGPU not flat`).toBeGreaterThan(16);
      if (scene.gpuMinR !== undefined) {
        expect(m.pearsonR, `${scene.name} ref_gl vs WebGPU Pearson r`).toBeGreaterThan(scene.gpuMinR);
      }
      expect(m.mae, `${scene.name} ref_gl vs WebGPU MAE`).toBeLessThan(scene.gpuMaxMae);
    }
  });
});

/**
 * Differential 3D parity tests: pure-TS `ref_soft` port (packages/engine/src/render/soft/) against
 * id's unmodified C `ref_soft` (oracle/build/q2ref-soft and oracle/build/q2demo-soft).
 *
 * Every test asserts 0 differing bytes on R_LightPoint, vid.buffer, and the 768-byte palette.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  PakArchive,
  parseBsp,
  RF_BEAM,
  RF_DEPTHHACK,
  RF_FULLBRIGHT,
  RF_GLOW,
  RF_MINLIGHT,
  RF_SHELL_BLUE,
  RF_SHELL_DOUBLE,
  RF_SHELL_GREEN,
  RF_SHELL_HALF_DAM,
  RF_SHELL_RED,
  RF_TRANSLUCENT,
  RF_WEAPONMODEL,
  RDF_UNDERWATER,
  SoftRenderer,
  type SoftDrawCmd,
  type SoftEntityInput,
  type SoftFileSource,
  type SoftFrameInput,
} from '@quake2ts/engine';
import { RandomGenerator } from '@quake2ts/shared';
import { OriginalClient } from '../../packages/client/src/cl/client';
import { CS_SKY, CS_SKYAXIS, CS_SKYROTATE } from '../../packages/client/src/cl/defs';
import { entityKey, pakAssets, readCDemo } from './demo/lockstep';

const ORACLE_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(ORACLE_DIR, '..');
const DEMO_PAK_DIR = join(REPO_ROOT, '.paks');
const DEMO_PAK = join(DEMO_PAK_DIR, 'baseq2', 'pak0.pak');
const HAS_DEMO_PAK = existsSync(DEMO_PAK);
const HAS_SOFT_BIN = existsSync(process.env.Q2REF_SOFT_BIN ?? join(ORACLE_DIR, 'build', 'q2ref-soft'));
const HAS_DEMO_SOFT_BIN = existsSync(process.env.Q2DEMO_SOFT_BIN ?? join(ORACLE_DIR, 'build', 'q2demo-soft'));

function softBin(): string {
  const bin = process.env.Q2REF_SOFT_BIN ?? join(ORACLE_DIR, 'build', 'q2ref-soft');
  if (!existsSync(bin)) throw new Error(`${bin} is not built (oracle/soft/build.sh)`);
  return bin;
}

function demoSoftBin(): string {
  const bin = process.env.Q2DEMO_SOFT_BIN ?? join(ORACLE_DIR, 'build', 'q2demo-soft');
  if (!existsSync(bin)) throw new Error(`${bin} is not built (oracle/soft/build.sh)`);
  return bin;
}

function runSoft(commands: readonly string[], pakArg = DEMO_PAK): any[] {
  const res = spawnSync(softBin(), [pakArg], {
    input: commands.join('\n') + '\n',
    maxBuffer: 512 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`q2ref-soft failed (status ${res.status}): ${res.stderr.toString()}`);
  }
  const lines = res.stdout.toString().trim().split('\n').filter(Boolean);
  if (lines.length !== commands.length) {
    throw new Error(`q2ref-soft returned ${lines.length} responses for ${commands.length} commands`);
  }
  return lines.map((line) => JSON.parse(line));
}

function b64(s: string): Buffer {
  return Buffer.from(s, 'base64');
}

function pakSource(pak: PakArchive): SoftFileSource {
  return {
    readFile: (path: string) => {
      const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
      return pak.getEntry(normalized) ? pak.readFile(normalized) : null;
    },
  };
}

function pixelDiff(c: Uint8Array, ts: Uint8Array, width: number, label: string): string | null {
  if (c.length !== ts.length) return `${label}: length C=${c.length} vs TS=${ts.length}`;
  let count = 0;
  let first = -1;
  for (let i = 0; i < c.length; i++) {
    if (c[i] !== ts[i]) {
      if (first < 0) first = i;
      count++;
    }
  }
  if (first < 0) return null;
  const x = first % width;
  const y = Math.floor(first / width);
  return `${label}: ${count}/${c.length} differing bytes; first at (${x},${y}) [${first}]: C=${c[first]} TS=${ts[first]}`;
}

function zDiff(cBytes: Uint8Array, tsZ: Int16Array, width: number, label: string): string | null {
  const cZ = new Int16Array(cBytes.buffer, cBytes.byteOffset, cBytes.byteLength >> 1);
  if (cZ.length !== tsZ.length) return `${label} zbuf: length C=${cZ.length} vs TS=${tsZ.length}`;
  let count = 0;
  let first = -1;
  for (let i = 0; i < cZ.length; i++) {
    if (cZ[i] !== tsZ[i]) {
      if (first < 0) first = i;
      count++;
    }
  }
  if (first < 0) return null;
  const x = first % width;
  const y = Math.floor(first / width);
  return `${label} zbuf: ${count}/${cZ.length} differing shorts; first at (${x},${y}): C=${cZ[first]} TS=${tsZ[first]}`;
}

function frameToJson(input: SoftFrameInput, w: number, h: number): string {
  const obj: Record<string, unknown> = {
    x: input.x ?? 0,
    y: input.y ?? 0,
    w: input.width ?? w,
    h: input.height ?? h,
    fov: [input.fovX ?? 90, input.fovY ?? 73.739795],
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
  if (input.dlights) {
    obj.dlights = input.dlights;
  }
  if (input.particles) {
    obj.particles = input.particles.map((p) => [p.origin[0], p.origin[1], p.origin[2], p.color, p.alpha]);
  }
  return JSON.stringify(obj);
}

function readDemo1Sky(pak: PakArchive): { name: string; rotate: number; axis: [number, number, number] } {
  const bsp = pak.readFile('maps/demo1.bsp');
  const map = parseBsp(bsp.buffer.slice(bsp.byteOffset, bsp.byteOffset + bsp.byteLength) as ArrayBuffer);
  const props = map.entities.worldspawn?.properties ?? {};
  const name = props.sky ?? 'unit1_';
  const rotate = Number(props.skyrotate ?? 0);
  const axisParts = (props.skyaxis ?? '0 0 1').split(/\s+/).map(Number);
  return { name, rotate, axis: [axisParts[0] || 0, axisParts[1] || 0, axisParts[2] || 1] };
}

function readDefaultCfg(pak: PakArchive): { viewsize: number; crosshair: number } {
  let viewsize = 100;
  let crosshair = 0;
  if (!pak.getEntry('default.cfg')) return { viewsize, crosshair };
  const text = Buffer.from(pak.readFile('default.cfg')).toString('utf8');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*set\s+(viewsize|crosshair)\s+"?([^"\s]+)"?/i);
    if (!m) continue;
    if (m[1].toLowerCase() === 'viewsize') viewsize = Number(m[2]);
    if (m[1].toLowerCase() === 'crosshair') crosshair = Number(m[2]);
  }
  return { viewsize, crosshair };
}

function floatDiff(c: readonly number[], ts: readonly number[], label: string): string | null {
  for (let i = 0; i < 3; i++) {
    if (Math.fround(c[i]) !== Math.fround(ts[i])) {
      return `${label}[${i}]: C=${Math.fround(c[i])} TS=${Math.fround(ts[i])}`;
    }
  }
  return null;
}

describe.skipIf(!HAS_DEMO_PAK || !HAS_SOFT_BIN)('TS ref_soft 3D matches id C ref_soft (demo pak0)', () => {
  let pak: PakArchive;
  let files: SoftFileSource;
  let sky: { name: string; rotate: number; axis: [number, number, number] };
  let firstSprite: string | null = null;

  beforeAll(() => {
    const buf = readFileSync(DEMO_PAK);
    pak = PakArchive.fromArrayBuffer('pak0.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    files = pakSource(pak);
    sky = readDemo1Sky(pak);
    const sp2 = pak.listEntries().find((e) => e.name.toLowerCase().endsWith('.sp2'));
    firstSprite = sp2 ? sp2.name.replace(/\\/g, '/') : null;
  });

  function setupDemo1(mode: number, cvars: Record<string, number> = {}) {
    const ts = new SoftRenderer(files, { mode, gamma: 1 });
    const cmds: string[] = [`init ${mode} 1`];
    for (const [k, v] of Object.entries(cvars)) {
      ts.setCvar(k, v);
      cmds.push(`cvar ${k} ${v}`);
    }
    ts.beginRegistration('demo1');
    ts.setSky(sky.name, sky.rotate, sky.axis);
    ts.endRegistration();
    cmds.push('begin_reg demo1', `set_sky ${sky.name} ${sky.rotate} ${sky.axis.join(' ')}`, 'end_reg');
    return { ts, cmds };
  }

  function runShots(
    mode: number,
    w: number,
    h: number,
    cvars: Record<string, number>,
    shots: { name: string; frame: SoftFrameInput; cvars?: Record<string, number> }[],
  ) {
    const { ts, cmds } = setupDemo1(mode, cvars);
    const expected: { name: string; rIdx: number; zIdx: number; pixels: Uint8Array; pal: Uint8Array; z: Int16Array }[] = [];
    for (const shot of shots) {
      if (shot.cvars) {
        for (const [k, v] of Object.entries(shot.cvars)) {
          ts.setCvar(k, v);
          cmds.push(`cvar ${k} ${v}`);
        }
      }
      ts.renderFrame(shot.frame);
      const rIdx = cmds.length;
      cmds.push(`render ${frameToJson(shot.frame, w, h)}`);
      const zIdx = cmds.length;
      cmds.push('dump_z');
      expected.push({
        name: shot.name,
        rIdx,
        zIdx,
        pixels: ts.buffer.slice(),
        pal: ts.currentPaletteRgb.slice(),
        z: ts.zbuffer.slice(),
      });
    }
    const out = runSoft(cmds);
    for (const e of expected) {
      const r = out[e.rIdx];
      expect(r.error, `${e.name} render error`).toBeUndefined();
      const pd = pixelDiff(b64(r.pixels), e.pixels, w, e.name);
      if (pd) {
        const zr = out[e.zIdx];
        const zd = zr && !zr.error ? zDiff(b64(zr.zbuffer), e.z, w, e.name) : null;
        throw new Error(zd ? `${pd}\n  ${zd}` : pd);
      }
      const pald = pixelDiff(b64(r.palette), e.pal, 256, `${e.name} palette`);
      expect(pald).toBeNull();
    }
  }

  it('R_LightPoint matches exactly on 200 seeded points (plain + styles + dlights)', () => {
    const { ts, cmds } = setupDemo1(0);
    const rng = new RandomGenerator({ seed: 0x1167 });
    const pts: [number, number, number][] = [
      [128, -320, 54],
      [480, 272, -18],
      [608, -224, -146],
      [-392, 840, -82],
      [-1592, 1528, 150],
    ];
    for (let i = 0; i < 195; i++) {
      pts.push([
        Math.fround(rng.frandomRange(-1600, 800)),
        Math.fround(rng.frandomRange(-600, 1700)),
        Math.fround(rng.frandomRange(-200, 200)),
      ]);
    }
    const tsColors: [number, number, number][] = [];
    const baseIdx = cmds.length;
    for (const p of pts) {
      tsColors.push(ts.lightPoint(p));
      cmds.push(`lightpoint ${p[0]} ${p[1]} ${p[2]}`);
    }
    // Also test with dimmed lightstyles and an active dlight from a prior render
    const styledFrame: SoftFrameInput = {
      vieworg: [128, -320, 54],
      viewangles: [0, 135, 0],
      lightstyles: Array.from({ length: 64 }, (_, i) => (i === 0 ? [0.4, 0.4, 0.4] : [1.2, 0.8, 0.5]) as [number, number, number]),
      dlights: [{ origin: [128, -320, 60], color: [1, 0.5, 0], intensity: 250 }],
    };
    ts.renderFrame(styledFrame);
    const styleRenderIdx = cmds.length;
    cmds.push(`render ${frameToJson(styledFrame, 320, 240)}`);
    const styledPts: [number, number, number][] = [[128, -320, 54], [150, -300, 40], [480, 272, -18]];
    const styledColors = styledPts.map((p) => ts.lightPoint(p));
    for (const p of styledPts) cmds.push(`lightpoint ${p[0]} ${p[1]} ${p[2]}`);

    const out = runSoft(cmds);
    for (let i = 0; i < pts.length; i++) {
      const c = out[baseIdx + i];
      expect(c.error).toBeUndefined();
      expect(floatDiff(c.color, tsColors[i], `lightpoint[${i}] (${pts[i].join(',')})`)).toBeNull();
    }
    expect(out[styleRenderIdx].error).toBeUndefined();
    for (let i = 0; i < styledPts.length; i++) {
      const c = out[styleRenderIdx + 1 + i];
      expect(c.error).toBeUndefined();
      expect(floatDiff(c.color, styledColors[i], `styled lightpoint[${i}]`)).toBeNull();
    }
  });

  it('world BSP, skybox, water, alpha, dlights, styles, warp, fullbright, stipple (320x240 & 640x480)', () => {
    const baseShots: { name: string; frame: SoftFrameInput; cvars?: Record<string, number> }[] = [
      { name: 'player-start', frame: { vieworg: [128, -320, 54], viewangles: [0, 135, 0] } },
      { name: 'dm-courtyard-sky', frame: { vieworg: [480, 272, -18], viewangles: [0, 180, 0] } },
      { name: 'dm-lower-hall', frame: { vieworg: [608, -224, -146], viewangles: [0, 45, 0] } },
      { name: 'dm-west-sky', frame: { vieworg: [-392, 840, -82], viewangles: [0, 0, 0] } },
      { name: 'coop-far-start', frame: { vieworg: [-1592, 1528, 150], viewangles: [10, 0, 0] } },
      {
        name: 'dlight-and-time',
        frame: {
          vieworg: [128, -320, 54],
          viewangles: [0, 135, 0],
          time: 1.75,
          dlights: [
            { origin: [60, -240, 40], color: [1, 0.5, 0.1], intensity: 250 },
            { origin: [180, -360, 80], color: [0.2, 0.6, 1], intensity: 180 },
          ],
        },
      },
      {
        name: 'animated-styles',
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [0, 180, 0],
          lightstyles: Array.from({ length: 64 }, (_, i) => (i === 0 ? [0.5, 0.5, 0.5] : [1.8, 1.8, 1.8]) as [number, number, number]),
        },
      },
      {
        name: 'underwater-warp',
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [15, 180, 0],
          time: 2.3,
          rdflags: RDF_UNDERWATER,
          blend: [0.2, 0.3, 0.5, 0.35],
        },
      },
      {
        name: 'fullbright',
        cvars: { r_fullbright: 1 },
        frame: { vieworg: [128, -320, 54], viewangles: [0, 135, 0] },
      },
      {
        name: 'stipple-alpha',
        cvars: { r_fullbright: 0, sw_stipplealpha: 1 },
        frame: { vieworg: [-392, 840, -82], viewangles: [0, 0, 0], time: 0.9 },
      },
    ];

    runShots(0, 320, 240, { r_drawentities: 0 }, baseShots);
    runShots(3, 640, 480, { r_drawentities: 0 }, [
      baseShots[0],
      baseShots[1],
      baseShots[5],
      baseShots[7],
    ]);
  });

  it('brush models (moved, rotated, animated frame)', () => {
    runShots(0, 320, 240, { r_drawentities: 1 }, [
      {
        name: 'door-shut',
        frame: {
          vieworg: [-1000, 1632, 0],
          viewangles: [0, 180, 0],
          entities: [{ model: '*19', origin: [0, 0, 0], angles: [0, 0, 0] }],
        },
      },
      {
        name: 'door-raised-rotated',
        frame: {
          vieworg: [-1000, 1632, 0],
          viewangles: [0, 180, 0],
          entities: [{ model: '*19', origin: [0, 0, 96], angles: [0, 15, 0] }],
        },
      },
      {
        name: 'wall-and-door',
        frame: {
          vieworg: [28, 24, 64],
          viewangles: [0, 90, 0],
          time: 1.25,
          entities: [
            { model: '*20', origin: [0, 0, 0], angles: [0, 0, 0], frame: 1 },
            { model: '*19', origin: [0, 0, 40], angles: [0, 0, 0] },
          ],
        },
      },
    ]);
  });

  it('MD2 alias models, view weapon, shells, sprites, beams, and particles', () => {
    const soldier = 'models/monsters/soldier/tris.md2';
    const armor = 'models/items/armor/jacket/tris.md2';
    const blaster = 'models/weapons/v_blast/tris.md2';

    const shots: { name: string; frame: SoftFrameInput; cvars?: Record<string, number> }[] = [
      {
        name: 'soldier-and-armor-flags',
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [0, 180, 0],
          entities: [
            { model: soldier, origin: [360, 272, -40], angles: [0, 20, 0], frame: 0, oldframe: 0, backlerp: 0, skinnum: 0 },
            { model: soldier, origin: [360, 210, -40], angles: [0, 340, 0], frame: 6, oldframe: 5, backlerp: 0.5, skinnum: 2, flags: RF_GLOW },
            { model: soldier, origin: [360, 330, -40], angles: [0, 90, 0], frame: 2, oldframe: 1, backlerp: 0.25, skinnum: 4, flags: RF_FULLBRIGHT },
            { model: armor, origin: [410, 272, -40], angles: [0, 45, 0], frame: 0, flags: RF_MINLIGHT },
            { model: armor, origin: [410, 230, -40], angles: [0, 90, 0], frame: 0, flags: RF_TRANSLUCENT, alpha: 0.5 },
            { model: armor, origin: [410, 310, -40], angles: [0, 135, 0], frame: 0, flags: RF_TRANSLUCENT, alpha: 0.25 },
          ],
        },
      },
      {
        name: 'shells',
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [0, 180, 0],
          time: 0.7,
          entities: [
            { model: soldier, origin: [360, 272, -40], angles: [0, 0, 0], frame: 0, flags: RF_SHELL_RED },
            { model: soldier, origin: [360, 215, -40], angles: [0, 0, 0], frame: 0, flags: RF_SHELL_GREEN },
            { model: soldier, origin: [360, 330, -40], angles: [0, 0, 0], frame: 0, flags: RF_SHELL_BLUE },
            { model: armor, origin: [400, 245, -40], angles: [0, 0, 0], frame: 0, flags: RF_SHELL_DOUBLE },
            { model: armor, origin: [400, 300, -40], angles: [0, 0, 0], frame: 0, flags: RF_SHELL_HALF_DAM },
          ],
        },
      },
      {
        name: 'view-weapon-right',
        cvars: { hand: 0 },
        frame: {
          vieworg: [128, -320, 54],
          viewangles: [0, 135, 0],
          entities: [
            {
              model: blaster,
              origin: [128, -320, 54],
              oldorigin: [128, -320, 54],
              angles: [0, 135, 0],
              frame: 6,
              oldframe: 5,
              backlerp: 0.5,
              flags: RF_MINLIGHT | RF_DEPTHHACK | RF_WEAPONMODEL,
            },
          ],
        },
      },
      {
        name: 'view-weapon-left',
        cvars: { hand: 1 },
        frame: {
          vieworg: [128, -320, 54],
          viewangles: [0, 135, 0],
          entities: [
            {
              model: blaster,
              origin: [128, -320, 54],
              oldorigin: [128, -320, 54],
              angles: [0, 135, 0],
              frame: 10,
              oldframe: 10,
              backlerp: 0,
              flags: RF_MINLIGHT | RF_DEPTHHACK | RF_WEAPONMODEL,
            },
          ],
        },
      },
      {
        name: 'beam-and-particles',
        cvars: { hand: 0 },
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [0, 180, 0],
          entities: [
            { model: null, origin: [320, 210, -30], oldorigin: [320, 340, 20], frame: 4, skinnum: 0xf2f2f0f0, flags: RF_BEAM | RF_TRANSLUCENT, alpha: 0.3 },
          ],
          particles: [
            { origin: [400, 272, -18], color: 224, alpha: 1.0 },
            { origin: [400, 260, -18], color: 232, alpha: 0.5 },
            { origin: [400, 284, -18], color: 210, alpha: 0.25 },
            { origin: [360, 272, 0], color: 110, alpha: 1.0 },
            { origin: [360, 250, -30], color: 240, alpha: 0.6 },
          ],
        },
      },
    ];

    if (firstSprite) {
      shots.push({
        name: 'sprite',
        frame: {
          vieworg: [480, 272, -18],
          viewangles: [0, 180, 0],
          entities: [
            { model: firstSprite, origin: [380, 272, -10], angles: [0, 0, 0], frame: 0 },
            { model: firstSprite, origin: [380, 230, -10], angles: [0, 0, 0], frame: 2, flags: RF_TRANSLUCENT, alpha: 0.5 },
          ],
        },
      });
    }

    runShots(0, 320, 240, { r_drawentities: 1 }, shots);
  });

  const demoEvery = process.env.SOFT_DEMO_ALL ? '1' : (process.env.SOFT_DEMO_EVERY ?? '100');
  const demoTimeoutMs = demoEvery === '1' ? 600_000 : 180_000;
  it.skipIf(!HAS_DEMO_SOFT_BIN)('q2demo1.dm2 full 3D (-3d.raw) and 3D+2D (.raw + .pal) pixel lockstep', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'q2demo-soft-3d-'));
    try {
      execFileSync(demoSoftBin(), [DEMO_PAK_DIR, tmp, '25', demoEvery], { stdio: 'pipe' });
      const frames = readCDemo(join(tmp, 'demo.jsonl'));
      const cfg = readDefaultCfg(pak);
      const firstVid = frames.find((fr) => fr.frame?.vid)?.frame?.vid as [number, number] | undefined;
      const w = firstVid?.[0] ?? 320;
      const h = firstVid?.[1] ?? 240;

      const client = new OriginalClient({
        assets: pakAssets(),
        vrect: { x: 0, y: 0, width: w, height: h },
        viewsize: cfg.viewsize,
        crosshair: cfg.crosshair,
      });
      const ts = new SoftRenderer(files, { mode: 0, gamma: 1 });
      if (w !== 320 || h !== 240) ts.setMode(3);

      let registeredMap = '';
      let skySet = false;
      let checked3d = 0;
      let checkedFull = 0;

      for (const cf of frames) {
        const cl = cf.frame;
        const out = client.runFrame({
          msec: cl?.msec ?? cf.tick?.msec ?? 25,
          realtime: cl?.realtime ?? 0,
          messages: cf.msgs,
          ack: cl?.ack ?? 0,
          seq: cl?.seq ?? 0,
        });

        // Register map + sky once the client prepares refresh (matching CL_PrepRefresh).
        const mapPath = client.configstrings[32 + 1]; // CS_MODELS + 1
        if (client.refreshPrepped && mapPath && mapPath !== registeredMap) {
          registeredMap = mapPath;
          const mapName = mapPath.replace(/^maps\//i, '').replace(/\.bsp$/i, '');
          ts.beginRegistration(mapName);
          const skyName = client.configstrings[CS_SKY] || 'unit1_';
          const skyRot = Number(client.configstrings[CS_SKYROTATE] || 0);
          const axisParts = (client.configstrings[CS_SKYAXIS] || '0 0 1').split(/\s+/).map(Number);
          ts.setSky(skyName, skyRot, [axisParts[0] || 0, axisParts[1] || 0, axisParts[2] || 1]);
          ts.endRegistration();
          skySet = true;
        }

        const tag = String(cf.f).padStart(5, '0');
        const shot3dPath = join(tmp, 'shots', `f${tag}-3d.raw`);
        const shotFullPath = join(tmp, 'shots', `f${tag}.raw`);
        const shotPalPath = join(tmp, 'shots', `f${tag}.pal`);
        if (!existsSync(shot3dPath) && !existsSync(shotFullPath)) continue;
        // At demo end, q2demo can emit a post-demo 2D-only frame with no R_RenderFrame call.
        if (!cf.ref && !existsSync(shot3dPath)) continue;

        expect(skySet, `frame ${cf.f}: map not registered`).toBe(true);
        expect(out.refdef, `frame ${cf.f}: no TS refdef`).toBeDefined();
        expect(cf.ref, `frame ${cf.f}: no C refdef`).toBeDefined();
        const rd = out.refdef!;

        // Match C's entity draw order 1-to-1: V_RenderView (cl_view.c:533, cl_scrn.c:608) sorts
        // cl.refdef.entities by raw C model/skin pointer addresses, which breaks exact `>=` int16
        // z-ties between overlapping entities (e.g. gibs) in r_polyse.c.
        const cEnts = cf.ref!.ents as typeof rd.entities;
        expect(rd.entities.length, `frame ${cf.f}: entity count`).toBe(cEnts.length);
        const byKey = new Map<string, typeof rd.entities>();
        for (const e of rd.entities) {
          const k = entityKey(e);
          const list = byKey.get(k);
          if (list) list.push(e);
          else byKey.set(k, [e]);
        }
        const orderedEnts: typeof rd.entities = [];
        for (const ce of cEnts) {
          const k = entityKey(ce);
          const list = byKey.get(k);
          const matched = list?.shift();
          expect(matched, `frame ${cf.f}: unmatched C entity ${k}`).toBeDefined();
          orderedEnts.push(matched!);
        }
        for (const [k, remaining] of byKey) {
          expect(remaining.length, `frame ${cf.f}: unmatched TS entity ${k}`).toBe(0);
        }

        ts.renderFrame({
          x: rd.x,
          y: rd.y,
          width: rd.width,
          height: rd.height,
          fovX: rd.fov_x,
          fovY: rd.fov_y,
          vieworg: rd.vieworg,
          viewangles: rd.viewangles,
          blend: rd.blend,
          time: rd.time,
          rdflags: rd.rdflags,
          areabits: rd.areabits,
          lightstyles: rd.lightstyles,
          entities: orderedEnts.map((e) => ({
            model: e.model,
            frame: e.frame,
            oldframe: e.oldframe,
            backlerp: e.backlerp,
            origin: e.origin,
            oldorigin: e.oldorigin,
            angles: e.angles,
            skinnum: e.skinnum,
            skin: e.skin,
            flags: e.flags,
            lightstyle: e.lightstyle,
            alpha: e.alpha,
          })),
          dlights: rd.dlights,
          particles: rd.particles,
        });

        if (existsSync(shot3dPath)) {
          const c3d = readFileSync(shot3dPath);
          const diff3d = pixelDiff(c3d, ts.buffer, w, `q2demo1 frame ${cf.f} (-3d)`);
          expect(diff3d).toBeNull();
          checked3d++;
        }

        if (existsSync(shotFullPath)) {
          ts.executeDrawCmds((out.draws ?? []) as SoftDrawCmd[]);
          const cFull = readFileSync(shotFullPath);
          const diffFull = pixelDiff(cFull, ts.buffer, w, `q2demo1 frame ${cf.f} (full)`);
          expect(diffFull).toBeNull();
          if (existsSync(shotPalPath)) {
            const cPal = readFileSync(shotPalPath);
            const diffPal = pixelDiff(cPal, ts.currentPaletteRgb, 256, `q2demo1 frame ${cf.f} (pal)`);
            expect(diffPal).toBeNull();
          }
          checkedFull++;
        }
      }

      console.log(`q2demo1.dm2 soft3d lockstep: checked3d=${checked3d}, checkedFull=${checkedFull} (0 differing bytes)`);
      expect(checked3d).toBeGreaterThanOrEqual(20);
      expect(checkedFull).toBeGreaterThanOrEqual(20);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, demoTimeoutMs);
});

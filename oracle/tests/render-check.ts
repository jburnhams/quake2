/**
 * Live gameplay software-renderer parity check for the game fuzzer (`scene.ts`, `fuzz.ts`).
 *
 * Samples `RefDef` frames (plus optional 3.21 HUD draw commands) emitted by `OriginalClient`,
 * renders every sampled frame once through id's C `q2ref-soft` binary (single batched process per
 * case) and once through the pure-TS `SoftRenderer`, and reports any non-zero byte difference on
 * the 3D framebuffer, 768-byte palette, 16-bit z-buffer, or post-HUD framebuffer.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PakArchive,
  RDF_UNDERWATER,
  RF_BEAM,
  SoftRenderer,
  calcSoftFovY,
  getVidModeInfo,
  type SoftDrawCmd,
  type SoftEntityInput,
  type SoftFileSource,
  type SoftFrameInput,
} from '@quake2ts/engine';
import type { RefDef } from '../../packages/client/src/cl/client';
import { arenaBsp, arenaFile, isArena } from './arena';
import type { Difference } from './compare';
import { BUILD_DIR, FULL_PAK_PATH } from './oracle';

export interface SoftRenderCheckOptions {
  /** Sample every Nth server frame (default 25 = every 2.5s of gameplay). */
  every?: number;
  /** Maximum frames rendered per case (default 6). */
  maxFrames?: number;
  /** Video mode (default 3 = 640x480, matching OriginalClient's default vrect). */
  mode?: number;
  /** Also compare 16-bit zbuffer shorts (default true). */
  zbuffer?: boolean;
  /** Also execute 3.21 HUD draw commands on top of the 3D frame and compare pixels (default true). */
  hud?: boolean;
  /** Optional multi-mod asset source for TS `SoftRenderer` and model existence checks. */
  fileSource?: SoftFileSource;
  /** Optional CLI arguments for `q2ref-soft` (e.g. `[basedir, game]`). */
  softArgs?: readonly string[];
  /** Optional on-disk BSP path to override via `map_file` in `q2ref-soft`. */
  mapFilePath?: string;
  /** Optional subprocess timeout in milliseconds for `q2ref-soft`. */
  timeoutMs?: number;
}

export interface SoftVisualDiffCapture {
  tick: number;
  stage: '3d' | 'hud';
  width: number;
  height: number;
  cPixels: Uint8Array;
  tsPixels: Uint8Array;
  cPalette: Uint8Array;
  tsPalette: Uint8Array;
}

export interface SoftSky {
  name: string;
  rotate: number;
  axis: [number, number, number];
}

interface SampledFrame {
  tick: number;
  sky: SoftSky;
  input: SoftFrameInput;
  drawCmds: SoftDrawCmd[];
}

export function softBinPath(): string {
  return process.env.Q2REF_SOFT_BIN ?? join(BUILD_DIR, 'q2ref-soft');
}

export function hasSoftRenderOracle(): boolean {
  return existsSync(softBinPath()) && existsSync(FULL_PAK_PATH);
}

let cachedFullPak: PakArchive | undefined;

export function getFullDemoPak(): PakArchive {
  if (!cachedFullPak) {
    const buf = readFileSync(FULL_PAK_PATH);
    cachedFullPak = PakArchive.fromArrayBuffer(
      'pak0.pak',
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
    );
  }
  return cachedFullPak;
}

export function normalizeAssetPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function makeSoftFileSource(map?: string, pak: PakArchive = getFullDemoPak()): SoftFileSource {
  const mapVpath = map && isArena(map) ? `maps/${map}.bsp`.toLowerCase() : null;
  return {
    readFile(path: string): Uint8Array | null {
      const normalized = normalizeAssetPath(path);
      if (mapVpath && normalized.toLowerCase() === mapVpath) {
        return arenaBsp(map!);
      }
      return pak.getEntry(normalized) ? pak.readFile(normalized) : null;
    },
  };
}

export function softFrameToJson(input: SoftFrameInput, w: number, h: number): string {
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

export function drawCmdToSoftLine(cmd: SoftDrawCmd): string {
  switch (cmd[0]) {
    case 'pic':
      return `draw_pic ${cmd[1]} ${cmd[2]} ${cmd[3]}`;
    case 'stretch':
      return `draw_stretch ${cmd[1]} ${cmd[2]} ${cmd[3]} ${cmd[4]} ${cmd[5]}`;
    case 'char':
      return `draw_char ${cmd[1]} ${cmd[2]} ${cmd[3]}`;
    case 'tile':
      return `draw_tile ${cmd[1]} ${cmd[2]} ${cmd[3]} ${cmd[4]} ${cmd[5]}`;
    case 'fill':
      return `draw_fill ${cmd[1]} ${cmd[2]} ${cmd[3]} ${cmd[4]} ${cmd[5]}`;
    case 'fade':
      return 'draw_fade';
  }
}

export function diffBytes(c: Uint8Array, ts: Uint8Array, width: number, label: string): string | null {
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

export function diffZBuffer(cBytes: Uint8Array, tsZ: Int16Array, width: number, label: string): string | null {
  const aligned = (cBytes.byteOffset & 1) === 0 ? cBytes : cBytes.slice();
  const cZ = new Int16Array(aligned.buffer, aligned.byteOffset, aligned.byteLength >> 1);
  if (cZ.length !== tsZ.length) return `${label}: length C=${cZ.length} vs TS=${tsZ.length}`;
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
  return `${label}: ${count}/${cZ.length} differing shorts; first at (${x},${y}): C=${cZ[first]} TS=${tsZ[first]}`;
}

export function runSoftOracleBatch(
  commands: readonly string[],
  pakOrArgs: string | readonly string[] = FULL_PAK_PATH,
  timeoutMs?: number,
): any[] {
  const bin = softBinPath();
  if (!existsSync(bin)) throw new Error(`${bin} is not built (oracle/soft/build.sh)`);
  const args = Array.isArray(pakOrArgs) ? [...pakOrArgs] : [pakOrArgs];
  const res = spawnSync(bin, args, {
    input: commands.join('\n') + '\n',
    maxBuffer: 512 * 1024 * 1024,
    timeout: timeoutMs,
  });
  if (res.error) {
    throw new Error(`q2ref-soft failed: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`q2ref-soft failed (status ${res.status}): ${res.stderr.toString()}`);
  }
  const lines = res.stdout.toString().trim().split('\n').filter(Boolean);
  if (lines.length !== commands.length) {
    throw new Error(`q2ref-soft returned ${lines.length} responses for ${commands.length} commands`);
  }
  return lines.map((line) => JSON.parse(line));
}

function fmtVec(v: readonly number[] | undefined): string {
  if (!v) return '(0 0 0)';
  return `(${v.map((x) => Math.round(x * 10) / 10).join(' ')})`;
}

export class SoftRenderCheck {
  private readonly every: number;
  private readonly maxFrames: number;
  private readonly mode: number;
  private readonly checkZ: boolean;
  private readonly checkHud: boolean;
  private readonly fileSource?: SoftFileSource;
  private readonly softArgs?: readonly string[];
  private readonly mapFilePath?: string;
  private readonly timeoutMs?: number;
  private readonly frames: SampledFrame[] = [];
  private seen = 0;
  private triggerExtras = 0;
  private comparedFrames = 0;
  private readonly seenTriggers = new Set<string>();
  firstVisualDiff?: SoftVisualDiffCapture;

  constructor(
    private readonly map: string,
    options: SoftRenderCheckOptions = {},
  ) {
    this.every = Math.max(1, options.every ?? 25);
    this.maxFrames = Math.max(1, options.maxFrames ?? 6);
    this.mode = options.mode ?? 3;
    this.checkZ = options.zbuffer ?? true;
    this.checkHud = options.hud ?? true;
    this.fileSource = options.fileSource;
    this.softArgs = options.softArgs;
    this.mapFilePath = options.mapFilePath;
    this.timeoutMs = options.timeoutMs;
  }

  get comparedFrameCount(): number {
    return this.comparedFrames;
  }

  isAvailable(): boolean {
    if (this.fileSource && this.softArgs) return existsSync(softBinPath());
    return hasSoftRenderOracle();
  }

  sample(
    tick: number,
    refdef: RefDef,
    sky: SoftSky,
    drawCmds: readonly SoftDrawCmd[] = [],
  ): void {
    if (!this.isAvailable() || this.frames.length >= this.maxFrames) return;

    const frameIndex = this.seen++;
    const periodic = frameIndex === 0 || frameIndex % this.every === 0;

    const triggers: string[] = [];
    if (refdef.rdflags & RDF_UNDERWATER) triggers.push('underwater');
    if (refdef.blend[3] > 0.01) triggers.push('blend');
    if (refdef.entities.some((e) => (e.flags & RF_BEAM) !== 0)) triggers.push('beam');
    if (refdef.entities.some((e) => !!e.model && e.model.endsWith('.sp2'))) triggers.push('sprite');
    if (refdef.dlights.length > 0) triggers.push('dlight');
    const newTrigger = triggers.find((t) => !this.seenTriggers.has(t));

    if (!periodic) {
      if (!newTrigger || this.triggerExtras >= 2) return;
      this.triggerExtras++;
    }
    for (const t of triggers) this.seenTriggers.add(t);

    const modeInfo = getVidModeInfo(this.mode);
    const w = modeInfo?.width ?? 640;
    const h = modeInfo?.height ?? 480;
    const useRefdefRect =
      refdef.x >= 0 && refdef.y >= 0 && refdef.x + refdef.width <= w && refdef.y + refdef.height <= h;

    const entities: SoftEntityInput[] = [];
    for (const e of refdef.entities) {
      if (typeof e.model === 'string' && (e.model.endsWith('.md2') || e.model.endsWith('.sp2'))) {
        const norm = normalizeAssetPath(e.model);
        const exists = this.fileSource ? this.fileSource.readFile(norm) !== null : !!getFullDemoPak().getEntry(norm);
        if (!exists) continue;
      }
      entities.push({
        model: e.model,
        frame: e.frame,
        oldframe: e.oldframe,
        backlerp: e.backlerp,
        origin: [e.origin[0], e.origin[1], e.origin[2]],
        oldorigin: [e.oldorigin[0], e.oldorigin[1], e.oldorigin[2]],
        angles: [e.angles[0], e.angles[1], e.angles[2]],
        skinnum: e.skinnum,
        skin: e.skin,
        flags: e.flags,
        lightstyle: e.lightstyle,
        alpha: e.alpha,
      });
    }

    this.frames.push({
      tick,
      sky: { name: sky.name, rotate: sky.rotate, axis: [sky.axis[0], sky.axis[1], sky.axis[2]] },
      input: {
        x: useRefdefRect ? refdef.x : 0,
        y: useRefdefRect ? refdef.y : 0,
        width: useRefdefRect ? refdef.width : w,
        height: useRefdefRect ? refdef.height : h,
        fovX: refdef.fov_x,
        fovY: useRefdefRect ? refdef.fov_y : calcSoftFovY(refdef.fov_x, w, h),
        vieworg: [refdef.vieworg[0], refdef.vieworg[1], refdef.vieworg[2]],
        viewangles: [refdef.viewangles[0], refdef.viewangles[1], refdef.viewangles[2]],
        blend: [refdef.blend[0], refdef.blend[1], refdef.blend[2], refdef.blend[3]],
        time: refdef.time,
        rdflags: refdef.rdflags,
        areabits: refdef.areabits ? new Uint8Array(refdef.areabits) : null,
        lightstyles: refdef.lightstyles.map((ls) => ({
          rgb: [ls.rgb[0], ls.rgb[1], ls.rgb[2]],
          white: ls.white,
        })),
        entities,
        dlights: refdef.dlights.map((d) => ({
          origin: [d.origin[0], d.origin[1], d.origin[2]],
          color: [d.color[0], d.color[1], d.color[2]],
          intensity: d.intensity,
        })),
        particles: refdef.particles.map((p) => ({
          origin: [p.origin[0], p.origin[1], p.origin[2]],
          color: p.color,
          alpha: p.alpha,
        })),
      },
      drawCmds: this.checkHud && useRefdefRect ? drawCmds.map((cmd) => [...cmd] as SoftDrawCmd) : [],
    });
  }

  differences(): Difference[] {
    this.comparedFrames = 0;
    if (this.frames.length === 0 || !this.isAvailable()) return [];

    const modeInfo = getVidModeInfo(this.mode) ?? { width: 640, height: 480 };
    const w = modeInfo.width;
    const h = modeInfo.height;
    const firstSky = this.frames[0]!.sky;

    const cmds: string[] = [`init ${this.mode} 1.0`, 'clear_z'];
    if (this.mapFilePath) {
      if (/[\r\n]/.test(this.mapFilePath)) {
        throw new Error(`Invalid mapFilePath containing newline: ${JSON.stringify(this.mapFilePath)}`);
      }
      cmds.push(`map_file maps/${this.map}.bsp ${this.mapFilePath}`);
    } else if (isArena(this.map)) {
      cmds.push(`map_file maps/${this.map}.bsp ${arenaFile(this.map)}`);
    }
    cmds.push(`begin_reg ${this.map}`);
    cmds.push(`set_sky ${firstSky.name} ${firstSky.rotate} ${firstSky.axis[0]} ${firstSky.axis[1]} ${firstSky.axis[2]}`);
    cmds.push('end_reg');

    const frameCmdMeta: {
      sample: SampledFrame;
      renderIdx: number;
      zIdx: number;
      hudDumpIdx: number;
    }[] = [];

    let curSky = `${firstSky.name}:${firstSky.rotate}:${firstSky.axis.join(',')}`;
    for (const sample of this.frames) {
      const skyKey = `${sample.sky.name}:${sample.sky.rotate}:${sample.sky.axis.join(',')}`;
      if (skyKey !== curSky) {
        cmds.push(`set_sky ${sample.sky.name} ${sample.sky.rotate} ${sample.sky.axis[0]} ${sample.sky.axis[1]} ${sample.sky.axis[2]}`);
        curSky = skyKey;
      }
      const renderIdx = cmds.length;
      cmds.push(`render ${softFrameToJson(sample.input, w, h)}`);
      const zIdx = this.checkZ ? cmds.length : -1;
      if (this.checkZ) cmds.push('dump_z');
      let hudDumpIdx = -1;
      if (sample.drawCmds.length > 0) {
        for (const d of sample.drawCmds) cmds.push(drawCmdToSoftLine(d));
        hudDumpIdx = cmds.length;
        cmds.push('dump');
      }
      frameCmdMeta.push({ sample, renderIdx, zIdx, hudDumpIdx });
    }

    let cOut: any[];
    try {
      cOut = runSoftOracleBatch(cmds, this.softArgs ?? FULL_PAK_PATH, this.timeoutMs);
    } catch (e) {
      return [{
        tick: this.frames[0]!.tick,
        key: 'render.soft.threw',
        row: `tick ${this.frames[0]!.tick} render.soft (${this.map}): q2ref-soft failed: ${(e as Error).message}`,
      }];
    }

    const out: Difference[] = [];
    const seen = new Set<string>();
    const add = (tick: number, key: string, detail: string) => {
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ tick, key, row: `tick ${tick} render.soft (${this.map}): ${detail}` });
    };

    for (let i = 0; i < cmds.length; i++) {
      if (cOut[i]?.error) {
        add(this.frames[0]!.tick, 'render.soft.threw', `q2ref-soft error on "${cmds[i]!.slice(0, 80)}": ${cOut[i].error}`);
        return out;
      }
    }

    const files = this.fileSource ?? makeSoftFileSource(this.map);
    let ts: SoftRenderer;
    try {
      ts = new SoftRenderer(files, { mode: this.mode, gamma: 1.0 });
      ts.beginRegistration(this.map);
      ts.setSky(firstSky.name, firstSky.rotate, firstSky.axis);
      ts.endRegistration();
    } catch (e) {
      add(this.frames[0]!.tick, 'render.soft.threw', `TS SoftRenderer init threw: ${(e as Error).message}`);
      return out;
    }

    curSky = `${firstSky.name}:${firstSky.rotate}:${firstSky.axis.join(',')}`;
    for (const meta of frameCmdMeta) {
      const { sample, renderIdx, zIdx, hudDumpIdx } = meta;
      const context = `org=${fmtVec(sample.input.vieworg)} ang=${fmtVec(sample.input.viewangles)} ents=${sample.input.entities?.length ?? 0} dl=${sample.input.dlights?.length ?? 0} p=${sample.input.particles?.length ?? 0}`;
      const skyKey = `${sample.sky.name}:${sample.sky.rotate}:${sample.sky.axis.join(',')}`;
      if (skyKey !== curSky) {
        ts.setSky(sample.sky.name, sample.sky.rotate, sample.sky.axis);
        curSky = skyKey;
      }
      try {
        ts.renderFrame(sample.input);
      } catch (e) {
        add(sample.tick, 'render.soft.threw', `TS renderFrame threw (${context}): ${(e as Error).message}`);
        continue;
      }

      const cRender = cOut[renderIdx];
      const cPixels = new Uint8Array(Buffer.from(cRender.pixels, 'base64'));
      const cPalette = new Uint8Array(Buffer.from(cRender.palette, 'base64'));
      const pixDiff = diffBytes(cPixels, ts.buffer, w, `pixels (${context})`);
      this.comparedFrames++;
      if (pixDiff) {
        if (!this.firstVisualDiff) {
          this.firstVisualDiff = {
            tick: sample.tick,
            stage: '3d',
            width: w,
            height: h,
            cPixels,
            tsPixels: ts.buffer.slice(),
            cPalette,
            tsPalette: ts.currentPaletteRgb.slice(),
          };
        }
        add(sample.tick, 'render.soft.pixels', pixDiff);
      }

      const palDiff = diffBytes(cPalette, ts.currentPaletteRgb, 256, `palette (${context})`);
      if (palDiff) add(sample.tick, 'render.soft.palette', palDiff);

      if (zIdx >= 0) {
        const zMsg = diffZBuffer(Buffer.from(cOut[zIdx].zbuffer, 'base64'), ts.zbuffer, w, `zbuf (${context})`);
        if (zMsg) add(sample.tick, 'render.soft.zbuf', zMsg);
      }

      if (hudDumpIdx >= 0) {
        try {
          ts.executeDrawCmds(sample.drawCmds);
          const cHud = new Uint8Array(Buffer.from(cOut[hudDumpIdx].pixels, 'base64'));
          const hudDiff = diffBytes(cHud, ts.buffer, w, `hud (${sample.drawCmds.length} cmds, ${context})`);
          if (hudDiff) {
            if (!this.firstVisualDiff) {
              this.firstVisualDiff = {
                tick: sample.tick,
                stage: 'hud',
                width: w,
                height: h,
                cPixels: cHud,
                tsPixels: ts.buffer.slice(),
                cPalette,
                tsPalette: ts.currentPaletteRgb.slice(),
              };
            }
            add(sample.tick, 'render.soft.hud', hudDiff);
          }
        } catch (e) {
          add(sample.tick, 'render.soft.threw', `TS executeDrawCmds threw (${context}): ${(e as Error).message}`);
        }
      }
    }

    return out;
  }
}

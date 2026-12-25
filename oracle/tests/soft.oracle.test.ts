/**
 * Differential tests: TS `SoftRenderer` (packages/engine/src/render/soft/) against id's unmodified
 * C `ref_soft` (oracle/build/q2ref-soft and oracle/build/q2demo-soft).
 *
 * Every test asserts 0 differing bytes on palettes, colormaps, decoded image mips, and 8-bit
 * framebuffers (vid.buffer).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PakArchive, SoftRenderer, type SoftDrawCmd, type SoftFileSource } from '@quake2ts/engine';
import { readCDemo } from './demo/lockstep';

const ORACLE_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(ORACLE_DIR, '..');
const DEMO_PAK_DIR = join(REPO_ROOT, '.paks');
const DEMO_PAK = join(DEMO_PAK_DIR, 'baseq2', 'pak0.pak');
const REPO_PAK = join(REPO_ROOT, 'pak.pak');
const PAK = existsSync(DEMO_PAK) ? DEMO_PAK : REPO_PAK;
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

function runSoft(commands: readonly string[], pakArg = PAK): any[] {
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

function firstByteDiff(c: Uint8Array, ts: Uint8Array): string | null {
  if (c.length !== ts.length) return `length ${c.length} vs ${ts.length}`;
  let count = 0;
  let first = -1;
  for (let i = 0; i < c.length; i++) {
    if (c[i] !== ts[i]) {
      if (first < 0) first = i;
      count++;
    }
  }
  return first < 0 ? null : `${count} differing bytes; first at ${first}: C=${c[first]} TS=${ts[first]}`;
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

function drawCmdToLine(cmd: SoftDrawCmd): string {
  switch (cmd[0]) {
    case 'pic': return `draw_pic ${cmd[1]} ${cmd[2]} ${cmd[3]}`;
    case 'stretch': return `draw_stretch ${cmd[1]} ${cmd[2]} ${cmd[3]} ${cmd[4]} ${cmd[5]}`;
    case 'char': return `draw_char ${cmd[1]} ${cmd[2]} ${cmd[3]}`;
    case 'tile': return `draw_tile ${cmd[1]} ${cmd[2]} ${cmd[3]} ${cmd[4]} ${cmd[5]}`;
    case 'fill': return `draw_fill ${cmd[1]} ${cmd[2]} ${cmd[3]} ${cmd[4]} ${cmd[5]}`;
    case 'fade': return 'draw_fade';
  }
}

describe.skipIf(!HAS_SOFT_BIN)(`TS ref_soft Slice 1 matches id C ref_soft (${HAS_DEMO_PAK ? 'demo pak0' : 'repo pak'})`, () => {
  let pak: PakArchive;
  let files: SoftFileSource;

  beforeAll(() => {
    const buf = readFileSync(PAK);
    pak = PakArchive.fromArrayBuffer('pak0.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    files = pakSource(pak);
  });

  it('colormap, alphamap, and base palette (d_8to24)', () => {
    const [init, cmap] = runSoft(['init 0 1', 'colormap']);
    expect(init.error).toBeUndefined();
    expect(cmap.error).toBeUndefined();

    const ts = new SoftRenderer(files, { mode: 0, gamma: 1 });
    expect(firstByteDiff(b64(cmap.colormap), ts.vid.colormap)).toBeNull();
    expect(firstByteDiff(b64(cmap.alphamap), ts.vid.alphamap)).toBeNull();
    expect(firstByteDiff(b64(cmap.d_8to24), ts.basePaletteRgb)).toBeNull();
    expect(firstByteDiff(b64(init.palette), ts.currentPaletteRgb)).toBeNull();
  });

  it('gamma table, R_CalcPalette blends, and R_CinematicSetPalette', () => {
    const gammas = [0.5, 0.7, 1.0, 1.3, 1.8];
    const blends: readonly [number, number, number, number][] = [
      [0, 0, 0, 0],
      [1, 0, 0, 0.4],
      [0.8, 0.6, 0.2, 0.25],
      [0.2, 0.5, 0.8, 1.2],
      [0, 0, 0, 0],
      [0.5, 0.1, 0.9, 0.73],
      [0, 0, 0, 0],
    ];
    const cinPal = new Uint8Array(768);
    for (let i = 0; i < cinPal.length; i++) cinPal[i] = (i * 37 + 13) & 255;
    const cinB64 = Buffer.from(cinPal).toString('base64');

    const cmds: string[] = ['init 0 1'];
    const steps: (() => void)[] = [];
    const ts = new SoftRenderer(files, { mode: 0, gamma: 1 });

    for (const g of gammas) {
      cmds.push(`gamma ${g}`);
      steps.push(() => ts.setGamma(g));
      for (const b of blends) {
        cmds.push(`blend ${b[0]} ${b[1]} ${b[2]} ${b[3]}`);
        steps.push(() => ts.calcPalette(b));
      }
    }
    cmds.push('gamma 0.85', `cinpal ${cinB64}`, 'cinpal null', 'gamma 1');
    steps.push(
      () => ts.setGamma(0.85),
      () => ts.cinematicSetPalette(cinPal),
      () => ts.cinematicSetPalette(null),
      () => ts.setGamma(1),
    );

    const out = runSoft(cmds);
    expect(out[0].error).toBeUndefined();
    for (let i = 0; i < steps.length; i++) {
      steps[i]();
      const c = out[i + 1];
      expect(c.error, cmds[i + 1]).toBeUndefined();
      expect(firstByteDiff(b64(c.palette), ts.currentPaletteRgb), `step ${i}: ${cmds[i + 1]}`).toBeNull();
    }
    // CinematicSetPalette also clears the framebuffer to 0
    cmds.length = 0;
    const [i0, f0, c0, d0] = runSoft(['init 0 1', 'draw_fill 0 0 320 240 55', 'cinpal null', 'dump']);
    expect(i0.ok && f0.ok && c0.ok).toBe(true);
    const ts2 = new SoftRenderer(files, { mode: 0, gamma: 1 });
    ts2.drawFill(0, 0, 320, 240, 55);
    ts2.cinematicSetPalette(null);
    expect(firstByteDiff(b64(d0.pixels), ts2.buffer)).toBeNull();
  });

  it('loads every .pcx and .wal in the pak byte-for-byte', () => {
    const entries = pak.listEntries()
      .map((e) => e.name.replace(/\\/g, '/'))
      .filter((name) => {
        const lower = name.toLowerCase();
        return lower.endsWith('.pcx') || lower.endsWith('.wal');
      })
      .sort();
    expect(entries.length).toBeGreaterThan(0);

    // Batch under ref_soft's MAX_RIMAGES (1024) limit.
    const BATCH = 200;
    let checked = 0;
    for (let start = 0; start < entries.length; start += BATCH) {
      const batch = entries.slice(start, start + BATCH);
      const cmds = ['init 0 1'];
      const ts = new SoftRenderer(files, { mode: 0, gamma: 1 });
      for (const name of batch) {
        const lower = name.toLowerCase();
        const type = lower.endsWith('.wal') ? 'wall'
          : name.startsWith('env/') ? 'sky'
          : name.startsWith('models/') ? 'skin'
          : name.startsWith('sprites/') ? 'sprite'
          : 'pic';
        // Use R_FindImage via raw path for pic too so we test every .pcx verbatim
        cmds.push(`image ${type === 'pic' ? 'sky' : type} ${name}`);
      }
      // Also check a missing .wal (returns r_notexture_mip)
      if (start === 0) cmds.push('image wall textures/__missing_oracle__.wal');
      const out = runSoft(cmds);
      for (let i = 0; i < batch.length; i++) {
        const name = batch[i];
        const lower = name.toLowerCase();
        const c = out[i + 1];
        expect(c.error, name).toBeUndefined();
        const img = ts.images.findImage(name, lower.endsWith('.wal') ? 'wall' : 'sky');
        expect(Boolean(img), `found mismatch on ${name}`).toBe(Boolean(c.found));
        if (!c.found || !img) continue;
        expect(img.width, `width ${name}`).toBe(c.width);
        expect(img.height, `height ${name}`).toBe(c.height);
        expect(img.transparent, `transparent ${name}`).toBe(Boolean(c.transparent));
        expect(img.pixels.length, `mip count ${name}`).toBe(c.mips.length);
        for (let m = 0; m < c.mips.length; m++) {
          expect(firstByteDiff(b64(c.mips[m]), img.pixels[m]), `${name} mip ${m}`).toBeNull();
        }
        checked++;
      }
      if (start === 0) {
        const cMiss = out[batch.length + 1];
        const tsMiss = ts.images.findImage('textures/__missing_oracle__.wal', 'wall');
        expect(tsMiss).not.toBeNull();
        expect(cMiss.is_notexture).toBe(true);
        expect(tsMiss!.width).toBe(cMiss.width);
        expect(tsMiss!.height).toBe(cMiss.height);
        for (let m = 0; m < cMiss.mips.length; m++) {
          expect(firstByteDiff(b64(cMiss.mips[m]), tsMiss!.pixels[m]), `notexture mip ${m}`).toBeNull();
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  for (const [mode, w, h] of [[0, 320, 240], [3, 640, 480]] as const) {
    it(`2D primitives (r_draw.c) match byte-for-byte at ${w}x${h}`, () => {
      const has = (name: string) => pak.getEntry(`pics/${name}.pcx`) !== undefined;
      const cmds: string[] = [`init ${mode} 1`, 'clear 17'];
      const ts = new SoftRenderer(files, { mode, gamma: 1 });
      ts.clear(17);

      const apply = (line: string, fn: () => void) => {
        cmds.push(line);
        fn();
      };

      // Draw_Fill: interior + clamping on all 4 edges + negative/empty
      apply('draw_fill 10 20 30 40 200', () => ts.drawFill(10, 20, 30, 40, 200));
      apply(`draw_fill -5 15 20 12 77`, () => ts.drawFill(-5, 15, 20, 12, 77));
      apply(`draw_fill ${w - 8} ${h - 6} 30 30 99`, () => ts.drawFill(w - 8, h - 6, 30, 30, 99));
      apply('draw_fill 50 -4 10 15 123', () => ts.drawFill(50, -4, 10, 15, 123));
      apply('draw_fill -20 5 10 10 50', () => ts.drawFill(-20, 5, 10, 10, 50));
      apply('draw_fill 5 5 -4 10 50', () => ts.drawFill(5, 5, -4, 10, 50));
      apply('draw_fill 0 0 8 8 300', () => ts.drawFill(0, 0, 8, 8, 300));

      // Draw_TileClear (backtile): interior + clipping edges
      if (has('backtile')) {
        apply('draw_tile 5 7 90 80 backtile', () => ts.drawTileClear(5, 7, 90, 80, 'backtile'));
        apply(`draw_tile -10 -12 40 40 backtile`, () => ts.drawTileClear(-10, -12, 40, 40, 'backtile'));
        apply(`draw_tile ${w - 25} ${h - 20} 50 50 backtile`, () => ts.drawTileClear(w - 25, h - 20, 50, 50, 'backtile'));
      }

      // Draw_Pic: opaque, transparent, y < 0 clip, out of bounds
      if (has('conchars')) {
        apply('draw_pic 0 0 conchars', () => ts.drawPic(0, 0, 'conchars'));
        apply('draw_pic 20 -30 conchars', () => ts.drawPic(20, -30, 'conchars'));
        apply('draw_pic -1 10 conchars', () => ts.drawPic(-1, 10, 'conchars'));
        apply(`draw_pic ${w - 10} 10 conchars`, () => ts.drawPic(w - 10, 10, 'conchars'));
      }
      for (const pic of ['num_0', 'anum_5', 'i_health', 'inventory', 'ch1', 'field_3']) {
        if (!has(pic)) continue;
        apply(`draw_pic 100 50 ${pic}`, () => ts.drawPic(100, 50, pic));
      }
      apply('draw_pic 10 10 __no_such_pic__', () => ts.drawPic(10, 10, '__no_such_pic__'));

      // Draw_Char: normal, high-bit, spaces 32/160, y < 0 clip, bottom boundary
      if (has('conchars')) {
        for (const ch of [1, 15, 32, 33, 65, 90, 127, 128, 160, 161, 193, 254, 255, -1, 300]) {
          const x = 16 + ((ch & 15) * 9);
          apply(`draw_char ${x} 40 ${ch}`, () => ts.drawChar(x, 40, ch));
        }
        apply('draw_char 8 -4 65', () => ts.drawChar(8, -4, 65));
        apply('draw_char 8 -8 65', () => ts.drawChar(8, -8, 65));
        apply(`draw_char 8 ${h - 8} 66`, () => ts.drawChar(8, h - 8, 66));
        apply(`draw_char 8 ${h - 7} 67`, () => ts.drawChar(8, h - 7, 67));
      }

      // Draw_FadeScreen
      apply('draw_fade', () => ts.drawFadeScreen());

      // Draw_StretchPic: same width, upscale, downscale, y < 0 clip
      if (has('conback')) {
        apply(`draw_stretch 0 0 ${w} ${h} conback`, () => ts.drawStretchPic(0, 0, w, h, 'conback'));
        apply(`draw_stretch 0 -${h / 2} ${w} ${h} conback`, () => ts.drawStretchPic(0, -h / 2, w, h, 'conback'));
      }
      if (has('conchars')) {
        apply('draw_stretch 12 24 128 64 conchars', () => ts.drawStretchPic(12, 24, 128, 64, 'conchars'));
        apply('draw_stretch 160 20 80 120 conchars', () => ts.drawStretchPic(160, 20, 80, 120, 'conchars'));
        apply('draw_stretch 20 120 100 50 conchars', () => ts.drawStretchPic(20, 120, 100, 50, 'conchars'));
      }

      // Invalid Draw_StretchPic throws on both sides
      expect(() => ts.drawStretchPic(-1, 0, 10, 10, 'conchars')).toThrow();
      cmds.push('draw_stretch -1 0 10 10 conchars');
      cmds.push('dump');
      if (has('conchars')) cmds.push('picsize conchars');
      cmds.push('picsize __no_such_pic__');

      const out = runSoft(cmds);
      const errResp = out[cmds.indexOf('draw_stretch -1 0 10 10 conchars')];
      expect(errResp.error).toBeDefined();
      const dump = out[cmds.indexOf('dump')];
      expect(dump.width).toBe(w);
      expect(dump.height).toBe(h);
      expect(firstByteDiff(b64(dump.pixels), ts.buffer)).toBeNull();
      expect(firstByteDiff(b64(dump.palette), ts.currentPaletteRgb)).toBeNull();
      if (has('conchars')) {
        const ps = out[cmds.indexOf('picsize conchars')];
        expect(ts.drawGetPicSize('conchars')).toEqual({ width: ps.w, height: ps.h });
      }
      const miss = out[cmds.length - 1];
      expect(ts.drawGetPicSize('__no_such_pic__')).toEqual({ width: miss.w, height: miss.h });
    });
  }

  it.skipIf(!HAS_DEMO_PAK || !HAS_DEMO_SOFT_BIN)('replays real q2demo1.dm2 HUD draw lists byte-for-byte', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'q2demo-soft-hud-'));
    try {
      execFileSync(demoSoftBin(), [DEMO_PAK_DIR, tmp, '25', '0'], { stdio: 'pipe' });
      const frames = readCDemo(join(tmp, 'demo.jsonl'));
      const withDraws = frames.filter((f) => f.draw && Array.isArray(f.draw.d) && f.draw.d.length > 0);
      expect(withDraws.length).toBeGreaterThan(100);

      // Pick diverse frames: earliest HUD, midpoint, frames with highest draw count (notify/centerprint/flashes),
      // and late frames with death messages.
      const picks = new Set<number>();
      picks.add(0);
      picks.add(Math.floor(withDraws.length / 4));
      picks.add(Math.floor(withDraws.length / 2));
      picks.add(Math.floor((withDraws.length * 3) / 4));
      picks.add(withDraws.length - 1);
      const byCount = withDraws
        .map((f, idx) => ({ idx, n: (f.draw!.d as SoftDrawCmd[]).length }))
        .sort((a, b) => b.n - a.n);
      for (const item of byCount.slice(0, 6)) picks.add(item.idx);
      const samples = [...picks].sort((a, b) => a - b).map((idx) => withDraws[idx]);

      const cmds: string[] = ['init 0 1'];
      const ts = new SoftRenderer(files, { mode: 0, gamma: 1 });
      const dumpIndices: { frame: number; idx: number; expected: Uint8Array }[] = [];

      for (const sample of samples) {
        const list = sample.draw!.d as SoftDrawCmd[];
        cmds.push('clear 9');
        ts.clear(9);
        for (const cmd of list) cmds.push(drawCmdToLine(cmd));
        ts.executeDrawCmds(list);
        dumpIndices.push({ frame: sample.f, idx: cmds.length, expected: ts.buffer.slice() });
        cmds.push('dump');
      }

      const out = runSoft(cmds);
      expect(out[0].error).toBeUndefined();
      for (const { frame, idx, expected } of dumpIndices) {
        const dump = out[idx];
        expect(dump.error, `frame ${frame}`).toBeUndefined();
        expect(firstByteDiff(b64(dump.pixels), expected), `q2demo1 frame ${frame}`).toBeNull();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

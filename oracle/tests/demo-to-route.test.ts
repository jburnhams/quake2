import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import {
  collectDemoInputs,
  convertDemoBuffer,
  formatRouteFile,
  parseCliArgs,
  resolveMapForDemo,
} from '../../scripts/demo-to-route';
import { demoPointsFromBuffer, extractInitialStateFromDemo } from './demoroute';
import type { DemoTimeline } from '@quake2ts/shared';
import { FULL_PAK_PATH } from './oracle';

const PAK_PATH = resolve(__dirname, '../../pak.pak');

describe('demo-to-route CLI helpers', () => {
  it('parses CLI options and flags', () => {
    const opts = parseCliArgs([
      'a.dm2',
      'dir/',
      '--out',
      '/tmp/routes',
      '--game',
      'xatrix',
      '--ticks',
      '200',
      '--no-god',
      '--verify',
      '--dry-run',
    ]);
    expect(opts.inputs).toHaveLength(2);
    expect(opts.out).toBe(resolve('/tmp/routes'));
    expect(opts.game).toBe('xatrix');
    expect(opts.maxTicks).toBe(200);
    expect(opts.god).toBe(false);
    expect(opts.verify).toBe(true);
    expect(opts.dryRun).toBe(true);

    expect(parseCliArgs(['x.dm2', '--all']).maxTicks).toBe(0);
    expect(() => parseCliArgs(['--ticks', '-5'])).toThrow();
    expect(() => parseCliArgs(['--unknown'])).toThrow();
    expect(() => parseCliArgs(['--out'])).toThrow(/Missing value for --out/);
    expect(() => parseCliArgs(['--gamedir', '--verify'])).toThrow(/Missing value for --gamedir/);
  });

  it('resolves maps with precedence and infers game from archive location', () => {
    const dir = mkdtempSync(join(tmpdir(), 'q2-resolve-map-'));
    try {
      const xatrixDir = join(dir, 'xatrix');
      mkdirSync(xatrixDir, { recursive: true });
      const xatrixPak = join(xatrixDir, 'pak0.pak');
      const xMap = new Uint8Array([1, 2, 3, 4]);
      const headerSize = 12;
      const pakBuf = Buffer.alloc(headerSize + xMap.length + 64);
      pakBuf.write('PACK', 0, 'ascii');
      pakBuf.writeInt32LE(headerSize + xMap.length, 4);
      pakBuf.writeInt32LE(64, 8);
      Buffer.from(xMap).copy(pakBuf, headerSize);
      pakBuf.write('maps/xswamp.bsp', headerSize + xMap.length, 'ascii');
      pakBuf.writeInt32LE(headerSize, headerSize + xMap.length + 56);
      pakBuf.writeInt32LE(xMap.length, headerSize + xMap.length + 60);
      writeFileSync(xatrixPak, pakBuf);

      const fromArchive = resolveMapForDemo('xswamp', { gamedir: dir, paks: [], fromPak: xatrixPak });
      expect(fromArchive?.game).toBe('xatrix');
      expect(Array.from(fromArchive?.mapBytes ?? [])).toEqual([1, 2, 3, 4]);

      const explicitGame = resolveMapForDemo('xswamp', { gamedir: dir, game: 'custom', paks: [], fromPak: xatrixPak });
      expect(explicitGame?.game).toBe('custom');

      expect(resolveMapForDemo('nonexistent', { gamedir: dir, paks: [] })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('collects .dm2 entries from a .pak archive and formats # fuzz route files', () => {
    const inputs = collectDemoInputs([PAK_PATH]);
    expect(inputs.length).toBeGreaterThan(0);
    expect(inputs[0]!.fromPak).toBe(PAK_PATH);

    const text = formatRouteFile(
      {
        id: 'baseq2-sample',
        game: 'baseq2',
        map: 'demo1',
        protocol: 34,
        start: '144,-336,33,0',
        lines: ['25 0 0 0 0 200 0 0', '25 2 0 15 0 300 0 0'],
        medianError: 1.5,
        maxError: 3.2,
      },
      'sample.dm2',
      true,
    );
    const [headerLine, ...cmdLines] = text.trim().split('\n');
    expect(headerLine!.startsWith('# fuzz ')).toBe(true);
    const header = JSON.parse(headerLine!.slice('# fuzz '.length));
    expect(header).toMatchObject({
      map: 'demo1',
      game: 'baseq2',
      start: '144,-336,33,0',
      god: true,
      source: 'sample.dm2',
      protocol: 34,
    });
    expect(cmdLines).toHaveLength(2);
  });

  it.skipIf(!existsSync(FULL_PAK_PATH))(
    'converts a real 3.14 .dm2 from FULL_PAK_PATH into 40 Hz usercmds',
    () => {
      const inputs = collectDemoInputs([FULL_PAK_PATH]);
      expect(inputs.length).toBeGreaterThan(0);

      const buf = readFileSync(FULL_PAK_PATH);
      const pak = PakArchive.fromArrayBuffer(
        'pak0.pak',
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
      );
      const demo = inputs.find((i) => i.id.endsWith('-q2demo1') || i.id.endsWith('-demo1')) ?? inputs[0]!;
      const demoBytes = demo.readBytes();
      const parsed = demoPointsFromBuffer(
        demoBytes.buffer.slice(demoBytes.byteOffset, demoBytes.byteOffset + demoBytes.byteLength) as ArrayBuffer,
      );
      const mapBytes = pak.readFile(`maps/${parsed.map}.bsp`);

      const route = convertDemoBuffer({
        id: demo.id,
        game: 'baseq2',
        demoBytes,
        mapBytes,
        maxTicks: 40,
        god: true,
      });
      expect(route.map).toBe(parsed.map);
      expect(route.lines).toHaveLength(40);
      expect(route.lines.every((l) => l.startsWith('25 ') && l.split(' ').length === 8)).toBe(true);
    },
  );

  it('extracts delta_angles and brush angles, velocity, and wrapped angularVelocity', () => {
    const brush = (x: number, y: number, z: number, yaw: number) => ({
      number: 20,
      modelindex: 2,
      origin: { x, y, z },
      angles: { x: 0, y: yaw, z: 0 },
    });
    const demo = {
      protocol: 34,
      frames: [
        {
          serverFrame: 1,
          time: 0,
          player: { origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, viewangles: { x: 0, y: 0, z: 0 }, delta_angles: { x: 0, y: 90, z: 0 }, gun_index: 0, stats: [] },
          entities: new Map([[20, brush(0, 0, 10, 175)]]),
        },
        {
          serverFrame: 2,
          time: 0.1,
          player: { origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, viewangles: { x: 0, y: 0, z: 0 }, delta_angles: { x: 0, y: 90, z: 0 }, gun_index: 0, stats: [] },
          entities: new Map([[20, brush(0, 0, 20, -175)]]),
        },
      ],
      modelName: (idx: number) => (idx === 2 ? '*1' : undefined),
      itemName: () => undefined,
    } as unknown as DemoTimeline;

    const init = extractInitialStateFromDemo(demo)!;
    expect(init.delta_angles).toEqual({ x: 0, y: 90, z: 0 });
    expect(init.movedBrushes).toHaveLength(1);
    const b = init.movedBrushes![0]!;
    expect(b.model).toBe('*1');
    expect(b.origin).toEqual({ x: 0, y: 0, z: 10 });
    expect(b.angles).toEqual({ x: 0, y: 175, z: 0 });
    expect(b.velocity!.z).toBeCloseTo(100, 5);
    expect(b.angularVelocity!.y).toBeCloseTo(100, 5);
  });

  it('parses and validates --c-oracle, --threads, --skill, --horizon-frames, and --iters', () => {
    const opts = parseCliArgs([
      'run.dm2',
      '--c-oracle',
      '--threads',
      '8',
      '--skill',
      '2',
      '--horizon-frames',
      '6',
      '--iters',
      '120',
    ]);
    expect(opts.cOracle).toBe(true);
    expect(opts.format).toBe('q2rep');
    expect(opts.ruleset).toBe('v321');
    expect(opts.clFps).toBe(125);
    expect(opts.threads).toBe(8);
    expect(opts.skill).toBe(2);
    expect(opts.horizonFrames).toBe(6);
    expect(opts.optIters).toBe(120);

    expect(() => parseCliArgs(['run.dm2', '--threads', '0'])).toThrow(/Invalid --threads/);
    expect(() => parseCliArgs(['run.dm2', '--threads', '1.5'])).toThrow(/Invalid --threads/);
    expect(() => parseCliArgs(['run.dm2', '--c-oracle', '--format', 'txt'])).toThrow(/requires --format q2rep/);
    expect(() => parseCliArgs(['run.dm2', '--c-oracle', '--ruleset', 'rerelease'])).toThrow(/cannot be combined/);
    expect(() => parseCliArgs(['run.dm2', '--c-oracle', '--verify'])).toThrow(/cannot be combined/);
    expect(() => parseCliArgs(['run.dm2', '--skill', '4'])).toThrow(/Invalid --skill/);
    expect(() => parseCliArgs(['run.dm2', '--horizon-frames', '0'])).toThrow(/Invalid --horizon-frames/);
    expect(() => parseCliArgs(['run.dm2', '--iters', '0'])).toThrow(/Invalid --iters/);
  });
});

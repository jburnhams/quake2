import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deserializeReplay } from '@quake2ts/shared';
import { PakArchive } from '@quake2ts/engine';
import {
  collectDemoInputs,
  convertDemoBuffer,
  formatQ2RepFile,
  formatRouteFile,
  parseCliArgs,
  resolveMapForDemo,
} from '../../scripts/demo-to-route';
import { demoPointsFromBuffer } from './demoroute';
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

  it('accepts classic rules with explicit or inferred q2rep output', () => {
    expect(parseCliArgs(['x.dm2', '--ruleset', 'v321', '--format', 'q2rep'])).toMatchObject({
      ruleset: 'v321', format: 'q2rep',
    });
    expect(parseCliArgs(['x.dm2', '--ruleset', 'v321', '--out', 'x.q2rep.json'])).toMatchObject({
      ruleset: 'v321', format: 'q2rep',
    });
    expect(parseCliArgs(['x.dm2', '--ruleset', 'rerelease', '--verify'])).toMatchObject({
      ruleset: 'rerelease', verify: true, format: 'txt',
    });
  });

  it.each([
    { args: ['--ruleset'], error: /Missing value for --ruleset/ },
    { args: ['--ruleset', 'classic'], error: /Invalid --ruleset value: classic/ },
    { args: ['--ruleset', 'v321'], error: /requires --format q2rep/ },
    { args: ['--ruleset', 'v321', '--format', 'q2rep', '--verify'], error: /rerelease C\+\+ oracle/ },
  ])('rejects unsupported ruleset arguments: $args', ({ args, error }) => {
    expect(() => parseCliArgs(['x.dm2', ...args])).toThrow(error);
  });

  it.each([
    { ruleset: undefined, expected: undefined },
    { ruleset: 'rerelease', expected: undefined },
    { ruleset: 'v321', expected: 'v321' },
  ] as const)('serializes $ruleset as $expected replay metadata', ({ ruleset, expected }) => {
    const json = formatQ2RepFile({
      id: 'demo1', game: 'baseq2', map: 'demo1', protocol: 34,
      start: '144,-336,33,0', lines: ['8 0 0 0 0 200 0 0'],
      medianError: 0, maxError: 0, ruleset, tickMs: 8,
    }, 'sample.dm2', false, Uint8Array.of(1, 2, 3));

    const replay = deserializeReplay(json);
    expect(replay.metadata.ruleset).toBe(expected);
    if (!expected) expect(replay.metadata).not.toHaveProperty('ruleset');
    expect(replay.metadata.tickMs).toBe(8);
    expect(replay.frames[0]?.cmd.msec).toBe(8);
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
});

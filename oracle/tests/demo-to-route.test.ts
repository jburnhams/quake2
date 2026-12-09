import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive } from '@quake2ts/engine';
import {
  collectDemoInputs,
  convertDemoBuffer,
  formatRouteFile,
  parseCliArgs,
} from '../../scripts/demo-to-route';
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
      const demo = inputs.find((i) => i.id === 'demo1') ?? inputs[0]!;
      const demoBytes = demo.readBytes();
      const mapBytes = pak.readFile('maps/demo1.bsp');

      const route = convertDemoBuffer({
        id: demo.id,
        game: 'baseq2',
        demoBytes,
        mapBytes,
        maxTicks: 40,
        god: true,
      });
      expect(route.map).toMatch(/^demo\d+$/);
      expect(route.lines).toHaveLength(40);
      expect(route.lines.every((l) => l.startsWith('25 ') && l.split(' ').length === 8)).toBe(true);
    },
  );
});

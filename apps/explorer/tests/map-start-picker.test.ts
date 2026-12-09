import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PakArchive, parseBsp } from '@quake2ts/engine';
import {
  LocalHost,
  applyStartPose,
  findValidStartAtXY,
  formatStartPose,
  parseStartPose,
} from '@quake2ts/server';
import {
  canvasToWorldPoint,
  computeFloorplanTransform,
  extractFloorplan,
  worldToCanvasPoint,
} from '../src/preview/MapStartPicker';

const buf = readFileSync(resolve(__dirname, '../../../pak.pak'));
const pak = PakArchive.fromArrayBuffer('pak.pak', buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const rawBsp = pak.readFile('maps/demo1.bsp');
const bsp = parseBsp(rawBsp.buffer.slice(rawBsp.byteOffset, rawBsp.byteOffset + rawBsp.byteLength) as ArrayBuffer);

describe('MapStartPicker floorplan & coordinate transforms', () => {
  it('worldToCanvasPoint and canvasToWorldPoint are exact inverses', () => {
    const { bounds } = extractFloorplan(bsp);
    const t = computeFloorplanTransform(bounds);

    for (const [wx, wy] of [
      [bounds.minX, bounds.minY],
      [bounds.maxX, bounds.maxY],
      [(bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2],
      [144, -336],
    ]) {
      const [cx, cy] = worldToCanvasPoint(t, wx!, wy!);
      const [rx, ry] = canvasToWorldPoint(t, cx, cy);
      expect(rx).toBeCloseTo(wx!, 5);
      expect(ry).toBeCloseTo(wy!, 5);
    }
  });

  it('extractFloorplan keeps world walkable floors and bounds all entity dots', () => {
    const fp = extractFloorplan(bsp);
    expect(fp.floors.length).toBeGreaterThan(20);
    expect(fp.dots.some((d) => d.kind === 'spawn')).toBe(true);
    for (const dot of fp.dots) {
      expect(dot.x).toBeGreaterThanOrEqual(fp.bounds.minX);
      expect(dot.x).toBeLessThanOrEqual(fp.bounds.maxX);
      expect(dot.y).toBeGreaterThanOrEqual(fp.bounds.minY);
      expect(dot.y).toBeLessThanOrEqual(fp.bounds.maxY);
    }
  });

  it('picked pose round-trips through URL format -> parse -> applyStartPose + host.look', () => {
    const host = new LocalHost({
      readFile: (p) => (pak.getEntry(p) ? pak.readFile(p) : undefined),
    });
    host.loadMap('demo1');
    const spawn = { ...host.player!.origin };

    const picked = findValidStartAtXY(bsp, spawn.x, spawn.y, { preferredZ: spawn.z });
    expect(picked).not.toBeNull();

    const urlParam = formatStartPose(picked!);
    const parsed = parseStartPose(urlParam);
    expect(parsed).not.toBeNull();

    applyStartPose(host, parsed!);
    host.frame({ msec: 25, buttons: 0, angles: host.look(0, parsed!.yaw), forwardmove: 0, sidemove: 0, upmove: 0 });
    const norm = (a: number) => ((((a % 360) + 540) % 360) - 180);
    expect(Math.abs(norm((host.player!.client?.v_angle?.y ?? 0) - parsed!.yaw))).toBeLessThan(1);
    host.map.game.shutdown();
  });
});

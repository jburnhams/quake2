// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBerserkerLitFile } from '@quake2ts/engine';
import { parseBsp } from '@quake2ts/formats/bsp';
import { ZipArchive } from 'strata-vfs';
import { OUTDOOR_MAPS } from '../src/library/context';

const file = readFileSync(new URL('../public/outdoor.pk2', import.meta.url));
const archive = ZipArchive.fromArrayBuffer(
  'outdoor.pk2',
  file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer,
);
const entries = new Set(archive.listEntries().map((e) => e.name));
const SKY_SUFFIXES = ['rt', 'bk', 'lf', 'ft', 'up', 'dn'] as const;

describe('outdoor.pk2', () => {
  it('stays well under Cloudflare asset limit (25 MiB)', () => {
    expect(file.byteLength).toBeLessThan(5 * 1024 * 1024);
  });

  it('includes synthesized .lit relighting files for all 5 maps and sparse emissive masks', async () => {
    for (const mapName of OUTDOOR_MAPS) {
      const litPath = `maps/${mapName}.lit`;
      expect(entries.has(litPath), `missing ${litPath}`).toBe(true);
      const rawLit = await archive.readFile(litPath);
      const lit = parseBerserkerLitFile(new TextDecoder().decode(rawLit));
      expect(lit.sun, `${mapName} missing sun`).toBeDefined();
      expect(lit.ambient, `${mapName} missing ambient`).toHaveLength(3);
    }
    const emissives = [...entries].filter((e) => e.startsWith('textures/') && e.endsWith('_light.webp'));
    expect(emissives.length).toBeGreaterThanOrEqual(5);
  });

  it('contains all 5 self-contained bright outdoor maps with every texture and sky face', async () => {
    for (const mapName of OUTDOOR_MAPS) {
      const bspPath = `maps/${mapName}.bsp`;
      expect(entries.has(bspPath), `missing ${bspPath}`).toBe(true);
      const bspBytes = await archive.readFile(bspPath);
      const bsp = parseBsp(bspBytes.buffer.slice(bspBytes.byteOffset, bspBytes.byteOffset + bspBytes.byteLength) as ArrayBuffer);

      const sky = bsp.entities.worldspawn?.properties.sky?.trim().toLowerCase();
      expect(sky, `${mapName} missing sky`).toBeTruthy();
      for (const suf of SKY_SUFFIXES) {
        const hasFace = ['webp', 'png', 'tga', 'jpg', 'pcx'].some((ext) => entries.has(`env/${sky}${suf}.${ext}`));
        expect(hasFace, `${mapName} missing env/${sky}${suf}.*`).toBe(true);
      }

      for (const info of bsp.texInfo) {
        const tex = info.texture.toLowerCase();
        if (!tex) continue;
        const hasTex = ['webp', 'wal', 'tga', 'png', 'jpg'].some((ext) => entries.has(`textures/${tex}.${ext}`));
        expect(hasTex, `${mapName} missing textures/${tex}.*`).toBe(true);
      }
    }
  });
});

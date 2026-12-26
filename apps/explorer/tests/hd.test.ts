// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBerserkerLitFile } from '@quake2ts/engine';
import { PakArchive } from '@quake2ts/formats';
import { parseBsp } from '@quake2ts/formats/bsp';
import { ZipArchive } from 'strata-vfs';

const hdFile = readFileSync(new URL('../public/hd.pk2', import.meta.url));
const hd = ZipArchive.fromArrayBuffer(
  'hd.pk2',
  hdFile.buffer.slice(hdFile.byteOffset, hdFile.byteOffset + hdFile.byteLength) as ArrayBuffer,
);
const hdEntries = new Set(hd.listEntries().map((e) => e.name));

const demoFile = readFileSync(new URL('../../../pak.pak', import.meta.url));
const demoPak = PakArchive.fromArrayBuffer(
  'pak.pak',
  demoFile.buffer.slice(demoFile.byteOffset, demoFile.byteOffset + demoFile.byteLength) as ArrayBuffer,
);

describe('hd.pk2', () => {
  it('stays well under Cloudflare asset limit (25 MiB) and compressed budget (1.5 MiB)', () => {
    expect(hdFile.byteLength).toBeLessThan(1.5 * 1024 * 1024);
  });

  it('includes compressed world emissives, community MD2 skins, MD2 emissives, and HD HUD pics', () => {
    const worldLights = [...hdEntries].filter((e) => e.startsWith('textures/') && e.endsWith('_light.webp'));
    const md2Skins = [...hdEntries].filter((e) => e.startsWith('models/') && e.endsWith('.webp') && !e.endsWith('_light.webp'));
    const md2Lights = [...hdEntries].filter((e) => e.startsWith('models/') && e.endsWith('_light.webp'));
    const hudPics = [...hdEntries].filter((e) => e.startsWith('pics/') && e.endsWith('.webp'));
    expect(worldLights.length).toBeGreaterThanOrEqual(15);
    expect(md2Skins.length).toBeGreaterThanOrEqual(15);
    expect(md2Lights.length).toBeGreaterThanOrEqual(30);
    expect(hudPics.length).toBeGreaterThanOrEqual(40);
    expect(hdEntries.has('pics/num_0.webp')).toBe(true);
    expect(hdEntries.has('pics/i_health.webp')).toBe(true);
  });

  it('includes all 6 HD unit1_ skybox faces', () => {
    for (const suf of ['rt', 'bk', 'lf', 'ft', 'up', 'dn']) {
      expect(hdEntries.has(`env/unit1_${suf}.webp`), `missing env/unit1_${suf}.webp`).toBe(true);
    }
  });

  it('includes a synthesized maps/demo1.lit with sun, ambient, and accent lights', async () => {
    expect(hdEntries.has('maps/demo1.lit')).toBe(true);
    const rawLit = await hd.readFile('maps/demo1.lit');
    const lit = parseBerserkerLitFile(new TextDecoder().decode(rawLit));
    expect(lit.sun).toBeDefined();
    expect(lit.ambient).toHaveLength(3);
    expect(lit.lights.length).toBeGreaterThanOrEqual(10);
  });

  it('includes an HD diffuse replacement and original WAL size for every demo1 texture', async () => {
    const bspBytes = demoPak.readFile('maps/demo1.bsp');
    const bsp = parseBsp(bspBytes.buffer.slice(bspBytes.byteOffset, bspBytes.byteOffset + bspBytes.byteLength) as ArrayBuffer);
    const texNames = new Set(bsp.texInfo.map((t) => t.texture.toLowerCase()).filter(Boolean));
    expect(texNames.size).toBeGreaterThan(100);
    expect(hdEntries.has('textures/wal-sizes.json')).toBe(true);
    const rawSizes = await hd.readFile('textures/wal-sizes.json');
    const walSizes = JSON.parse(new TextDecoder().decode(rawSizes)) as Record<string, [number, number]>;
    for (const tex of texNames) {
      const hasReplacement = ['webp', 'jpg', 'png', 'tga'].some((ext) => hdEntries.has(`textures/${tex}.${ext}`));
      expect(hasReplacement, `missing HD texture for ${tex}`).toBe(true);
      const dims = walSizes[tex];
      expect(Array.isArray(dims) && dims.length === 2 && dims[0]! > 0 && dims[1]! > 0, `invalid wal-sizes entry for ${tex}`).toBe(true);
    }
  });
});

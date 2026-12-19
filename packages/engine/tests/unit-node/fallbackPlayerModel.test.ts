import { describe, expect, it } from 'vitest';
import {
  FALLBACK_PLAYER_SKIN,
  FALLBACK_WEAPON_SKIN,
  PLAYER_FRAME_COUNT,
  createFallbackPlayerModel,
  createFallbackPlayerWeaponModel,
  fallbackPlayerModelFor,
} from '../../src/render/fallbackPlayerModel.js';
import { buildMd2Geometry, buildMd2VertexData } from '../../src/render/md2Pipeline.js';
import { prepareModels } from '../../src/render/prepareModels.js';

describe('fallback player & weapon MD2 models', () => {
  it('builds valid articulated marine & weapon models with 198 frames and outward CCW winding', () => {
    for (const asset of [createFallbackPlayerModel(), createFallbackPlayerWeaponModel()]) {
      const { model, texture, skinName } = asset;
      expect(model.frames).toHaveLength(PLAYER_FRAME_COUNT);
      expect(model.header.numFrames).toBe(PLAYER_FRAME_COUNT);
      expect(model.skins).toEqual([{ name: skinName }]);
      expect(texture.width).toBe(64);
      expect(texture.height).toBe(64);
      expect(texture.levels[0]!.rgba.byteLength).toBe(64 * 64 * 4);

      // Each box part has 6 faces × 4 vertices = 24 vertices. Verify every face's geometric
      // CCW cross-product points outward away from its part's centroid (non-tautological check).
      const f0 = model.frames[0]!;
      expect(f0.vertices.length % 24).toBe(0);
      for (let partBase = 0; partBase < f0.vertices.length; partBase += 24) {
        let cx = 0, cy = 0, cz = 0;
        for (let k = 0; k < 24; k++) {
          const p = f0.vertices[partBase + k]!.position;
          cx += p.x;
          cy += p.y;
          cz += p.z;
        }
        cx /= 24;
        cy /= 24;
        cz /= 24;

        for (let face = 0; face < 6; face++) {
          const base = partBase + face * 4;
          const v0 = f0.vertices[base]!.position;
          const v1 = f0.vertices[base + 1]!.position;
          const v2 = f0.vertices[base + 2]!.position;
          const v3 = f0.vertices[base + 3]!.position;
          const fx = (v0.x + v1.x + v2.x + v3.x) / 4 - cx;
          const fy = (v0.y + v1.y + v2.y + v3.y) / 4 - cy;
          const fz = (v0.z + v1.z + v2.z + v3.z) / 4 - cz;
          const e1x = v1.x - v0.x, e1y = v1.y - v0.y, e1z = v1.z - v0.z;
          const e2x = v2.x - v0.x, e2y = v2.y - v0.y, e2z = v2.z - v0.z;
          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          expect(nx * fx + ny * fy + nz * fz).toBeGreaterThan(0);
        }
      }

      // GPU geometry builder must accept the model cleanly
      const geom = buildMd2Geometry(model);
      expect(geom.indices.length).toBe(model.triangles.length * 3);
      const data = buildMd2VertexData(model, geom, { frame0: 0, frame1: 40, lerp: 0.5 });
      expect(data.length).toBeGreaterThan(0);
    }
  });

  it('matches Quake 2 player bounds and animates stand, run, crouch, and death frames', () => {
    const { model } = createFallbackPlayerModel();
    const stand = model.frames[0]!;
    const runA = model.frames[41]!;
    const runB = model.frames[44]!;
    const crouch = model.frames[135]!;
    const death = model.frames[183]!;

    // Standing fits Quake 2 player bbox (-24..+32 Z)
    expect(stand.minBounds.z).toBeCloseTo(-24, 0);
    expect(stand.maxBounds.z).toBeGreaterThan(24);
    expect(stand.maxBounds.z).toBeLessThanOrEqual(32);

    // Run cycle moves limbs between frames
    const maxRunDiff = runA.vertices.reduce(
      (acc, v, i) =>
        Math.max(
          acc,
          Math.hypot(
            v.position.x - runB.vertices[i]!.position.x,
            v.position.y - runB.vertices[i]!.position.y,
            v.position.z - runB.vertices[i]!.position.z,
          ),
        ),
      0,
    );
    expect(maxRunDiff).toBeGreaterThan(8);

    // Crouch lowers top of head significantly; death tips body rigidly onto floor without flattening
    expect(crouch.maxBounds.z).toBeLessThan(stand.maxBounds.z - 8);
    expect(death.maxBounds.z).toBeLessThan(stand.maxBounds.z - 15);
    expect(death.maxBounds.z - death.minBounds.z).toBeGreaterThan(8);
  });

  it('prepareModels uses fallback for missing player models but reports corrupt present files', async () => {
    expect(fallbackPlayerModelFor('players/female/tris.md2')?.skinName).toBe(FALLBACK_PLAYER_SKIN);
    expect(fallbackPlayerModelFor('players/cyborg/weapon.md2')?.skinName).toBe(FALLBACK_WEAPON_SKIN);
    expect(fallbackPlayerModelFor('models/monsters/soldier/tris.md2')).toBeUndefined();

    const emptyFiles = {
      readFile: async () => {
        throw new Error('not found');
      },
    };
    const prepared = await prepareModels(emptyFiles, [
      'players/male/tris.md2',
      'players/male/weapon.md2',
      'models/monsters/missing/tris.md2',
    ]);

    expect(prepared.models.has('players/male/tris.md2')).toBe(true);
    expect(prepared.models.has('players/male/weapon.md2')).toBe(true);
    expect(prepared.textures.has(FALLBACK_PLAYER_SKIN)).toBe(true);
    expect(prepared.textures.has(FALLBACK_WEAPON_SKIN)).toBe(true);
    expect(prepared.missing).toEqual(['models/monsters/missing/tris.md2']);

    // A present but corrupt player MD2 must NOT be silently replaced by the fallback
    const corruptFiles = {
      readFile: async () => new Uint8Array([1, 2, 3, 4]),
    };
    const corrupt = await prepareModels(corruptFiles, ['players/male/tris.md2']);
    expect(corrupt.models.has('players/male/tris.md2')).toBe(false);
    expect(corrupt.missing).toEqual(['players/male/tris.md2']);
  });
});

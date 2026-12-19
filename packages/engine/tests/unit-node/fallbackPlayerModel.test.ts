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

      // Every triangle must have valid indices and outward-facing CCW winding matching its vertex normal
      const f0 = model.frames[0]!;
      for (const tri of model.triangles) {
        const [i0, i1, i2] = tri.vertexIndices;
        const v0 = f0.vertices[i0]!;
        const v1 = f0.vertices[i1]!;
        const v2 = f0.vertices[i2]!;
        const e1x = v1.position.x - v0.position.x;
        const e1y = v1.position.y - v0.position.y;
        const e1z = v1.position.z - v0.position.z;
        const e2x = v2.position.x - v0.position.x;
        const e2y = v2.position.y - v0.position.y;
        const e2z = v2.position.z - v0.position.z;
        const cx = e1y * e2z - e1z * e2y;
        const cy = e1z * e2x - e1x * e2z;
        const cz = e1x * e2y - e1y * e2x;
        const dot = cx * v0.normal.x + cy * v0.normal.y + cz * v0.normal.z;
        expect(dot).toBeGreaterThan(0);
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

    // Crouch lowers top of head significantly; death drops near floor
    expect(crouch.maxBounds.z).toBeLessThan(stand.maxBounds.z - 8);
    expect(death.maxBounds.z).toBeLessThan(stand.maxBounds.z - 15);
  });

  it('prepareModels uses fallback for missing player models without hiding other missing models', async () => {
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
  });
});

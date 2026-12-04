/** R_DrawSpriteModel: a sprite frame on a quad facing the view, its origin on the entity's. */
import { describe, expect, it } from 'vitest';
import { spriteQuad } from '../../../src/render/worldSprite.js';
import { spriteEntitiesFromEntities, spriteFrame } from '../../../src/render/sceneEntities.js';
import type { SpriteModel } from '../../../src/assets/sprite.js';

const bfg: SpriteModel = {
  ident: 0,
  version: 2,
  numFrames: 2,
  frames: [
    { width: 32, height: 16, originX: 16, originY: 8, name: 'sprites/s_bfg1_0.pcx' },
    { width: 32, height: 16, originX: 16, originY: 8, name: 'sprites/s_bfg1_1.pcx' },
  ],
};

describe('spriteQuad', () => {
  it("puts the frame's origin on the entity, along the view's right and up, the picture's top at t 0", () => {
    const sprite = { origin: { x: 100, y: 0, z: 50 }, width: 32, height: 16, originX: 16, originY: 8, texture: 't', alpha: 1 };
    // looking down +x: right is -y, up is +z
    const q = spriteQuad(sprite, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 });
    expect(q.length).toBe(6 * 5);
    const corners = new Set<string>();
    for (let i = 0; i < q.length; i += 5) corners.add([q[i], q[i + 1], q[i + 2], q[i + 3], q[i + 4]].join(','));
    expect([...corners].sort()).toEqual(['100,-16,42,1,1', '100,-16,58,1,0', '100,16,42,0,1', '100,16,58,0,0'].sort());
  });
});

describe('sprite entities', () => {
  it("draws the BFG ball's frame by its effects' clock, modulo its frames, at 0.3", () => {
    const EF_BFG = 0x80;
    const EF_ANIM_ALLFAST = 0x2000;
    const ball = { modelindex: 2, origin: { x: 1, y: 2, z: 3 }, angles: { x: 0, y: 0, z: 0 }, effects: EF_BFG | EF_ANIM_ALLFAST, frame: 0 };
    const [s] = spriteEntitiesFromEntities([{ modelindex: 1, origin: ball.origin, angles: ball.angles }, ball], (i) => (i === 2 ? 'sprites/s_bfg1.sp2' : 'x.md2'), {
      sprites: new Map([['sprites/s_bfg1.sp2', bfg]]),
      timeSeconds: 31.9, // autoanim 319: frame 1
    });
    expect(s).toMatchObject({ model: 'sprites/s_bfg1.sp2', frame: 1, texture: 'sprites/s_bfg1_1.pcx', alpha: 0.3, id: 2, origin: { x: 1, y: 2, z: 3 } });
  });

  it('a negative frame has no picture (the C remainder keeps its sign)', () => {
    expect(spriteFrame(bfg, 's', { x: 0, y: 0, z: 0 }, -1, 1)).toBeUndefined();
  });
});

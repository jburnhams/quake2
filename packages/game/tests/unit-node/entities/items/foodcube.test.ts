import { describe, it, expect, vi } from 'vitest';
import { SP_item_foodcube } from '../../../../src/entities/items/index.js';
import { Entity } from '../../../../src/entities/entity.js';
import type { EntitySystem } from '../../../../src/entities/system.js';

function cube(count: number) {
  const sys = {
    timeSeconds: 10,
    deathmatch: false,
    ruleset: 'rerelease',
    getModItem: () => undefined,
    linkentity: vi.fn(),
    scheduleThink: vi.fn(),
    modelIndex: () => 1,
    imageIndex: () => 1,
    soundIndex: vi.fn((name: string) => (name.startsWith('items/') ? name.length : 1)),
  } as unknown as EntitySystem;
  const self = new Entity(5);
  self.count = count;
  self.scale = 1;
  SP_item_foodcube(self, sys);
  return { self, sys };
}

describe('food cube', () => {
  it('is a dropped item that ignores the health cap', () => {
    const { self } = cube(20);
    expect(self.classname).toBe('item_foodcube');
    expect(self.model).toBe('models/objects/trapfx/tris.md2');
    expect(self.style).toBe(1);
    expect(self.itemTouch).toBeTypeOf('function');
  });

  it('picks its sound by how much it holds', () => {
    for (const [count, sound] of [[5, 's'], [20, 'n'], [40, 'l'], [60, 'm']] as const) {
      expect(cube(count).sys.soundIndex).toHaveBeenCalledWith(`items/${sound}_health.wav`);
    }
  });
});

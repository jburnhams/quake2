import { describe, it, expect } from 'vitest';
import { createTestContext } from '@quake2ts/test-utils';
import { PickCoopTarget, coopSpawnTarget } from '../../../src/ai/g_ai.js';

describe('PickCoopTarget', () => {
  it('picks nobody outside coop', () => {
    const { entities } = createTestContext();
    const self = entities.spawn();
    expect(PickCoopTarget(self, entities)).toBeNull();
    expect(coopSpawnTarget(self, self, entities)).toBe(self);
  });
});

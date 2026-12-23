import { describe, it, expect } from 'vitest';
import { createTestContext } from '@quake2ts/test-utils';
import { PickCoopTarget, coopSpawnTarget } from '../../../src/ai/g_ai.js';
import { G_SetStats, STAT_HEALTH_BARS, playerStats } from '../../../src/player/hud.js';
import { createPlayerInventory } from '../../../src/inventory/index.js';

describe('PickCoopTarget', () => {
  it('picks nobody outside coop', () => {
    const { entities } = createTestContext();
    const self = entities.spawn();
    expect(PickCoopTarget(self, entities)).toBeNull();
    expect(coopSpawnTarget(self, self, entities)).toBe(self);
  });
});

describe('health bars', () => {
  const setup = () => {
    const { entities } = createTestContext();
    const monster = entities.spawn();
    monster.health = 50;
    monster.max_health = 100;
    const bar = entities.spawn();
    bar.enemy = monster;
    entities.level.health_bar_entities = [bar, null, null, null];
    const player = entities.spawn();
    player.client = { inventory: createPlayerInventory(), weaponStates: {} } as never;
    const byte = () => {
      G_SetStats(player, entities);
      return playerStats(player)[STAT_HEALTH_BARS]! & 0xff;
    };
    return { entities, bar, byte };
  };

  it('shows the share of health left in 127ths', () => {
    expect(setup().byte()).toBe(0x80 | 63);
  });

  it('drops a bar whose target_healthbar was freed', () => {
    const { entities, bar, byte } = setup();
    bar.inUse = false;
    bar.enemy = null;
    expect(byte()).toBe(0);
    expect(entities.level.health_bar_entities[0]).toBeNull();
  });
});

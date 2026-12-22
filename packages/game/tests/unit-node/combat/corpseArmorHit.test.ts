import { describe, expect, it, vi } from 'vitest';
import { createPlayerEntityFactory, createTestContext, spawnEntity } from '@quake2ts/test-utils';
import { DamageFlags, DamageMod, T_Damage } from '../../../src/combat/index.js';
import { createPlayerInventory } from '../../../src/inventory/index.js';

describe('T_Damage on a dead player whose armor takes the whole hit', () => {
  it('does not run die() again, and still feeds the damage feedback', () => {
    const { entities } = createTestContext();
    const player = spawnEntity(entities, createPlayerEntityFactory({ health: 0, takedamage: true }));
    player.die = vi.fn();
    player.client = { inventory: createPlayerInventory() } as NonNullable<typeof player.client>;
    player.client.inventory.armor = { armorType: 'body', armorCount: 100 };
    const attacker = spawnEntity(entities, createPlayerEntityFactory({}));
    const zero = { x: 0, y: 0, z: 0 };

    T_Damage(player as never, attacker as never, attacker as never, { x: 1, y: 0, z: 0 }, zero, zero, 2, 2, DamageFlags.NONE, DamageMod.BLASTER, 1);

    expect(player.health).toBe(0);
    expect(player.die).not.toHaveBeenCalled();
    expect(player.client.damage_armor).toBe(2);
  });
});

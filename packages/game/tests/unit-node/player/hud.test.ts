import { describe, expect, it } from 'vitest';
import { createEntityFactory, createPlayerEntityFactory } from '@quake2ts/test-utils';
import { PowerupId } from '@quake2ts/shared';
import type { Entity } from '../../../src/entities/entity.js';
import { KeyId } from '../../../src/inventory/playerInventory.js';
import { ItemId } from '../../../src/items/itemlist.js';
import { itemCount } from '../../../src/player/hud.js';

describe('itemCount (pers.inventory read out of the port inventory)', () => {
  const player = () => createEntityFactory(createPlayerEntityFactory()) as unknown as Entity;

  it('finds the coloured keys, which the port names without the _key the game has', () => {
    const p = player();
    p.client!.inventory.keys.add(KeyId.Blue);
    expect(itemCount(p, ItemId.IT_KEY_BLUE_KEY)).toBe(1);
    expect(itemCount(p, ItemId.IT_KEY_RED_KEY)).toBe(0);
  });

  it('counts powerups carried, not ones in use (using one takes it out of the inventory)', () => {
    const p = player();
    p.client!.inventory.powerups.set(PowerupId.Invisibility, 30_000);
    p.client!.inventory.held = new Map([[ItemId.IT_ITEM_DOUBLE, 2]]);
    expect(itemCount(p, ItemId.IT_ITEM_DOUBLE)).toBe(2);
    expect(itemCount(p, ItemId.IT_ITEM_INVISIBILITY)).toBe(0);
  });
});

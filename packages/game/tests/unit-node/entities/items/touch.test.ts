import { beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, spawnEntity, createPlayerEntityFactory, createEntityFactory } from '@quake2ts/test-utils';
import { ConfigStringIndex } from '@quake2ts/shared';
import type { Entity } from '../../../../src/entities/entity.js';
import { Touch_Item, SPAWNFLAG_ITEM_TARGETS_USED } from '../../../../src/entities/items/touch.js';
import { ITEMLIST, ItemId } from '../../../../src/items/itemlist.js';
import { itemCount, playerStats, STAT_PICKUP_STRING } from '../../../../src/player/hud.js';
import { WeaponId } from '../../../../src/inventory/playerInventory.js';
import { createPlayerInventory } from '../../../../src/inventory/index.js';
import { ArmorType } from '../../../../src/combat/armor.js';
import { P_RunMegaHealth } from '../../../../src/player/view.js';
import { AmmoType } from '../../../../src/inventory/ammo.js';

describe('Touch_Item', () => {
  let context: ReturnType<typeof createTestContext>;
  let player: Entity;
  const sys = () => context.entities;
  const item = (id: ItemId) => {
    const e = spawnEntity(context.entities, createEntityFactory({ classname: ITEMLIST[id]!.classname! }));
    e.gitem = ITEMLIST[id]!;
    return e;
  };

  beforeEach(() => {
    context = createTestContext();
    player = spawnEntity(context.entities, createPlayerEntityFactory({ origin: { x: 0, y: 0, z: 0 } }));
    player.client!.inventory = createPlayerInventory();
    player.client!.pers ??= {} as never;
    player.health = 100;
    player.max_health = 100;
  });

  it('lets a stimpack go past full health, and leaves other health at full health', () => {
    const stimpack = item(ItemId.IT_HEALTH_SMALL);
    Touch_Item(stimpack, player, sys());
    expect(player.health).toBe(102);
    expect(stimpack.inUse).toBe(false);

    const medkit = item(ItemId.IT_HEALTH_MEDIUM);
    Touch_Item(medkit, player, sys());
    expect(player.health).toBe(102);
    expect(medkit.inUse).toBe(true);
  });

  it('shows the item on the status bar for three seconds and flashes the screen', () => {
    Touch_Item(item(ItemId.IT_ARMOR_SHARD), player, sys());
    expect(playerStats(player)[STAT_PICKUP_STRING]).toBe(ConfigStringIndex.Items + ItemId.IT_ARMOR_SHARD);
    expect(player.client!.pickup_msg_time).toBeCloseTo(sys().timeSeconds + 3, 6);
    expect(player.client!.bonus_alpha).toBe(0.25);
    // a shard with no armour is two points of jacket armour
    expect(player.client!.inventory.armor).toEqual({ armorType: ArmorType.JACKET, armorCount: 2 });
  });

  it('salvages the old armour into better armour, and the new into worse', () => {
    Touch_Item(item(ItemId.IT_ARMOR_JACKET), player, sys());
    expect(player.client!.inventory.armor).toEqual({ armorType: ArmorType.JACKET, armorCount: 25 });
    // combat: 50 + 0.3 / 0.6 of 25
    Touch_Item(item(ItemId.IT_ARMOR_COMBAT), player, sys());
    expect(player.client!.inventory.armor).toEqual({ armorType: ArmorType.COMBAT, armorCount: 62 });
    // jacket onto combat: 62 + 0.5 of 25
    Touch_Item(item(ItemId.IT_ARMOR_JACKET), player, sys());
    expect(player.client!.inventory.armor).toEqual({ armorType: ArmorType.COMBAT, armorCount: 74 });
  });

  it('adds ammo up to the cap, and leaves the box when full', () => {
    const inv = player.client!.inventory.ammo;
    Touch_Item(item(ItemId.IT_AMMO_SHELLS), player, sys());
    expect(inv.counts[AmmoType.Shells]).toBe(10);
    inv.counts[AmmoType.Shells] = inv.caps[AmmoType.Shells]!;
    const box = item(ItemId.IT_AMMO_SHELLS);
    Touch_Item(box, player, sys());
    expect(box.inUse).toBe(true);
  });

  it('fires its targets once, taken or not', () => {
    const fired: Entity[] = [];
    const relay = spawnEntity(context.entities, createEntityFactory({ classname: 'trigger_relay', targetname: 't1' }));
    relay.use = (_self, _other, activator) => { if (activator) fired.push(activator); };
    const medkit = item(ItemId.IT_HEALTH_MEDIUM);
    medkit.target = 't1';
    Touch_Item(medkit, player, sys());
    Touch_Item(medkit, player, sys());
    expect(fired).toEqual([player]);
    expect(medkit.spawnflags & SPAWNFLAG_ITEM_TARGETS_USED).toBeTruthy();
  });

  it('wears single-player mega health off a point a second after five seconds (P_RunMegaHealth)', () => {
    Touch_Item(item(ItemId.IT_HEALTH_MEGA), player, sys());
    expect(player.health).toBe(200);
    for (let i = 0; i < 200; i++) P_RunMegaHealth(player); // 5 s of 25 ms frames
    expect(player.health).toBe(199);
    for (let i = 0; i < 40; i++) P_RunMegaHealth(player);
    expect(player.health).toBe(198);
  });

  it('tells the scripting hooks what was picked up', () => {
    const picked: string[] = [];
    Object.defineProperty(sys(), 'game', { configurable: true, value: { hooks: { onPickup: (_p: Entity, it: Entity) => picked.push(it.classname) } } });
    Touch_Item(item(ItemId.IT_ARMOR_SHARD), player, sys());
    expect(picked).toEqual(['item_armor_shard']);
  });

  it('is not picked up by the dead', () => {
    player.health = 0;
    const stimpack = item(ItemId.IT_HEALTH_SMALL);
    Touch_Item(stimpack, player, sys());
    expect(stimpack.inUse).toBe(true);
  });

  it('takes a new weapon with its ammo and switches to it from the blaster (Pickup_Weapon, G_CheckAutoSwitch)', () => {
    player.client!.inventory.currentWeapon = WeaponId.Blaster;
    Touch_Item(item(ItemId.IT_WEAPON_SHOTGUN), player, sys());
    expect(itemCount(player, ItemId.IT_WEAPON_SHOTGUN)).toBe(1);
    expect(itemCount(player, ItemId.IT_AMMO_SHELLS)).toBe(10);
    expect(player.client!.newWeapon).toBe(WeaponId.Shotgun);
    // its sound is the item's own, on CHAN_ITEM
    expect(sys().sound).toHaveBeenCalledWith(player, 3, 'misc/w_pkup.wav', 1, 1, 0);
  });

  it('does not switch away from a weapon other than the blaster for one already had', () => {
    player.client!.inventory.ownedWeapons.add(WeaponId.Shotgun);
    player.client!.inventory.currentWeapon = WeaponId.Machinegun;
    Touch_Item(item(ItemId.IT_WEAPON_SHOTGUN), player, sys());
    expect(player.client!.newWeapon).toBeUndefined();
  });

  it('carries a powerup to be used later, up to the skill\'s limit (Pickup_Powerup)', () => {
    Touch_Item(item(ItemId.IT_ITEM_QUAD), player, sys());
    expect(itemCount(player, ItemId.IT_ITEM_QUAD)).toBe(1);
    expect(player.client!.inventory.powerups.size).toBe(0);
    expect(player.client!.quad_time ?? 0).toBe(0);
  });

  it('makes grenades a weapon to switch to (Pickup_Ammo of a weapon)', () => {
    player.client!.inventory.currentWeapon = WeaponId.Blaster;
    Touch_Item(item(ItemId.IT_AMMO_GRENADES), player, sys());
    expect(itemCount(player, ItemId.IT_AMMO_GRENADES)).toBe(5);
    expect(player.client!.newWeapon).toBe(WeaponId.HandGrenade);
  });
});

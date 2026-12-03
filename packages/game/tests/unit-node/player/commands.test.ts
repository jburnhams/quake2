import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestContext, spawnEntity, createPlayerEntityFactory } from '@quake2ts/test-utils';
import { PowerupId } from '@quake2ts/shared';
import type { Entity } from '../../../src/entities/entity.js';
import { MoveType } from '../../../src/entities/entity.js';
import { EntityFlags } from '../../../src/entities/enums.js';
import { ClientCommand } from '../../../src/player/commands.js';
import { ItemId } from '../../../src/items/itemlist.js';
import { itemCount } from '../../../src/player/hud.js';
import { WeaponId } from '../../../src/inventory/playerInventory.js';
import { createPlayerInventory } from '../../../src/inventory/index.js';
import { AmmoType } from '../../../src/inventory/ammo.js';

describe('ClientCommand', () => {
  let context: ReturnType<typeof createTestContext>;
  let player: Entity;
  const run = (line: string) => ClientCommand(player, line.split(' '), context.entities);

  beforeEach(() => {
    context = createTestContext();
    player = spawnEntity(context.entities, createPlayerEntityFactory({ origin: { x: 0, y: 0, z: 0 } }));
    player.client!.inventory = createPlayerInventory({ weapons: [WeaponId.Blaster], currentWeapon: WeaponId.Blaster });
    player.client!.pers ??= {} as never;
    player.health = 100;
    player.max_health = 100;
  });

  it('gives a weapon as a pickup would, with its ammo, and switches to it', () => {
    run('give shotgun');
    expect(itemCount(player, ItemId.IT_WEAPON_SHOTGUN)).toBe(1);
    expect(player.client!.inventory.ammo.counts[AmmoType.Shells]).toBe(10);
    expect(player.client!.newWeapon).toBe(WeaponId.Shotgun);
  });

  it('gives everything: eight of each key, body armour at its most, the pack and the power shield', () => {
    run('give all');
    expect(itemCount(player, ItemId.IT_KEY_BLUE_KEY)).toBe(8);
    expect(itemCount(player, ItemId.IT_ARMOR_BODY)).toBe(200);
    expect(itemCount(player, ItemId.IT_ITEM_POWER_SHIELD)).toBe(1);
    expect(itemCount(player, ItemId.IT_ITEM_QUAD)).toBe(1);
    // the pack raised the caps, then 1000 of each filled them
    expect(player.client!.inventory.ammo.counts[AmmoType.Rockets]).toBe(100);
    expect(itemCount(player, ItemId.IT_WEAPON_RAILGUN)).toBe(1);
  });

  it('uses a carried powerup: one fewer, its time on, and its sound', () => {
    run('give quad damage');
    expect(itemCount(player, ItemId.IT_ITEM_QUAD)).toBe(1);
    run('use quad damage');
    expect(itemCount(player, ItemId.IT_ITEM_QUAD)).toBe(0);
    expect(player.client!.quad_time).toBeCloseTo(context.entities.timeSeconds + 30, 6);
    expect(player.client!.inventory.powerups.has(PowerupId.QuadDamage)).toBe(true);
    expect(vi.mocked(context.entities.sound).mock.calls.map((c) => c.slice(1))).toContainEqual([3, 'items/damage.wav', 1, 1, 0]);
  });

  it('cycles the inventory selection and uses the selected item', () => {
    run('give quad damage');
    run('give silencer');
    player.client!.pers.selected_item = 0;
    run('invnext');
    // the blaster is first: invnext steps through everything usable
    expect(player.client!.pers.selected_item).toBe(ItemId.IT_WEAPON_BLASTER);
    run('invnextp');
    expect(player.client!.pers.selected_item).toBe(ItemId.IT_ITEM_QUAD);
    run('invnextp');
    expect(player.client!.pers.selected_item).toBe(ItemId.IT_ITEM_SILENCER);
    run('invuse');
    expect(player.client!.silencer_shots).toBe(30);
    expect(itemCount(player, ItemId.IT_ITEM_SILENCER)).toBe(0);
    // the silencer gone, the selection moves on from it, round to the blaster
    expect(player.client!.pers.selected_item).toBe(ItemId.IT_WEAPON_BLASTER);
  });

  it('steps through the weapons it has ammo for', () => {
    run('give shotgun');
    run('give machinegun');
    player.client!.inventory.ammo.counts[AmmoType.Bullets] = 0;
    player.client!.newWeapon = undefined;
    run('weapnext');
    expect(player.client!.newWeapon).toBe(WeaponId.Shotgun);
    player.client!.inventory.currentWeapon = WeaponId.Shotgun;
    player.client!.newWeapon = undefined;
    run('weapnext');
    // no bullets: the machinegun is skipped and the blaster (round the list) is next
    expect(player.client!.newWeapon).toBe(WeaponId.Blaster);
    run('weapprev');
    expect(player.client!.newWeapon).toBe(WeaponId.Blaster);
  });

  it('drops ammo in front of the player, as a pickup that is not the dropper\'s', () => {
    run('give shells 20');
    run('drop shells');
    expect(player.client!.inventory.ammo.counts[AmmoType.Shells]).toBe(10);
    const dropped = context.entities.find((e) => e.classname === 'ammo_shells');
    expect(dropped?.count).toBe(10);
    expect(dropped?.owner).toBe(player);
  });

  it('toggles god mode, notarget and noclip', () => {
    run('god');
    expect(player.flags & EntityFlags.GodMode).toBeTruthy();
    run('notarget');
    expect(player.flags & EntityFlags.NoTarget).toBeTruthy();
    player.movetype = MoveType.Walk;
    run('noclip');
    expect(player.movetype).toBe(MoveType.Noclip);
    run('noclip');
    expect(player.movetype).toBe(MoveType.Walk);
  });

  it('does nothing for a dead player\'s use', () => {
    run('give quad damage');
    player.health = 0;
    run('use quad damage');
    expect(itemCount(player, ItemId.IT_ITEM_QUAD)).toBe(1);
  });
});

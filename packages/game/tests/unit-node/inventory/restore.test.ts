import { describe, expect, it } from 'vitest';
import { Entity } from '../../../src/entities/entity.js';
import type { EntitySystem } from '../../../src/entities/system.js';
import { WeaponStateEnum } from '../../../src/combat/weapons/state.js';
import { AmmoType } from '../../../src/inventory/ammo.js';
import { WeaponId } from '../../../src/inventory/playerInventory.js';
import { createPlayerInventory } from '../../../src/inventory/playerInventory.js';
import { restoreActiveWeapon } from '../../../src/inventory/restore.js';

const modelIndex = (model: string): number => model.includes('v_handgr') ? 182 : 194;

function playerWithGrenades(count: number): Entity {
  const player = new Entity(1);
  player.client = { inventory: createPlayerInventory({ ammo: { [AmmoType.Grenades]: count } }) } as Entity['client'];
  return player;
}

const sys = { modelIndex } as unknown as EntitySystem;

describe('restoreActiveWeapon', () => {
  it('restores hand grenades when grenade ammo is available without a separate weapon pickup', () => {
    const player = playerWithGrenades(5);

    expect(restoreActiveWeapon(player, 'grenades', sys)).toBe(true);
    expect(player.client?.inventory.currentWeapon).toBe(WeaponId.HandGrenade);
    expect(player.client?.newWeapon).toBeUndefined();
    expect(player.client?.weaponstate).toBe(WeaponStateEnum.WEAPON_READY);
    expect(player.client?.gun_frame).toBe(16);
    expect(player.client?.gunindex).toBe(182);
  });

  it('initializes machinegun at its idle frame when restored ready', () => {
    const player = new Entity(1);
    const inventory = createPlayerInventory();
    inventory.ownedWeapons.add(WeaponId.Machinegun);
    player.client = { inventory } as Entity['client'];

    expect(restoreActiveWeapon(player, 'machinegun', sys)).toBe(true);
    expect(player.client?.inventory.currentWeapon).toBe(WeaponId.Machinegun);
    expect(player.client?.weaponstate).toBe(WeaponStateEnum.WEAPON_READY);
    expect(player.client?.gun_frame).toBe(6);
  });

  it('does not change the selected weapon when the item is unavailable', () => {
    const player = playerWithGrenades(0);
    const initial = player.client?.inventory.currentWeapon;

    expect(restoreActiveWeapon(player, 'grenades', sys)).toBe(false);
    expect(player.client?.inventory.currentWeapon).toBe(initial);
  });
});

import { describe, expect, it } from 'vitest';
import { NoAmmoWeaponChange } from '../../../src/combat/weapons/switching.js';
import { AmmoType, createPlayerInventory } from '../../../src/inventory/index.js';
import { WeaponId } from '../../../src/inventory/playerInventory.js';
import type { Entity } from '../../../src/entities/entity.js';

const pick = (ruleset: 'v321' | 'rerelease') => {
  const inventory = createPlayerInventory();
  inventory.ownedWeapons.add(WeaponId.Blaster);
  inventory.ownedWeapons.add(WeaponId.GrenadeLauncher);
  inventory.ammo.counts[AmmoType.Grenades] = 5;
  const ent = { client: { inventory } } as unknown as Entity;
  NoAmmoWeaponChange(ent, { timeSeconds: 1, sound: () => {}, ruleset });
  return ent.client!.newWeapon;
};

describe('NoAmmoWeaponChange', () => {
  it('never picks a launcher under 3.21 rules', () => {
    expect(pick('v321')).toBe(WeaponId.Blaster);
  });

  it('picks the grenade launcher under rerelease rules', () => {
    expect(pick('rerelease')).toBe(WeaponId.GrenadeLauncher);
  });
});

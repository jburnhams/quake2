import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPlayerEntityFactory, createTestContext } from '@quake2ts/test-utils';
import type { Entity } from '../../../../src/entities/entity.js';
import type { EntitySystem } from '../../../../src/entities/system.js';
import { createPlayerInventory, WeaponId } from '../../../../src/inventory/playerInventory.js';
import { AmmoType } from '../../../../src/inventory/ammo.js';
import { G_RemoveAmmo } from '../../../../src/combat/weapons/p_weapon.js';
import { P_DamageModifier, fireState } from '../../../../src/combat/weapons/runThink.js';

// The weapons themselves are checked against id's game by the fuzzer (oracle/tests/fuzz-cases/weapons.txt);
// these pin the shared rules a fire function leans on.
describe('p_weapon', () => {
  let sys: EntitySystem;
  let ent: Entity;

  beforeEach(() => {
    const ctx = createTestContext();
    sys = ctx.entities;
    (sys as any).timeSeconds = 10;
    (sys as any).localSound = vi.fn();
    ent = sys.spawn();
    Object.assign(ent, createPlayerEntityFactory({ client: { inventory: createPlayerInventory() } as any }));
  });

  it('P_DamageModifier: quad is 4, double is 2, together 8, expired is 1', () => {
    expect(P_DamageModifier(ent, 10)).toBe(1);
    expect(fireState.is_quad).toBe(false);
    ent.client!.quad_time = 11;
    expect(P_DamageModifier(ent, 10)).toBe(4);
    expect(fireState.is_quad).toBe(true);
    ent.client!.double_time = 11;
    expect(P_DamageModifier(ent, 10)).toBe(8);
    expect(P_DamageModifier(ent, 11)).toBe(1);
  });

  it('G_RemoveAmmo: takes the item quantity and warns once on crossing quantity_warn', () => {
    const inv = ent.client!.inventory;
    inv.ownedWeapons.add(WeaponId.Shotgun);
    inv.currentWeapon = WeaponId.Shotgun;
    inv.ammo.counts[AmmoType.Shells] = 6;
    G_RemoveAmmo(ent, sys);
    expect(inv.ammo.counts[AmmoType.Shells]).toBe(5);
    expect((sys as any).localSound).toHaveBeenCalledTimes(1);
    expect((sys as any).localSound.mock.calls[0][4]).toBe('weapons/lowammo.wav');
    G_RemoveAmmo(ent, sys);
    expect(inv.ammo.counts[AmmoType.Shells]).toBe(4);
    expect((sys as any).localSound).toHaveBeenCalledTimes(1);
  });
});

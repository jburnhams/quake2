import { applyEntityKeyValues } from '../../../src/entities/spawn.js';
import { EntityFlags } from '../../../src/entities/enums.js';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Entity, ServerFlags, Solid } from '../../../src/entities/entity.js';
import { createTestContext } from '@quake2ts/test-utils';
import { TempEntity } from '@quake2ts/shared';
import { EntitySystem } from '../../../src/entities/system.js';
import { T_Damage } from '../../../src/combat/damage.js';
import { DamageFlags } from '../../../src/combat/damageFlags.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import { PlayerClient, createPlayerInventory, pickupPowerArmor } from '../../../src/inventory/playerInventory.js';
import { createPlayerWeaponStates } from '../../../src/combat/weapons/state.js';
import { POWER_ARMOR_ITEMS } from '../../../src/inventory/items.js';
import { AmmoType, addAmmo } from '../../../src/inventory/ammo.js';

describe('T_Damage power armor integration', () => {
    let target: Entity;

    beforeEach(() => {
        target = new Entity(1);
        target.takedamage = true;
        target.health = 100;
        target.mass = 200;
        target.solid = Solid.Bsp;
        target.angles = { x: 0, y: 0, z: 0 }; // Facing East (0 degrees yaw)
        target.origin = { x: 0, y: 0, z: 0 };
        target.client = {
            inventory: createPlayerInventory(),
            weaponStates: createPlayerWeaponStates(),
        };
    });

    it('absorbs damage with power screen and consumes cells', () => {
        // Give power screen and cells
        pickupPowerArmor(target.client!.inventory, POWER_ARMOR_ITEMS['item_power_screen'], 0);
        target.flags |= EntityFlags.PowerArmor; // switched on, as Use_PowerArmor does
        addAmmo(target.client!.inventory.ammo, AmmoType.Cells, 50);

        // Hit from front (attacker is East, target facing East, hitpoint in front?)
        // Wait. If target faces East (0,0,0), their "Forward" is (+1, 0, 0).
        // If they are hit at (50, 0, 0), the hit is IN FRONT.
        // applyPowerArmor logic: dot(normalize(hitPoint - origin), forward).
        // (50,0,0) - (0,0,0) = (50,0,0). Normalized = (1,0,0).
        // Forward = (1,0,0). Dot = 1. 1 > 0.3. Protected.

        const hitPoint = { x: 50, y: 0, z: 0 };
        const dir = { x: -1, y: 0, z: 0 };
        const damage = 30;

        const result = T_Damage(
            target,
            null,
            null,
            dir,
            hitPoint,
            { x: 1, y: 0, z: 0 },
            damage,
            0,
            0,
            DamageMod.UNKNOWN
        );

        expect(result?.psave).toBe(10);
        expect(result?.take).toBe(20);
        expect(target.client!.inventory.ammo.counts[AmmoType.Cells]).toBe(40);
        expect(target.health).toBe(80);
    });

    it('does NOT absorb damage with power screen from behind', () => {
        // Give power screen and cells
        pickupPowerArmor(target.client!.inventory, POWER_ARMOR_ITEMS['item_power_screen'], 0);
        target.flags |= EntityFlags.PowerArmor; // switched on, as Use_PowerArmor does
        addAmmo(target.client!.inventory.ammo, AmmoType.Cells, 50);

        // Hit from behind (attacker is West, target facing East).
        // HitPoint at (-50, 0, 0).
        // ( -50, 0, 0 ) - (0,0,0) = (-50,0,0). Normalized = (-1,0,0).
        // Forward = (1,0,0). Dot = -1. -1 <= 0.3. NOT Protected.

        const hitPoint = { x: -50, y: 0, z: 0 };
        const dir = { x: 1, y: 0, z: 0 };
        const damage = 30;

        const result = T_Damage(
            target,
            null,
            null,
            dir,
            hitPoint,
            { x: -1, y: 0, z: 0 },
            damage,
            0,
            0,
            DamageMod.UNKNOWN
        );

        expect(result?.psave).toBe(0); // No protection
        expect(result?.take).toBe(30);
        expect(target.client!.inventory.ammo.counts[AmmoType.Cells]).toBe(50); // No cells used
        expect(target.health).toBe(70);
    });

    it('absorbs damage with power shield and consumes cells', () => {
        // Give power shield and cells
        pickupPowerArmor(target.client!.inventory, POWER_ARMOR_ITEMS['item_power_shield'], 0);
        target.flags |= EntityFlags.PowerArmor; // switched on, as Use_PowerArmor does
        addAmmo(target.client!.inventory.ammo, AmmoType.Cells, 50);

        const hitPoint = { x: 50, y: 0, z: 0 };
        const dir = { x: -1, y: 0, z: 0 };
        const damage = 30;

        const result = T_Damage(
            target,
            null,
            null,
            dir,
            hitPoint,
            { x: 1, y: 0, z: 0 },
            damage,
            0,
            0,
            DamageMod.UNKNOWN
        );

        expect(result?.psave).toBe(20);
        expect(result?.take).toBe(10);
        expect(target.client!.inventory.ammo.counts[AmmoType.Cells]).toBe(40);
        expect(target.health).toBe(90);
    });

    it('absorbs damage with power shield even from behind', () => {
        // Power shield protects all directions
        pickupPowerArmor(target.client!.inventory, POWER_ARMOR_ITEMS['item_power_shield'], 0);
        target.flags |= EntityFlags.PowerArmor; // switched on, as Use_PowerArmor does
        addAmmo(target.client!.inventory.ammo, AmmoType.Cells, 50);

        const hitPoint = { x: -50, y: 0, z: 0 }; // Behind
        const dir = { x: 1, y: 0, z: 0 };
        const damage = 30;

        const result = T_Damage(
            target,
            null,
            null,
            dir,
            hitPoint,
            { x: -1, y: 0, z: 0 },
            damage,
            0,
            0,
            DamageMod.UNKNOWN
        );

        expect(result?.psave).toBe(20);
        expect(result?.take).toBe(10);
        expect(target.client!.inventory.ammo.counts[AmmoType.Cells]).toBe(40);
        expect(target.health).toBe(90);
    });
});

describe('T_Damage power armor on monsters (CheckPowerArmor)', () => {
    const POWER_SCREEN = 5; // IT_ITEM_POWER_SCREEN
    const POWER_SHIELD = 6; // IT_ITEM_POWER_SHIELD

    function monster(type: number, power: number) {
        const ctx = createTestContext();
        const sys = ctx.entities;
        const m = sys.spawn();
        m.classname = 'monster_test';
        m.svflags |= ServerFlags.Monster;
        m.takedamage = true;
        m.health = 100;
        m.max_health = 100;
        m.mass = 200;
        m.angles = { x: 0, y: 0, z: 0 };
        m.origin = { x: 0, y: 0, z: 0 };
        m.monsterinfo.power_armor_type = type;
        m.monsterinfo.power_armor_power = power;
        return { sys, m };
    }

    const hit = (sys: EntitySystem, m: Entity, point: { x: number; y: number; z: number }, damage: number, dflags = 0) =>
        T_Damage(m, null, null, { x: -1, y: 0, z: 0 }, point, { x: 1, y: 0, z: 0 }, damage, 0, dflags, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);

    it('a screen takes a third of what strikes its front, a point of power each', () => {
        const { sys, m } = monster(POWER_SCREEN, 100);
        const result = hit(sys, m, { x: 50, y: 0, z: 0 }, 30);
        expect(result?.psave).toBe(10);
        expect(m.monsterinfo.power_armor_power).toBe(90);
        expect(m.health).toBe(80);
        expect(m.powerarmor_time).toBeCloseTo(sys.timeSeconds + 0.2);
    });

    it('a screen does nothing from behind', () => {
        const { sys, m } = monster(POWER_SCREEN, 100);
        expect(hit(sys, m, { x: -50, y: 0, z: 0 }, 30)?.psave).toBe(0);
        expect(m.monsterinfo.power_armor_power).toBe(100);
    });

    it('a shield takes two thirds from any side, two points of damage a cell', () => {
        const { sys, m } = monster(POWER_SHIELD, 100);
        expect(hit(sys, m, { x: -50, y: 0, z: 0 }, 30)?.psave).toBe(20);
        expect(m.monsterinfo.power_armor_power).toBe(90);
    });

    it('running out plays mon_power2 and sends TE_POWER_SPLASH', () => {
        const { sys, m } = monster(POWER_SCREEN, 5);
        const sound = vi.spyOn(sys, 'sound');
        const multicast = vi.spyOn(sys, 'multicast');
        expect(hit(sys, m, { x: 50, y: 0, z: 0 }, 300)?.psave).toBe(5);
        expect(m.monsterinfo.power_armor_power).toBe(0);
        expect(sound).toHaveBeenCalledWith(m, 0, 'misc/mon_power2.wav', 1, 1, 0);
        expect(multicast.mock.calls.some((c) => c[3] === TempEntity.POWER_SPLASH && c[4] === m && c[5] === 1)).toBe(true);
    });

    it('none when the type is IT_NULL', () => {
        const { sys, m } = monster(0, 100);
        expect(hit(sys, m, { x: 50, y: 0, z: 0 }, 30)?.psave).toBe(0);
    });
});

describe('power armor spawn keys', () => {
    it('power_armor_type and power_armor_power set monsterinfo as g_spawn.cpp does', () => {
        const e = new Entity(1);
        applyEntityKeyValues(e, { power_armor_type: '2', power_armor_power: '75' });
        expect(e.monsterinfo.power_armor_type).toBe(6);
        expect(e.monsterinfo.power_armor_power).toBe(75);
        applyEntityKeyValues(e, { power_armor_type: '0' });
        expect(e.monsterinfo.power_armor_type).toBe(0);
    });
});

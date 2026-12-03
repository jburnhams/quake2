// =================================================================
// Quake II - Railgun Weapon Tests
// =================================================================

import { describe, it, expect, vi } from 'vitest';
import { fire } from '../../../src/combat/weapons/firing.js';
import { createPlayerInventory, WeaponId, AmmoType } from '../../../src/inventory/index.js';
import * as damage from '../../../src/combat/damage.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import { Solid } from '../../../src/entities/entity.js';
import { ZERO_VEC3 } from '@quake2ts/shared';
import { createPlayerWeaponStates } from '../../../src/combat/weapons/state.js';
import { createTestGame, spawnEntity, createPlayerEntityFactory, createTraceMock } from '@quake2ts/test-utils';

describe('Railgun', () => {
    // Setup helper to create a game context
    const setupGame = (isDeathmatch: boolean) => {
        const { game, imports } = createTestGame({
            config: { deathmatch: isDeathmatch },
            imports: {
                trace: vi.fn().mockImplementation((start, mins, maxs, end) => {
                     // Simulate hitting an entity at some distance
                     const dist = 100;
                     const dir = { x: 1, y: 0, z: 0 };
                     return createTraceMock({
                         fraction: 0.5,
                         endpos: { x: start.x + dir.x * dist, y: start.y, z: start.z },
                         allsolid: false,
                         startsolid: false,
                         ent: { takedamage: true, inUse: true, solid: Solid.Bsp, svflags: 0, flags: 0, origin: {x: 100, y: 0, z: 0} } as any // a damageable wall: the slug stops
                     });
                }),
            }
        });

        // Mock T_Damage
        const tDamageSpy = vi.spyOn(damage, 'T_Damage').mockImplementation(() => {});

        // Use factory for player configuration
        const player = spawnEntity(game.entities, createPlayerEntityFactory({
            origin: { x: 0, y: 0, z: 0 },
            angles: { x: 0, y: 0, z: 0 },
            viewheight: 22
        }));

        player.client!.inventory = createPlayerInventory({
            weapons: [WeaponId.Railgun],
            ammo: { [AmmoType.Slugs]: 10 },
        });
        player.client!.weaponStates = createPlayerWeaponStates();
        player.client!.kick_angles = ZERO_VEC3;
        player.client!.kick_origin = ZERO_VEC3;

        return { game, player, trace: imports.trace, tDamageSpy };
    };

    it('should deal correct damage and kick in Deathmatch', () => {
        const { game, player, tDamageSpy } = setupGame(true); // DM = true

        fire(game, player, WeaponId.Railgun);

        const args = tDamageSpy.mock.calls[0]!;
        expect([args[1], args[2], args[6], args[7], args[9]]).toEqual([player, player, 100, 200, DamageMod.RAILGUN]);
    });

    it('should deal correct damage and kick in Single Player', () => {
        const { game, player, tDamageSpy } = setupGame(false); // DM = false

        fire(game, player, WeaponId.Railgun);

        const args = tDamageSpy.mock.calls[0]!;
        expect([args[1], args[2], args[6], args[7], args[9]]).toEqual([player, player, 125, 225, DamageMod.RAILGUN]);
    });
});

// =================================================================
// Quake II - Weapon Firing
// =================================================================
// fire(): one shot of a weapon outside its think. The base weapons go through the rerelease's fire
// functions (p_weapon.ts); the mission pack weapons that have no think yet fire here.

import { Entity } from '../../entities/entity.js';
import type { EntitySystem } from '../../entities/system.js';
import { GameExports } from '../../index.js';
import { getWeaponState } from './state.js';
import { WEAPON_ITEMS } from '../../inventory/items.js';
import { WeaponId } from '../../inventory/playerInventory.js';
import { AmmoType } from '../../inventory/ammo.js';
import { ServerCommand, MZ_GRENADE } from '@quake2ts/shared';
import { createProxMine } from '../../entities/projectiles.js';
import { MulticastType } from '../../imports.js';
import { fireIonRipper, firePhalanx, firePlasmaBeam, fireEtfRifle } from './rogue.js';
import { P_ProjectShot } from './projectSource.js';
import { fireCustomWeapon } from './registry.js';
import { NoAmmoWeaponChange } from './switching.js';
import { applyKick } from './common.js';
import { MZ_SILENCED, P_DamageModifier, fireState } from './runThink.js';
import {
    Chaingun_Fire, Machinegun_Fire, Weapon_Blaster_Fire, Weapon_HyperBlaster_Fire, Weapon_RocketLauncher_Fire, weapon_bfg_fire,
    weapon_grenade_fire, weapon_grenadelauncher_fire, weapon_railgun_fire, weapon_shotgun_fire, weapon_supershotgun_fire,
} from './p_weapon.js';

export {
    DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, DEFAULT_SHOTGUN_HSPREAD, DEFAULT_SHOTGUN_VSPREAD, DEFAULT_DEATHMATCH_SHOTGUN_COUNT,
    DEFAULT_SHOTGUN_COUNT, DEFAULT_SSHOTGUN_COUNT,
} from './p_weapon.js';

/** Runs a fire function as Weapon_RunThink would: with the shooter's quad and silencer state set. */
function shoot(game: GameExports, player: Entity, fire: (ent: Entity, sys: EntitySystem) => void): void {
    if (!player.client) return;
    const sys = game.entities;
    P_DamageModifier(player, sys.timeSeconds);
    fireState.is_quadfire = ((player.client.quadfire_time ?? 0) > sys.timeSeconds);
    fireState.is_silenced = player.client.silencer_shots ? MZ_SILENCED : 0;
    fire(player, sys);
}

// One shot of each weapon, outside its think (tests, scripts): the rerelease's fire functions.
export const fireShotgun = (game: GameExports, player: Entity) => shoot(game, player, weapon_shotgun_fire);
export const fireSuperShotgun = (game: GameExports, player: Entity) => shoot(game, player, weapon_supershotgun_fire);
export const fireMachinegun = (game: GameExports, player: Entity) => shoot(game, player, Machinegun_Fire);
export const fireChaingun = (game: GameExports, player: Entity) => shoot(game, player, Chaingun_Fire);
export const fireRailgunShot = (game: GameExports, player: Entity) => shoot(game, player, weapon_railgun_fire);
export const fireHyperBlaster = (game: GameExports, player: Entity) => shoot(game, player, Weapon_HyperBlaster_Fire);
export const fireBlaster = (game: GameExports, player: Entity) => shoot(game, player, Weapon_Blaster_Fire);
export const fireRocket = (game: GameExports, player: Entity) => shoot(game, player, Weapon_RocketLauncher_Fire);
export const fireGrenadeLauncher = (game: GameExports, player: Entity) => shoot(game, player, weapon_grenadelauncher_fire);
export const fireBFG = (game: GameExports, player: Entity) => shoot(game, player, weapon_bfg_fire);
export const fireHandGrenade = (game: GameExports, player: Entity, held = false) =>
    shoot(game, player, (ent, sys) => weapon_grenade_fire(ent, held, sys));

function checkAmmo(game: GameExports, player: Entity, ammoType: AmmoType, count: number): boolean {
    if (!player.client) return false;
    const ammoCount = player.client.inventory.ammo.counts[ammoType];
    if (ammoCount === undefined || ammoCount < count) {
        NoAmmoWeaponChange(player, game.entities);
        return false;
    }
    return true;
}

export function fire(game: GameExports, player: Entity, weaponId: WeaponId) {
    if (!player.client) {
        return;
    }

    const inventory = player.client.inventory;
    const weaponItem = Object.values(WEAPON_ITEMS).find(item => item.weaponId === weaponId);

    if (!weaponItem) {
        return;
    }

    const weaponState = getWeaponState(player.client.weaponStates, weaponId);
    // the quad multiplies a shot's damage when it is made (Weapon_RunThink's P_DamageModifier)
    P_DamageModifier(player, game.entities.timeSeconds);

    // Check for custom weapon first
    if (fireCustomWeapon(game, player, weaponId, weaponState)) {
        return;
    }

    if (weaponId === WeaponId.HandGrenade) {
        fireHandGrenade(game, player);
        return;
    }

    // For testing and backward compatibility with old system
    // In new system, this function is NOT CALLED by weapon think.
    // Weapon think calls Weapon_Generic, which calls specific fire functions defined above.

    if (game.time < weaponState.lastFireTime) {
        return;
    }

    switch (weaponId) {
        case WeaponId.Shotgun: fireShotgun(game, player); break;
        case WeaponId.SuperShotgun: fireSuperShotgun(game, player); break;
        case WeaponId.Machinegun: fireMachinegun(game, player); break;
        case WeaponId.Chaingun: fireChaingun(game, player); break;
        case WeaponId.Railgun: fireRailgunShot(game, player); break;
        case WeaponId.HyperBlaster: fireHyperBlaster(game, player); break;
        case WeaponId.Blaster: fireBlaster(game, player); break;
        case WeaponId.RocketLauncher: fireRocket(game, player); break;
        case WeaponId.GrenadeLauncher: fireGrenadeLauncher(game, player); break;
        case WeaponId.BFG10K: fireBFG(game, player); break;
        // Rogue weapons
        case WeaponId.PlasmaBeam: {
            const { start: source, dir: forward, right, up } = P_ProjectShot(game, player, player.client?.v_angle ?? player.angles, { x: 8, y: 8, z: -8 });
            firePlasmaBeam(game, player, inventory, weaponState, source, forward);
            break;
        }
        case WeaponId.IonRipper: {
            fireIonRipper(game, player, inventory, weaponState);
            break;
        }
        case WeaponId.Phalanx: {
            firePhalanx(game, player, inventory, weaponState);
            break;
        }
        case WeaponId.EtfRifle: {
            const { start: source, dir: forward, right, up } = P_ProjectShot(game, player, player.client?.v_angle ?? player.angles, { x: 8, y: 8, z: -8 });
            fireEtfRifle(game, player, inventory, weaponState, source, forward);
            break;
        }
        case WeaponId.ProxLauncher: {
             if (!checkAmmo(game, player, AmmoType.Prox, 1)) {
                return;
            }
            inventory.ammo.counts[AmmoType.Prox]--;
            game.multicast(player.origin, MulticastType.Pvs, ServerCommand.muzzleflash, player.index, MZ_GRENADE);
            applyKick(player, -2, 0, -2, game.entities.timeSeconds);
            const { start: source, dir: forward, right, up } = P_ProjectShot(game, player, player.client?.v_angle ?? player.angles, { x: 8, y: 8, z: -8 });
            createProxMine(game.entities, player, source, forward, 600);
            break;
        }
    }

    weaponState.lastFireTime = game.time + weaponItem.fireRate;
}

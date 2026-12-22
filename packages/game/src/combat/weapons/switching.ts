// =================================================================
// Quake II - Weapon Switching
// =================================================================

import { Entity } from '../../entities/entity.js';
import { PlayerInventory, WeaponId, selectWeapon } from '../../inventory/playerInventory.js';
import { AmmoType } from '../../inventory/ammo.js';
import { WeaponStateEnum } from './state.js';
import { Weapon_AnimationTime } from './common.js';
import { WEAPON_ITEMS } from '../../inventory/items.js';
import { P_ChangeWeaponAnimation, P_AssignClientSkinnum, MODELINDEX_PLAYER } from '../../player/view.js';
import type { EntitySystem } from '../../entities/system.js';
import { PlayerButton } from '@quake2ts/shared';
import { Weapon_RunThink } from './runThink.js';
import { ITEMLIST } from '../../items/itemlist.js';
import { itemOfWeapon } from '../../player/hud.js';

/**
 * ChangeWeapon. With a weapon, it is only asked for (newWeapon, as Use_Weapon does): the old weapon
 * is put down by its think, which then calls ChangeWeapon to raise the new one.
 */
export function ChangeWeapon(ent: Entity, weaponId?: WeaponId, sys?: EntitySystem) {
    if (!ent.client) return;
    if (weaponId) {
        ent.client.newWeapon = weaponId;
        return;
    }
    finishChangeWeapon(ent, sys);
}

/**
 * ChangeWeapon (rerelease p_weapon.cpp): the old weapon is all the way down (or the player has
 * just been put in the server, or died), so make newWeapon current: the view model, the raise from
 * frame 0 and the body's pain3 animation; with none (dead), no gun. A grenade held in the hand is
 * dropped first. The weapon's think times carry on as they were.
 */
export function finishChangeWeapon(ent: Entity, sys?: EntitySystem) {
    const client = ent.client;
    if (!client) return;

    // [Paril-KEX]
    // (3.21 has no holster button: bit 4 of a usercmd's buttons means nothing there)
    if (sys?.ruleset !== 'v321' && ent.health > 0 && ((client.latched_buttons ?? 0) | client.buttons) & PlayerButton.Holster) return;

    if (client.grenade_time) {
        // force a weapon think to drop the held grenade
        client.weapon_sound = 0;
        if (sys) Weapon_RunThink(ent, sys);
        client.grenade_time = 0;
    }

    const current = client.inventory.currentWeapon;
    if (current) {
        if (client.pers) (client.pers as { lastweapon?: WeaponId }).lastweapon = current;
        if (client.newWeapon && client.newWeapon !== current) sys?.sound(ent, 1, 'weapons/change.wav', 1, 1, 0);
    }

    if (client.newWeapon) selectWeapon(client.inventory, client.newWeapon);
    else client.inventory.currentWeapon = undefined;
    client.newWeapon = undefined;
    client.machinegun_shots = 0;

    // set visible model
    if (ent.modelindex === MODELINDEX_PLAYER) P_AssignClientSkinnum(ent);

    const weaponId = client.inventory.currentWeapon;
    if (!weaponId) {
        // dead
        client.gunindex = 0;
        client.gunskin = 0;
        return;
    }
    client.weaponstate = WeaponStateEnum.WEAPON_ACTIVATING;
    client.gun_frame = 0;
    const viewModel = ITEMLIST[itemOfWeapon(weaponId)]?.view_model;
    client.gunindex = viewModel && sys ? sys.modelIndex(viewModel) : 0;
    client.gunskin = 0;
    client.weapon_sound = 0;
    P_ChangeWeaponAnimation(ent);
}

/** The rerelease's no_ammo_order: the first owned weapon with a shot's ammo is switched to. */
const NO_AMMO_ORDER: readonly [WeaponId, AmmoType | null, number][] = [
    [WeaponId.Disruptor, AmmoType.Disruptor, 1],
    [WeaponId.Railgun, AmmoType.Slugs, 1],
    [WeaponId.PlasmaBeam, AmmoType.Cells, 1],
    [WeaponId.IonRipper, AmmoType.Cells, 1],
    [WeaponId.HyperBlaster, AmmoType.Cells, 1],
    [WeaponId.EtfRifle, AmmoType.Flechettes, 1],
    [WeaponId.Chaingun, AmmoType.Bullets, 1],
    [WeaponId.Machinegun, AmmoType.Bullets, 1],
    [WeaponId.SuperShotgun, AmmoType.Shells, 2],
    [WeaponId.Shotgun, AmmoType.Shells, 1],
    [WeaponId.Phalanx, AmmoType.MagSlugs, 1],
    [WeaponId.RocketLauncher, AmmoType.Rockets, 1],
    [WeaponId.GrenadeLauncher, AmmoType.Grenades, 1],
    [WeaponId.ProxLauncher, AmmoType.Prox, 1],
    [WeaponId.ChainFist, null, 0],
    [WeaponId.Blaster, null, 0],
];

/** 3.21 p_weapon.c NoAmmoWeaponChange's chain: no launcher is ever picked, so a player with grenades falls to the blaster. */
const NO_AMMO_ORDER_321: readonly [WeaponId, AmmoType | null, number][] = [
    [WeaponId.Railgun, AmmoType.Slugs, 1],
    [WeaponId.HyperBlaster, AmmoType.Cells, 1],
    [WeaponId.Chaingun, AmmoType.Bullets, 1],
    [WeaponId.Machinegun, AmmoType.Bullets, 1],
    [WeaponId.SuperShotgun, AmmoType.Shells, 2],
    [WeaponId.Shotgun, AmmoType.Shells, 1],
    [WeaponId.Blaster, null, 0],
];

/**
 * NoAmmoWeaponChange (rerelease p_weapon.cpp): out of ammo, pick the weapon to change to.
 * It only sets newWeapon; Weapon_Generic puts the old one down and raises it.
 */
export function NoAmmoWeaponChange(ent: Entity, sys?: { timeSeconds: number; sound(e: Entity, ch: number, s: string, v: number, a: number, t: number): void; ruleset?: string }) {
    if (!ent.client) return;
    const client = ent.client;
    if (sys && sys.timeSeconds >= (client.empty_click_sound ?? 0)) {
        sys.sound(ent, 1, 'weapons/noammo.wav', 1, 1, 0);
        client.empty_click_sound = sys.timeSeconds + 1;
    }
    const inventory = client.inventory;
    for (const [weapon, ammo, quantity] of sys?.ruleset === 'v321' ? NO_AMMO_ORDER_321 : NO_AMMO_ORDER) {
        if (!inventory.ownedWeapons.has(weapon)) continue;
        if (ammo !== null && (inventory.ammo.counts[ammo] ?? 0) < quantity) continue;
        client.newWeapon = weapon;
        return;
    }
}

export function getBestWeapon(player: Entity): WeaponId | null {
    if (!player.client) {
        return null;
    }
    const inventory = player.client.inventory;

    if (inventory.ownedWeapons.has(WeaponId.BFG10K) && inventory.ammo.counts[AmmoType.Cells] >= 50) {
        return WeaponId.BFG10K;
    } else if (inventory.ownedWeapons.has(WeaponId.RocketLauncher) && inventory.ammo.counts[AmmoType.Rockets] >= 1) {
        return WeaponId.RocketLauncher;
    } else if (inventory.ownedWeapons.has(WeaponId.HyperBlaster) && inventory.ammo.counts[AmmoType.Cells] >= 1) {
        return WeaponId.HyperBlaster;
    } else if (inventory.ownedWeapons.has(WeaponId.Railgun) && inventory.ammo.counts[AmmoType.Slugs] >= 1) {
        return WeaponId.Railgun;
    } else if (inventory.ownedWeapons.has(WeaponId.Chaingun) && inventory.ammo.counts[AmmoType.Bullets] >= 1) {
        return WeaponId.Chaingun;
    } else if (inventory.ownedWeapons.has(WeaponId.GrenadeLauncher) && inventory.ammo.counts[AmmoType.Grenades] >= 1) {
        return WeaponId.GrenadeLauncher;
    } else if (inventory.ownedWeapons.has(WeaponId.SuperShotgun) && inventory.ammo.counts[AmmoType.Shells] >= 2) {
        return WeaponId.SuperShotgun;
    } else if (inventory.ownedWeapons.has(WeaponId.Machinegun) && inventory.ammo.counts[AmmoType.Bullets] >= 1) {
        return WeaponId.Machinegun;
    } else if (inventory.ownedWeapons.has(WeaponId.Shotgun) && inventory.ammo.counts[AmmoType.Shells] >= 1) {
        return WeaponId.Shotgun;
    } else {
        return WeaponId.Blaster;
    }
}

// Kept for backward compatibility if needed, but delegates to ChangeWeapon
export function switchToBestWeapon(player: Entity) {
    if (!player.client) return;
    const best = getBestWeapon(player);
    if (best && best !== player.client.inventory.currentWeapon) {
        // Old behavior was instant switch? Or forced switch?
        // Let's use ChangeWeapon to be safe and consistent.
        // But tests expected immediate effect if instantSwitch is on?

        // Use direct manipulation if we want to force it (like on spawn)
        // selectWeapon(player.client.inventory, best);
        // player.client.weaponstate = WeaponStateEnum.WEAPON_ACTIVATING;
        // player.client.gun_frame = 0;

        // Better to use ChangeWeapon
        ChangeWeapon(player, best);
    }
}

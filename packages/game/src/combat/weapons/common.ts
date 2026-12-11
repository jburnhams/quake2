import { angleVectors } from '@quake2ts/shared';
import { Entity } from '../../entities/entity.js';
import { Vec3 } from '@quake2ts/shared';
import { PowerupId, WeaponId } from '../../inventory/playerInventory.js';
import { WeaponStateEnum } from './state.js';

export function applyKick(player: Entity, pitch: number, yaw: number = 0, kickOrigin: number = 0, now: number = 0) {
    // P_AddWeaponKick: the view kicks back along where it looks, spread over 200 ms
    if (player.client) {
        const forward = angleVectors(player.client.v_angle ?? player.angles).forward;
        player.client.kick = {
            origin: { x: Math.fround(forward.x * kickOrigin), y: Math.fround(forward.y * kickOrigin), z: Math.fround(forward.z * kickOrigin) }, // client->kick is a vec3_t of floats
            angles: { x: Math.fround(pitch), y: Math.fround(yaw), z: 0 },
            total: 0.2,
            time: Math.round((now + 0.2) * 1000) / 1000,
        };
    }
}

/** g_quick_weapon_switch (default 1): raising and lowering run at 20 Hz on a server of 20 Hz or more. */
let quickWeaponSwitch = true;
export function setQuickWeaponSwitch(enabled: boolean) {
    quickWeaponSwitch = enabled;
}

/** Weapons whose firing haste does not speed up (IF_NO_HASTE: the grapple and the chainfist). */
const NO_HASTE = new Set<WeaponId>([WeaponId.ChainFist]);

/**
 * Weapon_AnimationTime (rerelease p_weapon.cpp): the time per weapon frame, from ps.gunrate. The
 * gun is raised and lowered at 20 Hz (g_quick_weapon_switch on a 40 Hz server), otherwise it runs at
 * 10 Hz; quad fire and haste double it, except while firing a weapon that ignores haste. A rate of 10
 * is sent as 0 (the client's default).
 */
export function Weapon_AnimationTime(ent: Entity): number {
    const client = ent.client;
    if (!client) return 0.1;
    const switching = client.weaponstate === WeaponStateEnum.WEAPON_ACTIVATING || client.weaponstate === WeaponStateEnum.WEAPON_DROPPING;
    let rate = quickWeaponSwitch && switching ? 20 : 10;
    const weapon = client.inventory.currentWeapon;
    if (client.gun_frame !== 0 && (!(weapon && NO_HASTE.has(weapon)) || client.weaponstate !== WeaponStateEnum.WEAPON_FIRING)) {
        if (client.inventory.powerups.has(PowerupId.QuadFire)) rate *= 2;
        if (client.inventory.powerups.has(PowerupId.TechHaste)) rate *= 2;
    }
    if (rate === 10) {
        client.gunrate = 0;
        return 0.1;
    }
    client.gunrate = rate;
    // gtime_t::from_ms((1.f / rate) * 1000): whole milliseconds
    return Math.trunc(Math.fround(Math.fround(1 / rate) * 1000)) / 1000;
}

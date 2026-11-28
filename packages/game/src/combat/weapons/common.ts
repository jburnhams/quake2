import { angleVectors } from '@quake2ts/shared';
import { Entity } from '../../entities/entity.js';
import { Vec3 } from '@quake2ts/shared';
import { PowerupId } from '../../inventory/playerInventory.js';

export function applyKick(player: Entity, pitch: number, yaw: number = 0, kickOrigin: number = 0, now: number = 0) {
    // P_AddWeaponKick: the view kicks back along where it looks, spread over 200 ms
    if (player.client) {
        const forward = angleVectors(player.client.v_angle ?? player.angles).forward;
        player.client.kick = {
            origin: { x: forward.x * kickOrigin, y: forward.y * kickOrigin, z: forward.z * kickOrigin },
            angles: { x: pitch, y: yaw, z: 0 },
            total: 0.2,
            time: Math.round((now + 0.2) * 1000) / 1000,
        };
    }
}

/**
 * Calculates the animation time frame for weapons.
 * Handles powerups like Haste (doubles speed) and Quad Fire.
 *
 * Source: p_weapon.cpp (implicit in logic)
 */
export function Weapon_AnimationTime(ent: Entity): number {
    // Default 10Hz (0.1s)
    // Haste doubles weapon speed (halves time)
    // Quad Fire (Xatrix) quadruples weapon speed

    let time = 0.1;

    if (ent.client?.inventory.powerups.has(PowerupId.TechHaste)) {
        time *= 0.5;
    }

    // Check for QuadFire (if implemented)
    if (ent.client?.inventory.powerups.has(PowerupId.QuadFire)) {
        time *= 0.25;
    }

    return time;
}

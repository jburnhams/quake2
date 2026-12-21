import { Entity, MoveType, Solid, EntityFlags, ServerFlags } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';

export const PNOISE_SELF = 0;
export const PNOISE_WEAPON = 1;
export const PNOISE_IMPACT = 2;

/*
=================
player_noise

Each player has one of these attached to them.
It is the point that monsters look at when they hear the player.
=================
*/
export function player_noise(ent: Entity, context: EntitySystem) {
    ent.classname = 'player_noise';
    ent.movetype = MoveType.None;
    ent.solid = Solid.Not;
    ent.svflags |= ServerFlags.NoClient;
    ent.mins = { x: -8, y: -8, z: -8 };
    ent.maxs = { x: 8, y: 8, z: 8 };
    ent.owner = null; // Will be set when spawned
}

/** INVISIBILITY_TIME: how long after a shot an invisible player stays visible. */
const INVISIBILITY_TIME = 2;

/** player_noise: one of the player's two noise points, spawned the first time it makes a noise. */
function spawnNoise(who: Entity, context: EntitySystem): Entity {
    const noise = context.spawn();
    noise.classname = 'player_noise';
    noise.mins = { x: -8, y: -8, z: -8 };
    noise.maxs = { x: 8, y: 8, z: 8 };
    noise.owner = who;
    noise.svflags = ServerFlags.NoClient;
    return noise;
}

/**
 * PlayerNoise (rerelease p_weapon.cpp). Each player can have two noise objects associated with
 * it: a personal noise (jumping, pain, weapon firing) and a weapon target noise (bullet wall
 * impacts). Monsters that don't directly see the player can move to a noise in hopes of seeing
 * the player from there.
 */
export function PlayerNoise(who: Entity, where: { x: number; y: number; z: number }, type: number, context: EntitySystem): void {
    const client = who?.client;
    if (!client) return;
    const now = context.timeSeconds;

    if (type === PNOISE_WEAPON) {
        const silencer = client.silencer_shots ?? 0;
        client.invisibility_fade_time = now + (silencer ? INVISIBILITY_TIME / 5 : INVISIBILITY_TIME);
        if (silencer) {
            client.silencer_shots = silencer - 1;
            return;
        }
    }

    if (context.deathmatch) return;
    if (who.flags & EntityFlags.NoTarget) return;
    if (context.ruleset !== 'v321' && type === PNOISE_SELF && (client.landmark_free_fall || (client.landmark_noise_time ?? 0) >= now)) return;

    // ROGUE
    if (who.flags & EntityFlags.Disguised) {
        if (type !== PNOISE_WEAPON) return;
        const level = context.level as { disguise_violator?: Entity | null; disguise_violation_time?: number };
        level.disguise_violator = who;
        level.disguise_violation_time = Math.round((now + 0.5) * 1000) / 1000;
    }

    if (!client.player_noise_entity) {
        client.player_noise_entity = spawnNoise(who, context);
        client.player_noise2_entity = spawnNoise(who, context);
    }

    let noise: Entity;
    if (type === PNOISE_SELF || type === PNOISE_WEAPON) {
        noise = client.player_noise_entity;
        client.sound_entity = noise;
        client.sound_entity_time = now;
    } else {
        // PNOISE_IMPACT
        noise = client.player_noise2_entity!;
        client.sound2_entity = noise;
        client.sound2_entity_time = now;
    }

    noise.origin = { ...where };
    noise.absmin = { x: where.x - noise.maxs.x, y: where.y - noise.maxs.y, z: where.z - noise.maxs.z };
    noise.absmax = { x: where.x + noise.maxs.x, y: where.y + noise.maxs.y, z: where.z + noise.maxs.z };
    noise.teleport_time = now;
    context.linkentity(noise);
}

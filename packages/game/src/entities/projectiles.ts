// =================================================================
// Quake II - Projectile Entities
// =================================================================

import { Entity, MoveType, Solid, ServerFlags, CollisionSurface, EntityEffects, EntityFlags } from './entity.js';
import { PlayerNoise, PNOISE_IMPACT } from '../ai/noise.js';
import { EntitySystem } from './system.js';
import { T_Damage, T_RadiusDamage } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { ZERO_VEC3, lengthVec3, subtractVec3, normalizeVec3, Vec3, CollisionPlane, ServerCommand, TempEntity, CONTENTS_SOLID, CONTENTS_MONSTER, CONTENTS_PLAYER, CONTENTS_DEADMONSTER, MASK_SOLID, MASK_PROJECTILE, SURF_SKY, SURF_WARP, SURF_TRANS33, SURF_TRANS66, SURF_FLOWING, vectorToAngles, angleVectors } from '@quake2ts/shared';
import { MulticastType } from '../imports.js';
import { T_RadiusDamage as radiusDamage } from '../combat/radius.js';
import { fadd, flength, fscale, fsub } from '../fvec.js';
import { GIB_DEBRIS, GIB_METALLIC, ThrowGibs } from './monsters/support.js';

const BFG_LASER_RADIUS = 256;
const BFG_LASER_RANGE = 2048;

/**
 * Generic projectile creator.
 * Replaces specialized functions if desired, or used as a base.
 */
export function createProjectile(sys: EntitySystem, start: Vec3, dir: Vec3, speed: number, mod: DamageMod, damage?: number, radiusDamage?: number): Entity {
    const proj = sys.spawn();
    proj.movetype = MoveType.FlyMissile;
    proj.solid = Solid.BoundingBox;
    proj.origin = { ...start };
    proj.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    proj.mins = { x: -4, y: -4, z: -4 };
    proj.maxs = { x: 4, y: 4, z: 4 };
    proj.angles = vectorToAngles(dir);
    proj.takedamage = false;

    sys.finalizeSpawn(proj);
    return proj;
}

export function createRocket(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, radiusDamage: number, speed: number, flashtype: number = 0) {
    const rocket = sys.spawn();
    rocket.classname = 'rocket';
    rocket.movetype = MoveType.FlyMissile;
    rocket.solid = Solid.BoundingBox;
    rocket.owner = owner;
    rocket.origin = { ...start };
    rocket.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    rocket.mins = { x: -4, y: -4, z: -4 };
    rocket.maxs = { x: 4, y: 4, z: 4 };
    rocket.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) {
            return;
        }

        // Direct hit damage if we hit a takedamage entity
        if (other && other.takedamage) {
            T_Damage(
                other as any,
                self as any,
                self.owner as any,
                self.velocity,
                self.origin,
                plane ? plane.normal : ZERO_VEC3,
                damage,
                0,
                DamageFlags.NONE,
                DamageMod.ROCKET,
                sys.timeSeconds,
                sys.multicast.bind(sys),
                { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }
            );
        }

        const entities = sys.findByRadius(self.origin, 120);
        T_RadiusDamage(entities as any[], self as any, self.owner as any, radiusDamage, self.owner as any, 120, DamageFlags.NONE, DamageMod.R_SPLASH, sys.timeSeconds, { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }, sys.multicast.bind(sys));

        // Explosion effect
        sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.ROCKET_EXPLOSION, self.origin);

        sys.free(self);
    };

    sys.finalizeSpawn(rocket);
}

// Guided Rocket Think
function guidedRocketThink(self: Entity, sys: EntitySystem) {
    // If owner is gone or dead, stop guiding but keep flying
    if (!self.owner || !self.owner.inUse || self.owner.health <= 0) {
        // Just fly straight
        return;
    }

    const owner = self.owner;
    // Get owner's aim direction
    // Use v_angle if available (client), else angles
    const angles = owner.client ? owner.client.v_angle : owner.angles;
    if (!angles) return;

    const { forward: targetDir } = angleVectors(angles);
    const currentDir = normalizeVec3(self.velocity);

    // Turn towards target
    // Max turn rate: e.g. 45 degrees per second?
    // At 10Hz, that's 4.5 degrees per frame.
    // Or use a dot product check and interpolation.

    // Simple interpolation:
    // newDir = normalize(currentDir + targetDir * turnRate)
    const turnRate = 0.3; // Tunable

    const newDir = {
        x: currentDir.x + (targetDir.x - currentDir.x) * turnRate,
        y: currentDir.y + (targetDir.y - currentDir.y) * turnRate,
        z: currentDir.z + (targetDir.z - currentDir.z) * turnRate
    };

    const normalizedNewDir = normalizeVec3(newDir);
    const speed = lengthVec3(self.velocity); // Maintain current speed

    self.velocity = {
        x: normalizedNewDir.x * speed,
        y: normalizedNewDir.y * speed,
        z: normalizedNewDir.z * speed
    };

    self.angles = vectorToAngles(normalizedNewDir);

    sys.scheduleThink(self, sys.timeSeconds + 0.1);
}

export function createGuidedRocket(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, radiusDamage: number, speed: number) {
    const rocket = sys.spawn();
    rocket.classname = 'guided_rocket';
    rocket.movetype = MoveType.FlyMissile;
    rocket.solid = Solid.BoundingBox;
    rocket.owner = owner;
    rocket.origin = { ...start };
    rocket.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    rocket.mins = { x: -4, y: -4, z: -4 };
    rocket.maxs = { x: 4, y: 4, z: 4 };
    rocket.angles = vectorToAngles(dir);

    // Use rocket model
    rocket.modelindex = sys.modelIndex('models/objects/rocket/tris.md2');

    rocket.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) {
            return;
        }

        if (other && other.takedamage) {
            T_Damage(
                other as any,
                self as any,
                self.owner as any,
                self.velocity,
                self.origin,
                plane ? plane.normal : ZERO_VEC3,
                damage,
                0,
                DamageFlags.NONE,
                DamageMod.ROCKET,
                sys.timeSeconds,
                sys.multicast.bind(sys),
                { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }
            );
        }

        const entities = sys.findByRadius(self.origin, 120);
        T_RadiusDamage(entities as any[], self as any, self.owner as any, radiusDamage, self.owner as any, 120, DamageFlags.NONE, DamageMod.R_SPLASH, sys.timeSeconds, { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }, sys.multicast.bind(sys));

        sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.ROCKET_EXPLOSION, self.origin);
        sys.free(self);
    };

    rocket.think = (self: Entity, context: EntitySystem) => guidedRocketThink(self, context);
    sys.scheduleThink(rocket, sys.timeSeconds + 0.1);

    sys.finalizeSpawn(rocket);
}

export function createGrenade(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, timer: number = 2.5) {
    const grenade = sys.spawn();
    grenade.classname = 'grenade';
    grenade.owner = owner;
    grenade.origin = { ...start };
    grenade.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    grenade.movetype = MoveType.Bounce;
    grenade.clipmask = 0x10020002;
    grenade.solid = Solid.BoundingBox;
    grenade.modelindex = sys.modelIndex('models/objects/grenade/tris.md2');

    // Add mins/maxs for physics
    grenade.mins = { x: -4, y: -4, z: -4 };
    grenade.maxs = { x: 4, y: 4, z: 4 };

    // Rerelease: p_weapon.cpp:1083 - random spin
    grenade.avelocity = { x: 300, y: 300, z: 300 };

    const explode = (self: Entity) => {
        const entities = sys.findByRadius(self.origin, 120);
        T_RadiusDamage(entities as any[], self as any, self.owner as any, damage, self.owner as any, 120, DamageFlags.NONE, DamageMod.GRENADE, sys.timeSeconds, { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }, sys.multicast.bind(sys));

        // Explosion effect
        sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.GRENADE_EXPLOSION, self.origin);

        sys.free(self);
    };

    grenade.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) {
            return;
        }

        // Explode immediately if hitting a damageable entity (monster/player)
        if (other && other.takedamage) {
            // Deal direct damage part handled by radius usually?
            // Quake 2: grenade touches -> Grenade_Explode -> T_RadiusDamage
            // But if it hits a monster directly, it stops and explodes.
            explode(self);
            return;
        }

        // Rerelease: p_weapon.cpp:1071 - Bounce sound
        if (!self.groundentity) {
             sys.sound(self, 0, 'weapons/grenlb1b.wav', 1, 1, 0);
        }

        // Grenades bounce on walls
        // Physics engine handles bounce if movetype is BOUNCE.
    };
    grenade.think = (self: Entity) => {
        explode(self);
    };

    sys.scheduleThink(grenade, sys.timeSeconds + timer);
    sys.finalizeSpawn(grenade);
}

/**
 * fire_blaster (rerelease g_weapon.cpp): a "bolt" (the laser model, glowing, humming lasfly.wav)
 * that flies straight and dies on its first touch or after two seconds. A point-sized box, as
 * G_Spawn leaves it. If the line from the shooter to the muzzle is blocked, it touches there and
 * then. The blue blaster (xatrix fire_blueblaster) keeps its skin and blue impact.
 */
export function createBlasterBolt(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, mod: DamageMod, effect?: number): Entity {
    const bolt = sys.spawn();
    bolt.svflags = ServerFlags.Projectile;
    bolt.origin = { ...start };
    bolt.old_origin = { ...start };
    bolt.angles = vectorToAngles(dir);
    bolt.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    bolt.movetype = MoveType.FlyMissile;
    bolt.clipmask = MASK_PROJECTILE;
    bolt.flags |= EntityFlags.Dodge;
    bolt.solid = Solid.BoundingBox;
    bolt.effects |= effect ?? (mod === DamageMod.HYPERBLASTER ? EntityEffects.HyperBlaster : mod === DamageMod.BLUEBLASTER ? 0 : EntityEffects.Blaster);
    bolt.modelindex = sys.modelIndex('models/objects/laser/tris.md2');
    if (mod === DamageMod.BLUEBLASTER) bolt.skin = 1;
    bolt.sound = sys.soundIndex('misc/lasfly.wav');
    bolt.owner = owner;
    bolt.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) return;
        if (surf && surf.flags & SURF_SKY) {
            sys.free(self);
            return;
        }
        // PMM - crash prevention
        if (self.owner?.client) PlayerNoise(self.owner, self.origin, PNOISE_IMPACT, sys);
        if (other?.takedamage) {
            T_Damage(
                other as any,
                self as any,
                self.owner as any,
                self.velocity,
                self.origin,
                plane ? plane.normal : ZERO_VEC3,
                self.dmg,
                1,
                DamageFlags.ENERGY,
                self.style as DamageMod,
                sys.timeSeconds,
                sys.multicast.bind(sys),
                { hooks: sys.scriptHooks, sys }
            );
        } else {
            const impact = self.style !== DamageMod.BLUEBLASTER ? TempEntity.BLASTER : TempEntity.BLUEHYPERBLASTER;
            sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, impact, self.origin, plane ? plane.normal : ZERO_VEC3);
        }
        sys.free(self);
    };
    bolt.think = (self: Entity) => sys.free(self);
    sys.scheduleThink(bolt, sys.timeSeconds + 2);
    bolt.dmg = damage;
    bolt.classname = 'bolt';
    bolt.style = mod;
    sys.finalizeSpawn(bolt);

    const tr = sys.trace(owner.origin, null, null, bolt.origin, bolt, bolt.clipmask);
    if (tr.fraction < 1) {
        // a start inside a solid has no plane (C's trace_t holds a zero normal there)
        const n = tr.plane?.normal ?? ZERO_VEC3;
        bolt.origin = { x: tr.endpos.x + n.x, y: tr.endpos.y + n.y, z: tr.endpos.z + n.z };
        bolt.touch(bolt, tr.ent as Entity | null, tr.plane, tr.surfaceFlags ? { name: '', flags: tr.surfaceFlags, value: 0 } : null, false);
    }
    return bolt;
}

export function createIonRipper(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number) {
    const ion = sys.spawn();
    ion.classname = 'ionripper';
    ion.owner = owner;
    ion.origin = { ...start };
    ion.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    ion.movetype = MoveType.WallBounce;
    ion.solid = Solid.BoundingBox;
    ion.modelindex = sys.modelIndex('models/objects/boomrang/tris.md2');

    // Set up collision box (same as rocket/blaster size usually?)
    // C++ source doesn't explicitly set mins/maxs for ionripper in fire_ionripper snippet,
    // but G_Spawn clears them. Defaults are often 0.
    // However, for reliable physics, a small box is good.
    ion.mins = { x: -2, y: -2, z: -2 };
    ion.maxs = { x: 2, y: 2, z: 2 };

    // Effects
    // ion.effects |= EF_IONRIPPER? No such flag in standard Q2.
    // Likely handled by model or renderfx.
    // m_soldier.cpp uses EF_IONRIPPER. This might be a rogue/xatrix specific flag.
    // We'll skip setting unknown flags and rely on model.

    ion.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) {
            return;
        }

        // C++: if (other->takedamage) T_Damage... G_FreeEdict...
        if (other && other.takedamage) {
             T_Damage(
                other as any,
                self as any,
                self.owner as any,
                self.velocity,
                self.origin,
                plane ? plane.normal : ZERO_VEC3,
                damage,
                1,
                DamageFlags.ENERGY,
                DamageMod.RIPPER,
                sys.timeSeconds,
                sys.multicast.bind(sys),
                { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }
            );
            sys.free(self);
            return;
        }

        // Hit wall
        // Increment bounce count
        self.count = (self.count || 0) + 1;

        if (self.count > 5) {
             // Too many bounces, fizzle out
             sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.WELDING_SPARKS, self.origin, ZERO_VEC3, 0xe4);
             sys.free(self);
             return;
        }

        // Play bounce sound
        // "weapons/ripphit.wav"
        sys.sound(self, 0, 'weapons/ripphit.wav', 1, 1, 0);

        // Wall effect (sparks)
        if (plane) {
            sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.WELDING_SPARKS, self.origin, plane.normal, 0xe4);
        }
    };

    ion.think = (self: Entity) => {
        // C++: ionripper_sparks (TE_WELDING_SPARKS)
        sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.WELDING_SPARKS, self.origin, ZERO_VEC3, 0xe4); // 0xe4 is typical color byte?
        sys.free(self);
    };

    sys.scheduleThink(ion, sys.timeSeconds + 3.0); // 3 seconds lifetime
    sys.finalizeSpawn(ion);
}

export function createBlueBlaster(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number) {
    createBlasterBolt(sys, owner, start, dir, damage, speed, DamageMod.BLUEBLASTER);
}

/**
 * Helper function to fire a piercing BFG laser that can go through multiple entities.
 * Based on rerelease/g_weapon.cpp:1028-1068 (bfg_laser_pierce_t)
 *
 * @param sys Entity system
 * @param bfg The BFG projectile entity
 * @param target The target entity to fire at
 * @param damage Damage per hit (5 in deathmatch, 10 in single player)
 */
function fireBfgPiercingLaser(sys: EntitySystem, bfg: Entity, target: Entity, damage: number): void {
    const start = { ...bfg.origin };
    const targetCenter: Vec3 = {
        x: (target.absmin.x + target.absmax.x) * 0.5,
        y: (target.absmin.y + target.absmax.y) * 0.5,
        z: (target.absmin.z + target.absmax.z) * 0.5,
    };

    const dir = normalizeVec3(subtractVec3(targetCenter, start));
    const end: Vec3 = {
        x: start.x + dir.x * BFG_LASER_RANGE,
        y: start.y + dir.y * BFG_LASER_RANGE,
        z: start.z + dir.z * BFG_LASER_RANGE,
    };

    // Piercing laser - continues through multiple entities
    // Based on pierce_trace in rerelease/g_weapon.cpp:88-111
    const MAX_PIERCE = 16;
    const pierced: Entity[] = [];
    const piercedSolidities: Solid[] = [];
    let currentStart = { ...start };

    try {
        for (let i = 0; i < MAX_PIERCE; i++) {
            const tr = sys.trace(currentStart, null, null, end, bfg,
                CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_DEADMONSTER
            );

            // Nothing hit, we're done
            if (!tr.ent || tr.fraction >= 1.0) {
                break;
            }

            // Damage the entity if it can take damage
            // Based on rerelease/g_weapon.cpp:1046-1048
            if (tr.ent.takedamage && tr.ent !== bfg.owner) {
                T_Damage(
                    tr.ent as any,
                    bfg as any,
                    bfg.owner as any,
                    dir,
                    tr.endpos,
                    ZERO_VEC3,
                    damage,
                    1, // kick
                    DamageFlags.ENERGY,
                    DamageMod.BFG_LASER,
                    sys.timeSeconds,
                    sys.multicast.bind(sys),
                    { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }
                );
            }

            // Stop if we hit something that's not a monster/player/client
            // Based on rerelease/g_weapon.cpp:1050-1061
            if (!(tr.ent.svflags & ServerFlags.Monster) &&
                !(tr.ent.client) &&
                tr.ent.classname !== 'misc_explobox') {
                // Laser sparks effect for wall hits (would need TE_LASER_SPARKS if available)
                break;
            }

            // Mark entity as pierced by temporarily making it non-solid
            pierced.push(tr.ent);
            piercedSolidities.push(tr.ent.solid);
            tr.ent.solid = Solid.Not;

            // Continue from hit point
            currentStart = { ...tr.endpos };
        }

        // Visual laser effect
        // Based on rerelease/g_weapon.cpp:1130-1134
        const finalTrace = sys.trace(start, null, null, end, bfg, CONTENTS_SOLID);
        sys.multicast(bfg.origin, MulticastType.Phs, ServerCommand.temp_entity,
            TempEntity.BFG_LASER, start, finalTrace.endpos);
    } finally {
        // Always restore solidities, even if an error occurred
        for (let i = 0; i < pierced.length; i++) {
            pierced[i].solid = piercedSolidities[i];
        }
    }
}

/**
 * BFG think function - fires lasers during flight every 100ms
 * Based on rerelease/g_weapon.cpp:1070-1138 (bfg_think)
 */
function bfgThink(self: Entity, sys: EntitySystem): void {
    // Determine damage based on deathmatch mode
    // In deathmatch: 5 damage, single player: 10 damage
    // Based on rerelease/g_weapon.cpp:1080-1083
    const dmg = sys.deathmatch ? 5 : 10;

    // Find all entities within 256 units
    // Based on rerelease/g_weapon.cpp:1088
    const nearbyEntities = sys.findByRadius(self.origin, BFG_LASER_RADIUS);

    for (const ent of nearbyEntities) {
        // Skip self and owner
        // Based on rerelease/g_weapon.cpp:1090-1094
        if (ent === self || ent === self.owner) {
            continue;
        }

        // Skip entities that can't take damage
        // Based on rerelease/g_weapon.cpp:1096-1097
        if (!ent.takedamage) {
            continue;
        }

        // Only target monsters, players, exploboxes
        // Based on rerelease/g_weapon.cpp:1099-1101
        if (!(ent.svflags & ServerFlags.Monster) &&
            !ent.client &&
            ent.classname !== 'misc_explobox') {
            continue;
        }

        // Calculate entity center point
        // Based on rerelease/g_weapon.cpp:1108
        const point: Vec3 = {
            x: (ent.absmin.x + ent.absmax.x) * 0.5,
            y: (ent.absmin.y + ent.absmax.y) * 0.5,
            z: (ent.absmin.z + ent.absmax.z) * 0.5,
        };

        // Check line of sight from BFG to entity center
        // Don't fire laser if blocked by world
        // Based on rerelease/g_weapon.cpp:1116-1120
        const sightTrace = sys.trace(self.origin, null, null, point, null, MASK_SOLID);
        if (sightTrace.fraction < 1.0 && sightTrace.ent !== ent) {
            continue; // Blocked by world
        }

        // Fire piercing laser at this entity
        // Based on rerelease/g_weapon.cpp:1122-1128
        fireBfgPiercingLaser(sys, self, ent, dmg);
    }

    // Reschedule think for 100ms later (10 Hz)
    // Based on rerelease/g_weapon.cpp:1137
    sys.scheduleThink(self, sys.timeSeconds + 0.1);
}

/**
 * BFG explosion think function - fires lasers over multiple frames
 * Based on rerelease/g_weapon.cpp:933-987 (bfg_explode)
 */
function bfgExplode(self: Entity, sys: EntitySystem): void {
    // Initialize frame counter if not set
    if (self.frame === undefined || self.frame < 0) {
        self.frame = 0;
    }

    // On first frame, do the BFG effect damage
    // Based on rerelease/g_weapon.cpp:942-981
    if (self.frame === 0) {
        const entities = sys.findByRadius(self.origin, self.dmg_radius || 100);

        for (const ent of entities) {
            if (!ent.takedamage) continue;
            if (ent === self.owner) continue;

            // Check if we can damage this entity
            // Based on rerelease/g_weapon.cpp:952-963
            if (!(ent.svflags & ServerFlags.Monster) &&
                !ent.client &&
                ent.classname !== 'misc_explobox') {
                continue;
            }

            const centroid: Vec3 = {
                x: (ent.absmin.x + ent.absmax.x) * 0.5,
                y: (ent.absmin.y + ent.absmax.y) * 0.5,
                z: (ent.absmin.z + ent.absmax.z) * 0.5,
            };

            const delta = subtractVec3(self.origin, centroid);
            const dist = lengthVec3(delta);
            const dmgRadius = self.dmg_radius || 100;
            const points = (self.radius_dmg || 200) * (1.0 - Math.sqrt(dist / dmgRadius));

            if (points > 0) {
                T_Damage(
                    ent as any,
                    self as any,
                    self.owner as any,
                    self.velocity,
                    centroid,
                    ZERO_VEC3,
                    Math.floor(points),
                    0,
                    DamageFlags.ENERGY,
                    DamageMod.BFG_EFFECT,
                    sys.timeSeconds,
                    sys.multicast.bind(sys),
                    { hooks: sys.scriptHooks, sys }
                );

                // Visual BFG zap effect (would need TE_BFG_ZAP if available)
            }
        }
    }

    // Continue explosion over 5 frames
    // Based on rerelease/g_weapon.cpp:983-986
    self.frame++;
    if (self.frame >= 5) {
        sys.free(self);
        return;
    }

    // Schedule next frame at 10 Hz (100ms)
    sys.scheduleThink(self, sys.timeSeconds + 0.1);
}

export function createBfgBall(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, damageRadius: number) {
    const bfgBall = sys.spawn();
    bfgBall.classname = 'bfg blast';
    bfgBall.owner = owner;
    bfgBall.origin = { ...start };
    bfgBall.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    bfgBall.movetype = MoveType.FlyMissile;
    bfgBall.clipmask = 0x10020002; // MASK_PROJECTILE
    bfgBall.solid = Solid.BoundingBox;
    bfgBall.modelindex = sys.modelIndex('sprites/s_bfg1.sp2');
    bfgBall.svflags = ServerFlags.Projectile;

    // Store damage values for explosion
    bfgBall.radius_dmg = damage;
    bfgBall.dmg_radius = damageRadius;

    bfgBall.mins = { x: -10, y: -10, z: -10 };
    bfgBall.maxs = { x: 10, y: 10, z: 10 };

    // Touch handler for when BFG hits something
    // Based on rerelease/g_weapon.cpp:989-1025 (bfg_touch)
    bfgBall.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) {
            return;
        }

        // Core explosion - prevents firing into wall/floor
        // Based on rerelease/g_weapon.cpp:1003-1006
        if (other && other.takedamage) {
            T_Damage(
                other as any,
                self as any,
                self.owner as any,
                self.velocity,
                self.origin,
                plane ? plane.normal : ZERO_VEC3,
                200,
                0,
                DamageFlags.ENERGY,
                DamageMod.BFG_BLAST,
                sys.timeSeconds,
                sys.multicast.bind(sys),
                { hooks: sys.scriptHooks, sys }
            );
        }

        // Radius damage from initial impact
        const entities = sys.findByRadius(self.origin, 100);
        T_RadiusDamage(entities as any[], self as any, self.owner as any, 200, other as any, 100,
            DamageFlags.ENERGY, DamageMod.BFG_BLAST, sys.timeSeconds, { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }, sys.multicast.bind(sys));

        // Big explosion effect
        // Based on rerelease/g_weapon.cpp:1021-1024
        sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity,
            TempEntity.BFG_BIGEXPLOSION, self.origin);

        // Change to explosion sprite and set up multi-frame explosion
        // Based on rerelease/g_weapon.cpp:1009-1019
        self.solid = Solid.Not;
        self.touch = undefined;
        self.velocity = ZERO_VEC3;
        self.modelindex = sys.modelIndex('sprites/s_bfg3.sp2');
        self.frame = 0;
        self.enemy = other;

        // Start multi-frame explosion with laser effects
        self.think = (self: Entity, context: EntitySystem) => bfgExplode(self, context);
        sys.scheduleThink(self, sys.timeSeconds + 0.1);
    };

    // Set up in-flight laser think function
    // Based on rerelease/g_weapon.cpp:1166-1167
    bfgBall.think = (self: Entity, context: EntitySystem) => bfgThink(self, context);

    // Start thinking immediately (FRAME_TIME_S)
    // Based on rerelease/g_weapon.cpp:1167
    sys.scheduleThink(bfgBall, sys.timeSeconds + 0.016); // ~1 frame

    sys.finalizeSpawn(bfgBall);
}

export function createPhalanxBall(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, radiusDamage: number, speed: number) {
    const ball = sys.spawn();
    ball.classname = 'phalanx_ball';
    ball.owner = owner;
    ball.origin = { ...start };
    ball.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    ball.movetype = MoveType.FlyMissile;
    ball.solid = Solid.BoundingBox;
    ball.modelindex = sys.modelIndex('models/objects/phalanx/tris.md2'); // Assume model exists

    ball.mins = { x: -2, y: -2, z: -2 };
    ball.maxs = { x: 2, y: 2, z: 2 };

    ball.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) {
            return;
        }

        // Direct damage
        if (other && other.takedamage) {
            T_Damage(
                other as any,
                self as any,
                self.owner as any,
                self.velocity,
                self.origin,
                plane ? plane.normal : ZERO_VEC3,
                damage,
                1,
                DamageFlags.ENERGY,
                DamageMod.PHALANX,
                sys.timeSeconds,
                sys.multicast.bind(sys),
                { hooks: sys.scriptHooks, sys }
            );
        }

        // Radius damage
        const entities = sys.findByRadius(self.origin, 120);
        T_RadiusDamage(entities as any[], self as any, self.owner as any, radiusDamage, self.owner as any, 120, DamageFlags.ENERGY, DamageMod.PHALANX, sys.timeSeconds, { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }, sys.multicast.bind(sys));

        // Explosion effect
        // Using TE_PLASMA_EXPLOSION or similar
        sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.PLASMA_EXPLOSION, self.origin);

        sys.free(self);
    };

    sys.finalizeSpawn(ball);
}

// Heat-Seeking Missile Think
function heatThink(self: Entity, sys: EntitySystem): void {
    const start = { ...self.origin };
    const forward = normalizeVec3(self.velocity);

    // Find targets in radius
    const radius = 1024;
    const candidates = sys.findByRadius(start, radius);

    let best: Entity | null = null;
    let bestDist = radius;
    let bestDot = 0.5; // Requires at least 45 degrees? Rerelease says "dot < olddot" where olddot init 1?

    // C++ logic:
    // while ((target = findradius...))
    // if owner==target continue
    // if !target->client continue (only clients?)
    // if health <= 0 continue
    // if !visible continue
    // dot check...

    for (const ent of candidates) {
        if (ent === self.owner) continue;
        if (!ent.client) continue; // Only track players?
        if (ent.health <= 0) continue;

        // Visibility check
        const tr = sys.trace(self.origin, ent.origin, ZERO_VEC3, ZERO_VEC3, self, MASK_SOLID);
        if (tr.fraction < 1.0 && tr.ent !== ent) continue;

        const delta = subtractVec3(ent.origin, self.origin);
        const dist = lengthVec3(delta);
        const dir = normalizeVec3(delta);
        const dot = dir.x * forward.x + dir.y * forward.y + dir.z * forward.z;

        if (dot > bestDot) {
            bestDot = dot;
            best = ent;
        }
    }

    if (best) {
        // Adjust velocity towards target
        // self->accel stores turn_fraction
        const accel = self.accel || 0.1;
        const speed = self.speed || 300;

        const targetDir = normalizeVec3(subtractVec3(best.origin, self.origin));

        // Interpolate direction
        // slerp or simple lerp for now
        const newDir = {
            x: forward.x + (targetDir.x - forward.x) * accel,
            y: forward.y + (targetDir.y - forward.y) * accel,
            z: forward.z + (targetDir.z - forward.z) * accel
        };
        const normalizedNewDir = normalizeVec3(newDir);

        self.velocity = {
            x: normalizedNewDir.x * speed,
            y: normalizedNewDir.y * speed,
            z: normalizedNewDir.z * speed
        };
        self.angles = vectorToAngles(normalizedNewDir);

        if (self.enemy !== best) {
            sys.sound(self, 0, 'weapons/railgr1a.wav', 1, 0.25, 0);
            self.enemy = best;
        }
    } else {
        self.enemy = null;
    }

    sys.scheduleThink(self, sys.timeSeconds + 0.1);
}

export function createHeatSeekingMissile(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, flashtype: number, turn_fraction: number) {
    const heat = sys.spawn();
    heat.classname = 'heat_seeking_missile';
    heat.owner = owner;
    heat.origin = { ...start };
    heat.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    heat.movetype = MoveType.FlyMissile;
    heat.solid = Solid.BoundingBox;
    heat.modelindex = sys.modelIndex('models/objects/rocket/tris.md2');
    heat.mins = { x: -4, y: -4, z: -4 };
    heat.maxs = { x: 4, y: 4, z: 4 };

    heat.speed = speed;
    heat.accel = turn_fraction;

    // Standard rocket damage + radius
    heat.radius_dmg = damage; // Usually same as direct?
    heat.dmg_radius = 120;

    heat.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) return;

        if (other && other.takedamage) {
            T_Damage(other as any, self as any, self.owner as any, self.velocity, self.origin, plane ? plane.normal : ZERO_VEC3, damage, 0, DamageFlags.NONE, DamageMod.ROCKET, sys.timeSeconds, sys.multicast.bind(sys), { hooks: sys.scriptHooks, sys });
        }

        const entities = sys.findByRadius(self.origin, 120);
        T_RadiusDamage(entities as any[], self as any, self.owner as any, damage, self.owner as any, 120, DamageFlags.NONE, DamageMod.R_SPLASH, sys.timeSeconds, { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }, sys.multicast.bind(sys));

        sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.ROCKET_EXPLOSION, self.origin);
        sys.free(self);
    };

    heat.think = (ent, ctx) => heatThink(ent, sys); // Capture sys
    sys.scheduleThink(heat, sys.timeSeconds + 0.1);

    sys.finalizeSpawn(heat);
}

// Rogue ETF Rifle Flechette
export function createFlechette(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number) {
    const flechette = sys.spawn();
    flechette.classname = 'flechette';
    flechette.owner = owner;
    flechette.origin = { ...start };
    flechette.velocity = { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
    flechette.movetype = MoveType.FlyMissile;
    flechette.solid = Solid.BoundingBox;
    flechette.modelindex = sys.modelIndex('models/objects/projectile/tris.md2'); // Reuse standard projectile or find correct one

    // In Rogue, flechettes are small
    flechette.mins = { x: -2, y: -2, z: -2 };
    flechette.maxs = { x: 2, y: 2, z: 2 };

    // Set angle to direction
    flechette.angles = vectorToAngles(dir);

    flechette.touch = (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => {
        if (other === self.owner) {
            return;
        }

        if (other && other.takedamage) {
            T_Damage(
                other as any,
                self as any,
                self.owner as any,
                self.velocity,
                self.origin,
                plane ? plane.normal : ZERO_VEC3,
                damage,
                1,
                DamageFlags.NONE,
                DamageMod.ETF_RIFLE, // Assuming this exists or falls under UNKNOWN
                sys.timeSeconds,
                sys.multicast ? sys.multicast.bind(sys) : undefined,
                { checkFriendlyFire: sys.coop, noFriendlyFire: !sys.friendlyFire, hooks: sys.scriptHooks, sys }
            );

            // Freeze Logic
            // Source: g_rogue_weapon.c (fire_etf_rifle/projectile_touch)
            // If hits monster, apply freeze
            if (other.monsterinfo) {
                // Freeze duration: 3.0 seconds from now
                // sys.timeSeconds is 0 in some tests if not properly initialized,
                // but usually it's derived from game time.
                // Using max to ensure non-NaN and > 0 if timeSeconds is valid.
                const time = sys.timeSeconds || 0;
                other.monsterinfo.freeze_time = time + 3.0;
            }

            sys.free(self);
            return;
        }

        // Wall impact
        if (plane) {
            // Use TE_SPARKS or similar
            sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SPARKS, self.origin, plane.normal);
        }

        sys.free(self);
    };

    sys.finalizeSpawn(flechette);
}

export * from './projectiles/prox.js';
export * from './projectiles/trap.js';

/** EF_GRENADE_LIGHT, bit 37 of the rerelease's 64-bit effects_t: added, as 32-bit `|` cannot reach it. */
export const EF_GRENADE_LIGHT = 2 ** 37;

const SPAWNFLAG_GRENADE_HAND = 1;
const SPAWNFLAG_GRENADE_HELD = 2;

/** Grenade_Explode (g_weapon.cpp): the full damage to what it touched, the splash, the explosion and the edict freed. */
export function Grenade_Explode(ent: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  if (ent.owner?.client) PlayerNoise(ent.owner, ent.origin, PNOISE_IMPACT, sys);

  if (ent.enemy) {
    const e = ent.enemy;
    const v = fsub(ent.origin, fadd(e.origin, fscale(fadd(e.mins, e.maxs), 0.5)));
    const points = f(ent.dmg - f(0.5 * flength(v)));
    const dir = fsub(e.origin, ent.origin);
    const mod = ent.spawnflags & SPAWNFLAG_GRENADE_HAND ? DamageMod.HANDGRENADE : DamageMod.GRENADE;
    const p = Math.trunc(points);
    T_Damage(e as any, ent as any, ent.owner as any, dir, ent.origin, ZERO_VEC3, p, p, DamageFlags.RADIUS, mod, sys.timeSeconds,
      sys.multicast.bind(sys), undefined, sys);
  }

  const mod = ent.spawnflags & SPAWNFLAG_GRENADE_HELD ? DamageMod.HELD_GRENADE
    : ent.spawnflags & SPAWNFLAG_GRENADE_HAND ? DamageMod.HG_SPLASH : DamageMod.G_SPLASH;
  radiusDamage(ent, ent.owner, ent.dmg, ent.enemy, ent.dmg_radius, DamageFlags.NONE, mod, sys);

  const origin = fadd(ent.origin, fscale(ent.velocity, -0.02));
  const te = ent.waterlevel
    ? (ent.groundentity ? TempEntity.GRENADE_EXPLOSION_WATER : TempEntity.ROCKET_EXPLOSION_WATER)
    : (ent.groundentity ? TempEntity.GRENADE_EXPLOSION : TempEntity.ROCKET_EXPLOSION);
  sys.multicast(ent.origin, MulticastType.Phs, ServerCommand.temp_entity, te, origin);
  sys.free(ent);
}

/** Grenade_Touch: bounce off what cannot be hurt (with its sound), explode on what can. */
function Grenade_Touch(ent: Entity, other: Entity | null, _plane?: CollisionPlane | null, surf?: CollisionSurface | null): void {
  const sys = touchSystem(ent);
  if (other === ent.owner) return;
  if (surf && surf.flags & SURF_SKY) {
    sys.free(ent);
    return;
  }
  if (!other?.takedamage) {
    if (ent.spawnflags & SPAWNFLAG_GRENADE_HAND) {
      sys.sound(ent, 2, sys.rng.frandom() > 0.5 ? 'weapons/hgrenb1a.wav' : 'weapons/hgrenb2a.wav', 1, 1, 0);
    } else {
      sys.sound(ent, 2, 'weapons/grenlb1b.wav', 1, 1, 0);
    }
    return;
  }
  ent.enemy = other;
  Grenade_Explode(ent, sys);
}

/** The system a touch runs in: projectiles keep it, as the C's globals do. */
const systems = new WeakMap<Entity, EntitySystem>();
const touchSystem = (ent: Entity): EntitySystem => systems.get(ent)!;

/**
 * fire_grenade (g_weapon.cpp): a bouncing grenade thrown along aimdir, nudged right and up; a
 * monster's spins and explodes after `timer`, a player's (grenade4) turns to face its flight.
 */
export function fire_grenade(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, speed: number, timer: number, damage_radius: number, right_adjust: number,
  up_adjust: number, monster: boolean, sys: EntitySystem,
): Entity {
  const f = Math.fround;
  const { right, up } = angleVectors(vectorToAngles(aimdir));
  const grenade = sys.spawn();
  systems.set(grenade, sys);
  grenade.origin = { ...start };
  grenade.velocity = fscale(aimdir, speed);
  if (up_adjust) {
    const gravityAdjustment = f(sys.levelGravity / 800);
    grenade.velocity = fadd(grenade.velocity, fscale(fscale(up, up_adjust), gravityAdjustment));
  }
  if (right_adjust) grenade.velocity = fadd(grenade.velocity, fscale(right, right_adjust));
  grenade.movetype = MoveType.Bounce;
  grenade.clipmask = MASK_PROJECTILE;
  grenade.solid = Solid.BoundingBox;
  grenade.svflags |= ServerFlags.Projectile;
  grenade.flags |= EntityFlags.Dodge; // FL_TRAP is bit 32, past the port's 32-bit flags; nothing in the demo maps reads it
  grenade.effects |= EntityEffects.Grenade;
  grenade.speed = speed;
  if (monster) {
    grenade.avelocity = { x: f(sys.rng.crandom() * 360), y: f(sys.rng.crandom() * 360), z: f(sys.rng.crandom() * 360) };
    grenade.modelindex = sys.modelIndex('models/objects/grenade/tris.md2');
    grenade.think = (e: Entity) => Grenade_Explode(e, sys);
    sys.scheduleThink(grenade, Math.round((sys.timeSeconds + timer) * 1000) / 1000);
    grenade.effects += EF_GRENADE_LIGHT;
  } else {
    grenade.modelindex = sys.modelIndex('models/objects/grenade4/tris.md2');
    grenade.angles = vectorToAngles(grenade.velocity);
    grenade.timestamp = Math.round((sys.timeSeconds + timer) * 1000) / 1000;
    grenade.think = (e: Entity) => {
      if (sys.timeSeconds >= e.timestamp) {
        Grenade_Explode(e, sys);
        return;
      }
      sys.scheduleThink(e, Math.round((sys.timeSeconds + sys.frameTimeSeconds) * 1000) / 1000);
    };
    sys.scheduleThink(grenade, Math.round((sys.timeSeconds + sys.frameTimeSeconds) * 1000) / 1000);
    grenade.renderfx |= 1; // RF_MINLIGHT
  }
  grenade.owner = self;
  grenade.touch = Grenade_Touch;
  grenade.dmg = damage;
  grenade.dmg_radius = damage_radius;
  grenade.classname = 'grenade';
  sys.linkentity(grenade);
  return grenade;
}

/** rocket_touch: the hit, or (out of net games) debris off the wall, then the splash and the explosion. */
function rocket_touch(ent: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null): void {
  const sys = touchSystem(ent);
  if (other === ent.owner) return;
  if (surf && surf.flags & SURF_SKY) {
    sys.free(ent);
    return;
  }
  if (ent.owner?.client) PlayerNoise(ent.owner, ent.origin, PNOISE_IMPACT, sys);
  const normal = plane?.normal ?? ZERO_VEC3;
  const origin = fadd(ent.origin, normal);
  if (other?.takedamage) {
    T_Damage(other as any, ent as any, ent.owner as any, ent.velocity, ent.origin, normal, ent.dmg, 0, DamageFlags.NONE, DamageMod.ROCKET,
      sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  } else if (!sys.deathmatch && !sys.coop) {
    // the host's trace always has a surface: a hit with no flags is one too
    if (!((surf?.flags ?? 0) & (SURF_WARP | SURF_TRANS33 | SURF_TRANS66 | SURF_FLOWING))) {
      ThrowGibs(ent, 2, [{ count: sys.rng.irandom(5), name: 'models/objects/debris2/tris.md2', type: GIB_METALLIC | GIB_DEBRIS }], sys);
    }
  }
  radiusDamage(ent, ent.owner, ent.radius_dmg, other, ent.dmg_radius, DamageFlags.NONE, DamageMod.R_SPLASH, sys);
  sys.multicast(ent.origin, MulticastType.Phs, ServerCommand.temp_entity,
    ent.waterlevel ? TempEntity.ROCKET_EXPLOSION_WATER : TempEntity.ROCKET_EXPLOSION, origin);
  sys.free(ent);
}

/** fire_rocket (g_weapon.cpp): a rocket flying straight at speed, freed if it flies 8000 units without a hit. */
export function fire_rocket(
  self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, damage_radius: number, radius_damage: number, sys: EntitySystem,
): Entity {
  const rocket = sys.spawn();
  systems.set(rocket, sys);
  rocket.origin = { ...start };
  rocket.angles = vectorToAngles(dir);
  rocket.velocity = fscale(dir, speed);
  rocket.movetype = MoveType.FlyMissile;
  rocket.svflags |= ServerFlags.Projectile;
  rocket.flags |= EntityFlags.Dodge;
  rocket.clipmask = MASK_PROJECTILE;
  rocket.solid = Solid.BoundingBox;
  rocket.effects |= EntityEffects.Rocket;
  rocket.modelindex = sys.modelIndex('models/objects/rocket/tris.md2');
  rocket.owner = self;
  rocket.touch = rocket_touch;
  // gtime_t::from_sec(8000.f / speed): whole milliseconds
  sys.scheduleThink(rocket, Math.round((sys.timeSeconds + Math.trunc(Math.fround(Math.fround(8000 / speed) * 1000)) / 1000) * 1000) / 1000);
  rocket.think = (e: Entity) => sys.free(e);
  rocket.dmg = damage;
  rocket.radius_dmg = radius_damage;
  rocket.dmg_radius = damage_radius;
  rocket.sound = sys.soundIndex('weapons/rockfly.wav');
  rocket.classname = 'rocket';
  sys.linkentity(rocket);
  return rocket;
}

// =================================================================
// Quake II - Projectile Entities
// =================================================================

import { Entity, MoveType, Solid, ServerFlags, CollisionSurface, EntityEffects, EntityFlags } from './entity.js';
import { PlayerNoise, PNOISE_IMPACT } from '../ai/noise.js';
import { EntitySystem } from './system.js';
import { T_Damage, T_RadiusDamage } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { ZERO_VEC3, lengthVec3, subtractVec3, normalizeVec3, Vec3, CollisionPlane, ServerCommand, TempEntity, CONTENTS_SOLID, CONTENTS_MONSTER, CONTENTS_PLAYER, CONTENTS_DEADMONSTER, MASK_SHOT, MASK_SOLID, MASK_PROJECTILE, SURF_SKY, SURF_WARP, SURF_TRANS33, SURF_TRANS66, SURF_FLOWING, vectorToAngles, angleVectors } from '@quake2ts/shared';
import { infront } from '../ai/g_ai.js';
import { MulticastType } from '../imports.js';
import { T_RadiusDamage as radiusDamage } from '../combat/radius.js';
import { fadd, flength, fnormalized, fscale, fsub, fvectoangles, fAngleVectors, vectoangles321 } from '../fvec.js';
import { fire_bfg } from './bfg.js';
import { GIB_DEBRIS, GIB_METALLIC, ThrowDebris321, ThrowGibs } from './monsters/support.js';


/** 3.21 g_weapon.c check_dodge: trace ahead for client-fired projectiles and alert a facing monster. */
export function check_dodge321(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, speed: number): void {
    if (sys.ruleset !== 'v321' || !owner.client) return;
    if (sys.skill === 0 && sys.rng.frandom() > 0.25) return;
    const end = { x: start.x + 8192 * dir.x, y: start.y + 8192 * dir.y, z: start.z + 8192 * dir.z };
    const tr = sys.trace(start, null, null, end, owner, MASK_SHOT);
    const ent = tr.ent as Entity | null;
    if (ent && (ent.svflags & ServerFlags.Monster) && ent.health > 0 && ent.monsterinfo.dodge && infront(ent, owner, sys.aiSenses)) {
        const dx = tr.endpos.x - start.x;
        const dy = tr.endpos.y - start.y;
        const dz = tr.endpos.z - start.z;
        const eta = (Math.hypot(dx, dy, dz) - ent.maxs.x) / speed;
        ent.monsterinfo.dodge(ent, owner, eta, tr, false);
    }
}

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
    proj.angles = fvectoangles(dir);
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

    const { forward: targetDir } = fAngleVectors(angles);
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

    self.angles = fvectoangles(normalizedNewDir);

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
    rocket.angles = fvectoangles(dir);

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
    const f = Math.fround;
    const isV321 = sys.ruleset === 'v321';
    if (isV321) dir = fnormalized(dir);
    const bolt = sys.spawn();
    bolt.svflags = isV321 ? ServerFlags.DeadMonster : ServerFlags.Projectile;
    bolt.origin = { ...start };
    bolt.old_origin = { ...start };
    bolt.angles = isV321 ? vectoangles321(dir) : fvectoangles(dir);
    bolt.velocity = fscale(dir, speed);
    bolt.movetype = MoveType.FlyMissile;
    bolt.clipmask = isV321 ? MASK_SHOT : MASK_PROJECTILE;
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
    check_dodge321(sys, owner, bolt.origin, dir, speed);

    const tr = sys.trace(owner.origin, null, null, bolt.origin, bolt, bolt.clipmask);
    if (tr.fraction < 1 && sys.ruleset === 'v321') {
        // 3.21 fire_blaster: pulled back 10 along the shot, and touched with no plane or surface
        bolt.origin = { x: f(bolt.origin.x + f(-10 * dir.x)), y: f(bolt.origin.y + f(-10 * dir.y)), z: f(bolt.origin.z + f(-10 * dir.z)) };
        bolt.touch(bolt, tr.ent as Entity | null, null, null, false);
    } else if (tr.fraction < 1) {
        // a start inside a solid has no plane (C's trace_t holds a zero normal there)
        const n = tr.plane?.normal ?? ZERO_VEC3;
        bolt.origin = { x: tr.endpos.x + n.x, y: tr.endpos.y + n.y, z: tr.endpos.z + n.z };
        bolt.touch(bolt, tr.ent as Entity | null, tr.plane, tr.surfaceFlags ? { name: '', flags: tr.surfaceFlags, value: 0 } : null, false);
    }
    return bolt;
}

function blaster2_touch(sys: EntitySystem, self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null): void {
    if (other === self.owner) return;
    if (surf && surf.flags & SURF_SKY) {
        sys.free(self);
        return;
    }
    const owner = self.owner;
    if (owner?.client) PlayerNoise(owner, self.origin, PNOISE_IMPACT, sys);
    const normal = plane ? plane.normal : ZERO_VEC3;
    const splash = (ignore: Entity | null) => {
        if (self.dmg >= 5) radiusDamage(self, owner, self.dmg * 2, ignore, self.dmg_radius, DamageFlags.ENERGY, DamageMod.UNKNOWN, sys);
    };
    if (other?.takedamage) {
        // the only time players will be firing blaster2 bolts will be from the defender sphere
        const mod = owner?.client ? DamageMod.DEFENDER_SPHERE : DamageMod.BLASTER2;
        const damagestat = owner?.takedamage;
        if (owner) owner.takedamage = false;
        splash(other);
        T_Damage(other as any, self as any, owner as any, self.velocity, self.origin, normal, self.dmg, 1, DamageFlags.ENERGY, mod, sys.timeSeconds, sys.multicast.bind(sys), { hooks: sys.scriptHooks, sys }, sys);
        if (owner) owner.takedamage = damagestat!;
    } else {
        // PMM - yeowch this will get expensive
        splash(owner);
        sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BLASTER2, self.origin, normal);
    }
    sys.free(self);
}

/** fire_blaster2 (rogue/g_rogue_newweap.cpp): the green bolt. */
export function fire_blaster2(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, effect: number): Entity {
    const bolt = sys.spawn();
    bolt.origin = { ...start };
    bolt.old_origin = { ...start };
    bolt.angles = fvectoangles(dir);
    bolt.velocity = fscale(dir, speed);
    bolt.svflags |= ServerFlags.Projectile;
    bolt.movetype = MoveType.FlyMissile;
    bolt.clipmask = MASK_PROJECTILE;
    bolt.flags |= EntityFlags.Dodge;
    bolt.solid = Solid.BoundingBox;
    bolt.effects |= effect;
    if (effect) bolt.effects |= EntityEffects.Tracker;
    bolt.dmg_radius = 128;
    bolt.modelindex = sys.modelIndex('models/objects/laser/tris.md2');
    bolt.skin = 2;
    bolt.scale = 2.5;
    bolt.touch = (self, other, plane, surf) => blaster2_touch(sys, self, other, plane, surf);
    bolt.owner = owner;
    bolt.think = (self: Entity) => sys.free(self);
    sys.scheduleThink(bolt, sys.timeSeconds + 2);
    bolt.dmg = damage;
    bolt.classname = 'bolt';
    sys.finalizeSpawn(bolt);

    const tr = sys.trace(owner.origin, null, null, bolt.origin, bolt, bolt.clipmask);
    if (tr.fraction < 1) {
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

/** fire_bfg's argument order, kept for the monsters. */
export function createBfgBall(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, damageRadius: number) {
    return fire_bfg(owner, start, dir, damage, speed, damageRadius, sys);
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
        self.angles = fvectoangles(normalizedNewDir);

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
    flechette.angles = fvectoangles(dir);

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

/** LerpAngle: the shorter way round from a2 to a1, in floats. */
function lerpAngle(a2: number, a1: number, frac: number): number {
  const f = Math.fround;
  if (f(a1 - a2) > 180) a1 = f(a1 - 360);
  if (f(a1 - a2) < -180) a1 = f(a1 + 360);
  return f(a2 + f(frac * f(a1 - a2)));
}

/** Grenade4_Think: a player's grenade turns to face its flight, pitching less as it slows and rolling as it goes. */
function Grenade4_Think(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  if (sys.timeSeconds >= self.timestamp) {
    Grenade_Explode(self, sys);
    return;
  }
  const v = self.velocity;
  if (v.x || v.y || v.z) {
    const p = self.angles.x;
    const z = self.angles.z;
    const lengthSquared = f(f(f(v.x * v.x) + f(v.y * v.y)) + f(v.z * v.z));
    const speedFrac = Math.min(Math.max(f(lengthSquared / f(self.speed * self.speed)), 0), 1);
    const a = fvectoangles(v);
    self.angles = { x: lerpAngle(p, a.x, speedFrac), y: a.y, z: f(z + f(f(f(sys.frameTimeSeconds) * 360) * speedFrac)) };
  }
  sys.scheduleThink(self, Math.round((sys.timeSeconds + sys.frameTimeSeconds) * 1000) / 1000);
}

/** The system a touch runs in: projectiles keep it, as the C's globals do. */
const systems = new WeakMap<Entity, EntitySystem>();
const touchSystem = (ent: Entity): EntitySystem => systems.get(ent)!;

/**
 * 3.21 fire_grenade's two VectorMA calls (200 + crandom() * 10.0, then crandom() * 10.0, drawn in that order).
 */
function classicGrenadeVelocity(velocity: Vec3, right: Vec3, up: Vec3, sys: EntitySystem): Vec3 {
  const f = Math.fround;
  // VectorMA takes a float scale: 200 + crandom() * 10.0 is a double that is narrowed on the call
  const upScale = f(200 + sys.rng.crandom() * 10.0);
  const v = { x: f(velocity.x + f(upScale * up.x)), y: f(velocity.y + f(upScale * up.y)), z: f(velocity.z + f(upScale * up.z)) };
  const rightScale = f(sys.rng.crandom() * 10.0);
  return { x: f(v.x + f(rightScale * right.x)), y: f(v.y + f(rightScale * right.y)), z: f(v.z + f(rightScale * right.z)) };
}

/** fire_grenade (3.21 g_weapon.c): the grenade launcher's grenade, which explodes on its think `timer` after it was fired. */
export function fire_grenade321(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, speed: number, timer: number, damage_radius: number, sys: EntitySystem,
): Entity {
  const f = Math.fround;
  const { right, up } = fAngleVectors(vectoangles321(aimdir));
  const grenade = sys.spawn();
  systems.set(grenade, sys);
  grenade.origin = { ...start };
  grenade.velocity = { x: f(aimdir.x * speed), y: f(aimdir.y * speed), z: f(aimdir.z * speed) };
  grenade.velocity = classicGrenadeVelocity(grenade.velocity, right, up, sys);
  grenade.avelocity = { x: 300, y: 300, z: 300 };
  grenade.movetype = MoveType.Bounce;
  grenade.clipmask = MASK_PROJECTILE;
  grenade.solid = Solid.BoundingBox;
  if (sys.ruleset !== 'v321') grenade.svflags |= ServerFlags.Projectile;
  grenade.effects |= EntityEffects.Grenade;
  grenade.modelindex = sys.modelIndex('models/objects/grenade/tris.md2');
  grenade.owner = self;
  grenade.touch = Grenade_Touch;
  grenade.think = (e: Entity) => Grenade_Explode(e, sys);
  sys.scheduleThink(grenade, Math.round((sys.timeSeconds + timer) * 1000) / 1000);
  grenade.dmg = damage;
  grenade.dmg_radius = damage_radius;
  grenade.classname = 'grenade';
  sys.linkentity(grenade);
  return grenade;
}

/**
 * fire_grenade (g_weapon.cpp): a bouncing grenade thrown along aimdir, nudged right and up; a
 * monster's spins and explodes after `timer`, a player's (grenade4) turns to face its flight.
 */
export function fire_grenade(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, speed: number, timer: number, damage_radius: number, right_adjust: number,
  up_adjust: number, monster: boolean, sys: EntitySystem,
): Entity {
  const f = Math.fround;
  const { right, up } = fAngleVectors(fvectoangles(aimdir));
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
  if (sys.ruleset !== 'v321') grenade.svflags |= ServerFlags.Projectile;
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
    grenade.angles = fvectoangles(grenade.velocity);
    grenade.timestamp = Math.round((sys.timeSeconds + timer) * 1000) / 1000;
    grenade.think = (e: Entity) => Grenade4_Think(e, sys);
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

/**
 * fire_grenade2 (g_weapon.cpp): a hand grenade, lobbed up a little and spinning, exploding after
 * `timer` (straight away when the timer has run out in the hand, `held`).
 */
export function fire_grenade2(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, speed: number, timer: number, damage_radius: number, held: boolean, sys: EntitySystem,
): Entity {
  const f = Math.fround;
  const classic = sys.ruleset === 'v321';
  const { right, up } = fAngleVectors(classic ? vectoangles321(aimdir) : fvectoangles(aimdir));
  const grenade = sys.spawn();
  systems.set(grenade, sys);
  grenade.origin = { ...start };
  grenade.velocity = fscale(aimdir, speed);
  if (sys.ruleset === 'v321') grenade.velocity = classicGrenadeVelocity(grenade.velocity, right, up, sys);
  else {
    const gravityAdjustment = f(sys.levelGravity / 800);
    grenade.velocity = fadd(grenade.velocity, fscale(fscale(up, f(200 + f(sys.rng.crandom() * 10))), gravityAdjustment));
    grenade.velocity = fadd(grenade.velocity, fscale(right, f(sys.rng.crandom() * 10)));
  }
  grenade.avelocity = classic ? { x: 300, y: 300, z: 300 } : { x: f(sys.rng.crandom() * 360), y: f(sys.rng.crandom() * 360), z: f(sys.rng.crandom() * 360) };
  grenade.movetype = MoveType.Bounce;
  grenade.clipmask = MASK_PROJECTILE;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) grenade.clipmask &= ~CONTENTS_PLAYER;
  grenade.solid = Solid.BoundingBox;
  if (sys.ruleset !== 'v321') grenade.svflags |= ServerFlags.Projectile;
  grenade.flags |= EntityFlags.Dodge; // FL_TRAP is bit 32, past the port's 32-bit flags
  grenade.effects |= EntityEffects.Grenade;
  grenade.modelindex = sys.modelIndex(classic ? 'models/objects/grenade2/tris.md2' : 'models/objects/grenade3/tris.md2');
  grenade.owner = self;
  grenade.touch = Grenade_Touch;
  grenade.think = (e: Entity) => Grenade_Explode(e, sys);
  sys.scheduleThink(grenade, Math.round((sys.timeSeconds + timer) * 1000) / 1000);
  grenade.dmg = damage;
  grenade.dmg_radius = damage_radius;
  grenade.classname = 'hand_grenade';
  grenade.spawnflags = SPAWNFLAG_GRENADE_HAND;
  if (held) grenade.spawnflags |= SPAWNFLAG_GRENADE_HELD;
  grenade.sound = sys.soundIndex('weapons/hgrenc1b.wav');

  if (Math.round(timer * 1000) <= 0) Grenade_Explode(grenade, sys);
  else {
    sys.sound(self, 1, 'weapons/hgrent1a.wav', 1, 1, 0);
    sys.linkentity(grenade);
  }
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
  const origin = sys.ruleset === 'v321' ? fadd(ent.origin, fscale(ent.velocity, -0.02)) : fadd(ent.origin, normal);
  if (other?.takedamage) {
    T_Damage(other as any, ent as any, ent.owner as any, ent.velocity, ent.origin, normal, ent.dmg, 0, DamageFlags.NONE, DamageMod.ROCKET,
      sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  } else if (!sys.deathmatch && !sys.coop) {
    // the host's trace always has a surface: a hit with no flags is one too
    if (!((surf?.flags ?? 0) & (SURF_WARP | SURF_TRANS33 | SURF_TRANS66 | SURF_FLOWING))) {
      if (sys.ruleset === 'v321') {
        for (let n = sys.rng.irandom(5); n > 0; n--) ThrowDebris321(ent, 'models/objects/debris2/tris.md2', 2, ent.origin, sys);
      } else {
        ThrowGibs(ent, 2, [{ count: sys.rng.irandom(5), name: 'models/objects/debris2/tris.md2', type: GIB_METALLIC | GIB_DEBRIS }], sys);
      }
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
  rocket.angles = fvectoangles(dir);
  rocket.velocity = fscale(dir, speed);
  rocket.movetype = MoveType.FlyMissile;
  if (sys.ruleset !== 'v321') rocket.svflags |= ServerFlags.Projectile;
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
  check_dodge321(sys, self, rocket.origin, dir, speed);
  return rocket;
}

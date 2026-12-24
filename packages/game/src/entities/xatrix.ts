/**
 * The Ion Ripper's and the Phalanx's projectiles, ported from the rerelease g_xatrix_weapon.cpp:
 * fire_ionripper (a boomerang that bounces off walls for three seconds, hurting what it meets and
 * ending in a spray of welding sparks) and fire_plasma (a photon that explodes in a radius). Both
 * are spawned inside the first trace, so a shot at a wall touches at once.
 */
import { fvectoangles } from '../fvec.js';
import {
  CONTENTS_PLAYER,
  MASK_PROJECTILE,
  SURF_SKY,
  ServerCommand,
  TempEntity,
  vectorToAngles,
  type CollisionPlane,
  type Vec3,
} from '@quake2ts/shared';
import { PlayerNoise, PNOISE_IMPACT } from '../ai/noise.js';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { T_RadiusDamage } from '../combat/radius.js';
import { MulticastType } from '../imports.js';
import { Entity, MoveType, ServerFlags, Solid, type CollisionSurface } from './entity.js';
import { EntityEffects, EntityFlags } from './enums.js';
import type { EntitySystem } from './system.js';
import { bound } from '../save/saveable.js';

const f = Math.fround;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const at = (now: number, t: number) => Math.round((now + t) * 1000) / 1000;

/** ionripper_sparks: the welding sparks where it timed out. */
function ionripper_sparks(self: Entity, sys: EntitySystem): void {
  sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.WELDING_SPARKS, 0, self.origin, ZERO, sys.rng.irandomRange(0xe4, 0xe8));
  sys.free(self);
}

/** ionripper_touch: it hurts what it hits and goes; a wall only bounces it (MOVETYPE_WALLBOUNCE). */
function ionripper_touch(self: Entity, other: Entity | null, plane: CollisionPlane | null | undefined, surf: CollisionSurface | null | undefined, sys: EntitySystem): void {
  if (other === self.owner) return;
  if (surf && surf.flags & SURF_SKY) {
    sys.free(self);
    return;
  }
  if (self.owner?.client) PlayerNoise(self.owner, self.origin, PNOISE_IMPACT, sys);
  if (other?.takedamage) {
    T_Damage(other as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, self.velocity, self.origin,
      plane?.normal ?? ZERO, self.dmg, 1, DamageFlags.ENERGY, DamageMod.RIPPER, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  } else {
    return;
  }
  sys.free(self);
}

/** fire_ionripper (g_xatrix_weapon.cpp). */
export function fire_ionripper(self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, effect: number, sys: EntitySystem): Entity {
  const ion = sys.spawn();
  ion.origin = { ...start };
  ion.old_origin = { ...start };
  ion.angles = fvectoangles(dir);
  ion.velocity = { x: f(dir.x * speed), y: f(dir.y * speed), z: f(dir.z * speed) };
  ion.movetype = MoveType.WallBounce;
  ion.clipmask = MASK_PROJECTILE;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) ion.clipmask &= ~CONTENTS_PLAYER;
  ion.solid = Solid.BoundingBox;
  ion.effects |= effect;
  ion.svflags |= ServerFlags.Projectile;
  ion.flags |= EntityFlags.Dodge;
  ion.renderfx |= 8; // RF_FULLBRIGHT
  ion.modelindex = sys.modelIndex('models/objects/boomrang/tris.md2');
  ion.sound = sys.soundIndex('misc/lasfly.wav');
  ion.owner = self;
  ion.touch = fire_ionripper_touch(sys);
  ion.think = fire_ionripper_think(sys);
  sys.scheduleThink(ion, at(sys.timeSeconds, 3));
  ion.dmg = damage;
  ion.dmg_radius = 100;
  sys.linkentity(ion);

  const tr = sys.trace(self.origin, null, null, ion.origin, ion, ion.clipmask);
  if (tr.fraction < 1) {
    const n = tr.plane?.normal ?? ZERO;
    ion.origin = { x: f(tr.endpos.x + n.x), y: f(tr.endpos.y + n.y), z: f(tr.endpos.z + n.z) };
    ion.touch!(ion, (tr.ent as Entity | null) ?? null, tr.plane ?? null, tr.surfaceFlags ? { name: '', flags: tr.surfaceFlags, value: 0 } : null);
  }
  return ion;
}

/** plasma_touch: the direct hit, then the radius, then the explosion drawn a frame back. */
function plasma_touch(ent: Entity, other: Entity | null, plane: CollisionPlane | null | undefined, surf: CollisionSurface | null | undefined, sys: EntitySystem): void {
  if (other === ent.owner) return;
  if (surf && surf.flags & SURF_SKY) {
    sys.free(ent);
    return;
  }
  if (ent.owner?.client) PlayerNoise(ent.owner, ent.origin, PNOISE_IMPACT, sys);

  // calculate position for the explosion entity
  const origin = { x: f(ent.origin.x + f(ent.velocity.x * -0.02)), y: f(ent.origin.y + f(ent.velocity.y * -0.02)), z: f(ent.origin.z + f(ent.velocity.z * -0.02)) };

  if (other?.takedamage) {
    T_Damage(other as unknown as Damageable, ent as unknown as Damageable, ent.owner as unknown as Damageable, ent.velocity, ent.origin,
      plane?.normal ?? ZERO, ent.dmg, 0, DamageFlags.ENERGY, DamageMod.PHALANX, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  }
  T_RadiusDamage(ent, ent.owner, ent.radius_dmg, other, ent.dmg_radius, DamageFlags.ENERGY, DamageMod.PHALANX, sys);

  sys.multicast(ent.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.PLASMA_EXPLOSION, origin);
  sys.free(ent);
}

/** fire_plasma (g_xatrix_weapon.cpp). */
export function fire_plasma(self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, damage_radius: number, radius_damage: number, sys: EntitySystem): Entity {
  const plasma = sys.spawn();
  plasma.origin = { ...start };
  plasma.movedir = { ...dir };
  plasma.angles = fvectoangles(dir);
  plasma.velocity = { x: f(dir.x * speed), y: f(dir.y * speed), z: f(dir.z * speed) };
  plasma.movetype = MoveType.FlyMissile;
  plasma.clipmask = MASK_PROJECTILE;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) plasma.clipmask &= ~CONTENTS_PLAYER;
  plasma.solid = Solid.BoundingBox;
  plasma.svflags |= ServerFlags.Projectile;
  plasma.flags |= EntityFlags.Dodge;
  plasma.owner = self;
  plasma.touch = fire_plasma_touch(sys);
  plasma.think = fire_plasma_think(sys);
  // gtime_t::from_sec(8000.f / speed): whole milliseconds
  sys.scheduleThink(plasma, at(sys.timeSeconds, Math.trunc(f(f(8000 / speed) * 1000)) / 1000));
  plasma.dmg = damage;
  plasma.radius_dmg = radius_damage;
  plasma.dmg_radius = damage_radius;
  plasma.sound = sys.soundIndex('weapons/rockfly.wav');
  plasma.modelindex = sys.modelIndex('sprites/s_photon.sp2');
  plasma.effects |= EntityEffects.Plasma | EntityEffects.AnimAllFast;
  sys.linkentity(plasma);
  return plasma;
}

// Callbacks entities hold, named so a save can restore them.
const fire_ionripper_touch = bound('entities/xatrix:fire_ionripper_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other, plane, surf) => ionripper_touch(e, other, plane, surf, sys));
const fire_ionripper_think = bound('entities/xatrix:fire_ionripper_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => ionripper_sparks(e, sys));
const fire_plasma_touch = bound('entities/xatrix:fire_plasma_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other, plane, surf) => plasma_touch(e, other, plane, surf, sys));
const fire_plasma_think = bound('entities/xatrix:fire_plasma_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => sys.free(e));

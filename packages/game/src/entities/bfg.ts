/**
 * The BFG10K's ball, ported from the rerelease g_weapon.cpp: fire_bfg, bfg_think (a laser to every
 * monster within 256 units that the world does not hide, hurting all it pierces), bfg_touch (the
 * 200-point core blast and the big explosion) and bfg_explode (the effect: radius damage falling off
 * with the square root of the distance to everything the ball and its owner can see, each with a
 * zap). Every think also spawns a short cosmetic lightning beam (bfg_spawn_laser).
 *
 * The CTF team check (CheckTeamDamage) is not ported: there are no teams outside CTF.
 */
import { fvectoangles } from '../fvec.js';
import { check_dodge321 } from './projectiles.js';
import {
  CONTENTS_DEADMONSTER,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_SOLID,
  MASK_OPAQUE,
  MASK_SHOT,
  MASK_PROJECTILE,
  MASK_SOLID,
  RenderFx,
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
import { PierceArgs, pierce_trace } from '../combat/lead.js';
import { CanDamage, T_RadiusDamage, findradius } from '../combat/radius.js';
import { MulticastType } from '../imports.js';
import { Entity, MoveType, ServerFlags, Solid, type CollisionSurface } from './entity.js';
import { EntityEffects, EntityFlags } from './enums.js';
import type { EntitySystem } from './system.js';
import { bound } from '../save/saveable.js';

const f = Math.fround;
const PIf = f(Math.PI);
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
/** RF_BEAM_LIGHTNING in the rerelease is RF_BEAM | RF_GLOW. */
const RF_BEAM_LIGHTNING = RenderFx.Beam | RenderFx.Glow;
/** MODELINDEX_WORLD: a beam needs a non-zero model. */
const MODELINDEX_WORLD = 1;
/** gtime_t: whole milliseconds. */
const at = (now: number, seconds: number) => Math.round((now + seconds) * 1000) / 1000;


/** Whether the BFG goes for it: a monster, a damageable thing (the tesla), a client or a barrel. */
const isBfgTarget = (ent: Entity) =>
  !!(ent.svflags & ServerFlags.Monster) || !!(ent.flags & EntityFlags.Damageable) || !!ent.client || ent.classname === 'misc_explobox';

/** bfg_laser_pos: a random point `dist` away in any direction. */
function bfg_laser_pos(p: Vec3, dist: number, sys: EntitySystem): Vec3 {
  const theta = f(sys.rng.frandomMax(f(2 * PIf)));
  const phi = f(Math.acos(sys.rng.crandom()));
  const sp = f(Math.sin(phi));
  const d = { x: f(sp * f(Math.cos(theta))), y: f(sp * f(Math.sin(theta))), z: f(Math.cos(phi)) };
  return { x: f(p.x + f(d.x * dist)), y: f(p.y + f(d.y * dist)), z: f(p.z + f(d.z * dist)) };
}

/** bfg_laser_update: the beam follows the ball for 300 ms. */
function bfg_laser_update(self: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds > self.timestamp || !self.owner?.inUse) {
    sys.free(self);
    return;
  }
  self.origin = { ...self.owner.origin };
  sys.scheduleThink(self, at(sys.timeSeconds, 0.001));
  sys.linkentity(self);
}

/** bfg_spawn_laser: a lightning beam from the ball to a wall within 256 units, if one is there. */
function bfg_spawn_laser(self: Entity, sys: EntitySystem): void {
  const end = bfg_laser_pos(self.origin, 256, sys);
  const tr = sys.trace(self.origin, null, null, end, self, MASK_OPAQUE);
  if (tr.fraction === 1) return;
  const laser = sys.spawn();
  laser.frame = 3;
  laser.renderfx = RF_BEAM_LIGHTNING;
  laser.movetype = MoveType.None;
  laser.solid = Solid.Not;
  laser.modelindex = MODELINDEX_WORLD;
  laser.origin = { ...self.origin };
  laser.old_origin = { ...tr.endpos };
  laser.skin = 0xd0d0d0d0 | 0;
  laser.think = bfg_spawn_laser_think(sys);
  sys.scheduleThink(laser, at(sys.timeSeconds, 0.001));
  laser.timestamp = at(sys.timeSeconds, 0.3);
  laser.owner = self;
  sys.linkentity(laser);
}

/** bfg_explode: five frames of the big sprite; on the first, the BFG effect. */
function bfg_explode(self: Entity, sys: EntitySystem): void {
  const classic = sys.ruleset === 'v321';
  // 3.21 has no lightning beams to the ball's targets and no filter on what the effect hurts
  if (!classic) bfg_spawn_laser(self, sys);

  if (self.frame === 0) {
    // the BFG effect
    for (const ent of findradius(self.origin, self.dmg_radius, sys)) {
      if (!ent.takedamage) continue;
      if (ent === self.owner) continue;
      if (!CanDamage(ent, self, sys)) continue;
      if (!self.owner || !CanDamage(ent, self.owner, sys)) continue;
      // ROGUE - make tesla hurt by bfg
      if (!classic && !isBfgTarget(ent)) continue;

      const centroid = {
        x: f(ent.origin.x + f(f(ent.mins.x + ent.maxs.x) * 0.5)),
        y: f(ent.origin.y + f(f(ent.mins.y + ent.maxs.y) * 0.5)),
        z: f(ent.origin.z + f(f(ent.mins.z + ent.maxs.z) * 0.5)),
      };
      const v = { x: f(self.origin.x - centroid.x), y: f(self.origin.y - centroid.y), z: f(self.origin.z - centroid.z) };
      const dist = f(Math.sqrt(f(f(f(v.x * v.x) + f(v.y * v.y)) + f(v.z * v.z))));
      const points = f(self.radius_dmg * f(1 - f(Math.sqrt(f(dist / self.dmg_radius)))));

      if (classic) {
        // 3.21 bfg_explode: the sprite at the target's origin, damage at its origin
        sys.multicast(ent.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BFG_EXPLOSION, ent.origin);
        T_Damage(ent as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, self.velocity, ent.origin, ZERO,
          Math.trunc(points), 0, DamageFlags.ENERGY, DamageMod.BFG_EFFECT, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
        continue;
      }
      T_Damage(ent as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, self.velocity, centroid, ZERO,
        Math.trunc(points), 0, DamageFlags.ENERGY, DamageMod.BFG_EFFECT, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);

      // Paril: draw BFG lightning laser to enemies
      sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BFG_ZAP, self.origin, centroid);
    }
  }

  sys.scheduleThink(self, at(sys.timeSeconds, 0.1));
  self.frame++;
  if (self.frame === 5) self.think = bfg_explode_think(sys);
}

/** bfg_touch: the core blast on what it hit, 200 radius damage, then the explosion sprite. */
function bfg_touch(self: Entity, other: Entity | null, plane: CollisionPlane | null | undefined, surf: CollisionSurface | null | undefined, sys: EntitySystem): void {
  if (other === self.owner) return;
  if (surf && surf.flags & SURF_SKY) {
    sys.free(self);
    return;
  }
  if (self.owner?.client) PlayerNoise(self.owner, self.origin, PNOISE_IMPACT, sys);

  // core explosion - prevents firing it into the wall/floor
  const dflags = sys.ruleset === 'v321' ? 0 : DamageFlags.ENERGY; // 3.21 passes no flags
  if (other?.takedamage) {
    T_Damage(other as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, self.velocity, self.origin,
      plane?.normal ?? ZERO, 200, 0, dflags, DamageMod.BFG_BLAST, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  }
  T_RadiusDamage(self, self.owner, 200, other, 100, dflags, DamageMod.BFG_BLAST, sys);

  sys.sound(self, 2, 'weapons/bfg__x1b.wav', 1, 1, 0);
  self.solid = Solid.Not;
  self.touch = undefined;
  const back = f(-1 * sys.frameTimeSeconds);
  self.origin = { x: f(self.origin.x + f(self.velocity.x * back)), y: f(self.origin.y + f(self.velocity.y * back)), z: f(self.origin.z + f(self.velocity.z * back)) };
  self.velocity = { ...ZERO };
  self.modelindex = sys.modelIndex('sprites/s_bfg3.sp2');
  self.frame = 0;
  self.sound = 0;
  self.effects &= ~EntityEffects.AnimAllFast;
  self.think = bfg_touch_think(sys);
  sys.scheduleThink(self, at(sys.timeSeconds, 0.1));
  self.enemy = other;

  sys.multicast(self.origin, sys.ruleset === 'v321' ? MulticastType.Pvs : MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BFG_BIGEXPLOSION, self.origin);
}

/** bfg_laser_pierce_t: a laser hurts all it goes through until something that is not a monster or client. */
class BfgLaserPierce extends PierceArgs {
  constructor(sys: EntitySystem, readonly self: Entity, readonly dir: Vec3, readonly damage: number) {
    super(sys);
  }

  hit(): boolean {
    const { tr, self, sys } = this;
    const ent = tr.ent!;
    // hurt it if we can
    if (ent.takedamage && !(ent.flags & EntityFlags.ImmuneLaser) && ent !== self.owner) {
      T_Damage(ent as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, this.dir, tr.endpos, ZERO,
        this.damage, 1, DamageFlags.ENERGY, DamageMod.BFG_LASER, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
    }
    // if we hit something that's not a monster or player we're done
    if (!(ent.svflags & ServerFlags.Monster) && !(ent.flags & EntityFlags.Damageable) && !ent.client) {
      sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.LASER_SPARKS, 4, tr.endpos, tr.plane?.normal ?? ZERO, self.skin & 0xff);
      return false;
    }
    return this.mark(ent);
  }
}

/** 3.21 bfg_think: a laser through everything on the way to each monster, client or barrel within 256 units, stopping at the first thing that is neither. */
function bfg_think321(self: Entity, dmg: number, sys: EntitySystem): void {
  for (const ent of findradius(self.origin, 256, sys)) {
    if (ent === self) continue;
    if (ent === self.owner) continue;
    if (!ent.takedamage) continue;
    if (!(ent.svflags & ServerFlags.Monster) && !ent.client && ent.classname !== 'misc_explobox') continue;

    const point = {
      x: f(ent.absmin.x + f(f(ent.size.x) * 0.5)),
      y: f(ent.absmin.y + f(f(ent.size.y) * 0.5)),
      z: f(ent.absmin.z + f(f(ent.size.z) * 0.5)),
    };
    let dir = { x: f(point.x - self.origin.x), y: f(point.y - self.origin.y), z: f(point.z - self.origin.z) };
    const len = f(Math.sqrt(f(f(f(dir.x * dir.x) + f(dir.y * dir.y)) + f(dir.z * dir.z))));
    if (len) {
      const inv = f(1 / len);
      dir = { x: f(dir.x * inv), y: f(dir.y * inv), z: f(dir.z * inv) };
    }
    let ignore: Entity | null = self;
    let start = { ...self.origin };
    const end = { x: f(start.x + f(dir.x * 2048)), y: f(start.y + f(dir.y * 2048)), z: f(start.z + f(dir.z * 2048)) };
    let tr;
    for (;;) {
      tr = sys.trace(start, null, null, end, ignore, CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_DEADMONSTER);
      const hit = tr.ent;
      if (!hit) break;
      if (hit.takedamage && !(hit.flags & EntityFlags.ImmuneLaser) && hit !== self.owner) {
        T_Damage(hit as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, dir, tr.endpos, ZERO,
          dmg, 1, DamageFlags.ENERGY, DamageMod.BFG_LASER, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
      }
      if (!(hit.svflags & ServerFlags.Monster) && !hit.client) {
        sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.LASER_SPARKS, 4, tr.endpos, tr.plane?.normal ?? ZERO, self.skin & 0xff);
        break;
      }
      ignore = hit;
      start = { ...tr.endpos };
    }
    sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BFG_LASER, self.origin, tr.endpos);
  }
  sys.scheduleThink(self, at(sys.timeSeconds, 0.1));
}

/** bfg_think: in flight, a laser to each target within 256 units that the world does not hide. */
function bfg_think(self: Entity, sys: EntitySystem): void {
  const dmg = sys.deathmatch ? 5 : 10;
  if (sys.ruleset === 'v321') return bfg_think321(self, dmg, sys);

  bfg_spawn_laser(self, sys);

  for (const ent of findradius(self.origin, 256, sys)) {
    if (ent === self) continue;
    if (ent === self.owner) continue;
    if (!ent.takedamage) continue;
    // ROGUE - make tesla hurt by bfg
    if (!isBfgTarget(ent)) continue;

    const point = {
      x: f(f(ent.absmin.x + ent.absmax.x) * 0.5),
      y: f(f(ent.absmin.y + ent.absmax.y) * 0.5),
      z: f(f(ent.absmin.z + ent.absmax.z) * 0.5),
    };
    let dir = { x: f(point.x - self.origin.x), y: f(point.y - self.origin.y), z: f(point.z - self.origin.z) };
    const len = f(Math.sqrt(f(f(f(dir.x * dir.x) + f(dir.y * dir.y)) + f(dir.z * dir.z))));
    if (len) {
      const inv = f(1 / len);
      dir = { x: f(dir.x * inv), y: f(dir.y * inv), z: f(dir.z * inv) };
    }
    const start = { ...self.origin };
    const end = { x: f(start.x + f(dir.x * 2048)), y: f(start.y + f(dir.y * 2048)), z: f(start.z + f(dir.z * 2048)) };

    // [Paril-KEX] don't fire a laser if we're blocked by the world
    const tr = sys.trace(start, null, null, point, null, MASK_SOLID);
    if (tr.fraction < 1) continue;

    const args = new BfgLaserPierce(sys, self, dir, dmg);
    try {
      pierce_trace(start, end, self, args, CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_DEADMONSTER, sys);
    } finally {
      args.restore();
    }

    // the beam is drawn to the world trace's end (the target's middle), as in the C
    sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BFG_LASER, self.origin, tr.endpos);
  }

  sys.scheduleThink(self, at(sys.timeSeconds, 0.1));
}

/** fire_bfg (g_weapon.cpp): the ball, flying at `speed`, lasering what is near until it hits something. */
export function fire_bfg(self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, damage_radius: number, sys: EntitySystem): Entity {
  const bfg = sys.spawn();
  bfg.origin = { ...start };
  bfg.angles = fvectoangles(dir);
  bfg.velocity = { x: f(dir.x * speed), y: f(dir.y * speed), z: f(dir.z * speed) };
  bfg.movetype = MoveType.FlyMissile;
  bfg.clipmask = sys.ruleset === 'v321' ? MASK_SHOT : MASK_PROJECTILE;
  if (sys.ruleset !== 'v321') bfg.svflags = ServerFlags.Projectile;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) bfg.clipmask &= ~CONTENTS_PLAYER;
  bfg.solid = Solid.BoundingBox;
  bfg.effects |= EntityEffects.Bfg | EntityEffects.AnimAllFast;
  bfg.modelindex = sys.modelIndex('sprites/s_bfg1.sp2');
  bfg.owner = self;
  bfg.touch = bfg_touch_for(sys);
  bfg.radius_dmg = damage;
  bfg.dmg_radius = damage_radius;
  bfg.classname = 'bfg blast';
  bfg.sound = sys.soundIndex('weapons/bfg__l1a.wav');
  bfg.think = fire_bfg_think(sys);
  sys.scheduleThink(bfg, at(sys.timeSeconds, sys.frameTimeSeconds));
  bfg.teammaster = bfg;
  bfg.teamchain = null;
  sys.linkentity(bfg);
  check_dodge321(sys, self, bfg.origin, dir, speed);
  return bfg;
}

// Callbacks entities hold, named so a save can restore them.
const bfg_spawn_laser_think = bound('entities/bfg:bfg_spawn_laser_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => bfg_laser_update(e, sys));
const bfg_explode_think = bound('entities/bfg:bfg_explode_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => sys.free(e));
const bfg_touch_think = bound('entities/bfg:bfg_touch_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => bfg_explode(e, sys));
const fire_bfg_think = bound('entities/bfg:fire_bfg_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => bfg_think(e, sys));

const bfg_touch_for = bound('entities/bfg:bfg_touch', (sys: EntitySystem) => (self: Entity, other: Entity | null, plane?: CollisionPlane | null, surf?: CollisionSurface | null) => bfg_touch(self, other, plane, surf, sys));

/**
 * The disruptor's tracker, ported from the rerelease rogue/g_rogue_newweap.cpp: fire_tracker (a
 * ball that homes on the enemy it was fired at, re-aiming ten times a second), tracker_touch
 * (knockback and a pain daemon for the living, four times the damage for a body, all of it at once
 * for anything else), tracker_explode, and tracker_pain_daemon_think (the damage over half a
 * second, gibbing what it kills).
 */
import { fvectoangles } from '../fvec.js';
import { MASK_PROJECTILE, SURF_SKY, ServerCommand, TempEntity, vectorToAngles, CONTENTS_PLAYER, type CollisionPlane, type Vec3 } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { MulticastType } from '../imports.js';
import { Entity, MoveType, ServerFlags, Solid, type CollisionSurface } from './entity.js';
import { EntityEffects, EntityFlags } from './enums.js';
import type { EntitySystem } from './system.js';
import { bound } from '../save/saveable.js';

const f = Math.fround;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const PAIN_NORMAL: Vec3 = { x: 0, y: 0, z: 1 };

const TRACKER_DAMAGE_FLAGS = DamageFlags.NO_POWER_ARMOR | DamageFlags.ENERGY | DamageFlags.NO_KNOCKBACK;
const TRACKER_IMPACT_FLAGS = DamageFlags.NO_POWER_ARMOR | DamageFlags.ENERGY;
/** TRACKER_DAMAGE_TIME: 500 ms. */
const TRACKER_DAMAGE_TIME = 0.5;

/** level.time + t, on the millisecond clock. */
const at = (now: number, t: number) => Math.round((now + t) * 1000) / 1000;

const center = (e: Entity): Vec3 => ({
  x: f(f(e.absmax.x + e.absmin.x) * 0.5),
  y: f(f(e.absmax.y + e.absmin.y) * 0.5),
  z: f(f(e.absmax.z + e.absmin.z) * 0.5),
});

const hurt = (targ: Entity, inflictor: Entity, attacker: Entity | null, dir: Vec3, point: Vec3, normal: Vec3, damage: number, knockback: number,
  dflags: number, sys: EntitySystem) =>
  T_Damage(targ as unknown as Damageable, inflictor as unknown as Damageable, attacker as unknown as Damageable, dir, point, normal, damage, knockback,
    dflags, DamageMod.TRACKER, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);

function tracker_pain_daemon_think(self: Entity, sys: EntitySystem): void {
  if (!self.inUse) return;
  const enemy = self.enemy!;
  if (Math.round((sys.timeSeconds - self.timestamp) * 1000) > TRACKER_DAMAGE_TIME * 1000) {
    if (!enemy.client) enemy.effects &= ~EntityEffects.TrackerTrail;
    sys.free(self);
    return;
  }
  if (enemy.health > 0) {
    const c = center(enemy);
    hurt(enemy, self, self.owner, ZERO, c, PAIN_NORMAL, self.dmg, 0, TRACKER_DAMAGE_FLAGS, sys);
    // if we kill the player, we'll be removed
    if (self.inUse) {
      // if we killed a monster, gib them
      if (enemy.health < 1) {
        const gib = enemy.gib_health ? -enemy.gib_health : 500;
        hurt(enemy, self, self.owner, ZERO, c, PAIN_NORMAL, gib, 0, TRACKER_DAMAGE_FLAGS, sys);
      }
      sys.scheduleThink(self, at(sys.timeSeconds, 0.1));
      if (enemy.client) enemy.client.tracker_pain_time = self.nextthink;
      else enemy.effects |= EntityEffects.TrackerTrail;
    }
  } else {
    if (!enemy.client) enemy.effects &= ~EntityEffects.TrackerTrail;
    sys.free(self);
  }
}

function tracker_pain_daemon_spawn(owner: Entity | null, enemy: Entity | null, damage: number, sys: EntitySystem): void {
  if (!enemy) return;
  const daemon = sys.spawn();
  daemon.classname = 'pain daemon';
  daemon.think = tracker_pain_daemon_spawn_think(sys);
  sys.scheduleThink(daemon, sys.timeSeconds);
  daemon.timestamp = sys.timeSeconds;
  daemon.owner = owner;
  daemon.enemy = enemy;
  daemon.dmg = damage;
}

/** RemoveAttackingPainDaemons (p_client.cpp): the dead are not hurt on. */
export function RemoveAttackingPainDaemons(self: Entity, sys: EntitySystem): void {
  for (const daemon of sys.findByClassname('pain daemon')) if (daemon.enemy === self) sys.free(daemon);
  if (self.client) self.client.tracker_pain_time = 0;
}

function tracker_explode(self: Entity, sys: EntitySystem): void {
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.TRACKER_EXPLOSION, self.origin);
  sys.free(self);
}

function tracker_touch(self: Entity, other: Entity | null, plane: CollisionPlane | null | undefined, surf: CollisionSurface | null | undefined,
  sys: EntitySystem): void {
  if (other === self.owner) return;
  if (surf && surf.flags & SURF_SKY) {
    sys.free(self);
    return;
  }
  // (the C makes an impact noise only `if (self->client)`, which a tracker never is)
  const normal = plane?.normal ?? ZERO;
  if (other?.takedamage) {
    if (other.svflags & ServerFlags.Monster || other.client) {
      if (other.health > 0) {
        // knockback only for living creatures: no damage, just the push
        hurt(other, self, self.owner, self.velocity, self.origin, normal, 0, self.dmg * 3, TRACKER_IMPACT_FLAGS, sys);
        if (!(other.flags & (EntityFlags.Fly | EntityFlags.Swim))) other.velocity = { ...other.velocity, z: f(other.velocity.z + 140) };
        const damagetime = f(f(f(self.dmg) * f(0.1)) / f(TRACKER_DAMAGE_TIME));
        tracker_pain_daemon_spawn(self.owner, other, Math.trunc(damagetime), sys);
      } else {
        // lots of damage (almost autogib) for dead bodies
        hurt(other, self, self.owner, self.velocity, self.origin, normal, self.dmg * 4, self.dmg * 3, TRACKER_IMPACT_FLAGS, sys);
      }
    } else {
      // full damage in one shot for inanimate objects
      hurt(other, self, self.owner, self.velocity, self.origin, normal, self.dmg, self.dmg * 3, TRACKER_IMPACT_FLAGS, sys);
    }
  }
  tracker_explode(self, sys);
}

function tracker_fly(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse || enemy.health < 1) {
    tracker_explode(self, sys);
    return;
  }
  // hunt for the centre of the enemy, or a player's eye
  let dest: Vec3;
  if (enemy.client) dest = { x: enemy.origin.x, y: enemy.origin.y, z: f(enemy.origin.z + enemy.viewheight) };
  else if (!enemy.absmin || !enemy.absmax) dest = { ...enemy.origin };
  else dest = center(enemy);

  let dir = { x: f(dest.x - self.origin.x), y: f(dest.y - self.origin.y), z: f(dest.z - self.origin.z) };
  const len = f(Math.sqrt(f(f(f(dir.x * dir.x) + f(dir.y * dir.y)) + f(dir.z * dir.z))));
  if (len) {
    const inv = f(1 / len);
    dir = { x: f(dir.x * inv), y: f(dir.y * inv), z: f(dir.z * inv) };
  }
  self.angles = fvectoangles(dir);
  self.velocity = { x: f(dir.x * self.speed), y: f(dir.y * self.speed), z: f(dir.z * self.speed) };
  self.monsterinfo.saved_goal = dest;
  sys.scheduleThink(self, at(sys.timeSeconds, 0.1));
}

/** fire_tracker: a disruptor ball from start along dir, homing on enemy when there is one. */
export function fire_tracker(self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, enemy: Entity | null, sys: EntitySystem): Entity {
  const bolt = sys.spawn();
  bolt.origin = { ...start };
  bolt.old_origin = { ...start };
  bolt.angles = fvectoangles(dir);
  bolt.velocity = { x: f(dir.x * speed), y: f(dir.y * speed), z: f(dir.z * speed) };
  bolt.svflags |= ServerFlags.Projectile;
  bolt.movetype = MoveType.FlyMissile;
  bolt.clipmask = MASK_PROJECTILE;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) bolt.clipmask &= ~CONTENTS_PLAYER;
  bolt.solid = Solid.BoundingBox;
  bolt.speed = speed;
  bolt.effects = EntityEffects.Tracker;
  bolt.sound = sys.soundIndex('weapons/disrupt.wav');
  bolt.modelindex = sys.modelIndex('models/proj/disintegrator/tris.md2');
  bolt.touch = fire_tracker_touch(sys);
  bolt.enemy = enemy;
  bolt.owner = self;
  bolt.dmg = damage;
  bolt.classname = 'tracker';
  sys.linkentity(bolt);

  if (enemy) {
    bolt.think = fire_tracker_think(sys);
    sys.scheduleThink(bolt, at(sys.timeSeconds, 0.1));
  } else {
    bolt.think = fire_tracker_think2(sys);
    sys.scheduleThink(bolt, at(sys.timeSeconds, 10));
  }

  const tr = sys.trace(self.origin, null, null, bolt.origin, bolt, bolt.clipmask);
  if (tr.fraction < 1) {
    const n = tr.plane?.normal ?? ZERO;
    bolt.origin = { x: f(tr.endpos.x + n.x), y: f(tr.endpos.y + n.y), z: f(tr.endpos.z + n.z) };
    bolt.touch!(bolt, (tr.ent as Entity | null) ?? null, tr.plane ?? null, tr.surfaceFlags ? { name: '', flags: tr.surfaceFlags, value: 0 } : null);
  }
  return bolt;
}

// Callbacks entities hold, named so a save can restore them.
const tracker_pain_daemon_spawn_think = bound('entities/tracker:tracker_pain_daemon_spawn_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => tracker_pain_daemon_think(e, sys));
const fire_tracker_touch = bound('entities/tracker:fire_tracker_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other, plane, surf) => tracker_touch(e, other, plane, surf, sys));
const fire_tracker_think = bound('entities/tracker:fire_tracker_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => tracker_fly(e, sys));
const fire_tracker_think2 = bound('entities/tracker:fire_tracker_think2', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => sys.free(e));

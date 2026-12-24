/**
 * The Prox Launcher's mine, ported from the rerelease g_rogue_newweap.cpp (fire_prox, prox_land,
 * prox_open, prox_seek, Prox_Field_Touch, prox_die, Prox_Explode). The mine is lobbed like a grenade,
 * sticks to the first wall it lands on, opens (frames 0-9), then seeks for 45 s (less when quad
 * multiplied) and blows when a monster comes within its 96-unit trigger field. The CTF team check
 * (CheckTeamDamage) is not ported: there are no teams outside CTF; FL_TRAP is past the port's
 * 32-bit flags.
 */
import {
  CONTENTS_LAVA,
  CONTENTS_PLAYER,
  CONTENTS_SLIME,
  MASK_PROJECTILE,
  SURF_SKY,
  ServerCommand,
  TempEntity,
  angleVectors,
  vectorToAngles,
  type CollisionPlane,
  type Vec3,
} from '@quake2ts/shared';
import { PlayerNoise, PNOISE_IMPACT } from '../../ai/noise.js';
import { visible } from '../../ai/g_ai.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { findradius, T_RadiusDamage } from '../../combat/radius.js';
import { fadd, fscale, fsub, fvectoangles, fAngleVectors } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { Entity, MoveType, ServerFlags, Solid, type CollisionSurface, EntityEffects } from '../entity.js';
import { EntityFlags } from '../enums.js';
import type { EntitySystem } from '../system.js';
import { bound } from '../../save/saveable.js';

const f = Math.fround;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const CHAN_VOICE = 2;
const CHAN_ITEM = 3;
const ATTN_NORM = 1;
const PROX_TIME_TO_LIVE = 45;
const PROX_TIME_DELAY = 0.5;
const PROX_BOUND_SIZE = 96;
const PROX_DAMAGE_RADIUS = 192;
const PROX_HEALTH = 20;
const PROX_DAMAGE = 90;
const MODELINDEX_WORLD = 1;

const at = (now: number, t: number) => Math.round((now + t) * 1000) / 1000;

/** Prox_Explode: free the field, splash, explosion, free. */
function Prox_Explode(ent: Entity, sys: EntitySystem): void {
  // free the trigger field
  if (ent.teamchain && ent.teamchain.owner === ent) sys.free(ent.teamchain);

  let owner: Entity = ent;
  if (ent.teammaster) {
    owner = ent.teammaster;
    PlayerNoise(owner, ent.origin, PNOISE_IMPACT, sys);
  }

  // play quad sound if appropriate
  if (ent.dmg > PROX_DAMAGE) sys.sound(ent, CHAN_ITEM, 'items/damage3.wav', 1, ATTN_NORM, 0);

  ent.takedamage = false;
  T_RadiusDamage(ent, owner, ent.dmg, ent, PROX_DAMAGE_RADIUS, DamageFlags.NONE, DamageMod.PROX, sys);

  const origin = fadd(ent.origin, fscale(ent.velocity, -0.02));
  sys.multicast(ent.origin, MulticastType.Phs, ServerCommand.temp_entity,
    ent.groundentity ? TempEntity.GRENADE_EXPLOSION : TempEntity.ROCKET_EXPLOSION, origin);
  sys.free(ent);
}

/** `think = Prox_Explode` (the C compares the think pointer to know the mine is set to blow). */
const blowing = new WeakSet<Entity>();
function explodeIn(prox: Entity, delay: number, sys: EntitySystem): void {
  blowing.add(prox);
  prox.think = explodeIn_think(sys);
  sys.scheduleThink(prox, at(sys.timeSeconds, delay));
}

/** prox_die: shot by something else, it blows; set off by another mine it waits a frame. */
function prox_die(self: Entity, inflictor: Entity | null, sys: EntitySystem): void {
  self.takedamage = false;
  if (inflictor?.classname !== 'prox_mine') {
    Prox_Explode(self, sys);
  } else {
    explodeIn(self, sys.frameTimeSeconds, sys);
  }
}

/** Prox_Field_Touch: a monster (or, in deathmatch, a player) walking into the field sets the mine off. */
function Prox_Field_Touch(ent: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other || (!(other.svflags & ServerFlags.Monster) && !other.client)) return;

  // trigger the prox mine if it's still there, and still mine.
  const prox = ent.owner;
  if (!prox) return;

  if (!sys.deathmatch && other.client) return;
  if (other === prox) return; // don't set self off

  if (blowing.has(prox)) return; // we're set to blow!

  if (prox.teamchain === ent) {
    sys.sound(ent, CHAN_VOICE, 'weapons/proxwarn.wav', 1, ATTN_NORM, 0);
    explodeIn(prox, PROX_TIME_DELAY, sys);
    return;
  }

  ent.solid = Solid.Not;
  sys.free(ent);
}

/** prox_seek: wait, animating, until the mine's time is up. */
function prox_seek(ent: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds > ent.wait) {
    Prox_Explode(ent, sys);
  } else {
    ent.frame++;
    if (ent.frame > 13) ent.frame = 9;
    ent.think = prox_seek_think(sys);
    sys.scheduleThink(ent, at(sys.timeSeconds, 0.1));
  }
}

/** prox_open: the opening animation, then a look round for anything already inside the field. */
function prox_open(ent: Entity, sys: EntitySystem): void {
  if (ent.frame === 9) {
    // end of opening animation: the owner may walk through it now
    ent.sound = 0;
    if (sys.deathmatch) ent.owner = null;

    if (ent.teamchain) ent.teamchain.touch = prox_open_touch(sys);
    for (const search of findradius(ent.origin, PROX_DAMAGE_RADIUS + 10, sys)) {
      if (!search.classname) continue; // tag token and other weird shit
      const cn = search.classname;
      if (
        search !== ent &&
        ((((search.svflags & ServerFlags.Monster) || (sys.deathmatch && (search.client || cn === 'prox_mine'))) && search.health > 0) ||
          (sys.deathmatch && (cn.startsWith('info_player_') || cn === 'misc_teleporter_dest' || cn.startsWith('item_flag_')))) &&
        visible(search, ent, sys)
      ) {
        sys.sound(ent, CHAN_VOICE, 'weapons/proxwarn.wav', 1, ATTN_NORM, 0);
        Prox_Explode(ent, sys);
        return;
      }
    }

    switch (Math.trunc(ent.dmg / PROX_DAMAGE)) {
      case 2: ent.wait = at(sys.timeSeconds, 30); break;
      case 4: ent.wait = at(sys.timeSeconds, 15); break;
      case 8: ent.wait = at(sys.timeSeconds, 10); break;
      default: ent.wait = at(sys.timeSeconds, PROX_TIME_TO_LIVE); break;
    }

    ent.think = prox_open_think(sys);
    sys.scheduleThink(ent, at(sys.timeSeconds, 0.2));
  } else {
    if (ent.frame === 0) sys.sound(ent, CHAN_VOICE, 'weapons/proxopen.wav', 1, ATTN_NORM, 0);
    ent.frame++;
    ent.think = prox_open_think2(sys);
    sys.scheduleThink(ent, at(sys.timeSeconds, 0.1));
  }
}

/** prox_land: stick to a wall (or a mover's top), open; explode on anything that can be hurt. */
function prox_land(ent: Entity, other: Entity | null, plane: CollisionPlane | null | undefined, surf: CollisionSurface | null | undefined, sys: EntitySystem): void {
  let movetype = MoveType.None;
  const world = sys.world;
  const o = other ?? world;

  if (surf && surf.flags & SURF_SKY) {
    sys.free(ent);
    return;
  }

  const normal = plane?.normal;
  if (normal) {
    const landPoint = fadd(ent.origin, fscale(normal, -10));
    if (sys.pointcontents(landPoint) & (CONTENTS_SLIME | CONTENTS_LAVA)) {
      Prox_Explode(ent, sys);
      return;
    }
  }

  const PROX_STOP_EPSILON = 0.1;

  if (!normal || (o.svflags & ServerFlags.Monster) || o.client || (o.flags & EntityFlags.Damageable)) {
    if (o !== ent.teammaster) Prox_Explode(ent, sys);
    return;
  } else if (o !== world) {
    // can we stop on this entity?
    const stick_ok = o.movetype === MoveType.Push && normal.z > f(0.7);
    const backoff = f(f(f(ent.velocity.x * normal.x) + f(ent.velocity.y * normal.y) + f(ent.velocity.z * normal.z)) * 1.5);
    const outZ = f(ent.velocity.z - f(normal.z * backoff));
    const out = Math.abs(outZ) < PROX_STOP_EPSILON ? 0 : outZ;
    if (out > 60) return;

    movetype = MoveType.Bounce;

    if (stick_ok) {
      ent.velocity = { ...ZERO };
      ent.avelocity = { ...ZERO };
    } else {
      // no-stick. teflon time
      if (normal.z > f(0.7)) Prox_Explode(ent, sys);
      return;
    }
  } else if (o.modelindex !== MODELINDEX_WORLD && o.modelindex !== 0) {
    return;
  }

  const dir = { ...fvectoangles(normal) };

  if (sys.pointcontents(ent.origin) & (CONTENTS_LAVA | CONTENTS_SLIME)) {
    Prox_Explode(ent, sys);
    return;
  }

  ent.svflags &= ~ServerFlags.Projectile;

  const field = sys.spawn();
  field.origin = { ...ent.origin };
  field.mins = { x: -PROX_BOUND_SIZE, y: -PROX_BOUND_SIZE, z: -PROX_BOUND_SIZE };
  field.maxs = { x: PROX_BOUND_SIZE, y: PROX_BOUND_SIZE, z: PROX_BOUND_SIZE };
  field.movetype = MoveType.None;
  field.solid = Solid.Trigger;
  field.owner = ent;
  field.classname = 'prox_field';
  field.teammaster = ent;
  sys.linkentity(field);

  ent.velocity = { ...ZERO };
  ent.avelocity = { ...ZERO };
  // rotate to vertical
  dir.x = f(dir.x + 90);
  ent.angles = dir;
  ent.takedamage = true;
  ent.movetype = movetype; // either bounce or none, depending on whether we stuck to something
  ent.die = prox_land_die(sys);
  ent.teamchain = field;
  ent.health = PROX_HEALTH;
  ent.think = prox_land_think(sys);
  sys.scheduleThink(ent, sys.timeSeconds);
  ent.touch = undefined;
  ent.solid = Solid.BoundingBox;

  sys.linkentity(ent);
}

/** Prox_Think: in flight, face the way it flies; blow when the time is up. */
function Prox_Think(self: Entity, sys: EntitySystem): void {
  if (self.timestamp <= sys.timeSeconds) {
    Prox_Explode(self, sys);
    return;
  }
  const v = self.velocity;
  const a = fvectoangles(v);
  self.angles = { x: f(a.x - 90), y: a.y, z: a.z };
  sys.scheduleThink(self, sys.timeSeconds);
}

/** fire_prox. */
export function fire_prox(self: Entity, start: Vec3, aimdir: Vec3, prox_damage_multiplier: number, speed: number, sys: EntitySystem): Entity {
  const dir = fvectoangles(aimdir);
  const { right, up } = fAngleVectors(dir);

  const prox = sys.spawn();
  blowing.delete(prox); // a freed slot is reused as the same object
  prox.origin = { ...start };
  prox.velocity = fscale(aimdir, speed);

  const gravityAdjustment = f(sys.levelGravity / 800);
  prox.velocity = fadd(prox.velocity, fscale(fscale(up, f(200 + f(sys.rng.crandom() * 10))), gravityAdjustment));
  prox.velocity = fadd(prox.velocity, fscale(right, f(sys.rng.crandom() * 10)));

  prox.angles = { x: f(dir.x - 90), y: dir.y, z: dir.z };
  prox.movetype = MoveType.Bounce;
  prox.solid = Solid.BoundingBox;
  prox.svflags |= ServerFlags.Projectile;
  prox.effects |= EntityEffects.Grenade;
  prox.flags |= EntityFlags.Dodge;
  prox.clipmask = MASK_PROJECTILE | CONTENTS_LAVA | CONTENTS_SLIME;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (self.client && sys.coop) prox.clipmask &= ~CONTENTS_PLAYER;

  prox.renderfx |= 0x8000; // RF_IR_VISIBLE
  prox.mins = { x: -6, y: -6, z: -6 };
  prox.maxs = { x: 6, y: 6, z: 6 };
  prox.modelindex = sys.modelIndex('models/weapons/g_prox/tris.md2');
  prox.owner = self;
  prox.teammaster = self;
  prox.touch = fire_prox_touch(sys);
  prox.think = fire_prox_think(sys);
  sys.scheduleThink(prox, sys.timeSeconds);
  prox.dmg = PROX_DAMAGE * prox_damage_multiplier;
  prox.classname = 'prox_mine';
  prox.flags |= EntityFlags.Damageable | EntityFlags.Mechanical;

  switch (prox_damage_multiplier) {
    case 2: prox.timestamp = at(sys.timeSeconds, 30); break;
    case 4: prox.timestamp = at(sys.timeSeconds, 15); break;
    case 8: prox.timestamp = at(sys.timeSeconds, 10); break;
    default: prox.timestamp = at(sys.timeSeconds, PROX_TIME_TO_LIVE); break;
  }

  sys.linkentity(prox);
  return prox;
}

/** The pre-port entry point (combat/weapons/firing.ts): the C's fire_prox at damage multiplier 1. */
export function createProxMine(sys: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, speed: number = 600): Entity {
  return fire_prox(owner, start, dir, 1, speed, sys);
}

// Callbacks entities hold, named so a save can restore them.
const explodeIn_think = bound('entities/projectiles/prox:explodeIn_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => Prox_Explode(e, sys));
const prox_seek_think = bound('entities/projectiles/prox:prox_seek_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => prox_seek(e, sys));
const prox_open_touch = bound('entities/projectiles/prox:prox_open_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other) => Prox_Field_Touch(e, other, sys));
const prox_open_think = bound('entities/projectiles/prox:prox_open_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => prox_seek(e, sys));
const prox_open_think2 = bound('entities/projectiles/prox:prox_open_think2', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => prox_open(e, sys));
const prox_land_die = bound('entities/projectiles/prox:prox_land_die', (sys: EntitySystem): NonNullable<Entity['die']> => (self, inflictor) => prox_die(self, inflictor, sys));
const prox_land_think = bound('entities/projectiles/prox:prox_land_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => prox_open(e, sys));
const fire_prox_touch = bound('entities/projectiles/prox:fire_prox_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other, plane, surf) => prox_land(e, other, plane, surf, sys));
const fire_prox_think = bound('entities/projectiles/prox:fire_prox_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => Prox_Think(e, sys));

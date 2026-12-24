/**
 * The tesla mine, ported from the rerelease g_rogue_newweap.cpp (fire_tesla, tesla_think,
 * tesla_activate, tesla_think_active, tesla_lava, tesla_die, tesla_remove). The CTF team check
 * (CheckTeamDamage) is not ported: there are no teams outside CTF.
 */
import {
  CONTENTS_DEADMONSTER, CONTENTS_LAVA, CONTENTS_PLAYER, CONTENTS_SLIME, CONTENTS_WATER, MASK_PROJECTILE,
  ServerCommand, TempEntity, ZERO_VEC3, type Vec3,
} from '@quake2ts/shared';
import { PlayerNoise, PNOISE_WEAPON } from '../../ai/noise.js';
import { visible } from '../../ai/g_ai.js';
import { T_Damage } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { findradius } from '../../combat/radius.js';
import { fadd, fscale, fsub, fvectoangles, fAngleVectors } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { Entity, MoveType, ServerFlags, Solid, EntityEffects } from '../entity.js';
import { EntityFlags } from '../enums.js';
import { becomeExplosion1 } from '../train.js';
import { Grenade_Explode } from '../projectiles.js';
import type { EntitySystem } from '../system.js';
import { saveables, bound, saveable } from '../../save/saveable.js';

const f = Math.fround;
const CHAN_VOICE = 2;
const CHAN_ITEM = 3;
const ATTN_NORM = 1;
const TESLA_TIME_TO_LIVE = 30;
const TESLA_DAMAGE_RADIUS = 128;
const TESLA_DAMAGE = 3;
const TESLA_KNOCKBACK = 8;
const TESLA_ACTIVATE_TIME = 3;
const TESLA_EXPLOSION_DAMAGE_MULT = 50;
const TESLA_EXPLOSION_RADIUS = 200;
/** The entities carrying FL_TRAP that can be damaged: that bit is past the port's 32-bit flags. */
const TRAPS = new Set(['tesla_mine', 'prox_mine', 'food_cube_trap']);

const at = (now: number, t: number) => Math.round((now + t) * 1000) / 1000;

function think(ent: Entity, fn: (e: Entity, sys: EntitySystem) => void, delay: number, sys: EntitySystem): void {
  ent.think = (e: Entity) => fn(e, sys);
  sys.scheduleThink(ent, at(sys.timeSeconds, delay));
}

/** tesla_remove: free the field and any bad area, then go off like a grenade. */
function tesla_remove(self: Entity, sys: EntitySystem): void {
  self.takedamage = false;
  let cur = self.teamchain;
  while (cur) {
    const next: Entity | null = cur.teamchain;
    sys.free(cur);
    cur = next;
  }

  self.owner = self.teammaster; // going away, set the owner correctly
  self.enemy = null; // grenade explode does damage to self->enemy

  // play quad sound if quadded and an underwater explosion
  if (self.dmg_radius && self.dmg > TESLA_DAMAGE * TESLA_EXPLOSION_DAMAGE_MULT) sys.sound(self, CHAN_ITEM, 'items/damage3.wav', 1, ATTN_NORM, 0);

  Grenade_Explode(self, sys);
}

function tesla_blow(self: Entity, sys: EntitySystem): void {
  self.dmg *= TESLA_EXPLOSION_DAMAGE_MULT;
  self.dmg_radius = TESLA_EXPLOSION_RADIUS;
  tesla_remove(self, sys);
}

/** tesla_think_active: shock everything in the field that can be seen from the mine, ten times a second. */
function tesla_think_active(self: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds > self.air_finished) {
    tesla_remove(self, sys);
    return;
  }

  const start = { x: self.origin.x, y: self.origin.y, z: f(self.origin.z + 16) };
  const field = self.teamchain!;
  const hurtable = (e: Entity) => !!(e.svflags & ServerFlags.Monster) || !!(e.flags & EntityFlags.Damageable) || !!e.client;

  const touch = sys.findInBox(field.absmin, field.absmax).filter((check) =>
    check.inUse && check !== self && check.solid !== Solid.Trigger && check.health >= 1 &&
    !(check.client && !sys.deathmatch) && hurtable(check) &&
    !(!sys.deathmatch && check.classname && TRAPS.has(check.classname)));

  for (const hit of touch) {
    // if the tesla died while zapping things, stop zapping
    if (!self.inUse) break;
    if (!hit.inUse || hit === self || hit.health < 1) continue;
    if (hit.client && !sys.deathmatch) continue;
    if (!hurtable(hit)) continue;

    const tr = sys.trace(start, null, null, hit.origin, self, MASK_PROJECTILE);
    if (tr.fraction === 1 || tr.ent === hit) {
      const dir = fsub(hit.origin, start);

      // play quad sound if it's above the "normal" damage
      if (self.dmg > TESLA_DAMAGE) sys.sound(self, CHAN_ITEM, 'items/damage3.wav', 1, ATTN_NORM, 0);

      // don't do knockback to walking monsters
      const walking = !!(hit.svflags & ServerFlags.Monster) && !(hit.flags & (EntityFlags.Fly | EntityFlags.Swim));
      T_Damage(hit as any, self as any, self.teammaster as any, dir, tr.endpos, tr.plane?.normal ?? ZERO_VEC3,
        self.dmg, walking ? 0 : TESLA_KNOCKBACK, DamageFlags.NONE, DamageMod.TESLA, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);

      sys.multicast(start, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.LIGHTNING, self, hit, start, tr.endpos);
    }
  }

  if (self.inUse) think(self, tesla_think_active, 0.1, sys);
}

/** tesla_activate: the mine is open; put the field round it. */
function tesla_activate(self: Entity, sys: EntitySystem): void {
  if (sys.pointcontents(self.origin) & (CONTENTS_SLIME | CONTENTS_LAVA | CONTENTS_WATER)) {
    tesla_blow(self, sys);
    return;
  }

  // only check for spawn points in deathmatch
  if (sys.deathmatch) {
    for (const search of findradius(self.origin, 1.5 * TESLA_DAMAGE_RADIUS, sys)) {
      const cn = search.classname;
      if (cn && (cn.startsWith('info_player_') || cn === 'misc_teleporter_dest' || cn.startsWith('item_flag_')) && visible(search, self, sys)) {
        becomeExplosion1(self, sys);
        return;
      }
    }
  }

  const trigger = sys.spawn();
  trigger.origin = { ...self.origin };
  trigger.mins = { x: -TESLA_DAMAGE_RADIUS, y: -TESLA_DAMAGE_RADIUS, z: self.mins.z };
  trigger.maxs = { x: TESLA_DAMAGE_RADIUS, y: TESLA_DAMAGE_RADIUS, z: TESLA_DAMAGE_RADIUS };
  trigger.movetype = MoveType.None;
  trigger.solid = Solid.Trigger;
  trigger.owner = self;
  trigger.touch = tesla_activate_touch;
  trigger.classname = 'tesla trigger';
  sys.linkentity(trigger);

  self.angles = { ...ZERO_VEC3 };
  // clear the owner if in deathmatch
  if (sys.deathmatch) self.owner = null;
  self.teamchain = trigger;
  think(self, tesla_think_active, sys.frameTimeSeconds, sys);
  self.air_finished = at(sys.timeSeconds, TESLA_TIME_TO_LIVE);
}

/** tesla_think: the opening animation. */
function tesla_think(ent: Entity, sys: EntitySystem): void {
  if (sys.pointcontents(ent.origin) & (CONTENTS_SLIME | CONTENTS_LAVA)) {
    tesla_remove(ent, sys);
    return;
  }

  ent.angles = { ...ZERO_VEC3 };

  if (!ent.frame) sys.sound(ent, CHAN_VOICE, 'weapons/teslaopen.wav', 1, ATTN_NORM, 0);

  ent.frame++;
  if (ent.frame > 14) {
    ent.frame = 14;
    think(ent, tesla_activate, 0.1, sys);
  } else {
    if (ent.frame > 9) {
      if (ent.frame === 10) {
        if (ent.owner?.client) PlayerNoise(ent.owner, ent.origin, PNOISE_WEAPON, sys);
        ent.skin = 1;
      } else if (ent.frame === 12) ent.skin = 2;
      else if (ent.frame === 14) ent.skin = 3;
    }
    think(ent, tesla_think, 0.1, sys);
  }
}

/** fire_tesla: lob the mine; it opens three seconds later. */
export function fire_tesla(self: Entity, start: Vec3, aimdir: Vec3, damage_multiplier: number, speed: number, sys: EntitySystem): Entity {
  const dir = fvectoangles(aimdir);
  const { right, up } = fAngleVectors(dir);

  const tesla = sys.spawn();
  tesla.origin = { ...start };
  tesla.velocity = fscale(aimdir, speed);

  const gravityAdjustment = f(sys.levelGravity / 800);
  tesla.velocity = fadd(tesla.velocity, fscale(fscale(up, f(200 + f(sys.rng.crandom() * 10))), gravityAdjustment));
  tesla.velocity = fadd(tesla.velocity, fscale(right, f(sys.rng.crandom() * 10)));

  tesla.angles = { ...ZERO_VEC3 };
  tesla.movetype = MoveType.Bounce;
  tesla.solid = Solid.BoundingBox;
  tesla.effects |= EntityEffects.Grenade;
  tesla.renderfx |= 0x8000; // RF_IR_VISIBLE
  tesla.mins = { x: -12, y: -12, z: 0 };
  tesla.maxs = { x: 12, y: 12, z: 20 };
  tesla.modelindex = sys.modelIndex('models/weapons/g_tesla/tris.md2');

  tesla.owner = self; // don't want it owned by self yet
  tesla.teammaster = self;

  tesla.wait = at(sys.timeSeconds, TESLA_TIME_TO_LIVE);
  think(tesla, tesla_think, TESLA_ACTIVATE_TIME, sys);

  // blow up on contact with lava and slime, else clink
  tesla.touch = fire_tesla_touch(sys);

  tesla.health = sys.deathmatch ? 20 : 50;
  tesla.takedamage = true;
  tesla.die = fire_tesla_die(sys);
  tesla.dmg = TESLA_DAMAGE * damage_multiplier;
  tesla.classname = 'tesla_mine';
  tesla.flags |= EntityFlags.Damageable;
  tesla.clipmask = (MASK_PROJECTILE | CONTENTS_SLIME | CONTENTS_LAVA) & ~CONTENTS_DEADMONSTER;
  if (self.client && sys.coop) tesla.clipmask &= ~CONTENTS_PLAYER;
  tesla.flags |= EntityFlags.Mechanical;

  sys.linkentity(tesla);
  return tesla;
}

// Callbacks entities hold, named so a save can restore them.
const tesla_activate_touch = saveable<NonNullable<Entity['touch']>>('entities/projectiles/tesla:tesla_activate_touch', () => {});
const fire_tesla_touch = bound('entities/projectiles/tesla:fire_tesla_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (ent, _other, plane) => {
    // the C reads the trace's contents; the port's touch has the plane, so look just behind it
    const behind = plane ? fsub(ent.origin, plane.normal) : ent.origin;
    if (sys.pointcontents(behind) & (CONTENTS_SLIME | CONTENTS_LAVA)) {
      tesla_blow(ent, sys);
      return;
    }
    if (ent.velocity.x || ent.velocity.y || ent.velocity.z) {
      sys.sound(ent, CHAN_VOICE, sys.rng.frandom() > 0.5 ? 'weapons/hgrenb1a.wav' : 'weapons/hgrenb2a.wav', 1, ATTN_NORM, 0);
    }
  });
const fire_tesla_die = bound('entities/projectiles/tesla:fire_tesla_die', (sys: EntitySystem): NonNullable<Entity['die']> => (e) => tesla_remove(e, sys));

saveables('entities/projectiles/tesla', { tesla_think_active, tesla_activate, tesla_think });

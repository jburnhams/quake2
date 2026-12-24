import { addVec3, scaleVec3, normalizeVec3, subtractVec3, Vec3, ZERO_VEC3, vectorToAngles, ServerCommand, TempEntity, CONTENTS_SOLID, CONTENTS_MONSTER, CONTENTS_PLAYER, CONTENTS_DEADMONSTER, MASK_SHOT, distance } from '@quake2ts/shared';
import { aimed } from '../../ai/traits.js';
import { Entity, MoveType, Solid, ServerFlags } from '../entity.js';
import { T_Damage, Damageable, DamageApplicationResult } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import type { EntitySystem } from '../system.js';
import { createBlasterBolt, createGrenade, createRocket, createBfgBall, createIonRipper, createBlueBlaster, createFlechette, fire_heat } from '../projectiles.js';
import { fire_ionripper } from '../xatrix.js';
import { monster_muzzleflash } from './support.js';
import { MulticastType } from '../../imports.js';
import { PierceArgs, pierce_trace } from '../../combat/lead.js';
import { EntityFlags } from '../enums.js';
import { AIFlags } from '../../ai/constants.js';
import { RenderFx } from '@quake2ts/shared';
import { fAngleVectors, fadd, fscale } from '../../fvec.js';
import { saveables } from '../../save/saveable.js';

function getDamageScale(skill: number): number {
  if (skill >= 3) return 1.5;
  if (skill === 2) return 1.25;
  if (skill === 0) return 0.75;
  return 1.0;
}

function getSpreadScale(skill: number): number {
  if (skill >= 3) return 0.5;
  if (skill === 2) return 0.7;
  if (skill === 0) return 1.5;
  return 1.0;
}

function adjustDamage(self: Entity, damage: number, context: EntitySystem): number {
  if (self.svflags & ServerFlags.Monster) {
    return Math.floor(damage * getDamageScale(context.skill));
  }
  return damage;
}

// Renamed to force cache invalidation/TS resolution
export function monster_fire_bullet_v2(
  self: Entity,
  start: Vec3,
  dir: Vec3,
  damage: number,
  kick: number,
  hspread: number,
  vspread: number,
  flashtype: number,
  context: EntitySystem,
  mod: DamageMod = DamageMod.UNKNOWN
): void {
  dir = aimed(self, start, dir, 0, context);
  let direction = dir;

  // Scale spread based on difficulty
  const spreadScale = (self.svflags & ServerFlags.Monster) ? getSpreadScale(context.skill) : 1.0;
  const scaledHSpread = hspread * spreadScale;
  const scaledVSpread = vspread * spreadScale;

  if (scaledHSpread > 0 || scaledVSpread > 0) {
    const angles = vectorToAngles(dir);
    const { right, up } = fAngleVectors(angles);

    const r = context.rng.crandom() * scaledHSpread;
    const u = context.rng.crandom() * scaledVSpread;

    direction = {
      x: dir.x + right.x * r + up.x * u,
      y: dir.y + right.y * r + up.y * u,
      z: dir.z + right.z * r + up.z * u,
    };
    direction = normalizeVec3(direction);
  }

  // Fire bullet
  const end = addVec3(start, scaleVec3(direction, 8192));

  const tr = context.trace(start, ZERO_VEC3, ZERO_VEC3, end, self, MASK_SHOT);

  if (!tr.ent || tr.fraction === 1.0) {
    return;
  }

  // Apply damage
  T_Damage(
      tr.ent as unknown as Damageable,
      self as unknown as Damageable,
      self as unknown as Damageable,
      direction,
      tr.endpos,
      tr.plane?.normal || ZERO_VEC3,
      adjustDamage(self, damage, context),
      kick,
      DamageFlags.BULLET | DamageFlags.NO_ARMOR,
      mod,
      context.timeSeconds,
      undefined,
      undefined,
      context,
  );
}

// Alias for existing code
export const monster_fire_bullet = monster_fire_bullet_v2;

export function monster_fire_shotgun(
  self: Entity,
  start: Vec3,
  aimdir: Vec3,
  damage: number,
  kick: number,
  hspread: number,
  vspread: number,
  count: number,
  flashtype: number,
  context: EntitySystem,
  mod: DamageMod = DamageMod.SHOTGUN
): void {
  // each pellet is thrown off its aim as a bullet is, all by the same amount: not here as well
  for (let i = 0; i < count; i++) {
    monster_fire_bullet(self, start, aimdir, damage, kick, hspread, vspread, flashtype, context, mod);
  }
}

export function monster_fire_blaster(
    self: Entity,
    start: Vec3,
    dir: Vec3,
    damage: number,
    speed: number,
    flashtype: number,
    effect: number,
    context: EntitySystem,
    mod: DamageMod = DamageMod.BLASTER
): void {
  dir = aimed(self, start, dir, speed, context);
    createBlasterBolt(context, self, start, dir, adjustDamage(self, damage, context), speed, mod);
}

export function monster_fire_blueblaster(
    self: Entity,
    start: Vec3,
    dir: Vec3,
    damage: number,
    speed: number,
    flashtype: number,
    effect: number,
    context: EntitySystem
): void {
  dir = aimed(self, start, dir, speed, context);
    if (context.ruleset === 'v321') {
        createBlueBlaster(context, self, start, dir, adjustDamage(self, damage, context), speed);
        return;
    }
    createBlasterBolt(context, self, start, dir, damage, speed, DamageMod.BLUEBLASTER, effect);
    monster_muzzleflash(self, start, flashtype, context);
}

export function monster_fire_ionripper(
    self: Entity,
    start: Vec3,
    dir: Vec3,
    damage: number,
    speed: number,
    flashtype: number,
    effect: number,
    context: EntitySystem
): void {
  dir = aimed(self, start, dir, speed, context);
    if (context.ruleset === 'v321') {
        createIonRipper(context, self, start, dir, adjustDamage(self, damage, context), speed);
        return;
    }
    fire_ionripper(self, start, dir, damage, speed, effect, context);
    monster_muzzleflash(self, start, flashtype, context);
}

export function monster_fire_grenade(
    self: Entity,
    start: Vec3,
    aim: Vec3,
    damage: number,
    speed: number,
    flashtype: number,
    context: EntitySystem
): void {
    createGrenade(context, self, start, aim, adjustDamage(self, damage, context), speed);
}

export function monster_fire_rocket(
    self: Entity,
    start: Vec3,
    dir: Vec3,
    damage: number,
    speed: number,
    flashtype: number,
    context: EntitySystem
): void {
  dir = aimed(self, start, dir, speed, context);
    createRocket(context, self, start, dir, adjustDamage(self, damage, context), 120, speed);
}

export function monster_fire_bfg(
    self: Entity,
    start: Vec3,
    dir: Vec3,
    damage: number,
    speed: number,
    kick: number,
    damage_radius: number,
    flashtype: number,
    context: EntitySystem
): void {
  dir = aimed(self, start, dir, speed, context);
    // BFG ball logic from createBfgBall signature:
    // createBfgBall(context: EntitySystem, owner: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, damageRadius: number)
    createBfgBall(context, self, start, dir, adjustDamage(self, damage, context), speed, damage_radius);
}

export function monster_fire_railgun(
    self: Entity,
    start: Vec3,
    aim: Vec3,
    damage: number,
    kick: number,
    flashtype: number,
    context: EntitySystem
): void {
  aim = aimed(self, start, aim, 0, context);
    const end = addVec3(start, scaleVec3(aim, 8192));
    const tr = context.trace(start, ZERO_VEC3, ZERO_VEC3, end, self, MASK_SHOT);

    // Create rail trail
    context.multicast(start, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.RAILTRAIL, start, tr.endpos);

    if (tr.ent && tr.ent.takedamage) {
        T_Damage(
            tr.ent as unknown as Damageable,
            self as unknown as Damageable,
            self as unknown as Damageable,
            aim,
            tr.endpos,
            ZERO_VEC3,
            adjustDamage(self, damage, context),
            kick,
            DamageFlags.ENERGY | DamageFlags.NO_ARMOR,
            DamageMod.RAILGUN,
            context.timeSeconds,
            undefined,
            undefined,
            context,
        );
    }
}

export function monster_fire_hit(
    self: Entity,
    aim: Vec3,
    damage: number,
    kick: number,
    context: EntitySystem
): boolean {
    if (!self.enemy) return false;

    // 1. Get the direction the monster is facing
    const { forward } = fAngleVectors(self.angles);

    // 2. Calculate start position (adjust for viewheight)
    const start = { ...self.origin };
    start.z += self.viewheight || 0;

    // 3. Calculate end position based on range (aim.x is usually the range)
    const range = aim.x > 0 ? aim.x : 80; // Default to 80 if 0 passed
    const end = addVec3(start, scaleVec3(forward, range));

    // 4. Trace along that line
    const tr = context.trace(start, ZERO_VEC3, ZERO_VEC3, end, self, MASK_SHOT);

    // 5. Check if we hit the enemy
    if (tr.ent === self.enemy || (tr.ent && tr.ent.takedamage)) {
        const dir = normalizeVec3(subtractVec3(tr.endpos, start));
        T_Damage(
            tr.ent as unknown as Damageable,
            self as unknown as Damageable,
            self as unknown as Damageable,
            dir,
            tr.endpos,
            tr.plane?.normal || ZERO_VEC3,
            adjustDamage(self, damage, context),
            kick,
            0,
            DamageMod.UNKNOWN,
            context.timeSeconds,
            undefined,
            undefined,
            context,
        );
        return true;
    }
    return false;
}

export function monster_fire_heat(
  self: Entity,
  start: Vec3,
  dir: Vec3,
  damage: number,
  speed: number,
  flashtype: number,
  turn_fraction: number,
  context: EntitySystem
): void {
  fire_heat(self, start, dir, damage, speed, damage, damage, turn_fraction, context);
  monster_muzzleflash(self, start, flashtype, context);
}

// RAFAEL: the "dabeam" eye and arm lasers (xatrix g_xatrix_monster.cpp), a beam entity re-aimed
// every frame by its owner's update function (its postthink) and freed when the owner stops firing.
class DabeamPierce extends PierceArgs {
  constructor(
    sys: EntitySystem,
    readonly self: Entity,
    readonly damage: boolean,
  ) {
    super(sys);
  }

  hit(): boolean {
    const self = this.self;
    const tr = this.tr;
    const ent = tr.ent!;
    if (this.damage) {
      // hurt it if we can
      if (self.dmg > 0 && ent.takedamage && !(ent.flags & EntityFlags.ImmuneLaser) && ent !== self.owner)
        T_Damage(
          ent as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, self.movedir, tr.endpos, ZERO_VEC3,
          self.dmg, this.sys.skill, DamageFlags.ENERGY, DamageMod.TARGET_LASER, this.sys.timeSeconds, this.sys.multicast.bind(this.sys), undefined, this.sys,
        );

      if (self.dmg < 0) {
        // healer ray: when player is at 100 health just undo health fix, keeping fx
        if (ent.health < ent.max_health) ent.health = Math.min(ent.max_health, ent.health - self.dmg);
      }
    }

    // if we hit something that's not a monster or player or is immune to lasers, we're done
    if (!(ent.svflags & ServerFlags.Monster) && !ent.client) {
      if (this.damage)
        this.sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.LASER_SPARKS, 10, tr.endpos, tr.plane?.normal ?? ZERO_VEC3, self.skin);
      return false;
    }

    return this.mark(ent);
  }
}

/** dabeam_update: trace the beam out 2048 units through monsters and players; `damage` hurts what it crosses. */
export function dabeam_update(self: Entity, damage: boolean, sys: EntitySystem): void {
  const start = { ...self.origin };
  const end = fadd(start, fscale(self.movedir, 2048));

  const args = new DabeamPierce(sys, self, damage);
  try {
    pierce_trace(start, end, self, args, CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_DEADMONSTER, sys);
  } finally {
    args.restore();
  }

  const n = args.tr.plane?.normal ?? ZERO_VEC3;
  self.old_origin = fadd(args.tr.endpos, n);
  sys.linkentity(self);
}

const SPAWNFLAG_DABEAM_SECONDARY = 1;

function beam_think(self: Entity, sys: EntitySystem): void {
  if (self.owner) {
    if (self.spawnflags & SPAWNFLAG_DABEAM_SECONDARY) self.owner.beam2 = null;
    else self.owner.beam = null;
  }
  sys.free(self);
}

/** monster_fire_dabeam: start or keep the beam for another 200 ms, aim it with update_func and damage along it. */
export function monster_fire_dabeam(
  self: Entity,
  damage: number,
  secondary: boolean,
  update_func: (beam: Entity, sys: EntitySystem) => void,
  sys: EntitySystem,
): void {
  let beam = secondary ? self.beam2 : self.beam;

  if (!beam) {
    beam = sys.spawn();
    beam.movetype = MoveType.None;
    beam.solid = Solid.Not;
    beam.renderfx |= RenderFx.Beam;
    beam.modelindex = 1; // MODELINDEX_WORLD
    beam.owner = self;
    beam.dmg = damage;
    beam.frame = 2;
    beam.spawnflags = secondary ? SPAWNFLAG_DABEAM_SECONDARY : 0;
    beam.skin = self.monsterinfo.aiflags & AIFlags.Medic ? 0xf3f3f1f1 | 0 : 0xf2f2f0f0 | 0;
    beam.think = beam_think;
    beam.sound = sys.soundIndex('misc/lasfly.wav');
    beam.postthink = update_func;
    if (secondary) self.beam2 = beam;
    else self.beam = beam;
  }

  beam.nextthink = sys.timeSeconds + 0.2;
  update_func(beam, sys);
  dabeam_update(beam, true, sys);
}

export function monster_fire_flechette(
  self: Entity,
  start: Vec3,
  dir: Vec3,
  damage: number,
  speed: number,
  flashtype: number,
  context: EntitySystem
): void {
  dir = aimed(self, start, dir, speed, context);
    createFlechette(context, self, start, dir, adjustDamage(self, damage, context), speed);
}

saveables('entities/monsters/attack', { monster_fire_bullet_v2, beam_think });

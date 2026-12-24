/**
 * What every rerelease monster file leans on, ported from g_monster.cpp, g_local.h, g_misc.cpp and
 * rogue/g_rogue_newai.cpp: setting an animation, footsteps, muzzle flashes and the monster_fire_*
 * calls, the clear-shot check, ducking and dodging, dying and gibs.
 *
 * The older helpers in common.ts are kept for the monsters not yet ported from the rerelease; a
 * monster ported whole (soldier, infantry) uses these.
 */
import { aimed } from '../../ai/traits.js';
import { CONTENTS_DEADMONSTER, CONTENTS_LAVA, CONTENTS_MONSTER, CONTENTS_PLAYER, CONTENTS_SLIME, CONTENTS_SOLID, EntityEffects, MASK_PROJECTILE, MASK_SHOT, MASK_SOLID, MASK_WATER, RenderFx, ServerCommand, TempEntity, ZERO_VEC3, closestPointToBox, type Vec3 } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { FoundTarget } from '../../ai/g_ai.js';
import { vectoyaw } from '../../ai/m_move.js';
import { AIFlags, AttackState } from '../../ai/constants.js';
import { DeadFlag, Entity, EntityFlags, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { EntitySystem } from '../system.js';
import { MulticastType } from '../../imports.js';
import { createBlasterBolt, fire_grenade, fire_grenade321, fire_rocket } from '../projectiles.js';
import { fire_bfg } from '../bfg.js';
import { fire_bullet, fire_rail, fire_shotgun } from '../../combat/lead.js';
import { fire_flechette } from '../flechette.js';
import { distanceBetweenBoxes, fAngleVectors, fadd, flength, fma3, fnormalized, fscale, fsub } from '../../fvec.js';
import { monster_flash_offset } from './flash.js';
import { monster_flash_offset as monster_flash_offset321 } from './flash321.js';
import { saveables, bound, saveable } from '../../save/saveable.js';

const flashOffset321ByRerelease = new WeakMap<Vec3, Vec3>();
// Exclude the trailing {0,0,0} sentinel at the end of flash321 (index 211),
// which maps to a real rerelease flash offset in flash.ts.
for (let i = 0; i < monster_flash_offset321.length - 1; i++) {
  const rr = monster_flash_offset[i];
  const classic = monster_flash_offset321[i];
  if (rr && classic) flashOffset321ByRerelease.set(rr, classic);
}

/** EV_OTHER_FOOTSTEP, EV_OTHER_TELEPORT */
const EV_OTHER_FOOTSTEP = 8;
const EV_OTHER_TELEPORT = 7;

/** DUCK_INTERVAL */
const DUCK_INTERVAL = 5;

export const MELEE_DISTANCE = 50;
export const MELEE_DISTANCE_321 = 80;
export const DEFAULT_BULLET_HSPREAD = 300;
export const DEFAULT_BULLET_VSPREAD = 500;

/** level.time plus some milliseconds, kept on the millisecond like gtime_t. */
export function timeAfter(sys: EntitySystem, ms: number): number {
  return Math.round(sys.timeSeconds * 1000 + ms) / 1000;
}

/** random_time(min, max) in seconds, from milliseconds. */
export function randomTime(sys: EntitySystem, minMs: number, maxMs: number): number {
  return sys.rng.randomTimeRange(minMs, maxMs) / 1000;
}

/** brandom() */
export function brandom(sys: EntitySystem): boolean {
  return sys.rng.irandom(2) === 0;
}

/** M_SetAnimation: an instant switch starts the move now; otherwise it waits for the frame to finish. */
export function M_SetAnimation(self: Entity, move: MonsterMove, sys: EntitySystem, instant = true): void {
  // [Paril-KEX] free the beams if we switch animations.
  if (self.beam) {
    sys.free(self.beam);
    self.beam = null;
  }
  if (self.beam2) {
    sys.free(self.beam2);
    self.beam2 = null;
  }
  if (instant) {
    self.monsterinfo.current_move = move;
    self.monsterinfo.next_move = undefined;
    return;
  }
  self.monsterinfo.next_move = move;
}

/** M_AllowSpawn: no monsters in deathmatch (the ai_allow_dm_spawn cvar is not ported). */
export function M_AllowSpawn(_self: Entity, sys: EntitySystem): boolean {
  return !sys.deathmatch;
}

/** monster_footstep */
export function monster_footstep(self: Entity): void {
  if (self.groundentity) self.event = EV_OTHER_FOOTSTEP;
}

/** monster_muzzleflash: svc_muzzleflash2 (or 3, past 255) to everyone who can hear it. */
export function monster_muzzleflash(self: Entity, start: Vec3, id: number, sys: EntitySystem): void {
  sys.multicast(start, MulticastType.Phs, id <= 255 ? ServerCommand.muzzleflash2 : ServerCommand.muzzleflash3, self.index, id);
}

export function monster_fire_bullet(
  self: Entity, start: Vec3, dir: Vec3, damage: number, kick: number, hspread: number, vspread: number, flashtype: number, sys: EntitySystem,
): void {
  dir = aimed(self, start, dir, 0, sys);
  fire_bullet(self, start, dir, damage, kick, hspread, vspread, DamageMod.UNKNOWN, sys);
  monster_muzzleflash(self, start, flashtype, sys);
}

export function monster_fire_shotgun(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, hspread: number, vspread: number, count: number, flashtype: number,
  sys: EntitySystem,
): void {
  aimdir = aimed(self, start, aimdir, 0, sys);
  fire_shotgun(self, start, aimdir, damage, kick, hspread, vspread, count, DamageMod.UNKNOWN, sys);
  monster_muzzleflash(self, start, flashtype, sys);
}

/** monster_fire_flechette: the kick is half the damage. */
export function monster_fire_flechette(self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, flashtype: number, sys: EntitySystem): void {
  dir = aimed(self, start, dir, speed, sys);
  fire_flechette(self, start, dir, damage, speed, Math.trunc(damage / 2), sys);
  monster_muzzleflash(self, start, flashtype, sys);
}

export function monster_fire_blaster(
  self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, flashtype: number, effect: number, sys: EntitySystem,
): void {
  dir = aimed(self, start, dir, speed, sys);
  createBlasterBolt(sys, self, start, dir, damage, speed, DamageMod.BLASTER, effect);
  monster_muzzleflash(self, start, flashtype, sys);
}

export function monster_fire_grenade(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, speed: number, flashtype: number, right_adjust: number, up_adjust: number,
  sys: EntitySystem,
): void {
  if (sys.ruleset === 'v321') {
    fire_grenade321(self, start, aimdir, damage, speed, 2.5, Math.fround(damage + 40), sys);
  } else {
    fire_grenade(self, start, aimdir, damage, speed, 2.5, Math.fround(damage + 40), right_adjust, up_adjust, true, sys);
  }
  monster_muzzleflash(self, start, flashtype, sys);
}

export function monster_fire_rocket(self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, flashtype: number, sys: EntitySystem): void {
  dir = aimed(self, start, dir, speed, sys);
  fire_rocket(self, start, dir, damage, speed, damage + 20, damage, sys);
  monster_muzzleflash(self, start, flashtype, sys);
}

export function monster_fire_railgun(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, flashtype: number, sys: EntitySystem,
): void {
  aimdir = aimed(self, start, aimdir, 0, sys);
  // the rerelease does not fire a rail that would start inside a wall
  if (sys.ruleset !== 'v321' && sys.pointcontents(start) & MASK_SOLID) return;
  fire_rail(self, start, aimdir, damage, kick, sys);
  monster_muzzleflash(self, start, flashtype, sys);
}

export function monster_fire_bfg(
  self: Entity, start: Vec3, aimdir: Vec3, damage: number, speed: number, _kick: number, damage_radius: number, flashtype: number,
  sys: EntitySystem,
): void {
  aimdir = aimed(self, start, aimdir, speed, sys);
  fire_bfg(self, start, aimdir, damage, speed, damage_radius, sys);
  monster_muzzleflash(self, start, flashtype, sys);
}

/** M_ProjectFlashSource: G_ProjectSource with the offset scaled by the model's scale. */
export function M_ProjectFlashSource(self: Entity, offset: Vec3, forward: Vec3, right: Vec3, sys?: Pick<EntitySystem, 'ruleset'>): Vec3 {
  // G_ProjectSource in float. v3.21 and the rerelease differ on some flash offsets.
  const projected = sys?.ruleset === 'v321' ? (flashOffset321ByRerelease.get(offset) ?? offset) : offset;
  const f = Math.fround;
  const o = self.scale ? { x: f(projected.x * self.scale), y: f(projected.y * self.scale), z: f(projected.z * self.scale) } : projected;
  return {
    x: f(f(self.origin.x + f(forward.x * o.x)) + f(right.x * o.y)),
    y: f(f(self.origin.y + f(forward.y * o.x)) + f(right.y * o.y)),
    z: f(f(f(self.origin.z + f(forward.z * o.x)) + f(right.z * o.y)) + o.z),
  };
}

/** [Paril-KEX] M_CheckClearShot: might shots fired from this offset be blocked? */
export function M_CheckClearShot(self: Entity, offset: Vec3, sys: EntitySystem, out?: { start?: Vec3 }): boolean {
  const enemy = self.enemy;
  if (!enemy) return false;

  const { forward: f, right: r } = fAngleVectors({ x: self.angles.x, y: self.ideal_yaw, z: 0 });
  const start = M_ProjectFlashSource(self, offset, f, r, sys);
  if (out) out.start = start;
  const mi = self.monsterinfo;
  const isBlind = mi.attack_state === AttackState.Blind || !!(mi.aiflags & (AIFlags.ManualSteering | AIFlags.LostSight));
  const mask = MASK_PROJECTILE & ~CONTENTS_DEADMONSTER;
  const clear = (target: Vec3) => {
    const tr = sys.trace(start, null, null, target, self, mask);
    return tr.ent === enemy || !!tr.ent?.client || (tr.fraction > 0.8 && !tr.startsolid);
  };

  const target = isBlind ? (mi.blind_fire_target ?? { x: 0, y: 0, z: 0 }) : { ...enemy.origin, z: enemy.origin.z + enemy.viewheight };
  if (clear(target)) return true;
  if (!isBlind && clear(enemy.origin)) return true;
  return false;
}

/** M_ShouldReactToPain: no pain animations while ducked or at a combat point, or in nightmare. */
export function M_ShouldReactToPain(self: Entity, mod: DamageMod, sys: EntitySystem): boolean {
  // 1998 v3.21 has no M_ShouldReactToPain helper; monster pain callbacks only check `skill == 3`
  // (they do not suppress pain for AI_DUCKED or AI_COMBAT_POINT).
  if (sys.ruleset === 'v321') return sys.skill < 3;
  if (self.monsterinfo.aiflags & (AIFlags.Ducked | AIFlags.CombatPoint)) return false;
  return mod === DamageMod.CHAINFIST || sys.skill < 3;
}

/** M_CheckGib */
export function M_CheckGib(self: Entity, mod: DamageMod, ruleset?: string): boolean {
  // (the rerelease's rule; 3.21 gibs on health alone, so a door crushing a corpse only damages it)
  if (ruleset !== 'v321' && self.deadflag && mod === DamageMod.CRUSH) return true;
  return self.health <= (self.gib_health ?? 0);
}

/** monster_done_dodge */
export function monster_done_dodge(self: Entity): void {
  self.monsterinfo.aiflags &= ~AIFlags.Dodging;
  if (self.monsterinfo.attack_state === AttackState.Sliding) self.monsterinfo.attack_state = AttackState.Straight;
}

/** monster_duck_down */
export function monster_duck_down(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags |= AIFlags.Ducked;
  self.maxs = { ...self.maxs, z: (self.monsterinfo.base_height ?? self.maxs.z) - 32 };
  self.takedamage = true;
  self.monsterinfo.next_duck_time = timeAfter(sys, DUCK_INTERVAL * 1000);
  sys.linkentity(self);
}

/** monster_duck_hold */
export function monster_duck_hold(self: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds >= (self.monsterinfo.duck_wait_time ?? 0)) self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
  else self.monsterinfo.aiflags |= AIFlags.HoldFrame;
}

/** monster_duck_up */
export function monster_duck_up(self: Entity, sys: EntitySystem): void {
  if (!(self.monsterinfo.aiflags & AIFlags.Ducked)) return;
  self.monsterinfo.aiflags &= ~AIFlags.Ducked;
  self.maxs = { ...self.maxs, z: self.monsterinfo.base_height ?? self.maxs.z };
  self.takedamage = true;
  // we finished a duck-up successfully, so cut the time remaining in half
  const next = self.monsterinfo.next_duck_time ?? 0;
  if (next > sys.timeSeconds) self.monsterinfo.next_duck_time = timeAfter(sys, Math.trunc(((next - sys.timeSeconds) * 1000) / 2));
  sys.linkentity(self);
}

/**
 * 3.21's per-monster duck_down (m_soldier.c, m_gunner.c and the others): the box drops by 32 and the
 * duck lasts a second. No DUCK_INTERVAL bookkeeping, which is the rerelease's.
 */
export function duck_down321(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.Ducked) return;
  self.monsterinfo.aiflags |= AIFlags.Ducked;
  self.maxs = { ...self.maxs, z: self.maxs.z - 32 };
  self.takedamage = true;
  self.monsterinfo.pausetime = Math.fround(Math.fround(sys.timeSeconds) + 1);
  sys.linkentity(self);
}

export function duck_up321(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags &= ~AIFlags.Ducked;
  self.maxs = { ...self.maxs, z: self.maxs.z + 32 };
  self.takedamage = true;
  sys.linkentity(self);
}

export function duck_hold321(self: Entity, sys: EntitySystem): void {
  if (Math.fround(sys.timeSeconds) >= (self.monsterinfo.pausetime ?? 0)) self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
  else self.monsterinfo.aiflags |= AIFlags.HoldFrame;
}

/** G_SkillCheck: true if the skill's chance passes (always at 1). */
function G_SkillCheck(skills: number[], sys: EntitySystem): boolean {
  if (skills.length < sys.skill) return true;
  const chance = skills[sys.skill]!;
  return chance === 1 ? true : sys.rng.frandom() < Math.fround(chance);
}

/** M_MonsterDodge: sidestep or duck a projectile that is about to hit. eta in seconds. */
export function M_MonsterDodge(
  self: Entity, attacker: Entity | null, eta: number, tr: { endpos: Vec3 } | null | undefined, gravity: boolean, sys: EntitySystem,
): void {
  const mi = self.monsterinfo;
  const r = sys.rng.frandom();

  // this needs to be here since this can be called after the monster has "died"
  if (self.health < 1) return;

  const ducker = !!(mi.duck && mi.unduck && !gravity);
  const dodger = !!(mi.sidestep && !(mi.aiflags & AIFlags.StandGround));
  if (!ducker && !dodger) return;

  if (!self.enemy) {
    self.enemy = attacker;
    FoundTarget(self, sys);
  }

  // don't bother if it's going to hit anyway
  if (eta < sys.frameTimeSeconds || eta > 2.5) return;

  // skill level determination..
  if (r > 0.5) return;

  let height: number;
  if (ducker && tr) {
    height = self.absmax.z - 32 - 1; // the -1 is because the absmax is s.origin + maxs + 1
    if (!dodger && (tr.endpos.z <= height || mi.aiflags & AIFlags.Ducked)) return;
  } else {
    height = self.absmax.z;
  }

  if (dodger) {
    // if we're already dodging, just finish the sequence
    if (mi.aiflags & AIFlags.Dodging) return;

    // if we're ducking already, or the shot is at our knees
    if (!ducker || !tr || tr.endpos.z <= height || mi.aiflags & AIFlags.Ducked) {
      // on Easy & Normal, don't sidestep as often (25% on Easy, 50% on Normal)
      if (!G_SkillCheck([0.25, 0.5, 1, 1], sys)) {
        mi.dodge_time = timeAfter(sys, randomTime(sys, 800, 1400) * 1000);
        return;
      }
      if (tr) {
        const { right } = fAngleVectors(self.angles);
        const diff = { x: tr.endpos.x - self.origin.x, y: tr.endpos.y - self.origin.y, z: tr.endpos.z - self.origin.z };
        mi.lefty = right.x * diff.x + right.y * diff.y + right.z * diff.z < 0 ? 0 : 1;
      } else {
        mi.lefty = brandom(sys) ? 1 : 0;
      }

      // call the monster specific code here
      if (mi.sidestep!(self)) {
        // if we are currently ducked, unduck
        if (ducker && mi.aiflags & AIFlags.Ducked) mi.unduck!(self);
        mi.aiflags |= AIFlags.Dodging;
        mi.attack_state = AttackState.Sliding;
        mi.dodge_time = timeAfter(sys, randomTime(sys, 400, 2000) * 1000);
      }
      return;
    }
  }

  // [Paril-KEX] we don't need to duck until projectiles are going to hit us very soon.
  if (ducker && tr && eta < 0.5) {
    if ((mi.next_duck_time ?? 0) > sys.timeSeconds) return;
    monster_done_dodge(self);
    if (mi.duck!(self, eta)) {
      // if duck didn't set us yet, do it now
      if ((mi.duck_wait_time ?? 0) < sys.timeSeconds) mi.duck_wait_time = timeAfter(sys, eta * 1000);
      monster_duck_down(self, sys);
      // on Easy & Normal mode, duck longer
      if (sys.skill === 0) mi.duck_wait_time = Math.round(((mi.duck_wait_time ?? 0) + randomTime(sys, 500, 1000)) * 1000) / 1000;
      else if (sys.skill === 1) mi.duck_wait_time = Math.round(((mi.duck_wait_time ?? 0) + randomTime(sys, 100, 350)) * 1000) / 1000;
    }
    mi.dodge_time = timeAfter(sys, randomTime(sys, 200, 700) * 1000);
  }
}

/** M_FliesOff (3.21 g_monster.c:107-111). */
function M_FliesOff(self: Entity): void {
  self.effects &= ~EntityEffects.Flies;
  self.sound = 0;
}

/** M_FliesOn (3.21 g_monster.c:113-121). */
function M_FliesOn(self: Entity, sys: EntitySystem): void {
  if (self.waterlevel) return;
  self.effects |= EntityEffects.Flies;
  self.sound = sys.soundIndex('infantry/inflies1.wav');
  self.think = M_FliesOn_think;
  self.nextthink = Math.round((sys.timeSeconds + 60) * 1000) / 1000;
}

/** M_FlyCheck (3.21 g_monster.c:123-133). */
export function M_FlyCheck(self: Entity, sys: EntitySystem): void {
  if (self.waterlevel) return;
  if (sys.rng.frandom() > 0.5) return;
  self.think = M_FlyCheck_think(sys);
  self.nextthink = Math.round((sys.timeSeconds + Math.fround(5 + Math.fround(10 * sys.rng.frandom()))) * 1000) / 1000;
}

/** monster_dead_think: flies on a stinky corpse, and the death move played out to its last frame. */
export function monster_dead_think(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  if (mi.stinky && !mi.stunk) {
    if (!self.fly_sound_debounce_time) {
      self.fly_sound_debounce_time = sys.timeSeconds + randomTime(sys, 5000, 15000);
    } else if (self.fly_sound_debounce_time < sys.timeSeconds) {
      if (!self.sound) {
        self.effects |= EntityEffects.Flies;
        self.sound = sys.soundIndex('infantry/inflies1.wav');
        self.fly_sound_debounce_time = sys.timeSeconds + 60;
      } else {
        self.effects &= ~EntityEffects.Flies;
        self.sound = 0;
        mi.stunk = true;
      }
    }
  }

  if (!mi.damage_blood && mi.current_move && self.frame !== mi.current_move.lastframe) self.frame++;
  self.nextthink = timeAfter(sys, 100);
}

/** The one monster_dead_think function per entity system, so the medic can test for it as the C does. */
export const monster_dead_think_for = bound('entities/monsters/support:monster_dead_think', (sys: EntitySystem) => (s: Entity) => monster_dead_think(s, sys));

/** monster_dead */
export function monster_dead(self: Entity, sys: EntitySystem): void {
  // 3.21's *_dead functions stop thinking altogether, which is also what lets a medic revive the corpse
  if (sys.ruleset === 'v321') {
    self.movetype = MoveType.Toss;
    self.svflags |= ServerFlags.DeadMonster;
    self.nextthink = 0;
    sys.linkentity(self);
    return;
  }
  self.think = monster_dead_think_for(sys);
  self.nextthink = timeAfter(sys, 100);
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  self.monsterinfo.damage_blood = 0;
  self.fly_sound_debounce_time = 0;
  self.monsterinfo.stunk = false;
  sys.linkentity(self);
}

/** gib_type_t */
export const GIB_NONE = 0;
export const GIB_METALLIC = 1;
export const GIB_ACID = 2;
export const GIB_HEAD = 4;
export const GIB_DEBRIS = 8;
export const GIB_SKINNED = 16;
export const GIB_UPRIGHT = 32;

/** VelocityForDamage */
export function VelocityForDamage(damage: number, sys: EntitySystem): Vec3 {
  const f = Math.fround;
  const x = f(100 * sys.rng.crandom());
  const y = f(100 * sys.rng.crandom());
  const z = sys.rng.frandomRange(200, 300);
  const s = damage < 50 ? f(0.7) : f(1.2);
  return { x: f(x * s), y: f(y * s), z: f(z * s) };
}

/** ClipGibVelocity */
function ClipGibVelocity(ent: Entity): void {
  const v = ent.velocity;
  ent.velocity = {
    x: Math.min(300, Math.max(-300, v.x)),
    y: Math.min(300, Math.max(-300, v.y)),
    z: Math.min(500, Math.max(200, v.z)),
  };
}

/** ThrowGib: a gib from the monster's box, or, for GIB_HEAD, the monster itself turned into its head. */
export function ThrowGib(self: Entity, gibname: string, damage: number, type: number, scale: number, sys: EntitySystem): Entity | null {
  const f = Math.fround;
  damage = Math.trunc(damage); // int in the C
  let gib: Entity;
  if (type & GIB_HEAD) {
    gib = self;
    gib.event = EV_OTHER_TELEPORT;
    // remove setskin so that it doesn't set the skin wrongly later
    self.monsterinfo.setskin = undefined;
  } else {
    gib = sys.spawn();
  }

  const size = { x: f(self.size.x * 0.5), y: f(self.size.y * 0.5), z: f(self.size.z * 0.5) };
  if (sys.ruleset === 'v321') {
    // 3.21 g_misc.c:145-149: no +1 un-bloat and no 3-try pointcontents retry loop.
    const origin = { x: f(self.absmin.x + size.x), y: f(self.absmin.y + size.y), z: f(self.absmin.z + size.z) };
    gib.origin = {
      x: f(origin.x + f(sys.rng.crandom() * size.x)),
      y: f(origin.y + f(sys.rng.crandom() * size.y)),
      z: f(origin.z + f(sys.rng.crandom() * size.z)),
    };
  } else {
    // since absmin is bloated by 1, un-bloat it here
    const origin = { x: f(self.absmin.x + 1 + size.x), y: f(self.absmin.y + 1 + size.y), z: f(self.absmin.z + 1 + size.z) };

    let i = 0;
    for (; i < 3; i++) {
      const c = { x: sys.rng.crandom(), y: sys.rng.crandom(), z: sys.rng.crandom() };
      gib.origin = { x: f(origin.x + f(c.x * size.x)), y: f(origin.y + f(c.y * size.y)), z: f(origin.z + f(c.z * size.z)) };
      // try 3 times to get a good, non-solid position
      if (!(sys.pointcontents(gib.origin) & MASK_SOLID)) break;
    }
    if (i === 3 && gib !== self) {
      // only free us if we're not being turned into the gib, otherwise just spawn inside a wall
      sys.free(gib);
      return null;
    }
  }

  gib.model = gibname;
  gib.modelindex = sys.modelIndex(gibname);
  gib.modelindex2 = 0;
  gib.scale = scale;
  gib.solid = Solid.Not;
  gib.svflags |= ServerFlags.DeadMonster;
  gib.svflags &= ~ServerFlags.Monster;
  gib.clipmask = MASK_SOLID;
  gib.effects = 0;
  gib.renderfx = RenderFx.LowPriority | RENDERFX_NOSHADOW;
  if (!(type & GIB_DEBRIS)) {
    gib.effects |= type & GIB_ACID ? EntityEffects.Greengibs : EntityEffects.Gib;
    gib.renderfx |= RenderFx.IrVisible;
  }
  gib.flags |= EntityFlags.NoKnockback | EntityFlags.NoDamageEffects;
  gib.takedamage = true;
  gib.die = ThrowGib_die(sys);
  gib.classname = 'gib';
  gib.skin = type & GIB_SKINNED ? self.skin : 0;
  gib.frame = 0;
  gib.mins = { x: 0, y: 0, z: 0 };
  gib.maxs = { x: 0, y: 0, z: 0 };
  gib.sound = 0;
  gib.monsterinfo.engine_sound = 0;

  let vscale: number;
  if (!(type & GIB_METALLIC)) {
    gib.movetype = MoveType.Toss;
    vscale = type & GIB_ACID ? 3 : 0.5;
  } else {
    gib.movetype = MoveType.Bounce;
    vscale = 1;
  }

  if (type & GIB_DEBRIS) {
    const v = { x: f(100 * sys.rng.crandom()), y: f(100 * sys.rng.crandom()), z: f(100 + f(100 * sys.rng.crandom())) };
    gib.velocity = { x: f(self.velocity.x + f(v.x * damage)), y: f(self.velocity.y + f(v.y * damage)), z: f(self.velocity.z + f(v.z * damage)) };
  } else {
    const vd = VelocityForDamage(damage, sys);
    gib.velocity = { x: f(self.velocity.x + f(vd.x * vscale)), y: f(self.velocity.y + f(vd.y * vscale)), z: f(self.velocity.z + f(vd.z * vscale)) };
    ClipGibVelocity(gib);
  }

  if (type & GIB_UPRIGHT) {
    gib.touch = ThrowGib_touch;
    gib.flags |= EntityFlags.AlwaysTouch;
  }

  gib.avelocity = { x: sys.rng.frandomMax(600), y: sys.rng.frandomMax(600), z: sys.rng.frandomMax(600) };
  // 3.21 g_misc.c:173-175 does not randomize gib.angles.
  if (sys.ruleset !== 'v321') {
    gib.angles = { x: sys.rng.frandomMax(359), y: sys.rng.frandomMax(359), z: sys.rng.frandomMax(359) };
  }

  gib.think = ThrowGib_think(sys);
  gib.nextthink = sys.timeSeconds + randomTime(sys, 10000, 20000);

  sys.linkentity(gib);

  gib.watertype = sys.pointcontents(gib.origin);
  gib.waterlevel = gib.watertype & MASK_WATER ? 1 : 0;
  return gib;
}

/** RF_NOSHADOW */
const RENDERFX_NOSHADOW = 1 << 13;

export interface GibDef {
  count?: number;
  name: string;
  type?: number;
  scale?: number;
}

/** ThrowGibs: each gib in the list, count times, scaled with the monster. */
export function ThrowGibs(self: Entity, damage: number, gibs: GibDef[], sys: EntitySystem): void {
  // damage is an int32_t in the C: a barrel's 1.5 * dmg / 200 throws its debris at 1, not 1.125
  damage = Math.trunc(damage);
  for (const gib of gibs) {
    for (let i = 0; i < (gib.count ?? 1); i++) ThrowGib(self, gib.name, damage, gib.type ?? GIB_NONE, (gib.scale ?? 1) * (self.scale || 1), sys);
  }
}

/** fire_hit (g_weapon.cpp / 3.21 g_weapon.c): a melee blow at the enemy, if it is in reach. */
export function fire_hit(self: Entity, aimIn: Vec3, damage: number, kick: number, sys: EntitySystem): boolean {
  // id reads self->enemy unchecked; a gib kill with no attacker can clear it mid-swing
  if (!self.enemy) return false;
  if (sys.ruleset === 'v321') {
    const f = Math.fround;
    const dir = fsub(self.enemy.origin, self.origin);
    let range = flength(dir);
    if (range > aimIn.x) return false;

    let aimY = aimIn.y;
    if (aimY > self.mins.x && aimY < self.maxs.x) {
      // the hit is straight on so back the range up to the edge of their bbox
      range = f(range - self.enemy.maxs.x);
    } else {
      // this is a side hit so adjust the "right" value out to the edge of their bbox
      aimY = aimY < 0 ? self.enemy.mins.x : self.enemy.maxs.x;
    }

    // 3.21 g_weapon.c:92 uses unnormalized `dir` in VectorMA(self->s.origin, range, dir, point)
    let point = fma3(self.origin, dir, range);

    const tr = sys.trace(self.origin, null, null, point, self, MASK_SHOT);
    let target = tr.ent ?? sys.world;
    if (tr.fraction < 1) {
      if (!target || !target.takedamage) return false;
      // if it will hit any client/monster then hit the one we wanted to hit
      if ((target.svflags & ServerFlags.Monster) || target.client) target = self.enemy;
    }

    const { forward, right, up } = fAngleVectors(self.angles);
    point = fma3(self.origin, forward, range);
    point = fma3(point, right, aimY);
    point = fma3(point, up, aimIn.z);
    const hitDir = fsub(point, self.enemy.origin);

    // do the damage
    T_Damage(
      target as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable,
      hitDir, point, ZERO_VEC3, damage, Math.trunc(kick / 2), DamageFlags.NO_KNOCKBACK, DamageMod.HIT,
      sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
    );

    if (!(target.svflags & ServerFlags.Monster) && !target.client) return false;

    // do our special form of knockback here
    const center = fadd(self.enemy.absmin, fscale(self.enemy.size, 0.5));
    const v = fnormalized(fsub(center, point));
    self.enemy.velocity = fma3(self.enemy.velocity, v, kick);
    if (self.enemy.velocity.z > 0) self.enemy.groundentity = null;
    return true;
  }

  const enemy = self.enemy!;
  const aim = { ...aimIn };
  // see if enemy is in range
  const range = distanceBetweenBoxes(enemy.absmin, enemy.absmax, self.absmin, self.absmax);
  if (range > aim.x) return false;

  if (!(aim.y > self.mins.x && aim.y < self.maxs.x)) {
    // this is a side hit so adjust the "right" value out to the edge of their bbox
    aim.y = aim.y < 0 ? enemy.mins.x : enemy.maxs.x;
  }

  let point = closestPointToBox(self.origin, enemy.absmin, enemy.absmax);

  // check that we can hit the point on the bbox
  let tr = sys.trace(self.origin, null, null, point, self, MASK_PROJECTILE);
  let hitEnt = tr.ent ?? sys.world;
  if (tr.fraction < 1) {
    if (!hitEnt.takedamage) return false;
    // if it will hit any client/monster then hit the one we wanted to hit
    if (hitEnt.svflags & ServerFlags.Monster || hitEnt.client) hitEnt = enemy;
  }

  // check that we can hit the player from the point
  tr = sys.trace(point, null, null, enemy.origin, self, MASK_PROJECTILE);
  hitEnt = tr.ent ?? sys.world;
  if (tr.fraction < 1) {
    if (!hitEnt.takedamage) return false;
    if (hitEnt.svflags & ServerFlags.Monster || hitEnt.client) hitEnt = enemy;
  }

  // vec3_t is floats: point = origin + forward * range; point += right * aim[1]; point += up * aim[2]
  const { forward, right, up } = fAngleVectors(self.angles);
  point = fadd(fadd(fadd(self.origin, fscale(forward, range)), fscale(right, aim.y)), fscale(up, aim.z));
  const dir = fsub(point, enemy.origin);

  // do the damage
  T_Damage(
    hitEnt as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, dir, point, { x: 0, y: 0, z: 0 }, damage,
    Math.trunc(kick / 2), DamageFlags.NO_KNOCKBACK, DamageMod.HIT, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
  );

  if (!(hitEnt.svflags & ServerFlags.Monster) && !hitEnt.client) return false;

  // do our special form of knockback here
  const v = fnormalized(fsub(fscale(fadd(enemy.absmin, enemy.absmax), 0.5), point));
  enemy.velocity = fadd(enemy.velocity, fscale(v, kick));
  if (enemy.velocity.z > 0) enemy.groundentity = null;
  return true;
}



/** VelocityForDamage (3.21 g_misc.c): two crandoms and a random, scaled by 0.7 under 50 damage, else 1.2. */
function VelocityForDamage321(damage: number, sys: EntitySystem): Vec3 {
  const f = Math.fround;
  const x = f(100.0 * sys.rng.crandom());
  const y = f(100.0 * sys.rng.crandom());
  const z = f(200.0 + 100.0 * sys.rng.frandom());
  const s = damage < 50 ? 0.7 : 1.2;
  return { x: f(x * s), y: f(y * s), z: f(z * s) };
}

/** ClipGibVelocity (3.21 g_misc.c). */
function ClipGibVelocity321(ent: Entity): void {
  const v = ent.velocity;
  ent.velocity = {
    x: v.x < -300 ? -300 : v.x > 300 ? 300 : v.x,
    y: v.y < -300 ? -300 : v.y > 300 ? 300 : v.y,
    z: v.z < 200 ? 200 : v.z > 500 ? 500 : v.z,
  };
}

/** The gib branch most 3.21 monsters share: udeath, two bones, four meat, then the head. */
export function gibOrganic321(self: Entity, damage: number, sys: EntitySystem, attenuation = 1): void {
  sys.sound(self, 2, 'misc/udeath.wav', 1, attenuation, 0); // CHAN_VOICE, ATTN_NORM
  for (let n = 0; n < 2; n++) ThrowGib321(self, 'models/objects/gibs/bone/tris.md2', damage, GIB_NONE, sys);
  for (let n = 0; n < 4; n++) ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, GIB_NONE, sys);
  ThrowHead321(self, 'models/objects/gibs/head2/tris.md2', damage, GIB_NONE, sys);
  self.deadflag = DeadFlag.Dead;
}

/**
 * ThrowGib (3.21 g_misc.c): a gib of `gibname` from the thrower's box. Organic gibs (type 0) toss at half the
 * push, anything else bounces. Draws, in order: three crandoms (origin), VelocityForDamage's three, three
 * randoms (spin), one random (lifetime): 10 draws that keep the generator in step with the C game.
 */
export function ThrowGib321(self: Entity, gibname: string, damage: number, type: number, sys: EntitySystem): Entity {
  const f = Math.fround;
  damage = Math.trunc(damage);
  const gib = sys.spawn();
  const size = { x: f(self.size.x * 0.5), y: f(self.size.y * 0.5), z: f(self.size.z * 0.5) };
  const origin = { x: f(self.absmin.x + size.x), y: f(self.absmin.y + size.y), z: f(self.absmin.z + size.z) };
  gib.origin = {
    x: f(origin.x + sys.rng.crandom() * size.x),
    y: f(origin.y + sys.rng.crandom() * size.y),
    z: f(origin.z + sys.rng.crandom() * size.z),
  };
  gib.model = gibname;
  gib.modelindex = sys.modelIndex(gibname);
  gib.solid = Solid.Not;
  gib.effects |= EntityEffects.Gib;
  gib.flags |= EntityFlags.NoKnockback;
  gib.takedamage = true;
  gib.classname = 'gib';
  gib.die = ThrowGib321_die(sys);
  let vscale: number;
  if (type === GIB_NONE) {
    gib.movetype = MoveType.Toss;
    vscale = 0.5;
  } else {
    gib.movetype = MoveType.Bounce;
    vscale = 1.0;
  }
  const vd = VelocityForDamage321(damage, sys);
  gib.velocity = { x: f(self.velocity.x + f(vscale * vd.x)), y: f(self.velocity.y + f(vscale * vd.y)), z: f(self.velocity.z + f(vscale * vd.z)) };
  ClipGibVelocity321(gib);
  gib.avelocity = { x: f(sys.rng.frandom() * 600), y: f(sys.rng.frandom() * 600), z: f(sys.rng.frandom() * 600) };
  gib.think = ThrowGib321_think(sys);
  gib.nextthink = Math.round((sys.timeSeconds + f(10 + f(sys.rng.frandom() * 10))) * 1000) / 1000;
  sys.linkentity(gib);
  return gib;
}

/** ThrowHead (3.21 g_misc.c): the thrower itself turned into a head: 3 draws for the push, one crandom for the yaw spin, one for the lifetime. */
export function ThrowHead321(self: Entity, gibname: string, damage: number, type: number, sys: EntitySystem): void {
  const f = Math.fround;
  damage = Math.trunc(damage);
  self.skin = 0;
  if (self.monsterinfo) self.monsterinfo.setskin = undefined;
  self.frame = 0;
  self.mins = { x: 0, y: 0, z: 0 };
  self.maxs = { x: 0, y: 0, z: 0 };
  self.modelindex2 = 0;
  self.model = gibname;
  self.modelindex = sys.modelIndex(gibname);
  self.solid = Solid.Not;
  self.effects |= EntityEffects.Gib;
  self.effects &= ~EntityEffects.Flies;
  self.sound = 0;
  self.flags |= EntityFlags.NoKnockback;
  self.svflags &= ~ServerFlags.Monster;
  self.takedamage = true;
  self.die = ThrowHead321_die(sys);
  let vscale: number;
  if (type === GIB_NONE) {
    self.movetype = MoveType.Toss;
    vscale = 0.5;
  } else {
    self.movetype = MoveType.Bounce;
    vscale = 1.0;
  }
  const vd = VelocityForDamage321(damage, sys);
  self.velocity = { x: f(self.velocity.x + f(vscale * vd.x)), y: f(self.velocity.y + f(vscale * vd.y)), z: f(self.velocity.z + f(vscale * vd.z)) };
  ClipGibVelocity321(self);
  self.avelocity = { x: self.avelocity.x, y: f(sys.rng.crandom() * 600), z: self.avelocity.z };
  self.think = ThrowHead321_think(sys);
  self.nextthink = Math.round((sys.timeSeconds + f(10 + f(sys.rng.frandom() * 10))) * 1000) / 1000;
  sys.linkentity(self);
}

/**
 * ThrowDebris (3.21 g_misc.c): a chunk of debris tossed from `origin` along the thrower's velocity plus a
 * random push scaled by `speed`. Seven draws from the game's generator (the push's three crandoms, the
 * spin's three randoms, the lifetime's one), which is what keeps the generator in step with the C game.
 */
export function ThrowDebris321(self: Entity, modelname: string, speed: number, origin: Vec3, sys: EntitySystem): Entity {
  const f = Math.fround;
  const chunk = sys.spawn();
  chunk.origin = { ...origin };
  chunk.model = modelname;
  chunk.modelindex = sys.modelIndex(modelname);
  const v = { x: f(100 * sys.rng.crandom()), y: f(100 * sys.rng.crandom()), z: f(100 + 100 * sys.rng.crandom()) };
  chunk.velocity = { x: f(self.velocity.x + f(f(speed) * v.x)), y: f(self.velocity.y + f(f(speed) * v.y)), z: f(self.velocity.z + f(f(speed) * v.z)) };
  chunk.movetype = MoveType.Bounce;
  chunk.solid = Solid.Not;
  chunk.avelocity = { x: f(sys.rng.frandom() * 600), y: f(sys.rng.frandom() * 600), z: f(sys.rng.frandom() * 600) };
  chunk.think = ThrowDebris321_think(sys);
  chunk.nextthink = Math.round((sys.timeSeconds + (5 + sys.rng.frandom() * 5)) * 1000) / 1000;
  chunk.frame = 0;
  chunk.flags = 0;
  chunk.classname = 'debris';
  chunk.takedamage = true;
  chunk.die = ThrowDebris321_die(sys);
  sys.linkentity(chunk);
  return chunk;
}

/** BossExplode (3.21 m_supertank.c:594-654): shared by boss2 and jorg death sequences. */
export function BossExplode321(self: Entity, sys: EntitySystem): void {
  self.think = BossExplode321_think(sys);
  let orgX = self.origin.x;
  let orgY = self.origin.y;
  const orgZ = Math.fround(self.origin.z + 24 + (sys.rng.irandomUint32() & 15));
  switch (self.count++) {
    case 0:
      orgX = Math.fround(orgX - 24);
      orgY = Math.fround(orgY - 24);
      break;
    case 1:
      orgX = Math.fround(orgX + 24);
      orgY = Math.fround(orgY + 24);
      break;
    case 2:
      orgX = Math.fround(orgX + 24);
      orgY = Math.fround(orgY - 24);
      break;
    case 3:
      orgX = Math.fround(orgX - 24);
      orgY = Math.fround(orgY + 24);
      break;
    case 4:
      orgX = Math.fround(orgX - 48);
      orgY = Math.fround(orgY - 48);
      break;
    case 5:
      orgX = Math.fround(orgX + 48);
      orgY = Math.fround(orgY + 48);
      break;
    case 6:
      orgX = Math.fround(orgX - 48);
      orgY = Math.fround(orgY + 48);
      break;
    case 7:
      orgX = Math.fround(orgX + 48);
      orgY = Math.fround(orgY - 48);
      break;
    case 8:
      self.sound = 0;
      for (let n = 0; n < 4; n++) {
        ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', 500, GIB_NONE, sys);
      }
      for (let n = 0; n < 8; n++) {
        ThrowGib321(self, 'models/objects/gibs/sm_metal/tris.md2', 500, GIB_METALLIC, sys);
      }
      ThrowGib321(self, 'models/objects/gibs/chest/tris.md2', 500, GIB_NONE, sys);
      ThrowHead321(self, 'models/objects/gibs/gear/tris.md2', 500, GIB_METALLIC, sys);
      self.deadflag = DeadFlag.Dead;
      return;
  }

  const org: Vec3 = { x: orgX, y: orgY, z: orgZ };
  sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, org);
  self.nextthink = Math.round((sys.timeSeconds + 0.1) * 1000) / 1000;
}

type Think = (self: Entity, sys: EntitySystem) => void;

/** An mframe_t table: one ai call throughout, a distance per frame and the frame functions by index. */
export function mframes(
  ai: ((self: Entity, dist: number, sys: EntitySystem) => void) | null,
  dists: number | readonly number[],
  thinks: Record<number, Think> = {},
  count = typeof dists === 'number' ? 0 : dists.length,
): MonsterFrame[] {
  return Array.from({ length: count }, (_, i) => ({ ai, dist: typeof dists === 'number' ? dists : dists[i]!, think: thinks[i] ?? null }) as MonsterFrame);
}

/** An mmove_t; the table must have a frame for every frame number. */
export function mmove(firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
}

/**
 * The checkattack 3.21 gives its bosses (Boss2_CheckAttack, Makron_CheckAttack): a clear shot, then
 * a roll by range. Only the chances at near and mid range differ between them.
 */
export function bossCheckAttack321(self: Entity, sys: EntitySystem, nearChance: number, midChance: number): boolean {
  const f = Math.fround;
  const enemy = self.enemy;
  if (!enemy) return false;
  const mi = self.monsterinfo;

  if (enemy.health > 0) {
    const spot1 = { ...self.origin, z: f(self.origin.z + self.viewheight) };
    const spot2 = { ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) };
    const mask = CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_SLIME | CONTENTS_LAVA;
    if (sys.trace(spot1, null, null, spot2, self, mask).ent !== enemy) return false;
  }

  const diff = fsub(enemy.origin, self.origin);
  const dist = flength(diff);
  self.ideal_yaw = vectoyaw(diff, true);

  if (dist < MELEE_DISTANCE_321) {
    mi.attack_state = mi.melee ? AttackState.Melee : AttackState.Missile;
    return true;
  }

  if (!mi.attack) return false;
  if (sys.timeSeconds < (mi.attack_finished ?? 0)) return false;
  if (dist >= 1000) return false;

  const chance = mi.aiflags & AIFlags.StandGround ? 0.4 : dist < 500 ? nearChance : midChance;
  if (sys.rng.frandom() < chance) {
    mi.attack_state = AttackState.Missile;
    mi.attack_finished = sys.timeSeconds + 2 * sys.rng.frandom();
    return true;
  }

  if (self.flags & EntityFlags.Fly) mi.attack_state = sys.rng.frandom() < 0.3 ? AttackState.Sliding : AttackState.Straight;
  return false;
}

/** The rerelease's BossExplode (g_rogue_newai.cpp): a helper entity that sets off explosions over the dying boss. */
export function BossExplode(self: Entity, sys: EntitySystem): void {
  if (self.spawnflags & (1 << 16)) return; // SPAWNFLAG_MONSTER_DEAD: no blowy on deady
  const exploder = sys.spawn();
  exploder.owner = self;
  exploder.count = self.spawn_count;
  exploder.style = self.modelindex;
  exploder.viewheight = 0;
  exploder.think = BossExplode_think(sys);
  exploder.nextthink = sys.timeSeconds + randomTime(sys, 75, 250);
}

// Callbacks entities hold, named so a save can restore them.
const M_FliesOn_think = saveable<NonNullable<Entity['think']>>('entities/monsters/support:M_FliesOn_think', (e) => M_FliesOff(e));
const M_FlyCheck_think = bound('entities/monsters/support:M_FlyCheck_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e, s) => M_FliesOn(e, s ?? sys));
const ThrowGib_die = bound('entities/monsters/support:ThrowGib_die', (sys: EntitySystem): NonNullable<Entity['die']> => (g, _inflictor, _attacker, _damage, _point, mod) => {
    if (mod === DamageMod.CRUSH) sys.free(g);
  });
const ThrowGib_touch = saveable<NonNullable<Entity['touch']>>('entities/monsters/support:ThrowGib_touch', (g, _other, plane) => {
      if ((plane?.normal.z ?? 0) > 0.7) {
        g.angles = { x: Math.min(5, Math.max(-5, g.angles.x)), y: g.angles.y, z: Math.min(5, Math.max(-5, g.angles.z)) };
      }
    });
const ThrowGib_think = bound('entities/monsters/support:ThrowGib_think', (sys: EntitySystem): NonNullable<Entity['think']> => (g) => sys.free(g));
const ThrowGib321_die = bound('entities/monsters/support:ThrowGib321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (g) => sys.free(g));
const ThrowGib321_think = bound('entities/monsters/support:ThrowGib321_think', (sys: EntitySystem): NonNullable<Entity['think']> => (g) => sys.free(g));
const ThrowHead321_die = bound('entities/monsters/support:ThrowHead321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (g) => sys.free(g));
const ThrowHead321_think = bound('entities/monsters/support:ThrowHead321_think', (sys: EntitySystem): NonNullable<Entity['think']> => (g) => sys.free(g));
const ThrowDebris321_think = bound('entities/monsters/support:ThrowDebris321_think', (sys: EntitySystem): NonNullable<Entity['think']> => (g) => sys.free(g));
const ThrowDebris321_die = bound('entities/monsters/support:ThrowDebris321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (g) => sys.free(g));
const BossExplode321_think = bound('entities/monsters/support:BossExplode321_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e, s) => BossExplode321(e, s ?? sys));

saveables('entities/monsters/support', { monster_footstep, monster_done_dodge, monster_duck_down, monster_duck_hold, monster_duck_up, duck_down321, duck_up321, duck_hold321, monster_dead, BossExplode321, BossExplode });

const BossExplode_think = bound('entities/monsters/support:BossExplode_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => {
    const owner = e.owner;
    if (!owner || !owner.inUse || owner.modelindex !== e.style || e.count !== owner.spawn_count) {
      sys.free(e);
      return;
    }
    const f = Math.fround;
    const base = fadd(owner.origin, owner.mins);
    const x = f(base.x + f(sys.rng.frandom() * owner.size.x));
    const y = f(base.y + f(sys.rng.frandom() * owner.size.y));
    const z = f(base.z + f(sys.rng.frandom() * owner.size.z));
    const org = { x, y, z };
    sys.multicast(org, MulticastType.Pvs, ServerCommand.temp_entity, e.viewheight % 3 ? TempEntity.EXPLOSION1_NL : TempEntity.EXPLOSION1, org);
    e.viewheight++;
    e.nextthink = sys.timeSeconds + randomTime(sys, 50, 200);
  });

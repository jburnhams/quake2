/**
 * The stalker, ported whole from the rerelease m_rogue_stalker.cpp: the spider that walks floors and
 * ceilings, spits blaster bolts, claws, pounces, jumps and plays dead to heal. Every move, frame
 * function and random draw is the C's, in the C's order.
 */
import { CONTENTS_SOLID, MASK_MONSTERSOLID, MASK_PROJECTILE, MASK_SOLID, MASK_WATER, type Vec3 } from '@quake2ts/shared';
import { FoundTarget, ai_charge, ai_move, ai_run, ai_stand, ai_walk, visible } from '../../../ai/g_ai.js';
import { AIFlags, AttackState } from '../../../ai/constants.js';
import { walkmonster_start } from '../../../ai/monsterStart.js';
import { M_ChangeYaw } from '../../../ai/m_move.js';
import { BlockedJumpResult, M_CalculatePitchToFire, PredictAim, blocked_checkjump, blocked_checkplat, monster_jump_finished } from '../../../ai/rogue.js';
import { DamageMod } from '../../../combat/damageMods.js';
import { fAngleVectors, fadd, flength, fnormalized, fscale, fsub, fvectoangles } from '../../../fvec.js';
import { DeadFlag, Entity, EntityEffects, MoveType, Solid } from '../../entity.js';
import { fire_blaster2 } from '../../projectiles.js';
import type { SpawnContext, SpawnRegistry } from '../../spawn.js';
import type { EntitySystem } from '../../system.js';
import { MZ2 } from '../flash.js';
import {
  GIB_HEAD,
  GIB_METALLIC,
  GIB_SKINNED,
  GIB_UPRIGHT,
  MELEE_DISTANCE,
  M_AllowSpawn,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  fire_hit,
  mframes,
  mmove,
  monster_dead,
  monster_footstep,
  monster_muzzleflash,
  randomTime,
  timeAfter,
} from '../support.js';
import { saveables, bound } from '../../../save/saveable.js';
import type { PainCallback } from '../../entity.js';
import type { MonsterInfo } from '../../entity.js';

/** m_rogue_stalker.h: the frames this file names. */
const FRAME = {
  idle01: 0, idle21: 20, idle201: 21, idle213: 33, walk01: 34, walk08: 41, jump01: 42, jump04: 45, jump07: 48, run01: 49, run04: 52,
  attack01: 53, attack08: 60, attack11: 61, attack15: 65, pain01: 66, pain04: 69, death01: 70, death09: 78, twitch01: 79, twitch10: 88,
  reactive01: 89, reactive04: 92,
} as const;

const MODEL_SCALE = 1;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

const SPAWNFLAG_STALKER_ONROOF = 8;
const SPAWNFLAG_STALKER_NOJUMPING = 16;

const sound = {
  pain: 'stalker/pain.wav',
  die: 'stalker/death.wav',
  sight: 'stalker/sight.wav',
  punch_hit1: 'stalker/melee1.wav',
  punch_hit2: 'stalker/melee2.wav',
  idle: 'stalker/idle.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;

const f = Math.fround;

const onCeiling = (self: Entity) => self.gravityVector.z > 0;

/** has_valid_enemy */
const has_valid_enemy = (self: Entity) => !!self.enemy && self.enemy.inUse && self.enemy.health >= 1;

/** turn the right way up (or over): angles[2] += 180, wrapped past 360 */
function roll180(self: Entity): void {
  let z = f(self.angles.z + 180);
  if (z > 360) z = f(z - 360);
  self.angles = { ...self.angles, z };
}

function stalker_ok_to_transition(self: Entity, sys: EntitySystem): boolean {
  let max_dist: number;
  let margin: number;

  if (onCeiling(self)) {
    // [Paril-KEX] if we get knocked off the ceiling, always fall downwards
    if (!self.groundentity) return true;
    max_dist = -384;
    margin = f(self.mins.z - 8);
  } else {
    // her stalkers are just better
    max_dist = self.monsterinfo.aiflags & AIFlags.SpawnedWidow ? 256 : 180;
    margin = f(self.maxs.z + 8);
  }

  const up = { ...self.origin, z: f(self.origin.z + max_dist) };
  let trace = sys.trace(self.origin, self.mins, self.maxs, up, self, MASK_MONSTERSOLID);

  if (trace.fraction === 1 || !(trace.contents & CONTENTS_SOLID) || (trace.ent ?? sys.world) !== sys.world) {
    const nz = trace.plane?.normal.z ?? 0;
    if (onCeiling(self)) {
      if (nz < f(0.9)) return false;
    } else if (nz > f(-0.9)) return false;
  }

  const end_height = trace.endpos.z;

  // check the four corners, tracing only to the endpoint of the center trace (vertically).
  const corners: [number, number][] = [
    [self.absmin.x, self.absmin.y],
    [self.absmax.x, self.absmin.y],
    [self.absmax.x, self.absmax.y],
    [self.absmin.x, self.absmax.y],
  ];
  // the first corner's height is taken from the centre trace; the others reuse it
  const z = f(end_height + margin); // give a little margin of error to allow slight inclines
  for (const [x, y] of corners) {
    trace = sys.trace({ x, y, z: self.origin.z }, null, null, { x, y, z }, self, MASK_MONSTERSOLID);
    if (trace.fraction === 1 || !(trace.contents & CONTENTS_SOLID) || (trace.ent ?? sys.world) !== sys.world) return false;
    if (Math.abs(f(f(end_height + margin) - trace.endpos.z)) > 8) return false;
  }

  return true;
}

function stalker_idle_noise(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.idle, 0.5, ATTN_IDLE, 0);
}

const stalker_move_idle = mmove(FRAME.idle01, FRAME.idle21, mframes(ai_stand, 0, { 6: stalker_idle_noise }, 21), stalker_stand);
const stalker_move_idle2 = mmove(FRAME.idle201, FRAME.idle213, mframes(ai_stand, 0, {}, 13), stalker_stand);

function stalker_idle(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, sys.rng.frandom() < f(0.35) ? stalker_move_idle : stalker_move_idle2, sys);
}

const stalker_move_stand = mmove(FRAME.idle01, FRAME.idle21, mframes(ai_stand, 0, { 6: stalker_idle_noise }, 21), stalker_stand);

function stalker_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, sys.rng.frandom() < 0.25 ? stalker_move_stand : stalker_move_idle2, sys);
}

const stalker_move_run = mmove(FRAME.run01, FRAME.run04, mframes(ai_run, [13, 17, 21, 18], { 0: monster_footstep, 2: monster_footstep }), null);

function stalker_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? stalker_move_stand : stalker_move_run, sys);
}

const stalker_move_walk = mmove(
  FRAME.walk01, FRAME.walk08, mframes(ai_walk, [4, 6, 8, 5, 4, 6, 8, 4], { 0: monster_footstep, 4: monster_footstep }), stalker_walk,
);

function stalker_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, stalker_move_walk, sys);
}

// false death
const stalker_move_false_death_end = mmove(FRAME.reactive01, FRAME.reactive04, mframes(ai_move, 0, { 3: monster_footstep }, 4), stalker_run);

function stalker_reactivate(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags &= ~AIFlags.StandGround;
  M_SetAnimation(self, stalker_move_false_death_end, sys);
}

function stalker_heal(self: Entity, sys: EntitySystem): void {
  if (sys.skill === 2) self.health += 2;
  else if (sys.skill === 3) self.health += 3;
  else self.health++;

  self.monsterinfo.setskin?.(self);

  if (self.health >= self.max_health) {
    self.health = self.max_health;
    stalker_reactivate(self, sys);
  }
}

const everyFrame = (think: Think, count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [i, think]));

const stalker_move_false_death = mmove(FRAME.twitch01, FRAME.twitch10, mframes(ai_move, 0, everyFrame(stalker_heal, 10), 10), stalker_false_death);

function stalker_false_death(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, stalker_move_false_death, sys);
}

const stalker_move_false_death_start = mmove(FRAME.death01, FRAME.death09, mframes(ai_move, 0, {}, 9), stalker_false_death);

function stalker_false_death_start(self: Entity, sys: EntitySystem): void {
  self.angles = { ...self.angles, z: 0 };
  self.gravityVector = { x: 0, y: 0, z: -1 };

  self.monsterinfo.aiflags |= AIFlags.StandGround;
  M_SetAnimation(self, stalker_move_false_death_start, sys);
}

const stalker_move_pain = mmove(FRAME.pain01, FRAME.pain04, mframes(ai_move, 0, {}, 4), stalker_run);

function stalker_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (self.deadflag) return;
  if (!self.groundentity) return;

  const move = self.monsterinfo.current_move;
  // if we're reactivating or false dying, ignore the pain.
  if (move === stalker_move_false_death_end || move === stalker_move_false_death_start) return;

  if (move === stalker_move_false_death) {
    stalker_reactivate(self, sys);
    return;
  }

  if (self.health > 0 && self.health < Math.trunc(self.max_health / 4)) {
    if (sys.rng.frandom() < f(0.3)) {
      if (!onCeiling(self) || stalker_ok_to_transition(self, sys)) {
        stalker_false_death_start(self, sys);
        return;
      }
    }
  }

  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 3000);

  sys.sound(self, CHAN_VOICE, sound.pain, 1, ATTN_NORM, 0);

  if (mod === DamageMod.CHAINFIST || damage > 10) {
    // stalker should dodge jump periodically to help avoid damage.
    if (self.groundentity && sys.rng.frandom() < 0.5) stalker_dodge_jump(self, sys);
    else if (M_ShouldReactToPain(self, mod, sys)) M_SetAnimation(self, stalker_move_pain, sys);
  }
}

function stalker_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

// attacks
function stalker_shoot_attack(self: Entity, sys: EntitySystem): void {
  if (!has_valid_enemy(self)) return;

  if (self.groundentity && sys.rng.frandom() < f(0.33)) {
    const dist = flength(fsub(self.enemy!.origin, self.origin));
    if (dist > 256 || sys.rng.frandom() < 0.5) stalker_do_pounce(self, self.enemy!.origin, sys);
    else stalker_jump_straightup(self, sys);
  }

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, { x: 24, y: 0, z: 6 }, forward, right);
  const enemy = self.enemy!;

  let dir = fsub(enemy.origin, start);
  let end: Vec3;
  if (sys.rng.frandom() < f(0.3)) {
    const aim = PredictAim(sys, self, enemy, start, 1000, true, 0);
    dir = aim.aimdir;
    end = aim.aimpoint;
  } else end = { ...enemy.origin };

  const trace = sys.trace(start, null, null, end, self, MASK_PROJECTILE);
  if (trace.ent === enemy || (trace.ent ?? sys.world) === sys.world) {
    dir = fnormalized(dir);
    fire_blaster2(sys, self, start, dir, 5, 800, EntityEffects.Blaster);
    monster_muzzleflash(self, start, MZ2.STALKER_BLASTER, sys);
  }
}

function stalker_shoot_attack2(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < 0.5) stalker_shoot_attack(self, sys);
}

const stalker_move_shoot = mmove(
  FRAME.run01, FRAME.run04, mframes(ai_charge, [13, 17, 21, 18], { 1: stalker_shoot_attack, 3: stalker_shoot_attack2 }), stalker_run,
);

function stalker_attack_ranged(self: Entity, sys: EntitySystem): void {
  if (!has_valid_enemy(self)) return;

  // PMM - circle strafe stuff
  if (sys.rng.frandom() > 0.5) {
    self.monsterinfo.attack_state = AttackState.Straight;
  } else {
    if (sys.rng.frandom() <= 0.5) self.monsterinfo.lefty = self.monsterinfo.lefty ? 0 : 1; // switch directions
    self.monsterinfo.attack_state = AttackState.Sliding;
  }
  M_SetAnimation(self, stalker_move_shoot, sys);
}

// close combat
function stalker_swing_attack(self: Entity, sys: EntitySystem): void {
  if (fire_hit(self, { x: MELEE_DISTANCE, y: 0, z: 0 }, sys.rng.irandomRange(5, 10), 50, sys)) {
    const hit = self.frame < FRAME.attack08 ? sound.punch_hit2 : sound.punch_hit1;
    sys.sound(self, CHAN_WEAPON, hit, 1, ATTN_NORM, 0);
  } else self.monsterinfo.melee_debounce_time = timeAfter(sys, 800);
}

const stalker_move_swing_l = mmove(
  FRAME.attack01, FRAME.attack08,
  mframes(ai_charge, [2, 4, 6, 10, 5, 5, 5, 5], { 3: monster_footstep, 4: stalker_swing_attack, 7: monster_footstep }),
  stalker_run,
);

const stalker_move_swing_r = mmove(
  FRAME.attack11, FRAME.attack15,
  mframes(ai_charge, [4, 6, 6, 10, 5], { 1: monster_footstep, 2: stalker_swing_attack, 4: monster_footstep }),
  stalker_run,
);

function stalker_attack_melee(self: Entity, sys: EntitySystem): void {
  if (!has_valid_enemy(self)) return;
  M_SetAnimation(self, sys.rng.frandom() < 0.5 ? stalker_move_swing_l : stalker_move_swing_r, sys);
}

// pounce
function stalker_check_lz(self: Entity, target: Entity, dest: Vec3, sys: EntitySystem): boolean {
  if (sys.pointcontents(dest) & MASK_WATER || target.waterlevel) return false;
  if (!target.groundentity) return false;

  // the corners of the player's box, not offset by their origin: as the C has it
  const enemy = self.enemy!;
  const z = f(enemy.mins.z - 0.25);
  const corners: [number, number][] = [
    [enemy.mins.x, enemy.mins.y],
    [enemy.maxs.x, enemy.mins.y],
    [enemy.maxs.x, enemy.maxs.y],
    [enemy.mins.x, enemy.maxs.y],
  ];
  return corners.every(([x, y]) => !!(sys.pointcontents({ x, y, z }) & MASK_SOLID));
}

function stalker_do_pounce(self: Entity, dest: Vec3, sys: EntitySystem): boolean {
  let velocity = f(400.1);

  // don't pounce when we're on the ceiling
  if (onCeiling(self)) return false;
  if (!stalker_check_lz(self, self.enemy!, dest, sys)) return false;

  const dist = fsub(dest, self.origin);

  // make sure we're pointing in that direction 15deg margin of error.
  const jumpAngles = fvectoangles(dist);
  if (Math.abs(f(jumpAngles.y - self.angles.y)) > 45) return false; // not facing the player...
  if (Number.isNaN(jumpAngles.y)) return false;

  self.ideal_yaw = jumpAngles.y;
  M_ChangeYaw(self, sys);

  const length = flength(dist);
  if (length > 450) return false; // can't jump that far...

  const jumpLZ = { ...dest };
  let dir = fnormalized(dist);

  // find a valid angle/velocity combination
  while (velocity <= 800) {
    const pitched = M_CalculatePitchToFire(sys, self, jumpLZ, self.origin, dir, velocity, 3, false, true);
    if (pitched) {
      dir = pitched.aimDir;
      break;
    }
    velocity = f(velocity + 200);
  }

  // nothing found
  if (velocity > 800) return false;

  self.velocity = fscale(dir, velocity);
  return true;
}

// dodge
function stalker_jump_straightup(self: Entity, sys: EntitySystem): void {
  if (self.deadflag) return;

  if (onCeiling(self)) {
    if (stalker_ok_to_transition(self, sys)) {
      self.gravityVector = { ...self.gravityVector, z: -1 };
      roll180(self);
      self.groundentity = null;
    }
  } else if (self.groundentity) {
    const x = f(self.velocity.x + f(sys.rng.crandom() * 5));
    const y = f(self.velocity.y + f(sys.rng.crandom() * 5));
    self.velocity = { x, y, z: f(self.velocity.z + f(-400 * self.gravityVector.z)) };
    if (stalker_ok_to_transition(self, sys)) {
      self.gravityVector = { ...self.gravityVector, z: 1 };
      self.angles = { ...self.angles, z: 180 };
      self.groundentity = null;
    }
  }
}

const stalker_move_jump_straightup = mmove(
  FRAME.jump04, FRAME.jump07,
  mframes(ai_move, [1, 1, -1, -1], { 0: stalker_jump_straightup, 1: stalker_jump_wait_land, 2: monster_footstep }),
  stalker_run,
);

function stalker_dodge_jump(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, stalker_move_jump_straightup, sys);
}

function stalker_dodge(self: Entity, attacker: Entity, eta: number, sys: EntitySystem): void {
  if (!self.groundentity || self.health <= 0) return;

  if (!self.enemy) {
    self.enemy = attacker;
    FoundTarget(self, sys);
    return;
  }

  // PMM - don't bother if it's going to hit anyway
  if (eta < sys.frameTimeSeconds || eta > 5) return;

  if (self.timestamp > sys.timeSeconds) return;

  self.timestamp = timeAfter(sys, randomTime(sys, 1000, 5000) * 1000);
  // this will override the foundtarget call of stalker_run
  stalker_dodge_jump(self, sys);
}

// jump onto / off of things
function stalker_leap(self: Entity, forwardSpeed: number, upSpeed: number): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, forwardSpeed));
  self.velocity = fadd(self.velocity, fscale(up, upSpeed));
}

const stalker_jump_down: Think = (self) => stalker_leap(self, 100, 300);
const stalker_jump_up: Think = (self) => stalker_leap(self, 200, 450);

function stalker_jump_wait_land(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < f(0.4) && sys.timeSeconds >= (self.monsterinfo.attack_finished ?? 0)) {
    self.monsterinfo.attack_finished = timeAfter(sys, 300);
    stalker_shoot_attack(self, sys);
  }

  if (!self.groundentity) {
    self.gravity = f(1.3);
    self.monsterinfo.nextframe = self.frame;

    if (monster_jump_finished(sys, self)) {
      self.gravity = 1;
      self.monsterinfo.nextframe = self.frame + 1;
    }
  } else {
    self.gravity = 1;
    self.monsterinfo.nextframe = self.frame + 1;
  }
}

const jumpThinks = (leap: Think) => ({ 4: leap, 5: stalker_jump_wait_land, 6: monster_footstep });
const stalker_move_jump_up = mmove(FRAME.jump01, FRAME.jump07, mframes(ai_move, [-8, -8, -8, -8, 0, 0, 0], jumpThinks(stalker_jump_up)), stalker_run);
const stalker_move_jump_down = mmove(FRAME.jump01, FRAME.jump07, mframes(ai_move, 0, jumpThinks(stalker_jump_down), 7), stalker_run);

function stalker_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  if (!has_valid_enemy(self)) return false;

  if (!onCeiling(self)) {
    const result = blocked_checkjump(sys, self, dist);
    if (result !== BlockedJumpResult.NO_JUMP) {
      if (result !== BlockedJumpResult.JUMP_TURN && self.enemy) {
        M_SetAnimation(self, result === BlockedJumpResult.JUMP_JUMP_UP ? stalker_move_jump_up : stalker_move_jump_down, sys);
      }
      return true;
    }

    if (blocked_checkplat(sys, self, dist)) return true;

    if (visible(self, self.enemy!, sys) && sys.rng.frandom() < f(0.1)) {
      stalker_do_pounce(self, self.enemy!.origin, sys);
      return true;
    }
  } else if (stalker_ok_to_transition(self, sys)) {
    self.gravityVector = { ...self.gravityVector, z: -1 };
    roll180(self);
    self.groundentity = null;
    return true;
  }

  return false;
}

// [Paril-KEX] quick patch-job to fix stalkers endlessly floating up into the sky
function stalker_physics_change(self: Entity): void {
  if (onCeiling(self) && !self.groundentity) {
    self.gravityVector = { ...self.gravityVector, z: -1 };
    roll180(self);
  }
}

// death
function stalker_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -28, y: -28, z: -18 };
  self.maxs = { x: 28, y: 28, z: -4 };
  monster_dead(self, sys);
}

const stalker_move_death = mmove(
  FRAME.death01, FRAME.death09, mframes(ai_move, [0, -5, -10, -20, -10, -10, -5, -5, 0], { 8: monster_footstep }), stalker_dead,
);

function stalker_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  // dude bit it, make him fall!
  self.movetype = MoveType.Toss;
  self.angles = { ...self.angles, z: 0 };
  self.gravityVector = { x: 0, y: 0, z: -1 };

  if (M_CheckGib(self, mod)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);

    self.skin = Math.trunc(self.skin / 2);

    ThrowGibs(self, damage, [
      { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
      { count: 2, name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
      { name: 'models/monsters/stalker/gibs/bodya.md2', type: GIB_SKINNED },
      { name: 'models/monsters/stalker/gibs/bodyb.md2', type: GIB_SKINNED },
      { count: 2, name: 'models/monsters/stalker/gibs/claw.md2', type: GIB_SKINNED | GIB_UPRIGHT },
      { count: 2, name: 'models/monsters/stalker/gibs/leg.md2', type: GIB_SKINNED | GIB_UPRIGHT },
      { count: 2, name: 'models/monsters/stalker/gibs/foot.md2', type: GIB_SKINNED },
      { name: 'models/monsters/stalker/gibs/head.md2', type: GIB_SKINNED | GIB_HEAD },
    ], sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_VOICE, sound.die, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  M_SetAnimation(self, stalker_move_death, sys);
}

/** QUAKED monster_stalker (1 .5 0) (-28 -28 -18) (28 28 18) Ambush Trigger_Spawn Sight OnRoof NoJumping */
export function SP_monster_stalker(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  for (const s of Object.values(sound)) sys.soundIndex(s);

  // PMM - precache bolt2
  sys.modelIndex('models/objects/laser/tris.md2');

  self.model = 'models/monsters/stalker/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  for (const gib of ['bodya', 'bodyb', 'claw', 'foot', 'head', 'leg']) sys.modelIndex(`models/monsters/stalker/gibs/${gib}.md2`);

  self.mins = { x: -28, y: -28, z: -18 };
  self.maxs = { x: 28, y: 28, z: 18 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  self.health = Math.trunc(f(250 * context.health_multiplier));
  self.gib_health = -50;
  self.mass = 250;

  self.pain = SP_monster_stalker_pain(sys);
  self.die = SP_monster_stalker_die(sys);

  const mi = self.monsterinfo;
  mi.stand = SP_monster_stalker_stand(sys);
  mi.walk = SP_monster_stalker_walk(sys);
  mi.run = SP_monster_stalker_run(sys);
  mi.attack = SP_monster_stalker_attack(sys);
  mi.sight = SP_monster_stalker_sight(sys);
  mi.idle = SP_monster_stalker_idle(sys);
  mi.dodge = SP_monster_stalker_dodge(sys);
  mi.blocked = SP_monster_stalker_blocked(sys);
  mi.melee = SP_monster_stalker_melee(sys);
  mi.setskin = stalker_setskin;
  mi.physics_change = stalker_physics_change;

  sys.linkentity(self);

  M_SetAnimation(self, stalker_move_stand, sys);
  mi.scale = MODEL_SCALE;

  if (self.spawnflags & SPAWNFLAG_STALKER_ONROOF) {
    self.angles = { ...self.angles, z: 180 };
    self.gravityVector = { ...self.gravityVector, z: 1 };
  }

  mi.can_jump = !(self.spawnflags & SPAWNFLAG_STALKER_NOJUMPING);
  mi.drop_height = 256;
  mi.jump_height = 68;

  walkmonster_start(self, sys);
}

export function registerStalkerSpawns(registry: SpawnRegistry): void {
  registry.register('monster_stalker', SP_monster_stalker);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_stalker_pain = bound('entities/monsters/rogue/stalker:SP_monster_stalker_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => stalker_pain(s, damage, mod, sys));
const SP_monster_stalker_die = bound('entities/monsters/rogue/stalker:SP_monster_stalker_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => stalker_die(s, damage, mod, sys));
const SP_monster_stalker_stand = bound('entities/monsters/rogue/stalker:SP_monster_stalker_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => stalker_stand(s, sys));
const SP_monster_stalker_walk = bound('entities/monsters/rogue/stalker:SP_monster_stalker_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => stalker_walk(s, sys));
const SP_monster_stalker_run = bound('entities/monsters/rogue/stalker:SP_monster_stalker_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => stalker_run(s, sys));
const SP_monster_stalker_attack = bound('entities/monsters/rogue/stalker:SP_monster_stalker_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => stalker_attack_ranged(s, sys));
const SP_monster_stalker_sight = bound('entities/monsters/rogue/stalker:SP_monster_stalker_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => sys.sound(s, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0));
const SP_monster_stalker_idle = bound('entities/monsters/rogue/stalker:SP_monster_stalker_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => stalker_idle(s, sys));
const SP_monster_stalker_dodge = bound('entities/monsters/rogue/stalker:SP_monster_stalker_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta) => stalker_dodge(s, attacker, eta, sys));
const SP_monster_stalker_blocked = bound('entities/monsters/rogue/stalker:SP_monster_stalker_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => stalker_blocked(s, dist, sys));
const SP_monster_stalker_melee = bound('entities/monsters/rogue/stalker:SP_monster_stalker_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => stalker_attack_melee(s, sys));

saveables('entities/monsters/rogue/stalker', { stalker_idle_noise, stalker_stand, stalker_run, stalker_walk, stalker_heal, stalker_false_death, stalker_setskin, stalker_shoot_attack, stalker_shoot_attack2, stalker_swing_attack, stalker_jump_straightup, stalker_jump_down, stalker_jump_up, stalker_jump_wait_land, stalker_physics_change, stalker_dead, SP_monster_stalker, stalker_move_idle, stalker_move_idle2, stalker_move_stand, stalker_move_run, stalker_move_walk, stalker_move_false_death_end, stalker_move_false_death, stalker_move_false_death_start, stalker_move_pain, stalker_move_shoot, stalker_move_swing_l, stalker_move_swing_r, stalker_move_jump_straightup, stalker_move_jump_up, stalker_move_jump_down, stalker_move_death });

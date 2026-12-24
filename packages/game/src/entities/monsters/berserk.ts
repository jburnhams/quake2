/**
 * The berserker, ported whole from the rerelease m_berserk.cpp: stand and fidget, walk and run,
 * the spike and club swings, the swing on the run, the leap that slams down with radius damage
 * (T_SlamRadiusDamage), jumps, the forward dive it rarely uses to dodge, pain and death. Every
 * move, frame function and random draw is the C's, in the C's order.
 */
import { MASK_SOLID, ServerCommand, TempEntity, closestPointToBox, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_NEAR } from '../../ai/constants.js';
import { vectoyaw } from '../../ai/m_move.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { BlockedJumpResult, PredictAim, blocked_checkjump, blocked_checkplat, monster_jump_finished } from '../../ai/rogue.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { CanDamage, findradius } from '../../combat/radius.js';
import { fAngleVectors, fadd, flength, fnormalized, fscale, fsub } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { DeadFlag, Entity, EntityFlags, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import {
  GIB_HEAD,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_AllowSpawn,
  M_CheckGib,
  M_MonsterDodge,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  MELEE_DISTANCE,
  ThrowGib321,
  ThrowGibs,
  ThrowHead321,
  brandom,
  fire_hit,
  monster_dead,
  monster_done_dodge,
  monster_duck_down,
  monster_duck_hold,
  monster_duck_up,
  monster_footstep,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const f = Math.fround;

/** m_berserk.h: the frames this file names. */
const FRAME = {
  stand1: 0, stand5: 4, standb1: 5, standb20: 24, walkc1: 25, walkc11: 35, run1: 36, run6: 41, att_c1: 76, att_c8: 83, att_c9: 84,
  att_c20: 95, r_att1: 110, r_att13: 122, r_att18: 127, slam1: 146, slam3: 148, slam5: 150, slam18: 163, slam23: 168, duck1: 169,
  duck10: 178, fall2: 180, fall18: 196, painc1: 199, painc4: 202, painb1: 203, painb20: 222, death1: 223, death13: 235, deathc1: 236,
  deathc8: 243, jump1: 244, jump9: 252,
} as const;

const MODEL_SCALE = 1;

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

/** COMBAT_MELEE */
const COMBAT_MELEE = 1;

const SPAWNFLAG_BERSERK_NOJUMPING = 8;

const sound = {
  pain: 'berserk/berpain2.wav',
  die: 'berserk/berdeth2.wav',
  idle: 'berserk/beridle1.wav',
  idle2: 'berserk/idle.wav',
  punch: 'berserk/attack.wav',
  search: 'berserk/bersrch1.wav',
  sight: 'berserk/sight.wav',
  thud: 'mutant/thud1.wav',
  explod: 'world/explod2.wav',
  jump: 'berserk/jump.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = ((self: Entity, dist: number, sys: EntitySystem) => void) | null;

const fr = (ai: Ai, dist = 0, think?: Think | null): MonsterFrame => ({ ai, dist, think: think ?? null }) as MonsterFrame;
const zeros = (n: number) => new Array<number>(n).fill(0);
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`berserk move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
};
const runEnd: Think = (s, sys) => berserk_run(s, sys);

function berserk_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

function berserk_search(self: Entity, sys: EntitySystem): void {
  // 3.21 m_berserk.c:44 plays sound_search unconditionally without consuming RNG.
  if (sys.ruleset === 'v321') {
    sys.sound(self, CHAN_VOICE, sound.search, 1, ATTN_NORM, 0);
    return;
  }
  if (brandom(sys)) sys.sound(self, CHAN_VOICE, sound.idle2, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.search, 1, ATTN_NORM, 0);
}

//
// stand, walk and run
//

const berserk_move_stand = move(FRAME.stand1, FRAME.stand5, ofDists(ai_stand, zeros(5), { 0: (s, sys) => berserk_fidget(s, sys) }), null);

function berserk_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, berserk_move_stand, sys);
}

const berserk_move_stand_fidget = move(FRAME.standb1, FRAME.standb20, ofDists(ai_stand, zeros(20)), (s, sys) => berserk_stand(s, sys));

function berserk_fidget(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) return;
  else if (sys.ruleset !== 'v321' && self.enemy) return;
  if (sys.rng.frandom() > f(0.15)) return;
  M_SetAnimation(self, berserk_move_stand_fidget, sys);
  sys.sound(self, CHAN_WEAPON, sound.idle, 1, ATTN_IDLE, 0);
}

const berserk_move_walk = move(
  FRAME.walkc1,
  FRAME.walkc11,
  ofDists(ai_walk, [9.1, 6.3, 4.9, 6.7, 6.0, 8.2, 7.2, 6.1, 4.9, 4.7, 4.7].map(f), { 3: monster_footstep, 9: monster_footstep }),
  null,
);

function berserk_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, berserk_move_walk, sys);
}

const berserk_move_run1 = move(FRAME.run1, FRAME.run6, ofDists(ai_run, [21, 11, 21, 25, 18, 19], { 1: monster_footstep, 3: monster_done_dodge, 4: monster_footstep }), null);

function berserk_run(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);
  if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, berserk_move_stand, sys);
  else M_SetAnimation(self, berserk_move_run1, sys);
}

//
// melee
//

function berserk_attack_spike(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // 3.21 m_berserk.c:170-174 (g_local.h:80 MELEE_DISTANCE = 80).
    const aim = { x: 80, y: 0, z: -24 };
    fire_hit(self, aim, sys.rng.irandomRange(15, 21), 400, sys);
    return;
  }
  const aim = { x: MELEE_DISTANCE, y: 0, z: -24 };
  // Faster attack -- upwards and backwards
  if (!fire_hit(self, aim, sys.rng.irandomRange(5, 11), 80, sys)) self.monsterinfo.melee_debounce_time = sys.timeSeconds + 1.2;
}

function berserk_swing(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.punch, 1, ATTN_NORM, 0);
}

const berserk_move_attack_spike = move(FRAME.att_c1, FRAME.att_c8, ofDists(ai_charge, zeros(8), { 2: berserk_swing, 3: berserk_attack_spike }), runEnd);

function berserk_attack_club(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // 3.21 m_berserk.c:196-202 (g_local.h:80 MELEE_DISTANCE = 80).
    const aim = { x: 80, y: self.mins.x, z: -4 };
    fire_hit(self, aim, sys.rng.irandomRange(5, 11), 400, sys);
    return;
  }
  const aim = { x: MELEE_DISTANCE, y: self.mins.x, z: -4 };
  // Slower attack
  if (!fire_hit(self, aim, sys.rng.irandomRange(15, 21), 400, sys)) self.monsterinfo.melee_debounce_time = sys.timeSeconds + 2.5;
}

const berserk_move_attack_club = move(
  FRAME.att_c9,
  FRAME.att_c20,
  ofDists(ai_charge, zeros(12), { 2: monster_footstep, 4: berserk_swing, 6: berserk_attack_club }),
  runEnd,
);

/** 3.21 m_berserk.c:204-218: club impact at frame index 8 and no footstep at index 2. */
const berserk_move_attack_club_v321 = move(
  FRAME.att_c9,
  FRAME.att_c20,
  ofDists(ai_charge, zeros(12), { 4: berserk_swing, 8: berserk_attack_club }),
  runEnd,
);

/** T_SlamRadiusDamage: damage and kick falling off with the square of the distance; players in the air are spared. */
export function T_SlamRadiusDamage(
  pointIn: Vec3, inflictor: Entity, attacker: Entity, damage: number, kick: number, ignore: Entity | null, radius: number, mod: DamageMod,
  sys: EntitySystem,
): void {
  const point = { ...pointIn };
  for (const ent of findradius(inflictor.origin, f(radius * 2), sys)) {
    if (ent === ignore) continue;
    if (!ent.takedamage) continue;
    if (!CanDamage(ent, inflictor, sys)) continue;
    // don't hit players in mid air
    if (ent.client && !ent.groundentity) continue;

    const v = fsub(closestPointToBox(point, fadd(ent.origin, ent.mins), fadd(ent.origin, ent.maxs)), point);

    // calculate contribution amount
    let amount = Math.min(1, f(1 - f(flength(v) / radius)));
    // too far away
    if (amount <= 0) continue;
    amount = f(amount * amount);

    // damage & kick are exponentially scaled
    const points = Math.max(1, f(damage * amount));
    const dir = fnormalized(fsub(ent.origin, point));

    // keep the point at their feet so they always get knocked up
    point.z = ent.absmin.z;
    T_Damage(ent as unknown as Damageable, inflictor as unknown as Damageable, attacker as unknown as Damageable, dir, { ...point }, dir,
      Math.trunc(points), Math.trunc(f(kick * amount)), DamageFlags.RADIUS, mod, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);

    if (ent.client) ent.velocity = { ...ent.velocity, z: Math.max(270, ent.velocity.z) };
  }
}

function berserk_attack_slam(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.thud, 1, ATTN_NORM, 0);
  sys.sound(self, CHAN_AUTO, sound.explod, f(0.75), ATTN_NORM, 0);
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, { x: 20, y: f(-14.3), z: -21 }, forward, right, sys);
  const tr = sys.trace(self.origin, null, null, start, self, MASK_SOLID);
  sys.multicast(tr.endpos, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BERSERK_SLAM, tr.endpos, { x: 0, y: 0, z: 1 });
  self.gravity = 1;
  self.velocity = { x: 0, y: 0, z: 0 };
  self.flags |= EntityFlags.KillVelocity;

  T_SlamRadiusDamage(tr.endpos, self, self, 8, 300, self, 165, DamageMod.UNKNOWN, sys);
}

function berserk_jump_touch(self: Entity, sys: EntitySystem): void {
  if (self.health <= 0) {
    self.touch = undefined;
    return;
  }
  if (self.groundentity) {
    self.frame = FRAME.slam18;
    if (self.touch) berserk_attack_slam(self, sys);
    self.touch = undefined;
  }
}

function berserk_high_gravity(self: Entity, sys: EntitySystem): void {
  const g = sys.levelGravity;
  if (self.velocity.z < 0) self.gravity = f(f(2.25) * f(800 / g));
  else self.gravity = f(f(5.25) * f(800 / g));
}

function berserk_jump_takeoff(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;

  // immediately turn to where we need to go
  const length = flength(fsub(self.origin, enemy.origin));
  const fwd_speed = f(length * f(1.95));
  const { aimdir } = PredictAim(sys, self, enemy, self.origin, fwd_speed, false, 0);
  self.angles = { ...self.angles, y: vectoyaw(aimdir) };
  const { forward } = fAngleVectors(self.angles);
  self.origin = { ...self.origin, z: f(self.origin.z + 1) };
  self.velocity = { ...fscale(forward, fwd_speed), z: 450 };
  self.groundentity = null;
  self.monsterinfo.aiflags |= AIFlags.Ducked;
  self.monsterinfo.attack_finished = Math.round((sys.timeSeconds + 3) * 1000) / 1000;
  self.touch = berserk_jump_takeoff_touch(sys);
  berserk_high_gravity(self, sys);
}

function berserk_check_landing(self: Entity, sys: EntitySystem): void {
  berserk_high_gravity(self, sys);

  if (self.groundentity) {
    self.monsterinfo.attack_finished = 0;
    self.monsterinfo.unduck?.(self);
    self.frame = FRAME.slam18;
    if (self.touch) {
      berserk_attack_slam(self, sys);
      self.touch = undefined;
    }
    self.flags &= ~EntityFlags.KillVelocity;
    return;
  }

  if (sys.timeSeconds > (self.monsterinfo.attack_finished ?? 0)) self.monsterinfo.nextframe = FRAME.slam3;
  else self.monsterinfo.nextframe = FRAME.slam5;
}

const berserk_move_attack_strike = move(
  FRAME.slam1,
  FRAME.slam23,
  [
    fr(ai_charge),
    fr(ai_charge),
    ...ofDists(ai_move, zeros(21), {
      0: berserk_jump_takeoff,
      1: berserk_high_gravity,
      2: berserk_check_landing,
      3: monster_footstep,
      5: monster_footstep,
      20: monster_footstep,
    }),
  ],
  runEnd,
);

function berserk_melee(self: Entity, sys: EntitySystem): void {
  if ((self.monsterinfo.melee_debounce_time ?? 0) > sys.timeSeconds) return;
  // if we're *almost* ready to land down the hammer from run-attack, don't switch us
  else if (self.monsterinfo.current_move === berserk_move_run_attack1 && self.frame >= FRAME.r_att13) {
    self.monsterinfo.attack_state = AttackState.Straight;
    self.monsterinfo.attack_finished = 0;
    return;
  }

  monster_done_dodge(self);

  if (brandom(sys)) M_SetAnimation(self, berserk_move_attack_spike, sys);
  else M_SetAnimation(self, sys.ruleset === 'v321' ? berserk_move_attack_club_v321 : berserk_move_attack_club, sys);
}

function berserk_run_attack_speed(self: Entity): void {
  if (self.enemy && range_to(self, self.enemy) < MELEE_DISTANCE) {
    self.monsterinfo.nextframe = self.frame + 6;
    monster_done_dodge(self);
  }
}

function berserk_run_swing(self: Entity, sys: EntitySystem): void {
  berserk_swing(self, sys);
  self.monsterinfo.melee_debounce_time = sys.timeSeconds + 0.6;
  if (self.monsterinfo.attack_state === AttackState.Sliding) {
    self.monsterinfo.attack_state = AttackState.Straight;
    monster_done_dodge(self);
  }
}

const berserk_move_run_attack1: MonsterMove = move(
  FRAME.r_att1,
  FRAME.r_att18,
  ofDists(ai_run, [21, 11, 21, 25, 18, 19, 21, 11, 21, 25, 18, 19, 21, 11, 21, 25, 18, 19], {
    0: berserk_run_attack_speed,
    1: (s) => {
      berserk_run_attack_speed(s);
      monster_footstep(s);
    },
    2: berserk_run_attack_speed,
    3: (s) => {
      berserk_run_attack_speed(s);
      monster_done_dodge(s);
    },
    4: (s) => {
      berserk_run_attack_speed(s);
      monster_footstep(s);
    },
    5: berserk_run_attack_speed,
    7: monster_footstep,
    10: monster_footstep,
    12: berserk_run_swing,
    13: monster_footstep,
    16: monster_footstep,
    17: berserk_attack_club,
  }),
  runEnd,
);

function berserk_attack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy!;
  if ((self.monsterinfo.melee_debounce_time ?? 0) <= sys.timeSeconds && range_to(self, enemy) < MELEE_DISTANCE) berserk_melee(self, sys);
  // only jump if they are far enough away for it to make sense (otherwise
  // it gets annoying to have them keep hopping over and over again)
  else if (!(self.spawnflags & SPAWNFLAG_BERSERK_NOJUMPING) && self.timestamp < sys.timeSeconds && brandom(sys) && range_to(self, enemy) > 150) {
    M_SetAnimation(self, berserk_move_attack_strike, sys);
    // don't do this for a while, otherwise we just keep doing it
    sys.sound(self, CHAN_WEAPON, sound.jump, 1, ATTN_NORM, 0);
    self.timestamp = sys.timeSeconds + 5;
  } else if (self.monsterinfo.current_move === berserk_move_run1 && range_to(self, enemy) <= RANGE_NEAR) {
    M_SetAnimation(self, berserk_move_run_attack1, sys);
    self.monsterinfo.nextframe = FRAME.r_att1 + (self.frame - FRAME.run1) + 1;
  }
}

//
// pain and death
//

const berserk_move_pain1 = move(FRAME.painc1, FRAME.painc4, ofDists(ai_move, zeros(4)), runEnd);
const berserk_move_pain2 = move(FRAME.painb1, FRAME.painb20, ofDists(ai_move, zeros(20), { 4: monster_footstep, 13: monster_footstep, 19: monster_footstep }), runEnd);

function berserk_pain(self: Entity, _other: Entity | null, _kick: number, damage: number, mod: DamageMod, sys: EntitySystem): void {
  // if we're jumping, don't pain
  const m = self.monsterinfo.current_move;
  if (m === berserk_move_jump || m === berserk_move_jump2 || m === berserk_move_attack_strike) return;

  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = sys.timeSeconds + 3;
  sys.sound(self, CHAN_VOICE, sound.pain, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  monster_done_dodge(self);

  const lightPain = sys.ruleset === 'v321' ? damage < 20 : damage <= 50;
  if (lightPain || sys.rng.frandom() < 0.5) M_SetAnimation(self, berserk_move_pain1, sys);
  else M_SetAnimation(self, berserk_move_pain2, sys);
}

function berserk_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function berserk_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  monster_dead(self, sys);
}

function berserk_shrink(self: Entity, sys: EntitySystem): void {
  // a rerelease addition: 3.21 corpses keep their box until the death move ends
  if (sys.ruleset === 'v321') return;
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const berserk_move_death1 = move(FRAME.death1, FRAME.death13, ofDists(ai_move, zeros(13), { 4: monster_footstep, 6: berserk_shrink }), berserk_dead);
const berserk_move_death2 = move(FRAME.deathc1, FRAME.deathc8, ofDists(ai_move, zeros(8), { 3: berserk_shrink, 4: monster_footstep }), berserk_dead);

function berserk_die(self: Entity, _inflictor: Entity | null, _attacker: Entity | null, damage: number, _point: Vec3, mod: DamageMod, sys: EntitySystem): void {
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    if (sys.ruleset === 'v321') {
      // 3.21 m_berserk.c:385-395: 2x bone + 4x sm_meat + head2 (retained).
      for (let n = 0; n < 2; n++) ThrowGib321(self, 'models/objects/gibs/bone/tris.md2', damage, 0, sys);
      for (let n = 0; n < 4; n++) ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, 0, sys);
      ThrowHead321(self, 'models/objects/gibs/head2/tris.md2', damage, 0, sys);
      self.deadflag = DeadFlag.Dead;
      return;
    }
    self.skin = 0;
    ThrowGibs(self, damage, [
      { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
      { count: 3, name: 'models/objects/gibs/sm_meat/tris.md2' },
      { count: 1, name: 'models/objects/gibs/gear/tris.md2' },
      { name: 'models/monsters/berserk/gibs/chest.md2', type: GIB_SKINNED },
      { name: 'models/monsters/berserk/gibs/hammer.md2', type: GIB_SKINNED | GIB_UPRIGHT },
      { name: 'models/monsters/berserk/gibs/thigh.md2', type: GIB_SKINNED },
      { name: 'models/monsters/berserk/gibs/head.md2', type: GIB_HEAD | GIB_SKINNED },
    ], sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  sys.sound(self, CHAN_VOICE, sound.die, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  if (damage >= 50) M_SetAnimation(self, berserk_move_death1, sys);
  else M_SetAnimation(self, berserk_move_death2, sys);
}

//
// PGM: jumps
//

function berserk_jump_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, 100));
  self.velocity = fadd(self.velocity, fscale(up, 300));
}

function berserk_jump2_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, 150));
  self.velocity = fadd(self.velocity, fscale(up, 400));
}

function berserk_jump_wait_land(self: Entity, sys: EntitySystem): void {
  if (self.groundentity === null) {
    self.monsterinfo.nextframe = self.frame;
    if (monster_jump_finished(sys, self)) self.monsterinfo.nextframe = self.frame + 1;
  } else {
    self.monsterinfo.nextframe = self.frame + 1;
  }
}

const berserk_move_jump: MonsterMove = move(FRAME.jump1, FRAME.jump9, ofDists(ai_move, zeros(9), { 3: berserk_jump_now, 6: berserk_jump_wait_land }), runEnd);
const berserk_move_jump2: MonsterMove = move(
  FRAME.jump1,
  FRAME.jump9,
  ofDists(ai_move, [-8, -4, -4, 0, 0, 0, 0, 0, 0], { 3: berserk_jump2_now, 6: berserk_jump_wait_land }),
  runEnd,
);

function berserk_jump(self: Entity, result: BlockedJumpResult, sys: EntitySystem): void {
  if (!self.enemy) return;
  if (result === BlockedJumpResult.JUMP_JUMP_UP) M_SetAnimation(self, berserk_move_jump2, sys);
  else M_SetAnimation(self, berserk_move_jump, sys);
}

function berserk_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  const result = blocked_checkjump(sys, self, dist);
  if (result !== BlockedJumpResult.NO_JUMP) {
    if (result !== BlockedJumpResult.JUMP_TURN) berserk_jump(self, result, sys);
    return true;
  }
  if (blocked_checkplat(sys, self, dist)) return true;
  return false;
}

function berserk_sidestep(self: Entity, sys: EntitySystem): boolean {
  // if we're jumping or in long pain, don't dodge
  const m = self.monsterinfo.current_move;
  if (m === berserk_move_jump || m === berserk_move_jump2 || m === berserk_move_attack_strike || m === berserk_move_pain2) return false;
  if (m !== berserk_move_run1) M_SetAnimation(self, berserk_move_run1, sys);
  return true;
}

const berserk_move_duck2 = move(
  FRAME.fall2,
  FRAME.fall18,
  ofDists(ai_move, [21, 28, 20, 12, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], {
    0: monster_duck_down,
    3: monster_footstep,
    5: monster_footstep,
    7: monster_duck_hold,
    12: monster_footstep,
    13: monster_duck_up,
    16: monster_footstep,
  }),
  runEnd,
);

function berserk_duck(self: Entity, _eta: number, sys: EntitySystem): boolean {
  // berserk only dives forward, and very rarely
  if (sys.rng.frandom() >= f(0.05)) return false;
  // if we're jumping, don't dodge
  const m = self.monsterinfo.current_move;
  if (m === berserk_move_jump || m === berserk_move_jump2) return false;
  M_SetAnimation(self, berserk_move_duck2, sys);
  return true;
}

/** QUAKED monster_berserk (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight */
export function SP_monster_berserk(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  // pre-caches
  for (const s of Object.values(sound)) sys.soundIndex(s);

  self.modelindex = sys.modelIndex('models/monsters/berserk/tris.md2');
  sys.modelIndex('models/monsters/berserk/gibs/head.md2');
  sys.modelIndex('models/monsters/berserk/gibs/chest.md2');
  sys.modelIndex('models/monsters/berserk/gibs/hammer.md2');
  sys.modelIndex('models/monsters/berserk/gibs/thigh.md2');

  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: 32 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  self.health = Math.trunc(240 * context.health_multiplier);
  self.gib_health = -60;
  self.mass = 250;

  self.pain = SP_monster_berserk_pain(sys);
  self.die = SP_monster_berserk_die(sys);

  const mi = self.monsterinfo;
  mi.stand = berserk_stand;
  mi.walk = berserk_walk;
  mi.run = berserk_run;
  if (sys.ruleset !== 'v321') {
    // pmm / rerelease leap attack & dodge callbacks (1998 m_berserk.c has only melee, no attack/dodge/duck/blocked).
    mi.dodge = SP_monster_berserk_dodge(sys);
    mi.duck = SP_monster_berserk_duck(sys);
    mi.unduck = SP_monster_berserk_unduck(sys);
    mi.sidestep = SP_monster_berserk_sidestep(sys);
    mi.blocked = SP_monster_berserk_blocked(sys); // PGM
    mi.attack = berserk_attack;
  }
  mi.melee = berserk_melee;
  mi.sight = SP_monster_berserk_sight(sys);
  mi.search = berserk_search;
  mi.setskin = berserk_setskin;

  M_SetAnimation(self, berserk_move_stand, sys);
  mi.scale = MODEL_SCALE;

  mi.combat_style = COMBAT_MELEE;
  mi.can_jump = !(self.spawnflags & SPAWNFLAG_BERSERK_NOJUMPING);
  mi.drop_height = 256;
  mi.jump_height = 40;

  sys.linkentity(self);

  walkmonster_start(self, sys);
}

export function registerBerserkSpawns(registry: SpawnRegistry): void {
  registry.register('monster_berserk', SP_monster_berserk);
}

// Callbacks entities hold, named so a save can restore them.
const berserk_jump_takeoff_touch = bound('entities/monsters/berserk:berserk_jump_takeoff_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e) => berserk_jump_touch(e, sys));
const SP_monster_berserk_pain = bound('entities/monsters/berserk:SP_monster_berserk_pain', (sys: EntitySystem): PainCallback => (s, other, kick, damage, mod) => berserk_pain(s, other, kick, damage, mod, sys));
const SP_monster_berserk_die = bound('entities/monsters/berserk:SP_monster_berserk_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) => berserk_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_monster_berserk_dodge = bound('entities/monsters/berserk:SP_monster_berserk_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta, tr, gravity) => M_MonsterDodge(s, attacker, eta, tr, !!gravity, sys));
const SP_monster_berserk_duck = bound('entities/monsters/berserk:SP_monster_berserk_duck', (sys: EntitySystem): NonNullable<MonsterInfo['duck']> => (s, eta) => berserk_duck(s, eta, sys));
const SP_monster_berserk_unduck = bound('entities/monsters/berserk:SP_monster_berserk_unduck', (sys: EntitySystem): NonNullable<MonsterInfo['unduck']> => (s) => monster_duck_up(s, sys));
const SP_monster_berserk_sidestep = bound('entities/monsters/berserk:SP_monster_berserk_sidestep', (sys: EntitySystem): NonNullable<MonsterInfo['sidestep']> => (s) => berserk_sidestep(s, sys));
const SP_monster_berserk_blocked = bound('entities/monsters/berserk:SP_monster_berserk_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => berserk_blocked(s, dist, sys));
const SP_monster_berserk_sight = bound('entities/monsters/berserk:SP_monster_berserk_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => berserk_sight(s, sys));

saveables('entities/monsters/berserk', { f, runEnd, berserk_search, berserk_stand, berserk_walk, berserk_run, berserk_attack_spike, berserk_swing, berserk_attack_club, berserk_high_gravity, berserk_jump_takeoff, berserk_check_landing, berserk_melee, berserk_run_attack_speed, berserk_run_swing, berserk_attack, berserk_setskin, berserk_dead, berserk_shrink, berserk_jump_now, berserk_jump2_now, berserk_jump_wait_land, SP_monster_berserk, berserk_move_stand, berserk_move_stand_fidget, berserk_move_walk, berserk_move_run1, berserk_move_attack_spike, berserk_move_attack_club, berserk_move_attack_club_v321, berserk_move_attack_strike, berserk_move_run_attack1, berserk_move_pain1, berserk_move_pain2, berserk_move_death1, berserk_move_death2, berserk_move_jump, berserk_move_jump2, berserk_move_duck2 });

/**
 * The brain, ported whole from the rerelease m_brain.cpp: stand and idle, walk and run, the two
 * claw swings and the chest tentacle (which pulls the claw attack after it when it hits), the Xatrix
 * tongue and the eye lasers, ducks, pains and the two deaths. The chest is a power screen that drops
 * while it is open. Every move, frame function and random draw is the C's, in the C's order.
 */
import { MASK_PROJECTILE, ServerCommand, TempEntity, ZERO_VEC3, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, RANGE_NEAR } from '../../ai/constants.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { PredictAim } from '../../ai/rogue.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { ItemId } from '../../items/itemlist.js';
import { MulticastType } from '../../imports.js';
import { fAngleVectors, fadd, flength, fscale, fsub, fvectoangles } from '../../fvec.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { dabeam_update, monster_fire_dabeam } from './attack.js';
import {
  GIB_HEAD,
  GIB_SKINNED,
  GIB_UPRIGHT,
  MELEE_DISTANCE,
  MELEE_DISTANCE_321,
  M_AllowSpawn,
  M_CheckGib,
  M_MonsterDodge,
  duck_down321,
  duck_hold321,
  duck_up321,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  fire_hit,
  monster_dead,
  monster_duck_down,
  monster_duck_hold,
  monster_duck_up,
  monster_footstep,
  timeAfter, gibOrganic321 } from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_brain.h: the frames this file names. */
const FRAME = {
  walk101: 0, walk111: 10, attak101: 53, attak118: 70, attak201: 71, attak217: 87,
  pain101: 88, pain121: 108, pain201: 109, pain208: 116, pain301: 117, pain306: 122,
  death101: 123, death118: 140, death201: 141, death205: 145, duck01: 146, duck08: 153,
  stand01: 162, stand30: 191, stand31: 192, stand60: 221,
} as const;

const MODEL_SCALE = 1;

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

const SPAWNFLAG_BRAIN_NO_LASERS = 8;

const f = Math.fround;

const sound = {
  chest_open: 'brain/brnatck1.wav',
  tentacles_extend: 'brain/brnatck2.wav',
  tentacles_retract: 'brain/brnatck3.wav',
  death: 'brain/brndeth1.wav',
  idle1: 'brain/brnidle1.wav',
  idle2: 'brain/brnidle2.wav',
  idle3: 'brain/brnlens1.wav',
  pain1: 'brain/brnpain1.wav',
  pain2: 'brain/brnpain2.wav',
  sight: 'brain/brnsght1.wav',
  search: 'brain/brnsrch1.wav',
  melee1: 'brain/melee1.wav',
  melee2: 'brain/melee2.wav',
  melee3: 'brain/melee3.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think?: Think | null): MonsterFrame => ({ ai, dist, think: think ?? null });
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`brain move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
};

const runEnd: Think = (s, sys) => brain_run(s, sys);

function brain_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

function brain_search(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.search, 1, ATTN_NORM, 0);
}

//
// STAND
//

const brain_move_stand = move(FRAME.stand01, FRAME.stand30, ofDists(ai_stand, new Array(30).fill(0)), null);

function brain_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, brain_move_stand, sys);
}

//
// IDLE
//

const brain_move_idle = move(FRAME.stand31, FRAME.stand60, ofDists(ai_stand, new Array(30).fill(0)), (s, sys) => brain_stand(s, sys));

function brain_idle(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_AUTO, sound.idle3, 1, ATTN_IDLE, 0);
  M_SetAnimation(self, brain_move_idle, sys);
}

//
// WALK
//

const brain_move_walk1 = move(
  FRAME.walk101,
  FRAME.walk111,
  ofDists(ai_walk, [7, 2, 3, 3, 1, 0, 0, 9, -4, -1, 2], { 3: monster_footstep, 9: monster_footstep }),
  null,
);

function brain_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, brain_move_walk1, sys);
}

const brain_move_pain3 = move(FRAME.pain301, FRAME.pain306, ofDists(ai_move, [-2, 2, 1, 3, 0, -4]), runEnd);
const brain_move_pain2 = move(FRAME.pain201, FRAME.pain208, ofDists(ai_move, [-2, 0, 0, 0, 0, 3, 1, -2]), runEnd);
const brain_move_pain1 = move(
  FRAME.pain101,
  FRAME.pain121,
  ofDists(ai_move, [-6, -2, -6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 1, 7, 0, 3, -1], { 2: monster_footstep, 19: monster_footstep }),
  runEnd,
);

const brain_move_duck = move(
  FRAME.duck01,
  FRAME.duck08,
  [
    fr(ai_move),
    fr(ai_move, -2, (s, sys) => {
      monster_duck_down(s, sys);
      monster_footstep(s);
    }),
    fr(ai_move, 17, monster_duck_hold),
    fr(ai_move, -3),
    fr(ai_move, -1, monster_duck_up),
    fr(ai_move, -5),
    fr(ai_move, -6),
    fr(ai_move, -6, monster_footstep),
  ],
  runEnd,
);

/** 3.21 m_brain.c brain_duck_down: the one duck_down that leaves pausetime as the dodge set it. */
function brain_duck_down321(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.Ducked) return;
  const pausetime = self.monsterinfo.pausetime;
  duck_down321(self, sys);
  self.monsterinfo.pausetime = pausetime;
}

const brain_move_duck321 = move(
  FRAME.duck01,
  FRAME.duck08,
  ofDists(ai_move, [0, -2, 17, -3, -1, -5, -6, -6], { 1: brain_duck_down321, 2: duck_hold321, 4: duck_up321 }),
  runEnd,
);

/** 3.21 m_brain.c brain_dodge. */
function brain_dodge321(self: Entity, attacker: Entity | null, eta: number, sys: EntitySystem): void {
  if (sys.rng.frandom() > 0.25) return;
  if (!self.enemy) self.enemy = attacker;
  self.monsterinfo.pausetime = Math.fround(Math.fround(Math.fround(sys.timeSeconds) + Math.fround(eta)) + 0.5);
  M_SetAnimation(self, brain_move_duck321, sys);
}

function brain_shrink(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') return;
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const deadEnd: Think = (s, sys) => brain_dead(s, sys);

const brain_move_death2 = move(
  FRAME.death201,
  FRAME.death205,
  [fr(ai_move), fr(ai_move, 0, monster_footstep), fr(ai_move, 0, brain_shrink), fr(ai_move, 9), fr(ai_move)],
  deadEnd,
);

const brain_move_death1 = move(
  FRAME.death101,
  FRAME.death118,
  ofDists(ai_move, [0, 0, -2, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], {
    1: monster_footstep,
    3: (s, sys) => {
      brain_shrink(s, sys);
      monster_footstep(s);
    },
    7: monster_footstep,
    15: monster_footstep,
  }),
  deadEnd,
);

//
// MELEE
//

function brain_swing_right(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, sound.melee1, 1, ATTN_NORM, 0);
}

function brain_hit_right(self: Entity, sys: EntitySystem): void {
  const aim = { x: sys.ruleset === 'v321' ? MELEE_DISTANCE_321 : MELEE_DISTANCE, y: self.maxs.x, z: 8 };
  if (fire_hit(self, aim, sys.rng.irandomRange(15, 20), 40, sys)) sys.sound(self, CHAN_WEAPON, sound.melee3, 1, ATTN_NORM, 0);
  else self.monsterinfo.melee_debounce_time = timeAfter(sys, 3000);
}

function brain_swing_left(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, sound.melee2, 1, ATTN_NORM, 0);
}

function brain_hit_left(self: Entity, sys: EntitySystem): void {
  const aim = { x: sys.ruleset === 'v321' ? MELEE_DISTANCE_321 : MELEE_DISTANCE, y: self.mins.x, z: 8 };
  if (fire_hit(self, aim, sys.rng.irandomRange(15, 20), 40, sys)) sys.sound(self, CHAN_WEAPON, sound.melee3, 1, ATTN_NORM, 0);
  else self.monsterinfo.melee_debounce_time = timeAfter(sys, 3000);
}

const brain_move_attack1 = move(
  FRAME.attak101,
  FRAME.attak118,
  ofDists(ai_charge, [8, 3, 5, 0, -3, 0, -5, -7, 0, 6, 1, 2, -3, 6, -1, -3, 2, -11], {
    3: monster_footstep,
    4: brain_swing_right,
    7: brain_hit_right,
    9: brain_swing_left,
    11: brain_hit_left,
    17: monster_footstep,
  }),
  runEnd,
);

function brain_chest_open(self: Entity, sys: EntitySystem): void {
  self.count = 0;
  self.monsterinfo.power_armor_type = ItemId.IT_NULL;
  sys.sound(self, CHAN_BODY, sound.chest_open, 1, ATTN_NORM, 0);
}

function brain_tentacle_attack(self: Entity, sys: EntitySystem): void {
  const aim = { x: sys.ruleset === 'v321' ? MELEE_DISTANCE_321 : MELEE_DISTANCE, y: 0, z: 8 };
  if (fire_hit(self, aim, sys.rng.irandomRange(10, 15), -600, sys)) self.count = 1;
  else self.monsterinfo.melee_debounce_time = timeAfter(sys, 3000);
  sys.sound(self, CHAN_WEAPON, sound.tentacles_retract, 1, ATTN_NORM, 0);
}

function brain_chest_closed(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.power_armor_type = ItemId.IT_ITEM_POWER_SCREEN;
  if (self.count) {
    self.count = 0;
    M_SetAnimation(self, brain_move_attack1, sys);
  }
}

const brain_move_attack2 = move(
  FRAME.attak201,
  FRAME.attak217,
  ofDists(ai_charge, [5, -4, -4, -3, 0, 0, 13, 0, 2, 0, -9, 0, 4, 3, 2, -3, -6], {
    4: brain_chest_open,
    6: brain_tentacle_attack,
    10: brain_chest_closed,
  }),
  runEnd,
);

function brain_melee(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() <= f(0.5)) M_SetAnimation(self, brain_move_attack1, sys);
  else M_SetAnimation(self, brain_move_attack2, sys);
}

// RAFAEL
function brain_tounge_attack_ok(start: Vec3, end: Vec3): boolean {
  // check for max distance
  const dir = fsub(start, end);
  if (flength(dir) > 512) return false;

  // check for min/max pitch
  const angles = fvectoangles(dir);
  let pitch = angles.x;
  if (pitch < -180) pitch = f(pitch + 360);
  if (Math.abs(pitch) > 30) return false;

  return true;
}

function brain_tounge_attack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy!;
  const { forward: fwd, right } = fAngleVectors(self.angles);
  const offset = { x: 24, y: 0, z: 16 };
  const start = M_ProjectFlashSource(self, offset, fwd, right, sys);

  let end: Vec3 = { ...enemy.origin };
  if (!brain_tounge_attack_ok(start, end)) {
    end = { ...end, z: f(enemy.origin.z + enemy.maxs.z - 8) };
    if (!brain_tounge_attack_ok(start, end)) {
      end = { ...end, z: f(enemy.origin.z + enemy.mins.z + 8) };
      if (!brain_tounge_attack_ok(start, end)) return;
    }
  }
  end = { ...enemy.origin };

  const tr = sys.trace(start, null, null, end, self, MASK_PROJECTILE);
  if (tr.ent !== enemy) return;

  const damage = 5;
  sys.sound(self, CHAN_WEAPON, sound.tentacles_retract, 1, ATTN_NORM, 0);

  sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.PARASITE_ATTACK, self, start, end);

  const dir = fsub(start, end);
  T_Damage(
    enemy as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, dir, enemy.origin, ZERO_VEC3,
    damage, 0, DamageFlags.NO_KNOCKBACK, DamageMod.BRAINTENTACLE, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
  );

  // pull the enemy in
  self.origin = { ...self.origin, z: f(self.origin.z + 1) };
  const { forward } = fAngleVectors(self.angles);
  enemy.velocity = fscale(forward, -1200);
}

// Brian right eye center
const brain_reye: Vec3[] = [
  { x: 0.7467, y: 0.23837, z: 34.16769 },
  { x: -1.07639, y: 0.23837, z: 33.386372 },
  { x: -1.3355, y: 5.3343, z: 32.17717 },
  { x: -0.17536, y: 8.84637, z: 30.635479 },
  { x: -2.75759, y: 7.80461, z: 30.15086 },
  { x: -5.57509, y: 5.15284, z: 30.05616 },
  { x: -7.01755, y: 3.26247, z: 30.552521 },
  { x: -7.91574, y: 0.6388, z: 33.176189 },
  { x: -3.91539, y: 8.28573, z: 33.976349 },
  { x: -0.91354, y: 10.93303, z: 34.141811 },
  { x: -0.3699, y: 8.9239, z: 34.189079 },
].map((v) => ({ x: f(v.x), y: f(v.y), z: f(v.z) }));

// Brain left eye center
const brain_leye: Vec3[] = [
  { x: -3.36471, y: 0.32775, z: 33.938381 },
  { x: -5.14045, y: 0.49348, z: 32.659851 },
  { x: -5.34198, y: 5.64698, z: 31.277901 },
  { x: -4.13448, y: 9.27744, z: 29.925621 },
  { x: -6.59834, y: 6.81509, z: 29.32262 },
  { x: -8.61084, y: 2.52965, z: 29.251591 },
  { x: -9.23136, y: 0.09328, z: 29.747959 },
  { x: -11.00411, y: 1.93693, z: 32.39526 },
  { x: -7.87831, y: 7.64819, z: 33.148151 },
  { x: -4.94737, y: 11.43005, z: 33.31361 },
  { x: -4.33282, y: 9.44457, z: 33.52634 },
].map((v) => ({ x: f(v.x), y: f(v.y), z: f(v.z) }));

/**
 * The eye's place on this frame. The C indexes its table by s.frame - FRAME_walk101 without a check,
 * so a beam still alive after a pain or duck reads past the table; that is undefined in C, and here
 * it is the origin's height.
 */
function eye_start(self: Entity, table: Vec3[]): Vec3 {
  const eye = table[self.frame - FRAME.walk101] ?? ZERO_VEC3;
  const { forward, right, up } = fAngleVectors(self.angles);
  let start = fadd(self.origin, fscale(right, eye.x));
  start = fadd(start, fscale(forward, eye.y));
  start = fadd(start, fscale(up, eye.z));
  return start;
}

function brain_eye_laser_update(laser: Entity, table: Vec3[], update: boolean, sys: EntitySystem): void {
  const self = laser.owner!;
  const start = eye_start(self, table);
  const offset = sys.rng.frandomRange(0.1, 0.2);
  const dir = self.enemy ? PredictAim(sys, self, self.enemy, start, 0, false, offset).aimdir : { ...laser.movedir };
  laser.origin = start;
  laser.movedir = dir;
  sys.linkentity(laser);
  // only the left eye's update traces the beam again; the right's keeps last trace's end
  if (update) dabeam_update(laser, false, sys);
}

function brain_right_eye_laser_update(laser: Entity, sys: EntitySystem): void {
  brain_eye_laser_update(laser, brain_reye, false, sys);
}

function brain_left_eye_laser_update(laser: Entity, sys: EntitySystem): void {
  brain_eye_laser_update(laser, brain_leye, true, sys);
}

function brain_laserbeam(self: Entity, sys: EntitySystem): void {
  // dis is my right eye
  monster_fire_dabeam(self, 1, false, brain_right_eye_laser_update, sys);
  // dis is me left eye
  monster_fire_dabeam(self, 1, true, brain_left_eye_laser_update, sys);
}

function brain_laserbeam_reattack(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < f(0.5))
    if (visible(self, self.enemy!, sys))
      if (self.enemy!.health > 0) self.frame = FRAME.walk101;
}

const brain_move_attack3 = move(
  FRAME.attak201,
  FRAME.attak217,
  ofDists(ai_charge, [5, -4, -4, -3, 0, 0, 13, 0, 2, 0, -9, 0, 4, 3, 2, -3, -6], {
    4: brain_chest_open,
    5: brain_tounge_attack,
    7: brain_tentacle_attack,
    9: brain_tounge_attack,
    10: brain_chest_closed,
  }),
  runEnd,
);

const brain_move_attack4 = move(
  FRAME.walk101,
  FRAME.walk111,
  [
    ...[9, 2, 3, 3, 1, 0, 0, 10, -4, -1].map((d) => fr(ai_charge, d, brain_laserbeam)),
    fr(ai_charge, 2, brain_laserbeam_reattack),
  ],
  runEnd,
);

// RAFAEL
function brain_attack(self: Entity, sys: EntitySystem): void {
  const r = range_to(self, self.enemy!);
  if (r <= RANGE_NEAR) {
    if (sys.rng.frandom() < f(0.5)) M_SetAnimation(self, brain_move_attack3, sys);
    else if (!(self.spawnflags & SPAWNFLAG_BRAIN_NO_LASERS)) M_SetAnimation(self, brain_move_attack4, sys);
  } else if (!(self.spawnflags & SPAWNFLAG_BRAIN_NO_LASERS)) M_SetAnimation(self, brain_move_attack4, sys);
}

//
// RUN
//

const brain_move_run = move(FRAME.walk101, FRAME.walk111, ofDists(ai_run, [9, 2, 3, 3, 1, 0, 0, 10, -4, -1, 2]), null);

function brain_run(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.power_armor_type = ItemId.IT_ITEM_POWER_SCREEN;
  if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, brain_move_stand, sys);
  else M_SetAnimation(self, brain_move_run, sys);
}

function brain_pain(self: Entity, _other: Entity | null, _kick: number, _damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 3000);

  const r = sys.rng.frandom();

  if (r < f(0.33)) sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);
  else if (r < f(0.66)) sys.sound(self, CHAN_VOICE, sound.pain2, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  if (r < f(0.33)) M_SetAnimation(self, brain_move_pain1, sys);
  else if (r < f(0.66)) M_SetAnimation(self, brain_move_pain2, sys);
  else M_SetAnimation(self, brain_move_pain3, sys);

  // PMM - clear duck flag
  // 3.21's pain leaves a ducked brain ducked
  if (sys.ruleset !== 'v321' && self.monsterinfo.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);
}

function brain_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function brain_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  monster_dead(self, sys);
}

function brain_die(self: Entity, _inflictor: Entity | null, _attacker: Entity | null, damage: number, _point: Vec3, mod: DamageMod, sys: EntitySystem): void {
  self.effects = 0;
  self.monsterinfo.power_armor_type = ItemId.IT_NULL;

  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    if (sys.ruleset === 'v321') {
      gibOrganic321(self, damage, sys);
      return;
    }
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);

    self.skin = Math.trunc(self.skin / 2);

    if (self.beam) {
      sys.free(self.beam);
      self.beam = null;
    }
    if (self.beam2) {
      sys.free(self.beam2);
      self.beam2 = null;
    }

    ThrowGibs(
      self,
      damage,
      [
        { count: 1, name: 'models/objects/gibs/bone/tris.md2' },
        { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { count: 2, name: 'models/monsters/brain/gibs/arm.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/brain/gibs/boot.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/brain/gibs/pelvis.md2', type: GIB_SKINNED },
        { name: 'models/monsters/brain/gibs/chest.md2', type: GIB_SKINNED },
        { count: 2, name: 'models/monsters/brain/gibs/door.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/brain/gibs/head.md2', type: GIB_SKINNED | GIB_HEAD },
      ],
      sys,
    );
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  if (sys.rng.frandom() <= f(0.5)) M_SetAnimation(self, brain_move_death1, sys);
  else M_SetAnimation(self, brain_move_death2, sys);
}

function brain_duck(self: Entity, _eta: number, sys: EntitySystem): boolean {
  M_SetAnimation(self, brain_move_duck, sys);
  return true;
}

function BrainPrecache(sys: EntitySystem): void {
  for (const name of Object.values(sound)) sys.soundIndex(name);
}

/*QUAKED monster_brain (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight */
export function SP_monster_brain(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  const sys = context.entities;
  BrainPrecache(sys);

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/brain/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  sys.modelIndex('models/monsters/brain/gibs/arm.md2');
  sys.modelIndex('models/monsters/brain/gibs/boot.md2');
  sys.modelIndex('models/monsters/brain/gibs/chest.md2');
  sys.modelIndex('models/monsters/brain/gibs/door.md2');
  sys.modelIndex('models/monsters/brain/gibs/head.md2');
  sys.modelIndex('models/monsters/brain/gibs/pelvis.md2');

  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: 32 };

  self.health = 300 * context.health_multiplier;
  self.gib_health = -150;
  self.mass = 400;

  self.pain = SP_monster_brain_pain(sys);
  self.die = SP_monster_brain_die(sys);

  const mi = self.monsterinfo;
  mi.stand = SP_monster_brain_stand(sys);
  mi.walk = SP_monster_brain_walk(sys);
  mi.run = SP_monster_brain_run(sys);
  if (sys.ruleset === 'v321') {
    mi.dodge = SP_monster_brain_dodge(sys);
  } else {
    // PMM
    mi.dodge = SP_monster_brain_dodge2(sys);
    mi.duck = SP_monster_brain_duck(sys);
    mi.unduck = SP_monster_brain_unduck(sys);
    // pmm
  }
  // RAFAEL
  if (sys.ruleset !== 'v321') {
    mi.attack = SP_monster_brain_attack(sys);
  }
  // RAFAEL
  mi.melee = SP_monster_brain_melee(sys);
  mi.sight = SP_monster_brain_sight(sys);
  mi.search = SP_monster_brain_search(sys);
  mi.idle = SP_monster_brain_idle(sys);
  mi.setskin = brain_setskin;

  if (!('power_armor_type' in context.keyValues)) mi.power_armor_type = ItemId.IT_ITEM_POWER_SCREEN;
  if (!('power_armor_power' in context.keyValues)) mi.power_armor_power = 100;

  sys.linkentity(self);

  M_SetAnimation(self, brain_move_stand, sys);
  mi.scale = MODEL_SCALE;

  walkmonster_start(self, sys);
}

export function registerBrainSpawns(registry: SpawnRegistry): void {
  registry.register('monster_brain', SP_monster_brain);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_brain_pain = bound('entities/monsters/brain:SP_monster_brain_pain', (sys: EntitySystem): PainCallback => (s, other, kick, damage, mod) => brain_pain(s, other, kick, damage, mod, sys));
const SP_monster_brain_die = bound('entities/monsters/brain:SP_monster_brain_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) => brain_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_monster_brain_stand = bound('entities/monsters/brain:SP_monster_brain_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => brain_stand(s, sys));
const SP_monster_brain_walk = bound('entities/monsters/brain:SP_monster_brain_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => brain_walk(s, sys));
const SP_monster_brain_run = bound('entities/monsters/brain:SP_monster_brain_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => brain_run(s, sys));
const SP_monster_brain_dodge = bound('entities/monsters/brain:SP_monster_brain_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta) => brain_dodge321(s, attacker, eta, sys));
const SP_monster_brain_dodge2 = bound('entities/monsters/brain:SP_monster_brain_dodge2', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta, tr, gravity) => M_MonsterDodge(s, attacker, eta, tr, !!gravity, sys));
const SP_monster_brain_duck = bound('entities/monsters/brain:SP_monster_brain_duck', (sys: EntitySystem): NonNullable<MonsterInfo['duck']> => (s, eta) => brain_duck(s, eta, sys));
const SP_monster_brain_unduck = bound('entities/monsters/brain:SP_monster_brain_unduck', (sys: EntitySystem): NonNullable<MonsterInfo['unduck']> => (s) => monster_duck_up(s, sys));
const SP_monster_brain_attack = bound('entities/monsters/brain:SP_monster_brain_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => brain_attack(s, sys));
const SP_monster_brain_melee = bound('entities/monsters/brain:SP_monster_brain_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => brain_melee(s, sys));
const SP_monster_brain_sight = bound('entities/monsters/brain:SP_monster_brain_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => brain_sight(s, other, sys));
const SP_monster_brain_search = bound('entities/monsters/brain:SP_monster_brain_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (s) => brain_search(s, sys));
const SP_monster_brain_idle = bound('entities/monsters/brain:SP_monster_brain_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => brain_idle(s, sys));

saveables('entities/monsters/brain', { runEnd, brain_duck_down321, brain_shrink, deadEnd, brain_swing_right, brain_hit_right, brain_swing_left, brain_hit_left, brain_chest_open, brain_tentacle_attack, brain_chest_closed, brain_tounge_attack, brain_right_eye_laser_update, brain_left_eye_laser_update, brain_laserbeam, brain_laserbeam_reattack, brain_setskin, SP_monster_brain, brain_move_stand, brain_move_idle, brain_move_walk1, brain_move_pain3, brain_move_pain2, brain_move_pain1, brain_move_duck, brain_move_duck321, brain_move_death2, brain_move_death1, brain_move_attack1, brain_move_attack2, brain_move_attack3, brain_move_attack4, brain_move_run });

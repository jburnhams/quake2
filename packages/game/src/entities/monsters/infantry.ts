/**
 * The infantry, ported whole from the rerelease m_infantry.cpp: stand and fidget, walk and run, the
 * cock-and-fire machinegun attacks (and the Paril-KEX run-attack), the punch, ducks, sidesteps,
 * jumps and the three deaths (the second fires the gun as he falls). count is 1 while the gun is
 * cocked. Every move, frame function and random draw is the C's, in the C's order.
 */
import { MASK_PROJECTILE, closestPointToBox, normalizeVec3, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_MELEE, RANGE_NEAR } from '../../ai/constants.js';
import { ai_check_move } from '../../ai/m_move.js';
import { monsterThinkFor } from '../../ai/monster.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { BlockedJumpResult, PredictAim, blocked_checkjump, blocked_checkplat, monster_jump_finished } from '../../ai/rogue.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  DEFAULT_BULLET_HSPREAD,
  DEFAULT_BULLET_VSPREAD,
  GIB_HEAD,
  GIB_NONE,
  GIB_SKINNED,
  GIB_UPRIGHT,
  MELEE_DISTANCE,
  MELEE_DISTANCE_321,
  M_CheckClearShot,
  M_CheckGib,
  M_MonsterDodge,
  duck_down321,
  duck_hold321,
  duck_up321,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGib,
  ThrowGib321,
  ThrowGibs,
  ThrowHead321,
  brandom,
  monster_dead,
  monster_done_dodge,
  monster_duck_down,
  monster_duck_hold,
  monster_duck_up,
  monster_fire_bullet,
  M_AllowSpawn,
  M_FlyCheck,
  monster_footstep,
  fire_hit,
  randomTime,
  timeAfter,
} from './support.js';
import { fAngleVectors, flength, fscale, fsub } from '../../fvec.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_infantry.h: the frames this file names. */
const FRAME = {
  stand01: 1, stand49: 49, stand50: 50, stand71: 71, walk03: 74, walk14: 85, run01: 92, run08: 99,
  pain101: 100, pain110: 109, pain201: 110, pain210: 119, duck01: 120, duck05: 124,
  death101: 125, death102: 126, death120: 144, death201: 145, death202: 146, death211: 155, death225: 169,
  death301: 170, death307: 176, death309: 178,
  attak101: 184, attak103: 186, attak114: 197, attak115: 198, attak201: 199, attak208: 206, jump01: 207, jump10: 216,
  attak301: 217, attak311: 227, attak315: 231, run201: 232, run208: 239,
  attak401: 240, attak405: 244, attak416: 255, attak420: 259, attak423: 262, attak424: 263,
} as const;

const MODEL_SCALE = 1;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

/** COMBAT_MIXED */
const COMBAT_MIXED = 3;
const SPAWNFLAG_INFANTRY_NOJUMPING = 8;

/** range at which we'll try to initiate a run-attack to close distance */
const RANGE_RUN_ATTACK = RANGE_NEAR * Math.fround(0.75);

const sound = {
  pain1: 'infantry/infpain1.wav',
  pain2: 'infantry/infpain2.wav',
  die1: 'infantry/infdeth1.wav',
  die2: 'infantry/infdeth2.wav',
  gunshot: 'infantry/infatck1.wav',
  weapon_cock: 'infantry/infatck3.wav',
  punch_swing: 'infantry/infatck2.wav',
  punch_hit: 'infantry/melee2.wav',
  sight: 'infantry/infsght1.wav',
  search: 'infantry/infsrch1.wav',
  idle: 'infantry/infidle1.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think?: Think | null, lerp_frame?: number): MonsterFrame => ({ ai, dist, think: think ?? null, lerp_frame });
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) =>
  dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, f: MonsterFrame[], endfunc: Think | null, sidestep_scale = 0): MonsterMove => {
  if (f.length !== lastframe - firstframe + 1) throw new Error(`infantry move ${firstframe}-${lastframe} has ${f.length} frames`);
  return { firstframe, lastframe, frames: f, endfunc, sidestep_scale };
};

const both =
  (...fns: Think[]): Think =>
  (s, sys) => {
    for (const fn of fns) fn(s, sys);
  };

const infantry_move_stand = move(FRAME.stand50, FRAME.stand71, ofDists(ai_stand, new Array(22).fill(0)), null);

export function infantry_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, infantry_move_stand, sys);
}

const infantry_move_fidget = move(
  FRAME.stand01,
  FRAME.stand49,
  ofDists(
    ai_stand,
    [1, 0, 1, 3, 6, 3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1, 0, -2, 1, 1, 1, -1, 0, 0, -1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, -1, -1, 0, -3, -2, -3, -3, -2],
    { 5: monster_footstep, 47: monster_footstep },
  ),
  (s, sys) => infantry_stand(s, sys),
);

function infantry_fidget(self: Entity, sys: EntitySystem): void {
  if (self.enemy) return;
  M_SetAnimation(self, infantry_move_fidget, sys);
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

const infantry_move_walk = move(
  FRAME.walk03,
  FRAME.walk14,
  ofDists(ai_walk, [5, 4, 4, 5, 4, 5, 6, 4, 4, 4, 4, 5], { 0: monster_footstep, 6: monster_footstep }),
  null,
);

function infantry_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, infantry_move_walk, sys);
}

const infantry_move_run = move(
  FRAME.run01,
  FRAME.run08,
  ofDists(ai_run, [10, 15, 5, 7, 18, 20, 2, 6], { 1: monster_footstep, 3: monster_done_dodge, 5: monster_footstep }),
  null,
);
// 3.21 m_infantry.c:163-173 infantry_frames_run (rerelease nerfed frames 1, 4, 5).
const infantry_move_run_321 = move(
  FRAME.run01,
  FRAME.run08,
  ofDists(ai_run, [10, 20, 5, 7, 30, 35, 2, 6]),
  null,
);

function infantry_run(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);
  if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, infantry_move_stand, sys);
  else M_SetAnimation(self, sys.ruleset === 'v321' ? infantry_move_run_321 : infantry_move_run, sys);
}

const runEnd: Think = (s, sys) => infantry_run(s, sys);

const infantry_move_pain1 = move(
  FRAME.pain101,
  FRAME.pain110,
  ofDists(ai_move, [-3, -2, -1, -2, -1, 1, -1, 1, 6, 2], { 4: monster_footstep, 9: monster_footstep }),
  runEnd,
);
const infantry_move_pain2 = move(
  FRAME.pain201,
  FRAME.pain210,
  ofDists(ai_move, [-3, -3, 0, -1, -2, 0, 0, 2, 5, 2], { 4: monster_footstep, 9: monster_footstep }),
  runEnd,
);

function isMonsterThink(self: Entity, sys: EntitySystem): boolean {
  return self.think === monsterThinkFor(sys);
}

function infantry_pain(self: Entity, other: Entity | null, _kick: number, _damage: number, mod: DamageMod, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  if (sys.ruleset === 'v321') {
    // 3.21 m_infantry.c:215-242: no jump/dodge hooks; skill === 3 skips pain before rand() % 2;
    // n === 0 -> pain1, n === 1 -> pain2.
    if (sys.timeSeconds < self.pain_debounce_time) return;
    self.pain_debounce_time = timeAfter(sys, 3000);
    if (sys.skill === 3) return;
    const n = sys.rng.irandom(2);
    if (n === 0) {
      M_SetAnimation(self, infantry_move_pain1, sys);
      sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);
    } else {
      M_SetAnimation(self, infantry_move_pain2, sys);
      sys.sound(self, CHAN_VOICE, sound.pain2, 1, ATTN_NORM, 0);
    }
    return;
  }
  const m = mi.current_move;
  // allow turret to pain
  if ((m === infantry_move_jump || m === infantry_move_jump2) && isMonsterThink(self, sys)) return;

  monster_done_dodge(self);

  if (sys.timeSeconds < self.pain_debounce_time) {
    if (isMonsterThink(self, sys) && sys.rng.frandom() < Math.fround(0.33)) mi.dodge?.(self, other as Entity, sys.frameTimeSeconds, null, false);
    return;
  }

  self.pain_debounce_time = timeAfter(sys, 3000);

  const n = brandom(sys) ? 1 : 0;
  sys.sound(self, CHAN_VOICE, n === 0 ? sound.pain1 : sound.pain2, 1, ATTN_NORM, 0);

  if (!isMonsterThink(self, sys)) return;

  if (!M_ShouldReactToPain(self, mod, sys)) {
    if (isMonsterThink(self, sys) && sys.rng.frandom() < Math.fround(0.33)) mi.dodge?.(self, other as Entity, sys.frameTimeSeconds, null, false);
    return; // no pain anims in nightmare
  }

  M_SetAnimation(self, n === 0 ? infantry_move_pain1 : infantry_move_pain2, sys);

  // PMM - clear duck flag
  if (mi.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);
}

function infantry_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

const aimangles: Vec3[] = [
  { x: 0, y: 5, z: 0 }, { x: 10, y: 15, z: 0 }, { x: 20, y: 25, z: 0 }, { x: 25, y: 35, z: 0 }, { x: 30, y: 40, z: 0 }, { x: 30, y: 45, z: 0 },
  { x: 25, y: 50, z: 0 }, { x: 20, y: 40, z: 0 }, { x: 15, y: 35, z: 0 }, { x: 40, y: 35, z: 0 }, { x: 70, y: 35, z: 0 }, { x: 90, y: 35, z: 0 },
];

function InfantryMachineGun(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  const isRunAttack = self.frame >= FRAME.run201 && self.frame <= FRAME.run208;
  let flashNumber: number;
  let start: Vec3;
  let forward: Vec3;

  if (self.frame === FRAME.attak103 || self.frame === FRAME.attak101 + 10 || self.frame === FRAME.attak311 || isRunAttack || self.frame === FRAME.attak416) {
    // (the C adds and takes away MZ2_INFANTRY_MACHINEGUN_14, leaving the frame number itself)
    if (isRunAttack) flashNumber = MZ2.INFANTRY_MACHINEGUN_14 + (self.frame - MZ2.INFANTRY_MACHINEGUN_14);
    else if (self.frame === FRAME.attak416) flashNumber = MZ2.INFANTRY_MACHINEGUN_22;
    else flashNumber = MZ2.INFANTRY_MACHINEGUN_1;
    const v = fAngleVectors(self.angles);
    start = M_ProjectFlashSource(self, monster_flash_offset[flashNumber]!, v.forward, v.right, sys);
    if (sys.ruleset === 'v321') {
      const target = {
        x: Math.fround(enemy.origin.x + Math.fround(-0.2 * enemy.velocity.x)),
        y: Math.fround(enemy.origin.y + Math.fround(-0.2 * enemy.velocity.y)),
        z: Math.fround(Math.fround(enemy.origin.z + Math.fround(-0.2 * enemy.velocity.z)) + enemy.viewheight),
      };
      forward = normalizeVec3({ x: target.x - start.x, y: target.y - start.y, z: target.z - start.z });
    } else {
      forward = PredictAim(sys, self, enemy, start, 0, true, Math.fround(-0.2)).aimdir;
    }
  } else {
    flashNumber = MZ2.INFANTRY_MACHINEGUN_2 + (self.frame - FRAME.death211);
    const v = fAngleVectors(self.angles);
    start = M_ProjectFlashSource(self, monster_flash_offset[flashNumber]!, v.forward, v.right, sys);
    const a = aimangles[flashNumber - MZ2.INFANTRY_MACHINEGUN_2]!;
    forward = fAngleVectors({ x: self.angles.x - a.x, y: self.angles.y - a.y, z: self.angles.z - a.z }).forward;
  }

  monster_fire_bullet(self, start, forward, 3, 4, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, flashNumber, sys);
}

function infantry_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  // 3.21's infantry_sight plays one sound and draws nothing
  sys.sound(self, CHAN_VOICE, sys.ruleset !== 'v321' && !brandom(sys) ? sound.search : sound.sight, 1, ATTN_NORM, 0);
}

function infantry_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  if (sys.ruleset === 'v321') {
    // 3.21 m_infantry.c:304-313: leave nextthink untouched (M_MoveFrame sets level.time + FRAMETIME)
    // and call M_FlyCheck instead of switching think to monster_dead_think.
    self.movetype = MoveType.Toss;
    self.svflags |= ServerFlags.DeadMonster;
    sys.linkentity(self);
    M_FlyCheck(self, sys);
    return;
  }
  monster_dead(self, sys);
}

function infantry_shrink(self: Entity, sys: EntitySystem): void {
  // a rerelease addition: 3.21 corpses keep their box until the death move ends
  if (sys.ruleset === 'v321') return;
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const shrinkStep = both(infantry_shrink, monster_footstep);
const deadEnd: Think = (s, sys) => infantry_dead(s, sys);

const infantry_move_death1 = move(
  FRAME.death101,
  FRAME.death120,
  [
    fr(ai_move, -4, null, FRAME.death102), fr(ai_move), fr(ai_move), fr(ai_move, -1), fr(ai_move, -4, monster_footstep), fr(ai_move), fr(ai_move),
    fr(ai_move), fr(ai_move, -1, monster_footstep), fr(ai_move, 3), fr(ai_move, 1), fr(ai_move, 1), fr(ai_move, -2), fr(ai_move, 2), fr(ai_move, 2),
    fr(ai_move, 9, shrinkStep), fr(ai_move, 9), fr(ai_move, 5, monster_footstep), fr(ai_move, -3), fr(ai_move, -3),
  ],
  deadEnd,
);

// Off with his head
const infantry_move_death2 = move(
  FRAME.death201,
  FRAME.death225,
  [
    fr(ai_move, 0, null, FRAME.death202), fr(ai_move, 1), fr(ai_move, 5), fr(ai_move, -1), fr(ai_move), fr(ai_move, 1, monster_footstep),
    fr(ai_move, 1, monster_footstep), fr(ai_move, 4), fr(ai_move, 3), fr(ai_move),
    ...[-2, -2, -3, -1, -2, 0, 2, 2, 3, -10, -7, -8].map((d) => fr(ai_move, d, InfantryMachineGun)),
    fr(ai_move, -6, shrinkStep), fr(ai_move, 4), fr(ai_move),
  ],
  deadEnd,
);

const infantry_move_death3_v321 = move(
  FRAME.death301,
  FRAME.death309,
  ofDists(ai_move, [0, 0, 0, -6, -11, -3, -11, 0, 0]),
  deadEnd,
);

const infantry_move_death3 = move(
  FRAME.death301,
  FRAME.death309,
  [
    fr(ai_move, 0), fr(ai_move), fr(ai_move, 0, shrinkStep), fr(ai_move, -6),
    fr(ai_move, -11, (s) => {
      s.monsterinfo.nextframe = FRAME.death307;
    }),
    fr(ai_move, -3), fr(ai_move, -11), fr(ai_move, 0, monster_footstep), fr(ai_move),
  ],
  deadEnd,
);

export function infantry_die(self: Entity, inflictor: Entity | null, _attacker: Entity | null, damage: number, _point: Vec3, mod: DamageMod, sys: EntitySystem): void {
  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    if (sys.ruleset === 'v321') {
      for (let n = 0; n < 2; n++) ThrowGib321(self, 'models/objects/gibs/bone/tris.md2', damage, 0, sys);
      for (let n = 0; n < 4; n++) ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, 0, sys);
      ThrowHead321(self, 'models/objects/gibs/head2/tris.md2', damage, 0, sys);
      self.deadflag = DeadFlag.Dead;
      return;
    }
    const headGib = self.monsterinfo.current_move !== infantry_move_death3 ? 'models/objects/gibs/sm_meat/tris.md2' : 'models/monsters/infantry/gibs/head.md2';
    self.skin = Math.trunc(self.skin / 2);
    ThrowGibs(
      self,
      damage,
      [
        { name: 'models/objects/gibs/bone/tris.md2' },
        { count: 3, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { name: 'models/monsters/infantry/gibs/chest.md2', type: GIB_SKINNED },
        { name: 'models/monsters/infantry/gibs/gun.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { count: 2, name: 'models/monsters/infantry/gibs/foot.md2', type: GIB_SKINNED },
        { count: 2, name: 'models/monsters/infantry/gibs/arm.md2', type: GIB_SKINNED },
        { name: headGib, type: GIB_HEAD | GIB_SKINNED },
      ],
      sys,
    );
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  const n = sys.rng.irandom(3);
  if (n === 0) {
    M_SetAnimation(self, infantry_move_death1, sys);
    sys.sound(self, CHAN_VOICE, sound.die2, 1, ATTN_NORM, 0);
  } else if (n === 1) {
    M_SetAnimation(self, infantry_move_death2, sys);
    sys.sound(self, CHAN_VOICE, sound.die1, 1, ATTN_NORM, 0);
  } else {
    M_SetAnimation(self, sys.ruleset === 'v321' ? infantry_move_death3_v321 : infantry_move_death3, sys);
    sys.sound(self, CHAN_VOICE, sound.die2, 1, ATTN_NORM, 0);
  }

  // don't always pop a head gib, it gets old
  if (sys.ruleset !== 'v321' && n !== 2 && sys.rng.frandom() <= 0.25) {
    const head = ThrowGib(self, 'models/monsters/infantry/gibs/head.md2', damage, GIB_NONE, self.scale, sys);
    if (head && inflictor) {
      head.angles = { ...self.angles };
      head.origin = { x: self.origin.x, y: self.origin.y, z: self.origin.z + 32 };
      // vec3_t is floats: headDir / headDir.length() * 100.0f, avelocity *= 0.15f
      const d = fsub(self.origin, inflictor.origin);
      const len = flength(d);
      const f = Math.fround;
      head.velocity = { x: f(f(d.x / len) * 100), y: f(f(d.y / len) * 100), z: 200 };
      head.avelocity = fscale(head.avelocity, f(0.15));
      head.skin = 0;
      sys.linkentity(head);
    }
  }
}

const infantry_move_duck = move(
  FRAME.duck01,
  FRAME.duck05,
  [fr(ai_move, -2, monster_duck_down), fr(ai_move, -5, monster_duck_hold), fr(ai_move, 3), fr(ai_move, 4, monster_duck_up), fr(ai_move)],
  runEnd,
);

const infantry_move_duck321 = move(
  FRAME.duck01,
  FRAME.duck05,
  [fr(ai_move, -2, duck_down321), fr(ai_move, -5, duck_hold321), fr(ai_move, 3), fr(ai_move, 4, duck_up321), fr(ai_move)],
  runEnd,
);

/** 3.21 m_infantry.c infantry_dodge. */
function infantry_dodge321(self: Entity, attacker: Entity | null, sys: EntitySystem): void {
  if (sys.rng.frandom() > 0.25) return;
  if (!self.enemy) self.enemy = attacker;
  M_SetAnimation(self, infantry_move_duck321, sys);
}

function infantry_set_firetime(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.fire_wait = sys.timeSeconds + randomTime(sys, 700, 2000);
  if (!(self.monsterinfo.aiflags & AIFlags.StandGround) && self.enemy && range_to(self, self.enemy) >= RANGE_RUN_ATTACK && ai_check_move(self, 8, sys))
    M_SetAnimation(self, infantry_move_attack4, sys, false);
}

function infantry_cock_gun(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.weapon_cock, 1, ATTN_NORM, 0);
  // gun cocked
  self.count = 1;
}

// cock-less attack, used if he has already cocked his gun
const infantry_move_attack1 = move(
  FRAME.attak101,
  FRAME.attak115,
  [
    fr(ai_charge),
    fr(ai_charge, 6, both(infantry_set_firetime, monster_footstep)),
    fr(ai_charge, 0, (s, sys) => infantry_fire(s, sys)),
    fr(ai_charge), fr(ai_charge, 1), fr(ai_charge, -7),
    fr(ai_charge, -6, (s) => {
      s.monsterinfo.nextframe = FRAME.attak114;
      monster_footstep(s);
    }),
    // dead frames start
    fr(ai_charge, -1), fr(ai_charge, 0, infantry_cock_gun), fr(ai_charge), fr(ai_charge), fr(ai_charge), fr(ai_charge),
    // dead frames end
    fr(ai_charge, -1), fr(ai_charge, -1),
  ],
  runEnd,
);

// old animation, full cock + shoot
const infantry_move_attack3 = move(
  FRAME.attak301,
  FRAME.attak315,
  ofDists(ai_charge, [4, -1, -1, 0, -1, 1, 1, 2, -2, -3, 1, 5, -1, -2, -3], {
    3: infantry_cock_gun,
    9: both(infantry_set_firetime, monster_footstep),
    10: (s, sys) => infantry_fire(s, sys),
  }),
  runEnd,
);

// even older animation, full cock + shoot
const infantry_move_attack5 = move(
  FRAME.attak401,
  FRAME.attak423,
  ofDists(ai_charge, new Array(23).fill(0), {
    6: monster_footstep,
    7: infantry_cock_gun,
    10: (s) => {
      s.monsterinfo.nextframe = s.frame + 1;
    },
    14: infantry_set_firetime,
    15: (s, sys) => infantry_fire(s, sys),
    22: monster_footstep,
  }),
  runEnd,
);

function infantry_fire(self: Entity, sys: EntitySystem): void {
  InfantryMachineGun(self, sys);

  // we fired, so we must cock again before firing
  self.count = 0;

  const mi = self.monsterinfo;
  // check if we ran out of firing time
  if (mi.current_move === infantry_move_attack4) {
    if (sys.timeSeconds >= (mi.fire_wait ?? 0)) {
      monster_done_dodge(self);
      M_SetAnimation(self, infantry_move_attack1, sys, false);
      mi.nextframe = FRAME.attak114;
    } else if (!ai_check_move(self, 8, sys)) {
      // got close to an edge
      M_SetAnimation(self, infantry_move_attack1, sys, false);
      mi.nextframe = FRAME.attak103;
      monster_done_dodge(self);
      mi.attack_state = AttackState.Straight;
    }
  } else if (
    (self.frame >= FRAME.attak101 && self.frame <= FRAME.attak115) ||
    (self.frame >= FRAME.attak301 && self.frame <= FRAME.attak315) ||
    (self.frame >= FRAME.attak401 && self.frame <= FRAME.attak424)
  ) {
    if (sys.timeSeconds >= (mi.fire_wait ?? 0)) {
      mi.aiflags &= ~AIFlags.HoldFrame;
      if (self.frame === FRAME.attak416) mi.nextframe = FRAME.attak420;
    } else {
      mi.aiflags |= AIFlags.HoldFrame;
    }
  }
}

function infantry_swing(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.punch_swing, 1, ATTN_NORM, 0);
}


function infantry_smack(self: Entity, sys: EntitySystem): void {
  const reach = sys.ruleset === 'v321' ? MELEE_DISTANCE_321 : MELEE_DISTANCE;
  if (fire_hit(self, { x: reach, y: 0, z: 0 }, sys.rng.irandomRange(5, 10), 50, sys)) sys.sound(self, CHAN_WEAPON, sound.punch_hit, 1, ATTN_NORM, 0);
  else self.monsterinfo.melee_debounce_time = timeAfter(sys, 1500);
}

const infantry_move_attack2 = move(
  FRAME.attak201,
  FRAME.attak208,
  ofDists(ai_charge, [3, 6, 0, 8, 5, 8, 6, 3], { 2: infantry_swing, 3: monster_footstep, 5: infantry_smack }),
  runEnd,
);

// [Paril-KEX] run-attack, inspired by q2test
function infantry_attack4_refire(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  if (sys.timeSeconds >= (mi.fire_wait ?? 0)) {
    // ran out of firing time
    monster_done_dodge(self);
    M_SetAnimation(self, infantry_move_attack1, sys, false);
    mi.nextframe = FRAME.attak114;
  } else if (mi.aiflags & AIFlags.StandGround || (self.enemy && (range_to(self, self.enemy) < RANGE_RUN_ATTACK || !ai_check_move(self, 8, sys)))) {
    // we got too close, or we can't move forward, switch us back to regular attack
    M_SetAnimation(self, infantry_move_attack1, sys, false);
    mi.nextframe = FRAME.attak103;
    monster_done_dodge(self);
    mi.attack_state = AttackState.Straight;
  } else {
    mi.nextframe = FRAME.run201;
  }
  infantry_fire(self, sys);
}

const fireStep = both(monster_footstep, (s, sys) => infantry_fire(s, sys));
const infantry_move_attack4: MonsterMove = move(
  FRAME.run201,
  FRAME.run208,
  [
    fr(ai_charge, 16, (s, sys) => infantry_fire(s, sys)),
    fr(ai_charge, 16, fireStep),
    fr(ai_charge, 13, (s, sys) => infantry_fire(s, sys)),
    fr(ai_charge, 10, (s, sys) => infantry_fire(s, sys)),
    fr(ai_charge, 16, (s, sys) => infantry_fire(s, sys)),
    fr(ai_charge, 16, fireStep),
    fr(ai_charge, 16, (s, sys) => infantry_fire(s, sys)),
    fr(ai_charge, 16, infantry_attack4_refire),
  ],
  runEnd,
  0.5,
);

// 3.21 m_infantry.c:478-515 infantry_cock_gun, infantry_fire, infantry_frames_attack1.
function infantry_cock_gun_321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.weapon_cock, 1, ATTN_NORM, 0);
  const n = (sys.rng.irandomUint32() & 15) + 10;
  // level.time + n * FRAMETIME, stored in a float
  self.monsterinfo.pausetime = Math.fround(Math.fround(sys.timeSeconds) + n * 0.1);
}

function infantry_fire_321(self: Entity, sys: EntitySystem): void {
  InfantryMachineGun(self, sys);
  if (Math.fround(sys.timeSeconds) >= self.monsterinfo.pausetime) self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
  else self.monsterinfo.aiflags |= AIFlags.HoldFrame;
}

const infantry_move_attack1_321 = move(
  FRAME.attak101,
  FRAME.attak115,
  ofDists(ai_charge, [4, -1, -1, 0, -1, 1, 1, 2, -2, -3, 1, 5, -1, -2, -3], {
    3: infantry_cock_gun_321,
    10: infantry_fire_321,
  }),
  runEnd,
);

function infantry_attack(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // 3.21 m_infantry.c:545-551: melee (< 80u origin-to-origin) -> attack2, else attack1 (no M_CheckClearShot or attack3/5).
    const enemy = self.enemy;
    const dist = enemy ? Math.hypot(self.origin.x - enemy.origin.x, self.origin.y - enemy.origin.y, self.origin.z - enemy.origin.z) : Infinity;
    M_SetAnimation(self, dist < 80 ? infantry_move_attack2 : infantry_move_attack1_321, sys);
    return;
  }
  monster_done_dodge(self);
  const r = range_to(self, self.enemy!);
  const mi = self.monsterinfo;
  if (r <= RANGE_MELEE && (mi.melee_debounce_time ?? 0) <= sys.timeSeconds) {
    M_SetAnimation(self, infantry_move_attack2, sys);
  } else if (M_CheckClearShot(self, monster_flash_offset[MZ2.INFANTRY_MACHINEGUN_1]!, sys)) {
    if (self.count) M_SetAnimation(self, infantry_move_attack1, sys);
    else {
      M_SetAnimation(self, sys.rng.frandom() <= Math.fround(0.1) ? infantry_move_attack5 : infantry_move_attack3, sys);
      mi.nextframe = FRAME.attak405;
    }
  }
}

// PGM

function infantry_jump_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = {
    x: self.velocity.x + forward.x * 100 + up.x * 300,
    y: self.velocity.y + forward.y * 100 + up.y * 300,
    z: self.velocity.z + forward.z * 100 + up.z * 300,
  };
}

function infantry_jump2_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = {
    x: self.velocity.x + forward.x * 150 + up.x * 400,
    y: self.velocity.y + forward.y * 150 + up.y * 400,
    z: self.velocity.z + forward.z * 150 + up.z * 400,
  };
}

function infantry_jump_wait_land(self: Entity, sys: EntitySystem): void {
  if (self.groundentity === null) {
    self.monsterinfo.nextframe = self.frame;
    if (monster_jump_finished(sys, self)) self.monsterinfo.nextframe = self.frame + 1;
  } else {
    self.monsterinfo.nextframe = self.frame + 1;
  }
}

const infantry_move_jump: MonsterMove = move(
  FRAME.jump01,
  FRAME.jump10,
  ofDists(ai_move, new Array(10).fill(0), { 3: infantry_jump_now, 7: infantry_jump_wait_land }),
  runEnd,
);
const infantry_move_jump2: MonsterMove = move(
  FRAME.jump01,
  FRAME.jump10,
  ofDists(ai_move, [-8, -4, -4, 0, 0, 0, 0, 0, 0, 0], { 3: infantry_jump2_now, 7: infantry_jump_wait_land }),
  runEnd,
);

function infantry_jump(self: Entity, result: BlockedJumpResult, sys: EntitySystem): void {
  if (!self.enemy) return;
  monster_done_dodge(self);
  M_SetAnimation(self, result === BlockedJumpResult.JUMP_JUMP_UP ? infantry_move_jump2 : infantry_move_jump, sys);
}

function infantry_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  const result = blocked_checkjump(sys, self, dist);
  if (result !== BlockedJumpResult.NO_JUMP) {
    if (result !== BlockedJumpResult.JUMP_TURN) infantry_jump(self, result, sys);
    return true;
  }
  return blocked_checkplat(sys, self, dist);
}

function infantry_duck(self: Entity, _eta: number, sys: EntitySystem): boolean {
  const m = self.monsterinfo.current_move;
  // if we're jumping, don't dodge
  if (m === infantry_move_jump || m === infantry_move_jump2) return false;

  // don't duck during our firing or melee frames
  if (self.frame === FRAME.attak103 || self.frame === FRAME.attak315 || m === infantry_move_attack2) {
    self.monsterinfo.unduck?.(self);
    return false;
  }

  M_SetAnimation(self, infantry_move_duck, sys);
  return true;
}

function infantry_sidestep(self: Entity, sys: EntitySystem): boolean {
  const mi = self.monsterinfo;
  const m = mi.current_move;
  // if we're jumping, don't dodge
  if (m === infantry_move_jump || m === infantry_move_jump2) return false;
  if (m === infantry_move_run) return true;

  // Don't sidestep if we're already sidestepping, and def not unless we're actually shooting or if we already cocked
  if (
    m !== infantry_move_attack4 &&
    mi.next_move !== infantry_move_attack4 &&
    (self.frame === FRAME.attak103 || self.frame === FRAME.attak311 || self.frame === FRAME.attak416) &&
    !self.count
  ) {
    // give us a fire time boost so we don't end up firing for 1 frame
    mi.fire_wait = (mi.fire_wait ?? 0) + randomTime(sys, 300, 600);
    M_SetAnimation(self, infantry_move_attack4, sys, false);
  }
  return true;
}

function InfantryPrecache(sys: EntitySystem): void {
  for (const name of Object.values(sound)) sys.soundIndex(name);
}

export function SP_monster_infantry(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  const sys = context.entities;
  InfantryPrecache(sys);

  const mi = self.monsterinfo;
  mi.stinky = true;

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/infantry/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  sys.modelIndex('models/monsters/infantry/gibs/head.md2');
  sys.modelIndex('models/monsters/infantry/gibs/chest.md2');
  sys.modelIndex('models/monsters/infantry/gibs/gun.md2');
  sys.modelIndex('models/monsters/infantry/gibs/arm.md2');
  sys.modelIndex('models/monsters/infantry/gibs/foot.md2');

  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: 32 };

  self.health = 100 * context.health_multiplier;
  self.gib_health = context.entities.ruleset === 'v321' ? -40 : -65;
  self.mass = 200;

  self.pain = SP_monster_infantry_pain(sys);
  self.die = SP_monster_infantry_die(sys);

  mi.combat_style = COMBAT_MIXED;

  mi.stand = SP_monster_infantry_stand(sys);
  mi.walk = SP_monster_infantry_walk(sys);
  mi.run = SP_monster_infantry_run(sys);
  if (sys.ruleset === 'v321') {
    mi.dodge = SP_monster_infantry_dodge(sys);
  } else {
    // pmm
    mi.dodge = SP_monster_infantry_dodge2(sys);
    mi.duck = SP_monster_infantry_duck(sys);
    mi.unduck = SP_monster_infantry_unduck(sys);
    mi.sidestep = SP_monster_infantry_sidestep(sys);
    mi.blocked = SP_monster_infantry_blocked(sys);
    // pmm
  }
  mi.attack = SP_monster_infantry_attack(sys);
  mi.melee = undefined;
  mi.sight = SP_monster_infantry_sight(sys);
  mi.idle = SP_monster_infantry_idle(sys);
  mi.setskin = infantry_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, infantry_move_stand, sys);
  mi.scale = MODEL_SCALE;
  mi.can_jump = !(self.spawnflags & SPAWNFLAG_INFANTRY_NOJUMPING);
  mi.drop_height = 192;
  mi.jump_height = 40;

  walkmonster_start(self, sys);
}

export function registerInfantrySpawns(registry: SpawnRegistry): void {
  registry.register('monster_infantry', SP_monster_infantry);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_infantry_pain = bound('entities/monsters/infantry:SP_monster_infantry_pain', (sys: EntitySystem): PainCallback => (s, other, kick, damage, mod) => infantry_pain(s, other, kick, damage, mod, sys));
const SP_monster_infantry_die = bound('entities/monsters/infantry:SP_monster_infantry_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) => infantry_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_monster_infantry_stand = bound('entities/monsters/infantry:SP_monster_infantry_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => infantry_stand(s, sys));
const SP_monster_infantry_walk = bound('entities/monsters/infantry:SP_monster_infantry_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => infantry_walk(s, sys));
const SP_monster_infantry_run = bound('entities/monsters/infantry:SP_monster_infantry_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => infantry_run(s, sys));
const SP_monster_infantry_dodge = bound('entities/monsters/infantry:SP_monster_infantry_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker) => infantry_dodge321(s, attacker, sys));
const SP_monster_infantry_dodge2 = bound('entities/monsters/infantry:SP_monster_infantry_dodge2', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta, tr, gravity) => M_MonsterDodge(s, attacker, eta, tr, !!gravity, sys));
const SP_monster_infantry_duck = bound('entities/monsters/infantry:SP_monster_infantry_duck', (sys: EntitySystem): NonNullable<MonsterInfo['duck']> => (s, eta) => infantry_duck(s, eta, sys));
const SP_monster_infantry_unduck = bound('entities/monsters/infantry:SP_monster_infantry_unduck', (sys: EntitySystem): NonNullable<MonsterInfo['unduck']> => (s) => monster_duck_up(s, sys));
const SP_monster_infantry_sidestep = bound('entities/monsters/infantry:SP_monster_infantry_sidestep', (sys: EntitySystem): NonNullable<MonsterInfo['sidestep']> => (s) => infantry_sidestep(s, sys));
const SP_monster_infantry_blocked = bound('entities/monsters/infantry:SP_monster_infantry_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => infantry_blocked(s, dist, sys));
const SP_monster_infantry_attack = bound('entities/monsters/infantry:SP_monster_infantry_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => infantry_attack(s, sys));
const SP_monster_infantry_sight = bound('entities/monsters/infantry:SP_monster_infantry_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => infantry_sight(s, other, sys));
const SP_monster_infantry_idle = bound('entities/monsters/infantry:SP_monster_infantry_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => infantry_fidget(s, sys));

saveables('entities/monsters/infantry', { runEnd, infantry_setskin, InfantryMachineGun, infantry_shrink, shrinkStep, deadEnd, infantry_set_firetime, infantry_cock_gun, infantry_swing, infantry_smack, infantry_attack4_refire, fireStep, infantry_cock_gun_321, infantry_fire_321, infantry_jump_now, infantry_jump2_now, infantry_jump_wait_land, SP_monster_infantry, infantry_move_stand, infantry_move_fidget, infantry_move_walk, infantry_move_run, infantry_move_run_321, infantry_move_pain1, infantry_move_pain2, infantry_move_death1, infantry_move_death2, infantry_move_death3_v321, infantry_move_death3, infantry_move_duck, infantry_move_duck321, infantry_move_attack1, infantry_move_attack3, infantry_move_attack5, infantry_move_attack2, infantry_move_attack4, infantry_move_attack1_321, infantry_move_jump, infantry_move_jump2 });

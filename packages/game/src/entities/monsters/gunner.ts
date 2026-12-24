/**
 * The gunner, ported whole from the rerelease m_gunner.cpp: stand and fidget, walk and run, the
 * chaingun (open, fire in bursts of eight, refire while it sees its enemy) and the two grenade
 * volleys (which pitch their throw with M_CalculatePitchToFire and can be fired blind), pain, the
 * duck that may lob a grenade, sidesteps, jumps and the death. Every move, frame function and
 * random draw is the C's, in the C's order.
 */
import { type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_NEAR } from '../../ai/constants.js';
import { vectoyaw } from '../../ai/m_move.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { BlockedJumpResult, M_CalculatePitchToFire, PredictAim, blocked_checkjump, blocked_checkplat, monster_jump_finished } from '../../ai/rogue.js';
import type { DamageMod } from '../../combat/damageMods.js';
import { fadd, flength, fnormalized, fscale, fsub, fAngleVectors } from '../../fvec.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  DEFAULT_BULLET_HSPREAD,
  DEFAULT_BULLET_VSPREAD,
  GIB_HEAD,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_AllowSpawn,
  M_CheckClearShot,
  M_CheckGib,
  M_MonsterDodge,
  M_ProjectFlashSource,
  M_SetAnimation,
  duck_down321,
  duck_hold321,
  duck_up321,
  M_ShouldReactToPain,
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
  monster_fire_grenade,
  monster_footstep,
  randomTime,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_gunner.h: the frames this file names. */
const FRAME = {
  stand01: 0, stand30: 29, stand31: 30, stand70: 69, walk07: 76, walk19: 88, run01: 94, run08: 101, runs01: 102, runs06: 107,
  attak101: 108, attak105: 112, attak108: 115, attak111: 118, attak114: 121, attak121: 128, attak209: 137, attak215: 143,
  attak216: 144, attak223: 151, attak224: 152, attak230: 158, pain101: 159, pain118: 176, pain201: 177, pain208: 184,
  pain301: 185, pain305: 189, death01: 190, death11: 200, duck01: 201, duck08: 208, jump01: 209, jump10: 218,
  attak301: 225, attak305: 229, attak309: 233, attak312: 236, attak315: 239, attak324: 248,
} as const;

const MODEL_SCALE = Math.fround(1.15);

const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

const SPAWNFLAG_GUNNER_NOJUMPING = 8;

/** The sounds, in SP_monster_gunner's order (the order their indexes are given). */
const sound = {
  death: 'gunner/death1.wav',
  pain: 'gunner/gunpain2.wav',
  pain2: 'gunner/gunpain1.wav',
  idle: 'gunner/gunidle1.wav',
  open: 'gunner/gunatck1.wav',
  search: 'gunner/gunsrch1.wav',
  sight: 'gunner/sight1.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think?: Think | null): MonsterFrame => ({ ai, dist, think: think ?? null });
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const zeros = (n: number) => new Array<number>(n).fill(0);
const move = (firstframe: number, lastframe: number, f: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (f.length !== lastframe - firstframe + 1) throw new Error(`gunner move ${firstframe}-${lastframe} has ${f.length} frames`);
  return { firstframe, lastframe, frames: f, endfunc };
};

function gunner_idlesound(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

function gunner_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

function gunner_search(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.search, 1, ATTN_NORM, 0);
}

const standEnd: Think = (s, sys) => gunner_stand(s, sys);
const runEnd: Think = (s, sys) => gunner_run(s, sys);

const gunner_move_fidget = move(FRAME.stand31, FRAME.stand70, ofDists(ai_stand, zeros(40), { 7: gunner_idlesound }), standEnd);

function gunner_fidget(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) return;
  if (sys.ruleset !== 'v321' && self.enemy) return;
  if (sys.rng.frandom() <= Math.fround(0.05)) M_SetAnimation(self, gunner_move_fidget, sys);
}

const gunner_move_stand = move(FRAME.stand01, FRAME.stand30, ofDists(ai_stand, zeros(30), { 9: gunner_fidget, 19: gunner_fidget, 29: gunner_fidget }), null);

function gunner_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gunner_move_stand, sys);
}

const gunner_move_walk = move(FRAME.walk07, FRAME.walk19, ofDists(ai_walk, [0, 3, 4, 5, 7, 2, 6, 4, 2, 7, 5, 7, 4], { 5: monster_footstep, 12: monster_footstep }), null);

function gunner_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gunner_move_walk, sys);
}

const gunner_move_run = move(
  FRAME.run01,
  FRAME.run08,
  ofDists(ai_run, [26, 9, 9, 9, 15, 10, 13, 6], { 1: monster_footstep, 3: (s) => monster_done_dodge(s), 5: monster_footstep }),
  null,
);

function gunner_run(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);
  if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, gunner_move_stand, sys);
  else M_SetAnimation(self, gunner_move_run, sys);
}

const gunner_move_pain3 = move(FRAME.pain301, FRAME.pain305, ofDists(ai_move, [-3, 1, 1, 0, 1]), runEnd);
const gunner_move_pain2 = move(FRAME.pain201, FRAME.pain208, ofDists(ai_move, [-2, 11, 6, 2, -1, -7, -2, -7], { 2: monster_footstep, 7: monster_footstep }), runEnd);
const gunner_move_pain1 = move(
  FRAME.pain101,
  FRAME.pain118,
  ofDists(ai_move, [2, 0, -5, 3, -1, 0, 0, 0, 0, 1, 1, 2, 1, 0, -2, -2, 0, 0], { 4: monster_footstep, 12: monster_footstep, 17: monster_footstep }),
  runEnd,
);

function gunner_pain(self: Entity, _other: Entity | null, _kick: number, damage: number, mod: DamageMod, sys: EntitySystem): void {
  monster_done_dodge(self);

  const m = self.monsterinfo.current_move;
  if (m === gunner_move_jump || m === gunner_move_jump2) return;

  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 3000);

  if (brandom(sys)) sys.sound(self, CHAN_VOICE, sound.pain, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.pain2, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  if (damage <= 10) M_SetAnimation(self, gunner_move_pain3, sys);
  else if (damage <= 25) M_SetAnimation(self, gunner_move_pain2, sys);
  else M_SetAnimation(self, gunner_move_pain1, sys);

  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;

  // PMM - clear duck flag
  // 3.21's pain leaves a ducked gunner ducked
  if (sys.ruleset !== 'v321' && self.monsterinfo.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);
}

function gunner_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function gunner_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  monster_dead(self, sys);
}

function gunner_shrink(self: Entity, sys: EntitySystem): void {
  // a rerelease addition: 3.21 corpses keep their box until the death move ends
  if (sys.ruleset === 'v321') return;
  self.maxs = { ...self.maxs, z: -4 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const gunner_move_death = move(
  FRAME.death01,
  FRAME.death11,
  ofDists(ai_move, [0, 0, 0, -7, -3, -5, 8, 6, 0, 0, 0], { 2: monster_footstep, 3: gunner_shrink, 8: monster_footstep }),
  (s, sys) => gunner_dead(s, sys),
);

function gunner_die(self: Entity, _inflictor: Entity | null, _attacker: Entity | null, damage: number, _point: Vec3, mod: DamageMod, sys: EntitySystem): void {
  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    if (sys.ruleset === 'v321') {
      // 3.21 m_gunner.c:340-349: 2 bone gibs, 4 sm_meat gibs, and head2 via ThrowHead.
      for (let n = 0; n < 2; n++) ThrowGib321(self, 'models/objects/gibs/bone/tris.md2', damage, 0, sys);
      for (let n = 0; n < 4; n++) ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, 0, sys);
      ThrowHead321(self, 'models/objects/gibs/head2/tris.md2', damage, 0, sys);
      self.deadflag = DeadFlag.Dead;
      return;
    }
    self.skin = Math.trunc(self.skin / 2);
    ThrowGibs(self, damage, [
      { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
      { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
      { name: 'models/monsters/gunner/gibs/chest.md2', type: GIB_SKINNED },
      { name: 'models/monsters/gunner/gibs/garm.md2', type: GIB_SKINNED | GIB_UPRIGHT },
      { name: 'models/monsters/gunner/gibs/gun.md2', type: GIB_SKINNED | GIB_UPRIGHT },
      { name: 'models/monsters/gunner/gibs/foot.md2', type: GIB_SKINNED },
      { name: 'models/monsters/gunner/gibs/head.md2', type: GIB_SKINNED | GIB_HEAD },
    ], sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  M_SetAnimation(self, gunner_move_death, sys);
}

// PMM - changed to duck code for new dodge
const gunner_move_duck = move(
  FRAME.duck01,
  FRAME.duck08,
  ofDists(ai_move, [1, 1, 1, 0, -1, -1, 0, -1], { 0: monster_duck_down, 2: monster_duck_hold, 6: monster_duck_up }),
  runEnd,
);

/** 3.21 m_gunner.c gunner_duck_down: on hard and above it may lob a grenade as it goes down. */
function gunner_duck_down321(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.Ducked) return;
  // id sets the flag, then fires: GunnerGrenade does not read it
  if (sys.skill >= 2 && sys.rng.frandom() > 0.5) GunnerGrenade(self, sys);
  duck_down321(self, sys);
}

const gunner_move_duck321 = move(
  FRAME.duck01,
  FRAME.duck08,
  ofDists(ai_move, [1, 1, 1, 0, -1, -1, 0, -1], { 0: gunner_duck_down321, 2: duck_hold321, 6: duck_up321 }),
  runEnd,
);

/** 3.21 m_gunner.c gunner_dodge. */
function gunner_dodge321(self: Entity, attacker: Entity | null, sys: EntitySystem): void {
  if (sys.rng.frandom() > 0.25) return;
  if (!self.enemy) self.enemy = attacker;
  M_SetAnimation(self, gunner_move_duck321, sys);
}

function gunner_opengun(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.open, 1, ATTN_IDLE, 0);
}

function GunnerFire(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  const flash_number = MZ2.GUNNER_MACHINEGUN_1 + (self.frame - FRAME.attak216);
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, forward, right, sys);
  let aim: Vec3;
  if (sys.ruleset === 'v321') {
    // 3.21 m_gunner.c:440-445: project enemy back -0.2s and add viewheight (no PredictAim RNG/offset).
    const f = Math.fround;
    const target = {
      x: f(enemy.origin.x + f(f(-0.2) * enemy.velocity.x)),
      y: f(enemy.origin.y + f(f(-0.2) * enemy.velocity.y)),
      z: f(f(enemy.origin.z + f(f(-0.2) * enemy.velocity.z)) + enemy.viewheight),
    };
    aim = fnormalized(fsub(target, start));
  } else {
    aim = PredictAim(sys, self, enemy, start, 0, true, Math.fround(-0.2)).aimdir;
  }
  monster_fire_bullet(self, start, aim, 3, 4, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, flash_number, sys);
}

/** A blind-fire target that is set (the C's vec3_t is true when any part is not zero). */
const blindTarget = (self: Entity): Vec3 | null => {
  const t = self.monsterinfo.blind_fire_target;
  return t && (t.x || t.y || t.z) ? t : null;
};

function gunner_grenade_check(self: Entity, sys: EntitySystem): boolean {
  if (!self.enemy) return false;

  const out: { start?: Vec3 } = {};
  if (!M_CheckClearShot(self, monster_flash_offset[MZ2.GUNNER_GRENADE_1]!, sys, out)) return false;
  const start = out.start!;

  // check for flag telling us that we're blindfiring
  const target = self.monsterinfo.aiflags & AIFlags.ManualSteering
    ? (self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 })
    : self.enemy.origin;

  // see if we're too close
  const dir = fsub(target, start);
  if (flength(dir) < 100) return false;

  // check to see that we can trace to the player before we start tossing grenades around.
  return M_CalculatePitchToFire(sys, self, target, start, fnormalized(dir), 600, 2.5, false) !== null;
}

function GunnerGrenade(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // 3.21 m_gunner.c:449: fires straight along forward at 600 speed, no pitch/spread RNG.
    const flash_number =
      self.frame === FRAME.attak105 ? MZ2.GUNNER_GRENADE_1
      : self.frame === FRAME.attak108 ? MZ2.GUNNER_GRENADE_2
      : self.frame === FRAME.attak111 ? MZ2.GUNNER_GRENADE_3
      : MZ2.GUNNER_GRENADE_4;
    const { forward, right } = fAngleVectors(self.angles);
    const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, forward, right, sys);
    monster_fire_grenade(self, start, forward, 50, 600, flash_number, 0, 0, sys);
    return;
  }
  const f = Math.fround;
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  // pmm
  const blindfire = !!(self.monsterinfo.aiflags & AIFlags.ManualSteering);

  let spread: number;
  let flash_number: number;
  if (self.frame === FRAME.attak105 || self.frame === FRAME.attak309) {
    spread = f(-0.1);
    flash_number = MZ2.GUNNER_GRENADE_1;
  } else if (self.frame === FRAME.attak108 || self.frame === FRAME.attak312) {
    spread = f(-0.05);
    flash_number = MZ2.GUNNER_GRENADE_2;
  } else if (self.frame === FRAME.attak111 || self.frame === FRAME.attak315) {
    spread = f(0.05);
    flash_number = MZ2.GUNNER_GRENADE_3;
  } else {
    // (self->s.frame == FRAME_attak114)
    self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    spread = f(0.1);
    flash_number = MZ2.GUNNER_GRENADE_4;
  }

  if (self.frame >= FRAME.attak301 && self.frame <= FRAME.attak324) flash_number = MZ2.GUNNER_GRENADE2_1 + (MZ2.GUNNER_GRENADE_4 - flash_number);

  // pmm: if we're shooting blind and we still can't see our enemy
  let target: Vec3;
  if (blindfire && !visible(self, enemy, sys)) {
    // and we have a valid blind_fire_target
    const t = blindTarget(self);
    if (!t) return;
    target = t;
  } else {
    target = enemy.origin;
  }

  const { forward, right, up } = fAngleVectors(self.angles); // PGM
  const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, forward, right, sys);

  // PGM
  let pitch = 0;
  {
    let aim = fsub(target, self.origin);
    const dist = flength(aim);
    // aim up if they're on the same level as me and far away.
    if (dist > 512 && aim.z < 64 && aim.z > -64) aim = { ...aim, z: f(aim.z + f(dist - 512)) };
    aim = fnormalized(aim);
    pitch = aim.z;
    if (pitch > f(0.4)) pitch = f(0.4);
    else if (pitch < f(-0.5)) pitch = f(-0.5);
  }
  // PGM

  let aim = fadd(forward, fscale(right, spread));
  aim = fadd(aim, fscale(up, pitch));

  // try search for best pitch
  const pitched = M_CalculatePitchToFire(sys, self, target, start, aim, 600, 2.5, false);
  if (pitched) {
    // g++ evaluates a call's arguments right to left, so id's draws the up adjust first
    const up_adjust = f(sys.rng.frandom() * 10);
    const right_adjust = f(sys.rng.crandomOpen() * 10);
    monster_fire_grenade(self, start, pitched.aimDir, 50, 600, flash_number, right_adjust, up_adjust, sys);
  } else {
    // normal shot
    const up_adjust = f(200 + f(sys.rng.crandomOpen() * 10));
    const right_adjust = f(sys.rng.crandomOpen() * 10);
    monster_fire_grenade(self, start, aim, 50, 600, flash_number, right_adjust, up_adjust, sys);
  }
}

const gunner_move_attack_chain = move(FRAME.attak209, FRAME.attak215, ofDists(ai_charge, zeros(7), { 0: gunner_opengun }), (s, sys) => gunner_fire_chain(s, sys));
const gunner_move_fire_chain = move(
  FRAME.attak216,
  FRAME.attak223,
  ofDists(ai_charge, zeros(8), Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i, GunnerFire]))),
  (s, sys) => gunner_refire_chain(s, sys),
);
const gunner_move_endfire_chain = move(FRAME.attak224, FRAME.attak230, ofDists(ai_charge, zeros(7), { 6: monster_footstep }), runEnd);

function gunner_blind_check(self: Entity): void {
  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    const aim = fsub(self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 }, self.origin);
    self.ideal_yaw = vectoyaw(aim);
  }
}

const grenadeThinks = { 0: (s: Entity) => gunner_blind_check(s), 4: GunnerGrenade, 7: GunnerGrenade, 10: GunnerGrenade, 13: GunnerGrenade };
const gunner_move_attack_grenade = move(FRAME.attak101, FRAME.attak121, ofDists(ai_charge, zeros(21), grenadeThinks), runEnd);
const gunner_move_attack_grenade2 = move(FRAME.attak305, FRAME.attak324, ofDists(ai_charge, zeros(20), grenadeThinks), runEnd);

function gunner_attack(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // 3.21 m_gunner.c:547: RANGE_MELEE (< 80u) -> chain, else 50/50 grenade vs chain (no blindfire/checkclearshot/grenade2).
    const enemy = self.enemy!;
    const dist = Math.hypot(self.origin.x - enemy.origin.x, self.origin.y - enemy.origin.y, self.origin.z - enemy.origin.z);
    if (dist < 80) {
      M_SetAnimation(self, gunner_move_attack_chain, sys);
    } else if (sys.rng.frandom() <= 0.5) {
      M_SetAnimation(self, gunner_move_attack_grenade, sys);
    } else {
      M_SetAnimation(self, gunner_move_attack_chain, sys);
    }
    return;
  }
  const mi = self.monsterinfo;
  monster_done_dodge(self);

  // PMM
  if (mi.attack_state === AttackState.Blind) {
    if (self.timestamp > sys.timeSeconds) return;

    // setup shot probabilities
    const delay = mi.blind_fire_delay ?? 0;
    let chance: number;
    if (delay < 1) chance = 1;
    else if (delay < 7.5) chance = Math.fround(0.4);
    else chance = Math.fround(0.1);

    const r = sys.rng.frandom();

    // minimum of 4.1 seconds, plus 0-3, after the shots are done
    mi.blind_fire_delay = Math.round((delay + 4.1 + sys.rng.randomTime(3000) / 1000) * 1000) / 1000;

    // don't shoot at the origin
    if (!blindTarget(self)) return;

    // don't shoot if the dice say not to
    if (r > chance) return;

    // turn on manual steering to signal both manual steering and blindfire
    mi.aiflags |= AIFlags.ManualSteering;

    if (gunner_grenade_check(self, sys)) {
      // if the check passes, go for the attack
      M_SetAnimation(self, brandom(sys) ? gunner_move_attack_grenade2 : gunner_move_attack_grenade, sys);
      mi.attack_finished = Math.round((sys.timeSeconds + sys.rng.randomTime(2000) / 1000) * 1000) / 1000;
    } else {
      // turn off blindfire flag
      mi.aiflags &= ~AIFlags.ManualSteering;
    }

    self.timestamp = Math.round((sys.timeSeconds + randomTime(sys, 2000, 3000)) * 1000) / 1000;
    return;
  }
  // pmm

  // PGM - gunner needs to use his chaingun if he's being attacked by a tesla.
  if (
    self.timestamp > sys.timeSeconds ||
    (range_to(self, self.enemy!) <= Math.fround(RANGE_NEAR * Math.fround(0.35)) && M_CheckClearShot(self, monster_flash_offset[MZ2.GUNNER_MACHINEGUN_1]!, sys))
  ) {
    M_SetAnimation(self, gunner_move_attack_chain, sys);
  } else if (self.timestamp <= sys.timeSeconds && sys.rng.frandom() <= 0.5 && gunner_grenade_check(self, sys)) {
    M_SetAnimation(self, brandom(sys) ? gunner_move_attack_grenade2 : gunner_move_attack_grenade, sys);
    self.timestamp = Math.round((sys.timeSeconds + randomTime(sys, 2000, 3000)) * 1000) / 1000;
  } else if (M_CheckClearShot(self, monster_flash_offset[MZ2.GUNNER_MACHINEGUN_1]!, sys)) {
    M_SetAnimation(self, gunner_move_attack_chain, sys);
  }
}

function gunner_fire_chain(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gunner_move_fire_chain, sys);
}

function gunner_refire_chain(self: Entity, sys: EntitySystem): void {
  if (self.enemy!.health > 0 && visible(self, self.enemy!, sys) && sys.rng.frandom() <= 0.5) {
    M_SetAnimation(self, gunner_move_fire_chain, sys, false);
    return;
  }
  M_SetAnimation(self, gunner_move_endfire_chain, sys, false);
}

// PGM
function gunner_jump_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, 100));
  self.velocity = fadd(self.velocity, fscale(up, 300));
}

function gunner_jump2_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, 150));
  self.velocity = fadd(self.velocity, fscale(up, 400));
}

function gunner_jump_wait_land(self: Entity, sys: EntitySystem): void {
  if (self.groundentity === null) {
    self.monsterinfo.nextframe = self.frame;
    if (monster_jump_finished(sys, self)) self.monsterinfo.nextframe = self.frame + 1;
  } else {
    self.monsterinfo.nextframe = self.frame + 1;
  }
}

const gunner_move_jump: MonsterMove = move(FRAME.jump01, FRAME.jump10, ofDists(ai_move, zeros(10), { 3: gunner_jump_now, 6: gunner_jump_wait_land }), runEnd);
const gunner_move_jump2: MonsterMove = move(
  FRAME.jump01,
  FRAME.jump10,
  ofDists(ai_move, [-8, -4, -4, 0, 0, 0, 0, 0, 0, 0], { 3: gunner_jump2_now, 6: gunner_jump_wait_land }),
  runEnd,
);

function gunner_jump(self: Entity, result: BlockedJumpResult, sys: EntitySystem): void {
  if (!self.enemy) return;
  monster_done_dodge(self);
  M_SetAnimation(self, result === BlockedJumpResult.JUMP_JUMP_UP ? gunner_move_jump2 : gunner_move_jump, sys);
}

function gunner_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  if (blocked_checkplat(sys, self, dist)) return true;
  const result = blocked_checkjump(sys, self, dist);
  if (result !== BlockedJumpResult.NO_JUMP) {
    if (result !== BlockedJumpResult.JUMP_TURN) gunner_jump(self, result, sys);
    return true;
  }
  return false;
}

// PMM - new duck code
function gunner_duck(self: Entity, _eta: number, sys: EntitySystem): boolean {
  const m = self.monsterinfo.current_move;
  if (m === gunner_move_jump2 || m === gunner_move_jump) return false;

  if (m === gunner_move_attack_chain || m === gunner_move_fire_chain || m === gunner_move_attack_grenade || m === gunner_move_attack_grenade2) {
    // if we're shooting don't dodge
    self.monsterinfo.unduck?.(self);
    return false;
  }

  if (sys.rng.frandom() > 0.5) GunnerGrenade(self, sys);

  M_SetAnimation(self, gunner_move_duck, sys);
  return true;
}

function gunner_sidestep(self: Entity, sys: EntitySystem): boolean {
  const m = self.monsterinfo.current_move;
  if (m === gunner_move_jump2 || m === gunner_move_jump || m === gunner_move_pain1) return false;

  if (m === gunner_move_attack_chain || m === gunner_move_fire_chain || m === gunner_move_attack_grenade || m === gunner_move_attack_grenade2) {
    // if we're shooting, don't dodge
    return false;
  }

  if (m !== gunner_move_run) M_SetAnimation(self, gunner_move_run, sys);
  return true;
}

/** QUAKED monster_gunner (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight NoJumping */
export function SP_monster_gunner(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  for (const name of Object.values(sound)) sys.soundIndex(name);
  sys.soundIndex('gunner/gunatck2.wav');
  sys.soundIndex('gunner/gunatck3.wav');

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/gunner/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  sys.modelIndex('models/monsters/gunner/gibs/chest.md2');
  sys.modelIndex('models/monsters/gunner/gibs/foot.md2');
  sys.modelIndex('models/monsters/gunner/gibs/garm.md2');
  sys.modelIndex('models/monsters/gunner/gibs/gun.md2');
  sys.modelIndex('models/monsters/gunner/gibs/head.md2');

  self.mins = { x: -16, y: -16, z: -24 };
  // 1998 m_gunner.c:604 uses maxs[2] = 32 (rerelease raised it to 36).
  self.maxs = { x: 16, y: 16, z: sys.ruleset === 'v321' ? 32 : 36 };

  self.health = 175 * context.health_multiplier;
  self.gib_health = -70;
  self.mass = 200;

  self.pain = SP_monster_gunner_pain(sys);
  self.die = SP_monster_gunner_die(sys);

  const mi = self.monsterinfo;
  mi.stand = SP_monster_gunner_stand(sys);
  mi.walk = SP_monster_gunner_walk(sys);
  mi.run = SP_monster_gunner_run(sys);
  if (sys.ruleset === 'v321') {
    mi.dodge = SP_monster_gunner_dodge(sys);
  } else {
    // pmm
    mi.dodge = SP_monster_gunner_dodge2(sys);
    mi.duck = SP_monster_gunner_duck(sys);
    mi.unduck = SP_monster_gunner_unduck(sys);
    mi.sidestep = SP_monster_gunner_sidestep(sys);
    mi.blocked = SP_monster_gunner_blocked(sys); // PGM
    // pmm
  }
  mi.attack = SP_monster_gunner_attack(sys);
  mi.melee = undefined;
  mi.sight = SP_monster_gunner_sight(sys);
  mi.search = SP_monster_gunner_search(sys);
  mi.setskin = gunner_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, gunner_move_stand, sys);
  mi.scale = MODEL_SCALE;

  // PMM
  mi.blindfire = true;
  mi.can_jump = !(self.spawnflags & SPAWNFLAG_GUNNER_NOJUMPING);
  mi.drop_height = 192;
  mi.jump_height = 40;

  walkmonster_start(self, sys);
}

export function registerGunnerSpawns(registry: SpawnRegistry): void {
  registry.register('monster_gunner', SP_monster_gunner);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_gunner_pain = bound('entities/monsters/gunner:SP_monster_gunner_pain', (sys: EntitySystem): PainCallback => (s, other, kick, damage, mod) => gunner_pain(s, other, kick, damage, mod, sys));
const SP_monster_gunner_die = bound('entities/monsters/gunner:SP_monster_gunner_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) => gunner_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_monster_gunner_stand = bound('entities/monsters/gunner:SP_monster_gunner_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => gunner_stand(s, sys));
const SP_monster_gunner_walk = bound('entities/monsters/gunner:SP_monster_gunner_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => gunner_walk(s, sys));
const SP_monster_gunner_run = bound('entities/monsters/gunner:SP_monster_gunner_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => gunner_run(s, sys));
const SP_monster_gunner_dodge = bound('entities/monsters/gunner:SP_monster_gunner_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker) => gunner_dodge321(s, attacker, sys));
const SP_monster_gunner_dodge2 = bound('entities/monsters/gunner:SP_monster_gunner_dodge2', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta, tr, gravity) => M_MonsterDodge(s, attacker, eta, tr, !!gravity, sys));
const SP_monster_gunner_duck = bound('entities/monsters/gunner:SP_monster_gunner_duck', (sys: EntitySystem): NonNullable<MonsterInfo['duck']> => (s, eta) => gunner_duck(s, eta, sys));
const SP_monster_gunner_unduck = bound('entities/monsters/gunner:SP_monster_gunner_unduck', (sys: EntitySystem): NonNullable<MonsterInfo['unduck']> => (s) => monster_duck_up(s, sys));
const SP_monster_gunner_sidestep = bound('entities/monsters/gunner:SP_monster_gunner_sidestep', (sys: EntitySystem): NonNullable<MonsterInfo['sidestep']> => (s) => gunner_sidestep(s, sys));
const SP_monster_gunner_blocked = bound('entities/monsters/gunner:SP_monster_gunner_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => gunner_blocked(s, dist, sys));
const SP_monster_gunner_attack = bound('entities/monsters/gunner:SP_monster_gunner_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => gunner_attack(s, sys));
const SP_monster_gunner_sight = bound('entities/monsters/gunner:SP_monster_gunner_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => gunner_sight(s, other, sys));
const SP_monster_gunner_search = bound('entities/monsters/gunner:SP_monster_gunner_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (s) => gunner_search(s, sys));

saveables('entities/monsters/gunner', { gunner_idlesound, standEnd, runEnd, gunner_fidget, gunner_setskin, gunner_shrink, gunner_duck_down321, gunner_opengun, GunnerFire, GunnerGrenade, gunner_jump_now, gunner_jump2_now, gunner_jump_wait_land, SP_monster_gunner, gunner_move_fidget, gunner_move_stand, gunner_move_walk, gunner_move_run, gunner_move_pain3, gunner_move_pain2, gunner_move_pain1, gunner_move_death, gunner_move_duck, gunner_move_duck321, gunner_move_attack_chain, gunner_move_fire_chain, gunner_move_endfire_chain, gunner_move_attack_grenade, gunner_move_attack_grenade2, gunner_move_jump, gunner_move_jump2 });

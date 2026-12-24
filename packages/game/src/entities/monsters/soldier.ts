/**
 * The soldiers, ported whole from the rerelease m_soldier.cpp: the light (blaster), shotgun and
 * machinegun guards, and Xatrix's ripper, hyperblaster and laser guards (style 1). Every move,
 * frame function and random draw is the C's, in the C's order, so the lockstep against the
 * rerelease game holds them frame for frame.
 *
 * count picks the weapon (0-1 blaster or ripper, 2-3 shotgun or hyperblaster, 4-5 machinegun or
 * laser), dmg is set while a shotgun guard needs to cock, and radius_dmg forces a refire.
 */
import { EntityEffects, normalizeVec3, lengthVec3, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_MELEE, RANGE_NEAR } from '../../ai/constants.js';
import { vectoyaw } from '../../ai/m_move.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { PredictAim, blocked_checkplat } from '../../ai/rogue.js';
import { DamageMod } from '../../combat/damageMods.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { dabeam_update, monster_fire_blueblaster, monster_fire_dabeam, monster_fire_ionripper } from './attack.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  DEFAULT_BULLET_HSPREAD,
  DEFAULT_BULLET_VSPREAD,
  GIB_HEAD,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_CheckClearShot,
  M_CheckGib,
  M_MonsterDodge,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  ThrowGib321,
  ThrowHead321,
  monster_dead,
  monster_done_dodge,
  duck_down321,
  duck_hold321,
  duck_up321,
  monster_duck_down,
  monster_duck_hold,
  monster_duck_up,
  monster_fire_blaster,
  monster_fire_bullet,
  monster_fire_shotgun,
  M_AllowSpawn,
  monster_footstep,
  randomTime,
  timeAfter,
} from './support.js';
import { fAngleVectors, fvectoangles, vectoangles321, fsub, flength, fma3, fnormalized, fdot, fadd, fscale } from '../../fvec.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_soldier.h: the frames this file names. */
const FRAME = {
  attak101: 0, attak102: 1, attak103: 2, attak106: 5, attak110: 9, attak112: 11,
  attak201: 12, attak204: 15, attak205: 16, attak210: 21, attak216: 27, attak218: 29,
  attak301: 30, attak303: 32, attak309: 38, attak401: 39, attak406: 44,
  duck01: 45, duck05: 49,
  pain101: 50, pain105: 54, pain201: 55, pain207: 61, pain301: 62, pain318: 79, pain401: 80, pain417: 96,
  run01: 97, run02: 98, run03: 99, run08: 104,
  runs01: 109, runs03: 111, runs09: 117, runs14: 122,
  runt01: 127, runt08: 134, runt19: 145,
  stand101: 146, stand130: 175, stand301: 176, stand322: 197, stand339: 214,
  walk101: 215, walk133: 247, walk209: 256, walk218: 265,
  death101: 272, death126: 297, death136: 307, death201: 308, death235: 342, death301: 343, death345: 387,
  death401: 388, death413: 400, death453: 440, death501: 441, death524: 464, death601: 465, death610: 474,
  stand201: 527, stand240: 566, attak501: 567, attak508: 574,
} as const;

const MODEL_SCALE = Math.fround(1.2);

/** CHAN_*, ATTN_* */
const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

const SPAWNFLAG_SOLDIER_BLIND = 8;
const SPAWNFLAG_MONSTER_DEAD = 1 << 16;
/** HACKFLAG_END_CUTSCENE (n64) */
const HACKFLAG_END_CUTSCENE = 4;

const sound = {
  idle: 'soldier/solidle1.wav',
  sight1: 'soldier/solsght1.wav',
  sight2: 'soldier/solsrch1.wav',
  pain_light: 'soldier/solpain2.wav',
  pain: 'soldier/solpain1.wav',
  pain_ss: 'soldier/solpain3.wav',
  death_light: 'soldier/soldeth2.wav',
  death: 'soldier/soldeth1.wav',
  death_ss: 'soldier/soldeth3.wav',
  cock: 'infantry/infatck3.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think?: Think): MonsterFrame => ({ ai, dist, think: think ?? null });
const frames = (n: number, ai: Ai): MonsterFrame[] => Array.from({ length: n }, () => fr(ai));
const move = (firstframe: number, lastframe: number, f: MonsterFrame[], endfunc: Think | null, sidestep_scale = 0): MonsterMove => {
  if (f.length !== lastframe - firstframe + 1) throw new Error(`soldier move ${firstframe}-${lastframe} has ${f.length} frames`);
  return { firstframe, lastframe, frames: f, endfunc, sidestep_scale };
};
/** Frames with a think on the given (0-based) indices. */
const withThinks = (f: MonsterFrame[], thinks: Record<number, Think>) => {
  for (const [i, t] of Object.entries(thinks)) f[Number(i)]!.think = t;
  return f;
};

function soldier_start_charge(self: Entity): void {
  self.monsterinfo.aiflags |= AIFlags.Charging;
}

function soldier_stop_charge(self: Entity): void {
  self.monsterinfo.aiflags &= ~AIFlags.Charging;
}

function soldier_idle(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() > Math.fround(0.8)) sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

function soldier_cock(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.cock, 1, self.frame === FRAME.stand322 ? ATTN_IDLE : ATTN_NORM, 0);
  // [Paril-KEX] reset cockness
  self.dmg = 0;
}

// RAFAEL
function soldierh_hyper_laser_sound_start(self: Entity, sys: EntitySystem): void {
  if (self.style === 1 && self.count >= 2 && self.count < 4) self.monsterinfo.weapon_sound = sys.soundIndex('weapons/hyprbl1a.wav');
}

function soldierh_hyper_laser_sound_end(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.weapon_sound) {
    if (self.count >= 2 && self.count < 4) sys.sound(self, CHAN_AUTO, 'weapons/hyprbd1a.wav', 1, ATTN_NORM, 0);
    self.monsterinfo.weapon_sound = 0;
  }
}

// STAND

const soldier_move_stand1 = move(FRAME.stand101, FRAME.stand130, withThinks(frames(30, ai_stand), { 0: soldier_idle }), (s, sys) => soldier_stand(s, sys));
const soldier_move_stand2 = move(FRAME.stand201, FRAME.stand240, withThinks(frames(40, ai_stand), { 13: monster_footstep, 39: monster_footstep }), (s, sys) =>
  soldier_stand(s, sys),
);
const soldier_move_stand3 = move(FRAME.stand301, FRAME.stand339, withThinks(frames(39, ai_stand), { 21: soldier_cock }), (s, sys) => soldier_stand(s, sys));

function soldier_stand(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // m_soldier.c 3.21: short-circuits random() when already in stand3; no stand2.
    if (self.monsterinfo.current_move === soldier_move_stand3 || sys.rng.frandom() < Math.fround(0.8)) {
      M_SetAnimation(self, soldier_move_stand1, sys);
    } else {
      M_SetAnimation(self, soldier_move_stand3, sys);
    }
    return;
  }
  const r = sys.rng.frandom();
  if (self.monsterinfo.current_move !== soldier_move_stand1 || r < Math.fround(0.6)) M_SetAnimation(self, soldier_move_stand1, sys);
  else if (r < Math.fround(0.8)) M_SetAnimation(self, soldier_move_stand2, sys);
  else M_SetAnimation(self, soldier_move_stand3, sys);
  soldierh_hyper_laser_sound_end(self, sys);
}

// WALK

function soldier_walk1_random(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() > Math.fround(0.1)) self.monsterinfo.nextframe = FRAME.walk101;
}

const soldier_move_walk1 = move(
  FRAME.walk101,
  FRAME.walk133,
  [
    fr(ai_walk, 3), fr(ai_walk, 6), fr(ai_walk, 2), fr(ai_walk, 2, monster_footstep), fr(ai_walk, 2), fr(ai_walk, 1),
    fr(ai_walk, 6), fr(ai_walk, 5), fr(ai_walk, 3, monster_footstep), fr(ai_walk, -1, soldier_walk1_random),
    ...frames(23, ai_walk),
  ],
  null,
);

const soldier_move_walk2 = move(
  FRAME.walk209,
  FRAME.walk218,
  [
    fr(ai_walk, 4, monster_footstep), fr(ai_walk, 4), fr(ai_walk, 9), fr(ai_walk, 8), fr(ai_walk, 5),
    fr(ai_walk, 1, monster_footstep), fr(ai_walk, 3), fr(ai_walk, 7), fr(ai_walk, 6), fr(ai_walk, 7),
  ],
  null,
);

function soldier_walk(self: Entity, sys: EntitySystem): void {
  // [Paril-KEX] during N64 cutscene, always use fast walk or we bog down the line
  if (!(self.hackflags & HACKFLAG_END_CUTSCENE) && sys.rng.frandom() < 0.5) M_SetAnimation(self, soldier_move_walk1, sys);
  else M_SetAnimation(self, soldier_move_walk2, sys);
}

// RUN

export const soldier_move_start_run = move(FRAME.run01, FRAME.run02, [fr(ai_run, 7), fr(ai_run, 5)], (s, sys) => soldier_run(s, sys));

export const soldier_move_run = move(
  FRAME.run03,
  FRAME.run08,
  [
    fr(ai_run, 10),
    fr(ai_run, 11, (s) => {
      monster_done_dodge(s);
      monster_footstep(s);
    }),
    fr(ai_run, 11),
    fr(ai_run, 16),
    fr(ai_run, 10, monster_footstep),
    fr(ai_run, 15, monster_done_dodge),
  ],
  null,
);

export function soldier_run(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);
  soldierh_hyper_laser_sound_end(self, sys);

  if (self.monsterinfo.aiflags & AIFlags.StandGround) {
    M_SetAnimation(self, soldier_move_stand1, sys);
    return;
  }

  const m = self.monsterinfo.current_move;
  if (m === soldier_move_walk1 || m === soldier_move_walk2 || m === soldier_move_start_run || (sys.ruleset !== 'v321' && m === soldier_move_run))
    M_SetAnimation(self, soldier_move_run, sys);
  else M_SetAnimation(self, soldier_move_start_run, sys);
}

// PAIN

const pain = (dists: number[], thinks: Record<number, Think> = {}) => withThinks(dists.map((d) => fr(ai_move, d)), thinks);
const runEnd: Think = (s, sys) => soldier_run(s, sys);

const soldier_move_pain1 = move(FRAME.pain101, FRAME.pain105, pain([-3, 4, 1, 1, 0]), runEnd);
const soldier_move_pain2 = move(FRAME.pain201, FRAME.pain207, pain([-13, -1, 2, 4, 2, 3, 2]), runEnd);
const soldier_move_pain3 = move(
  FRAME.pain301,
  FRAME.pain318,
  pain([-8, 10, -4, -1, -3, 0, 3, 0, 0, 0, 0, 1, 0, 1, 2, 4, 3, 2], { 2: monster_footstep, 17: monster_footstep }),
  runEnd,
);
const soldier_move_pain4 = move(FRAME.pain401, FRAME.pain417, pain([0, 0, 0, -10, -6, 8, 4, 1, 0, 2, 5, 2, -1, -1, 3, 2, 0]), runEnd);

function soldier_pain(self: Entity, _other: Entity | null, _kick: number, _damage: number, mod: DamageMod, sys: EntitySystem): void {
  monster_done_dodge(self);
  soldier_stop_charge(self);

  // if we're blind firing, this needs to be turned off here
  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;

  const m = () => self.monsterinfo.current_move;
  if (sys.timeSeconds < self.pain_debounce_time) {
    if (self.velocity.z > 100 && (m() === soldier_move_pain1 || m() === soldier_move_pain2 || m() === soldier_move_pain3)) {
      // PMM - clear duck flag
      if (sys.ruleset !== 'v321' && self.monsterinfo.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);
      M_SetAnimation(self, soldier_move_pain4, sys);
      soldierh_hyper_laser_sound_end(self, sys);
    }
    return;
  }

  self.pain_debounce_time = timeAfter(sys, 3000);

  const n = self.count | 1;
  if (n === 1) sys.sound(self, CHAN_VOICE, sound.pain_light, 1, ATTN_NORM, 0);
  else if (n === 3) sys.sound(self, CHAN_VOICE, sound.pain, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.pain_ss, 1, ATTN_NORM, 0);

  if (self.velocity.z > 100) {
    // PMM - clear duck flag
    if (sys.ruleset !== 'v321' && self.monsterinfo.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);
    M_SetAnimation(self, soldier_move_pain4, sys);
    soldierh_hyper_laser_sound_end(self, sys);
    return;
  }

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  const r = sys.rng.frandom();
  if (r < Math.fround(0.33)) M_SetAnimation(self, soldier_move_pain1, sys);
  else if (r < Math.fround(0.66)) M_SetAnimation(self, soldier_move_pain2, sys);
  else M_SetAnimation(self, soldier_move_pain3, sys);

  // PMM - clear duck flag
  if (sys.ruleset !== 'v321' && self.monsterinfo.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);
  soldierh_hyper_laser_sound_end(self, sys);
}

function soldier_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin |= 1;
  else self.skin &= ~1;
}

// ATTACK

/** The nine flash ids of a weapon, _1 to _9 (not consecutive in the MZ2 list). */
const nine = (name: string) => Array.from({ length: 9 }, (_, i) => MZ2[`${name}_${i + 1}` as keyof typeof MZ2]);
const blaster_flash = nine('SOLDIER_BLASTER');
const shotgun_flash = nine('SOLDIER_SHOTGUN');
const machinegun_flash = nine('SOLDIER_MACHINEGUN');
const ripper_flash = nine('SOLDIER_RIPPER');
const hyper_flash = nine('SOLDIER_HYPERGUN');

/** Where the shot leaves and which way it goes, shared by both guns; null when it does not fire. */
function soldier_aim(self: Entity, flashIndex: number, flashNumber: number, angleLimited: boolean, spread: [number, number], sys: EntitySystem):
  | { start: Vec3; aim: Vec3 }
  | null {
  let { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[flashIndex]!, forward, right, sys);

  if (flashNumber === 5 || flashNumber === 6) {
    // he's dead
    if (self.spawnflags & SPAWNFLAG_MONSTER_DEAD) return null;
    return { start, aim: forward };
  }

  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) {
    self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
    return null;
  }

  // PMM
  const target = self.monsterinfo.attack_state === AttackState.Blind ? self.monsterinfo.blind_fire_target! : enemy.origin;
  // (id's vec3_t arithmetic is float: every step rounds)
  let end = { x: Math.fround(target.x), y: Math.fround(target.y), z: Math.fround(target.z + enemy.viewheight) };
  let aim = fsub(end, start);
  // PMM
  if (angleLimited) {
    const n = fnormalized(aim);
    if (fdot(n, forward) < 0.5) {
      // ~25 degree angle
      if (sys.timeSeconds >= (self.monsterinfo.fire_wait ?? 0)) self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
      else self.monsterinfo.aiflags |= AIFlags.HoldFrame;
      return null;
    }
  }
  const dir = sys.ruleset === 'v321' ? vectoangles321(aim) : fvectoangles(aim);
  const v = fAngleVectors(dir);
  forward = v.forward;
  right = v.right;
  const up = v.up;
  const r = Math.fround(sys.rng.crandom() * spread[0]);
  const u = Math.fround(sys.rng.crandom() * spread[1]);
  end = fma3(fma3(fma3(start, forward, 8192), right, r), up, u);
  aim = fnormalized(fsub(end, start));
  return { start, aim };
}

function holdUntilFireWait(self: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds >= (self.monsterinfo.fire_wait ?? 0)) self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
  else self.monsterinfo.aiflags |= AIFlags.HoldFrame;
}

/** Original v3.21 compares its float32 level clock against this same float32 deadline. */
export function soldierMachinegunHolds(timeSeconds: number, pausetime: number): boolean {
  return Math.fround(timeSeconds) < pausetime;
}

/** v3.21 stores `level.time + (3 + rand() % 8) * FRAMETIME` in a float, not a decimal-rounded clock. */
export function soldierMachinegunPauseTime(timeSeconds: number, frames: number): number {
  return Math.fround(Math.fround(timeSeconds) + (3 + frames) * 0.1);
}

function soldier_fire_vanilla(self: Entity, flashNumber: number, angleLimited: boolean, sys: EntitySystem): void {
  const weaponClass = sys.ruleset === 'v321' ? self.skin : self.count;
  const flashIndex = weaponClass < 2 ? blaster_flash[flashNumber]! : weaponClass < 4 ? shotgun_flash[flashNumber]! : machinegun_flash[flashNumber]!;
  const shot = soldier_aim(self, flashIndex, flashNumber, angleLimited, [1000, 500], sys);
  if (!shot) return;
  const { start, aim } = shot;

  if (weaponClass <= 1) {
    monster_fire_blaster(self, start, aim, 5, 600, flashIndex, EntityEffects.Blaster, sys);
  } else if (weaponClass <= 3) {
    if (sys.ruleset === 'v321') {
      // 3.21 m_soldier.c:510: DEFAULT_SHOTGUN_HSPREAD (1000), DEFAULT_SHOTGUN_VSPREAD (500), DEFAULT_SHOTGUN_COUNT (12)
      monster_fire_shotgun(self, start, aim, 2, 1, 1000, 500, 12, flashIndex, sys);
    } else {
      monster_fire_shotgun(self, start, aim, 2, 1, 1500, 750, 9, flashIndex, sys);
      // [Paril-KEX] indicates to soldier that he must cock
      self.dmg = 1;
    }
  } else if (sys.ruleset === 'v321') {
    // 3.21 m_soldier.c:514-522: pausetime = level.time + (3 + rand() % 8) * FRAMETIME
    if (!(self.monsterinfo.aiflags & AIFlags.HoldFrame)) {
      self.monsterinfo.pausetime = soldierMachinegunPauseTime(sys.timeSeconds, sys.rng.irandom(8));
    }
    monster_fire_bullet(self, start, aim, 2, 4, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, flashIndex, sys);
    if (!soldierMachinegunHolds(sys.timeSeconds, self.monsterinfo.pausetime ?? 0)) self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
    else self.monsterinfo.aiflags |= AIFlags.HoldFrame;
  } else {
    // PMM - changed to wait from pausetime to not interfere with dodge code
    if (!(self.monsterinfo.aiflags & AIFlags.HoldFrame)) self.monsterinfo.fire_wait = Math.round((sys.timeSeconds + randomTime(sys, 300, 1100)) * 1000) / 1000;
    monster_fire_bullet(self, start, aim, 2, 4, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, flashIndex, sys);
    holdUntilFireWait(self, sys);
  }
}

/** The hyperblaster guard's beam follows its owner's gun. */
function soldier_laser_update(laser: Entity, sys: EntitySystem): void {
    const owner = laser.owner!;
    const { forward, right, up } = fAngleVectors(owner.angles);
    const ofs = monster_flash_offset[owner.radius_dmg]!;
    // start = origin + forward*x; += right*y; += up*(z + 6), each product and sum a float
    let start = fadd(owner.origin, fscale(forward, ofs.x));
    start = fadd(start, fscale(right, ofs.y));
    start = fadd(start, fscale(up, Math.fround(ofs.z + 6)));
    let dir = forward;
    if (!owner.deadflag && owner.enemy) dir = PredictAim(sys, owner, owner.enemy, start, 0, false, sys.rng.frandomRange(0.1, 0.2)).aimdir;
    laser.origin = start;
    laser.movedir = dir;
    sys.linkentity(laser);
    dabeam_update(laser, false, sys);
}

// RAFAEL
function soldierh_laserbeam(self: Entity, flashIndex: number, sys: EntitySystem): void {
  self.radius_dmg = flashIndex;
  monster_fire_dabeam(self, 1, false, soldier_laser_update, sys);
}

function soldier_fire_xatrix(self: Entity, flashNumber: number, angleLimited: boolean, sys: EntitySystem): void {
  const flashIndex = self.count < 2 ? ripper_flash[flashNumber]! : self.count < 4 ? hyper_flash[flashNumber]! : machinegun_flash[flashNumber]!;
  const shot = soldier_aim(self, flashIndex, flashNumber, angleLimited, [100, 50], sys);
  if (!shot) return;
  const { start, aim } = shot;

  if (self.count <= 1) {
    // RAFAEL 24-APR-98: dropped the damage from 15 to 5
    monster_fire_ionripper(self, start, aim, 5, 600, flashIndex, EntityEffects.Boomerang, sys);
  } else if (self.count <= 3) {
    monster_fire_blueblaster(self, start, aim, 1, 600, flashIndex, EntityEffects.Bluehyperblaster, sys);
  } else {
    // PMM - changed to wait from pausetime to not interfere with dodge code
    if (!(self.monsterinfo.aiflags & AIFlags.HoldFrame)) self.monsterinfo.fire_wait = Math.round((sys.timeSeconds + randomTime(sys, 300, 1100)) * 1000) / 1000;
    soldierh_laserbeam(self, flashIndex, sys);
    holdUntilFireWait(self, sys);
  }
}

function soldier_fire(self: Entity, flashNumber: number, angleLimited: boolean, sys: EntitySystem): void {
  if (self.style === 1) soldier_fire_xatrix(self, flashNumber, angleLimited, sys);
  else soldier_fire_vanilla(self, flashNumber, angleLimited, sys);
}

// ATTACK1 (blaster/shotgun)

function soldier_fire1(self: Entity, sys: EntitySystem): void {
  soldier_fire(self, 0, false, sys);
}

function v321IsMeleeRange(self: Entity, enemy: Entity): boolean {
  const dx = self.origin.x - enemy.origin.x;
  const dy = self.origin.y - enemy.origin.y;
  const dz = self.origin.z - enemy.origin.z;
  return Math.hypot(dx, dy, dz) < 80;
}

function soldier_attack1_refire1(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // 3.21 m_soldier.c:533: only refire on skill 3 (50%) or RANGE_MELEE (< 80u).
    if (self.skin > 1) return;
    if (!self.enemy || self.enemy.health <= 0) return;
    if ((sys.skill === 3 && sys.rng.frandom() < 0.5) || v321IsMeleeRange(self, self.enemy)) {
      self.monsterinfo.nextframe = FRAME.attak102;
    } else {
      self.monsterinfo.nextframe = FRAME.attak110;
    }
    return;
  }
  // [Paril-KEX]
  if (self.count <= 0) self.monsterinfo.nextframe = FRAME.attak110;

  // PMM - blindfire
  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    return;
  }

  const enemy = self.enemy;
  if (!enemy) return;
  if (self.count > 1) return;
  if (enemy.health <= 0) return;

  if ((sys.rng.frandom() < 0.5 && visible(self, enemy, sys)) || range_to(self, enemy) <= RANGE_MELEE) self.monsterinfo.nextframe = FRAME.attak102;
  else self.monsterinfo.nextframe = FRAME.attak110;
}

function soldier_attack1_refire2(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  if (sys.ruleset === 'v321' ? self.skin < 2 : self.count < 2) return;
  if (enemy.health <= 0) return;

  if (sys.ruleset === 'v321') {
    // 3.21 m_soldier.c:547
    if ((sys.skill === 3 && sys.rng.frandom() < 0.5) || v321IsMeleeRange(self, enemy)) {
      self.monsterinfo.nextframe = FRAME.attak102;
    }
    return;
  }

  if (((self.radius_dmg || sys.rng.frandom() < 0.5) && visible(self, enemy, sys)) || range_to(self, enemy) <= RANGE_MELEE) {
    self.monsterinfo.nextframe = FRAME.attak102;
    self.radius_dmg = 0;
  }
}

function soldier_attack1_shotgun_check(self: Entity): void {
  if (self.dmg) {
    self.monsterinfo.nextframe = FRAME.attak106;
    // [Paril-KEX] indicate that we should force a refire
    self.radius_dmg = 1;
  }
}

function soldier_blind_check(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    const t = self.monsterinfo.blind_fire_target!;
    self.ideal_yaw = vectoyaw({ x: t.x - self.origin.x, y: t.y - self.origin.y, z: t.z - self.origin.z }, sys.ruleset === 'v321');
  }
}

const charge = (n: number, thinks: Record<number, Think>) => withThinks(frames(n, ai_charge), thinks);

const soldier_move_attack1 = move(
  FRAME.attak101,
  FRAME.attak112,
  charge(12, { 0: soldier_blind_check, 1: soldier_attack1_shotgun_check, 2: soldier_fire1, 5: soldier_attack1_refire1, 7: soldier_cock, 8: soldier_attack1_refire2 }),
  runEnd,
);

function soldierh_hyper_refire1(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  if (self.count >= 2 && self.count < 4 && sys.rng.frandom() < Math.fround(0.7) && visible(self, self.enemy, sys)) self.frame = FRAME.attak103;
}

function soldierh_hyperripper1(self: Entity, sys: EntitySystem): void {
  if (self.count < 4) soldier_fire(self, 0, false, sys);
}

const soldierh_move_attack1 = move(
  FRAME.attak101,
  FRAME.attak112,
  charge(12, {
    0: soldier_blind_check, 1: soldierh_hyper_laser_sound_start, 2: soldier_fire1, 3: soldierh_hyperripper1, 4: soldierh_hyperripper1,
    5: soldier_attack1_refire1, 6: soldierh_hyper_refire1, 7: soldier_cock, 8: soldier_attack1_refire2, 9: soldierh_hyper_laser_sound_end,
  }),
  runEnd,
);

// ATTACK2 (blaster/shotgun)

function soldier_fire2(self: Entity, sys: EntitySystem): void {
  soldier_fire(self, 1, false, sys);
}

function soldier_attack2_refire1(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // 3.21 m_soldier.c:583
    if (self.skin > 1) return;
    if (!self.enemy || self.enemy.health <= 0) return;
    if ((sys.skill === 3 && sys.rng.frandom() < 0.5) || v321IsMeleeRange(self, self.enemy)) {
      self.monsterinfo.nextframe = FRAME.attak204;
    } else {
      self.monsterinfo.nextframe = FRAME.attak216;
    }
    return;
  }
  if (self.count <= 0) self.monsterinfo.nextframe = FRAME.attak216;

  const enemy = self.enemy;
  if (!enemy) return;
  if (self.count > 1) return;
  if (enemy.health <= 0) return;

  if ((sys.rng.frandom() < 0.5 && visible(self, enemy, sys)) || range_to(self, enemy) <= RANGE_MELEE) self.monsterinfo.nextframe = FRAME.attak204;
}

function soldier_attack2_refire2(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  if (sys.ruleset === 'v321' ? self.skin < 2 : self.count < 2) return;
  if (enemy.health <= 0) return;

  if (sys.ruleset === 'v321') {
    // 3.21 m_soldier.c:597
    if ((sys.skill === 3 && sys.rng.frandom() < 0.5) || v321IsMeleeRange(self, enemy)) {
      self.monsterinfo.nextframe = FRAME.attak204;
    }
    return;
  }

  // RAFAEL
  if (
    ((self.radius_dmg || sys.rng.frandom() < 0.5) && visible(self, enemy, sys)) ||
    ((self.style === 0 || self.count < 4) && range_to(self, enemy) <= RANGE_MELEE)
  ) {
    self.monsterinfo.nextframe = FRAME.attak204;
    self.radius_dmg = 0;
  }
}

function soldier_attack2_shotgun_check(self: Entity): void {
  if (self.dmg) {
    self.monsterinfo.nextframe = FRAME.attak210;
    // [Paril-KEX] indicate that we should force a refire
    self.radius_dmg = 1;
  }
}

const soldier_move_attack2 = move(
  FRAME.attak201,
  FRAME.attak218,
  charge(18, { 2: soldier_attack2_shotgun_check, 4: soldier_fire2, 7: soldier_attack2_refire1, 12: soldier_cock, 14: soldier_attack2_refire2 }),
  runEnd,
);

function soldierh_hyper_refire2(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  if (sys.ruleset === 'v321' ? self.skin < 2 : self.count < 2) return;
  if (self.count < 4 && sys.rng.frandom() < Math.fround(0.7) && visible(self, self.enemy, sys)) self.frame = FRAME.attak205;
}

function soldierh_hyperripper2(self: Entity, sys: EntitySystem): void {
  if (self.count < 4) soldier_fire(self, 1, false, sys);
}

const soldierh_move_attack2 = move(
  FRAME.attak201,
  FRAME.attak218,
  charge(18, {
    3: soldierh_hyper_laser_sound_start, 4: soldier_fire2, 5: soldierh_hyperripper2, 6: soldierh_hyperripper2, 7: soldier_attack2_refire1,
    8: soldierh_hyper_refire2, 12: soldier_cock, 14: soldier_attack2_refire2, 15: soldierh_hyper_laser_sound_end,
  }),
  runEnd,
);

// ATTACK3 (duck and shoot)

function soldier_fire3(self: Entity, sys: EntitySystem): void {
  soldier_fire(self, 2, false, sys);
}

function soldierh_hyperripper3(self: Entity, sys: EntitySystem): void {
  if (self.skin >= 6 && self.count < 4) soldier_fire(self, 2, false, sys);
}

function soldier_attack3_refire(self: Entity, sys: EntitySystem): void {
  if (self.dmg) monster_duck_hold(self, sys);
  else if (timeAfter(sys, 400) < (self.monsterinfo.duck_wait_time ?? 0)) self.monsterinfo.nextframe = FRAME.attak303;
}

const soldier_move_attack3 = move(
  FRAME.attak301,
  FRAME.attak309,
  charge(9, {
    0: monster_duck_down, 1: soldierh_hyper_laser_sound_start, 2: soldier_fire3, 3: soldierh_hyperripper3, 4: soldierh_hyperripper3,
    5: soldier_attack3_refire, 6: monster_duck_up, 7: soldierh_hyper_laser_sound_end,
  }),
  runEnd,
);

// Classic v3.21 duck / dodge / attack3 (m_soldier.c:634-677, 810-867)

function soldier_fire3_v321(self: Entity, sys: EntitySystem): void {
  duck_down321(self, sys);
  soldier_fire(self, 2, false, sys);
}

function soldier_attack3_refire_v321(self: Entity, sys: EntitySystem): void {
  if (Math.fround(sys.timeSeconds) + 0.4 < (self.monsterinfo.pausetime ?? 0)) {
    self.monsterinfo.nextframe = FRAME.attak303;
  }
}

const soldier_move_attack3_v321 = move(
  FRAME.attak301,
  FRAME.attak309,
  charge(9, {
    2: soldier_fire3_v321,
    5: soldier_attack3_refire_v321,
    6: duck_up321,
  }),
  runEnd,
);

const soldier_move_duck_v321 = move(
  FRAME.duck01,
  FRAME.duck05,
  [fr(ai_move, 5, duck_down321), fr(ai_move, -1, duck_hold321), fr(ai_move, 1), fr(ai_move, 0, duck_up321), fr(ai_move, 5)],
  runEnd,
);

function soldier_dodge_v321(self: Entity, attacker: Entity, eta: number, sys: EntitySystem): void {
  if (sys.rng.frandom() > Math.fround(0.25)) return;
  if (!self.enemy) self.enemy = attacker;
  if (sys.skill === 0) {
    M_SetAnimation(self, soldier_move_duck_v321, sys);
    return;
  }
  self.monsterinfo.pausetime = Math.fround(Math.fround(Math.fround(sys.timeSeconds) + Math.fround(eta)) + 0.3);
  const r = sys.rng.frandom();
  if (sys.skill === 1) {
    M_SetAnimation(self, r > Math.fround(0.33) ? soldier_move_duck_v321 : soldier_move_attack3_v321, sys);
    return;
  }
  if (sys.skill >= 2) {
    M_SetAnimation(self, r > Math.fround(0.66) ? soldier_move_duck_v321 : soldier_move_attack3_v321, sys);
    return;
  }
  M_SetAnimation(self, soldier_move_attack3_v321, sys);
}

// ATTACK4 (machinegun)

function soldier_fire4(self: Entity, sys: EntitySystem): void {
  soldier_fire(self, 3, false, sys);
}

const soldier_move_attack4 = move(
  FRAME.attak401,
  FRAME.attak406,
  charge(6, { 1: soldierh_hyper_laser_sound_start, 2: soldier_fire4, 3: soldierh_hyper_laser_sound_end }),
  runEnd,
);

// ATTACK6 (run & shoot)

function soldier_fire8(self: Entity, sys: EntitySystem): void {
  soldier_fire(self, 7, true, sys);
}

function soldier_attack6_refire1(self: Entity, sys: EntitySystem): void {
  // PMM - make sure dodge & charge bits are cleared
  monster_done_dodge(self);
  soldier_stop_charge(self);

  const enemy = self.enemy;
  if (!enemy) return;
  if (self.count > 1) return;

  if (enemy.health <= 0 || range_to(self, enemy) < RANGE_NEAR || !visible(self, enemy, sys)) {
    // don't endlessly run into walls
    soldier_run(self, sys);
    return;
  }

  if (sys.rng.frandom() < 0.25) self.monsterinfo.nextframe = FRAME.runs03;
  else soldier_run(self, sys);
}

function soldier_attack6_refire2(self: Entity, sys: EntitySystem): void {
  // PMM - make sure dodge & charge bits are cleared
  monster_done_dodge(self);
  soldier_stop_charge(self);

  const enemy = self.enemy;
  if (!enemy || self.count <= 0) return;

  if (enemy.health <= 0 || (!self.radius_dmg && range_to(self, enemy) < RANGE_NEAR) || !visible(self, enemy, sys)) {
    // don't endlessly run into walls
    soldierh_hyper_laser_sound_end(self, sys);
    return;
  }

  if (self.radius_dmg || sys.rng.frandom() < 0.25) {
    self.monsterinfo.nextframe = FRAME.runs03;
    self.radius_dmg = 0;
  }
}

function soldier_attack6_shotgun_check(self: Entity): void {
  if (self.dmg) {
    self.monsterinfo.nextframe = FRAME.runs09;
    // [Paril-KEX] indicate that we should force a refire
    self.radius_dmg = 1;
  }
}

function soldierh_hyperripper8(self: Entity, sys: EntitySystem): void {
  if (self.skin >= 6 && self.count < 4) soldier_fire(self, 7, true, sys);
}

function soldier_attack6_refire_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy || self.enemy.health <= 0) return;
  if (flength(fsub(self.origin, self.enemy.origin)) < 500) return;
  if (sys.skill === 3) self.monsterinfo.nextframe = FRAME.runs03;
}

const soldier_move_attack6_v321 = move(
  FRAME.runs01,
  FRAME.runs14,
  [
    fr(ai_charge, 10),
    fr(ai_charge, 4),
    fr(ai_charge, 12),
    fr(ai_charge, 11, (s, sys) => soldier_fire(s, 7, false, sys)),
    fr(ai_charge, 13),
    fr(ai_charge, 18),
    fr(ai_charge, 15),
    fr(ai_charge, 14),
    fr(ai_charge, 11),
    fr(ai_charge, 8),
    fr(ai_charge, 11),
    fr(ai_charge, 12),
    fr(ai_charge, 12),
    fr(ai_charge, 17, soldier_attack6_refire_v321),
  ],
  runEnd,
);

const soldier_move_attack6 = move(
  FRAME.runs01,
  FRAME.runs14,
  [
    fr(ai_run, 10, soldier_start_charge),
    fr(ai_run, 4, soldier_attack6_shotgun_check),
    fr(ai_run, 12, soldierh_hyper_laser_sound_start),
    fr(ai_run, 11, (s, sys) => {
      soldier_fire8(s, sys);
      monster_footstep(s);
    }),
    fr(ai_run, 13, (s, sys) => {
      soldierh_hyperripper8(s, sys);
      monster_done_dodge(s);
    }),
    fr(ai_run, 18, soldierh_hyperripper8),
    fr(ai_run, 15, monster_footstep),
    fr(ai_run, 14, soldier_attack6_refire1),
    fr(ai_run, 11),
    fr(ai_run, 8, monster_footstep),
    fr(ai_run, 11, soldier_cock),
    fr(ai_run, 12),
    fr(ai_run, 12, monster_footstep),
    fr(ai_run, 17, soldier_attack6_refire2),
  ],
  runEnd,
  Math.fround(0.65),
);

function soldier_attack(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // m_soldier.c chooses by skin: attack1/2 below skin 4; machinegun at skin >= 4.
    if (self.skin < 4) {
      M_SetAnimation(self, sys.rng.frandom() < 0.5 ? soldier_move_attack1 : soldier_move_attack2, sys);
    } else {
      M_SetAnimation(self, soldier_move_attack4, sys);
    }
    return;
  }
  const mi = self.monsterinfo;
  monster_done_dodge(self);

  // PMM - blindfire!
  if (mi.attack_state === AttackState.Blind) {
    const delay = mi.blind_fire_delay ?? 0;
    // setup shot probabilities
    const chance = delay < 1 ? 1 : delay < 7.5 ? Math.fround(0.4) : Math.fround(0.1);
    const r = sys.rng.frandom();

    // minimum of 4.1 seconds, plus 0-3, after the shots are done
    mi.blind_fire_delay = Math.round((delay + 4.1 + randomTime(sys, 0, 3000)) * 1000) / 1000;

    // don't shoot at the origin
    const t = mi.blind_fire_target;
    if (!t || (!t.x && !t.y && !t.z)) return;
    // don't shoot if the dice say not to
    if (r > chance) return;

    // turn on manual steering to signal both manual steering and blindfire
    mi.aiflags |= AIFlags.ManualSteering;
    M_SetAnimation(self, self.style === 1 ? soldierh_move_attack1 : soldier_move_attack1, sys);
    mi.attack_finished = Math.round((sys.timeSeconds + randomTime(sys, 1500, 2500)) * 1000) / 1000;
    return;
  }

  // PMM - added this so the soldiers now run toward you and shoot instead of just stopping and shooting
  const r = sys.rng.frandom();

  // nb: run-shoot not limited by `M_CheckClearShot` since they will be far enough away that it doesn't matter
  if (
    !(mi.aiflags & (AIFlags.Blocked | AIFlags.StandGround)) &&
    r < 0.25 &&
    self.count <= 3 &&
    range_to(self, self.enemy!) >= RANGE_NEAR * 0.5
  ) {
    M_SetAnimation(self, soldier_move_attack6, sys);
  } else if (self.count < 4) {
    // [Paril-KEX] shotgun guard only uses attack2 at close range
    const attack1Possible =
      !self.style && self.count >= 2 && self.count <= 3 && range_to(self, self.enemy!) <= RANGE_NEAR * Math.fround(0.65)
        ? false
        : M_CheckClearShot(self, monster_flash_offset[MZ2.SOLDIER_BLASTER_1]!, sys);
    const attack2Possible = M_CheckClearShot(self, monster_flash_offset[MZ2.SOLDIER_BLASTER_2]!, sys);

    if (attack1Possible && (!attack2Possible || sys.rng.frandom() < 0.5))
      M_SetAnimation(self, self.style === 1 ? soldierh_move_attack1 : soldier_move_attack1, sys);
    else if (attack2Possible) M_SetAnimation(self, self.style === 1 ? soldierh_move_attack2 : soldier_move_attack2, sys);
  } else if (M_CheckClearShot(self, monster_flash_offset[MZ2.SOLDIER_MACHINEGUN_4]!, sys)) {
    M_SetAnimation(self, soldier_move_attack4, sys);
  }
}

// SIGHT

function soldier_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sys.rng.frandom() < 0.5 ? sound.sight1 : sound.sight2, 1, ATTN_NORM, 0);

  const enemy = self.enemy;
  if (sys.ruleset === 'v321') {
    // Original m_soldier.c: only skill > 0 and range(self, enemy) >= RANGE_MID (500 units) enables
    // the independent 50% attack-6 roll. Visibility is not part of this choice.
    if (sys.skill > 0 && enemy && flength(fsub(enemy.origin, self.origin)) >= 500 && sys.rng.frandom() > 0.5) {
      M_SetAnimation(self, soldier_move_attack6_v321, sys);
    }
    return;
  }
  // Paril: don't run-shoot if we can't see them
  if (enemy && range_to(self, enemy) >= RANGE_NEAR && visible(self, enemy, sys)) {
    // RAFAEL
    if (self.style === 1 || sys.rng.frandom() > 0.75) {
      // RAFAEL + legacy bug fix: don't use run+shoot for machinegun/laser because the animation is a bit weird
      if (self.count < 4) M_SetAnimation(self, soldier_move_attack6, sys);
      else if (M_CheckClearShot(self, monster_flash_offset[MZ2.SOLDIER_MACHINEGUN_4]!, sys)) M_SetAnimation(self, soldier_move_attack4, sys);
    }
  }
}

// DUCK

const soldier_move_duck = move(
  FRAME.duck01,
  FRAME.duck05,
  [fr(ai_move, 5, monster_duck_down), fr(ai_move, -1, monster_duck_hold), fr(ai_move, 1), fr(ai_move, 0, monster_duck_up), fr(ai_move, 5)],
  runEnd,
);

function soldier_stand_up(self: Entity, sys: EntitySystem): void {
  soldierh_hyper_laser_sound_end(self, sys);
  M_SetAnimation(self, soldier_move_trip, sys, false);
  self.monsterinfo.nextframe = FRAME.runt08;
}

function soldier_prone_shoot_ok(self: Entity): boolean {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return false;
  const { forward } = fAngleVectors(self.angles);
  const diff = normalizeVec3({ x: enemy.origin.x - self.origin.x, y: enemy.origin.y - self.origin.y, z: 0 });
  return forward.x * diff.x + forward.y * diff.y + forward.z * diff.z >= Math.fround(0.8);
}

function ai_soldier_move(self: Entity, dist: number, sys: EntitySystem): void {
  ai_move(self, dist, sys);
  if (!soldier_prone_shoot_ok(self)) soldier_stand_up(self, sys);
}

function soldier_fire5(self: Entity, sys: EntitySystem): void {
  soldier_fire(self, 8, true, sys);
}

function soldierh_hyperripper5(self: Entity, sys: EntitySystem): void {
  if (self.style && self.count < 4) soldier_fire(self, 8, true, sys);
}

const soldier_move_attack5 = move(
  FRAME.attak501,
  FRAME.attak508,
  [
    fr(ai_move, 18, monster_duck_down), fr(ai_move, 11, monster_footstep), fr(ai_move, 0, monster_footstep), fr(ai_soldier_move),
    fr(ai_soldier_move, 0, soldierh_hyper_laser_sound_start), fr(ai_soldier_move, 0, soldier_fire5), fr(ai_soldier_move, 0, soldierh_hyperripper5),
    fr(ai_soldier_move, 0, soldierh_hyperripper5),
  ],
  (s, sys) => soldier_stand_up(s, sys),
);

function monster_check_prone(self: Entity, sys: EntitySystem): void {
  // we're a shotgun guard waiting to cock
  if (!self.style && self.count >= 2 && self.count <= 3 && self.dmg) return;
  // not going to shoot at this angle
  if (!soldier_prone_shoot_ok(self)) return;
  M_SetAnimation(self, soldier_move_attack5, sys, false);
}

const soldier_move_trip: MonsterMove = move(
  FRAME.runt01,
  FRAME.runt19,
  pain([10, 2, 18, 11, 9, -11, -2, 0, 6, -5, 0, 1, 0, 0, 3, 2, -1, 2, 0], {
    1: monster_check_prone, 2: monster_duck_down, 3: monster_footstep, 5: monster_footstep, 12: monster_footstep, 13: monster_duck_up,
    15: monster_footstep,
  }),
  runEnd,
);

// pmm - blocking code

function soldier_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  // don't do anything if you're dodging
  if (self.monsterinfo.aiflags & AIFlags.Dodging || self.monsterinfo.aiflags & AIFlags.Ducked) return false;
  return blocked_checkplat(sys, self, dist);
}

// DEATH

function soldier_fire6(self: Entity, sys: EntitySystem): void {
  soldier_fire(self, 5, false, sys);
  if (self.dmg) self.monsterinfo.nextframe = FRAME.death126;
}

function soldier_fire7(self: Entity, sys: EntitySystem): void {
  soldier_fire(self, 6, false, sys);
}

function soldier_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  monster_dead(self, sys);
}

function soldier_death_shrink(self: Entity, sys: EntitySystem): void {
  // The early shrink is a rerelease behavior. In 3.21 soldier_dead performs the
  // flag/bounds change only after the death sequence, leaving the corpse's
  // original collision box available during frames used by speedrun movement.
  if (sys.ruleset === 'v321') return;
  self.svflags |= ServerFlags.DeadMonster;
  self.maxs = { ...self.maxs, z: 0 };
  sys.linkentity(self);
}

const deadEnd: Think = (s, sys) => soldier_dead(s, sys);
const still = (n: number, dists: Record<number, number>, thinks: Record<number, Think>) => {
  const f = frames(n, ai_move);
  for (const [i, d] of Object.entries(dists)) f[Number(i)]!.dist = d;
  return withThinks(f, thinks);
};

const soldier_move_death1 = move(
  FRAME.death101,
  FRAME.death136,
  still(36, { 1: -10, 2: -10, 3: -10, 4: -5 }, { 3: soldier_death_shrink, 20: soldierh_hyper_laser_sound_start, 21: soldier_fire6, 24: soldier_fire7, 25: soldierh_hyper_laser_sound_end }),
  deadEnd,
);
const soldier_move_death2 = move(FRAME.death201, FRAME.death235, still(35, { 0: -5, 1: -5, 2: -5 }, { 3: soldier_death_shrink }), deadEnd);
const soldier_move_death3 = move(FRAME.death301, FRAME.death345, still(45, { 0: -5, 1: -5, 2: -5 }, { 3: soldier_death_shrink }), deadEnd);
const soldier_move_death4 = move(
  FRAME.death401,
  FRAME.death453,
  still(53, { 2: 1.5, 3: 2.5, 4: -1.5, 8: -0.5, 11: 4, 12: 4, 13: 8, 14: 8, 49: 5.5, 50: 2.5, 51: -2, 52: -2 }, { 13: soldier_death_shrink }),
  deadEnd,
);
/** 1998 m_soldier.c:1035 soldier_frames_death4 has 0 ai_move on all 53 frames and no early shrink. */
const soldier_move_death4_321 = move(FRAME.death401, FRAME.death453, still(53, {}, {}), deadEnd);
const soldier_move_death5 = move(FRAME.death501, FRAME.death524, still(24, { 0: -5, 1: -5, 2: -5 }, { 5: soldier_death_shrink }), deadEnd);
const soldier_move_death6 = move(FRAME.death601, FRAME.death610, still(10, {}, { 5: soldier_death_shrink }), deadEnd);

function soldier_die(self: Entity, inflictor: Entity | null, _attacker: Entity | null, damage: number, point: Vec3, mod: DamageMod, sys: EntitySystem): void {
  soldierh_hyper_laser_sound_end(self, sys);

  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    if (sys.ruleset === 'v321') {
      // 3.21 m_soldier.c: exactly three meat gibs, a chest, and ThrowHead's
      // retained entity. Do not use the remaster's extra soldier-part gibs here:
      // their different RNG count also advances unrelated later weapon fire.
      for (let n = 0; n < 3; n++) ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, 0, sys);
      ThrowGib321(self, 'models/objects/gibs/chest/tris.md2', damage, 0, sys);
      ThrowHead321(self, 'models/objects/gibs/head2/tris.md2', damage, 0, sys);
      self.deadflag = DeadFlag.Dead;
      return;
    }
    self.skin = Math.trunc(self.skin / 2);
    if (self.beam) {
      sys.free(self.beam);
      self.beam = null;
    }
    ThrowGibs(
      self,
      damage,
      [
        { count: 3, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { name: 'models/objects/gibs/bone2/tris.md2' },
        { name: 'models/objects/gibs/bone/tris.md2' },
        { name: 'models/monsters/soldier/gibs/arm.md2', type: GIB_SKINNED },
        { name: 'models/monsters/soldier/gibs/gun.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/soldier/gibs/chest.md2', type: GIB_SKINNED },
        { name: 'models/monsters/soldier/gibs/head.md2', type: GIB_HEAD | GIB_SKINNED },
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

  let n = self.count | 1;
  if (n === 1) sys.sound(self, CHAN_VOICE, sound.death_light, 1, ATTN_NORM, 0);
  else if (n === 3) sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.death_ss, 1, ATTN_NORM, 0);

  if (Math.abs(self.origin.z + self.viewheight - point.z) <= 4 && (sys.ruleset === 'v321' || self.velocity.z < 65)) {
    // head shot
    M_SetAnimation(self, soldier_move_death3, sys);
    return;
  }

  // if we die while on the ground, do a quicker death4
  const m = self.monsterinfo.current_move;
  if (m === soldier_move_trip || m === soldier_move_attack5) {
    M_SetAnimation(self, soldier_move_death4, sys);
    self.monsterinfo.nextframe = FRAME.death413;
    soldier_death_shrink(self, sys);
    return;
  }

  // 1998 m_soldier.c:1182 always uses rand() % 5; rerelease restricts spin-death (death6) by velocity.
  n = sys.ruleset === 'v321' || self.velocity.z > 65 || lengthVec3(self.velocity) > 150 ? sys.rng.irandom(5) : sys.rng.irandom(4);
  if (n === 0) M_SetAnimation(self, soldier_move_death1, sys);
  else if (n === 1) M_SetAnimation(self, soldier_move_death2, sys);
  else if (n === 2) M_SetAnimation(self, sys.ruleset === 'v321' ? soldier_move_death4_321 : soldier_move_death4, sys);
  else if (n === 3) M_SetAnimation(self, soldier_move_death5, sys);
  else M_SetAnimation(self, soldier_move_death6, sys);
  void inflictor;
}

// NEW DODGE CODE

function soldier_sidestep(self: Entity, sys: EntitySystem): boolean {
  const m = self.monsterinfo.current_move;
  // don't sidestep during trip or up pain
  if (m === soldier_move_trip || m === soldier_move_attack5 || m === soldier_move_pain4) return false;

  if (self.count <= 3) {
    const attack6 = sys.ruleset === 'v321' ? soldier_move_attack6_v321 : soldier_move_attack6;
    if (m !== attack6) {
      M_SetAnimation(self, attack6, sys);
      soldierh_hyper_laser_sound_end(self, sys);
    }
  } else if (m !== soldier_move_start_run && m !== soldier_move_run) {
    M_SetAnimation(self, soldier_move_start_run, sys);
    soldierh_hyper_laser_sound_end(self, sys);
  }
  return true;
}

function soldier_duck(self: Entity, _eta: number, sys: EntitySystem): boolean {
  self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;

  const m = self.monsterinfo.current_move;
  if (m === soldier_move_attack6 || m === soldier_move_attack6_v321) M_SetAnimation(self, soldier_move_trip, sys);
  else if (self.dmg || sys.rng.irandom(2) === 0) M_SetAnimation(self, soldier_move_duck, sys);
  else M_SetAnimation(self, soldier_move_attack3, sys);

  soldierh_hyper_laser_sound_end(self, sys);
  return true;
}

// ROGUE

const soldier_move_blind = move(FRAME.stand101, FRAME.stand130, withThinks(frames(30, ai_move), { 0: soldier_idle }), (s, sys) => soldier_blind(s, sys));

function soldier_blind(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, soldier_move_blind, sys);
}

// SPAWN

/** SP_monster_soldier_x: what every soldier shares. */
function SP_monster_soldier_x(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.model = 'models/monsters/soldier/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.monsterinfo.scale = MODEL_SCALE;
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: 32 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  sys.soundIndex(sound.idle);
  sys.soundIndex(sound.sight1);
  sys.soundIndex(sound.sight2);
  sys.soundIndex(sound.cock);

  sys.modelIndex('models/monsters/soldier/gibs/head.md2');
  sys.modelIndex('models/monsters/soldier/gibs/gun.md2');
  sys.modelIndex('models/monsters/soldier/gibs/arm.md2');
  sys.modelIndex('models/monsters/soldier/gibs/chest.md2');

  self.mass = 100;

  self.pain = SP_monster_soldier_x_pain(sys);
  self.die = SP_monster_soldier_x_die(sys);

  const mi = self.monsterinfo;
  mi.stand = SP_monster_soldier_x_stand(sys);
  mi.walk = SP_monster_soldier_x_walk(sys);
  mi.run = SP_monster_soldier_x_run(sys);
  mi.attack = SP_monster_soldier_x_attack(sys);
  mi.melee = undefined;
  mi.sight = SP_monster_soldier_x_sight(sys);
  mi.setskin = soldier_setskin;

  if (sys.ruleset === 'v321') {
    mi.dodge = SP_monster_soldier_x_dodge(sys);
  } else {
    mi.dodge = SP_monster_soldier_x_dodge2(sys);
    // ROGUE
    mi.blocked = SP_monster_soldier_x_blocked(sys);
    mi.duck = SP_monster_soldier_x_duck(sys);
    mi.unduck = SP_monster_soldier_x_unduck(sys);
    mi.sidestep = SP_monster_soldier_x_sidestep(sys);
  }

  // the blind soldier is the rerelease's; 3.21 has no such spawnflag
  if (sys.ruleset !== 'v321' && self.spawnflags & SPAWNFLAG_SOLDIER_BLIND) mi.stand = SP_monster_soldier_x_stand2(sys);

  sys.linkentity(self);
  mi.stand(self, sys);
  walkmonster_start(self, sys);
}

function soldierStats(self: Entity, context: SpawnContext, skin: number, countOffset: number, health: number): void {
  self.skin = skin;
  self.count = skin - countOffset;
  self.health = self.max_health = health * context.health_multiplier;
  self.gib_health = -30;
}

export function SP_monster_soldier_light(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  const sys = context.entities;
  SP_monster_soldier_x(self, context);
  sys.soundIndex(sound.pain_light);
  sys.soundIndex(sound.death_light);
  sys.modelIndex('models/objects/laser/tris.md2');
  sys.soundIndex('misc/lasfly.wav');
  sys.soundIndex('soldier/solatck2.wav');
  soldierStats(self, context, 0, 0, 20);
  // PMM - blindfire
  if (sys.ruleset !== 'v321') self.monsterinfo.blindfire = true;
}

export function SP_monster_soldier(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  const sys = context.entities;
  SP_monster_soldier_x(self, context);
  sys.soundIndex(sound.pain);
  sys.soundIndex(sound.death);
  sys.soundIndex('soldier/solatck1.wav');
  soldierStats(self, context, 2, 0, 30);
}

export function SP_monster_soldier_ss(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  const sys = context.entities;
  SP_monster_soldier_x(self, context);
  sys.soundIndex(sound.pain_ss);
  sys.soundIndex(sound.death_ss);
  sys.soundIndex('soldier/solatck3.wav');
  soldierStats(self, context, 4, 0, 40);
}

/** SP_monster_soldier_h: the Xatrix guards. */
function SP_monster_soldier_h(self: Entity, context: SpawnContext): void {
  SP_monster_soldier_x(self, context);
  self.style = 1;
}

export function SP_monster_soldier_ripper(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  const sys = context.entities;
  SP_monster_soldier_h(self, context);
  sys.soundIndex(sound.pain_light);
  sys.soundIndex(sound.death_light);
  sys.modelIndex('models/objects/boomrang/tris.md2');
  sys.soundIndex('misc/lasfly.wav');
  sys.soundIndex('soldier/solatck2.wav');
  soldierStats(self, context, 6, 6, 50);
  // PMM - blindfire
  self.monsterinfo.blindfire = true;
}

export function SP_monster_soldier_hypergun(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  const sys = context.entities;
  SP_monster_soldier_h(self, context);
  sys.modelIndex('models/objects/laser/tris.md2');
  sys.soundIndex(sound.pain);
  sys.soundIndex(sound.death);
  sys.soundIndex('soldier/solatck1.wav');
  sys.soundIndex('weapons/hyprbd1a.wav');
  sys.soundIndex('weapons/hyprbl1a.wav');
  soldierStats(self, context, 8, 6, 60);
  // PMM - blindfire
  self.monsterinfo.blindfire = true;
}

export function SP_monster_soldier_lasergun(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  const sys = context.entities;
  SP_monster_soldier_h(self, context);
  sys.soundIndex(sound.pain_ss);
  sys.soundIndex(sound.death_ss);
  sys.soundIndex('soldier/solatck3.wav');
  soldierStats(self, context, 10, 6, 70);
}

export function registerMonsterSpawns(registry: SpawnRegistry): void {
  registry.register('monster_soldier', SP_monster_soldier);
  registry.register('monster_soldier_light', SP_monster_soldier_light);
  registry.register('monster_soldier_ss', SP_monster_soldier_ss);
  registry.register('monster_soldier_ripper', SP_monster_soldier_ripper);
  registry.register('monster_soldier_hypergun', SP_monster_soldier_hypergun);
  registry.register('monster_soldier_lasergun', SP_monster_soldier_lasergun);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_soldier_x_pain = bound('entities/monsters/soldier:SP_monster_soldier_x_pain', (sys: EntitySystem): PainCallback => (s, other, kick, damage, mod) => soldier_pain(s, other, kick, damage, mod, sys));
const SP_monster_soldier_x_die = bound('entities/monsters/soldier:SP_monster_soldier_x_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) => soldier_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_monster_soldier_x_stand = bound('entities/monsters/soldier:SP_monster_soldier_x_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => soldier_stand(s, sys));
const SP_monster_soldier_x_walk = bound('entities/monsters/soldier:SP_monster_soldier_x_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => soldier_walk(s, sys));
const SP_monster_soldier_x_run = bound('entities/monsters/soldier:SP_monster_soldier_x_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => soldier_run(s, sys));
const SP_monster_soldier_x_attack = bound('entities/monsters/soldier:SP_monster_soldier_x_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => soldier_attack(s, sys));
const SP_monster_soldier_x_sight = bound('entities/monsters/soldier:SP_monster_soldier_x_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => soldier_sight(s, other, sys));
const SP_monster_soldier_x_dodge = bound('entities/monsters/soldier:SP_monster_soldier_x_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta) => soldier_dodge_v321(s, attacker, eta, sys));
const SP_monster_soldier_x_dodge2 = bound('entities/monsters/soldier:SP_monster_soldier_x_dodge2', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta, tr, gravity) => M_MonsterDodge(s, attacker, eta, tr, !!gravity, sys));
const SP_monster_soldier_x_blocked = bound('entities/monsters/soldier:SP_monster_soldier_x_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => soldier_blocked(s, dist, sys));
const SP_monster_soldier_x_duck = bound('entities/monsters/soldier:SP_monster_soldier_x_duck', (sys: EntitySystem): NonNullable<MonsterInfo['duck']> => (s, eta) => soldier_duck(s, eta, sys));
const SP_monster_soldier_x_unduck = bound('entities/monsters/soldier:SP_monster_soldier_x_unduck', (sys: EntitySystem): NonNullable<MonsterInfo['unduck']> => (s) => monster_duck_up(s, sys));
const SP_monster_soldier_x_sidestep = bound('entities/monsters/soldier:SP_monster_soldier_x_sidestep', (sys: EntitySystem): NonNullable<MonsterInfo['sidestep']> => (s) => soldier_sidestep(s, sys));
const SP_monster_soldier_x_stand2 = bound('entities/monsters/soldier:SP_monster_soldier_x_stand2', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => soldier_blind(s, sys));

saveables('entities/monsters/soldier', { soldier_laser_update, soldier_start_charge, soldier_idle, soldier_cock, soldierh_hyper_laser_sound_start, soldierh_hyper_laser_sound_end, soldier_walk1_random, runEnd, soldier_setskin, soldier_fire1, soldier_attack1_refire1, soldier_attack1_refire2, soldier_attack1_shotgun_check, soldier_blind_check, soldierh_hyper_refire1, soldierh_hyperripper1, soldier_fire2, soldier_attack2_refire1, soldier_attack2_refire2, soldier_attack2_shotgun_check, soldierh_hyper_refire2, soldierh_hyperripper2, soldier_fire3, soldierh_hyperripper3, soldier_attack3_refire, soldier_fire3_v321, soldier_attack3_refire_v321, soldier_fire4, soldier_attack6_refire1, soldier_attack6_refire2, soldier_attack6_shotgun_check, soldierh_hyperripper8, soldier_attack6_refire_v321, ai_soldier_move, soldier_fire5, soldierh_hyperripper5, monster_check_prone, soldier_fire6, soldier_fire7, soldier_death_shrink, deadEnd, SP_monster_soldier_light, SP_monster_soldier, SP_monster_soldier_ss, SP_monster_soldier_ripper, SP_monster_soldier_hypergun, SP_monster_soldier_lasergun, soldier_move_stand1, soldier_move_stand2, soldier_move_stand3, soldier_move_walk1, soldier_move_walk2, soldier_move_start_run, soldier_move_run, soldier_move_pain1, soldier_move_pain2, soldier_move_pain3, soldier_move_pain4, soldier_move_attack1, soldierh_move_attack1, soldier_move_attack2, soldierh_move_attack2, soldier_move_attack3, soldier_move_attack3_v321, soldier_move_duck_v321, soldier_move_attack4, soldier_move_attack6_v321, soldier_move_attack6, soldier_move_duck, soldier_move_attack5, soldier_move_trip, soldier_move_death1, soldier_move_death2, soldier_move_death3, soldier_move_death4, soldier_move_death4_321, soldier_move_death5, soldier_move_death6, soldier_move_blind });

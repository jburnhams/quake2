/**
 * The tank and the tank commander, ported whole from the rerelease m_tank.cpp: stand, walk and
 * run, the blaster (refired while it sees its enemy), the rocket volley (leading its target by
 * skill), the sweeping machinegun, the strike at a dead enemy, blind fire, pain only from big hits,
 * and the death that drops its arm. Every move, frame function and random draw is the C's, in
 * the C's order.
 */
import { MASK_PROJECTILE, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState } from '../../ai/constants.js';
import { vectoyaw } from '../../ai/m_move.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { PredictAim, blocked_checkplat } from '../../ai/rogue.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fadd, flength, fnormalized, fscale, fsub, fvectoangles, fAngleVectors, vectoangles321 } from '../../fvec.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { monster_fire_heat } from './attack.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  DEFAULT_BULLET_HSPREAD,
  DEFAULT_BULLET_VSPREAD,
  GIB_HEAD,
  GIB_METALLIC,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_AllowSpawn,
  M_CheckClearShot,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGib,
  ThrowGibs,
  brandom,
  monster_dead,
  monster_fire_blaster,
  monster_fire_bullet,
  monster_fire_rocket,
  randomTime,
  timeAfter, ThrowGib321, ThrowHead321, GIB_NONE } from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_tank.h: the frames this file names. */
const FRAME = {
  stand01: 0, stand30: 29, walk01: 30, walk04: 33, walk05: 34, walk20: 49, attak101: 55, attak108: 62, attak110: 64, attak111: 65,
  attak113: 67, attak116: 70, attak117: 71, attak122: 76, attak201: 77, attak238: 114, attak301: 115, attak321: 135, attak322: 136,
  attak324: 138, attak327: 141, attak330: 144, attak331: 145, attak353: 167, attak401: 168, attak406: 173, attak411: 178,
  attak415: 182, attak419: 186, attak429: 196, pain101: 197, pain104: 200, pain201: 201, pain205: 205, pain301: 206, pain316: 221,
  death101: 222, death132: 253,
} as const;

const MODEL_SCALE = 1;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

const SPAWNFLAG_TANK_COMMANDER_GUARDIAN = 8;
const SPAWNFLAG_TANK_COMMANDER_HEAT_SEEKING = 16;

/** HOLD_FOREVER: a pausetime that never ends. */
const HOLD_FOREVER = Number.MAX_SAFE_INTEGER;

const sound = {
  thud: 'tank/tnkdeth2.wav',
  pain: 'tank/tnkpain2.wav',
  pain2: 'tank/pain.wav',
  idle: 'tank/tnkidle1.wav',
  die: 'tank/death.wav',
  step: 'tank/step.wav',
  windup: 'tank/tnkatck4.wav',
  strike: 'tank/tnkatck5.wav',
  sight: 'tank/sight1.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = ((self: Entity, dist: number, sys: EntitySystem) => void) | null;

const fr = (ai: Ai, dist = 0, think?: Think | null): MonsterFrame => ({ ai, dist, think: think ?? null }) as MonsterFrame;
const zeros = (n: number) => new Array<number>(n).fill(0);
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, f: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (f.length !== lastframe - firstframe + 1) throw new Error(`tank move ${firstframe}-${lastframe} has ${f.length} frames`);
  return { firstframe, lastframe, frames: f, endfunc };
};

//
// misc
//

function tank_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

function tank_footstep(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, sound.step, 1, ATTN_NORM, 0);
}

function tank_thud(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, sound.thud, 1, ATTN_NORM, 0);
}

function tank_windup(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.windup, 1, ATTN_NORM, 0);
}

function tank_idle(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

//
// stand
//

const tank_move_stand = move(FRAME.stand01, FRAME.stand30, ofDists(ai_stand, zeros(30)), null);

function tank_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, tank_move_stand, sys);
}

//
// walk
//

const tank_move_walk = move(FRAME.walk05, FRAME.walk20, ofDists(ai_walk, [4, 5, 3, 2, 5, 5, 4, 4, 3, 5, 4, 5, 7, 7, 6, 6], { 7: tank_footstep, 15: tank_footstep }), null);

function tank_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, tank_move_walk, sys);
}

//
// run
//

const runEnd: Think = (s, sys) => tank_run(s, sys);
const tank_move_start_run = move(FRAME.walk01, FRAME.walk04, ofDists(ai_run, [0, 6, 6, 11], { 3: tank_footstep }), runEnd);
const tank_move_run = move(FRAME.walk05, FRAME.walk20, ofDists(ai_run, [4, 5, 3, 2, 5, 5, 4, 4, 3, 5, 4, 5, 7, 7, 6, 6], { 7: tank_footstep, 15: tank_footstep }), null);

function tank_run(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  if (self.enemy && self.enemy.client) mi.aiflags |= AIFlags.Brutal;
  else mi.aiflags &= ~AIFlags.Brutal;

  if (mi.aiflags & AIFlags.StandGround) {
    M_SetAnimation(self, tank_move_stand, sys);
    return;
  }

  if (mi.current_move === tank_move_walk || mi.current_move === tank_move_start_run) M_SetAnimation(self, tank_move_run, sys);
  else M_SetAnimation(self, tank_move_start_run, sys);
}

//
// pain
//

const tank_move_pain1 = move(FRAME.pain101, FRAME.pain104, ofDists(ai_move, zeros(4)), runEnd);
const tank_move_pain2 = move(FRAME.pain201, FRAME.pain205, ofDists(ai_move, zeros(5)), runEnd);
const tank_move_pain3 = move(FRAME.pain301, FRAME.pain316, ofDists(ai_move, [-7, 0, 0, 0, 2, 0, 0, 3, 0, 2, 0, 0, 0, 0, 0, 0], { 15: tank_footstep }), runEnd);

function tank_pain(self: Entity, _other: Entity | null, _kick: number, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (mod !== DamageMod.CHAINFIST && damage <= 10) return;

  if (sys.timeSeconds < self.pain_debounce_time) return;

  if (mod !== DamageMod.CHAINFIST) {
    if (damage <= 30) if (sys.rng.frandom() > Math.fround(0.2)) return;

    // don't go into pain while attacking (3.21 only on hard and nightmare)
    if (sys.ruleset !== 'v321' || sys.skill >= 2) {
      if (self.frame >= FRAME.attak301 && self.frame <= FRAME.attak330) return;
      if (self.frame >= FRAME.attak101 && self.frame <= FRAME.attak116) return;
    }
  }

  self.pain_debounce_time = timeAfter(sys, 3000);

  if (self.count) sys.sound(self, CHAN_VOICE, sound.pain2, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.pain, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  // PMM - blindfire cleanup
  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
  // pmm

  if (damage <= 30) M_SetAnimation(self, tank_move_pain1, sys);
  else if (damage <= 60) M_SetAnimation(self, tank_move_pain2, sys);
  else M_SetAnimation(self, tank_move_pain3, sys);
}

function tank_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin |= 1;
  else self.skin &= ~1;
}

/** [Paril-KEX] M_AdjustBlindfireTarget: the target, or 20 units left or right of it, if a shot gets at least halfway. */
export function M_AdjustBlindfireTarget(self: Entity, start: Vec3, target: Vec3, right: Vec3, sys: EntitySystem): Vec3 | null {
  const ok = (to: Vec3) => {
    const trace = sys.trace(start, null, null, to, self, MASK_PROJECTILE);
    // blindfire has different fail criteria for the trace
    return !(trace.startsolid || trace.allsolid || trace.fraction < 0.5);
  };
  if (ok(target)) return fnormalized(fsub(target, start));
  // try shifting the target to the left a little (to help counter large offset)
  const left_target = fadd(target, fscale(right, -20));
  if (ok(left_target)) return fnormalized(fsub(left_target, start));
  // ok, that failed.  try to the right
  const right_target = fadd(target, fscale(right, 20));
  if (ok(right_target)) return fnormalized(fsub(right_target, start));
  return null;
}

//
// attacks
//

function TankBlaster(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  const blindfire = !!(self.monsterinfo.aiflags & AIFlags.ManualSteering);

  let flash_number: number;
  if (self.frame === FRAME.attak110) flash_number = MZ2.TANK_BLASTER_1;
  else if (self.frame === FRAME.attak113) flash_number = MZ2.TANK_BLASTER_2;
  else flash_number = MZ2.TANK_BLASTER_3;

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, forward, right, sys);

  let dir: Vec3;
  if (sys.ruleset === 'v321') {
    // 3.21 m_tank.c:330-354: aim straight at enemy origin + viewheight (fire_blaster normalizes dir).
    const end = { ...enemy.origin, z: Math.fround(enemy.origin.z + enemy.viewheight) };
    dir = fnormalized(fsub(end, start));
  } else if (blindfire) {
    const target = self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 };
    const d = M_AdjustBlindfireTarget(self, start, target, right, sys);
    if (!d) return;
    dir = d;
  } else {
    dir = PredictAim(sys, self, enemy, start, 0, false, 0).aimdir;
  }

  monster_fire_blaster(self, start, dir, 30, 800, flash_number, 1 << 3 /* EF_BLASTER */, sys);
}

function TankStrike(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.strike, 1, ATTN_NORM, 0);
}

function TankRocket(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  const blindfire = !!(self.monsterinfo.aiflags & AIFlags.ManualSteering);

  let flash_number: number;
  if (self.frame === FRAME.attak324) flash_number = MZ2.TANK_ROCKET_1;
  else if (self.frame === FRAME.attak327) flash_number = MZ2.TANK_ROCKET_2;
  else flash_number = MZ2.TANK_ROCKET_3;

  const { forward, right } = fAngleVectors(self.angles);
  // [Paril-KEX] scale
  const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, forward, right, sys);

  if (sys.ruleset === 'v321') {
    // 3.21 m_tank.c:361-385: aim straight at enemy origin + viewheight, speed 550, no RNG/PredictAim/trace gate.
    const vec = { ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) };
    const dir = fnormalized(fsub(vec, start));
    monster_fire_rocket(self, start, dir, 50, 550, flash_number, sys);
    return;
  }

  let rocketSpeed: number;
  if (self.speed) rocketSpeed = Math.trunc(self.speed);
  else if (self.spawnflags & SPAWNFLAG_TANK_COMMANDER_HEAT_SEEKING) rocketSpeed = 500;
  else rocketSpeed = 650;

  // PMM
  const target = blindfire ? (self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 }) : enemy.origin;

  let vec: Vec3;
  let dir: Vec3;
  if (blindfire) {
    // PMM - blindfire shooting
    vec = target;
    dir = fsub(vec, start);
  } else if (sys.rng.frandom() < f(0.66) || start.z < enemy.absmin.z) {
    // don't shoot at feet if they're above me.
    vec = { ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) };
    dir = fsub(vec, start);
  } else {
    vec = { ...enemy.origin, z: f(enemy.absmin.z + 1) };
    dir = fsub(vec, start);
  }

  // PMM - lead target (not when blindfiring); 20, 35, 50, 65 chance of leading
  if (!blindfire && sys.rng.frandom() < f(f(0.2) + f((3 - sys.skill) * f(0.15)))) {
    const p = PredictAim(sys, self, enemy, start, rocketSpeed, false, 0);
    dir = p.aimdir;
    vec = p.aimpoint;
  }

  dir = fnormalized(dir);

  const fire = (d: Vec3) => {
    if (self.spawnflags & SPAWNFLAG_TANK_COMMANDER_HEAT_SEEKING) monster_fire_heat(self, start, d, 50, rocketSpeed, flash_number, self.accel, sys);
    else monster_fire_rocket(self, start, d, 50, rocketSpeed, flash_number, sys);
  };

  // pmm blindfire doesn't check target (done in checkattack); paranoia, make sure we're not shooting a target right next to us
  if (blindfire) {
    // blindfire has different fail criteria for the trace
    const d = M_AdjustBlindfireTarget(self, start, vec, right, sys);
    if (d) fire(d);
  } else {
    const trace = sys.trace(start, null, null, vec, self, MASK_PROJECTILE);
    if (trace.fraction > 0.5 || (trace.ent ?? sys.world).solid !== Solid.Bsp) fire(dir);
  }
}

function TankMachineGun(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  const flash_number = MZ2.TANK_MACHINEGUN_1 + (self.frame - FRAME.attak406);

  const { forward: fwd, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, fwd, right, sys);

  const targetVec = fsub({ ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) }, start);
  const vec = sys.ruleset === 'v321' ? vectoangles321(targetVec) : fvectoangles(targetVec);
  const dir = {
    x: vec.x,
    y: self.frame <= FRAME.attak415 ? f(self.angles.y - 8 * (self.frame - FRAME.attak411)) : f(self.angles.y + 8 * (self.frame - FRAME.attak419)),
    z: 0,
  };
  const { forward } = fAngleVectors(dir);
  monster_fire_bullet(self, start, forward, 20, 4, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, flash_number, sys);
}

function tank_blind_check(self: Entity): void {
  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    const aim = fsub(self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 }, self.origin);
    self.ideal_yaw = vectoyaw(aim);
  }
}

const reattackBlaster: Think = (s, sys) => tank_reattack_blaster(s, sys);
const tank_move_attack_blast = move(
  FRAME.attak101,
  FRAME.attak116,
  ofDists(ai_charge, [0, 0, 0, 0, -1, -2, -1, -1, 0, 0, 0, 0, 0, 0, 0, 0], { 7: (s) => tank_blind_check(s), 9: TankBlaster, 12: TankBlaster, 15: TankBlaster }),
  reattackBlaster,
);
const tank_move_reattack_blast = move(FRAME.attak111, FRAME.attak116, ofDists(ai_charge, zeros(6), { 2: TankBlaster, 5: TankBlaster }), reattackBlaster);
const tank_move_attack_post_blast = move(FRAME.attak117, FRAME.attak122, ofDists(ai_move, [0, 0, 2, 3, 2, -2], { 5: tank_footstep }), runEnd);

function tank_reattack_blaster(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    M_SetAnimation(self, tank_move_attack_post_blast, sys);
    return;
  }
  if ((sys.ruleset !== 'v321' || sys.skill >= 2) && visible(self, self.enemy!, sys) && self.enemy!.health > 0 && sys.rng.frandom() <= Math.fround(0.6)) {
    M_SetAnimation(self, tank_move_reattack_blast, sys);
    return;
  }
  M_SetAnimation(self, tank_move_attack_post_blast, sys);
}

function tank_poststrike(self: Entity, sys: EntitySystem): void {
  self.enemy = null;
  // [Paril-KEX]
  self.monsterinfo.pausetime = HOLD_FOREVER;
  self.monsterinfo.stand?.(self, sys);
}

const tank_move_attack_strike = move(
  FRAME.attak201,
  FRAME.attak238,
  ofDists(
    ai_move,
    [3, 2, 2, 1, 6, 7, 9, 2, 1, 2, 2, 2, 0, 0, 0, 0, -2, -2, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, -1, -1, -1, -1, -3, -10, -10, -2, -3, -2],
    { 6: tank_footstep, 10: tank_footstep, 18: tank_windup, 25: TankStrike, 37: tank_footstep },
  ),
  tank_poststrike,
);

const tank_move_attack_pre_rocket = move(
  FRAME.attak301,
  FRAME.attak321,
  ofDists(ai_charge, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 7, 7, 7, 0, 0, 0, 0, -3], { 15: tank_footstep }),
  (s, sys) => tank_doattack_rocket(s, sys),
);
const tank_move_attack_fire_rocket = move(
  FRAME.attak322,
  FRAME.attak330,
  ofDists(ai_charge, [-3, 0, 0, 0, 0, 0, 0, 0, -1], { 0: (s) => tank_blind_check(s), 2: TankRocket, 5: TankRocket, 8: TankRocket }),
  (s, sys) => tank_refire_rocket(s, sys),
);
const tank_move_attack_post_rocket = move(
  FRAME.attak331,
  FRAME.attak353,
  ofDists(ai_charge, [0, -1, -1, 0, 2, 3, 4, 2, 0, 0, 0, -9, -8, -7, -1, -1, 0, 0, 0, 0, 0, 0, 0], { 15: tank_footstep }),
  runEnd,
);
const tank_move_attack_chain = move(
  FRAME.attak401,
  FRAME.attak429,
  [...ofDists(ai_charge, zeros(5)), ...Array.from({ length: 19 }, () => fr(null, 0, TankMachineGun)), ...ofDists(ai_charge, zeros(5))],
  runEnd,
);

function tank_refire_rocket(self: Entity, sys: EntitySystem): void {
  // PMM - blindfire cleanup
  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    M_SetAnimation(self, tank_move_attack_post_rocket, sys);
    return;
  }
  // pmm
  // 3.21 refires only on hard or nightmare
  if ((sys.ruleset !== 'v321' || sys.skill >= 2) && self.enemy!.health > 0 && visible(self, self.enemy!, sys) && sys.rng.frandom() <= Math.fround(0.4)) {
    M_SetAnimation(self, tank_move_attack_fire_rocket, sys);
    return;
  }
  M_SetAnimation(self, tank_move_attack_post_rocket, sys);
}

function tank_doattack_rocket(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, tank_move_attack_fire_rocket, sys);
}

function tank_attack(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const enemy = self.enemy;
  const mi = self.monsterinfo;
  if (!enemy || !enemy.inUse) return;

  if (sys.ruleset === 'v321') {
    // 3.21 m_tank.c:656-698: health < 0 strike check, no M_CheckClearShot, classic range probabilities.
    if (enemy.health < 0) {
      M_SetAnimation(self, tank_move_attack_strike, sys);
      mi.aiflags &= ~AIFlags.Brutal;
      return;
    }

    const range = flength(fsub(enemy.origin, self.origin));
    const r = sys.rng.frandom();

    if (range <= 125) {
      if (r < 0.4) M_SetAnimation(self, tank_move_attack_chain, sys);
      else M_SetAnimation(self, tank_move_attack_blast, sys);
    } else if (range <= 250) {
      if (r < 0.5) M_SetAnimation(self, tank_move_attack_chain, sys);
      else M_SetAnimation(self, tank_move_attack_blast, sys);
    } else {
      if (r < 0.33) M_SetAnimation(self, tank_move_attack_chain, sys);
      else if (r < 0.66) {
        M_SetAnimation(self, tank_move_attack_pre_rocket, sys);
        self.pain_debounce_time = timeAfter(sys, 5000); // no pain for a while
      } else M_SetAnimation(self, tank_move_attack_blast, sys);
    }
    return;
  }

  if (enemy.health <= 0) {
    M_SetAnimation(self, tank_move_attack_strike, sys);
    mi.aiflags &= ~AIFlags.Brutal;
    return;
  }

  // PMM
  if (mi.attack_state === AttackState.Blind) {
    // setup shot probabilities
    const delay = mi.blind_fire_delay ?? 0;
    let chance: number;
    if (delay < 1) chance = 1;
    else if (delay < 7.5) chance = f(0.4);
    else chance = f(0.1);

    const r = sys.rng.frandom();

    mi.blind_fire_delay = Math.round((delay + 5.2 + sys.rng.randomTime(3000) / 1000) * 1000) / 1000;

    // don't shoot at the origin
    const t = mi.blind_fire_target;
    if (!t || !(t.x || t.y || t.z)) return;

    // don't shoot if the dice say not to
    if (r > chance) return;

    const rocket_visible = M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_ROCKET_1]!, sys);
    const blaster_visible = M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_BLASTER_1]!, sys);
    if (!rocket_visible && !blaster_visible) return;

    const use_rocket = rocket_visible && blaster_visible ? brandom(sys) : rocket_visible;

    // turn on manual steering to signal both manual steering and blindfire
    mi.aiflags |= AIFlags.ManualSteering;

    if (use_rocket) {
      M_SetAnimation(self, tank_move_attack_fire_rocket, sys);
    } else {
      M_SetAnimation(self, tank_move_attack_blast, sys);
      mi.nextframe = FRAME.attak108;
    }

    mi.attack_finished = Math.round((sys.timeSeconds + randomTime(sys, 3000, 5000)) * 1000) / 1000;
    self.pain_debounce_time = timeAfter(sys, 5000); // no pain for a while
    return;
  }
  // pmm

  const range = flength(fsub(enemy.origin, self.origin));
  const r = sys.rng.frandom();

  const notTesla = !enemy.classname || enemy.classname !== 'tesla_mine';
  if (range <= 125) {
    const can_machinegun = notTesla && M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_MACHINEGUN_5]!, sys);
    if (can_machinegun && r < 0.5) M_SetAnimation(self, tank_move_attack_chain, sys);
    else if (M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_BLASTER_1]!, sys)) M_SetAnimation(self, tank_move_attack_blast, sys);
  } else if (range <= 250) {
    const can_machinegun = notTesla && M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_MACHINEGUN_5]!, sys);
    if (can_machinegun && r < 0.25) M_SetAnimation(self, tank_move_attack_chain, sys);
    else if (M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_BLASTER_1]!, sys)) M_SetAnimation(self, tank_move_attack_blast, sys);
  } else {
    const can_machinegun = M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_MACHINEGUN_5]!, sys);
    const can_rocket = M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_ROCKET_1]!, sys);
    if (can_machinegun && r < f(0.33)) {
      M_SetAnimation(self, tank_move_attack_chain, sys);
    } else if (can_rocket && r < f(0.66)) {
      M_SetAnimation(self, tank_move_attack_pre_rocket, sys);
      self.pain_debounce_time = timeAfter(sys, 5000); // no pain for a while
    } else if (M_CheckClearShot(self, monster_flash_offset[MZ2.TANK_BLASTER_1]!, sys)) {
      M_SetAnimation(self, tank_move_attack_blast, sys);
    }
  }
}

//
// death
//

function tank_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -16 };
  self.maxs = { x: 16, y: 16, z: -0 };
  monster_dead(self, sys);
}

function tank_shrink(self: Entity, sys: EntitySystem): void {
  // a rerelease addition: 3.21 corpses keep their box until the death move ends
  if (sys.ruleset === 'v321') return;
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const tank_move_death = move(
  FRAME.death101,
  FRAME.death132,
  ofDists(
    ai_move,
    [-7, -2, -2, 1, 3, 6, 1, 1, 2, 0, 0, 0, -2, 0, 0, -3, 0, 0, 0, 0, 0, 0, -4, -6, -4, -5, -7, -15, -5, 0, 0, 0],
    { 26: tank_shrink, 27: tank_thud },
  ),
  (s, sys) => tank_dead(s, sys),
);

function tank_die(self: Entity, _inflictor: Entity | null, _attacker: Entity | null, damage: number, _point: Vec3, mod: DamageMod, sys: EntitySystem): void {
  const f = Math.fround;
  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    if (sys.ruleset === 'v321') {
      // 3.21 m_tank.c tank_die
      sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
      ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, GIB_NONE, sys);
      for (let n = 0; n < 4; n++) ThrowGib321(self, 'models/objects/gibs/sm_metal/tris.md2', damage, GIB_METALLIC, sys);
      ThrowGib321(self, 'models/objects/gibs/chest/tris.md2', damage, GIB_NONE, sys);
      ThrowHead321(self, 'models/objects/gibs/gear/tris.md2', damage, GIB_METALLIC, sys);
      self.deadflag = DeadFlag.Dead;
      return;
    }
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    self.skin = Math.trunc(self.skin / 2);
    ThrowGibs(self, damage, [
      { name: 'models/objects/gibs/sm_meat/tris.md2' },
      { count: 3, name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
      { name: 'models/objects/gibs/gear/tris.md2', type: GIB_METALLIC },
      { count: 2, name: 'models/monsters/tank/gibs/foot.md2', type: GIB_SKINNED | GIB_METALLIC },
      { count: 2, name: 'models/monsters/tank/gibs/thigh.md2', type: GIB_SKINNED | GIB_METALLIC },
      { name: 'models/monsters/tank/gibs/chest.md2', type: GIB_SKINNED },
      { name: 'models/monsters/tank/gibs/head.md2', type: GIB_HEAD | GIB_SKINNED },
    ], sys);
    if (!self.style) ThrowGib(self, 'models/monsters/tank/gibs/barm.md2', damage, GIB_SKINNED | GIB_UPRIGHT, self.scale, sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // [Paril-KEX] dropped arm
  if (!self.style && sys.ruleset !== 'v321') {
    self.style = 1;
    const { right: rgt, up } = fAngleVectors(self.angles);
    const arm_gib = ThrowGib(self, 'models/monsters/tank/gibs/barm.md2', damage, GIB_SKINNED | GIB_UPRIGHT, self.scale, sys);
    // ThrowGib gives up inside solid; the C dereferences it anyway and would crash
    if (arm_gib) {
    arm_gib.origin = fadd(fadd(self.origin, fscale(rgt, -16)), fscale(up, 23));
    arm_gib.old_origin = { ...arm_gib.origin };
    const ax = f(sys.rng.crandom() * 15);
    const ay = f(sys.rng.crandom() * 15);
    arm_gib.avelocity = { x: ax, y: ay, z: 180 };
    arm_gib.velocity = fadd(fscale(up, 100), fscale(rgt, -120));
    arm_gib.angles = { ...self.angles, z: -90 };
    arm_gib.skin = Math.trunc(arm_gib.skin / 2);
    sys.linkentity(arm_gib);
    }
  }

  // regular death
  sys.sound(self, CHAN_VOICE, sound.die, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  M_SetAnimation(self, tank_move_death, sys);
}

// PGM
function tank_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  return blocked_checkplat(sys, self, dist);
}

/**
 * QUAKED monster_tank (1 .5 0) (-32 -32 -16) (32 32 72) Ambush Trigger_Spawn Sight
 * QUAKED monster_tank_commander (1 .5 0) (-32 -32 -16) (32 32 72) Ambush Trigger_Spawn Sight Guardian HeatSeeking
 */
export function SP_monster_tank(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.model = 'models/monsters/tank/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -32, y: -32, z: -16 };
  self.maxs = { x: 32, y: 32, z: sys.ruleset === 'v321' ? 72 : 64 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  sys.modelIndex('models/monsters/tank/gibs/barm.md2');
  sys.modelIndex('models/monsters/tank/gibs/head.md2');
  sys.modelIndex('models/monsters/tank/gibs/chest.md2');
  sys.modelIndex('models/monsters/tank/gibs/foot.md2');
  sys.modelIndex('models/monsters/tank/gibs/thigh.md2');

  for (const name of [sound.thud, sound.idle, sound.die, sound.step, sound.windup, sound.strike, sound.sight]) sys.soundIndex(name);
  for (const name of ['tank/tnkatck1.wav', 'tank/tnkatk2a.wav', 'tank/tnkatk2b.wav', 'tank/tnkatk2c.wav', 'tank/tnkatk2d.wav', 'tank/tnkatk2e.wav', 'tank/tnkatck3.wav']) {
    sys.soundIndex(name);
  }

  if (self.classname === 'monster_tank_commander') {
    self.health = 1000 * context.health_multiplier;
    self.gib_health = -225;
    self.count = 1;
    sys.soundIndex(sound.pain2);
  } else {
    self.health = 750 * context.health_multiplier;
    self.gib_health = -200;
    sys.soundIndex(sound.pain);
  }

  const mi = self.monsterinfo;
  mi.scale = MODEL_SCALE;

  // [Paril-KEX] N64 tank commander is a chonky boy
  if (self.spawnflags & SPAWNFLAG_TANK_COMMANDER_GUARDIAN) {
    if (!self.scale) self.scale = 1.5;
    self.health = 1500 * context.health_multiplier;
  }

  // heat seekingness
  if (!self.accel) self.accel = Math.fround(0.075);

  self.mass = 500;

  self.pain = SP_monster_tank_pain(sys);
  self.die = SP_monster_tank_die(sys);
  mi.stand = SP_monster_tank_stand(sys);
  mi.walk = SP_monster_tank_walk(sys);
  mi.run = SP_monster_tank_run(sys);
  mi.dodge = undefined;
  mi.attack = SP_monster_tank_attack(sys);
  mi.melee = undefined;
  mi.sight = SP_monster_tank_sight(sys);
  mi.idle = SP_monster_tank_idle(sys);
  mi.blocked = SP_monster_tank_blocked(sys); // PGM
  mi.setskin = tank_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, tank_move_stand, sys);

  walkmonster_start(self, sys);

  // PMM
  if (sys.ruleset !== 'v321') {
    mi.aiflags |= AIFlags.IgnoreShots;
    mi.blindfire = true;
  }
  // pmm
  if (self.classname === 'monster_tank_commander') self.skin = 2;
}

export function registerTankSpawns(registry: SpawnRegistry): void {
  registry.register('monster_tank', SP_monster_tank);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_tank_pain = bound('entities/monsters/tank:SP_monster_tank_pain', (sys: EntitySystem): PainCallback => (s, other, kick, damage, mod) => tank_pain(s, other, kick, damage, mod, sys));
const SP_monster_tank_die = bound('entities/monsters/tank:SP_monster_tank_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) => tank_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_monster_tank_stand = bound('entities/monsters/tank:SP_monster_tank_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => tank_stand(s, sys));
const SP_monster_tank_walk = bound('entities/monsters/tank:SP_monster_tank_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => tank_walk(s, sys));
const SP_monster_tank_run = bound('entities/monsters/tank:SP_monster_tank_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => tank_run(s, sys));
const SP_monster_tank_attack = bound('entities/monsters/tank:SP_monster_tank_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => tank_attack(s, sys));
const SP_monster_tank_sight = bound('entities/monsters/tank:SP_monster_tank_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => tank_sight(s, other, sys));
const SP_monster_tank_idle = bound('entities/monsters/tank:SP_monster_tank_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => tank_idle(s, sys));
const SP_monster_tank_blocked = bound('entities/monsters/tank:SP_monster_tank_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => tank_blocked(s, dist, sys));

saveables('entities/monsters/tank', { tank_footstep, tank_thud, tank_windup, runEnd, tank_setskin, TankBlaster, TankStrike, TankRocket, TankMachineGun, reattackBlaster, tank_poststrike, tank_shrink, SP_monster_tank, tank_move_stand, tank_move_walk, tank_move_start_run, tank_move_run, tank_move_pain1, tank_move_pain2, tank_move_pain3, tank_move_attack_blast, tank_move_reattack_blast, tank_move_attack_post_blast, tank_move_attack_strike, tank_move_attack_pre_rocket, tank_move_attack_fire_rocket, tank_move_attack_post_rocket, tank_move_attack_chain, tank_move_death });

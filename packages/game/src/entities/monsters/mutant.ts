/**
 * The mutant, ported whole from m_mutant.c (3.21) and m_mutant.cpp (rerelease): stand and the
 * scratching idle, walk and run, the two-claw melee, the jump with its ramming touch, pain and death,
 * and the rerelease's jumps over obstacles. Every move, frame function and random draw is the C's,
 * in the C's order.
 */
import { walkmonster_start } from '../../ai/monsterStart.js';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_MELEE } from '../../ai/constants.js';
import { M_CheckBottom } from '../../ai/movement.js';
import { M_walkmove } from '../../ai/m_move.js';
import { BlockedJumpResult, blocked_checkjump, blocked_checkplat, monster_jump_finished } from '../../ai/rogue.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, fadd, flength, fma3, fnormalized, fscale, fsub } from '../../fvec.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import {
  GIB_HEAD,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_AllowSpawn,
  M_CheckGib,
  M_FlyCheck,
  M_SetAnimation,
  M_ShouldReactToPain,
  MELEE_DISTANCE,
  MELEE_DISTANCE_321,
  ThrowGibs,
  brandom,
  fire_hit,
  gibOrganic321,
  monster_dead,
  randomTime,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const f = Math.fround;

/** m_mutant.h: the frames this file names. */
const FRAME = {
  attack01: 0, attack02: 1, attack05: 4, attack08: 7, attack09: 8, attack15: 14, death101: 15, death109: 23, death201: 24, death210: 33,
  pain101: 34, pain105: 38, pain201: 39, pain206: 44, pain301: 45, pain311: 55, run03: 56, run08: 61, stand101: 62, stand151: 112,
  stand152: 113, stand155: 116, stand164: 125, walk01: 126, walk04: 129, walk05: 130, walk16: 141, jump01: 149, jump05: 153,
} as const;

const MODEL_SCALE = 1;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

/** COMBAT_MELEE */
const COMBAT_MELEE = 1;

const SPAWNFLAG_MUTANT_NOJUMPING = 8;

/** In the order SP_monster_mutant indexes them. */
const sound = {
  swing: 'mutant/mutatck1.wav',
  hit: 'mutant/mutatck2.wav',
  hit2: 'mutant/mutatck3.wav',
  death: 'mutant/mutdeth1.wav',
  idle: 'mutant/mutidle1.wav',
  pain1: 'mutant/mutpain1.wav',
  pain2: 'mutant/mutpain2.wav',
  sight: 'mutant/mutsght1.wav',
  search: 'mutant/mutsrch1.wav',
  step1: 'mutant/step1.wav',
  step2: 'mutant/step2.wav',
  step3: 'mutant/step3.wav',
  thud: 'mutant/thud1.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = ((self: Entity, dist: number, sys: EntitySystem) => void) | null;

const fr = (ai: Ai, dist = 0, think?: Think | null): MonsterFrame => ({ ai, dist, think: think ?? null }) as MonsterFrame;
const zeros = (n: number) => new Array<number>(n).fill(0);
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`mutant move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
};
const runEnd: Think = (s, sys) => mutant_run(s, sys);

/** 3.21's range() == RANGE_MELEE: under 80 units, origin to origin. */
const inMelee321 = (self: Entity, enemy: Entity) => flength(fsub(self.origin, enemy.origin)) < MELEE_DISTANCE_321;

function mutant_step(self: Entity, sys: EntitySystem): void {
  const v321 = sys.ruleset === 'v321';
  // 3.21 (rand() + 1) % 3 on CHAN_VOICE; the rerelease irandom(3) on CHAN_BODY
  const n = v321 ? (sys.rng.irandomUint32() + 1) % 3 : sys.rng.irandom(3);
  sys.sound(self, v321 ? CHAN_VOICE : CHAN_BODY, n === 0 ? sound.step1 : n === 1 ? sound.step2 : sound.step3, 1, ATTN_NORM, 0);
}

function mutant_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

function mutant_search(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.search, 1, ATTN_NORM, 0);
}

//
// stand and idle
//

const mutant_move_stand = move(FRAME.stand101, FRAME.stand151, ofDists(ai_stand, zeros(51)), null);

function mutant_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, mutant_move_stand, sys);
}

function mutant_idle_loop(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < 0.75) self.monsterinfo.nextframe = FRAME.stand155;
}

const mutant_move_idle = move(FRAME.stand152, FRAME.stand164, ofDists(ai_stand, zeros(13), { 6: mutant_idle_loop }), (s, sys) => mutant_stand(s, sys));

function mutant_idle(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, mutant_move_idle, sys);
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

//
// walk and run
//

const mutant_move_walk = move(FRAME.walk05, FRAME.walk16, ofDists(ai_walk, [3, 1, 5, 10, 13, 10, 0, 5, 6, 16, 15, 6]), null);

const mutant_move_start_walk = move(FRAME.walk01, FRAME.walk04, ofDists(ai_walk, [5, 5, -2, 1]), (s, sys) =>
  M_SetAnimation(s, mutant_move_walk, sys),
);

function mutant_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, mutant_move_start_walk, sys);
}

const mutant_move_run = move(FRAME.run03, FRAME.run08, ofDists(ai_run, [40, 40, 24, 5, 17, 10], { 1: mutant_step, 3: mutant_step }), null);

function mutant_run(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, mutant_move_stand, sys);
  else M_SetAnimation(self, mutant_move_run, sys);
}

//
// melee
//

function mutant_claw(self: Entity, side: number, hit: string, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    const aim = { x: MELEE_DISTANCE_321, y: side, z: 8 };
    const connected = fire_hit(self, aim, sys.rng.irandomRange(10, 15), 100, sys);
    sys.sound(self, CHAN_WEAPON, connected ? hit : sound.swing, 1, ATTN_NORM, 0);
    return;
  }
  const aim = { x: MELEE_DISTANCE, y: side, z: 8 };
  if (fire_hit(self, aim, sys.rng.irandomRange(5, 15), 100, sys)) sys.sound(self, CHAN_WEAPON, hit, 1, ATTN_NORM, 0);
  else {
    sys.sound(self, CHAN_WEAPON, sound.swing, 1, ATTN_NORM, 0);
    self.monsterinfo.melee_debounce_time = timeAfter(sys, 1500);
  }
}

function mutant_hit_left(self: Entity, sys: EntitySystem): void {
  mutant_claw(self, self.mins.x, sound.hit, sys);
}

function mutant_hit_right(self: Entity, sys: EntitySystem): void {
  mutant_claw(self, self.maxs.x, sound.hit2, sys);
}

function mutant_check_refire(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse || enemy.health <= 0) return;

  const again = sys.ruleset === 'v321'
    ? (sys.skill === 3 && sys.rng.frandom() < 0.5) || inMelee321(self, enemy)
    : (self.monsterinfo.melee_debounce_time ?? 0) <= sys.timeSeconds && (sys.rng.frandom() < 0.5 || range_to(self, enemy) <= RANGE_MELEE);
  if (again) self.monsterinfo.nextframe = FRAME.attack09;
}

const mutant_move_attack = move(
  FRAME.attack09,
  FRAME.attack15,
  ofDists(ai_charge, zeros(7), { 2: mutant_hit_left, 5: mutant_hit_right, 6: mutant_check_refire }),
  runEnd,
);

function mutant_melee(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, mutant_move_attack, sys);
}

//
// the jump
//

function mutant_jump_touch(self: Entity, other: Entity | null, sys: EntitySystem): void {
  if (self.health <= 0) {
    self.touch = undefined;
    return;
  }

  const v321 = sys.ruleset === 'v321';
  if (other?.takedamage && (v321 || self.style === 1)) {
    // only if it is moving fast enough to hurt
    if (flength(self.velocity) > (v321 ? 400 : 30)) {
      const velocity = { ...self.velocity };
      const normal = fnormalized(velocity);
      const point = fma3(self.origin, normal, self.maxs.x);
      const damage = Math.trunc(v321 ? 40 + 10 * sys.rng.frandom() : sys.rng.frandomRange(40, 50));
      // 3.21's T_Damage normalises `dir` in place, and here that is the mutant's own velocity: the
      // ram all but stops it
      if (v321) self.velocity = fnormalized(velocity);
      T_Damage(other as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, velocity, point, normal,
        damage, damage, DamageFlags.NONE, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
      if (!v321) self.style = 0;
    }
  }

  if (!M_CheckBottom(self, sys)) {
    if (self.groundentity) {
      self.monsterinfo.nextframe = FRAME.attack02;
      self.touch = undefined;
    }
    return;
  }

  self.touch = undefined;
}

function mutant_jump_takeoff(self: Entity, sys: EntitySystem): void {
  const v321 = sys.ruleset === 'v321';
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
  const { forward } = fAngleVectors(self.angles);
  self.origin = { ...self.origin, z: f(self.origin.z + 1) };
  self.velocity = { ...fscale(forward, v321 ? 600 : 425), z: v321 ? 250 : 160 };
  self.groundentity = null;
  self.monsterinfo.aiflags |= AIFlags.Ducked;
  self.monsterinfo.attack_finished = v321 ? sys.timeSeconds + 3 : timeAfter(sys, 3000);
  if (!v321) self.style = 1;
  self.touch = mutant_jump_takeoff_touch(sys);
}

function mutant_check_landing(self: Entity, sys: EntitySystem): void {
  const v321 = sys.ruleset === 'v321';
  if (!v321) monster_jump_finished(sys, self);

  if (self.groundentity) {
    sys.sound(self, CHAN_WEAPON, sound.thud, 1, ATTN_NORM, 0);
    if (v321) {
      self.monsterinfo.attack_finished = 0;
      self.monsterinfo.aiflags &= ~AIFlags.Ducked;
      return;
    }
    self.monsterinfo.attack_finished = sys.timeSeconds + randomTime(sys, 500, 1500);
    self.monsterinfo.unduck?.(self);
    if (self.enemy && range_to(self, self.enemy) <= RANGE_MELEE * 2) self.monsterinfo.melee?.(self, sys);
    return;
  }

  self.monsterinfo.nextframe = sys.timeSeconds > (self.monsterinfo.attack_finished ?? 0) ? FRAME.attack02 : FRAME.attack05;
}

const mutant_move_jump = move(
  FRAME.attack01,
  FRAME.attack08,
  ofDists(ai_charge, [0, 17, 15, 15, 15, 0, 3, 0], { 2: mutant_jump_takeoff, 4: mutant_check_landing }),
  runEnd,
);

function mutant_jump(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, mutant_move_jump, sys);
}

//
// checkattack
//

function mutant_check_melee(self: Entity, sys: EntitySystem): boolean {
  if (sys.ruleset === 'v321') return inMelee321(self, self.enemy!);
  return range_to(self, self.enemy!) <= RANGE_MELEE && (self.monsterinfo.melee_debounce_time ?? 0) <= sys.timeSeconds;
}

function mutant_check_jump(self: Entity, sys: EntitySystem): boolean {
  const enemy = self.enemy!;
  const v321 = sys.ruleset === 'v321';
  if (v321) {
    if (self.absmin.z > enemy.absmin.z + 0.75 * enemy.size.z) return false;
    if (self.absmax.z < enemy.absmin.z + 0.25 * enemy.size.z) return false;
  } else if (f(self.absmin.z + 125) < enemy.absmin.z) {
    // no way to reach standing height
    return false;
  }

  const distance = flength({ ...fsub(self.origin, enemy.origin), z: 0 });

  if (v321) {
    if (distance < 100) return false;
    return !(distance > 100 && sys.rng.frandom() < 0.9);
  }

  // if it isn't trying to avoid a melee, don't jump
  if (distance < 100 && (self.monsterinfo.melee_debounce_time ?? 0) <= sys.timeSeconds) return false;
  // only use it to close distance gaps
  if (distance > 265) return false;

  return (self.monsterinfo.attack_finished ?? 0) < sys.timeSeconds && brandom(sys);
}

function mutant_checkattack(self: Entity, sys: EntitySystem): boolean {
  if (!self.enemy || self.enemy.health <= 0) return false;

  if (mutant_check_melee(self, sys)) {
    self.monsterinfo.attack_state = AttackState.Melee;
    return true;
  }

  const noJumping = sys.ruleset !== 'v321' && !!(self.spawnflags & SPAWNFLAG_MUTANT_NOJUMPING);
  if (!noJumping && mutant_check_jump(self, sys)) {
    self.monsterinfo.attack_state = AttackState.Missile;
    return true;
  }

  return false;
}

//
// pain and death
//

const mutant_move_pain1 = move(FRAME.pain101, FRAME.pain105, ofDists(ai_move, [4, -3, -8, 2, 5]), runEnd);
const mutant_move_pain2 = move(FRAME.pain201, FRAME.pain206, ofDists(ai_move, [-24, 11, 5, -2, 6, 4]), runEnd);
const mutant_move_pain3 = move(FRAME.pain301, FRAME.pain311, ofDists(ai_move, [-22, 3, 3, 2, 1, 1, 6, 3, 2, 0, 1]), runEnd);

function mutant_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function mutant_pain(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  const v321 = sys.ruleset === 'v321';
  if (v321 && self.health < Math.trunc(self.max_health / 2)) self.skin = 1;

  if (sys.timeSeconds < self.pain_debounce_time) return;
  self.pain_debounce_time = v321 ? sys.timeSeconds + 3 : timeAfter(sys, 3000);

  if (v321 && sys.skill === 3) return; // no pain anims in nightmare

  const r = sys.rng.frandom();
  const low = v321 ? 0.33 : f(0.33);
  const mid = v321 ? 0.66 : f(0.66);
  sys.sound(self, CHAN_VOICE, r >= low && r < mid ? sound.pain2 : sound.pain1, 1, ATTN_NORM, 0);

  if (!v321 && !M_ShouldReactToPain(self, mod, sys)) return;

  M_SetAnimation(self, r < low ? mutant_move_pain1 : r < mid ? mutant_move_pain2 : mutant_move_pain3, sys);
}

/** 3.21's mutant_dead */
function mutant_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
  M_FlyCheck(self, sys);
}

const mutant_move_death1_321 = move(FRAME.death101, FRAME.death109, ofDists(ai_move, zeros(9)), mutant_dead);
const mutant_move_death2_321 = move(FRAME.death201, FRAME.death210, ofDists(ai_move, zeros(10)), mutant_dead);

// the rerelease slides the corpse sideways and shrinks it
function mutant_shrink(self: Entity, sys: EntitySystem): void {
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

function ai_move_slide_right(self: Entity, dist: number, sys: EntitySystem): void {
  M_walkmove(self, f(self.angles.y + 90), dist, sys);
}

function ai_move_slide_left(self: Entity, dist: number, sys: EntitySystem): void {
  M_walkmove(self, f(self.angles.y - 90), dist, sys);
}

const mutant_move_death1 = move(FRAME.death101, FRAME.death109, ofDists(ai_move_slide_right, [0, 0, 0, 2, 5, 7, 6, 2, 0], { 5: mutant_shrink }), monster_dead);
const mutant_move_death2 = move(FRAME.death201, FRAME.death210, ofDists(ai_move_slide_left, [0, 0, 0, 1, 3, 6, 8, 5, 2, 0], { 4: mutant_shrink }), monster_dead);

function mutant_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  const v321 = sys.ruleset === 'v321';
  if (M_CheckGib(self, mod, sys.ruleset)) {
    if (v321) {
      gibOrganic321(self, damage, sys);
      return;
    }
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    self.skin = Math.trunc(self.skin / 2);
    ThrowGibs(self, damage, [
      { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
      { count: 4, name: 'models/objects/gibs/sm_meat/tris.md2' },
      { count: 2, name: 'models/monsters/mutant/gibs/hand.md2', type: GIB_SKINNED | GIB_UPRIGHT },
      { count: 2, name: 'models/monsters/mutant/gibs/foot.md2', type: GIB_SKINNED },
      { name: 'models/monsters/mutant/gibs/chest.md2', type: GIB_SKINNED },
      { name: 'models/monsters/mutant/gibs/head.md2', type: GIB_SKINNED | GIB_HEAD },
    ], sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  if (v321) self.skin = 1;

  const first = sys.rng.frandom() < 0.5;
  if (v321) M_SetAnimation(self, first ? mutant_move_death1_321 : mutant_move_death2_321, sys);
  else M_SetAnimation(self, first ? mutant_move_death1 : mutant_move_death2, sys);
}

//
// ROGUE: jumps
//

function mutant_jump_down_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, 100));
  self.velocity = fadd(self.velocity, fscale(up, 300));
}

function mutant_jump_up_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, 200));
  self.velocity = fadd(self.velocity, fscale(up, 450));
}

function mutant_jump_wait_land(self: Entity, sys: EntitySystem): void {
  if (!monster_jump_finished(sys, self) && !self.groundentity) self.monsterinfo.nextframe = self.frame;
  else self.monsterinfo.nextframe = self.frame + 1;
}

const mutant_move_jump_up = move(FRAME.jump01, FRAME.jump05, ofDists(ai_move, [-8, -8, 0, 0, 0], { 1: mutant_jump_up_now, 2: mutant_jump_wait_land }), runEnd);
const mutant_move_jump_down = move(FRAME.jump01, FRAME.jump05, ofDists(ai_move, zeros(5), { 1: mutant_jump_down_now, 2: mutant_jump_wait_land }), runEnd);

function mutant_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  const result = blocked_checkjump(sys, self, dist);
  if (result !== BlockedJumpResult.NO_JUMP) {
    if (result !== BlockedJumpResult.JUMP_TURN && self.enemy) {
      M_SetAnimation(self, result === BlockedJumpResult.JUMP_JUMP_UP ? mutant_move_jump_up : mutant_move_jump_down, sys);
    }
    return true;
  }
  return blocked_checkplat(sys, self, dist);
}

/** QUAKED monster_mutant (1 .5 0) (-32 -32 -24) (32 32 32) Ambush Trigger_Spawn Sight NoJumping */
export function SP_monster_mutant(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const v321 = sys.ruleset === 'v321';
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_mutant';
  for (const s of Object.values(sound)) sys.soundIndex(s);

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/mutant/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  if (!v321) {
    for (const gib of ['head', 'chest', 'hand', 'foot']) sys.modelIndex(`models/monsters/mutant/gibs/${gib}.md2`);
  }

  self.mins = v321 ? { x: -32, y: -32, z: -24 } : { x: -18, y: -18, z: -24 };
  self.maxs = v321 ? { x: 32, y: 32, z: 48 } : { x: 18, y: 18, z: 30 };

  self.health = Math.trunc(300 * context.health_multiplier);
  self.max_health = self.health;
  self.gib_health = -120;
  self.mass = 300;
  self.takedamage = true;

  self.pain = SP_monster_mutant_pain(sys);
  self.die = SP_monster_mutant_die(sys);

  const mi = self.monsterinfo;
  mi.stand = mutant_stand;
  mi.walk = mutant_walk;
  mi.run = mutant_run;
  mi.attack = mutant_jump;
  mi.melee = mutant_melee;
  mi.sight = SP_monster_mutant_sight(sys);
  mi.search = mutant_search;
  mi.idle = mutant_idle;
  mi.checkattack = mutant_checkattack;
  if (!v321) {
    mi.stinky = true;
    mi.blocked = SP_monster_mutant_blocked(sys); // PGM
    mi.setskin = mutant_setskin;
  }

  sys.linkentity(self);

  M_SetAnimation(self, mutant_move_stand, sys);

  mi.scale = MODEL_SCALE;
  if (!v321) {
    mi.combat_style = COMBAT_MELEE;
    mi.can_jump = !(self.spawnflags & SPAWNFLAG_MUTANT_NOJUMPING);
    mi.drop_height = 256;
    mi.jump_height = 68;
  }

  walkmonster_start(self, sys);
}

export function registerMutantSpawns(registry: SpawnRegistry): void {
  registry.register('monster_mutant', SP_monster_mutant);
}

// Callbacks entities hold, named so a save can restore them.
const mutant_jump_takeoff_touch = bound('entities/monsters/mutant:mutant_jump_takeoff_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other) => mutant_jump_touch(e, other, sys));
const SP_monster_mutant_pain = bound('entities/monsters/mutant:SP_monster_mutant_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, _damage, mod) => mutant_pain(s, mod, sys));
const SP_monster_mutant_die = bound('entities/monsters/mutant:SP_monster_mutant_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => mutant_die(s, damage, mod, sys));
const SP_monster_mutant_sight = bound('entities/monsters/mutant:SP_monster_mutant_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => mutant_sight(s, sys));
const SP_monster_mutant_blocked = bound('entities/monsters/mutant:SP_monster_mutant_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => mutant_blocked(s, dist, sys));

saveables('entities/monsters/mutant', { runEnd, mutant_step, mutant_search, mutant_stand, mutant_idle_loop, mutant_idle, mutant_walk, mutant_run, mutant_hit_left, mutant_hit_right, mutant_check_refire, mutant_melee, mutant_jump_takeoff, mutant_check_landing, mutant_jump, mutant_checkattack, mutant_setskin, mutant_dead, mutant_shrink, ai_move_slide_right, ai_move_slide_left, mutant_jump_down_now, mutant_jump_up_now, mutant_jump_wait_land, SP_monster_mutant, mutant_move_stand, mutant_move_idle, mutant_move_walk, mutant_move_start_walk, mutant_move_run, mutant_move_attack, mutant_move_jump, mutant_move_pain1, mutant_move_pain2, mutant_move_pain3, mutant_move_death1_321, mutant_move_death2_321, mutant_move_death1, mutant_move_death2, mutant_move_jump_up, mutant_move_jump_down });

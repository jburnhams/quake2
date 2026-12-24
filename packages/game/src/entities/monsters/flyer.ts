/**
 * The flyer, ported whole from the rerelease m_flyer.cpp: an AI_ALTERNATE_FLY buzzard that hovers
 * around its enemy (ai/flystep.ts), strafes it with its two blasters, slices it in fly-by melee
 * with its thrusters engaged, and bursts into gibs when it dies. The kamikaze variant (EF_ROCKET,
 * mass 100) flies straight at its enemy and explodes. Every move, frame function and random
 * draw is the C's, in the C's order.
 */
import { ServerCommand, TempEntity, type CollisionPlane, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_MELEE } from '../../ai/constants.js';
import { flymonster_start } from '../../ai/monsterStart.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fadd, flength, fnormalized, fscale, fsub, fvectoangles, fAngleVectors } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { Entity, EntityEffects, EntityFlags, MoveType, Solid, type CollisionSurface, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  GIB_HEAD,
  GIB_SKINNED,
  M_AllowSpawn,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  MELEE_DISTANCE,
  MELEE_DISTANCE_321,
  ThrowGibs,
  fire_hit,
  monster_fire_blaster,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_flyer.h: the frames this file names. */
const FRAME = {
  stand01: 13, stand45: 57, attak101: 58, attak106: 63, attak107: 64, attak118: 75, attak119: 76, attak121: 78, attak201: 79, attak217: 95,
  rollr02: 120, rollr06: 124, pain101: 134, pain109: 142, pain201: 143, pain204: 146, pain301: 147, pain304: 150,
} as const;

const MODEL_SCALE = 1;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;
const SPLASH_SPARKS = 1;

/** The sounds, in SP_monster_flyer's order. */
const sound = {
  sight: 'flyer/flysght1.wav',
  idle: 'flyer/flysrch1.wav',
  pain1: 'flyer/flypain1.wav',
  pain2: 'flyer/flypain2.wav',
  slash: 'flyer/flyatck2.wav',
  sproing: 'flyer/flyatck1.wav',
  die: 'flyer/flydeth1.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think?: Think | null): MonsterFrame => ({ ai, dist, think: think ?? null });
const all = (ai: Ai, n: number, dist = 0, think?: Think) => Array.from({ length: n }, () => fr(ai, dist, think));
const zeros = (n: number) => new Array<number>(n).fill(0);
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, f: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (f.length !== lastframe - firstframe + 1) throw new Error(`flyer move ${firstframe}-${lastframe} has ${f.length} frames`);
  return { firstframe, lastframe, frames: f, endfunc };
};

function flyer_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

function flyer_idle(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

function flyer_pop_blades(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sproing, 1, ATTN_NORM, 0);
}

const runEnd: Think = (s, sys) => flyer_run(s, sys);

const flyer_move_stand = move(FRAME.stand01, FRAME.stand45, all(ai_stand, 45), null);
const flyer_move_walk = move(FRAME.stand01, FRAME.stand45, all(ai_walk, 45, 5), null);
const flyer_move_run = move(FRAME.stand01, FRAME.stand45, all(ai_run, 45, 10), null);
export const flyer_move_kamikaze = move(FRAME.rollr02, FRAME.rollr06, all(ai_charge, 5, 40, (s, sys) => flyer_kamikaze_check(s, sys)), (s, sys) => flyer_kamikaze(s, sys));

function flyer_run(self: Entity, sys: EntitySystem): void {
  if (self.mass > 50) M_SetAnimation(self, flyer_move_kamikaze, sys);
  else if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, flyer_move_stand, sys);
  else M_SetAnimation(self, flyer_move_run, sys);
}

function flyer_walk(self: Entity, sys: EntitySystem): void {
  if (self.mass > 50) flyer_run(self, sys);
  else M_SetAnimation(self, flyer_move_walk, sys);
}

function flyer_stand(self: Entity, sys: EntitySystem): void {
  if (self.mass > 50) flyer_run(self, sys);
  else M_SetAnimation(self, flyer_move_stand, sys);
}

// ROGUE - kamikaze stuff
function flyer_kamikaze_explode(self: Entity, sys: EntitySystem): void {
  const commander = self.monsterinfo.commander;
  if (commander && commander.inUse && commander.classname === 'monster_carrier') {
    commander.monsterinfo.monster_slots = (commander.monsterinfo.monster_slots ?? 0) + 1;
  }
  let dir: Vec3 = { x: 0, y: 0, z: 0 };
  if (self.enemy) {
    dir = fsub(self.enemy.origin, self.origin);
    T_Damage(self.enemy as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, dir, self.origin, { x: 0, y: 0, z: 0 },
      50, 50, DamageFlags.RADIUS, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  }
  flyer_die(self, null, null, 0, dir, DamageMod.EXPLOSIVE, sys);
}

function flyer_kamikaze(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, flyer_move_kamikaze, sys);
}

function flyer_kamikaze_check(self: Entity, sys: EntitySystem): void {
  // PMM - this needed because we could have gone away before we get here (blocked code)
  if (!self.inUse) return;
  if (!self.enemy || !self.enemy.inUse) {
    flyer_kamikaze_explode(self, sys);
    return;
  }
  self.angles = { ...self.angles, x: fvectoangles(fsub(self.enemy.origin, self.origin)).x };
  self.goalentity = self.enemy;
  const dist = flength(fsub(self.origin, self.enemy.origin));
  if (dist < 90) flyer_kamikaze_explode(self, sys);
}

const flyer_move_pain3 = move(FRAME.pain301, FRAME.pain304, all(ai_move, 4), runEnd);
const flyer_move_pain2 = move(FRAME.pain201, FRAME.pain204, all(ai_move, 4), runEnd);
const flyer_move_pain1 = move(FRAME.pain101, FRAME.pain109, all(ai_move, 9), runEnd);

function flyer_fire(self: Entity, flash_number: number, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, forward, right, sys);
  const end = { ...enemy.origin, z: Math.fround(enemy.origin.z + enemy.viewheight) };
  const dir = fnormalized(fsub(end, start));
  monster_fire_blaster(self, start, dir, 1, 1000, flash_number, self.frame % 4 ? 0 : EntityEffects.HyperBlaster, sys);
}

const flyer_fireleft: Think = (s, sys) => flyer_fire(s, MZ2.FLYER_BLASTER_1, sys);
const flyer_fireright: Think = (s, sys) => flyer_fire(s, MZ2.FLYER_BLASTER_2, sys);

const guns = { 3: flyer_fireleft, 4: flyer_fireright, 5: flyer_fireleft, 6: flyer_fireright, 7: flyer_fireleft, 8: flyer_fireright, 9: flyer_fireleft, 10: flyer_fireright };
const flyer_move_attack2 = move(FRAME.attak201, FRAME.attak217, ofDists(ai_charge, [0, 0, 0, -10, -10, -10, -10, -10, -10, -10, -10, 0, 0, 0, 0, 0, 0], guns), runEnd);
// PMM circle strafe frames
export const flyer_move_attack3 = move(FRAME.attak201, FRAME.attak217, ofDists(ai_charge, new Array<number>(17).fill(10), guns), runEnd);

function flyer_slash_left(self: Entity, sys: EntitySystem): void {
  const aim = { x: sys.ruleset === 'v321' ? MELEE_DISTANCE_321 : MELEE_DISTANCE, y: self.mins.x, z: 0 };
  if (!fire_hit(self, aim, 5, 0, sys)) self.monsterinfo.melee_debounce_time = timeAfter(sys, 1500);
  sys.sound(self, CHAN_WEAPON, sound.slash, 1, ATTN_NORM, 0);
}

function flyer_slash_right(self: Entity, sys: EntitySystem): void {
  const aim = { x: sys.ruleset === 'v321' ? MELEE_DISTANCE_321 : MELEE_DISTANCE, y: self.maxs.x, z: 0 };
  if (!fire_hit(self, aim, 5, 0, sys)) self.monsterinfo.melee_debounce_time = timeAfter(sys, 1500);
  sys.sound(self, CHAN_WEAPON, sound.slash, 1, ATTN_NORM, 0);
}

const flyer_move_start_melee = move(FRAME.attak101, FRAME.attak106, ofDists(ai_charge, zeros(6), { 0: flyer_pop_blades }), (s, sys) => flyer_loop_melee(s, sys));
const flyer_move_end_melee = move(FRAME.attak119, FRAME.attak121, all(ai_charge, 3), runEnd);
const flyer_move_loop_melee = move(FRAME.attak107, FRAME.attak118, ofDists(ai_charge, zeros(12), { 2: flyer_slash_left, 7: flyer_slash_right }), (s, sys) => flyer_check_melee(s, sys));

function flyer_loop_melee(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, flyer_move_loop_melee, sys);
}

function flyer_set_fly_parameters(self: Entity, melee: boolean): void {
  const mi = self.monsterinfo;
  if (melee) {
    // engage thrusters for a slice
    mi.fly_pinned = false;
    mi.fly_thrusters = true;
    mi.fly_position_time = 0;
    mi.fly_acceleration = 20;
    mi.fly_speed = 210;
    mi.fly_min_distance = 0;
    mi.fly_max_distance = 10;
  } else {
    mi.fly_thrusters = false;
    mi.fly_acceleration = 15;
    mi.fly_speed = 165;
    mi.fly_min_distance = 45;
    mi.fly_max_distance = 200;
  }
}

function flyer_attack(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // m_flyer.c:489-495
    M_SetAnimation(self, flyer_move_attack2, sys);
    return;
  }

  const f = Math.fround;
  if (self.mass > 50) {
    flyer_run(self, sys);
    return;
  }

  const mi = self.monsterinfo;
  const range = range_to(self, self.enemy!);
  if (self.enemy && visible(self, self.enemy, sys) && range <= 225 && sys.rng.frandom() > f(f(range / 225) * f(0.35))) {
    // fly-by slicing!
    mi.attack_state = AttackState.Straight;
    M_SetAnimation(self, flyer_move_start_melee, sys);
    flyer_set_fly_parameters(self, true);
  } else {
    mi.attack_state = AttackState.Straight;
    M_SetAnimation(self, flyer_move_attack2, sys);
  }

  // [Paril-KEX] for alternate fly mode, sometimes we'll pin us down, kind of like a pseudo-stand ground
  if (!mi.fly_pinned && brandom(sys) && self.enemy && visible(self, self.enemy, sys)) {
    mi.fly_pinned = true;
    const t = mi.fly_position_time ?? 0;
    mi.fly_position_time = Math.max(t, Math.round((t + 1.7) * 1000) / 1000); // make sure there's enough time for attack2/3
    if (brandom(sys)) mi.fly_ideal_position = fadd(self.origin, fscale(self.velocity, sys.rng.frandom())); // pin to our current position
    else mi.fly_ideal_position = fadd(mi.fly_ideal_position ?? { x: 0, y: 0, z: 0 }, self.enemy.origin); // make un-relative
  }
  // if we're currently pinned, fly_position_time will unpin us eventually
}

function brandom(sys: EntitySystem): boolean {
  return sys.rng.irandom(2) === 0;
}

function flyer_melee(self: Entity, sys: EntitySystem): void {
  if (self.mass > 50) flyer_run(self, sys);
  else {
    M_SetAnimation(self, flyer_move_start_melee, sys);
    flyer_set_fly_parameters(self, true);
  }
}

function flyer_check_melee(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    // 3.21 m_flyer.c: range() is the origin distance under 80, and the loop goes on 80% of the time
    const enemy = self.enemy!;
    const near = flength(fsub(self.origin, enemy.origin)) < MELEE_DISTANCE_321;
    M_SetAnimation(self, near && sys.rng.frandom() <= 0.8 ? flyer_move_loop_melee : flyer_move_end_melee, sys);
    return;
  }
  if (range_to(self, self.enemy!) <= RANGE_MELEE) {
    if ((self.monsterinfo.melee_debounce_time ?? 0) <= sys.timeSeconds) {
      M_SetAnimation(self, flyer_move_loop_melee, sys);
      return;
    }
  }
  M_SetAnimation(self, flyer_move_end_melee, sys);
  flyer_set_fly_parameters(self, false);
}

function flyer_pain(self: Entity, _other: Entity | null, _kick: number, _damage: number, mod: DamageMod, sys: EntitySystem): void {
  // pmm - kamikaze's don't feel pain
  if (self.mass !== 50) return;
  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 3000);

  const n = sys.rng.irandom(3);
  if (n === 0) sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);
  else if (n === 1) sys.sound(self, CHAN_VOICE, sound.pain2, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  flyer_set_fly_parameters(self, false);

  if (n === 0) M_SetAnimation(self, flyer_move_pain1, sys);
  else if (n === 1) M_SetAnimation(self, flyer_move_pain2, sys);
  else M_SetAnimation(self, flyer_move_pain3, sys);
}

function flyer_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function flyer_die(self: Entity, _inflictor: Entity | null, _attacker: Entity | null, _damage: number, _point: Vec3, _mod: DamageMod, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.die, 1, ATTN_NORM, 0);
  if (sys.ruleset === 'v321') {
    // m_flyer.c:569-573 (BecomeExplosion1 -> g_misc.c:314-322)
    sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, self.origin);
    sys.free(self);
    return;
  }
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, self.origin);
  self.skin = Math.trunc(self.skin / 2);
  ThrowGibs(self, 55, [
    { count: 2, name: 'models/objects/gibs/sm_metal/tris.md2' },
    { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
    { name: 'models/monsters/flyer/gibs/base.md2', type: GIB_SKINNED },
    { count: 2, name: 'models/monsters/flyer/gibs/gun.md2', type: GIB_SKINNED },
    { count: 2, name: 'models/monsters/flyer/gibs/wing.md2', type: GIB_SKINNED },
    { name: 'models/monsters/flyer/gibs/head.md2', type: GIB_SKINNED | GIB_HEAD },
  ], sys);
  self.touch = undefined;
}

// PMM - kamikaze code .. blow up if blocked
function flyer_blocked(self: Entity, _dist: number, sys: EntitySystem): boolean {
  // kamikaze = 100, normal = 50
  if (self.mass === 100) {
    flyer_kamikaze_check(self, sys);
    // if the above didn't blow us up (i.e. I got blocked by the player)
    if (self.inUse) {
      T_Damage(self as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, { x: 0, y: 0, z: 0 }, self.origin,
        { x: 0, y: 0, z: 0 }, 9999, 100, DamageFlags.NONE, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
    }
    return true;
  }
  return false;
}

function kamikaze_touch(ent: Entity, sys: EntitySystem): void {
  const dir = fnormalized(ent.velocity);
  T_Damage(ent as unknown as Damageable, ent as unknown as Damageable, ent as unknown as Damageable, dir, ent.origin, dir, 9999, 100,
    DamageFlags.NONE, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
}

function flyer_touch(ent: Entity, other: Entity | null, endpos: Vec3, sys: EntitySystem): void {
  if (!other) return;
  const mi = ent.monsterinfo;
  if (other.monsterinfo.aiflags & AIFlags.AlternateFly && other.flags & EntityFlags.Fly && (mi.duck_wait_time ?? 0) < sys.timeSeconds) {
    mi.duck_wait_time = timeAfter(sys, 1000);
    mi.fly_thrusters = false;
    const dir = fnormalized(fsub(ent.origin, other.origin));
    ent.velocity = fscale(dir, 500);
    sys.multicast(endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SPLASH, 32, endpos, dir, SPLASH_SPARKS);
  }
}

/** QUAKED monster_flyer (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight */
export function SP_monster_flyer(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  for (const name of Object.values(sound)) sys.soundIndex(name);
  sys.soundIndex('flyer/flyatck3.wav');

  self.model = 'models/monsters/flyer/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  sys.modelIndex('models/monsters/flyer/gibs/base.md2');
  sys.modelIndex('models/monsters/flyer/gibs/wing.md2');
  sys.modelIndex('models/monsters/flyer/gibs/gun.md2');
  sys.modelIndex('models/monsters/flyer/gibs/head.md2');

  self.mins = { x: -16, y: -16, z: -24 };
  // PMM - shortened to 16 from 32 in rerelease
  self.maxs = { x: 16, y: 16, z: sys.ruleset === 'v321' ? 32 : 16 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  self.viewheight = 12;

  const mi = self.monsterinfo;
  mi.engine_sound = sys.soundIndex('flyer/flyidle1.wav');

  self.health = 50 * context.health_multiplier;
  self.mass = 50;

  self.pain = SP_monster_flyer_pain(sys);
  self.die = SP_monster_flyer_die(sys);

  mi.stand = SP_monster_flyer_stand(sys);
  mi.walk = SP_monster_flyer_walk(sys);
  mi.run = SP_monster_flyer_run(sys);
  mi.attack = SP_monster_flyer_attack(sys);
  mi.melee = SP_monster_flyer_melee(sys);
  mi.sight = SP_monster_flyer_sight(sys);
  mi.idle = SP_monster_flyer_idle(sys);
  if (sys.ruleset !== 'v321') mi.blocked = SP_monster_flyer_blocked(sys);
  mi.setskin = flyer_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, flyer_move_stand, sys);
  mi.scale = MODEL_SCALE;

  if (self.effects & EntityEffects.Rocket) {
    // PMM - normal flyer has mass of 50
    self.mass = 100;
    self.yaw_speed = 5;
    self.touch = SP_monster_flyer_touch(sys);
  } else if (sys.ruleset !== 'v321') {
    mi.aiflags |= AIFlags.AlternateFly;
    mi.fly_buzzard = true;
    flyer_set_fly_parameters(self, false);
    self.touch = SP_monster_flyer_touch2(sys);
  }

  // m_flyer.c:581-586 - fix a map bug in jail5.bsp
  if (sys.ruleset === 'v321' && sys.level.mapname?.toLowerCase() === 'jail5' && self.origin.z === -104) {
    self.targetname = self.target;
    self.target = undefined;
  }

  flymonster_start(self, sys);
}

/** PMM - suicide fliers */
export function SP_monster_kamikaze(self: Entity, context: SpawnContext): void {
  if (!M_AllowSpawn(self, context.entities)) {
    context.entities.free(self);
    return;
  }
  self.effects |= EntityEffects.Rocket;
  SP_monster_flyer(self, context);
}

/** A flyer for the carrier to launch (its spawn without the map's keys). */
export function createFlyer(self: Entity, context: EntitySystem): void {
  SP_monster_flyer(self, { entities: context, keyValues: { classname: 'monster_flyer' }, health_multiplier: 1, warn: () => {}, free: (e) => context.free(e) });
}

export function registerFlyerSpawns(registry: SpawnRegistry): void {
  registry.register('monster_flyer', SP_monster_flyer);
  registry.register('monster_kamikaze', SP_monster_kamikaze);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_flyer_pain = bound('entities/monsters/flyer:SP_monster_flyer_pain', (sys: EntitySystem): PainCallback => (s, other, kick, damage, mod) => flyer_pain(s, other, kick, damage, mod, sys));
const SP_monster_flyer_die = bound('entities/monsters/flyer:SP_monster_flyer_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) => flyer_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_monster_flyer_stand = bound('entities/monsters/flyer:SP_monster_flyer_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => flyer_stand(s, sys));
const SP_monster_flyer_walk = bound('entities/monsters/flyer:SP_monster_flyer_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => flyer_walk(s, sys));
const SP_monster_flyer_run = bound('entities/monsters/flyer:SP_monster_flyer_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => flyer_run(s, sys));
const SP_monster_flyer_attack = bound('entities/monsters/flyer:SP_monster_flyer_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => flyer_attack(s, sys));
const SP_monster_flyer_melee = bound('entities/monsters/flyer:SP_monster_flyer_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => flyer_melee(s, sys));
const SP_monster_flyer_sight = bound('entities/monsters/flyer:SP_monster_flyer_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => flyer_sight(s, other, sys));
const SP_monster_flyer_idle = bound('entities/monsters/flyer:SP_monster_flyer_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => flyer_idle(s, sys));
const SP_monster_flyer_blocked = bound('entities/monsters/flyer:SP_monster_flyer_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => flyer_blocked(s, dist, sys));
const SP_monster_flyer_touch = bound('entities/monsters/flyer:SP_monster_flyer_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (s) => kamikaze_touch(s, sys));
const SP_monster_flyer_touch2 = bound('entities/monsters/flyer:SP_monster_flyer_touch2', (sys: EntitySystem): NonNullable<Entity['touch']> => (s, other, _plane, _surf, _touching, trace) => flyer_touch(s, other, trace?.endpos ?? s.origin, sys));

saveables('entities/monsters/flyer', { flyer_pop_blades, runEnd, flyer_fireleft, flyer_fireright, flyer_slash_left, flyer_slash_right, flyer_setskin, SP_monster_flyer, SP_monster_kamikaze, flyer_move_stand, flyer_move_walk, flyer_move_run, flyer_move_kamikaze, flyer_move_pain3, flyer_move_pain2, flyer_move_pain1, flyer_move_attack2, flyer_move_attack3, flyer_move_start_melee, flyer_move_end_melee, flyer_move_loop_melee });

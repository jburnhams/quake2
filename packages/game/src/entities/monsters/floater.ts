/**
 * The floater (technician), ported whole from the rerelease m_float.cpp: an AI_ALTERNATE_FLY
 * monster that closes to its enemy, fires a blaster (straight or circle strafing), and has a claw
 * and a shock in melee. It can start disguised. Every move, frame function and random draw is the
 * C's, in the C's order. 3.21's floater is in floater321.ts.
 */
import { ServerCommand, TempEntity, ZERO_VEC3, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk } from '../../ai/g_ai.js';
import { AIFlags, AttackState } from '../../ai/constants.js';
import { flymonster_start } from '../../ai/monsterStart.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fadd, fAngleVectors, fnormalized, fsub } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { Entity, EntityEffects, MoveType, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { SP_monster_floater321 } from './floater321.js';
import {
  GIB_HEAD,
  GIB_SKINNED,
  M_AllowSpawn,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  MELEE_DISTANCE,
  ThrowGibs,
  fire_hit,
  monster_fire_blaster,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_float.h: the frames this file names. */
const FRAME = {
  actvat01: 0, actvat05: 4, actvat31: 30, attak101: 31, attak114: 44, attak201: 45, attak225: 69, attak301: 70, attak334: 103,
  pain101: 117, pain107: 123, pain201: 124, pain208: 131, stand101: 144, stand152: 195, stand201: 196, stand252: 247,
} as const;

const MODEL_SCALE = 1;
const SPAWNFLAG_FLOATER_DISGUISE = 8;
const SPLASH_SPARKS = 1;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

const sound = {
  attack2: 'floater/fltatck2.wav',
  attack3: 'floater/fltatck3.wav',
  death1: 'floater/fltdeth1.wav',
  idle: 'floater/fltidle1.wav',
  pain1: 'floater/fltpain1.wav',
  pain2: 'floater/fltpain2.wav',
  sight: 'floater/fltsght1.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai | null, dist = 0, think: Think | null = null): MonsterFrame => ({ ai, dist, think });
const all = (ai: Ai | null, n: number, dist = 0, thinks: Record<number, Think> = {}) => Array.from({ length: n }, (_, i) => fr(ai, dist, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, f: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (f.length !== lastframe - firstframe + 1) throw new Error(`floater move ${firstframe}-${lastframe} has ${f.length} frames`);
  return { firstframe, lastframe, frames: f, endfunc };
};

const runEnd: Think = (s, sys) => floater_run(s, sys);

function floater_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

function floater_idle(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

function floater_fire_blaster(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.FLOAT_BLASTER_1]!, forward, right, sys);
  const end = fadd(enemy.origin, { x: 0, y: 0, z: enemy.viewheight });
  const dir = fnormalized(fsub(end, start));
  monster_fire_blaster(self, start, dir, 1, 1000, MZ2.FLOAT_BLASTER_1, self.frame % 4 ? 0 : EntityEffects.HyperBlaster, sys);
}

function floater_wham(self: Entity, sys: EntitySystem): void {
  const aim: Vec3 = { x: MELEE_DISTANCE, y: 0, z: 0 };
  sys.sound(self, CHAN_WEAPON, sound.attack3, 1, ATTN_NORM, 0);
  if (!fire_hit(self, aim, sys.rng.irandomRange(5, 11), -50, sys)) self.monsterinfo.melee_debounce_time = timeAfter(sys, 3000);
}

function floater_zap(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const dir = fsub(enemy.origin, self.origin);
  const { forward, right } = fAngleVectors(self.angles);
  // FIXME use a flash and replace these two lines with the commented one
  const offset: Vec3 = { x: 18.5, y: Math.fround(-0.9), z: 10 };
  const origin = M_ProjectFlashSource(self, offset, forward, right, sys);

  sys.sound(self, CHAN_WEAPON, sound.attack2, 1, ATTN_NORM, 0);

  // FIXME use the flash, Luke
  sys.multicast(origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SPLASH, 32, origin, dir, SPLASH_SPARKS);

  T_Damage(enemy as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, dir, enemy.origin, ZERO_VEC3,
    sys.rng.irandomRange(5, 11), -10, DamageFlags.ENERGY, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
}

const floater_move_stand1 = move(FRAME.stand101, FRAME.stand152, all(ai_stand, 52), null);
const floater_move_stand2 = move(FRAME.stand201, FRAME.stand252, all(ai_stand, 52), null);
const floater_move_pop = move(FRAME.actvat05, FRAME.actvat31, all(null, 27), runEnd);
const floater_move_disguise = move(FRAME.actvat01, FRAME.actvat01, all(ai_stand, 1), null);

function floater_stand(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.current_move === floater_move_disguise) M_SetAnimation(self, floater_move_disguise, sys);
  else if (sys.rng.frandom() <= 0.5) M_SetAnimation(self, floater_move_stand1, sys);
  else M_SetAnimation(self, floater_move_stand2, sys);
}

const blasts = { 3: floater_fire_blaster, 4: floater_fire_blaster, 5: floater_fire_blaster, 6: floater_fire_blaster, 7: floater_fire_blaster, 8: floater_fire_blaster, 9: floater_fire_blaster };
const floater_move_attack1 = move(FRAME.attak101, FRAME.attak114, all(ai_charge, 14, 0, blasts), runEnd);
// PMM - circle strafe frames
const floater_move_attack1a = move(FRAME.attak101, FRAME.attak114, all(ai_charge, 14, 10, blasts), runEnd);
const floater_move_attack2 = move(FRAME.attak201, FRAME.attak225, all(ai_charge, 25, 0, { 11: floater_wham }), runEnd);
const floater_move_attack3 = move(FRAME.attak301, FRAME.attak334, all(ai_charge, 34, 0, { 8: floater_zap }), runEnd);
const floater_move_pain1 = move(FRAME.pain101, FRAME.pain107, all(ai_move, 7), runEnd);
const floater_move_pain2 = move(FRAME.pain201, FRAME.pain208, all(ai_move, 8), runEnd);
const floater_move_walk = move(FRAME.stand101, FRAME.stand152, all(ai_walk, 52, 5), null);
const floater_move_run = move(FRAME.stand101, FRAME.stand152, all(ai_run, 52, 13), null);

function floater_run(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.current_move === floater_move_disguise) M_SetAnimation(self, floater_move_pop, sys);
  else if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, floater_move_stand1, sys);
  else M_SetAnimation(self, floater_move_run, sys);
}

function floater_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, floater_move_walk, sys);
}

function floater_attack(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  if (sys.rng.frandom() > 0.5) {
    mi.attack_state = AttackState.Straight;
    M_SetAnimation(self, floater_move_attack1, sys);
  } else {
    // circle strafe
    if (sys.rng.frandom() <= 0.5) mi.lefty = mi.lefty ? 0 : 1; // switch directions
    mi.attack_state = AttackState.Sliding;
    M_SetAnimation(self, floater_move_attack1a, sys);
  }
}

function floater_melee(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < 0.5) M_SetAnimation(self, floater_move_attack3, sys);
  else M_SetAnimation(self, floater_move_attack2, sys);
}

function floater_pain(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  // no pain anims if poppin'
  if (self.monsterinfo.current_move === floater_move_disguise || self.monsterinfo.current_move === floater_move_pop) return;

  const n = sys.rng.irandom(3);
  sys.sound(self, CHAN_VOICE, n === 0 ? sound.pain1 : sound.pain2, 1, ATTN_NORM, 0);

  self.pain_debounce_time = timeAfter(sys, 3000);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  M_SetAnimation(self, n === 0 ? floater_move_pain1 : floater_move_pain2, sys);
}

function floater_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function floater_die(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.death1, 1, ATTN_NORM, 0);
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, self.origin);
  self.skin = Math.trunc(self.skin / 2);
  ThrowGibs(self, 55, [
    { count: 2, name: 'models/objects/gibs/sm_metal/tris.md2' },
    { count: 3, name: 'models/objects/gibs/sm_meat/tris.md2' },
    { name: 'models/monsters/float/gibs/piece.md2', type: GIB_SKINNED },
    { name: 'models/monsters/float/gibs/gun.md2', type: GIB_SKINNED },
    { name: 'models/monsters/float/gibs/base.md2', type: GIB_SKINNED },
    { name: 'models/monsters/float/gibs/jar.md2', type: GIB_SKINNED | GIB_HEAD },
  ], sys);
}

/** QUAKED monster_floater (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight Disguise */
export function SP_monster_floater(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    SP_monster_floater321(self, context);
    return;
  }
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  for (const name of Object.values(sound)) sys.soundIndex(name);
  sys.soundIndex('floater/fltatck1.wav');

  const mi = self.monsterinfo;
  mi.engine_sound = sys.soundIndex('floater/fltsrch1.wav');

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/float/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  sys.modelIndex('models/monsters/float/gibs/base.md2');
  sys.modelIndex('models/monsters/float/gibs/gun.md2');
  sys.modelIndex('models/monsters/float/gibs/jar.md2');
  sys.modelIndex('models/monsters/float/gibs/piece.md2');

  self.mins = { x: -24, y: -24, z: -24 };
  self.maxs = { x: 24, y: 24, z: 48 };

  self.health = 200 * context.health_multiplier;
  self.gib_health = -80;
  self.mass = 300;

  self.pain = SP_monster_floater_pain(sys);
  self.die = SP_monster_floater_die(sys);

  mi.stand = SP_monster_floater_stand(sys);
  mi.walk = SP_monster_floater_walk(sys);
  mi.run = SP_monster_floater_run(sys);
  mi.attack = SP_monster_floater_attack(sys);
  mi.melee = SP_monster_floater_melee(sys);
  mi.sight = SP_monster_floater_sight(sys);
  mi.idle = SP_monster_floater_idle(sys);
  mi.setskin = floater_setskin;

  sys.linkentity(self);

  if (self.spawnflags & SPAWNFLAG_FLOATER_DISGUISE) M_SetAnimation(self, floater_move_disguise, sys);
  else if (sys.rng.frandom() <= 0.5) M_SetAnimation(self, floater_move_stand1, sys);
  else M_SetAnimation(self, floater_move_stand2, sys);

  mi.scale = MODEL_SCALE;

  mi.aiflags |= AIFlags.AlternateFly;
  mi.fly_thrusters = false;
  mi.fly_acceleration = 10;
  mi.fly_speed = 100;
  // Technician gets in closer because he has two melee attacks
  mi.fly_min_distance = 20;
  mi.fly_max_distance = 200;

  flymonster_start(self, sys);
}

export function registerFloaterSpawns(registry: SpawnRegistry): void {
  registry.register('monster_floater', SP_monster_floater);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_floater_pain = bound('entities/monsters/floater:SP_monster_floater_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, _damage, mod) => floater_pain(s, mod, sys));
const SP_monster_floater_die = bound('entities/monsters/floater:SP_monster_floater_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s) => floater_die(s, sys));
const SP_monster_floater_stand = bound('entities/monsters/floater:SP_monster_floater_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => floater_stand(s, sys));
const SP_monster_floater_walk = bound('entities/monsters/floater:SP_monster_floater_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => floater_walk(s, sys));
const SP_monster_floater_run = bound('entities/monsters/floater:SP_monster_floater_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => floater_run(s, sys));
const SP_monster_floater_attack = bound('entities/monsters/floater:SP_monster_floater_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => floater_attack(s, sys));
const SP_monster_floater_melee = bound('entities/monsters/floater:SP_monster_floater_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => floater_melee(s, sys));
const SP_monster_floater_sight = bound('entities/monsters/floater:SP_monster_floater_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => floater_sight(s, other, sys));
const SP_monster_floater_idle = bound('entities/monsters/floater:SP_monster_floater_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => floater_idle(s, sys));

saveables('entities/monsters/floater', { runEnd, floater_fire_blaster, floater_wham, floater_zap, floater_setskin, SP_monster_floater, floater_move_stand1, floater_move_stand2, floater_move_pop, floater_move_disguise, floater_move_attack1, floater_move_attack1a, floater_move_attack2, floater_move_attack3, floater_move_pain1, floater_move_pain2, floater_move_walk, floater_move_run });

/**
 * The guardian, ported whole from the rerelease m_guardian.cpp: every move, frame function, sound
 * and random draw in the C's order. 3.21 has none.
 */
import { EntityEffects, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, RANGE_NEAR } from '../../ai/constants.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fadd, fAngleVectors, fnormalized, fsub } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { DeadFlag, Entity, MoveType, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { dabeam_update, monster_fire_dabeam } from './attack.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  BossExplode,
  GIB_HEAD,
  GIB_METALLIC,
  MELEE_DISTANCE,
  M_AllowSpawn,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  fire_hit,
  mframes,
  mmove,
  monster_fire_blaster,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const CHAN_WEAPON = 1;
const CHAN_BODY = 4;
const ATTN_NORM = 1;

/** m_guardian.h: the frames this file names. */
const FRAME = {
  death1: 14, death26: 39, atk1_out1: 40, atk1_out3: 42, atk2_out1: 43, atk2_out7: 49, pain1_1: 62, pain1_8: 69, idle1: 70, idle52: 121,
  atk1_in1: 122, atk1_in3: 124, kick_in1: 125, kick_in13: 137, walk1: 138, walk19: 156, atk1_spin1: 162, atk1_spin5: 166,
  atk1_spin12: 173, atk1_spin15: 176, atk2_fire1: 177, atk2_fire4: 180, atk2_in1: 203, atk2_in12: 214,
} as const;

/** The sounds, in SP_monster_guardian's order. */
const sound = {
  step: 'zortemp/step.wav',
  charge: 'weapons/hyprbu1a.wav',
  spin_loop: 'weapons/hyprbl1a.wav',
  laser: 'weapons/laser2.wav',
};

const gibs = [1, 2, 3, 4, 5, 6, 7].map((n) => `models/monsters/guardian/gib${n}.md2`);

const guardian_move_stand = mmove(FRAME.idle1, FRAME.idle52, mframes(ai_stand, 0, {}, 52), null);

function guardian_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guardian_move_stand, sys);
}

function guardian_footstep(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, sound.step, 1, ATTN_NORM, 0);
}

const steps = { 7: guardian_footstep, 17: guardian_footstep };
const guardian_move_walk = mmove(FRAME.walk1, FRAME.walk19, mframes(ai_walk, 8, steps, 19), null);
const guardian_move_run = mmove(FRAME.walk1, FRAME.walk19, mframes(ai_run, 8, steps, 19), null);

function guardian_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guardian_move_walk, sys);
}

function guardian_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? guardian_move_stand : guardian_move_run, sys);
}

const guardian_move_pain1 = mmove(FRAME.pain1_1, FRAME.pain1_8, mframes(ai_move, 0, {}, 8), guardian_run);

function guardian_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (mod !== DamageMod.CHAINFIST && damage <= 10) return;

  if (sys.timeSeconds < self.pain_debounce_time) return;

  if (mod !== DamageMod.CHAINFIST && damage <= 75 && sys.rng.frandom() > Math.fround(0.2)) return;

  // don't go into pain while attacking
  if (self.frame >= FRAME.atk1_spin1 && self.frame <= FRAME.atk1_spin15) return;
  if (self.frame >= FRAME.atk2_fire1 && self.frame <= FRAME.atk2_fire4) return;
  if (self.frame >= FRAME.kick_in1 && self.frame <= FRAME.kick_in13) return;

  self.pain_debounce_time = timeAfter(sys, 3000);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  M_SetAnimation(self, guardian_move_pain1, sys);
  self.monsterinfo.weapon_sound = 0;
}

const guardian_atk1_out = mmove(FRAME.atk1_out1, FRAME.atk1_out3, mframes(ai_charge, 0, {}, 3), guardian_run);

function guardian_atk1_finish(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guardian_atk1_out, sys);
  self.monsterinfo.weapon_sound = 0;
}

function guardian_atk1_charge(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.weapon_sound = sys.soundIndex(sound.spin_loop);
  sys.sound(self, CHAN_WEAPON, sound.charge, 1, ATTN_NORM, 0);
}

function guardian_fire_blaster(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const enemy = self.enemy;
  if (!enemy) return;
  const id = MZ2.GUARDIAN_BLASTER;

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[id]!, forward, right, sys);
  const jitter = (v: number) => f(v + f(sys.rng.crandomOpen() * 5));
  const x = jitter(enemy.origin.x);
  const y = jitter(enemy.origin.y);
  const z = jitter(f(enemy.origin.z + enemy.viewheight));
  const dir = fnormalized(fsub({ x, y, z }, start));

  monster_fire_blaster(self, start, dir, 2, 1000, id, self.frame % 4 ? 0 : EntityEffects.HyperBlaster, sys);

  if (self.enemy && self.enemy.health > 0 && self.frame === FRAME.atk1_spin12 && self.timestamp > sys.timeSeconds && visible(self, self.enemy, sys)) {
    self.monsterinfo.nextframe = FRAME.atk1_spin5;
  }
}

const guardian_move_atk1_spin = mmove(
  FRAME.atk1_spin1,
  FRAME.atk1_spin15,
  mframes(ai_charge, 0, { 0: guardian_atk1_charge, ...Object.fromEntries([4, 5, 6, 7, 8, 9, 10, 11].map((i) => [i, guardian_fire_blaster])) }, 15),
  guardian_atk1_finish,
);

function guardian_atk1(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guardian_move_atk1_spin, sys);
  self.timestamp = timeAfter(sys, 650 + sys.rng.randomTime(1500));
}

const guardian_move_atk1_in = mmove(FRAME.atk1_in1, FRAME.atk1_in3, mframes(ai_charge, 0, {}, 3), guardian_atk1);

const guardian_move_atk2_out = mmove(FRAME.atk2_out1, FRAME.atk2_out7, mframes(ai_charge, 0, { 4: guardian_footstep }, 7), guardian_run);

function guardian_atk2_out(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guardian_move_atk2_out, sys);
}

const laser_positions: Vec3[] = [
  { x: 125, y: -70, z: 60 },
  { x: 112, y: -62, z: 60 },
];

function guardian_fire_update(laser: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const self = laser.owner;
  if (!self || !self.enemy) return;

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, laser_positions[1 - (self.frame & 1)]!, forward, right, sys);
  const base = fadd(self.enemy.origin, self.enemy.mins);
  const x = f(base.x + f(sys.rng.frandom() * self.enemy.size.x));
  const y = f(base.y + f(sys.rng.frandom() * self.enemy.size.y));
  const z = f(base.z + f(sys.rng.frandom() * self.enemy.size.z));

  laser.origin = start;
  laser.movedir = fnormalized(fsub({ x, y, z }, start));
  sys.linkentity(laser);
  dabeam_update(laser, false, sys);
}

function guardian_laser_fire(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.laser, 1, ATTN_NORM, 0);
  monster_fire_dabeam(self, 25, (self.frame & 1) !== 0, guardian_fire_update, sys);
}

const guardian_move_atk2_fire = mmove(
  FRAME.atk2_fire1,
  FRAME.atk2_fire4,
  mframes(ai_charge, 0, { 0: guardian_laser_fire, 1: guardian_laser_fire, 2: guardian_laser_fire, 3: guardian_laser_fire }, 4),
  guardian_atk2_out,
);

function guardian_atk2(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guardian_move_atk2_fire, sys);
}

const guardian_move_atk2_in = mmove(
  FRAME.atk2_in1,
  FRAME.atk2_in12,
  mframes(ai_charge, 0, { 0: guardian_footstep, 3: guardian_footstep, 7: guardian_footstep }, 12),
  guardian_atk2,
);

function guardian_kick(self: Entity, sys: EntitySystem): void {
  if (!fire_hit(self, { x: MELEE_DISTANCE, y: 0, z: -80 }, 85, 700, sys)) self.monsterinfo.melee_debounce_time = timeAfter(sys, 1000);
}

const guardian_move_kick = mmove(
  FRAME.kick_in1,
  FRAME.kick_in13,
  mframes(ai_charge, 0, { 1: guardian_footstep, 5: guardian_kick, 10: guardian_footstep }, 13),
  guardian_run,
);

function guardian_attack(self: Entity, sys: EntitySystem): void {
  if (!self.enemy || !self.enemy.inUse) return;

  const r = range_to(self, self.enemy);

  if (r > RANGE_NEAR) M_SetAnimation(self, guardian_move_atk2_in, sys);
  else if ((self.monsterinfo.melee_debounce_time ?? 0) < sys.timeSeconds && r < 120) M_SetAnimation(self, guardian_move_kick, sys);
  else M_SetAnimation(self, guardian_move_atk1_in, sys);
}

function guardian_explode(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const base = fadd(self.origin, self.mins);
  // a braced list: x, y and z draw in that order
  const x = f(sys.rng.frandom() * self.size.x);
  const y = f(sys.rng.frandom() * self.size.y);
  const z = f(sys.rng.frandom() * self.size.z);
  sys.multicast(self.origin, MulticastType.All, ServerCommand.temp_entity, TempEntity.EXPLOSION1_BIG, fadd(base, { x, y, z }));
}

function guardian_dead(self: Entity, sys: EntitySystem): void {
  for (let i = 0; i < 3; i++) guardian_explode(self, sys);

  ThrowGibs(
    self,
    125,
    [
      { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
      { count: 4, name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
      ...gibs.slice(0, 6).map((name) => ({ count: 2, name, type: GIB_METALLIC })),
      { name: gibs[6]!, type: GIB_METALLIC | GIB_HEAD },
    ],
    sys,
  );
}

const guardian_move_death = mmove(FRAME.death1, FRAME.death26, mframes(ai_move, 0, { 0: BossExplode }, 26), guardian_dead);

function guardian_die(self: Entity, sys: EntitySystem): void {
  // regular death
  self.monsterinfo.weapon_sound = 0;
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  M_SetAnimation(self, guardian_move_death, sys);
}

/** QUAKED monster_guardian (1 .5 0) (-96 -96 -66) (96 96 62) Ambush Trigger_Spawn Sight */
export function SP_monster_guardian(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_guardian';
  for (const name of Object.values(sound)) sys.soundIndex(name);
  for (const gib of gibs) sys.modelIndex(gib);

  self.model = 'models/monsters/guardian/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -96, y: -96, z: -66 };
  self.maxs = { x: 96, y: 96, z: 62 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  self.health = Math.trunc(Math.fround(2500 * context.health_multiplier));
  self.max_health = self.health;
  self.gib_health = -200;

  const mi = self.monsterinfo;
  mi.scale = 1;

  self.mass = 850;

  self.pain = SP_monster_guardian_pain(sys);
  self.die = SP_monster_guardian_die(sys);
  mi.stand = SP_monster_guardian_stand(sys);
  mi.walk = SP_monster_guardian_walk(sys);
  mi.run = SP_monster_guardian_run(sys);
  mi.attack = SP_monster_guardian_attack(sys);

  sys.linkentity(self);

  M_SetAnimation(self, guardian_move_stand, sys);

  walkmonster_start(self, sys);
}

export function registerGuardianSpawns(registry: SpawnRegistry): void {
  registry.register('monster_guardian', SP_monster_guardian);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_guardian_pain = bound('entities/monsters/guardian:SP_monster_guardian_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => guardian_pain(s, damage, mod, sys));
const SP_monster_guardian_die = bound('entities/monsters/guardian:SP_monster_guardian_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s) => guardian_die(s, sys));
const SP_monster_guardian_stand = bound('entities/monsters/guardian:SP_monster_guardian_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => guardian_stand(s, sys));
const SP_monster_guardian_walk = bound('entities/monsters/guardian:SP_monster_guardian_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => guardian_walk(s, sys));
const SP_monster_guardian_run = bound('entities/monsters/guardian:SP_monster_guardian_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => guardian_run(s, sys));
const SP_monster_guardian_attack = bound('entities/monsters/guardian:SP_monster_guardian_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => guardian_attack(s, sys));

saveables('entities/monsters/guardian', { guardian_footstep, guardian_run, guardian_atk1_finish, guardian_atk1_charge, guardian_fire_blaster, guardian_atk1, guardian_atk2_out, guardian_fire_update, guardian_laser_fire, guardian_atk2, guardian_kick, guardian_dead, SP_monster_guardian, guardian_move_stand, guardian_move_walk, guardian_move_run, guardian_move_pain1, guardian_atk1_out, guardian_move_atk1_spin, guardian_move_atk1_in, guardian_move_atk2_out, guardian_move_atk2_fire, guardian_move_atk2_in, guardian_move_kick, guardian_move_death });

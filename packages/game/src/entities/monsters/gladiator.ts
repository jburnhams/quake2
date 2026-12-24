/**
 * The gladiator and the Phalanx gladiator (monster_gladb), ported whole from the rerelease
 * m_gladiator.cpp: every move, frame function, sound and random draw in the C's order.
 * 3.21's gladiator is in gladiator321.ts.
 */
import type { Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { blocked_checkplat } from '../../ai/rogue.js';
import type { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, flength, fnormalized, fsub } from '../../fvec.js';
import { ItemId } from '../../items/itemlist.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { fire_plasma } from '../xatrix.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { SP_monster_gladiator321 } from './gladiator321.js';
import {
  GIB_HEAD,
  GIB_SKINNED,
  GIB_UPRIGHT,
  MELEE_DISTANCE,
  M_AllowSpawn,
  M_CheckClearShot,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  brandom,
  fire_hit,
  mframes,
  mmove,
  monster_dead,
  monster_fire_railgun,
  monster_footstep,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

/** m_gladiator.h: the frames this file names. */
const FRAME = {
  stand1: 0, stand7: 6, walk1: 7, walk16: 22, run1: 23, run6: 28, melee3: 31, melee16: 44, attack1: 46, attack3: 48, attack9: 54,
  pain2: 56, pain5: 59, death2: 62, death22: 82, painup2: 84, painup6: 88,
} as const;

const RAIL = MZ2.GLADIATOR_RAILGUN_1;

function gladiator_idle(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, 'gladiator/gldidle1.wav', 1, ATTN_IDLE, 0);
}

function gladiator_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, 'gladiator/sight.wav', 1, ATTN_NORM, 0);
}

function gladiator_search(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, 'gladiator/gldsrch1.wav', 1, ATTN_NORM, 0);
}

function gladiator_cleaver_swing(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, 'gladiator/melee1.wav', 1, ATTN_NORM, 0);
}

const gladiator_move_stand = mmove(FRAME.stand1, FRAME.stand7, mframes(ai_stand, 0, {}, 7), null);

function gladiator_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gladiator_move_stand, sys);
}

const gladiator_move_walk = mmove(
  FRAME.walk1,
  FRAME.walk16,
  mframes(ai_walk, [15, 7, 6, 5, 2, 0, 2, 8, 12, 8, 5, 5, 2, 2, 1, 8], { 4: monster_footstep, 12: monster_footstep }),
  null,
);

function gladiator_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gladiator_move_walk, sys);
}

const gladiator_move_run = mmove(
  FRAME.run1,
  FRAME.run6,
  mframes(ai_run, [23, 14, 14, 21, 12, 13], { 2: monster_footstep, 5: monster_footstep }),
  null,
);

function gladiator_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? gladiator_move_stand : gladiator_move_run, sys);
}

function GladiatorMelee(self: Entity, sys: EntitySystem): void {
  const aim: Vec3 = { x: MELEE_DISTANCE, y: self.mins.x, z: -4 };
  if (fire_hit(self, aim, 20 + sys.rng.irandom(5), 300, sys)) {
    sys.sound(self, CHAN_AUTO, 'gladiator/melee2.wav', 1, ATTN_NORM, 0);
  } else {
    sys.sound(self, CHAN_AUTO, 'gladiator/melee3.wav', 1, ATTN_NORM, 0);
    self.monsterinfo.melee_debounce_time = timeAfter(sys, 1500);
  }
}

const gladiator_move_attack_melee = mmove(
  FRAME.melee3,
  FRAME.melee16,
  mframes(ai_charge, 0, { 2: gladiator_cleaver_swing, 4: GladiatorMelee, 8: gladiator_cleaver_swing, 11: GladiatorMelee }, 14),
  gladiator_run,
);

function gladiator_melee(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gladiator_move_attack_melee, sys);
}

/** Where the arm's gun fires from, and the direction to where it was aimed. */
function aimShot(self: Entity, sys: EntitySystem): { start: Vec3; dir: Vec3 } {
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[RAIL], forward, right, sys);
  return { start, dir: fnormalized(fsub(self.pos1, start)) };
}

/** save for aiming the shot */
function saveAim(self: Entity): void {
  const enemy = self.enemy!;
  self.pos1 = { x: enemy.origin.x, y: enemy.origin.y, z: Math.fround(enemy.origin.z + enemy.viewheight) };
}

function GladiatorGun(self: Entity, sys: EntitySystem): void {
  const { start, dir } = aimShot(self, sys);
  monster_fire_railgun(self, start, dir, 50, 100, RAIL, sys);
}

const gladiator_move_attack_gun = mmove(
  FRAME.attack1,
  FRAME.attack9,
  mframes(ai_charge, 0, { 3: GladiatorGun, 7: monster_footstep }, 9),
  gladiator_run,
);

function gladbGun(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  const { start, dir } = aimShot(self, sys);
  const followUp = self.frame > FRAME.attack3;
  const damage = followUp ? 17 : 35;
  const radiusDamage = followUp ? 22 : 45;
  fire_plasma(self, start, dir, damage, 725, radiusDamage, radiusDamage, sys);
  saveAim(self);
}

function gladbGun_check(self: Entity, sys: EntitySystem): void {
  if (sys.skill === 3) gladbGun(self, sys);
}

const gladb_move_attack_gun = mmove(
  FRAME.attack1,
  FRAME.attack9,
  mframes(ai_charge, 0, { 2: gladbGun, 5: gladbGun, 8: gladbGun_check }, 9),
  gladiator_run,
);

function gladiator_attack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;

  // a small safe zone
  const range = flength(fsub(self.origin, enemy.origin));
  if (range <= MELEE_DISTANCE + 32 && (self.monsterinfo.melee_debounce_time ?? 0) <= sys.timeSeconds) return;
  if (!M_CheckClearShot(self, monster_flash_offset[RAIL], sys)) return;

  // charge up the railgun
  saveAim(self);
  if (self.style === 1) {
    sys.sound(self, CHAN_WEAPON, 'weapons/plasshot.wav', 1, ATTN_NORM, 0);
    M_SetAnimation(self, gladb_move_attack_gun, sys);
  } else {
    sys.sound(self, CHAN_WEAPON, 'gladiator/railgun.wav', 1, ATTN_NORM, 0);
    M_SetAnimation(self, gladiator_move_attack_gun, sys);
  }
}

const gladiator_move_pain = mmove(FRAME.pain2, FRAME.pain5, mframes(ai_move, 0, {}, 4), gladiator_run);
const gladiator_move_pain_air = mmove(FRAME.painup2, FRAME.painup6, mframes(ai_move, 0, {}, 5), gladiator_run);

function gladiator_pain(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) {
    if (self.velocity.z > 100 && self.monsterinfo.current_move === gladiator_move_pain) {
      M_SetAnimation(self, gladiator_move_pain_air, sys);
    }
    return;
  }

  self.pain_debounce_time = timeAfter(sys, 3000);

  sys.sound(self, CHAN_VOICE, sys.rng.frandom() < 0.5 ? 'gladiator/pain.wav' : 'gladiator/gldpain2.wav', 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  M_SetAnimation(self, self.velocity.z > 100 ? gladiator_move_pain_air : gladiator_move_pain, sys);
}

function gladiator_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin |= 1;
  else self.skin &= ~1;
}

function gladiator_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  monster_dead(self, sys);
}

function gladiator_shrink(self: Entity, sys: EntitySystem): void {
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const gladiator_move_death = mmove(
  FRAME.death2,
  FRAME.death22,
  mframes(ai_move, 0, { 2: gladiator_shrink, 3: monster_footstep }, 21),
  gladiator_dead,
);

function gladiator_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    self.skin = Math.trunc(self.skin / 2);
    const gib = (name: string, type: number) => ({ name: `models/monsters/gladiatr/gibs/${name}.md2`, type });
    ThrowGibs(
      self,
      damage,
      [
        { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
        { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { count: 2, ...gib('thigh', GIB_SKINNED) },
        gib('larm', GIB_SKINNED | GIB_UPRIGHT),
        gib('rarm', GIB_SKINNED | GIB_UPRIGHT),
        gib('chest', GIB_SKINNED),
        gib('head', GIB_SKINNED | GIB_HEAD),
      ],
      sys,
    );
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_BODY, 'gladiator/glddeth2.wav', 1, ATTN_NORM, 0);
  if (brandom(sys)) sys.sound(self, CHAN_VOICE, 'gladiator/death.wav', 1, ATTN_NORM, 0);

  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  M_SetAnimation(self, gladiator_move_death, sys);
}

export function SP_monster_gladiator(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    SP_monster_gladiator321(self, context);
    return;
  }
  const isGladb = self.classname === 'monster_gladb';
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }
  self.classname = isGladb ? 'monster_gladb' : 'monster_gladiator';

  for (const name of ['pain', 'gldpain2', 'glddeth2', 'death', 'melee1', 'melee2', 'melee3', 'gldidle1', 'gldsrch1', 'sight']) {
    sys.soundIndex(`gladiator/${name}.wav`);
  }

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/gladiatr/tris.md2';
  sys.setModel(self, self.model);
  for (const gib of ['chest', 'head', 'larm', 'rarm', 'thigh']) sys.modelIndex(`models/monsters/gladiatr/gibs/${gib}.md2`);

  const mi = self.monsterinfo;
  if (isGladb) {
    sys.soundIndex('weapons/plasshot.wav');
    self.health = Math.trunc(Math.fround(250 * context.health_multiplier));
    self.mass = 350;
    if (!('power_armor_type' in context.keyValues)) mi.power_armor_type = ItemId.IT_ITEM_POWER_SHIELD;
    if (!('power_armor_power' in context.keyValues)) mi.power_armor_power = 250;
    self.skin = 2;
    self.style = 1;
    mi.weapon_sound = sys.soundIndex('weapons/phaloop.wav');
  } else {
    sys.soundIndex('gladiator/railgun.wav');
    self.health = Math.trunc(Math.fround(400 * context.health_multiplier));
    self.mass = 400;
    mi.weapon_sound = sys.soundIndex('weapons/rg_hum.wav');
  }
  self.max_health = self.health;
  self.takedamage = true;
  self.gib_health = -175;

  self.mins = { x: -32, y: -32, z: -24 };
  self.maxs = { x: 32, y: 32, z: 42 };

  self.pain = SP_monster_gladiator_pain(sys);
  self.die = SP_monster_gladiator_die(sys);

  mi.stand = SP_monster_gladiator_stand(sys);
  mi.walk = SP_monster_gladiator_walk(sys);
  mi.run = SP_monster_gladiator_run(sys);
  mi.dodge = undefined;
  mi.attack = SP_monster_gladiator_attack(sys);
  mi.melee = SP_monster_gladiator_melee(sys);
  mi.sight = SP_monster_gladiator_sight(sys);
  mi.idle = SP_monster_gladiator_idle(sys);
  mi.search = SP_monster_gladiator_search(sys);
  mi.blocked = SP_monster_gladiator_blocked(sys);
  mi.setskin = gladiator_setskin;

  sys.linkentity(self);
  M_SetAnimation(self, gladiator_move_stand, sys);
  mi.scale = 1;

  walkmonster_start(self, sys);
}

export function registerGladiatorSpawns(registry: SpawnRegistry): void {
  registry.register('monster_gladiator', SP_monster_gladiator);
  registry.register('monster_gladb', SP_monster_gladiator);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_gladiator_pain = bound('entities/monsters/gladiator:SP_monster_gladiator_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, _damage, mod) => gladiator_pain(s, mod, sys));
const SP_monster_gladiator_die = bound('entities/monsters/gladiator:SP_monster_gladiator_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => gladiator_die(s, damage, mod, sys));
const SP_monster_gladiator_stand = bound('entities/monsters/gladiator:SP_monster_gladiator_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => gladiator_stand(s, sys));
const SP_monster_gladiator_walk = bound('entities/monsters/gladiator:SP_monster_gladiator_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => gladiator_walk(s, sys));
const SP_monster_gladiator_run = bound('entities/monsters/gladiator:SP_monster_gladiator_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => gladiator_run(s, sys));
const SP_monster_gladiator_attack = bound('entities/monsters/gladiator:SP_monster_gladiator_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => gladiator_attack(s, sys));
const SP_monster_gladiator_melee = bound('entities/monsters/gladiator:SP_monster_gladiator_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => gladiator_melee(s, sys));
const SP_monster_gladiator_sight = bound('entities/monsters/gladiator:SP_monster_gladiator_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => gladiator_sight(s, sys));
const SP_monster_gladiator_idle = bound('entities/monsters/gladiator:SP_monster_gladiator_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => gladiator_idle(s, sys));
const SP_monster_gladiator_search = bound('entities/monsters/gladiator:SP_monster_gladiator_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (s) => gladiator_search(s, sys));
const SP_monster_gladiator_blocked = bound('entities/monsters/gladiator:SP_monster_gladiator_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => blocked_checkplat(sys, s, dist));

saveables('entities/monsters/gladiator', { gladiator_cleaver_swing, gladiator_run, GladiatorMelee, GladiatorGun, gladbGun, gladbGun_check, gladiator_setskin, gladiator_dead, gladiator_shrink, SP_monster_gladiator, gladiator_move_stand, gladiator_move_walk, gladiator_move_run, gladiator_move_attack_melee, gladiator_move_attack_gun, gladb_move_attack_gun, gladiator_move_pain, gladiator_move_pain_air, gladiator_move_death });

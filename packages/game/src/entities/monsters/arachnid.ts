/**
 * The arachnid, ported whole from the rerelease m_arachnid.cpp: every move, frame function, sound
 * and random draw in the C's order. 3.21 has none.
 */
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import type { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, fnormalized, fsub } from '../../fvec.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  GIB_HEAD,
  MELEE_DISTANCE,
  M_AllowSpawn,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  fire_hit,
  mframes,
  mmove,
  monster_fire_railgun,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

/** m_arachnid.h: the frames this file names. */
const FRAME = {
  rails1: 0, rails4: 3, rails8: 7, rails11: 10, death1: 11, death20: 30, melee_atk1: 31, melee_atk12: 42, pain11: 43, pain15: 47,
  idle1: 48, idle13: 60, walk1: 61, walk10: 70, pain21: 77, pain26: 82, rails_up1: 115, rails_up7: 121, rails_up11: 125, rails_up16: 130,
} as const;

/** The sounds, in SP_monster_arachnid's order. */
const sound = {
  step: 'insane/insane11.wav',
  charge: 'gladiator/railgun.wav',
  melee: 'gladiator/melee3.wav',
  melee_hit: 'gladiator/melee2.wav',
  pain: 'arachnid/pain.wav',
  death: 'arachnid/death.wav',
  sight: 'arachnid/sight.wav',
};

function arachnid_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

const arachnid_move_stand = mmove(FRAME.idle1, FRAME.idle13, mframes(ai_stand, 0, {}, 13), null);

function arachnid_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, arachnid_move_stand, sys);
}

function arachnid_footstep(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, sound.step, 0.5, ATTN_IDLE, 0);
}

const steps = { 0: arachnid_footstep, 5: arachnid_footstep };
const arachnid_move_walk = mmove(FRAME.walk1, FRAME.walk10, mframes(ai_walk, 8, steps, 10), null);
const arachnid_move_run = mmove(FRAME.walk1, FRAME.walk10, mframes(ai_run, 8, steps, 10), null);

function arachnid_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, arachnid_move_walk, sys);
}

function arachnid_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? arachnid_move_stand : arachnid_move_run, sys);
}

const arachnid_move_pain1 = mmove(FRAME.pain11, FRAME.pain15, mframes(ai_move, 0, {}, 5), arachnid_run);
const arachnid_move_pain2 = mmove(FRAME.pain21, FRAME.pain26, mframes(ai_move, 0, {}, 6), arachnid_run);

function arachnid_pain(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 3000);
  sys.sound(self, CHAN_VOICE, sound.pain, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  M_SetAnimation(self, sys.rng.frandom() < 0.5 ? arachnid_move_pain1 : arachnid_move_pain2, sys);
}

function arachnid_charge_rail(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  sys.sound(self, CHAN_WEAPON, sound.charge, 1, ATTN_NORM, 0);
  self.pos1 = { x: enemy.origin.x, y: enemy.origin.y, z: Math.fround(enemy.origin.z + enemy.viewheight) };
}

function arachnid_rail(self: Entity, sys: EntitySystem): void {
  const id =
    self.frame === FRAME.rails8 ? MZ2.ARACHNID_RAIL2
    : self.frame === FRAME.rails_up7 ? MZ2.ARACHNID_RAIL_UP1
    : self.frame === FRAME.rails_up11 ? MZ2.ARACHNID_RAIL_UP2
    : MZ2.ARACHNID_RAIL1;

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[id]!, forward, right, sys);

  // calc direction to where we targeted
  const dir = fnormalized(fsub(self.pos1, start));

  monster_fire_railgun(self, start, dir, 35, 100, id, sys);
}

const arachnid_attack1 = mmove(
  FRAME.rails1,
  FRAME.rails11,
  mframes(ai_charge, 0, { 0: arachnid_charge_rail, 3: arachnid_rail, 4: arachnid_charge_rail, 7: arachnid_rail }, 11),
  arachnid_run,
);

const arachnid_attack_up1 = mmove(
  FRAME.rails_up1,
  FRAME.rails_up16,
  mframes(ai_charge, 0, { 3: arachnid_charge_rail, 6: arachnid_rail, 7: arachnid_charge_rail, 10: arachnid_rail }, 16),
  arachnid_run,
);

function arachnid_melee_charge(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.melee, 1, ATTN_NORM, 0);
}

function arachnid_melee_hit(self: Entity, sys: EntitySystem): void {
  if (!fire_hit(self, { x: MELEE_DISTANCE, y: 0, z: 0 }, 15, 50, sys)) self.monsterinfo.melee_debounce_time = timeAfter(sys, 1000);
}

const arachnid_melee = mmove(
  FRAME.melee_atk1,
  FRAME.melee_atk12,
  mframes(ai_charge, 0, { 3: arachnid_melee_charge, 5: arachnid_melee_hit, 8: arachnid_melee_charge, 10: arachnid_melee_hit }, 12),
  arachnid_run,
);

function arachnid_attack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  if ((self.monsterinfo.melee_debounce_time ?? 0) < sys.timeSeconds && range_to(self, enemy) < MELEE_DISTANCE) {
    M_SetAnimation(self, arachnid_melee, sys);
  } else if (Math.fround(enemy.origin.z - self.origin.z) > 150) {
    M_SetAnimation(self, arachnid_attack_up1, sys);
  } else {
    M_SetAnimation(self, arachnid_attack1, sys);
  }
}

function arachnid_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  self.nextthink = 0;
  sys.linkentity(self);
}

const arachnid_move_death = mmove(
  FRAME.death1,
  FRAME.death20,
  mframes(ai_move, [0, -1.23, -1.23, -1.23, -1.23, -1.64, -1.64, -2.45, -8.63, -4, -4.5, -6.8, -8, -5.4, -3.4, -1.9, 0, 0, 0, 0].map(Math.fround)),
  arachnid_dead,
);

function arachnid_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    ThrowGibs(
      self,
      damage,
      [
        { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
        { count: 4, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { name: 'models/objects/gibs/head2/tris.md2', type: GIB_HEAD },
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

  M_SetAnimation(self, arachnid_move_death, sys);
}

/** QUAKED monster_arachnid (1 .5 0) (-48 -48 -20) (48 48 48) Ambush Trigger_Spawn Sight */
export function SP_monster_arachnid(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_arachnid';
  for (const name of Object.values(sound)) sys.soundIndex(name);

  self.model = 'models/monsters/arachnid/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -48, y: -48, z: -20 };
  self.maxs = { x: 48, y: 48, z: 48 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  self.health = Math.trunc(Math.fround(1000 * context.health_multiplier));
  self.max_health = self.health;
  self.gib_health = -200;

  const mi = self.monsterinfo;
  mi.scale = 1;

  self.mass = 450;

  self.pain = SP_monster_arachnid_pain(sys);
  self.die = SP_monster_arachnid_die(sys);
  mi.stand = SP_monster_arachnid_stand(sys);
  mi.walk = SP_monster_arachnid_walk(sys);
  mi.run = SP_monster_arachnid_run(sys);
  mi.attack = SP_monster_arachnid_attack(sys);
  mi.sight = SP_monster_arachnid_sight(sys);

  sys.linkentity(self);

  M_SetAnimation(self, arachnid_move_stand, sys);

  walkmonster_start(self, sys);
}

export function registerArachnidSpawns(registry: SpawnRegistry): void {
  registry.register('monster_arachnid', SP_monster_arachnid);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_arachnid_pain = bound('entities/monsters/arachnid:SP_monster_arachnid_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, _damage, mod) => arachnid_pain(s, mod, sys));
const SP_monster_arachnid_die = bound('entities/monsters/arachnid:SP_monster_arachnid_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => arachnid_die(s, damage, mod, sys));
const SP_monster_arachnid_stand = bound('entities/monsters/arachnid:SP_monster_arachnid_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => arachnid_stand(s, sys));
const SP_monster_arachnid_walk = bound('entities/monsters/arachnid:SP_monster_arachnid_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => arachnid_walk(s, sys));
const SP_monster_arachnid_run = bound('entities/monsters/arachnid:SP_monster_arachnid_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => arachnid_run(s, sys));
const SP_monster_arachnid_attack = bound('entities/monsters/arachnid:SP_monster_arachnid_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => arachnid_attack(s, sys));
const SP_monster_arachnid_sight = bound('entities/monsters/arachnid:SP_monster_arachnid_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => arachnid_sight(s, sys));

saveables('entities/monsters/arachnid', { arachnid_footstep, arachnid_run, arachnid_charge_rail, arachnid_rail, arachnid_melee_charge, arachnid_melee_hit, arachnid_dead, SP_monster_arachnid, arachnid_move_stand, arachnid_move_walk, arachnid_move_run, arachnid_move_pain1, arachnid_move_pain2, arachnid_attack1, arachnid_attack_up1, arachnid_melee, arachnid_move_death });

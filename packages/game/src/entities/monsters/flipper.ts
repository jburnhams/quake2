/**
 * The barracuda (monster_flipper), ported whole from the rerelease m_flipper.cpp: every move,
 * frame function, sound and random draw in the C's order. 3.21's is in flipper321.ts.
 */
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { swimmonster_start } from '../../ai/monsterStart.js';
import type { DamageMod } from '../../combat/damageMods.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { SP_monster_flipper321 } from './flipper321.js';
import {
  GIB_HEAD,
  MELEE_DISTANCE,
  M_AllowSpawn,
  M_CheckGib,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  brandom,
  fire_hit,
  mframes,
  mmove,
  monster_dead,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;

/** m_flipper.h: the frames this file names. */
const FRAME = {
  flpbit01: 0, flpbit20: 19, flphor01: 41, flphor05: 45, flphor24: 64, flpver01: 65, flpver06: 70, flpver29: 93,
  flppn101: 94, flppn105: 98, flppn201: 99, flppn205: 103, flpdth01: 104, flpdth56: 159,
} as const;

const FLIPPER_RUN_SPEED = 24;

const flipper_move_stand = mmove(FRAME.flphor01, FRAME.flphor01, mframes(ai_stand, 0, {}, 1), null);

function flipper_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, flipper_move_stand, sys);
}

const flipper_move_run_loop = mmove(FRAME.flpver06, FRAME.flpver29, mframes(ai_run, FLIPPER_RUN_SPEED, {}, 24), null);

function flipper_run_loop(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, flipper_move_run_loop, sys);
}

const flipper_move_run_start = mmove(FRAME.flpver01, FRAME.flpver06, mframes(ai_run, 8, {}, 6), flipper_run_loop);

function flipper_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, flipper_move_run_start, sys);
}

/* Standard Swimming */
const flipper_move_walk = mmove(FRAME.flphor01, FRAME.flphor24, mframes(ai_walk, 4, {}, 24), null);

function flipper_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, flipper_move_walk, sys);
}

const flipper_move_start_run = mmove(FRAME.flphor01, FRAME.flphor05, mframes(ai_run, [0, 0, 0, 0, 8], { 4: flipper_run }), null);

function flipper_start_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, flipper_move_start_run, sys);
}

const flipper_move_pain2 = mmove(FRAME.flppn101, FRAME.flppn105, mframes(ai_move, 0, {}, 5), flipper_run);
const flipper_move_pain1 = mmove(FRAME.flppn201, FRAME.flppn205, mframes(ai_move, 0, {}, 5), flipper_run);

function flipper_bite(self: Entity, sys: EntitySystem): void {
  fire_hit(self, { x: MELEE_DISTANCE, y: 0, z: 0 }, 5, 0, sys);
}

function flipper_preattack(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, 'flipper/flpatck1.wav', 1, ATTN_NORM, 0);
}

const flipper_move_attack = mmove(
  FRAME.flpbit01,
  FRAME.flpbit20,
  mframes(ai_charge, 0, { 0: flipper_preattack, 13: flipper_bite, 18: flipper_bite }, 20),
  flipper_run,
);

function flipper_melee(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, flipper_move_attack, sys);
}

function flipper_pain(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 3000);
  const n = brandom(sys);

  sys.sound(self, CHAN_VOICE, n ? 'flipper/flppain2.wav' : 'flipper/flppain1.wav', 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  M_SetAnimation(self, n ? flipper_move_pain2 : flipper_move_pain1, sys);
}

function flipper_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function flipper_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -8 };
  self.maxs = { x: 16, y: 16, z: 8 };
  monster_dead(self, sys);
}

const flipper_move_death = mmove(FRAME.flpdth01, FRAME.flpdth56, mframes(ai_move, 0, {}, 56), flipper_dead);

function flipper_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, 'flipper/flpsght1.wav', 1, ATTN_NORM, 0);
}

function flipper_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    ThrowGibs(
      self,
      damage,
      [
        { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
        { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { name: 'models/objects/gibs/head2/tris.md2', type: GIB_HEAD },
      ],
      sys,
    );
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_VOICE, 'flipper/flpdeth1.wav', 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  self.svflags |= ServerFlags.DeadMonster;
  M_SetAnimation(self, flipper_move_death, sys);
}

function flipper_set_fly_parameters(self: Entity): void {
  self.monsterinfo.fly_thrusters = false;
  self.monsterinfo.fly_acceleration = 30;
  self.monsterinfo.fly_speed = 110;
  // only melee, so get in close
  self.monsterinfo.fly_min_distance = 10;
  self.monsterinfo.fly_max_distance = 10;
}

export function SP_monster_flipper(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    SP_monster_flipper321(self, context);
    return;
  }
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }
  self.classname = 'monster_flipper';

  for (const name of ['flppain1', 'flppain2', 'flpdeth1', 'flpatck1', 'flpatck2', 'flpidle1', 'flpsrch1', 'flpsght1']) {
    sys.soundIndex(`flipper/${name}.wav`);
  }

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/flipper/tris.md2';
  sys.setModel(self, self.model);
  self.mins = { x: -16, y: -16, z: -8 };
  self.maxs = { x: 16, y: 16, z: 20 };

  self.health = Math.trunc(Math.fround(50 * context.health_multiplier));
  self.max_health = self.health;
  self.takedamage = true;
  self.gib_health = -30;
  self.mass = 100;

  self.pain = SP_monster_flipper_pain(sys);
  self.die = SP_monster_flipper_die(sys);

  const mi = self.monsterinfo;
  mi.stand = SP_monster_flipper_stand(sys);
  mi.walk = SP_monster_flipper_walk(sys);
  mi.run = SP_monster_flipper_run(sys);
  mi.melee = SP_monster_flipper_melee(sys);
  mi.sight = SP_monster_flipper_sight(sys);
  mi.setskin = flipper_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, flipper_move_stand, sys);
  mi.scale = 1;

  mi.aiflags |= AIFlags.AlternateFly;
  flipper_set_fly_parameters(self);

  swimmonster_start(self, sys);
}

export function registerFlipperSpawns(registry: SpawnRegistry): void {
  registry.register('monster_flipper', SP_monster_flipper);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_flipper_pain = bound('entities/monsters/flipper:SP_monster_flipper_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, _damage, mod) => flipper_pain(s, mod, sys));
const SP_monster_flipper_die = bound('entities/monsters/flipper:SP_monster_flipper_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => flipper_die(s, damage, mod, sys));
const SP_monster_flipper_stand = bound('entities/monsters/flipper:SP_monster_flipper_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => flipper_stand(s, sys));
const SP_monster_flipper_walk = bound('entities/monsters/flipper:SP_monster_flipper_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => flipper_walk(s, sys));
const SP_monster_flipper_run = bound('entities/monsters/flipper:SP_monster_flipper_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => flipper_start_run(s, sys));
const SP_monster_flipper_melee = bound('entities/monsters/flipper:SP_monster_flipper_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => flipper_melee(s, sys));
const SP_monster_flipper_sight = bound('entities/monsters/flipper:SP_monster_flipper_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => flipper_sight(s, sys));

saveables('entities/monsters/flipper', { flipper_run_loop, flipper_run, flipper_bite, flipper_preattack, flipper_setskin, flipper_dead, SP_monster_flipper, flipper_move_stand, flipper_move_run_loop, flipper_move_run_start, flipper_move_walk, flipper_move_start_run, flipper_move_pain2, flipper_move_pain1, flipper_move_attack, flipper_move_death });

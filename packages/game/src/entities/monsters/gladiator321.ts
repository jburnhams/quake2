/**
 * 3.21's gladiator (m_gladiator.c). The rerelease's is in gladiator.ts.
 */
import { walkmonster_start } from '../../ai/monsterStart.js';
import { Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, AIFlags } from '../../ai/index.js';
import { M_ProjectFlashSource, fire_hit, M_AllowSpawn, MELEE_DISTANCE_321, monster_fire_railgun, timeAfter, gibOrganic321 } from './support.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { fAngleVectors, flength, fnormalized, fsub } from '../../fvec.js';
import { EntitySystem } from '../system.js';
import { DeadFlag, ServerFlags, Entity, MonsterFrame, MonsterMove, MoveType, Solid } from '../entity.js';
import { SpawnContext } from '../spawn.js';
import { ItemId } from '../../items/itemlist.js';
import { saveables, bound } from '../../save/saveable.js';
import type { MonsterInfo } from '../entity.js';

// Wrappers for AI functions
function monster_ai_stand(self: Entity, dist: number, context: any): void {
  ai_stand(self, dist, context);
}

function monster_ai_walk(self: Entity, dist: number, context: any): void {
  ai_walk(self, dist, context);
}

function monster_ai_run(self: Entity, dist: number, context: any): void {
  ai_run(self, dist, context);
}

function monster_ai_charge(self: Entity, dist: number, context: any): void {
  ai_charge(self, dist, context);
}

function monster_ai_move(self: Entity, dist: number, context: any): void {
  ai_move(self, dist, context);
}

// Forward declarations
let stand_move: MonsterMove;
let walk_move: MonsterMove;
let run_move: MonsterMove;
let attack_melee_move_v321: MonsterMove;
let attack_gun_move: MonsterMove;
let pain_move_v321: MonsterMove;
let pain_air_move_v321: MonsterMove;

function gladiator_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function gladiator_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function gladiator_run(self: Entity): void {
  // 3.21 m_gladiator.c:120-126: only checks AI_STAND_GROUND so health === 0 player_noise still runs.
  self.monsterinfo.current_move = self.monsterinfo.aiflags & AIFlags.StandGround ? stand_move : run_move;
}

function gladiator_melee_start(self: Entity): void {
  self.monsterinfo.current_move = attack_melee_move_v321;
}

function gladiator_cleaver_swing(self: Entity, context: EntitySystem): void {
  context.sound?.(self, 1, 'gladiator/melee1.wav', 1, 1, 0);
}

/** m_gladiator.c gladiator_attack: a safe zone of MELEE_DISTANCE + 32, and no clear-shot check */
function gladiator_attack(self: Entity, context: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  if (flength(fsub(self.origin, enemy.origin)) <= MELEE_DISTANCE_321 + 32) return;
  context.sound?.(self, 1, 'gladiator/railgun.wav', 1, 1, 0);
  self.pos1 = { x: enemy.origin.x, y: enemy.origin.y, z: Math.fround(enemy.origin.z + enemy.viewheight) };
  self.monsterinfo.current_move = attack_gun_move;
}

/** 3.21 m_gladiator.c:129-138: MELEE_DISTANCE = 80, fire_hit, no melee_debounce_time. */
function gladiator_melee(self: Entity, context: EntitySystem): void {
  const aim: Vec3 = { x: MELEE_DISTANCE_321, y: self.mins.x, z: -4 };
  if (fire_hit(self, aim, 20 + context.rng.irandom(5), 300, context)) {
    context.sound?.(self, 0, 'gladiator/melee2.wav', 1, 1, 0);
  } else {
    context.sound?.(self, 0, 'gladiator/melee3.wav', 1, 1, 0);
  }
}

/** m_gladiator.c GladiatorGun: aims at pos1 whatever has become of the enemy; fire_rail, unscaled by skill */
function gladiator_fire_railgun(self: Entity, context: EntitySystem): void {
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.GLADIATOR_RAILGUN_1], forward, right, context);
  monster_fire_railgun(self, start, fnormalized(fsub(self.pos1, start)), 50, 100, MZ2.GLADIATOR_RAILGUN_1, context);
}

// Frame definitions (FRAME_stand1..FRAME_stand7 = 0..6)
const stand_frames: MonsterFrame[] = Array.from({ length: 7 }, () => ({
  ai: monster_ai_stand,
  dist: 0,
}));

stand_move = {
  firstframe: 0,
  lastframe: 6,
  frames: stand_frames,
  endfunc: gladiator_stand,
};

// FRAME_walk1..FRAME_walk16 = 7..22
const walk_frames: MonsterFrame[] = [
  { ai: monster_ai_walk, dist: 15 },
  { ai: monster_ai_walk, dist: 7 },
  { ai: monster_ai_walk, dist: 6 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 2 },
  { ai: monster_ai_walk, dist: 0 },
  { ai: monster_ai_walk, dist: 2 },
  { ai: monster_ai_walk, dist: 8 },
  { ai: monster_ai_walk, dist: 12 },
  { ai: monster_ai_walk, dist: 8 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 2 },
  { ai: monster_ai_walk, dist: 2 },
  { ai: monster_ai_walk, dist: 1 },
  { ai: monster_ai_walk, dist: 8 },
];

walk_move = {
  firstframe: 7,
  lastframe: 22,
  frames: walk_frames,
  endfunc: null,
};

// FRAME_run1..FRAME_run6 = 23..28
const run_frames: MonsterFrame[] = [
  { ai: monster_ai_run, dist: 23 },
  { ai: monster_ai_run, dist: 14 },
  { ai: monster_ai_run, dist: 14 },
  { ai: monster_ai_run, dist: 21 },
  { ai: monster_ai_run, dist: 12 },
  { ai: monster_ai_run, dist: 13 },
];

run_move = {
  firstframe: 23,
  lastframe: 28,
  frames: run_frames,
  endfunc: null,
};

// 3.21 m_gladiator.c:140-159, m_gladiator.h: FRAME_melee1..17 = 29..45
const attack_melee_frames_v321: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: gladiator_cleaver_swing },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: gladiator_melee },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: gladiator_cleaver_swing },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: gladiator_melee },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
];

attack_melee_move_v321 = {
    firstframe: 29, // FRAME_melee1
    lastframe: 45, // FRAME_melee17
    frames: attack_melee_frames_v321,
    endfunc: gladiator_run,
};

const attack_gun_frames: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: gladiator_fire_railgun },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
];

attack_gun_move = {
    firstframe: 46, // FRAME_attack1
    lastframe: 54, // FRAME_attack9
    frames: attack_gun_frames,
    endfunc: gladiator_run
};

// 3.21 m_gladiator.c:218-239, m_gladiator.h: FRAME_pain1..6 = 55..60, FRAME_painup1..7 = 83..89
const pain_frames_v321: MonsterFrame[] = Array.from({ length: 6 }, () => ({
  ai: monster_ai_move,
  dist: 0,
}));

pain_move_v321 = {
  firstframe: 55,
  lastframe: 60,
  frames: pain_frames_v321,
  endfunc: gladiator_run,
};

const pain_air_frames_v321: MonsterFrame[] = Array.from({ length: 7 }, () => ({
  ai: monster_ai_move,
  dist: 0,
}));

pain_air_move_v321 = {
  firstframe: 83,
  lastframe: 89,
  frames: pain_air_frames_v321,
  endfunc: gladiator_run,
};

/** 3.21 gladiator_dead */
function gladiator_dead321(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  self.nextthink = 0;
  sys.linkentity(self);
}

const gladiator_move_death321: MonsterMove = { firstframe: 61, lastframe: 82, frames: Array.from({ length: 22 }, () => ({ ai: monster_ai_move, dist: 0 })), endfunc: gladiator_dead321 };

export function SP_monster_gladiator321(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const isGladb = self.classname === 'monster_gladb';
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }
  self.classname = isGladb ? 'monster_gladb' : 'monster_gladiator';

  for (const name of ['pain', 'gldpain2', 'glddeth2', 'melee1', 'melee2', 'melee3', 'gldidle1', 'gldsrch1', 'sight']) {
    sys.soundIndex(`gladiator/${name}.wav`);
  }

  self.model = 'models/monsters/gladiatr/tris.md2';
  sys.setModel(self, self.model);

  self.mins = { x: -32, y: -32, z: -24 };
  self.maxs = { x: 32, y: 32, z: 64 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  if (isGladb) {
    sys.soundIndex('weapons/plasshot.wav');
    self.health = 250 * context.health_multiplier;
    self.mass = 350;
    if (!('power_armor_type' in context.keyValues)) {
      self.monsterinfo.power_armor_type = ItemId.IT_ITEM_POWER_SHIELD;
    }
    if (!('power_armor_power' in context.keyValues)) {
      self.monsterinfo.power_armor_power = 250;
    }
    self.skin = 2;
    self.style = 1;
    self.monsterinfo.weapon_sound = sys.soundIndex('weapons/phaloop.wav');
  } else {
    sys.soundIndex('gladiator/railgun.wav');
    self.health = 400 * context.health_multiplier;
    self.mass = 400;
  }
  self.max_health = self.health;
  self.gib_health = -175;
  self.takedamage = true;

  // 3.21 m_gladiator.c:241-269
  self.pain = gladiator321_pain(sys);

  // 3.21 m_gladiator.c gladiator_die: the corpse stays solid
  self.die = SP_monster_gladiator321_die(sys);

  self.monsterinfo.stand = gladiator_stand;
  self.monsterinfo.walk = gladiator_walk;
  self.monsterinfo.run = gladiator_run;
  self.monsterinfo.attack = SP_monster_gladiator321_attack(sys);
  self.monsterinfo.melee = gladiator_melee_start;
  self.monsterinfo.idle = SP_monster_gladiator321_idle(sys);
  self.monsterinfo.sight = SP_monster_gladiator321_sight(sys);
  self.monsterinfo.search = SP_monster_gladiator321_search(sys);

  sys.linkentity(self);
  gladiator_stand(self);
  walkmonster_start(self, sys);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_gladiator321_die = bound('entities/monsters/gladiator321:SP_monster_gladiator321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (_self, _inflictor, _attacker, damage) => {
    if (_self.health <= (_self.gib_health ?? 0)) {
      gibOrganic321(_self, damage, sys);
      return;
    }
    if (_self.deadflag) return;
    sys.sound(_self, 2, 'gladiator/glddeth2.wav', 1, 1, 0);
    _self.deadflag = DeadFlag.Dead;
    _self.takedamage = true;
    _self.monsterinfo.current_move = gladiator_move_death321;
  });
const SP_monster_gladiator321_attack = bound('entities/monsters/gladiator321:SP_monster_gladiator321_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (ent) => gladiator_attack(ent, sys));
const SP_monster_gladiator321_idle = bound('entities/monsters/gladiator321:SP_monster_gladiator321_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (ent) => {
    sys.sound?.(ent, 2, 'gladiator/gldidle1.wav', 1, 2, 0);
  });
const SP_monster_gladiator321_sight = bound('entities/monsters/gladiator321:SP_monster_gladiator321_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (ent) => {
    sys.sound?.(ent, 2, 'gladiator/sight.wav', 1, 1, 0);
  });
const SP_monster_gladiator321_search = bound('entities/monsters/gladiator321:SP_monster_gladiator321_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (ent) => {
    sys.sound?.(ent, 2, 'gladiator/gldsrch1.wav', 1, 1, 0);
  });

saveables('entities/monsters/gladiator321', { monster_ai_stand, monster_ai_walk, monster_ai_run, monster_ai_charge, monster_ai_move, gladiator_stand, gladiator_walk, gladiator_run, gladiator_melee_start, gladiator_cleaver_swing, gladiator_melee, gladiator_fire_railgun, gladiator_dead321, stand_move, walk_move, run_move, attack_melee_move_v321, attack_gun_move, pain_move_v321, pain_air_move_v321, gladiator_move_death321 });

const gladiator321_pain = bound('entities/monsters/gladiator321:pain', (sys: EntitySystem) => (self: Entity) => {
    if (self.health < Math.trunc(self.max_health / 2)) {
      self.skin = 1;
    }

    if (sys.timeSeconds < self.pain_debounce_time) {
      if (self.velocity.z > 100 && self.monsterinfo.current_move === pain_move_v321) {
        self.monsterinfo.current_move = pain_air_move_v321;
      }
      return;
    }

    self.pain_debounce_time = timeAfter(sys, 3000);

    if (sys.rng.frandom() < 0.5) {
      sys.sound?.(self, 2, 'gladiator/pain.wav', 1, 1, 0);
    } else {
      sys.sound?.(self, 2, 'gladiator/gldpain2.wav', 1, 1, 0);
    }

    if (sys.skill === 3) {
      return;
    }

    self.monsterinfo.current_move = self.velocity.z > 100 ? pain_air_move_v321 : pain_move_v321;
  });

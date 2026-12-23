import { walkmonster_start } from '../../ai/monsterStart.js';
import { lengthVec3, normalizeVec3, subtractVec3, Vec3 } from '@quake2ts/shared';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  AIFlags,
  monster_think,
  RANGE_MELEE,
} from '../../ai/index.js';
import { M_ShouldReactToPain } from './common.js';
import { M_CheckClearShot, M_ProjectFlashSource, fire_hit, M_AllowSpawn, MELEE_DISTANCE_321, monster_fire_railgun as monster_fire_railgun321, monster_footstep, monster_muzzleflash, timeAfter, gibOrganic321 } from './support.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { fAngleVectors, flength, fnormalized, fsub } from '../../fvec.js';
import { EntitySystem } from '../system.js';
import {
  DeadFlag,
  ServerFlags,
  Entity,
  MonsterFrame,
  MonsterMove,
  MoveType,
  Solid,
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { throwGibs } from '../gibs.js';
import { monster_fire_hit, monster_fire_railgun } from './attack.js';
import { fire_plasma } from '../xatrix.js';
import { ItemId } from '../../items/itemlist.js';

const MONSTER_TICK = 0.1;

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
let attack_melee_move: MonsterMove;
let attack_melee_move_v321: MonsterMove;
let attack_gun_move: MonsterMove;
let attack_gun_b_move: MonsterMove;
let pain_move: MonsterMove;
let pain_move_v321: MonsterMove;
let pain_air_move_v321: MonsterMove;
let death_move: MonsterMove;

function gladiator_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function gladiator_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function gladiator_run(self: Entity, context?: EntitySystem): void {
  if (context?.ruleset === 'v321') {
    // 3.21 m_gladiator.c:120-126: only checks AI_STAND_GROUND so health === 0 player_noise still runs.
    if (self.monsterinfo.aiflags & AIFlags.StandGround) {
      self.monsterinfo.current_move = stand_move;
    } else {
      self.monsterinfo.current_move = run_move;
    }
    return;
  }
  if (self.enemy && self.enemy.health > 0) {
    self.monsterinfo.current_move = run_move;
  } else {
    self.monsterinfo.current_move = stand_move;
  }
}

/** The rerelease's footstep frame functions; 3.21's tables have none. */
function gladiator_footstep(self: Entity, context: EntitySystem): void {
  if (context.ruleset !== 'v321') monster_footstep(self);
}

function gladiator_melee_start(self: Entity, context?: EntitySystem): void {
  self.monsterinfo.current_move = context?.ruleset === 'v321' ? attack_melee_move_v321 : attack_melee_move;
}

function gladiator_cleaver_swing(self: Entity, context: EntitySystem): void {
  context.sound?.(self, 1, 'gladiator/melee1.wav', 1, 1, 0);
}

function gladiator_attack(self: Entity, context: EntitySystem): void {
  if (!self.enemy) return;

  if (context.ruleset === 'v321') {
    // m_gladiator.c gladiator_attack: a safe zone of MELEE_DISTANCE + 32, and no clear-shot check
    const enemy = self.enemy;
    if (flength(fsub(self.origin, enemy.origin)) <= MELEE_DISTANCE_321 + 32) return;
    context.sound?.(self, 1, 'gladiator/railgun.wav', 1, 1, 0);
    self.pos1 = { x: enemy.origin.x, y: enemy.origin.y, z: Math.fround(enemy.origin.z + enemy.viewheight) };
    self.monsterinfo.current_move = attack_gun_move;
    return;
  }

  const range = lengthVec3(subtractVec3(self.origin, self.enemy.origin));
  if (range <= (RANGE_MELEE + 32) && (self.monsterinfo.melee_debounce_time ?? 0) <= context.timeSeconds) {
    return;
  }
  if (!M_CheckClearShot(self, monster_flash_offset[MZ2.GLADIATOR_RAILGUN_1], context)) {
    return;
  }

  self.pos1 = {
    x: self.enemy.origin.x,
    y: self.enemy.origin.y,
    z: self.enemy.origin.z + (self.enemy.viewheight || 0),
  };

  if (self.style === 1) {
    context.sound?.(self, 1, 'weapons/plasshot.wav', 1, 1, 0);
    self.monsterinfo.current_move = attack_gun_b_move;
  } else {
    context.sound?.(self, 1, 'gladiator/railgun.wav', 1, 1, 0);
    self.monsterinfo.current_move = attack_gun_move;
  }
}

function gladiator_melee(self: Entity, context: EntitySystem): void {
  if (context.ruleset === 'v321') {
    // 3.21 m_gladiator.c:129-138: MELEE_DISTANCE = 80, fire_hit, no melee_debounce_time.
    const aim: Vec3 = { x: MELEE_DISTANCE_321, y: self.mins.x, z: -4 };
    if (fire_hit(self, aim, 20 + context.rng.irandom(5), 300, context)) {
      context.sound?.(self, 0, 'gladiator/melee2.wav', 1, 1, 0);
    } else {
      context.sound?.(self, 0, 'gladiator/melee3.wav', 1, 1, 0);
    }
    return;
  }
  const aim: Vec3 = { x: RANGE_MELEE, y: self.mins.x, z: -4 };
  if (monster_fire_hit(self, aim, 20 + context.rng.irandom(5), 300, context)) {
    context.sound?.(self, 0, 'gladiator/melee2.wav', 1, 1, 0);
  } else {
    context.sound?.(self, 0, 'gladiator/melee3.wav', 1, 1, 0);
    self.monsterinfo.melee_debounce_time = context.timeSeconds + 1.5;
  }
}

function gladiator_fire_railgun(self: Entity, context: EntitySystem): void {
   if (context.ruleset === 'v321') {
     // m_gladiator.c GladiatorGun: aims at pos1 whatever has become of the enemy; fire_rail, unscaled by skill
     const { forward, right } = fAngleVectors(self.angles);
     const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.GLADIATOR_RAILGUN_1], forward, right, context);
     monster_fire_railgun321(self, start, fnormalized(fsub(self.pos1, start)), 50, 100, MZ2.GLADIATOR_RAILGUN_1, context);
     return;
   }

   if (!self.enemy) return;

   const { forward, right } = fAngleVectors(self.angles);
   const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.GLADIATOR_RAILGUN_1], forward, right, context);
   const target = self.pos1 ?? { x: self.enemy.origin.x, y: self.enemy.origin.y, z: self.enemy.origin.z + (self.enemy.viewheight || 0) };
   const dir = normalizeVec3(subtractVec3(target, start));

   monster_fire_railgun(self, start, dir, 50, 100, MZ2.GLADIATOR_RAILGUN_1, context);
   monster_muzzleflash(self, start, MZ2.GLADIATOR_RAILGUN_1, context);
}

function gladb_fire_plasma(self: Entity, context: EntitySystem): void {
   if (!self.enemy) return;

   const { forward, right } = fAngleVectors(self.angles);
   const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.GLADIATOR_RAILGUN_1], forward, right, context);
   const target = self.pos1 ?? { x: self.enemy.origin.x, y: self.enemy.origin.y, z: self.enemy.origin.z + (self.enemy.viewheight || 0) };
   const dir = normalizeVec3(subtractVec3(target, start));

   // Match m_gladiator.cpp gladbGun: FRAME_attack3 = 48; follow-up shots halved
   const isFollowUp = self.frame > 48;
   const damage = isFollowUp ? 17 : 35;
   const radiusDamage = isFollowUp ? 22 : 45;

   fire_plasma(self, start, dir, damage, 725, radiusDamage, radiusDamage, context);

   self.pos1 = {
     x: self.enemy.origin.x,
     y: self.enemy.origin.y,
     z: self.enemy.origin.z + (self.enemy.viewheight || 0),
   };
}

function gladb_fire_plasma_check(self: Entity, context: any): void {
   if ((context.skill ?? 0) >= 3) {
       gladb_fire_plasma(self, context);
   }
}


function gladiator_pain(self: Entity): void {
  self.monsterinfo.current_move = pain_move;
}

function gladiator_die(self: Entity): void {
  self.monsterinfo.current_move = death_move;
}

function gladiator_dead(self: Entity): void {
  self.monsterinfo.nextframe = death_move.lastframe;
  self.nextthink = -1;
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
  { ai: monster_ai_walk, dist: 2, think: gladiator_footstep },
  { ai: monster_ai_walk, dist: 0 },
  { ai: monster_ai_walk, dist: 2 },
  { ai: monster_ai_walk, dist: 8 },
  { ai: monster_ai_walk, dist: 12 },
  { ai: monster_ai_walk, dist: 8 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 2, think: gladiator_footstep },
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
  { ai: monster_ai_run, dist: 14, think: gladiator_footstep },
  { ai: monster_ai_run, dist: 21 },
  { ai: monster_ai_run, dist: 12 },
  { ai: monster_ai_run, dist: 13, think: gladiator_footstep },
];

run_move = {
  firstframe: 23,
  lastframe: 28,
  frames: run_frames,
  endfunc: null,
};

const attack_melee_frames: MonsterFrame[] = [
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
];

attack_melee_move = {
    firstframe: 31, // FRAME_melee3
    lastframe: 44, // FRAME_melee16
    frames: attack_melee_frames,
    endfunc: gladiator_run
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
    { ai: monster_ai_charge, dist: 0, think: gladiator_footstep },
    { ai: monster_ai_charge, dist: 0 },
];

attack_gun_move = {
    firstframe: 46, // FRAME_attack1
    lastframe: 54, // FRAME_attack9
    frames: attack_gun_frames,
    endfunc: gladiator_run
};

const attack_gun_b_frames: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: gladb_fire_plasma },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: gladb_fire_plasma },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: gladb_fire_plasma_check },
];

attack_gun_b_move = {
    firstframe: 46, // FRAME_attack1
    lastframe: 54, // FRAME_attack9
    frames: attack_gun_b_frames,
    endfunc: gladiator_run,
};

const pain_frames: MonsterFrame[] = Array.from({ length: 6 }, () => ({
  ai: monster_ai_move,
  dist: 0,
}));

pain_move = {
  firstframe: 112,
  lastframe: 117,
  frames: pain_frames,
  endfunc: gladiator_run,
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

const death_frames: MonsterFrame[] = Array.from({ length: 12 }, () => ({
  ai: monster_ai_move,
  dist: 0,
}));

death_move = {
  firstframe: 118,
  lastframe: 129,
  frames: death_frames,
  endfunc: gladiator_dead,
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

export function SP_monster_gladiator(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const isGladb = self.classname === 'monster_gladb';
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }
  self.classname = isGladb ? 'monster_gladb' : 'monster_gladiator';

  sys.soundIndex('gladiator/pain.wav');
  sys.soundIndex('gladiator/gldpain2.wav');
  sys.soundIndex('gladiator/glddeth2.wav');
  if (sys.ruleset !== 'v321') sys.soundIndex('gladiator/death.wav');
  sys.soundIndex('gladiator/melee1.wav');
  sys.soundIndex('gladiator/melee2.wav');
  sys.soundIndex('gladiator/melee3.wav');
  sys.soundIndex('gladiator/gldidle1.wav');
  sys.soundIndex('gladiator/gldsrch1.wav');
  sys.soundIndex('gladiator/sight.wav');

  self.model = 'models/monsters/gladiatr/tris.md2';
  sys.setModel(self, self.model);
  if (sys.ruleset !== 'v321') {
    for (const gib of ['chest', 'head', 'larm', 'rarm', 'thigh']) sys.modelIndex(`models/monsters/gladiatr/gibs/${gib}.md2`);
  }

  self.mins = { x: -32, y: -32, z: -24 };
  self.maxs = { x: 32, y: 32, z: sys.ruleset === 'v321' ? 64 : 42 };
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
    // the rerelease's hum
    if (sys.ruleset !== 'v321') self.monsterinfo.weapon_sound = sys.soundIndex('weapons/rg_hum.wav');
  }
  self.max_health = self.health;
  self.gib_health = -175;
  self.takedamage = true;

  self.pain = (self, other, kick, damage) => {
    if (sys.ruleset === 'v321') {
      // 3.21 m_gladiator.c:241-269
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
      return;
    }

    if (context.entities.rng.frandom() < 0.5) {
        context.entities.sound?.(self, 0, 'gladiator/pain.wav', 1, 1, 0);
    } else {
        context.entities.sound?.(self, 0, 'gladiator/gldpain2.wav', 1, 1, 0);
    }

    // Cast to any for interface compatibility
    if (!M_ShouldReactToPain(self, context.entities)) {
        return;
    }

    if (self.health < (self.max_health / 2)) {
      self.monsterinfo.current_move = pain_move;
    }
  };

  self.die = (self, inflictor, attacker, damage, point) => {
    const sys = context.entities;
    if (sys.ruleset === 'v321') {
      // 3.21 m_gladiator.c gladiator_die: the corpse stays solid
      if (self.health <= (self.gib_health ?? 0)) {
        gibOrganic321(self, damage, sys);
        return;
      }
      if (self.deadflag) return;
      sys.sound(self, 2, 'gladiator/glddeth2.wav', 1, 1, 0);
      self.deadflag = DeadFlag.Dead;
      self.takedamage = true;
      self.monsterinfo.current_move = gladiator_move_death321;
      return;
    }
    self.deadflag = DeadFlag.Dead;
    self.solid = Solid.Not;

    if (self.health < -40) {
        throwGibs(context.entities, self.origin, damage);
        context.entities.free(self);
        return;
    }

    gladiator_die(self);
  };

  self.monsterinfo.stand = gladiator_stand;
  self.monsterinfo.walk = gladiator_walk;
  self.monsterinfo.run = (ent, ctx) => gladiator_run(ent, ctx ?? sys);
  self.monsterinfo.attack = (ent) => gladiator_attack(ent, sys);
  self.monsterinfo.melee = (ent, ctx) => gladiator_melee_start(ent, ctx ?? sys);
  self.monsterinfo.idle = (ent) => {
    sys.sound?.(ent, 2, 'gladiator/gldidle1.wav', 1, 2, 0);
  };
  self.monsterinfo.sight = (ent) => {
    sys.sound?.(ent, 2, 'gladiator/sight.wav', 1, 1, 0);
  };
  self.monsterinfo.search = (ent) => {
    sys.sound?.(ent, 2, 'gladiator/gldsrch1.wav', 1, 1, 0);
  };

  sys.linkentity(self);
  gladiator_stand(self);
  walkmonster_start(self, context.entities);
}

export function registerGladiatorSpawns(registry: SpawnRegistry): void {
  registry.register('monster_gladiator', SP_monster_gladiator);
  registry.register('monster_gladb', SP_monster_gladiator);
}

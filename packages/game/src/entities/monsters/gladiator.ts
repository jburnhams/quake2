import { walkmonster_start } from '../../ai/monsterStart.js';
import { normalizeVec3, subtractVec3, Vec3 } from '@quake2ts/shared';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  monster_think,
} from '../../ai/index.js';
import { M_ShouldReactToPain } from './common.js';
import { monster_footstep } from './support.js';
import {
  DeadFlag,
  Entity,
  MonsterFrame,
  MonsterMove,
  MoveType,
  Solid,
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { T_Damage } from '../../combat/damage.js';
import { DamageMod } from '../../combat/damageMods.js';
import { throwGibs } from '../gibs.js';
import { rangeTo, RangeCategory, infront } from '../../ai/perception.js';
import { monster_fire_railgun } from './attack.js';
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
let attack_gun_move: MonsterMove;
let attack_gun_b_move: MonsterMove;
let pain_move: MonsterMove;
let death_move: MonsterMove;

function gladiator_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function gladiator_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function gladiator_run(self: Entity): void {
  if (self.enemy && self.enemy.health > 0) {
    self.monsterinfo.current_move = run_move;
  } else {
    self.monsterinfo.current_move = stand_move;
  }
}

function classifyRange(distance: number): RangeCategory {
  if (distance <= 80) return RangeCategory.Melee;
  if (distance <= 500) return RangeCategory.Near;
  if (distance <= 1000) return RangeCategory.Mid;
  return RangeCategory.Far;
}

function gladiator_attack(self: Entity): void {
  if (!self.enemy) return;

  const dist = rangeTo(self, self.enemy);

  if (classifyRange(dist) === RangeCategory.Melee) {
      self.monsterinfo.current_move = attack_melee_move;
  } else if (self.style === 1) {
      self.monsterinfo.current_move = attack_gun_b_move;
  } else {
      self.monsterinfo.current_move = attack_gun_move;
  }
}

function gladiator_melee(self: Entity, context: any): void {
  if (!self.enemy) return;

  if (!infront(self, self.enemy)) {
      return;
  }

  const dist = rangeTo(self, self.enemy);
  if (classifyRange(dist) !== RangeCategory.Melee) {
      return;
  }

  const start: Vec3 = {
      x: self.origin.x,
      y: self.origin.y,
      z: self.origin.z + (self.viewheight || 0),
  };
  const dir = normalizeVec3(subtractVec3(self.enemy.origin, start));

  // Cleaver attack
  T_Damage(self.enemy as any, self as any, self as any, dir, self.origin, { x: 0, y: 0, z: 0 }, 20, 10, 0, DamageMod.UNKNOWN, context.timeSeconds, undefined, undefined, context);
}

function gladiator_fire_railgun(self: Entity, context: any): void {
   if (!self.enemy) return;

   const start: Vec3 = {
       x: self.origin.x,
       y: self.origin.y,
       z: self.origin.z + (self.viewheight || 0),
   };
   const forward = normalizeVec3(subtractVec3(self.enemy.origin, start));
   const damage = 50;
   const kick = 100;

   monster_fire_railgun(self, start, forward, damage, kick, 0, context);
}

function gladb_fire_plasma(self: Entity, context: any): void {
   if (!self.enemy) return;

   const start: Vec3 = {
       x: self.origin.x,
       y: self.origin.y,
       z: self.origin.z + (self.viewheight || 0),
   };
   const targetPos: Vec3 = {
       x: self.enemy.origin.x,
       y: self.enemy.origin.y,
       z: self.enemy.origin.z + (self.enemy.viewheight || 0),
   };
   const forward = normalizeVec3(subtractVec3(targetPos, start));
   // Match m_gladiator.cpp gladbGun: initial shot 35/45, follow-up shots halved
   const isFollowUp = self.frame > 102;
   const damage = isFollowUp ? 17 : 35;
   const radiusDamage = isFollowUp ? 22 : 45;

   context.sound?.(self, 1, 'weapons/plasshot.wav', 1, 1, 0);
   fire_plasma(self, start, forward, damage, 725, radiusDamage, radiusDamage, context);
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
  { ai: monster_ai_walk, dist: 2, think: monster_footstep },
  { ai: monster_ai_walk, dist: 0 },
  { ai: monster_ai_walk, dist: 2 },
  { ai: monster_ai_walk, dist: 8 },
  { ai: monster_ai_walk, dist: 12 },
  { ai: monster_ai_walk, dist: 8 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 2, think: monster_footstep },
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
  { ai: monster_ai_run, dist: 14, think: monster_footstep },
  { ai: monster_ai_run, dist: 21 },
  { ai: monster_ai_run, dist: 12 },
  { ai: monster_ai_run, dist: 13, think: monster_footstep },
];

run_move = {
  firstframe: 23,
  lastframe: 28,
  frames: run_frames,
  endfunc: null,
};

const attack_melee_frames: MonsterFrame[] = Array.from({ length: 10 }, (_, i) => ({
    ai: monster_ai_charge,
    dist: 0,
    think: i === 5 ? gladiator_melee : null
}));

attack_melee_move = {
    firstframe: 90,
    lastframe: 99,
    frames: attack_melee_frames,
    endfunc: gladiator_run
};

const attack_gun_frames: MonsterFrame[] = Array.from({ length: 12 }, (_, i) => ({
    ai: monster_ai_charge,
    dist: 0,
    think: i === 6 ? gladiator_fire_railgun : null
}));

attack_gun_move = {
    firstframe: 100,
    lastframe: 111,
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
    firstframe: 100,
    lastframe: 108,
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


export function SP_monster_gladiator(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const isGladb = self.classname === 'monster_gladb';
  self.classname = isGladb ? 'monster_gladb' : 'monster_gladiator';

  sys.soundIndex('gladiator/pain.wav');
  sys.soundIndex('gladiator/gldpain2.wav');
  sys.soundIndex('gladiator/glddeth2.wav');
  sys.soundIndex('gladiator/death.wav');
  sys.soundIndex('gladiator/melee1.wav');
  sys.soundIndex('gladiator/melee2.wav');
  sys.soundIndex('gladiator/melee3.wav');
  sys.soundIndex('gladiator/gldidle1.wav');
  sys.soundIndex('gladiator/gldsrch1.wav');
  sys.soundIndex('gladiator/sight.wav');

  self.model = 'models/monsters/gladiatr/tris.md2';
  sys.setModel(self, self.model);
  sys.modelIndex('models/monsters/gladiatr/gibs/chest.md2');
  sys.modelIndex('models/monsters/gladiatr/gibs/head.md2');
  sys.modelIndex('models/monsters/gladiatr/gibs/larm.md2');
  sys.modelIndex('models/monsters/gladiatr/gibs/rarm.md2');
  sys.modelIndex('models/monsters/gladiatr/gibs/thigh.md2');

  self.mins = { x: -32, y: -32, z: -24 };
  self.maxs = { x: 32, y: 32, z: 42 };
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
    self.monsterinfo.weapon_sound = sys.soundIndex('weapons/rg_hum.wav');
  }
  self.max_health = self.health;
  self.gib_health = -175;
  self.takedamage = true;
  self.viewheight = 40; // Gladiator viewheight

  self.pain = (self, other, kick, damage) => {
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
  self.monsterinfo.run = gladiator_run;
  self.monsterinfo.attack = gladiator_attack;
  self.monsterinfo.idle = (ent) => {
    sys.sound?.(ent, 2, 'gladiator/gldidle1.wav', 1, 2, 0);
  };
  self.monsterinfo.sight = (ent) => {
    sys.sound?.(ent, 2, 'gladiator/sight.wav', 1, 1, 0);
  };
  self.monsterinfo.search = (ent) => {
    sys.sound?.(ent, 2, 'gladiator/gldsrch1.wav', 1, 1, 0);
  };

  gladiator_stand(self);
  walkmonster_start(self, context.entities);
}

export function registerGladiatorSpawns(registry: SpawnRegistry): void {
  registry.register('monster_gladiator', SP_monster_gladiator);
  registry.register('monster_gladb', SP_monster_gladiator);
}

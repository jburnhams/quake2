/**
 * 3.21's flipper (m_flipper.c). The rerelease's is in flipper.ts.
 */
import { swimmonster_start } from '../../ai/monsterStart.js';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
} from '../../ai/index.js';
import {
  DeadFlag,
  Entity,
  MonsterFrame,
  MonsterMove,
  MoveType,
  Solid,
  EntityFlags,
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { GIB_ORGANIC } from '../gibs.js';
import { ThrowGib321, ThrowHead321 } from './support.js';
import { Vec3, normalizeVec3, subtractVec3, addVec3, scaleVec3, ZERO_VEC3 } from '@quake2ts/shared';
import { DamageMod } from '../../combat/damageMods.js';
import { EntitySystem } from '../system.js';
import { T_Damage, Damageable } from '../../combat/damage.js';
import { monster_fire_hit } from './attack.js';
import { saveables, bound, saveable } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const MONSTER_TICK = 0.1;
const MELEE_DISTANCE = 80;
const FLIPPER_RUN_SPEED = 24;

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
let start_run_move: MonsterMove;
let run_start_move: MonsterMove;
let run_loop_move: MonsterMove;
let attack_move: MonsterMove;
let pain1_move: MonsterMove;
let pain2_move: MonsterMove;
let death_move: MonsterMove;

function flipper_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function flipper_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function flipper_run_loop(self: Entity): void {
  self.monsterinfo.current_move = run_loop_move;
}

function flipper_run(self: Entity): void {
  self.monsterinfo.current_move = run_start_move;
}

function flipper_bite(self: Entity, context: any): void {
  const aim = { x: MELEE_DISTANCE, y: 0, z: 0 };
  monster_fire_hit(self, aim, 5, 0, context);
}

function flipper_preattack(self: Entity, context: any): void {
  context.engine.sound?.(self, 0, 'flipper/flpatck1.wav', 1, 1, 0);
}

function flipper_melee(self: Entity): void {
  self.monsterinfo.current_move = attack_move;
}

// Frames

// STAND
const stand_frames: MonsterFrame[] = [
  { ai: monster_ai_stand, dist: 0 }
];
stand_move = {
  firstframe: 41,
  lastframe: 41,
  frames: stand_frames,
  endfunc: null
};

// RUN
const run_loop_frames: MonsterFrame[] = Array.from({ length: 24 }, () => ({
  ai: monster_ai_run,
  dist: FLIPPER_RUN_SPEED
}));
run_loop_move = {
  firstframe: 70,
  lastframe: 93,
  frames: run_loop_frames,
  endfunc: null // loops
};

const run_start_frames: MonsterFrame[] = Array.from({ length: 6 }, () => ({
  ai: monster_ai_run,
  dist: 8
}));
run_start_move = {
  firstframe: 65,
  lastframe: 70,
  frames: run_start_frames,
  endfunc: flipper_run_loop
};

// WALK
const walk_frames: MonsterFrame[] = Array.from({ length: 24 }, () => ({
  ai: monster_ai_walk,
  dist: 4
}));
walk_move = {
  firstframe: 41,
  lastframe: 64,
  frames: walk_frames,
  endfunc: null
};

// v3.21 start_run matching m_flipper.c:141-155 (FRAME_flphor01=41..FRAME_flphor05=45)
const start_run_frames: MonsterFrame[] = Array.from({ length: 5 }, (_, i) => ({
  ai: monster_ai_run,
  dist: 8,
  think: i === 4 ? flipper_run : null,
}));
start_run_move = {
  firstframe: 41,
  lastframe: 45,
  frames: start_run_frames,
  endfunc: null
};

// PAIN
const pain1_frames: MonsterFrame[] = Array.from({ length: 5 }, () => ({
  ai: monster_ai_move,
  dist: 0
}));
pain1_move = {
  firstframe: 99,
  lastframe: 103,
  frames: pain1_frames,
  endfunc: flipper_run
};

const pain2_frames: MonsterFrame[] = Array.from({ length: 5 }, () => ({
  ai: monster_ai_move,
  dist: 0
}));
pain2_move = {
  firstframe: 94,
  lastframe: 98,
  frames: pain2_frames,
  endfunc: flipper_run
};

function flipper_pain(self: Entity, other: Entity | null, kick: number, damage: number, context: any): void {
  if (self.health < (Math.trunc(self.max_health / 2))) {
    self.skin = 1;
  }

  if (context.timeSeconds < (self.pain_debounce_time || 0)) {
    return;
  }

  self.pain_debounce_time = context.timeSeconds + 3;

  if (context.skill === 3) return; // no pain anims in nightmare

  // n = (rand() + 1) % 2: one draw picks both the sound and the move
  if (((context.rng.irandomUint32() + 1) >>> 0) % 2 === 0) {
    context.engine.sound?.(self, 0, 'flipper/flppain1.wav', 1, 1, 0);
    self.monsterinfo.current_move = pain1_move;
  } else {
    context.engine.sound?.(self, 0, 'flipper/flppain2.wav', 1, 1, 0);
    self.monsterinfo.current_move = pain2_move;
  }
}

// ATTACK
const attack_frames: MonsterFrame[] = [
  { ai: monster_ai_charge, dist: 0, think: flipper_preattack },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0, think: flipper_bite },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0 },
  { ai: monster_ai_charge, dist: 0, think: flipper_bite },
  { ai: monster_ai_charge, dist: 0 },
];
attack_move = {
  firstframe: 0,
  lastframe: 19,
  frames: attack_frames,
  endfunc: flipper_run
};

// DEATH
function flipper_dead(self: Entity): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  self.movetype = MoveType.Toss;
  self.nextthink = -1;
}

const death_frames: MonsterFrame[] = Array.from({ length: 56 }, () => ({
  ai: monster_ai_move,
  dist: 0
}));
death_move = {
  firstframe: 104,
  lastframe: 159,
  frames: death_frames,
  endfunc: flipper_dead
};

function flipper_die(self: Entity, inflictor: Entity | null, attacker: Entity | null, damage: number, point: Vec3, context: EntitySystem): void {
  if (self.health <= -30) { // gib_health
    // m_flipper.c:337-347
    context.sound(self, 2, 'misc/udeath.wav', 1, 1, 0);
    for (let n = 0; n < 2; n++) {
      ThrowGib321(self, 'models/objects/gibs/bone/tris.md2', damage, GIB_ORGANIC, context);
    }
    for (let n = 0; n < 2; n++) {
      ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, GIB_ORGANIC, context);
    }
    ThrowHead321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, GIB_ORGANIC, context);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag === DeadFlag.Dead) return;

  context.engine.sound?.(self, 0, 'flipper/flpdeth1.wav', 1, 1, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  self.monsterinfo.current_move = death_move;
}

function flipper_set_fly_parameters(self: Entity): void {
    self.monsterinfo.fly_thrusters = false;
    self.monsterinfo.fly_acceleration = 30;
    self.monsterinfo.fly_speed = 110;
    self.monsterinfo.fly_min_distance = 10;
    self.monsterinfo.fly_max_distance = 10;
}


export function SP_monster_flipper321(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.classname = 'monster_flipper';

  sys.soundIndex('flipper/flppain1.wav');
  sys.soundIndex('flipper/flppain2.wav');
  sys.soundIndex('flipper/flpdeth1.wav');
  sys.soundIndex('flipper/flpatck1.wav');
  sys.soundIndex('flipper/flpatck2.wav');
  sys.soundIndex('flipper/flpidle1.wav');
  sys.soundIndex('flipper/flpsrch1.wav');
  sys.soundIndex('flipper/flpsght1.wav');

  self.model = 'models/monsters/flipper/tris.md2';
  sys.setModel(self, self.model);
  // g_monster.c's generic -8/+20 hull is rerelease-only; m_flipper.c uses 0/+32.
  self.mins = { x: -16, y: -16, z: 0 };
  self.maxs = { x: 16, y: 16, z: 32 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.health = 50 * context.health_multiplier;
  self.max_health = self.health;
  self.gib_health = -30;
  self.mass = 100;
  self.takedamage = true;

  self.pain = SP_monster_flipper321_pain(sys);
  self.die = SP_monster_flipper321_die(sys);

  self.monsterinfo.stand = flipper_stand;
  self.monsterinfo.walk = flipper_walk;
  self.monsterinfo.run = SP_monster_flipper321_run;
  self.monsterinfo.melee = flipper_melee;
  self.monsterinfo.sight = SP_monster_flipper321_sight(sys);
  self.monsterinfo.setskin = SP_monster_flipper321_setskin;

  sys.linkentity(self);

  flipper_stand(self);
  flipper_set_fly_parameters(self);

  swimmonster_start(self, sys);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_flipper321_pain = bound('entities/monsters/flipper321:SP_monster_flipper321_pain', (sys: EntitySystem): PainCallback => (ent, other, kick, dmg) => flipper_pain(ent, other, kick, dmg, sys));
const SP_monster_flipper321_die = bound('entities/monsters/flipper321:SP_monster_flipper321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (ent, infl, att, dmg, pt) => flipper_die(ent, infl, att, dmg, pt, sys));
const SP_monster_flipper321_run = saveable<NonNullable<MonsterInfo['run']>>('entities/monsters/flipper321:SP_monster_flipper321_run', (ent) => {
    ent.monsterinfo.current_move = start_run_move;
  });
const SP_monster_flipper321_sight = bound('entities/monsters/flipper321:SP_monster_flipper321_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, o) => {
      sys.sound?.(s, 2, 'flipper/flpsght1.wav', 1, 1, 0);
  });
const SP_monster_flipper321_setskin = saveable<NonNullable<MonsterInfo['setskin']>>('entities/monsters/flipper321:SP_monster_flipper321_setskin', (s) => {
      if (s.health < Math.trunc(s.max_health / 2)) s.skin = 1;
      else s.skin = 0;
  });

saveables('entities/monsters/flipper321', { monster_ai_stand, monster_ai_walk, monster_ai_run, monster_ai_charge, monster_ai_move, flipper_stand, flipper_walk, flipper_run_loop, flipper_run, flipper_bite, flipper_preattack, flipper_melee, flipper_dead, stand_move, walk_move, start_run_move, run_start_move, run_loop_move, attack_move, pain1_move, pain2_move, death_move });

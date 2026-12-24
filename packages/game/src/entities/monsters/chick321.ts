/**
 * monster_chick as the 1998 m_chick.c has it, for the v321 ruleset. chick.ts is the rerelease's.
 */
import { walkmonster_start } from '../../ai/monsterStart.js';
import { Vec3 } from '@quake2ts/shared';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  AIFlags,
} from '../../ai/index.js';
import { M_ShouldReactToPain } from './common.js';
import { M_ProjectFlashSource, monster_fire_rocket, fire_hit, M_AllowSpawn, ThrowGib321, ThrowHead321, GIB_NONE, duck_down321, duck_hold321, duck_up321, MELEE_DISTANCE_321 as MELEE_DISTANCE } from './support.js';
import { visible as visible_g_ai } from '../../ai/g_ai.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  DeadFlag,
  Entity,
  MonsterFrame,
  MonsterMove,
  MoveType,
  ServerFlags,
  Solid,
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { EntitySystem } from '../system.js';
import { fAngleVectors, flength, fnormalized, fsub } from '../../fvec.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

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
let start_run_move: MonsterMove;
let run_move: MonsterMove;
let start_attack1_move: MonsterMove;
let attack1_move: MonsterMove;
let end_attack1_move: MonsterMove;
let start_slash_move: MonsterMove;
let slash_move: MonsterMove;
let end_slash_move: MonsterMove;
let pain1_move: MonsterMove;
let pain2_move: MonsterMove;
let pain3_move: MonsterMove;
let death1_move: MonsterMove;
let death2_move: MonsterMove;
let fidget_move: MonsterMove;

function chick_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function chick_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function chick_run(self: Entity): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) {
    self.monsterinfo.current_move = stand_move;
    return;
  }

  if (self.monsterinfo.current_move === walk_move || self.monsterinfo.current_move === start_run_move) {
    self.monsterinfo.current_move = run_move;
  } else {
    self.monsterinfo.current_move = start_run_move;
  }
}

function chick_sight(self: Entity, other: Entity): void {
   // Sound logic needs context, skipped or handled externally
}

// Fidget
function chick_fidget(self: Entity, context: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) return;

  if (context.rng.frandom() <= 0.3) {
    self.monsterinfo.current_move = fidget_move;
  }
}

function ChickMoan(self: Entity, context: EntitySystem): void {
  if (context.rng.frandom() < 0.5) {
     context.engine.sound?.(self, 2, 'chick/chkidle1.wav', 1, 2, 0);
  } else {
     context.engine.sound?.(self, 2, 'chick/chkidle2.wav', 1, 2, 0);
  }
}

// Attacks

function chick_slash(self: Entity, context: EntitySystem): void {
  const aim = { x: MELEE_DISTANCE, y: self.mins.x, z: 10 };
  // m_chick.c:439-446
  context.sound?.(self, 1, 'chick/chkatck3.wav', 1, 1, 0);
  fire_hit(self, aim, 10 + (context.rng.irandomUint32() % 6), 100, context);
}

function chick_rocket(self: Entity, context: EntitySystem): void {
  if (!self.enemy || !self.enemy.inUse) return;

  // m_chick.c:449-468
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.CHICK_ROCKET_1], forward, right, context);
  const vec: Vec3 = {
    x: self.enemy.origin.x,
    y: self.enemy.origin.y,
    z: Math.fround(self.enemy.origin.z + self.enemy.viewheight),
  };
  const dir = fnormalized(fsub(vec, start));
  monster_fire_rocket(self, start, dir, 50, 500, MZ2.CHICK_ROCKET_1, context);
}

function chick_preattack1(self: Entity, context: any): void {
  context.engine.sound?.(self, 2, 'chick/chkatck1.wav', 1, 1, 0);
}

function chick_reload(self: Entity, context: any): void {
  context.engine.sound?.(self, 2, 'chick/chkatck5.wav', 1, 1, 0);
}

function chick_attack1(self: Entity): void {
  self.monsterinfo.current_move = attack1_move;
}

function chick_rerocket(self: Entity, context: EntitySystem): void {
  // m_chick.c:521-534
  if (self.enemy && self.enemy.health > 0) {
    if (flength(fsub(self.origin, self.enemy.origin)) >= MELEE_DISTANCE) {
      if (visible_g_ai(self, self.enemy, context, true)) {
        if (context.rng.frandom() <= 0.6) {
          self.monsterinfo.current_move = attack1_move;
          return;
        }
      }
    }
  }
  self.monsterinfo.current_move = end_attack1_move;
}

function chick_reslash(self: Entity, context: EntitySystem): void {
  // m_chick.c:556-573: only while the enemy is still in melee range
  const enemy = self.enemy;
  if (enemy && enemy.health > 0) {
    if (flength(fsub(self.origin, enemy.origin)) < MELEE_DISTANCE && context.rng.frandom() <= 0.9) {
      self.monsterinfo.current_move = slash_move;
      return;
    }
  }
  self.monsterinfo.current_move = end_slash_move;
}

function chick_slash_start(self: Entity): void {
    self.monsterinfo.current_move = slash_move;
}

function chick_attack(self: Entity): void {
  // m_chick.c:606-609
  self.monsterinfo.current_move = start_attack1_move;
}

function chick_melee(self: Entity): void {
  self.monsterinfo.current_move = start_slash_move;
}

// Frames

// FIDGET
const fidget_frames: MonsterFrame[] = Array.from({ length: 30 }, (_, i) => ({
  ai: monster_ai_stand,
  dist: 0,
  think: (i === 8) ? (s: Entity, c: EntitySystem) => ChickMoan(s, c) : null
}));
fidget_move = {
  firstframe: 151, // FRAME_stand201
  lastframe: 180,
  frames: fidget_frames,
  endfunc: chick_stand
};


// STAND
const stand_frames: MonsterFrame[] = Array.from({ length: 30 }, (_, i) => ({
  ai: monster_ai_stand,
  dist: 0,
  think: (i === 29) ? chick_fidget : null
}));
stand_move = {
  firstframe: 121, // FRAME_stand101
  lastframe: 150,
  frames: stand_frames,
  endfunc: chick_stand
};

// WALK (FRAME_walk11 = 191 .. FRAME_walk20 = 200)
const walk_frames: MonsterFrame[] = [
  { ai: monster_ai_walk, dist: 6 },
  { ai: monster_ai_walk, dist: 8 },
  { ai: monster_ai_walk, dist: 13 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 7 },
  { ai: monster_ai_walk, dist: 4 },
  { ai: monster_ai_walk, dist: 11 },
  { ai: monster_ai_walk, dist: 5 },
  { ai: monster_ai_walk, dist: 9 },
  { ai: monster_ai_walk, dist: 7 },
];
walk_move = {
  firstframe: 191, // FRAME_walk11
  lastframe: 200, // FRAME_walk20
  frames: walk_frames,
  endfunc: null
};

// START RUN (FRAME_walk01 = 181 .. FRAME_walk10 = 190)
const start_run_frames: MonsterFrame[] = [
  { ai: monster_ai_run, dist: 1 },
  { ai: monster_ai_run, dist: 0 },
  { ai: monster_ai_run, dist: 0 },
  { ai: monster_ai_run, dist: -1 },
  { ai: monster_ai_run, dist: -1 },
  { ai: monster_ai_run, dist: 0 },
  { ai: monster_ai_run, dist: 1 },
  { ai: monster_ai_run, dist: 3 },
  { ai: monster_ai_run, dist: 6 },
  { ai: monster_ai_run, dist: 3 },
];
start_run_move = {
  firstframe: 181, // FRAME_walk01
  lastframe: 190, // FRAME_walk10
  frames: start_run_frames,
  endfunc: chick_run
};

// RUN (FRAME_walk11 = 191 .. FRAME_walk20 = 200)
const run_frames: MonsterFrame[] = [
  { ai: monster_ai_run, dist: 6 },
  { ai: monster_ai_run, dist: 8 },
  { ai: monster_ai_run, dist: 13 },
  { ai: monster_ai_run, dist: 5, },
  { ai: monster_ai_run, dist: 7 },
  { ai: monster_ai_run, dist: 4 },
  { ai: monster_ai_run, dist: 11 },
  { ai: monster_ai_run, dist: 5 },
  { ai: monster_ai_run, dist: 9 },
  { ai: monster_ai_run, dist: 7 },
];
run_move = {
  firstframe: 191, // FRAME_walk11
  lastframe: 200, // FRAME_walk20
  frames: run_frames,
  endfunc: null
};

// PAIN
const pain1_frames: MonsterFrame[] = Array.from({ length: 5 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain1_move = { firstframe: 90, lastframe: 94, frames: pain1_frames, endfunc: chick_run }; // FRAME_pain101 = 90 ?

const pain2_frames: MonsterFrame[] = Array.from({ length: 5 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain2_move = { firstframe: 95, lastframe: 99, frames: pain2_frames, endfunc: chick_run };

// m_chick.c:236-260 (identical dists in rerelease m_chick.cpp)
const pain3_frames: MonsterFrame[] = [
  0, 0, -6, 3, 11, 3, 0, 0, 4, 1, 0, -3, -4, 5, 7, -2, 3, -5, -2, -8, 2,
].map((dist) => ({ ai: monster_ai_move, dist }));
pain3_move = { firstframe: 100, lastframe: 120, frames: pain3_frames, endfunc: chick_run };

function chick_pain(self: Entity, other: Entity | null, kick: number, damage: number, context: EntitySystem): void {
  if (self.health < (Math.trunc(self.max_health / 2))) {
    self.skin = 1;
  }

  if (context.timeSeconds < (self.pain_debounce_time || 0)) return;

  self.pain_debounce_time = context.timeSeconds + 3;

  const r = context.rng.frandom();
  if (r < 0.33) context.engine.sound?.(self, 2, 'chick/chkpain1.wav', 1, 1, 0);
  else if (r < 0.66) context.engine.sound?.(self, 2, 'chick/chkpain2.wav', 1, 1, 0);
  else context.engine.sound?.(self, 2, 'chick/chkpain3.wav', 1, 1, 0);

  if (!M_ShouldReactToPain(self, context)) {
    return;
  }

  if (damage <= 10) self.monsterinfo.current_move = pain1_move;
  else if (damage <= 25) self.monsterinfo.current_move = pain2_move;
  else self.monsterinfo.current_move = pain3_move;
}

// DEATH
// m_chick.c:330-346 (identical dists in rerelease m_chick.cpp)
const death1_frames: MonsterFrame[] = [
  0, 0, -7, 4, 11, 0, 0, 0, 0, 0, 0, 0,
].map((dist) => ({ ai: monster_ai_move, dist }));
death1_move = { firstframe: 48, lastframe: 59, frames: death1_frames, endfunc: chick_dead };

// m_chick.c:302-328 (identical dists in rerelease m_chick.cpp)
const death2_frames: MonsterFrame[] = [
  -6, 0, -1, -5, 0, -1, -2, 1, 10, 2, 3, 1, 2, 0, 3, 3, 1, -3, -5, 4, 15, 14, 1,
].map((dist) => ({ ai: monster_ai_move, dist }));
death2_move = { firstframe: 60, lastframe: 82, frames: death2_frames, endfunc: chick_dead };

function chick_dead(self: Entity, context?: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: 0 };
  self.maxs = { x: 16, y: 16, z: 16 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  self.nextthink = 0;
  context?.linkentity(self);
}

function chick_die(self: Entity, inflictor: Entity | null, attacker: Entity | null, damage: number, point: Vec3, context: EntitySystem): void {
  if (self.health <= (self.gib_health ?? -70)) {
    // m_chick.c:360-377
    context.sound?.(self, 2, 'misc/udeath.wav', 1, 1, 0);
    for (let n = 0; n < 2; n++) {
      ThrowGib321(self, 'models/objects/gibs/bone/tris.md2', damage, GIB_NONE, context);
    }
    for (let n = 0; n < 4; n++) {
      ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, GIB_NONE, context);
    }
    ThrowHead321(self, 'models/objects/gibs/head2/tris.md2', damage, GIB_NONE, context);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag === DeadFlag.Dead) return;

  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  const n = context.rng.irandomUint32() % 2;
  if (n === 0) {
    self.monsterinfo.current_move = death1_move;
    context.sound?.(self, 2, 'chick/chkdeth1.wav', 1, 1, 0);
  } else {
    self.monsterinfo.current_move = death2_move;
    context.sound?.(self, 2, 'chick/chkdeth2.wav', 1, 1, 0);
  }
}

// ATTACK 1 (Rocket)
const start_attack1_frames: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: 0, think: chick_preattack1 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 4 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: -3 },
    { ai: monster_ai_charge, dist: 3 },
    { ai: monster_ai_charge, dist: 5 },
    { ai: monster_ai_charge, dist: 7 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 0, think: chick_attack1 },
];
start_attack1_move = { firstframe: 0, lastframe: 12, frames: start_attack1_frames, endfunc: null };

const attack1_frames: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: 19, think: chick_rocket },
    { ai: monster_ai_charge, dist: -6 },
    { ai: monster_ai_charge, dist: -5 },
    { ai: monster_ai_charge, dist: -2 },
    { ai: monster_ai_charge, dist: -7 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: 10, think: chick_reload },
    { ai: monster_ai_charge, dist: 4 },
    { ai: monster_ai_charge, dist: 5 },
    { ai: monster_ai_charge, dist: 6 },
    { ai: monster_ai_charge, dist: 6 },
    { ai: monster_ai_charge, dist: 4 },
    { ai: monster_ai_charge, dist: 3, think: (self, ctx) => chick_rerocket(self, ctx) },
];
attack1_move = { firstframe: 13, lastframe: 26, frames: attack1_frames, endfunc: null };

const end_attack1_frames: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: -3 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: -6 },
    { ai: monster_ai_charge, dist: -4 },
    { ai: monster_ai_charge, dist: -2 },
];
end_attack1_move = { firstframe: 27, lastframe: 31, frames: end_attack1_frames, endfunc: chick_run };

// SLASH
const start_slash_frames: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: 8 },
    { ai: monster_ai_charge, dist: 3 },
];
start_slash_move = { firstframe: 32, lastframe: 34, frames: start_slash_frames, endfunc: chick_slash_start };

const slash_frames: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: 7, think: chick_slash },
    { ai: monster_ai_charge, dist: -7 },
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: -1 },
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: 0 },
    { ai: monster_ai_charge, dist: 1 },
    { ai: monster_ai_charge, dist: -2, think: chick_reslash },
];
slash_move = { firstframe: 35, lastframe: 43, frames: slash_frames, endfunc: null };

const end_slash_frames: MonsterFrame[] = [
    { ai: monster_ai_charge, dist: -6 },
    { ai: monster_ai_charge, dist: -1 },
    { ai: monster_ai_charge, dist: -6 },
    { ai: monster_ai_charge, dist: 0 },
];
end_slash_move = { firstframe: 44, lastframe: 47, frames: end_slash_frames, endfunc: chick_run };

// DUCK
// 3.21 m_chick.c chick_frames_duck.
const duck_move: MonsterMove = {
    firstframe: 83,
    lastframe: 89,
    frames: [0, 1, 4, -4, -5, 3, 1].map((dist, i) => ({
        ai: monster_ai_move,
        dist,
        think: i === 0 ? duck_down321 : i === 2 ? duck_hold321 : i === 4 ? duck_up321 : null,
    })),
    endfunc: chick_run,
};

function chick_dodge(self: Entity, attacker: Entity, eta: number, context: EntitySystem): void {
    // m_chick.c:428-437
    if (context.rng.frandom() > 0.25) return;
    if (!self.enemy) self.enemy = attacker;
    self.monsterinfo.current_move = duck_move;
}

export function SP_monster_chick321(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }
  self.classname = 'monster_chick';

  sys.soundIndex('chick/chkatck1.wav');
  sys.soundIndex('chick/chkatck2.wav');
  sys.soundIndex('chick/chkatck3.wav');
  sys.soundIndex('chick/chkatck4.wav');
  sys.soundIndex('chick/chkatck5.wav');
  sys.soundIndex('chick/chkdeth1.wav');
  sys.soundIndex('chick/chkdeth2.wav');
  sys.soundIndex('chick/chkfall1.wav');
  sys.soundIndex('chick/chkidle1.wav');
  sys.soundIndex('chick/chkidle2.wav');
  sys.soundIndex('chick/chkpain1.wav');
  sys.soundIndex('chick/chkpain2.wav');
  sys.soundIndex('chick/chkpain3.wav');
  sys.soundIndex('chick/chksght1.wav');
  sys.soundIndex('chick/chksrch1.wav');

  self.model = 'models/monsters/bitch/tris.md2';
  sys.setModel(self, self.model);
  self.mins = { x: -16, y: -16, z: 0 };
  self.maxs = { x: 16, y: 16, z: 56 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.health = 175 * context.health_multiplier;
  self.max_health = self.health;
  self.gib_health = -70;
  self.mass = 200;
  self.takedamage = true;

  self.pain = SP_monster_chick321_pain(sys);
  self.die = SP_monster_chick321_die(sys);

  self.monsterinfo.stand = chick_stand;
  self.monsterinfo.walk = chick_walk;
  self.monsterinfo.run = chick_run;
  self.monsterinfo.dodge = SP_monster_chick321_dodge(sys);
  self.monsterinfo.attack = chick_attack;
  self.monsterinfo.melee = chick_melee;
  self.monsterinfo.sight = SP_monster_chick321_sight(sys);

  sys.linkentity(self);

  chick_stand(self);
  walkmonster_start(self, sys);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_chick321_pain = bound('entities/monsters/chick321:SP_monster_chick321_pain', (sys: EntitySystem): PainCallback => (ent, other, kick, dmg) => chick_pain(ent, other, kick, dmg, sys));
const SP_monster_chick321_die = bound('entities/monsters/chick321:SP_monster_chick321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (ent, infl, att, dmg, pt) => chick_die(ent, infl, att, dmg, pt, sys));
const SP_monster_chick321_dodge = bound('entities/monsters/chick321:SP_monster_chick321_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta) => chick_dodge(s, attacker, eta, sys));
const SP_monster_chick321_sight = bound('entities/monsters/chick321:SP_monster_chick321_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, o) => {
      sys.sound?.(s, 2, 'chick/chksght1.wav', 1, 1, 0);
  });

saveables('entities/monsters/chick321', { monster_ai_stand, monster_ai_walk, monster_ai_run, monster_ai_charge, monster_ai_move, chick_stand, chick_walk, chick_run, chick_fidget, chick_slash, chick_rocket, chick_preattack1, chick_reload, chick_attack1, chick_reslash, chick_slash_start, chick_attack, chick_melee, chick_dead, stand_move, walk_move, start_run_move, run_move, start_attack1_move, attack1_move, end_attack1_move, start_slash_move, slash_move, end_slash_move, pain1_move, pain2_move, pain3_move, death1_move, death2_move, fidget_move, duck_move });

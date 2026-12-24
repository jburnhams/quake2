/**
 * Jorg, ported from m_boss31.c (3.21) and m_boss31.cpp (rerelease). The two rulesets keep separate
 * moves and frame functions; his death throws the makron (makron.ts).
 */
import { walkmonster_start } from '../../ai/monsterStart.js';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  AIFlags,
  AttackState,
} from '../../ai/index.js';
import {
  DeadFlag,
  Entity,
  MonsterMove,
  MoveType,
  ServerFlags,
  Solid,
  EntityFlags,
} from '../entity.js';
import type { EntitySystem } from '../system.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { monster_flash_offset as monster_flash_offset321, MZ2 as MZ2_321 } from './flash321.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  BossExplode,
  BossExplode321,
  DEFAULT_BULLET_HSPREAD,
  DEFAULT_BULLET_VSPREAD,
  GIB_HEAD,
  GIB_METALLIC,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_AllowSpawn,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  mframes,
  mmove,
  monster_fire_bfg as monster_fire_bfg_support,
  monster_fire_bullet as monster_fire_bullet_support,
  timeAfter,
} from './support.js';
import { MakronPrecache, SP_monster_makron } from './makron.js';
import {
  ATTN_NORM,
  CONTENTS_LAVA,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  ServerCommand,
  SoundChannel,
  TempEntity,
  Vec3,
  lengthVec3,
} from '@quake2ts/shared';
import { DamageMod } from '../../combat/damageMods.js';
import { MulticastType } from '../../imports.js';
import { AI_GetSightClient, FoundTarget, M_CheckAttack_Base, visible as visible_ai } from '../../ai/g_ai.js';
import { vectoyaw } from '../../ai/m_move.js';
import { PredictAim } from '../../ai/rogue.js';
import { fAngleVectors, fma3, fnormalized, fscale, fsub } from '../../fvec.js';
import { saveables, bound, saveable } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';
// Constants - Source: game/m_boss31.c
const JORG_HEALTH = 3000; // 3.21
const JORG_MASS = 1000;
const JORG_GIB_HEALTH = -2000;
const JORG_VIEWHEIGHT = 25; // Source: full/game/g_monster.c:walkmonster_start_go
const JORG_ATTACK_CHANCE_1 = 0.75; // game/m_boss31.c:380
const JORG_REFIRE_CHANCE = 0.9;
const JORG_PAIN_DAMAGE_THRESHOLD_1 = 50;
const JORG_PAIN_DAMAGE_THRESHOLD_2 = 100;
const JORG_PAIN_CHANCE_LOW = 0.6;
const JORG_PAIN_CHANCE_HIGH = 0.3;

const JORG_MACHINEGUN_DAMAGE = 6;
const JORG_MACHINEGUN_KICK = 4;

const JORG_BFG_DAMAGE = 50;
const JORG_BFG_SPEED = 300;
const JORG_BFG_KICK = 100;
const JORG_BFG_RADIUS = 200;

const MAKRON_TOSS_SPEED = 400;
const MAKRON_TOSS_Z = 200;
const MAKRON_FRAME_active01 = 188; // m_boss32.h
const V321_RANGE_MELEE = 80;
const V321_RANGE_NEAR = 500;
const V321_RANGE_MID = 1000;

// Wrappers
function monster_ai_stand(self: Entity, dist: number, context: EntitySystem): void {
  ai_stand(self, dist, context);
}

function monster_ai_walk(self: Entity, dist: number, context: EntitySystem): void {
  ai_walk(self, dist, context);
}

function monster_ai_run(self: Entity, dist: number, context: EntitySystem): void {
  ai_run(self, dist, context);
}

function monster_ai_charge(self: Entity, dist: number, context: EntitySystem): void {
  ai_charge(self, dist, context);
}

function monster_ai_move(self: Entity, dist: number, context: EntitySystem): void {
  ai_move(self, dist, context);
}

// Classic v3.21 moves (m_boss31.c)
let stand_move_v321: MonsterMove;
let walk_move_v321: MonsterMove;
let run_move_v321: MonsterMove;
let attack1_start_move_v321: MonsterMove;
let attack1_move_v321: MonsterMove;
let attack1_end_move_v321: MonsterMove;
let attack2_move_v321: MonsterMove;
let pain1_move_v321: MonsterMove;
let pain2_move_v321: MonsterMove;
let pain3_move_v321: MonsterMove;
let death_move_v321: MonsterMove;

function jorg_search_v321(self: Entity, sys: EntitySystem): void {
  const r = sys.rng.frandom();
  const snd = r <= 0.3 ? 'boss3/bs3srch1.wav' : r <= 0.6 ? 'boss3/bs3srch2.wav' : 'boss3/bs3srch3.wav';
  sys.sound(self, SoundChannel.Voice, snd, 1, ATTN_NORM, 0);
}

function jorg_idle_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Voice, 'boss3/bs3idle1.wav', 1, ATTN_NORM, 0);
}

function jorg_step_left_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Body, 'boss3/step1.wav', 1, ATTN_NORM, 0);
}

function jorg_step_right_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Body, 'boss3/step2.wav', 1, ATTN_NORM, 0);
}

function jorg_run_v321(self: Entity): void {
  self.monsterinfo.current_move = (self.monsterinfo.aiflags & AIFlags.StandGround) ? stand_move_v321 : run_move_v321;
}

function jorg_attack1_v321(self: Entity): void {
  self.monsterinfo.current_move = attack1_move_v321;
}

function jorg_reattack1_v321(self: Entity, sys: EntitySystem): void {
  if (self.enemy && visible_ai(self, self.enemy, sys, true)) {
    if (sys.rng.frandom() < JORG_REFIRE_CHANCE) {
      self.monsterinfo.current_move = attack1_move_v321;
    } else {
      self.sound = 0;
      self.monsterinfo.weapon_sound = 0;
      self.monsterinfo.current_move = attack1_end_move_v321;
    }
  } else {
    self.sound = 0;
    self.monsterinfo.weapon_sound = 0;
    self.monsterinfo.current_move = attack1_end_move_v321;
  }
}

function jorg_firebullet_left_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset321[MZ2_321.JORG_MACHINEGUN_L1]!, forward, right, sys);
  const lead = fma3(self.enemy.origin, self.enemy.velocity, -0.2);
  const target: Vec3 = { x: lead.x, y: lead.y, z: Math.fround(lead.z + self.enemy.viewheight) };
  const dir = fnormalized(fsub(target, start));
  monster_fire_bullet_support(
    self, start, dir, JORG_MACHINEGUN_DAMAGE, JORG_MACHINEGUN_KICK,
    DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, MZ2_321.JORG_MACHINEGUN_L1, sys,
  );
}

function jorg_firebullet_right_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset321[MZ2_321.JORG_MACHINEGUN_R1]!, forward, right, sys);
  const lead = fma3(self.enemy.origin, self.enemy.velocity, -0.2);
  const target: Vec3 = { x: lead.x, y: lead.y, z: Math.fround(lead.z + self.enemy.viewheight) };
  const dir = fnormalized(fsub(target, start));
  monster_fire_bullet_support(
    self, start, dir, JORG_MACHINEGUN_DAMAGE, JORG_MACHINEGUN_KICK,
    DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, MZ2_321.JORG_MACHINEGUN_R1, sys,
  );
}

function jorg_firebullet_v321(self: Entity, sys: EntitySystem): void {
  jorg_firebullet_left_v321(self, sys);
  jorg_firebullet_right_v321(self, sys);
}

function jorg_bfg_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset321[MZ2_321.JORG_BFG_1]!, forward, right, sys);
  const vec: Vec3 = {
    x: self.enemy.origin.x,
    y: self.enemy.origin.y,
    z: Math.fround(self.enemy.origin.z + self.enemy.viewheight),
  };
  const dir = fnormalized(fsub(vec, start));
  sys.sound(self, SoundChannel.Voice, 'boss3/bs3atck2.wav', 1, ATTN_NORM, 0);
  monster_fire_bfg_support(self, start, dir, JORG_BFG_DAMAGE, JORG_BFG_SPEED, JORG_BFG_KICK, JORG_BFG_RADIUS, MZ2_321.JORG_BFG_1, sys);
}

function jorg_attack_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  if (sys.rng.frandom() <= JORG_ATTACK_CHANCE_1) {
    sys.sound(self, SoundChannel.Voice, 'boss3/bs3atck1.wav', 1, ATTN_NORM, 0);
    self.monsterinfo.weapon_sound = sys.soundIndex('boss3/w_loop.wav');
    self.monsterinfo.current_move = attack1_start_move_v321;
  } else {
    sys.sound(self, SoundChannel.Voice, 'boss3/bs3atck2.wav', 1, ATTN_NORM, 0);
    self.monsterinfo.current_move = attack2_move_v321;
  }
}

function jorg_pain_v321(self: Entity, _other: Entity | null, _kick: number, damage: number, sys: EntitySystem): void {
  if (self.health < Math.trunc(self.max_health / 2)) {
    self.skin = 1;
  }

  self.sound = 0;
  self.monsterinfo.weapon_sound = 0;

  if (sys.timeSeconds < self.pain_debounce_time) return;

  if (damage <= 40 && sys.rng.frandom() <= JORG_PAIN_CHANCE_LOW) return;

  // Classic m_boss31.c:437-447 uses `<=` rather than `>`.
  if (self.frame >= attack1_start_move_v321.firstframe && self.frame <= attack1_start_move_v321.lastframe) {
    if (sys.rng.frandom() <= 0.005) return;
  }

  if (self.frame >= attack1_move_v321.firstframe && self.frame <= attack1_move_v321.lastframe) {
    if (sys.rng.frandom() <= 0.00005) return;
  }

  if (self.frame >= attack2_move_v321.firstframe && self.frame <= attack2_move_v321.firstframe + 7) {
    if (sys.rng.frandom() <= 0.005) return;
  }

  self.pain_debounce_time = timeAfter(sys, 3000);
  if (sys.skill === 3) return;

  if (damage <= JORG_PAIN_DAMAGE_THRESHOLD_1) {
    sys.sound(self, SoundChannel.Voice, 'boss3/bs3pain1.wav', 1, ATTN_NORM, 0);
    self.monsterinfo.current_move = pain1_move_v321;
  } else if (damage <= JORG_PAIN_DAMAGE_THRESHOLD_2) {
    sys.sound(self, SoundChannel.Voice, 'boss3/bs3pain2.wav', 1, ATTN_NORM, 0);
    self.monsterinfo.current_move = pain2_move_v321;
  } else if (sys.rng.frandom() <= JORG_PAIN_CHANCE_HIGH) {
    sys.sound(self, SoundChannel.Voice, 'boss3/bs3pain3.wav', 1, ATTN_NORM, 0);
    self.monsterinfo.current_move = pain3_move_v321;
  }
}

/** jorg_dead (3.21 m_boss31.c:564-585): body is #if 0 so BossExplode keeps running. */
function jorg_dead_v321(_self: Entity): void {}

function jorg_die_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Voice, 'boss3/bs3deth1.wav', 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = false;
  self.sound = 0;
  self.count = 0;
  self.monsterinfo.current_move = death_move_v321;
}

/** Jorg_CheckAttack (3.21 m_boss31.c:598-674). */
function Jorg_CheckAttack_v321(self: Entity, sys: EntitySystem): boolean {
  const enemy = self.enemy;
  if (!enemy) return false;
  const mi = self.monsterinfo;

  if (enemy.health > 0) {
    const spot1: Vec3 = { x: self.origin.x, y: self.origin.y, z: self.origin.z + self.viewheight };
    const spot2: Vec3 = { x: enemy.origin.x, y: enemy.origin.y, z: enemy.origin.z + enemy.viewheight };
    const tr = sys.trace(
      spot1,
      null,
      null,
      spot2,
      self,
      CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_SLIME | CONTENTS_LAVA,
    );
    if (tr.ent !== enemy) return false;
  }

  const diff = fsub(enemy.origin, self.origin);
  const dist = lengthVec3(diff);
  const isMelee = dist < V321_RANGE_MELEE;
  const isNear = !isMelee && dist < V321_RANGE_NEAR;
  const isMid = !isMelee && !isNear && dist < V321_RANGE_MID;

  self.ideal_yaw = vectoyaw(diff, true);

  if (isMelee) {
    mi.attack_state = mi.melee ? AttackState.Melee : AttackState.Missile;
    return true;
  }

  if (!mi.attack) return false;
  if (sys.timeSeconds < (mi.attack_finished ?? 0)) return false;
  if (!isNear && !isMid) return false;

  let chance: number;
  if (mi.aiflags & AIFlags.StandGround) chance = 0.4;
  else if (isNear) chance = 0.4;
  else chance = 0.2;

  if (sys.rng.frandom() < chance) {
    mi.attack_state = AttackState.Missile;
    mi.attack_finished = sys.timeSeconds + 2 * sys.rng.frandom();
    return true;
  }

  if (self.flags & EntityFlags.Fly) {
    mi.attack_state = sys.rng.frandom() < 0.3 ? AttackState.Sliding : AttackState.Straight;
  }

  return false;
}

function getSightClient(sys: EntitySystem): Entity | null {
  const levelSight = (sys.level as { sight_client?: Entity | null }).sight_client;
  if (levelSight) return levelSight;
  const players: Entity[] = [];
  const maxClients = sys.maxClients;
  if (maxClients > 0) {
    for (let i = 1; i <= maxClients; i++) {
      const e = sys.getByIndex(i);
      if (e && e.inUse && !e.freePending && e.client && (e.svflags & ServerFlags.Player) && e.health > 0 && !(e.flags & EntityFlags.NoTarget)) {
        players.push(e);
      }
    }
  }
  if (!players.length) return null;
  const idx = players.length === 1 ? 0 : Math.floor(Math.round(sys.timeSeconds * 1000) / 100) % players.length;
  return players[idx] ?? null;
}

/** MakronSpawn (3.21 m_boss32.c:878-900). */
function MakronSpawn_v321(self: Entity, sys: EntitySystem): void {
  const spawnContext: SpawnContext = {
    keyValues: {},
    entities: sys,
    health_multiplier: 1,
    warn: () => {},
    free: (e) => sys.free(e),
  };

  SP_monster_makron(self, spawnContext);

  const player = getSightClient(sys);
  if (!player) return;

  const vec = fsub(player.origin, self.origin);
  self.angles = { ...self.angles, y: vectoyaw(vec, true) };
  const dir = fnormalized(vec);
  const vel = fscale(dir, MAKRON_TOSS_SPEED);
  self.velocity = { x: vel.x, y: vel.y, z: MAKRON_TOSS_Z };
  self.groundentity = null;
}

/** MakronToss (3.21 m_boss32.c:902-913). */
function MakronToss_v321(self: Entity, sys: EntitySystem): void {
  const ent = sys.spawn();
  ent.classname = 'noclass';
  ent.nextthink = timeAfter(sys, 800);
  ent.think = MakronToss_v321_think(sys);
  ent.target = self.target;
  ent.origin = { ...self.origin };
}

// v3.21 stand/walk/run/attack/pain/death tables matching m_boss31.c
const stand_dists_v321 = [
  ...new Array<number>(33).fill(0),
  19, 11, 0, 0, 6, 9, 0, 0, 0, 0, 0, 0, 0, -2, -17, 0, -12, -14,
];
const stand_thinks_v321: Readonly<Record<number, (self: Entity, sys: EntitySystem) => void>> = {
  0: jorg_idle_v321,
  34: jorg_step_left_v321,
  38: jorg_step_right_v321,
  47: jorg_step_left_v321,
  50: jorg_step_right_v321,
};
stand_move_v321 = {
  firstframe: 112,
  lastframe: 162,
  frames: stand_dists_v321.map((dist, i) => ({ ai: monster_ai_stand, dist, think: stand_thinks_v321[i] ?? null })),
  endfunc: null,
};

const walk_run_dists_v321 = [17, 0, 0, 0, 12, 8, 10, 33, 0, 0, 0, 9, 9, 9];
walk_move_v321 = {
  firstframe: 168,
  lastframe: 181,
  frames: walk_run_dists_v321.map((dist) => ({ ai: monster_ai_walk, dist })),
  endfunc: null,
};
run_move_v321 = {
  firstframe: 168,
  lastframe: 181,
  frames: walk_run_dists_v321.map((dist, i) => ({
    ai: monster_ai_run,
    dist,
    think: i === 0 ? jorg_step_left_v321 : i === 7 ? jorg_step_right_v321 : null,
  })),
  endfunc: null,
};

// Classic v3.21 attack, pain, and death moves (m_boss31.c / m_boss31.h)
attack1_start_move_v321 = {
  firstframe: 0,
  lastframe: 7,
  frames: Array.from({ length: 8 }, () => ({ ai: monster_ai_charge, dist: 0 })),
  endfunc: jorg_attack1_v321,
};

attack1_move_v321 = {
  firstframe: 8,
  lastframe: 13,
  frames: Array.from({ length: 6 }, () => ({ ai: monster_ai_charge, dist: 0, think: jorg_firebullet_v321 })),
  endfunc: jorg_reattack1_v321,
};

attack1_end_move_v321 = {
  firstframe: 14,
  lastframe: 17,
  frames: Array.from({ length: 4 }, () => ({ ai: monster_ai_move, dist: 0 })),
  endfunc: jorg_run_v321,
};

attack2_move_v321 = {
  firstframe: 18,
  lastframe: 30,
  frames: Array.from({ length: 13 }, (_, i) => ({
    ai: i < 7 ? monster_ai_charge : monster_ai_move,
    dist: 0,
    think: i === 6 ? jorg_bfg_v321 : null,
  })),
  endfunc: jorg_run_v321,
};

pain1_move_v321 = {
  firstframe: 81,
  lastframe: 83,
  frames: Array.from({ length: 3 }, () => ({ ai: monster_ai_move, dist: 0 })),
  endfunc: jorg_run_v321,
};

pain2_move_v321 = {
  firstframe: 84,
  lastframe: 86,
  frames: Array.from({ length: 3 }, () => ({ ai: monster_ai_move, dist: 0 })),
  endfunc: jorg_run_v321,
};

const pain3_dists_v321: readonly number[] = [
  -28, -6, -3, -9, 0, 0, 0, 0, -7, 1,
  -11, -4, 0, 0, 10, 11, 0, 10, 3, 10,
  7, 17, 0, 0, 0,
];
const pain3_thinks_v321: Readonly<Record<number, (self: Entity, sys: EntitySystem) => void>> = {
  2: jorg_step_left_v321,
  4: jorg_step_right_v321,
  20: jorg_step_left_v321,
  24: jorg_step_right_v321,
};
pain3_move_v321 = {
  firstframe: 87,
  lastframe: 111,
  frames: pain3_dists_v321.map((dist, i) => ({ ai: monster_ai_move, dist, think: pain3_thinks_v321[i] ?? null })),
  endfunc: jorg_run_v321,
};

death_move_v321 = {
  firstframe: 31,
  lastframe: 80,
  frames: Array.from({ length: 50 }, (_, i) => ({
    ai: monster_ai_move,
    dist: 0,
    think: i === 48 ? MakronToss_v321 : i === 49 ? BossExplode321 : null,
  })),
  endfunc: jorg_dead_v321,
};


//
// The rerelease (m_boss31.cpp). Every move, frame function and random draw is the C's, in the C's order.
//

const f = Math.fround;

/** m_boss31.h: the frames this file names. */
const FRAME = {
  attak101: 0, attak108: 7, attak109: 8, attak114: 13, attak115: 14, attak118: 17, attak201: 18, attak208: 25, attak213: 30,
  death01: 31, death50: 80, pain101: 81, pain103: 83, pain201: 84, pain203: 86, pain301: 87, pain325: 111, stand01: 112, stand51: 162,
  walk06: 168, walk19: 181,
} as const;

/** In SP_monster_jorg's order of assignment. */
const sound = {
  pain1: 'boss3/bs3pain1.wav',
  pain2: 'boss3/bs3pain2.wav',
  pain3: 'boss3/bs3pain3.wav',
  death: 'boss3/bs3deth1.wav',
  attack1: 'boss3/bs3atck1.wav',
  attack1Loop: 'boss3/bs3atck1_loop.wav',
  attack1End: 'boss3/bs3atck1_end.wav',
  attack2: 'boss3/bs3atck2.wav',
  search1: 'boss3/bs3srch1.wav',
  search2: 'boss3/bs3srch2.wav',
  search3: 'boss3/bs3srch3.wav',
  idle: 'boss3/bs3idle1.wav',
  stepLeft: 'boss3/step1.wav',
  stepRight: 'boss3/step2.wav',
  firegun: 'boss3/xfire.wav',
  deathHit: 'boss3/d_hit.wav',
  bfg: 'makron/bfg_fire.wav',
};

const GIB_MODELS = ['chest', 'foot', 'gun', 'head', 'spike', 'spine', 'thigh', 'tube'];
const gibModel = (name: string) => `models/monsters/boss3/jorg/gibs/${name}.md2`;

const say = (channel: SoundChannel, name: string) => (self: Entity, sys: EntitySystem) =>
  sys.sound(self, channel, name, 1, ATTN_NORM, 0);

const jorg_idle = say(SoundChannel.Voice, sound.idle);
const jorg_death_hit = say(SoundChannel.Body, sound.deathHit);
const jorg_step_left = say(SoundChannel.Body, sound.stepLeft);
const jorg_step_right = say(SoundChannel.Body, sound.stepRight);

function jorg_attack1_end_sound(self: Entity, sys: EntitySystem): void {
  if (!self.monsterinfo.weapon_sound) return;
  sys.sound(self, SoundChannel.Weapon, sound.attack1End, 1, ATTN_NORM, 0);
  self.monsterinfo.weapon_sound = 0;
}

function jorg_search(self: Entity, sys: EntitySystem): void {
  const r = sys.rng.frandom();
  const name = r <= f(0.3) ? sound.search1 : r <= f(0.6) ? sound.search2 : sound.search3;
  sys.sound(self, SoundChannel.Voice, name, 1, ATTN_NORM, 0);
}

const STAND_DISTS = [
  ...new Array<number>(33).fill(0),
  19, 11, 0, 0, 6, 9, 0, 0, 0, 0, 0, 0, 0, -2, -17, 0, -12, -14,
];
const WALK_RUN_DISTS = [17, 0, 0, 0, 12, 8, 10, 33, 0, 0, 0, 9, 9, 9];

const jorg_move_stand = mmove(
  FRAME.stand01,
  FRAME.stand51,
  mframes(ai_stand, STAND_DISTS, { 0: jorg_idle, 34: jorg_step_left, 38: jorg_step_right, 47: jorg_step_left, 50: jorg_step_right }),
  null,
);
const jorg_move_run = mmove(FRAME.walk06, FRAME.walk19, mframes(ai_run, WALK_RUN_DISTS, { 0: jorg_step_left, 7: jorg_step_right }), null);
const jorg_move_walk = mmove(FRAME.walk06, FRAME.walk19, mframes(ai_walk, WALK_RUN_DISTS), null);

function jorg_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, jorg_move_stand, sys);
  jorg_attack1_end_sound(self, sys);
}

function jorg_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, jorg_move_walk, sys);
}

function jorg_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? jorg_move_stand : jorg_move_run, sys);
  jorg_attack1_end_sound(self, sys);
}

const runEnd = (self: Entity, sys: EntitySystem) => jorg_run(self, sys);

const jorg_move_pain3 = mmove(
  FRAME.pain301,
  FRAME.pain325,
  mframes(
    ai_move,
    [-28, -6, -3, -9, 0, 0, 0, 0, -7, 1, -11, -4, 0, 0, 10, 11, 0, 10, 3, 10, 7, 17, 0, 0, 0],
    { 2: jorg_step_left, 4: jorg_step_right, 20: jorg_step_left, 24: jorg_step_right },
  ),
  runEnd,
);
const jorg_move_pain2 = mmove(FRAME.pain201, FRAME.pain203, mframes(ai_move, 0, {}, 3), runEnd);
const jorg_move_pain1 = mmove(FRAME.pain101, FRAME.pain103, mframes(ai_move, 0, {}, 3), runEnd);

const DEATH_DISTS = [
  0, 0, 0, 0, 0, -2, -5, -8, -15, 0, 0, 0, 0, 0, 0, -11, -25, -10, 0, 0,
  0, 0, 0, 0, -21, -10, -16, 0, 0, 0, 0, 0, 22, 33, 0, 0, 28, 28, 0, 0,
  0, 0, 0, 0, 0, 0, -19, 0, 0, 0,
];
const jorg_move_death = mmove(
  FRAME.death01,
  FRAME.death50,
  mframes(ai_move, DEATH_DISTS, {
    0: BossExplode,
    8: jorg_step_left,
    17: jorg_step_right,
    26: jorg_step_left,
    33: jorg_step_left,
    37: jorg_step_right,
    47: jorg_death_hit,
  }),
  jorg_dead,
);

const jorg_move_attack2 = mmove(
  FRAME.attak201,
  FRAME.attak213,
  mframes(null, 0, { 6: jorgBFG }, 13).map((frame, i) => ({ ...frame, ai: i < 7 ? ai_charge : ai_move })),
  runEnd,
);
const jorg_move_start_attack1 = mmove(FRAME.attak101, FRAME.attak108, mframes(ai_charge, 0, {}, 8), jorg_attack1);
const jorg_move_attack1 = mmove(
  FRAME.attak109,
  FRAME.attak114,
  mframes(ai_charge, 0, Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [i, jorg_firebullet])), 6),
  jorg_reattack1,
);
const jorg_move_end_attack1 = mmove(FRAME.attak115, FRAME.attak118, mframes(ai_move, 0, {}, 4), runEnd);

function jorg_reattack1(self: Entity, sys: EntitySystem): void {
  if (self.enemy && visible_ai(self, self.enemy, sys) && sys.rng.frandom() < f(0.9)) {
    M_SetAnimation(self, jorg_move_attack1, sys);
    return;
  }
  M_SetAnimation(self, jorg_move_end_attack1, sys);
  jorg_attack1_end_sound(self, sys);
}

function jorg_attack1(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, jorg_move_attack1, sys);
}

function jorg_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  // Lessen the chance of him going into his pain frames if he takes little damage
  if (mod !== DamageMod.CHAINFIST) {
    if (damage <= 40 && sys.rng.frandom() <= f(0.6)) return;

    // less likely still while entering or using attack1, or in the BFG wind-up
    const within = (first: number, last: number) => self.frame >= first && self.frame <= last;
    if (within(FRAME.attak101, FRAME.attak108) && sys.rng.frandom() <= f(0.005)) return;
    if (within(FRAME.attak109, FRAME.attak114) && sys.rng.frandom() <= f(0.00005)) return;
    if (within(FRAME.attak201, FRAME.attak208) && sys.rng.frandom() <= f(0.005)) return;
  }

  self.pain_debounce_time = timeAfter(sys, 3000);

  let doPain3 = false;
  if (damage > 50) {
    if (damage <= 100) {
      sys.sound(self, SoundChannel.Voice, sound.pain2, 1, ATTN_NORM, 0);
    } else if (sys.rng.frandom() <= f(0.3)) {
      doPain3 = true;
      sys.sound(self, SoundChannel.Voice, sound.pain3, 1, ATTN_NORM, 0);
    }
  }

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  jorg_attack1_end_sound(self, sys);

  if (damage <= 50) M_SetAnimation(self, jorg_move_pain1, sys);
  else if (damage <= 100) M_SetAnimation(self, jorg_move_pain2, sys);
  else if (doPain3) M_SetAnimation(self, jorg_move_pain3, sys);
}

function jorg_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function flashSource(self: Entity, id: number, forward: Vec3, right: Vec3, sys: EntitySystem): Vec3 {
  return M_ProjectFlashSource(self, monster_flash_offset[id]!, forward, right, sys);
}

function jorgBFG(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const { forward, right } = fAngleVectors(self.angles);
  const start = flashSource(self, MZ2.JORG_BFG_1, forward, right, sys);
  const dir = fnormalized(fsub({ ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) }, start));
  sys.sound(self, SoundChannel.Weapon, sound.bfg, 1, ATTN_NORM, 0);
  monster_fire_bfg_support(self, start, dir, JORG_BFG_DAMAGE, JORG_BFG_SPEED, JORG_BFG_KICK, JORG_BFG_RADIUS, MZ2.JORG_BFG_1, sys);
}

function jorg_fire_gun(self: Entity, flash: number, offset: number, sys: EntitySystem): void {
  const { forward, right } = fAngleVectors(self.angles);
  const start = flashSource(self, flash, forward, right, sys);
  // PredictAim leaves the direction alone when there is nothing to aim at
  const enemy = self.enemy;
  const dir = enemy && enemy.inUse ? PredictAim(sys, self, enemy, start, 0, false, offset).aimdir : forward;
  monster_fire_bullet_support(
    self, start, dir, JORG_MACHINEGUN_DAMAGE, JORG_MACHINEGUN_KICK, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, flash, sys,
  );
}

function jorg_firebullet(self: Entity, sys: EntitySystem): void {
  jorg_fire_gun(self, MZ2.JORG_MACHINEGUN_L1, f(0.2), sys);
  jorg_fire_gun(self, MZ2.JORG_MACHINEGUN_R1, f(-0.2), sys);
}

function jorg_attack(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() <= f(0.75)) {
    sys.sound(self, SoundChannel.Weapon, sound.attack1, 1, ATTN_NORM, 0);
    self.monsterinfo.weapon_sound = sys.soundIndex('boss3/w_loop.wav');
    M_SetAnimation(self, jorg_move_start_attack1, sys);
  } else {
    sys.sound(self, SoundChannel.Voice, sound.attack2, 1, ATTN_NORM, 0);
    M_SetAnimation(self, jorg_move_attack2, sys);
  }
}

/** MakronSpawn (m_boss32.cpp): the thrown rider spawns, starts at once and jumps at a player. */
function MakronSpawn(self: Entity, sys: EntitySystem): void {
  SP_monster_makron(self, { keyValues: {}, entities: sys, health_multiplier: 1, warn: () => {}, free: (e) => sys.free(e) });
  if (!self.inUse) return;
  self.think?.(self, sys);

  const player = self.enemy && self.enemy.inUse && self.enemy.health > 0 ? self.enemy : AI_GetSightClient(self, sys);
  if (!player) return;

  const vec = fsub(player.origin, self.origin);
  self.angles = { ...self.angles, y: vectoyaw(vec) };
  const vel = fscale(fnormalized(vec), MAKRON_TOSS_SPEED);
  self.velocity = { x: vel.x, y: vel.y, z: MAKRON_TOSS_Z };
  self.groundentity = null;
  self.enemy = player;
  FoundTarget(self, sys);
  self.monsterinfo.sight?.(self, player);
  self.frame = self.monsterinfo.nextframe = MAKRON_FRAME_active01;
}

/** MakronToss: jorg is just about dead, so launch the makron out. */
function MakronToss(self: Entity, sys: EntitySystem): void {
  const ent = sys.spawn();
  ent.classname = 'monster_makron';
  ent.target = self.target;
  ent.origin = { ...self.origin };
  ent.enemy = self.enemy;

  MakronSpawn(ent, sys);

  // [Paril-KEX] set health bar over to Makron when we throw him out
  for (const bar of sys.level.health_bar_entities ?? []) if (bar && bar.enemy === self) bar.enemy = ent;
}

function jorg_dead(self: Entity, sys: EntitySystem): void {
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION1_BIG, self.origin);
  self.sound = 0;
  self.skin = Math.trunc(self.skin / 2);

  ThrowGibs(self, 500, [
    { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
    { count: 2, name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
    { name: gibModel('chest'), type: GIB_SKINNED },
    { count: 2, name: gibModel('foot'), type: GIB_SKINNED },
    { count: 2, name: gibModel('gun'), type: GIB_SKINNED | GIB_UPRIGHT },
    { count: 2, name: gibModel('thigh'), type: GIB_SKINNED | GIB_UPRIGHT },
    { name: gibModel('spine'), type: GIB_SKINNED | GIB_UPRIGHT },
    { count: 4, name: gibModel('tube'), type: GIB_SKINNED },
    { count: 6, name: gibModel('spike'), type: GIB_SKINNED },
    { name: gibModel('head'), type: GIB_SKINNED | GIB_METALLIC | GIB_HEAD },
  ], sys);

  MakronToss(self, sys);
}

function jorg_die(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Voice, sound.death, 1, ATTN_NORM, 0);
  jorg_attack1_end_sound(self, sys);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = false;
  self.count = 0;
  M_SetAnimation(self, jorg_move_death, sys);
}

function SP_monster_jorg_rerelease(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_jorg';
  for (const s of Object.values(sound)) sys.soundIndex(s);
  MakronPrecache(sys);

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/boss3/jorg/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.modelindex2 = sys.modelIndex('models/monsters/boss3/rider/tris.md2');
  for (const g of GIB_MODELS) sys.modelIndex(gibModel(g));

  self.mins = { x: -80, y: -80, z: 0 };
  self.maxs = { x: 80, y: 80, z: 140 };

  self.health = Math.trunc(f(8000 * f(context.health_multiplier || 1)));
  self.max_health = self.health;
  self.gib_health = JORG_GIB_HEALTH;
  self.mass = JORG_MASS;
  self.takedamage = true;

  self.pain = SP_monster_jorg_rerelease_pain(sys);
  self.die = SP_monster_jorg_rerelease_die(sys);

  const mi = self.monsterinfo;
  mi.stand = jorg_stand;
  mi.walk = jorg_walk;
  mi.run = jorg_run;
  mi.dodge = undefined;
  mi.attack = jorg_attack;
  mi.search = jorg_search;
  mi.melee = undefined;
  mi.sight = undefined;
  mi.checkattack = SP_monster_jorg_rerelease_checkattack;
  mi.setskin = jorg_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, jorg_move_stand, sys);
  mi.scale = 1;

  walkmonster_start(self, sys);
  mi.aiflags |= AIFlags.IgnoreShots;
  mi.double_trouble = true;
}

export function SP_monster_jorg(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    if (sys.deathmatch) {
      context.free(self);
      return;
    }

    sys.soundIndex('boss3/bs3pain1.wav');
    sys.soundIndex('boss3/bs3pain2.wav');
    sys.soundIndex('boss3/bs3pain3.wav');
    sys.soundIndex('boss3/bs3deth1.wav');
    sys.soundIndex('boss3/bs3atck1.wav');
    sys.soundIndex('boss3/bs3atck2.wav');
    sys.soundIndex('boss3/bs3srch1.wav');
    sys.soundIndex('boss3/bs3srch2.wav');
    sys.soundIndex('boss3/bs3srch3.wav');
    sys.soundIndex('boss3/bs3idle1.wav');
    sys.soundIndex('boss3/step1.wav');
    sys.soundIndex('boss3/step2.wav');
    sys.soundIndex('boss3/xfire.wav');
    sys.soundIndex('boss3/d_hit.wav');

    MakronPrecache(sys);

    self.classname = 'monster_jorg';
    self.movetype = MoveType.Step;
    self.solid = Solid.BoundingBox;
    self.model = 'models/monsters/boss3/rider/tris.md2';
    self.modelindex = sys.modelIndex('models/monsters/boss3/rider/tris.md2');
    self.modelindex2 = sys.modelIndex('models/monsters/boss3/jorg/tris.md2');
    self.mins = { x: -80, y: -80, z: 0 };
    self.maxs = { x: 80, y: 80, z: 140 };

    self.health = context.health_multiplier ? JORG_HEALTH * context.health_multiplier : JORG_HEALTH;
    self.max_health = self.health;
    self.gib_health = JORG_GIB_HEALTH;
    self.mass = JORG_MASS;
    self.takedamage = true;
    self.viewheight = JORG_VIEWHEIGHT;

    self.pain = SP_monster_jorg_pain(sys);
    self.die = SP_monster_jorg_die(sys);
    self.monsterinfo.stand = SP_monster_jorg_stand;
    self.monsterinfo.walk = SP_monster_jorg_walk;
    self.monsterinfo.run = jorg_run_v321;
    self.monsterinfo.dodge = undefined;
    self.monsterinfo.attack = SP_monster_jorg_attack(sys);
    self.monsterinfo.search = SP_monster_jorg_search(sys);
    self.monsterinfo.melee = undefined;
    self.monsterinfo.sight = undefined;
    self.monsterinfo.checkattack = Jorg_CheckAttack_v321;
    sys.linkentity(self);

    self.monsterinfo.current_move = stand_move_v321;
    self.monsterinfo.scale = 1.0;

    walkmonster_start(self, sys);
    return;
  }

  SP_monster_jorg_rerelease(self, context);
}

export function registerJorgSpawns(registry: SpawnRegistry): void {
  registry.register('monster_jorg', SP_monster_jorg);
}

// Callbacks entities hold, named so a save can restore them.
const MakronToss_v321_think = bound('entities/monsters/jorg:MakronToss_v321_think', (sys: EntitySystem): NonNullable<Entity['think']> => (spawned, s) => MakronSpawn_v321(spawned, s ?? sys));
const SP_monster_jorg_rerelease_pain = bound('entities/monsters/jorg:SP_monster_jorg_rerelease_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => jorg_pain(s, damage, mod, sys));
const SP_monster_jorg_rerelease_die = bound('entities/monsters/jorg:SP_monster_jorg_rerelease_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s) => jorg_die(s, sys));
const SP_monster_jorg_rerelease_checkattack = saveable<NonNullable<MonsterInfo['checkattack']>>('entities/monsters/jorg:SP_monster_jorg_rerelease_checkattack', (s, system) => M_CheckAttack_Base(s, system, f(0.4), f(0.8), f(0.4), f(0.2), 0, 0));
const SP_monster_jorg_pain = bound('entities/monsters/jorg:SP_monster_jorg_pain', (sys: EntitySystem): PainCallback => (ent, other, kick, dmg) => jorg_pain_v321(ent, other, kick, dmg, sys));
const SP_monster_jorg_die = bound('entities/monsters/jorg:SP_monster_jorg_die', (sys: EntitySystem): NonNullable<Entity['die']> => (ent) => jorg_die_v321(ent, sys));
const SP_monster_jorg_stand = saveable<NonNullable<MonsterInfo['stand']>>('entities/monsters/jorg:SP_monster_jorg_stand', (ent) => {
      ent.monsterinfo.current_move = stand_move_v321;
    });
const SP_monster_jorg_walk = saveable<NonNullable<MonsterInfo['walk']>>('entities/monsters/jorg:SP_monster_jorg_walk', (ent) => {
      ent.monsterinfo.current_move = walk_move_v321;
    });
const SP_monster_jorg_attack = bound('entities/monsters/jorg:SP_monster_jorg_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (ent) => jorg_attack_v321(ent, sys));
const SP_monster_jorg_search = bound('entities/monsters/jorg:SP_monster_jorg_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (ent) => jorg_search_v321(ent, sys));

saveables('entities/monsters/jorg', { monster_ai_stand, monster_ai_walk, monster_ai_run, monster_ai_charge, monster_ai_move, jorg_idle_v321, jorg_step_left_v321, jorg_step_right_v321, jorg_run_v321, jorg_attack1_v321, jorg_reattack1_v321, jorg_firebullet_v321, jorg_bfg_v321, jorg_dead_v321, Jorg_CheckAttack_v321, MakronToss_v321, jorg_idle, jorg_death_hit, jorg_step_left, jorg_step_right, jorg_search, jorg_stand, jorg_walk, jorg_run, runEnd, jorg_reattack1, jorg_attack1, jorg_setskin, jorgBFG, jorg_firebullet, jorg_attack, jorg_dead, SP_monster_jorg, stand_move_v321, walk_move_v321, run_move_v321, attack1_start_move_v321, attack1_move_v321, attack1_end_move_v321, attack2_move_v321, pain1_move_v321, pain2_move_v321, pain3_move_v321, death_move_v321, jorg_move_stand, jorg_move_run, jorg_move_walk, jorg_move_pain3, jorg_move_pain2, jorg_move_pain1, jorg_move_death, jorg_move_attack2, jorg_move_start_attack1, jorg_move_attack1, jorg_move_end_attack1 });

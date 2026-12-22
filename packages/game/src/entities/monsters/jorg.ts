import { walkmonster_start } from '../../ai/monsterStart.js';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  AIFlags,
  AttackState,
  monster_think,
} from '../../ai/index.js';
import {
  DeadFlag,
  Entity,
  MonsterFrame,
  MonsterMove,
  MoveType,
  ServerFlags,
  Solid,
  EntityFlags,
  PainCallback,
  MonsterAction,
} from '../entity.js';
import type { EntitySystem } from '../system.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { throwGibs } from '../gibs.js';
import { monster_fire_bullet_v2, monster_fire_bfg } from './attack.js';
import { MZ2 as MZ2_321, monster_flash_offset as monster_flash_offset321 } from './flash321.js';
import {
  BossExplode321,
  DEFAULT_BULLET_HSPREAD,
  DEFAULT_BULLET_VSPREAD,
  M_ProjectFlashSource,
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
  SoundChannel,
  normalizeVec3,
  subtractVec3,
  Vec3,
  scaleVec3,
  addVec3,
  ZERO_VEC3,
  lengthVec3,
  vectorToYaw,
} from '@quake2ts/shared';
import { DamageMod } from '../../combat/damageMods.js';
import { visible as visible_ai } from '../../ai/g_ai.js';
import { vectoyaw } from '../../ai/m_move.js';
import { visible, rangeTo } from '../../ai/perception.js';
import { PredictAim } from '../../ai/rogue.js';
import { fAngleVectors, fma3, fnormalized, fscale, fsub } from '../../fvec.js';

const MONSTER_TICK = 0.1;

// Constants - Source: game/m_boss31.c
const JORG_HEALTH = 3000;
const JORG_MASS = 1000;
const JORG_GIB_HEALTH = -2000;
const JORG_VIEWHEIGHT = 25; // Source: full/game/g_monster.c:walkmonster_start_go
const JORG_ATTACK_CHANCE_1 = 0.75; // game/m_boss31.c:380
const JORG_REFIRE_CHANCE = 0.9;
const JORG_PAIN_DAMAGE_THRESHOLD_1 = 50;
const JORG_PAIN_DAMAGE_THRESHOLD_2 = 100;
const JORG_PAIN_CHANCE_LOW = 0.6;
const JORG_PAIN_CHANCE_ATTACK = 0.005;
const JORG_PAIN_CHANCE_HIGH = 0.3;

const JORG_MACHINEGUN_DAMAGE = 6;
const JORG_MACHINEGUN_KICK = 4;
const JORG_MACHINEGUN_HSPREAD = 0.05;
const JORG_MACHINEGUN_VSPREAD = 0.05;

const JORG_BFG_DAMAGE = 50;
const JORG_BFG_SPEED = 300;
const JORG_BFG_KICK = 100;
const JORG_BFG_RADIUS = 200;

const MAKRON_TOSS_SPEED = 400;
const MAKRON_TOSS_Z = 200;
const V321_RANGE_MELEE = 80;
const V321_RANGE_NEAR = 500;
const V321_RANGE_MID = 1000;

// Offsets
const JORG_MACHINEGUN_R1_OFFSET: Vec3 = { x: 40, y: -20, z: 20 }; // Approx
const JORG_MACHINEGUN_L1_OFFSET: Vec3 = { x: 40, y: 20, z: 20 };
const JORG_BFG_OFFSET: Vec3 = { x: 30, y: 0, z: 40 };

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

// Forward declarations
let stand_move: MonsterMove;
let walk_move: MonsterMove;
let run_move: MonsterMove;
let attack1_move: MonsterMove;
let attack1_end_move: MonsterMove;
let attack2_move: MonsterMove;
let pain1_move: MonsterMove;
let pain2_move: MonsterMove;
let pain3_move: MonsterMove;
let death_move: MonsterMove;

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
  ent.think = (spawned, s) => MakronSpawn_v321(spawned, s ?? sys);
  ent.target = self.target;
  ent.origin = { ...self.origin };
}

function jorg_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function jorg_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function jorg_run(self: Entity): void {
  if (self.enemy && self.enemy.health > 0) {
    self.monsterinfo.current_move = run_move;
  } else {
    self.monsterinfo.current_move = stand_move;
  }
}

function jorg_attack(self: Entity, context: EntitySystem): void {
    if (!self.enemy) return;

    // Attack 1: Dual Machineguns
    // Attack 2: BFG

    if (context.rng.frandom() <= JORG_ATTACK_CHANCE_1) {
        // Attack 1
        context.sound(self, 0, 'boss3/bs3atck1.wav', 1, 1, 0);
        self.monsterinfo.current_move = attack1_move; // Using start_attack1 logic from C
    } else {
        // Attack 2
        context.sound(self, 0, 'boss3/bs3atck2.wav', 1, 1, 0);
        self.monsterinfo.current_move = attack2_move;
    }
}

function jorg_reattack1(self: Entity, context: EntitySystem): void {
    const traceFn = (start: Vec3, mins: Vec3 | null, maxs: Vec3 | null, end: Vec3, ignore: Entity | null, mask: number) => {
        const tr = context.trace(start, mins, maxs, end, ignore, mask);
        return { fraction: tr.fraction, ent: tr.ent };
    };

    if (self.enemy && visible(self, self.enemy, traceFn)) {
        if (context.rng.frandom() < JORG_REFIRE_CHANCE) {
            self.monsterinfo.current_move = attack1_move; // Re-loop attack1
        } else {
            self.monsterinfo.current_move = attack1_end_move;
        }
    } else {
        self.monsterinfo.current_move = attack1_end_move;
    }
}

function getProjectedOffset(self: Entity, offset: Vec3): Vec3 {
    const { forward, right, up } = fAngleVectors(self.angles);
    const start = { ...self.origin };

    const x = scaleVec3(forward, offset.x);
    const y = scaleVec3(right, offset.y);
    const z = scaleVec3(up, offset.z);

    return addVec3(addVec3(addVec3(start, x), y), z);
}

function jorg_fire_bullet(self: Entity, context: EntitySystem): void {
    if (!self.enemy) return;

    // Fire left
    const startL = getProjectedOffset(self, JORG_MACHINEGUN_L1_OFFSET);
    const { aimdir: dirL } = PredictAim(context, self, self.enemy, startL, 0, false, 0.2);
    monster_fire_bullet_v2(self, startL, dirL, JORG_MACHINEGUN_DAMAGE, JORG_MACHINEGUN_KICK, JORG_MACHINEGUN_HSPREAD, JORG_MACHINEGUN_VSPREAD, 0, context, DamageMod.MACHINEGUN);

    // Fire right
    const startR = getProjectedOffset(self, JORG_MACHINEGUN_R1_OFFSET);
    const { aimdir: dirR } = PredictAim(context, self, self.enemy, startR, 0, false, -0.2);
    monster_fire_bullet_v2(self, startR, dirR, JORG_MACHINEGUN_DAMAGE, JORG_MACHINEGUN_KICK, JORG_MACHINEGUN_HSPREAD, JORG_MACHINEGUN_VSPREAD, 0, context, DamageMod.MACHINEGUN);
}

function jorg_fire_bfg(self: Entity, context: EntitySystem): void {
    if (!self.enemy) return;

    const start = getProjectedOffset(self, JORG_BFG_OFFSET);
    const target = { ...self.enemy.origin };
    target.z += (self.enemy.viewheight || 0);
    const dir = normalizeVec3(subtractVec3(target, start));

    monster_fire_bfg(self, start, dir, JORG_BFG_DAMAGE, JORG_BFG_SPEED, JORG_BFG_KICK, JORG_BFG_RADIUS, 0, context);
}

function jorg_pain(self: Entity, other: Entity | null, kick: number, damage: number, context: EntitySystem): void {
    if (self.health < (Math.trunc(self.max_health / 2))) {
      self.skin = 1;
    }

    if (context.timeSeconds < (self.pain_finished_time || 0)) return;

    if (damage <= 40 && context.rng.frandom() <= JORG_PAIN_CHANCE_LOW) return;

    // Lessen chance if attacking
    // Simplified: just check if in attack move
    if (self.monsterinfo.current_move === attack1_move || self.monsterinfo.current_move === attack2_move) {
        if (context.rng.frandom() > JORG_PAIN_CHANCE_ATTACK) return;
    }

    self.pain_finished_time = context.timeSeconds + 3.0;

    if (damage <= JORG_PAIN_DAMAGE_THRESHOLD_1) {
        context.engine.sound?.(self, 0, 'boss3/bs3pain1.wav', 1, 1, 0);
        self.monsterinfo.current_move = pain1_move;
    } else if (damage <= JORG_PAIN_DAMAGE_THRESHOLD_2) {
        context.engine.sound?.(self, 0, 'boss3/bs3pain2.wav', 1, 1, 0);
        self.monsterinfo.current_move = pain2_move;
    } else {
        if (context.rng.frandom() <= JORG_PAIN_CHANCE_HIGH) {
            context.engine.sound?.(self, 0, 'boss3/bs3pain3.wav', 1, 1, 0);
            self.monsterinfo.current_move = pain3_move;
        }
    }
}

function jorg_die(self: Entity, context: EntitySystem): void {
  context.engine.sound?.(self, 0, 'boss3/bs3deth1.wav', 1, 1, 0);
  self.monsterinfo.current_move = death_move;
}

function jorg_dead(self: Entity): void {
    // Spawn Makron?
    // In original, MakronToss spawns Makron.
    // For now, just mark dead.
    self.monsterinfo.nextframe = death_move.lastframe;
    self.nextthink = -1;
}

function makron_toss(self: Entity, context: EntitySystem): void {
    const makron = context.spawn();
    makron.classname = 'monster_makron';
    makron.origin = { ...self.origin };
    makron.target = self.target;
    makron.enemy = self.enemy;

    // Use SP_monster_makron to initialize
    const spawnContext: SpawnContext = {
      keyValues: {},
      entities: context,
      health_multiplier: 1,
      warn: () => {},
      free: (e) => context.free(e)
    };

    SP_monster_makron(makron, spawnContext);

    // Jump at player
    if (makron.enemy && makron.enemy.health > 0) {
        const vec = subtractVec3(makron.enemy.origin, makron.origin);
        makron.angles = { ...makron.angles, y: vectorToYaw(vec) };
        const dir = normalizeVec3(vec);
        // We cannot assign directly to readonly properties of Vec3
        const vel = scaleVec3(dir, MAKRON_TOSS_SPEED);
        makron.velocity = { x: vel.x, y: vel.y, z: MAKRON_TOSS_Z };
        // For physics to update, we need to ensure velocity is used
        // Typically gravity/physics runs every frame.
        // Also ensure groundentity is cleared
        makron.groundentity = null;

        if (makron.monsterinfo.sight) {
            makron.monsterinfo.sight(makron, makron.enemy);
        }
        // Force frame to active01 if needed, or rely on sight logic
        // self->s.frame = self->monsterinfo.nextframe = FRAME_active01;
        // We'll let standard sight logic handle animation transition if possible,
        // or force it if needed. SP_monster_makron sets sight_move as current.
    }
}

// Use local type to break inference loop or type check confusion
type LocalMonsterAction = (self: Entity, context: EntitySystem) => void;

// Frames
// Stand: 51 frames
const stand_frames: MonsterFrame[] = Array.from({ length: 51 }, () => ({ ai: monster_ai_stand, dist: 0 }));
stand_move = { firstframe: 0, lastframe: 50, frames: stand_frames, endfunc: jorg_stand };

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

// Walk: 14 frames
const walk_frames: MonsterFrame[] = Array.from({ length: 14 }, () => ({ ai: monster_ai_walk, dist: 10 }));
walk_move = { firstframe: 51, lastframe: 64, frames: walk_frames, endfunc: jorg_walk };

// Run: 14 frames (same as walk basically)
const run_frames: MonsterFrame[] = Array.from({ length: 14 }, () => ({ ai: monster_ai_run, dist: 10 }));
run_move = { firstframe: 51, lastframe: 64, frames: run_frames, endfunc: jorg_run };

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

const finishToRun = (self: Entity, context: EntitySystem): void => {
  (self.monsterinfo.run ?? jorg_run)(self, context);
};

// Attack 1 Start: 8 frames
const attack1_start_frames: MonsterFrame[] = Array.from({ length: 8 }, () => ({ ai: monster_ai_charge, dist: 0 }));
const attack1_start_move: MonsterMove = { firstframe: 65, lastframe: 72, frames: attack1_start_frames, endfunc: null }; // Chains to attack1

// Attack 1 Loop: 6 frames
const attack1_frames: MonsterFrame[] = Array.from({ length: 6 }, () => ({ ai: monster_ai_charge, dist: 0, think: jorg_fire_bullet }));
attack1_move = { firstframe: 73, lastframe: 78, frames: attack1_frames, endfunc: jorg_reattack1 };
// Link start to loop manually in logic or via 'endfunc' trick if needed.
// C code: jorg_attack sets currentmove to start_attack1. start_attack1 endfunc calls jorg_attack1.
attack1_start_move.endfunc = (self) => { self.monsterinfo.current_move = attack1_move; };


// Attack 1 End: 4 frames
const attack1_end_frames: MonsterFrame[] = Array.from({ length: 4 }, () => ({ ai: monster_ai_move, dist: 0 }));
attack1_end_move = { firstframe: 79, lastframe: 82, frames: attack1_end_frames, endfunc: finishToRun };

// Attack 2 (BFG): 13 frames
const attack2_frames: MonsterFrame[] = Array.from({ length: 13 }, (_, i) => ({
    ai: monster_ai_charge,
    dist: 0,
    think: (i === 6) ? jorg_fire_bfg : null
}));
attack2_move = { firstframe: 83, lastframe: 95, frames: attack2_frames, endfunc: finishToRun };

// Pain 1: 3 frames
const pain1_frames: MonsterFrame[] = Array.from({ length: 3 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain1_move = { firstframe: 96, lastframe: 98, frames: pain1_frames, endfunc: finishToRun };

// Pain 2: 3 frames
const pain2_frames: MonsterFrame[] = Array.from({ length: 3 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain2_move = { firstframe: 99, lastframe: 101, frames: pain2_frames, endfunc: finishToRun };

// Pain 3: 25 frames
const pain3_frames: MonsterFrame[] = Array.from({ length: 25 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain3_move = { firstframe: 102, lastframe: 126, frames: pain3_frames, endfunc: finishToRun };

// Death: 50 frames
const death_frames: MonsterFrame[] = Array.from({ length: 50 }, (_, i) => ({
    ai: monster_ai_move,
    dist: 0,
    think: ((i === 49) ? ((self: Entity, ctx: EntitySystem) => { /* BossExplode? */ }) : ((i === 48) ? makron_toss : null)) as LocalMonsterAction | null
}));
death_move = { firstframe: 127, lastframe: 176, frames: death_frames, endfunc: jorg_dead };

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

    self.pain = (ent, other, kick, dmg) => jorg_pain_v321(ent, other, kick, dmg, sys);
    self.die = (ent) => jorg_die_v321(ent, sys);
    self.monsterinfo.stand = (ent) => {
      ent.monsterinfo.current_move = stand_move_v321;
    };
    self.monsterinfo.walk = (ent) => {
      ent.monsterinfo.current_move = walk_move_v321;
    };
    self.monsterinfo.run = jorg_run_v321;
    self.monsterinfo.dodge = undefined;
    self.monsterinfo.attack = (ent) => jorg_attack_v321(ent, sys);
    self.monsterinfo.search = (ent) => jorg_search_v321(ent, sys);
    self.monsterinfo.melee = undefined;
    self.monsterinfo.sight = undefined;
    self.monsterinfo.checkattack = Jorg_CheckAttack_v321;
    sys.linkentity(self);

    self.monsterinfo.current_move = stand_move_v321;
    self.monsterinfo.scale = 1.0;

    walkmonster_start(self, sys);
    return;
  }

  self.classname = 'monster_jorg';
  // Jorg is the mech, Rider is the attachment. Main entity uses Mech model?
  // C code: self->s.modelindex = gi.modelindex ("models/monsters/boss3/jorg/tris.md2");
  self.model = 'models/monsters/boss3/jorg/tris.md2';
  // self.model2 = 'models/monsters/boss3/rider/tris.md2'; // The rider

  // context.precacheModel('models/monsters/boss3/jorg/tris.md2');
  // ... remove precacheModel ...

  self.mins = { x: -80, y: -80, z: 0 };
  self.maxs = { x: 80, y: 80, z: 140 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  if (context.health_multiplier) {
    self.health = JORG_HEALTH * context.health_multiplier;
  } else {
    self.health = JORG_HEALTH;
  }
  self.max_health = self.health;
  self.mass = JORG_MASS;
  self.takedamage = true;
  self.viewheight = JORG_VIEWHEIGHT;

  self.pain = (ent, other, kick, dmg) => jorg_pain(ent, other, kick, dmg, context.entities);
  self.die = (self, inflictor, attacker, damage, point) => {
    self.deadflag = DeadFlag.Dead;
    self.solid = Solid.Not;

    // Check for gibs? C code allows gibbing (-2000 health)
    if (self.health < JORG_GIB_HEALTH) {
        throwGibs(context.entities, self.origin, damage);
        context.entities.free(self);
        return;
    }

    jorg_die(self, context.entities);
  };

  self.monsterinfo.attack = (ent) => jorg_attack(ent, context.entities);
  self.monsterinfo.sight = (self, other) => {
      context.entities.sound?.(self, 0, 'boss3/sight1.wav', 1, 1, 0);
  };

  if (context.entities.ruleset === 'v321') {
    self.monsterinfo.stand = (ent) => {
      ent.monsterinfo.current_move = stand_move_v321;
    };
    self.monsterinfo.walk = (ent) => {
      ent.monsterinfo.current_move = walk_move_v321;
    };
    self.monsterinfo.run = (ent) => {
      ent.monsterinfo.current_move = (ent.monsterinfo.aiflags & AIFlags.StandGround) ? stand_move_v321 : run_move_v321;
    };
    self.monsterinfo.stand(self, context.entities);
    walkmonster_start(self, context.entities);
  } else {
    self.monsterinfo.stand = jorg_stand;
    self.monsterinfo.walk = jorg_walk;
    self.monsterinfo.run = jorg_run;
    walkmonster_start(self, context.entities);
    jorg_stand(self);
  }
}

export function registerJorgSpawns(registry: SpawnRegistry): void {
  registry.register('monster_jorg', SP_monster_jorg);
}

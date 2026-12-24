/** 3.21's floater (m_float.c). The rerelease's is in floater.ts. */
import { flymonster_start } from '../../ai/monsterStart.js';
import {
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  monster_think,
} from '../../ai/index.js';
import { AIFlags } from '../../ai/constants.js';
import {
  Entity,
  MonsterFrame,
  MonsterMove,
  MoveType,
  Solid,
  EntityFlags
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { fire_hit, M_ProjectFlashSource, MELEE_DISTANCE_321, monster_fire_blaster } from './support.js';
import { MulticastType } from '../../imports.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { EntityEffects, ServerCommand, TempEntity, Vec3, ZERO_VEC3 } from '@quake2ts/shared';
import { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, fnormalized, fsub } from '../../fvec.js';
import type { EntitySystem } from '../system.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const MONSTER_TICK = 0.1;

// Wrappers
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
let stand2_move: MonsterMove;
let disguise_move: MonsterMove;

function floater_stand(self: Entity, context?: any): void {
  if (self.monsterinfo.current_move === disguise_move) {
    self.monsterinfo.current_move = disguise_move;
  } else if (context?.rng ? context.rng.frandom() <= 0.5 : true) {
    self.monsterinfo.current_move = stand_move;
  } else {
    self.monsterinfo.current_move = stand2_move;
  }
}

function floater_walk(self: Entity, context?: EntitySystem): void {
  self.monsterinfo.current_move = walk_move_v321;
}

function floater_attack_v321(self: Entity): void {
  self.monsterinfo.current_move = attack1_move_v321;
}

function floater_fire_blaster_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;

  const effect = self.frame === 34 || self.frame === 37 ? EntityEffects.HyperBlaster : 0;
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.FLOAT_BLASTER_1]!, forward, right, sys);
  const end: Vec3 = {
    x: self.enemy.origin.x,
    y: self.enemy.origin.y,
    z: Math.fround(self.enemy.origin.z + self.enemy.viewheight),
  };
  const dir = fnormalized(fsub(end, start));

  monster_fire_blaster(self, start, dir, 1, 1000, MZ2.FLOAT_BLASTER_1, effect, sys);
}

// Frames
// Stand (FRAME_stand101..FRAME_stand152 = 144..195, FRAME_stand201..FRAME_stand252 = 196..247)
const stand_frames: MonsterFrame[] = Array.from({ length: 52 }, () => ({
  ai: monster_ai_stand,
  dist: 0,
}));

stand_move = {
  firstframe: 144,
  lastframe: 195,
  frames: stand_frames,
  endfunc: null,
};

const stand2_frames: MonsterFrame[] = Array.from({ length: 52 }, () => ({
  ai: monster_ai_stand,
  dist: 0,
}));

stand2_move = {
  firstframe: 196,
  lastframe: 247,
  frames: stand2_frames,
  endfunc: null,
};

const disguise_frames: MonsterFrame[] = [
  { ai: monster_ai_stand, dist: 0 },
];

disguise_move = {
  firstframe: 0,
  lastframe: 0,
  frames: disguise_frames,
  endfunc: null,
};

// v3.21 m_float.c has separate walk/run tables, both sharing the stand1
// animation range. They must not fall back to the generic animation-zero move
// when this floater acquires a path-corner target.
const walk_move_v321: MonsterMove = {
  firstframe: 144,
  lastframe: 195,
  frames: Array.from({ length: 52 }, () => ({ ai: monster_ai_walk, dist: 5 })),
  endfunc: null,
};

const run_move_v321: MonsterMove = {
  firstframe: 144,
  lastframe: 195,
  frames: Array.from({ length: 52 }, () => ({ ai: monster_ai_run, dist: 13 })),
  endfunc: null,
};

function floater_run_v321(self: Entity, context: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) {
    self.monsterinfo.current_move = stand_move;
  } else {
    self.monsterinfo.current_move = run_move_v321;
  }
}

// Attack
// v3.21 m_float.c:240-256 (FRAME_attak101..FRAME_attak114)
const attack1_frames_v321: MonsterFrame[] = Array.from({ length: 14 }, (_, i) => ({
  ai: monster_ai_charge,
  dist: 0,
  think: i >= 3 && i <= 9 ? floater_fire_blaster_v321 : null,
}));

const attack1_move_v321: MonsterMove = {
  firstframe: 31,
  lastframe: 44,
  frames: attack1_frames_v321,
  endfunc: floater_run_v321,
};

// v3.21 m_float.c:516-564 (floater_wham, floater_zap, floater_melee)
function floater_wham_v321(self: Entity, sys: EntitySystem): void {
  const aim: Vec3 = { x: MELEE_DISTANCE_321, y: 0, z: 0 };
  sys.sound?.(self, 1, 'floater/fltatck3.wav', 1, 1, 0);
  fire_hit(self, aim, 5 + (sys.rng.irandomUint32() % 6), -50, sys);
}

function floater_zap_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;

  const dir = fsub(self.enemy.origin, self.origin);
  const { forward, right } = fAngleVectors(self.angles);
  const offset: Vec3 = { x: Math.fround(18.5), y: Math.fround(-0.9), z: 10 };
  const origin = M_ProjectFlashSource(self, offset, forward, right, sys);

  sys.sound?.(self, 1, 'floater/fltatck2.wav', 1, 1, 0);
  sys.multicast(origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SPLASH, 32, origin, dir, 1);

  T_Damage(
    self.enemy as unknown as Damageable,
    self as unknown as Damageable,
    self as unknown as Damageable,
    dir,
    self.enemy.origin,
    ZERO_VEC3,
    5 + (sys.rng.irandomUint32() % 6),
    -10,
    DamageFlags.ENERGY,
    DamageMod.UNKNOWN,
    sys.timeSeconds,
    sys.multicast.bind(sys),
    undefined,
    sys,
  );
}

// v3.21 m_float.c:258-323 (FRAME_attak201..225, FRAME_attak301..334)
const attack2_frames_v321: MonsterFrame[] = Array.from({ length: 25 }, (_, i) => ({
  ai: monster_ai_charge,
  dist: 0,
  think: i === 11 ? floater_wham_v321 : null,
}));

const attack2_move_v321: MonsterMove = {
  firstframe: 45,
  lastframe: 69,
  frames: attack2_frames_v321,
  endfunc: floater_run_v321,
};

const attack3_frames_v321: MonsterFrame[] = Array.from({ length: 34 }, (_, i) => ({
  ai: monster_ai_charge,
  dist: 0,
  think: i === 8 ? floater_zap_v321 : null,
}));

const attack3_move_v321: MonsterMove = {
  firstframe: 70,
  lastframe: 103,
  frames: attack3_frames_v321,
  endfunc: floater_run_v321,
};

function floater_melee_v321(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < 0.5) {
    self.monsterinfo.current_move = attack3_move_v321;
  } else {
    self.monsterinfo.current_move = attack2_move_v321;
  }
}

// Pain
// v3.21 m_float.c:346-369 (FRAME_pain101..FRAME_pain107, FRAME_pain201..FRAME_pain208)
const pain1_move_v321: MonsterMove = {
  firstframe: 117,
  lastframe: 123,
  frames: Array.from({ length: 7 }, () => ({ ai: monster_ai_move, dist: 0 })),
  endfunc: floater_run_v321,
};

const pain2_move_v321: MonsterMove = {
  firstframe: 124,
  lastframe: 131,
  frames: Array.from({ length: 8 }, () => ({ ai: monster_ai_move, dist: 0 })),
  endfunc: floater_run_v321,
};

export function SP_monster_floater321(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  self.classname = 'monster_floater';

  sys.soundIndex('floater/fltatck2.wav');
  sys.soundIndex('floater/fltatck3.wav');
  sys.soundIndex('floater/fltdeth1.wav');
  sys.soundIndex('floater/fltidle1.wav');
  sys.soundIndex('floater/fltpain1.wav');
  sys.soundIndex('floater/fltpain2.wav');
  sys.soundIndex('floater/fltsght1.wav');
  sys.soundIndex('floater/fltatck1.wav');

  self.monsterinfo.engine_sound = sys.soundIndex('floater/fltsrch1.wav');
  self.model = 'models/monsters/float/tris.md2';
  sys.setModel(self, self.model);
  sys.modelIndex('models/monsters/float/gibs/base.md2');
  sys.modelIndex('models/monsters/float/gibs/gun.md2');
  sys.modelIndex('models/monsters/float/gibs/jar.md2');
  sys.modelIndex('models/monsters/float/gibs/piece.md2');

  self.mins = { x: -24, y: -24, z: -24 };
  self.maxs = { x: 24, y: 24, z: 32 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.health = 200 * context.health_multiplier;
  self.max_health = self.health;
  self.gib_health = -80;
  self.mass = 300;
  self.takedamage = true;
  self.flags |= EntityFlags.Fly;
  self.viewheight = 18;

  self.pain = SP_monster_floater321_pain(sys);

  self.die = SP_monster_floater321_die(sys);

  self.monsterinfo.stand = SP_monster_floater321_stand(sys);
  self.monsterinfo.walk = SP_monster_floater321_walk(sys);
  self.monsterinfo.run = SP_monster_floater321_run(sys);
  self.monsterinfo.attack = floater_attack_v321;
  self.monsterinfo.melee = SP_monster_floater321_melee(sys);
  self.monsterinfo.sight = SP_monster_floater321_sight(sys);
  self.monsterinfo.idle = SP_monster_floater321_idle(sys);

  // Match C++ SP_monster_floater initial stand animation
  if (self.spawnflags & 8) {
    self.monsterinfo.current_move = disguise_move;
  } else if (sys.rng.frandom() <= 0.5) {
    self.monsterinfo.current_move = stand_move;
  } else {
    self.monsterinfo.current_move = stand2_move;
  }
  flymonster_start(self, sys);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_floater321_pain = bound('entities/monsters/floater321:SP_monster_floater321_pain', (sys: EntitySystem): PainCallback => (self, other, kick, damage) => {
    if (self.health < Math.trunc(self.max_health / 2)) {
      self.skin = 1;
    }

    if (sys.timeSeconds < (self.pain_debounce_time ?? 0)) {
      return;
    }

    self.pain_debounce_time = Math.round((sys.timeSeconds + 3) * 1000) / 1000;
    if (sys.skill === 3) {
      return;
    }

    const n = ((sys.rng.irandomUint32() + 1) >>> 0) % 3;
    if (n === 0) {
      sys.sound?.(self, 2, 'floater/fltpain1.wav', 1, 1, 0);
      self.monsterinfo.current_move = pain1_move_v321;
    } else {
      sys.sound?.(self, 2, 'floater/fltpain2.wav', 1, 1, 0);
      self.monsterinfo.current_move = pain2_move_v321;
    }
  });
const SP_monster_floater321_die = bound('entities/monsters/floater321:SP_monster_floater321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (self, inflictor, attacker, damage, point) => {
    // m_float.c:602-606
    sys.sound?.(self, 2, 'floater/fltdeth1.wav', 1, 1, 0);
    sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, self.origin);
    sys.free(self);
  });
const SP_monster_floater321_stand = bound('entities/monsters/floater321:SP_monster_floater321_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (ent) => floater_stand(ent, sys));
const SP_monster_floater321_walk = bound('entities/monsters/floater321:SP_monster_floater321_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (ent) => floater_walk(ent, sys));
const SP_monster_floater321_run = bound('entities/monsters/floater321:SP_monster_floater321_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (ent) => floater_run_v321(ent, sys));
const SP_monster_floater321_melee = bound('entities/monsters/floater321:SP_monster_floater321_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (ent) => floater_melee_v321(ent, sys));
const SP_monster_floater321_sight = bound('entities/monsters/floater321:SP_monster_floater321_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (ent) => {
    sys.sound?.(ent, 2, 'floater/fltsght1.wav', 1, 1, 0);
  });
const SP_monster_floater321_idle = bound('entities/monsters/floater321:SP_monster_floater321_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (ent) => {
    sys.sound?.(ent, 2, 'floater/fltidle1.wav', 1, 2, 0);
  });

saveables('entities/monsters/floater321', { monster_ai_stand, monster_ai_walk, monster_ai_run, monster_ai_charge, monster_ai_move, floater_attack_v321, floater_fire_blaster_v321, floater_run_v321, floater_wham_v321, floater_zap_v321, stand_move, stand2_move, disguise_move, walk_move_v321, run_move_v321, attack1_move_v321, attack2_move_v321, attack3_move_v321, pain1_move_v321, pain2_move_v321 });

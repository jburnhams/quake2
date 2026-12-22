import { walkmonster_start } from '../../ai/monsterStart.js';
import {
  AIFlags,
  AttackState,
  ai_charge,
  ai_move,
  ai_run,
  ai_stand,
  ai_walk,
  monster_think,
} from '../../ai/index.js';
import { vectoyaw } from '../../ai/m_move.js';
import {
  DeadFlag,
  Entity,
  EntityFlags,
  MonsterFrame,
  MonsterMove,
  MoveType,
  ServerFlags,
  Solid,
  PainCallback
} from '../entity.js';
import { SpawnContext, SpawnRegistry } from '../spawn.js';
import { throwGibs } from '../gibs.js';
import { monster_fire_blaster, monster_fire_railgun, monster_fire_bfg } from './attack.js';
import { MZ2 as MZ2_321, monster_flash_offset as monster_flash_offset321 } from './flash321.js';
import {
  GIB_METALLIC,
  GIB_NONE,
  M_ProjectFlashSource,
  ThrowGib321,
  ThrowHead321,
  monster_fire_bfg as monster_fire_bfg_support,
  monster_fire_blaster as monster_fire_blaster_support,
  monster_fire_railgun as monster_fire_railgun_support,
  timeAfter,
} from './support.js';
import {
  ATTN_NONE,
  ATTN_NORM,
  CONTENTS_LAVA,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  EntityEffects,
  SoundChannel,
  normalizeVec3,
  subtractVec3,
  Vec3,
  scaleVec3,
  addVec3,
  ZERO_VEC3,
  lengthVec3,
  vectorToAngles,
} from '@quake2ts/shared';
import { DamageMod } from '../../combat/damageMods.js';
import { visible, rangeTo } from '../../ai/perception.js';
import { EntitySystem } from '../system.js';
import { fAngleVectors, fnormalized, fsub, fvectoangles, vectoangles321 } from '../../fvec.js';

const MONSTER_TICK = 0.1;
const V321_RANGE_MELEE = 80;
const V321_RANGE_NEAR = 500;
const V321_RANGE_MID = 1000;
const MAKRON_VIEWHEIGHT_V321 = 25;
const MAKRON_GIB_HEALTH = -2000;

// m_boss32.h frame indices for classic v3.21
const FRAME_active01 = 188;
const FRAME_active13 = 200;
const FRAME_attak301 = 201;
const FRAME_attak308 = 208;
const FRAME_attak401 = 209;
const FRAME_attak405 = 213;
const FRAME_attak413 = 221;
const FRAME_attak421 = 229;
const FRAME_attak426 = 234;
const FRAME_attak501 = 235;
const FRAME_attak516 = 250;
const FRAME_death201 = 251;
const FRAME_death295 = 345;
const FRAME_pain401 = 379;
const FRAME_pain404 = 382;
const FRAME_pain501 = 383;
const FRAME_pain504 = 386;
const FRAME_pain601 = 387;
const FRAME_pain627 = 413;
const FRAME_stand201 = 414;
const FRAME_stand260 = 473;
const FRAME_walk204 = 477;
const FRAME_walk213 = 486;

// Offsets
const MAKRON_BFG_OFFSET: Vec3 = { x: 30, y: 28, z: 24 };
const MAKRON_BLASTER_OFFSET_1: Vec3 = { x: 26, y: 16, z: 24 }; // And others, calculated dynamically in C
const MAKRON_RAILGUN_OFFSET: Vec3 = { x: 26, y: -14, z: 24 };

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
let walk_move: MonsterMove;
let run_move: MonsterMove;
let attack_bfg_move: MonsterMove;
let attack_hyperblaster_move: MonsterMove;
let attack_railgun_move: MonsterMove;
let pain4_move: MonsterMove;
let pain5_move: MonsterMove;
let pain6_move: MonsterMove;
let death_move: MonsterMove;
let sight_move: MonsterMove;

// Classic v3.21 moves (m_boss32.c)
let stand_move_v321: MonsterMove;
let walk_move_v321: MonsterMove;
let run_move_v321: MonsterMove;
let attack3_move_v321: MonsterMove;
let attack4_move_v321: MonsterMove;
let attack5_move_v321: MonsterMove;
let pain4_move_v321: MonsterMove;
let pain5_move_v321: MonsterMove;
let pain6_move_v321: MonsterMove;
let death2_move_v321: MonsterMove;
let sight_move_v321: MonsterMove;

/** MakronPrecache (3.21 m_boss32.c:808-826). */
export function MakronPrecache(sys: EntitySystem): void {
  sys.soundIndex('makron/pain3.wav');
  sys.soundIndex('makron/pain2.wav');
  sys.soundIndex('makron/pain1.wav');
  sys.soundIndex('makron/death.wav');
  sys.soundIndex('makron/step1.wav');
  sys.soundIndex('makron/step2.wav');
  sys.soundIndex('makron/bfg_fire.wav');
  sys.soundIndex('makron/brain1.wav');
  sys.soundIndex('makron/rail_up.wav');
  sys.soundIndex('makron/popup.wav');
  sys.soundIndex('makron/voice4.wav');
  sys.soundIndex('makron/voice3.wav');
  sys.soundIndex('makron/voice.wav');
  sys.soundIndex('makron/bhit.wav');
  sys.modelIndex('models/monsters/boss3/rider/tris.md2');
}

function makron_taunt_v321(self: Entity, sys: EntitySystem): void {
  const r = sys.rng.frandom();
  const snd = r <= 0.3 ? 'makron/voice4.wav' : r <= 0.6 ? 'makron/voice3.wav' : 'makron/voice.wav';
  sys.sound(self, SoundChannel.Auto, snd, 1, ATTN_NONE, 0);
}

function makron_hit_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Auto, 'makron/bhit.wav', 1, ATTN_NONE, 0);
}

function makron_popup_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Body, 'makron/popup.wav', 1, ATTN_NONE, 0);
}

function makron_step_left_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Body, 'makron/step1.wav', 1, ATTN_NORM, 0);
}

function makron_step_right_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Body, 'makron/step2.wav', 1, ATTN_NORM, 0);
}

function makron_brainsplorch_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Voice, 'makron/brain1.wav', 1, ATTN_NORM, 0);
}

function makron_prerailgun_v321(self: Entity, sys: EntitySystem): void {
  sys.sound(self, SoundChannel.Weapon, 'makron/rail_up.wav', 1, ATTN_NORM, 0);
}

function makron_stand_v321(self: Entity): void {
  self.monsterinfo.current_move = stand_move_v321;
}

function makron_walk_v321(self: Entity): void {
  self.monsterinfo.current_move = walk_move_v321;
}

function makron_run_v321(self: Entity): void {
  self.monsterinfo.current_move = (self.monsterinfo.aiflags & AIFlags.StandGround) ? stand_move_v321 : run_move_v321;
}

function makron_attack_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  const r = sys.rng.frandom();
  if (r <= 0.3) self.monsterinfo.current_move = attack3_move_v321;
  else if (r <= 0.6) self.monsterinfo.current_move = attack4_move_v321;
  else self.monsterinfo.current_move = attack5_move_v321;
}

function makron_bfg_v321(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset321[MZ2_321.MAKRON_BFG]!, forward, right, sys);
  const vec: Vec3 = {
    x: self.enemy.origin.x,
    y: self.enemy.origin.y,
    z: Math.fround(self.enemy.origin.z + self.enemy.viewheight),
  };
  const dir = fnormalized(fsub(vec, start));
  sys.sound(self, SoundChannel.Voice, 'makron/bfg_fire.wav', 1, ATTN_NORM, 0);
  monster_fire_bfg_support(self, start, dir, 50, 300, 100, 300, MZ2_321.MAKRON_BFG, sys);
}

function makron_saveloc_v321(self: Entity): void {
  if (!self.enemy) return;
  self.pos1 = {
    x: self.enemy.origin.x,
    y: self.enemy.origin.y,
    z: Math.fround(self.enemy.origin.z + self.enemy.viewheight),
  };
}

function makron_railgun_v321(self: Entity, sys: EntitySystem): void {
  if (!self.pos1) return;
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset321[MZ2_321.MAKRON_RAILGUN_1]!, forward, right, sys);
  const dir = fnormalized(fsub(self.pos1, start));
  monster_fire_railgun_support(self, start, dir, 50, 100, MZ2_321.MAKRON_RAILGUN_1, sys);
}

function makron_hyperblaster_v321(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const flashNumber = MZ2_321.MAKRON_BLASTER_1 + (self.frame - FRAME_attak405);
  const offset = monster_flash_offset321[flashNumber] ?? monster_flash_offset321[MZ2_321.MAKRON_BLASTER_1]!;
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, offset, forward, right, sys);

  let dirX = 0;
  if (self.enemy) {
    const target: Vec3 = {
      x: self.enemy.origin.x,
      y: self.enemy.origin.y,
      z: f(self.enemy.origin.z + self.enemy.viewheight),
    };
    dirX = vectoangles321(fsub(target, start)).x;
  }
  const dirY = self.frame <= FRAME_attak413
    ? f(self.angles.y - 10 * (self.frame - FRAME_attak413))
    : f(self.angles.y + 10 * (self.frame - FRAME_attak421));

  const fireDir = fAngleVectors({ x: dirX, y: dirY, z: 0 }).forward;
  // m_boss32.c:588 passes MZ2_MAKRON_BLASTER_1 as flashtype regardless of frame
  monster_fire_blaster_support(self, start, fireDir, 15, 1000, MZ2_321.MAKRON_BLASTER_1, EntityEffects.Blaster, sys);
}

function makron_pain_v321(self: Entity, _other: Entity | null, _kick: number, damage: number, sys: EntitySystem): void {
  if (self.health < Math.trunc(self.max_health / 2)) {
    self.skin = 1;
  }

  if (sys.timeSeconds < self.pain_debounce_time) return;

  if (damage <= 25 && sys.rng.frandom() < 0.2) return;

  self.pain_debounce_time = timeAfter(sys, 3000);
  if (sys.skill === 3) return;

  if (damage <= 40) {
    sys.sound(self, SoundChannel.Voice, 'makron/pain3.wav', 1, ATTN_NONE, 0);
    self.monsterinfo.current_move = pain4_move_v321;
  } else if (damage <= 110) {
    sys.sound(self, SoundChannel.Voice, 'makron/pain2.wav', 1, ATTN_NONE, 0);
    self.monsterinfo.current_move = pain5_move_v321;
  } else if (damage <= 150) {
    // Classic dangling else from m_boss32.c:624-635:
    // else binds to `if (random() <= 0.45)`, so damage > 150 does nothing.
    if (sys.rng.frandom() <= 0.45) {
      sys.sound(self, SoundChannel.Voice, 'makron/pain1.wav', 1, ATTN_NONE, 0);
      self.monsterinfo.current_move = pain6_move_v321;
    } else if (sys.rng.frandom() <= 0.35) {
      sys.sound(self, SoundChannel.Voice, 'makron/pain1.wav', 1, ATTN_NONE, 0);
      self.monsterinfo.current_move = pain6_move_v321;
    }
  }
}

function makron_torso_think_v321(self: Entity, sys: EntitySystem): void {
  if (++self.frame < 365) {
    self.nextthink = timeAfter(sys, 100);
  } else {
    self.frame = 346;
    self.nextthink = timeAfter(sys, 100);
  }
}

function makron_torso_v321(ent: Entity, sys: EntitySystem): void {
  ent.movetype = MoveType.None;
  ent.solid = Solid.Not;
  ent.mins = { x: -8, y: -8, z: 0 };
  ent.maxs = { x: 8, y: 8, z: 8 };
  ent.frame = 346;
  ent.model = 'models/monsters/boss3/rider/tris.md2';
  ent.modelindex = sys.modelIndex('models/monsters/boss3/rider/tris.md2');
  ent.think = (e, s) => makron_torso_think_v321(e, s ?? sys);
  ent.nextthink = timeAfter(sys, 200);
  ent.sound = sys.soundIndex('makron/spine.wav');
  sys.linkentity(ent);
}

function makron_dead_v321(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -60, y: -60, z: 0 };
  self.maxs = { x: 60, y: 60, z: 72 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  self.nextthink = 0;
  sys.linkentity(self);
}

function makron_die_v321(self: Entity, damage: number, sys: EntitySystem): void {
  self.sound = 0;
  if (self.health <= (self.gib_health ?? MAKRON_GIB_HEALTH)) {
    sys.sound(self, SoundChannel.Voice, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    ThrowGib321(self, 'models/objects/gibs/sm_meat/tris.md2', damage, GIB_NONE, sys);
    for (let n = 0; n < 4; n++) {
      ThrowGib321(self, 'models/objects/gibs/sm_metal/tris.md2', damage, GIB_METALLIC, sys);
    }
    ThrowHead321(self, 'models/objects/gibs/gear/tris.md2', damage, GIB_METALLIC, sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag === DeadFlag.Dead) return;

  sys.sound(self, SoundChannel.Voice, 'makron/death.wav', 1, ATTN_NONE, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  const tempent = sys.spawn();
  tempent.origin = { x: self.origin.x, y: Math.fround(self.origin.y - 84), z: self.origin.z };
  tempent.angles = { ...self.angles };
  makron_torso_v321(tempent, sys);

  self.monsterinfo.current_move = death2_move_v321;
}

/** Makron_CheckAttack (3.21 m_boss32.c:716-799). */
function Makron_CheckAttack_v321(self: Entity, sys: EntitySystem): boolean {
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

function makron_stand(self: Entity): void {
  self.monsterinfo.current_move = stand_move;
}

function makron_walk(self: Entity): void {
  self.monsterinfo.current_move = walk_move;
}

function makron_run(self: Entity): void {
  if (self.enemy && self.enemy.health > 0) {
    self.monsterinfo.current_move = run_move;
  } else {
    self.monsterinfo.current_move = stand_move;
  }
}

function makron_attack(self: Entity, context: EntitySystem): void {
    if (!self.enemy) return;

    // Attack 3: BFG
    // Attack 4: Hyperblaster
    // Attack 5: Railgun

    const r = context.rng.frandom();

    if (r <= 0.3) {
        self.monsterinfo.current_move = attack_bfg_move;
    } else if (r <= 0.6) {
        self.monsterinfo.current_move = attack_hyperblaster_move;
    } else {
        self.monsterinfo.current_move = attack_railgun_move;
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

function makron_fire_bfg(self: Entity, context: any): void {
    if (!self.enemy) return;

    context.engine.sound?.(self, 0, 'makron/bfg_fire.wav', 1, 1, 0);

    const start = getProjectedOffset(self, MAKRON_BFG_OFFSET);
    const target = { ...self.enemy.origin };
    target.z += (self.enemy.viewheight || 0);
    const dir = normalizeVec3(subtractVec3(target, start));

    monster_fire_bfg(self, start, dir, 50, 300, 100, 300, 0, context);
}

function makron_fire_railgun(self: Entity, context: any): void {
    if (!self.pos1) return; // Need saved aim pos

    context.engine.sound?.(self, 0, 'makron/rail_fire.wav', 1, 1, 0);

    const start = getProjectedOffset(self, MAKRON_RAILGUN_OFFSET);
    const dir = normalizeVec3(subtractVec3(self.pos1, start));

    monster_fire_railgun(self, start, dir, 50, 100, 0, context);
}

function makron_save_loc(self: Entity): void {
    if (!self.enemy) return;
    // Save target position for railgun aim
    self.pos1 = { ...self.enemy.origin };
    // Fix: Assign z properly to pos1
    self.pos1 = { ...self.pos1, z: self.pos1.z + (self.enemy.viewheight || 0) };
}

function makron_fire_hyperblaster(self: Entity, context: any): void {
    context.engine.sound?.(self, 0, 'makron/blaster.wav', 1, 1, 0);

    const start = getProjectedOffset(self, MAKRON_BLASTER_OFFSET_1);

    const relFrame = (self.monsterinfo.nextframe || 0) - attack_hyperblaster_move.firstframe;

    // C Logic Mapping for sweep:
    // 4 to 12: sweep left
    // 13 to 20: sweep right

    let yawDelta = 0;
    // if (relFrame <= 13) { // Not used for now, just commented logic
    //     yawDelta = -10 * (relFrame - 4);
    // } else {
    //     yawDelta = -90 + 10 * (relFrame - 13);
    // }

    let dir: Vec3;
    if (self.enemy) {
        const target = { ...self.enemy.origin };
        target.z += (self.enemy.viewheight || 0);
        const vec = subtractVec3(target, start);
        const baseAngles = fvectoangles(vec);

        // Create a mutable copy
        const enemyAngles = { ...baseAngles };

        // Apply sweep to yaw
        if (relFrame <= 12) {
             enemyAngles.y -= 5 * (relFrame - 4);
        } else {
             enemyAngles.y -= 40 - 5 * (relFrame - 12);
        }

        const forward = fAngleVectors(enemyAngles).forward;
        dir = forward;
    } else {
        const { forward } = fAngleVectors(self.angles);
        dir = forward;
    }

    monster_fire_blaster(self, start, dir, 15, 1000, 0, 0, context, DamageMod.BLASTER);
}


function makron_pain(self: Entity, other: Entity | null, kick: number, damage: number, context: any): void {
    if (self.health < (Math.trunc(self.max_health / 2))) {
      self.skin = 1;
    }

    if (context.timeSeconds < (self.pain_finished_time || 0)) return;

    if (damage <= 25 && context.rng.frandom() < 0.2) return;

    self.pain_finished_time = context.timeSeconds + 3.0;

    if (damage <= 40) {
        context.engine.sound?.(self, 0, 'makron/pain1.wav', 1, 1, 0);
        self.monsterinfo.current_move = pain4_move;
    } else if (damage <= 110) {
        context.engine.sound?.(self, 0, 'makron/pain2.wav', 1, 1, 0);
        self.monsterinfo.current_move = pain5_move;
    } else {
        if (context.rng.frandom() <= 0.45) {
             context.engine.sound?.(self, 0, 'makron/pain3.wav', 1, 1, 0);
             self.monsterinfo.current_move = pain6_move;
        }
    }
}

function makron_torso_think(self: Entity, context: any): void {
    if (++self.frame >= 365)
        self.frame = 346;

    self.nextthink = context.timeSeconds + 0.1;

    // Spin
    // if (self->s.angles[0] > 0) self->s.angles[0] = max(0.f, self->s.angles[0] - 15);
    if (self.angles.x > 0)
        self.angles = { ...self.angles, x: Math.max(0, self.angles.x - 15) };
}

function makron_torso(ent: Entity, context: any): void {
    ent.frame = 346;
    ent.model = 'models/monsters/boss3/rider/tris.md2';
    ent.skin = 1;
    ent.think = makron_torso_think;
    ent.nextthink = context.timeSeconds + 0.1;
    context.sound(ent, 0, 'makron/spine.wav', 1, 1, 0);
    ent.movetype = MoveType.Toss;
    // ent.effects = EF_GIB;

    const { forward, up } = fAngleVectors(ent.angles);

    // ent->velocity += (up * 120);
    // ent->velocity += (forward * -120);
    // ent->s.origin += (forward * -10);

    const vUp = scaleVec3(up, 120);
    const vFwd = scaleVec3(forward, -120);
    ent.velocity = addVec3(addVec3(ent.velocity, vUp), vFwd);
    ent.origin = addVec3(ent.origin, scaleVec3(forward, -10));

    ent.angles = { ...ent.angles, x: 90 };
    ent.avelocity = ZERO_VEC3;

    context.linkentity(ent);
}

function makron_spawn_torso(self: Entity, context: any): void {
    // Mimic ThrowGib logic but for specific entity
    // In original it calls ThrowGib then modifies.
    // We'll spawn a new entity.

    const tempent = context.spawn();
    // Configure basic gib properties if needed, but makron_torso overwrites most.
    tempent.classname = 'makron_torso'; // or gib?
    tempent.origin = { ...self.origin };
    tempent.angles = { ...self.angles };

    // self->maxs[2] -= tempent->maxs[2]; // adjustments
    // tempent->s.origin[2] += self->maxs[2] - 15;
    // Assume standard gib sizes or torso sizes?
    // In jorg/makron models, we might need to adjust origin.
    // Original: self->maxs[2] -= tempent->maxs[2]; tempent->s.origin[2] += self->maxs[2] - 15;

    // For now simple offset
    tempent.origin.z += self.maxs.z - 15;

    makron_torso(tempent, context);
}

function makron_die(self: Entity, context: any): void {
    context.engine.sound?.(self, 0, 'makron/death.wav', 1, 1, 0);

    makron_spawn_torso(self, context);

    self.monsterinfo.current_move = death_move;

    // Resize bounding box
    // self->mins = { -60, -60, 0 }; self->maxs = { 60, 60, 48 };
    self.mins = { x: -60, y: -60, z: 0 };
    self.maxs = { x: 60, y: 60, z: 48 };
}

function makron_dead(self: Entity): void {
    self.monsterinfo.nextframe = death_move.lastframe;
    self.nextthink = -1;
}

// Frames
// Stand: 60 frames
const stand_frames: MonsterFrame[] = Array.from({ length: 60 }, () => ({ ai: monster_ai_stand, dist: 0 }));
stand_move = { firstframe: 0, lastframe: 59, frames: stand_frames, endfunc: makron_stand };

// Walk: 10 frames
const walk_frames: MonsterFrame[] = Array.from({ length: 10 }, () => ({ ai: monster_ai_walk, dist: 8 }));
walk_move = { firstframe: 60, lastframe: 69, frames: walk_frames, endfunc: makron_walk };

// Run: 10 frames
const run_frames: MonsterFrame[] = Array.from({ length: 10 }, () => ({ ai: monster_ai_run, dist: 8 }));
run_move = { firstframe: 60, lastframe: 69, frames: run_frames, endfunc: makron_run };

// Attack BFG: 8 frames
const attack_bfg_frames: MonsterFrame[] = Array.from({ length: 8 }, (_, i) => ({
    ai: monster_ai_charge,
    dist: 0,
    think: (i === 3) ? makron_fire_bfg : null
}));
attack_bfg_move = { firstframe: 70, lastframe: 77, frames: attack_bfg_frames, endfunc: makron_run };

// Attack Hyperblaster: 26 frames
const attack_hyperblaster_frames: MonsterFrame[] = Array.from({ length: 26 }, (_, i) => ({
    ai: monster_ai_move,
    dist: 0,
    think: (i >= 4 && i <= 20) ? makron_fire_hyperblaster : null
}));
attack_hyperblaster_move = { firstframe: 78, lastframe: 103, frames: attack_hyperblaster_frames, endfunc: makron_run };

// Attack Railgun: 16 frames
const attack_railgun_frames: MonsterFrame[] = Array.from({ length: 16 }, (_, i) => ({
    ai: monster_ai_charge,
    dist: 0,
    think: (i === 7) ? makron_save_loc : ((i === 8) ? makron_fire_railgun : null)
}));
attack_railgun_move = { firstframe: 104, lastframe: 119, frames: attack_railgun_frames, endfunc: makron_run };

// Pain 4: 4 frames
const pain4_frames: MonsterFrame[] = Array.from({ length: 4 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain4_move = { firstframe: 120, lastframe: 123, frames: pain4_frames, endfunc: makron_run };

// Pain 5: 4 frames
const pain5_frames: MonsterFrame[] = Array.from({ length: 4 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain5_move = { firstframe: 124, lastframe: 127, frames: pain5_frames, endfunc: makron_run };

// Pain 6: 27 frames
const pain6_frames: MonsterFrame[] = Array.from({ length: 27 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain6_move = { firstframe: 128, lastframe: 154, frames: pain6_frames, endfunc: makron_run };

// Death: 95 frames
const death_frames: MonsterFrame[] = Array.from({ length: 95 }, () => ({ ai: monster_ai_move, dist: 0 }));
death_move = { firstframe: 155, lastframe: 249, frames: death_frames, endfunc: makron_dead };

// Sight: 13 frames
const sight_frames: MonsterFrame[] = Array.from({ length: 13 }, () => ({ ai: monster_ai_move, dist: 0 }));
sight_move = { firstframe: 250, lastframe: 262, frames: sight_frames, endfunc: makron_run };

// Classic v3.21 frame tables (m_boss32.c / m_boss32.h)
const stand_frames_v321: MonsterFrame[] = Array.from({ length: 60 }, () => ({ ai: monster_ai_stand, dist: 0 }));
stand_move_v321 = { firstframe: FRAME_stand201, lastframe: FRAME_stand260, frames: stand_frames_v321, endfunc: null };

const run_frames_v321: MonsterFrame[] = [
  { ai: monster_ai_run, dist: 3, think: makron_step_left_v321 },
  { ai: monster_ai_run, dist: 12 },
  { ai: monster_ai_run, dist: 8 },
  { ai: monster_ai_run, dist: 8 },
  { ai: monster_ai_run, dist: 8, think: makron_step_right_v321 },
  { ai: monster_ai_run, dist: 6 },
  { ai: monster_ai_run, dist: 12 },
  { ai: monster_ai_run, dist: 9 },
  { ai: monster_ai_run, dist: 6 },
  { ai: monster_ai_run, dist: 12 },
];
run_move_v321 = { firstframe: FRAME_walk204, lastframe: FRAME_walk213, frames: run_frames_v321, endfunc: null };
// m_boss32.c:198: makron_move_walk intentionally references makron_frames_run (ai_run)
walk_move_v321 = { firstframe: FRAME_walk204, lastframe: FRAME_walk213, frames: run_frames_v321, endfunc: null };

const pain6_frames_v321: MonsterFrame[] = Array.from({ length: 27 }, (_, i) => ({
  ai: monster_ai_move,
  dist: 0,
  think: i === 15 ? makron_popup_v321 : i === 23 ? makron_taunt_v321 : null,
}));
pain6_move_v321 = { firstframe: FRAME_pain601, lastframe: FRAME_pain627, frames: pain6_frames_v321, endfunc: makron_run_v321 };

const pain5_frames_v321: MonsterFrame[] = Array.from({ length: 4 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain5_move_v321 = { firstframe: FRAME_pain501, lastframe: FRAME_pain504, frames: pain5_frames_v321, endfunc: makron_run_v321 };

const pain4_frames_v321: MonsterFrame[] = Array.from({ length: 4 }, () => ({ ai: monster_ai_move, dist: 0 }));
pain4_move_v321 = { firstframe: FRAME_pain401, lastframe: FRAME_pain404, frames: pain4_frames_v321, endfunc: makron_run_v321 };

const death2_dists_v321: readonly number[] = [
  -15, 3, -12, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 11, 12, 11, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 5, 7, 6, 0, 0, -1, 2,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, -6, -4, -6, -4, -4, 0, 0,
  0, 0, -2, -5, -3, -8, -3, -7, -4, -4,
  -6, -7, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, -2, 0, 0, 2, 0,
  27, 26, 0, 0, 0,
];
const death2_thinks_v321: Readonly<Record<number, (self: Entity, sys: EntitySystem) => void>> = {
  3: makron_step_left_v321,
  17: makron_step_right_v321,
  35: makron_step_left_v321,
  55: makron_step_right_v321,
  57: makron_step_left_v321,
  64: makron_step_right_v321,
  66: makron_step_left_v321,
  69: makron_step_right_v321,
  72: makron_step_left_v321,
  90: makron_hit_v321,
  92: makron_brainsplorch_v321,
};
const death2_frames_v321: MonsterFrame[] = death2_dists_v321.map((dist, i) => ({
  ai: monster_ai_move,
  dist,
  think: death2_thinks_v321[i] ?? null,
}));
death2_move_v321 = { firstframe: FRAME_death201, lastframe: FRAME_death295, frames: death2_frames_v321, endfunc: makron_dead_v321 };

const sight_frames_v321: MonsterFrame[] = Array.from({ length: 13 }, () => ({ ai: monster_ai_move, dist: 0 }));
sight_move_v321 = { firstframe: FRAME_active01, lastframe: FRAME_active13, frames: sight_frames_v321, endfunc: makron_run_v321 };

const attack3_frames_v321: MonsterFrame[] = Array.from({ length: 8 }, (_, i) => ({
  ai: i < 4 ? monster_ai_charge : monster_ai_move,
  dist: 0,
  think: i === 3 ? makron_bfg_v321 : null,
}));
attack3_move_v321 = { firstframe: FRAME_attak301, lastframe: FRAME_attak308, frames: attack3_frames_v321, endfunc: makron_run_v321 };

const attack4_frames_v321: MonsterFrame[] = Array.from({ length: 26 }, (_, i) => ({
  ai: i < 4 ? monster_ai_charge : monster_ai_move,
  dist: 0,
  think: i >= 4 && i <= 20 ? makron_hyperblaster_v321 : null,
}));
attack4_move_v321 = { firstframe: FRAME_attak401, lastframe: FRAME_attak426, frames: attack4_frames_v321, endfunc: makron_run_v321 };

const attack5_frames_v321: MonsterFrame[] = Array.from({ length: 16 }, (_, i) => ({
  ai: i < 8 ? monster_ai_charge : monster_ai_move,
  dist: 0,
  think: i === 0 ? makron_prerailgun_v321 : i === 7 ? makron_saveloc_v321 : i === 8 ? makron_railgun_v321 : null,
}));
attack5_move_v321 = { firstframe: FRAME_attak501, lastframe: FRAME_attak516, frames: attack5_frames_v321, endfunc: makron_run_v321 };


export function SP_monster_makron(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    if (sys.deathmatch) {
      context.free(self);
      return;
    }

    MakronPrecache(sys);

    self.movetype = MoveType.Step;
    self.solid = Solid.BoundingBox;
    self.model = 'models/monsters/boss3/rider/tris.md2';
    self.modelindex = sys.modelIndex('models/monsters/boss3/rider/tris.md2');
    self.mins = { x: -30, y: -30, z: 0 };
    self.maxs = { x: 30, y: 30, z: 90 };

    self.health = context.health_multiplier ? 3000 * context.health_multiplier : 3000;
    self.max_health = self.health;
    self.gib_health = MAKRON_GIB_HEALTH;
    self.mass = 500;
    self.takedamage = true;
    self.viewheight = MAKRON_VIEWHEIGHT_V321;

    self.pain = (ent, other, kick, dmg) => makron_pain_v321(ent, other, kick, dmg, sys);
    self.die = (ent, _inflictor, _attacker, damage) => makron_die_v321(ent, damage, sys);
    self.monsterinfo.stand = makron_stand_v321;
    self.monsterinfo.walk = makron_walk_v321;
    self.monsterinfo.run = makron_run_v321;
    self.monsterinfo.dodge = undefined;
    self.monsterinfo.attack = (ent) => makron_attack_v321(ent, sys);
    self.monsterinfo.melee = undefined;
    self.monsterinfo.sight = (ent) => {
      ent.monsterinfo.current_move = sight_move_v321;
    };
    self.monsterinfo.checkattack = Makron_CheckAttack_v321;

    sys.linkentity(self);

    self.monsterinfo.current_move = sight_move_v321;
    self.monsterinfo.scale = 1.0;

    walkmonster_start(self, sys);
    return;
  }

  self.classname = 'monster_makron';
  self.model = 'models/monsters/boss3/rider/tris.md2';

  // Gibs
  // context.precacheModel('models/objects/gibs/sm_meat/tris.md2');
  // ... remove precacheModel ...

  self.mins = { x: -30, y: -30, z: 0 };
  self.maxs = { x: 30, y: 30, z: 90 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  if (context.health_multiplier) {
    self.health = 3000 * context.health_multiplier;
  } else {
    self.health = 3000;
  }
  self.max_health = self.health;
  self.mass = 500;
  self.takedamage = true;
  self.viewheight = 90; // Guess? C code uses viewheight for aiming

  self.pain = (ent, other, kick, dmg) => makron_pain(ent, other, kick, dmg, context.entities);
  self.die = (self, inflictor, attacker, damage, point) => {
    // Check for gib
    if (self.health <= -2000) {
        throwGibs(context.entities, self.origin, damage);
        context.entities.free(self);
        return;
    }

    self.deadflag = DeadFlag.Dead;
    self.solid = Solid.Not;
    makron_die(self, context.entities);
  };

  self.monsterinfo.stand = makron_stand;
  self.monsterinfo.walk = makron_walk;
  self.monsterinfo.run = makron_run;
  self.monsterinfo.attack = (ent) => makron_attack(ent, context.entities);
  self.monsterinfo.sight = (self, other) => {
      context.entities.sound?.(self, 0, 'makron/sight.wav', 1, 1, 0);
      self.monsterinfo.current_move = sight_move;
  };

  walkmonster_start(self, context.entities);

  // Initial state logic
  // C code uses sight frame first?
  self.monsterinfo.current_move = sight_move;

  self.nextthink = context.entities.timeSeconds + MONSTER_TICK;
}

export function registerMakronSpawns(registry: SpawnRegistry): void {
  registry.register('monster_makron', SP_monster_makron);
}

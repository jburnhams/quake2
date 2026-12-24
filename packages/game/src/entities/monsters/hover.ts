/**
 * The icarus and daedalus, ported whole from the rerelease m_hover.cpp: AI_ALTERNATE_FLY gunners
 * that keep their distance and fire blasters while backing off or circle strafing, and that fall
 * burning until they hit the ground when they die. The daedalus has a power screen, more health and
 * green bolts. Every move, frame function and random draw is the C's, in the C's order. 3.21's is
 * in hover321.ts.
 */
import { ServerCommand, TempEntity } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState } from '../../ai/constants.js';
import { flymonster_start } from '../../ai/monsterStart.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fadd, fAngleVectors, fnormalized, fsub } from '../../fvec.js';
import { ItemId } from '../../items/itemlist.js';
import { MulticastType } from '../../imports.js';
import { DeadFlag, Entity, EntityEffects, MoveType, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import { fire_blaster2 } from '../projectiles.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { SP_monster_hover321 } from './hover321.js';
import {
  GIB_HEAD,
  GIB_METALLIC,
  GIB_SKINNED,
  M_AllowSpawn,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  brandom,
  monster_fire_blaster,
  monster_muzzleflash,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_hover.h: the frames this file names. */
const FRAME = {
  stand01: 0, stand30: 29, forwrd01: 30, forwrd35: 64, pain101: 113, pain128: 140, pain201: 141, pain212: 152, pain301: 153, pain309: 161,
  death101: 162, death111: 172, attak101: 197, attak103: 199, attak104: 200, attak106: 202, attak107: 203, attak108: 204,
} as const;

const MODEL_SCALE = 1;

const CHAN_VOICE = 2;
const ATTN_NORM = 1;

const sounds = {
  pain1: 'hover/hovpain1.wav',
  pain2: 'hover/hovpain2.wav',
  death1: 'hover/hovdeth1.wav',
  death2: 'hover/hovdeth2.wav',
  sight: 'hover/hovsght1.wav',
  search1: 'hover/hovsrch1.wav',
  search2: 'hover/hovsrch2.wav',
};
const daedalus_sounds = {
  pain1: 'daedalus/daedpain1.wav',
  pain2: 'daedalus/daedpain2.wav',
  death1: 'daedalus/daeddeth1.wav',
  death2: 'daedalus/daeddeth2.wav',
  sight: 'daedalus/daedsght1.wav',
  search1: 'daedalus/daedsrch1.wav',
  search2: 'daedalus/daedsrch2.wav',
};

/** PMM - daedalus sounds: chosen by mass, as the C does. */
const voice = (self: Entity) => (self.mass < 225 ? sounds : daedalus_sounds);

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think: Think | null = null): MonsterFrame => ({ ai, dist, think });
const all = (ai: Ai, n: number, dist = 0) => Array.from({ length: n }, () => fr(ai, dist));
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, f: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (f.length !== lastframe - firstframe + 1) throw new Error(`hover move ${firstframe}-${lastframe} has ${f.length} frames`);
  return { firstframe, lastframe, frames: f, endfunc };
};

const runEnd: Think = (s, sys) => hover_run(s, sys);

function hover_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, voice(self).sight, 1, ATTN_NORM, 0);
}

function hover_search(self: Entity, sys: EntitySystem): void {
  const s = voice(self);
  sys.sound(self, CHAN_VOICE, sys.rng.frandom() < 0.5 ? s.search1 : s.search2, 1, ATTN_NORM, 0);
}

const hover_move_stand = move(FRAME.stand01, FRAME.stand30, all(ai_stand, 30), null);
const hover_move_pain3 = move(FRAME.pain301, FRAME.pain309, all(ai_move, 9), runEnd);
const hover_move_pain2 = move(FRAME.pain201, FRAME.pain212, all(ai_move, 12), runEnd);
const hover_move_pain1 = move(FRAME.pain101, FRAME.pain128, ofDists(ai_move, [
  0, 0, 2, -8, -4, -6, -4, -3, 1, 0, 0, 0, 3, 1,
  0, 2, 3, 2, 7, 1, 0, 0, 2, 0, 0, 5, 3, 4,
]), runEnd);
const hover_move_walk = move(FRAME.forwrd01, FRAME.forwrd35, all(ai_walk, 35, 4), null);
const hover_move_run = move(FRAME.forwrd01, FRAME.forwrd35, all(ai_run, 35, 10), null);

function hover_gib(self: Entity, sys: EntitySystem): void {
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION1, self.origin);
  self.skin = Math.trunc(self.skin / 2);
  ThrowGibs(self, 150, [
    { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
    { count: 2, name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
    { name: 'models/monsters/hover/gibs/chest.md2', type: GIB_SKINNED },
    { count: 2, name: 'models/monsters/hover/gibs/ring.md2', type: GIB_SKINNED | GIB_METALLIC },
    { count: 2, name: 'models/monsters/hover/gibs/foot.md2', type: GIB_SKINNED },
    { name: 'models/monsters/hover/gibs/head.md2', type: GIB_SKINNED | GIB_HEAD },
  ], sys);
}

function hover_deadthink(self: Entity, sys: EntitySystem): void {
  if (!self.groundentity && sys.timeSeconds < self.timestamp) {
    self.nextthink = timeAfter(sys, (sys.frameTimeSeconds || 0.025) * 1000);
    return;
  }
  hover_gib(self, sys);
}

function hover_dying(self: Entity, sys: EntitySystem): void {
  if (self.groundentity) {
    hover_deadthink(self, sys);
    return;
  }

  if (brandom(sys)) return;

  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.PLAIN_EXPLOSION, self.origin);

  if (brandom(sys)) ThrowGibs(self, 120, [{ name: 'models/objects/gibs/sm_meat/tris.md2' }], sys);
  else ThrowGibs(self, 120, [{ name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC }], sys);
}

const hover_move_death1 = move(FRAME.death101, FRAME.death111, ofDists(ai_move, [0, 0, 0, 0, 0, 0, -10, 3, 5, 4, 7],
  { 1: hover_dying, 3: hover_dying, 5: hover_dying, 6: hover_dying, 8: hover_dying, 9: hover_dying }), (s, sys) => hover_dead(s, sys));
const hover_move_start_attack = move(FRAME.attak101, FRAME.attak103, all(ai_charge, 3, 1), (s, sys) => hover_attack(s, sys));
const hover_move_attack1 = move(FRAME.attak104, FRAME.attak106, ofDists(ai_charge, [-10, -10, 0],
  { 0: (s, sys) => hover_fire_blaster(s, sys), 1: (s, sys) => hover_fire_blaster(s, sys), 2: (s, sys) => hover_reattack(s, sys) }), null);
const hover_move_end_attack = move(FRAME.attak107, FRAME.attak108, all(ai_charge, 2, 1), runEnd);
// PMM - circle strafing code
const hover_move_attack2 = move(FRAME.attak104, FRAME.attak106, ofDists(ai_charge, [10, 10, 10],
  { 0: (s, sys) => hover_fire_blaster(s, sys), 1: (s, sys) => hover_fire_blaster(s, sys), 2: (s, sys) => hover_reattack(s, sys) }), null);

function hover_reattack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (enemy && enemy.health > 0 && visible(self, enemy, sys) && sys.rng.frandom() <= Math.fround(0.6)) {
    if (self.monsterinfo.attack_state === AttackState.Straight) {
      M_SetAnimation(self, hover_move_attack1, sys);
      return;
    }
    if (self.monsterinfo.attack_state === AttackState.Sliding) {
      M_SetAnimation(self, hover_move_attack2, sys);
      return;
    }
  }
  M_SetAnimation(self, hover_move_end_attack, sys);
}

function hover_fire_blaster(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  const { forward, right } = fAngleVectors(self.angles);
  const odd = self.frame & 1;
  const start = M_ProjectFlashSource(self, monster_flash_offset[odd ? MZ2.HOVER_BLASTER_2 : MZ2.HOVER_BLASTER_1]!, forward, right, sys);
  const end = fadd(enemy.origin, { x: 0, y: 0, z: enemy.viewheight });
  const dir = fnormalized(fsub(end, start));

  // PGM - daedalus fires blaster2
  if (self.mass < 200) {
    monster_fire_blaster(self, start, dir, 1, 1000, odd ? MZ2.HOVER_BLASTER_2 : MZ2.HOVER_BLASTER_1, self.frame % 4 ? 0 : EntityEffects.HyperBlaster, sys);
  } else {
    fire_blaster2(sys, self, start, dir, 1, 1000, self.frame % 4 ? 0 : EntityEffects.Blaster);
    monster_muzzleflash(self, start, odd ? MZ2.DAEDALUS_BLASTER_2 : MZ2.DAEDALUS_BLASTER, sys);
  }
}

function hover_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, hover_move_stand, sys);
}

function hover_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? hover_move_stand : hover_move_run, sys);
}

function hover_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, hover_move_walk, sys);
}

function hover_start_attack(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, hover_move_start_attack, sys);
}

function hover_attack(self: Entity, sys: EntitySystem): void {
  let chance = 0.5;
  if (self.mass > 150) chance = Math.fround(chance + Math.fround(0.1)); // the daedalus strafes more

  const mi = self.monsterinfo;
  if (sys.rng.frandom() > chance) {
    M_SetAnimation(self, hover_move_attack1, sys);
    mi.attack_state = AttackState.Straight;
  } else {
    // circle strafe
    if (sys.rng.frandom() <= 0.5) mi.lefty = mi.lefty ? 0 : 1; // switch directions
    M_SetAnimation(self, hover_move_attack2, sys);
    mi.attack_state = AttackState.Sliding;
  }
}

function hover_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 3000);

  const s = voice(self);
  sys.sound(self, CHAN_VOICE, sys.rng.frandom() < 0.5 ? s.pain1 : s.pain2, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  const r = sys.rng.frandom();
  if (damage <= 25) M_SetAnimation(self, r < 0.5 ? hover_move_pain3 : hover_move_pain2, sys);
  // PGM pain sequence is WAY too long
  else M_SetAnimation(self, r < Math.fround(0.3) ? hover_move_pain1 : hover_move_pain2, sys);
}

function hover_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin |= 1; // PGM support for skins 2 & 3.
  else self.skin &= ~1;
}

function hover_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  self.movetype = MoveType.Toss;
  self.think = hover_dead_think(sys);
  self.nextthink = timeAfter(sys, (sys.frameTimeSeconds || 0.025) * 1000);
  self.timestamp = timeAfter(sys, 15000);
  sys.linkentity(self);
}

function hover_die(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  self.effects = 0;
  self.monsterinfo.power_armor_type = ItemId.IT_NULL;

  if (M_CheckGib(self, mod)) {
    hover_gib(self, sys);
    return;
  }

  if (self.deadflag) return;

  // regular death
  const s = voice(self);
  sys.sound(self, CHAN_VOICE, sys.rng.frandom() < 0.5 ? s.death1 : s.death2, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  M_SetAnimation(self, hover_move_death1, sys);
}

/**
 * QUAKED monster_hover (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight
 * QUAKED monster_daedalus (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight
 */
export function SP_monster_hover(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    SP_monster_hover321(self, context);
    return;
  }
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/hover/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  sys.modelIndex('models/monsters/hover/gibs/chest.md2');
  sys.modelIndex('models/monsters/hover/gibs/foot.md2');
  sys.modelIndex('models/monsters/hover/gibs/head.md2');
  sys.modelIndex('models/monsters/hover/gibs/ring.md2');

  self.mins = { x: -24, y: -24, z: -24 };
  self.maxs = { x: 24, y: 24, z: 32 };

  self.health = 240 * context.health_multiplier;
  self.gib_health = -100;
  self.mass = 150;

  const mi = self.monsterinfo;
  self.pain = SP_monster_hover_pain(sys);
  self.die = SP_monster_hover_die(sys);

  mi.stand = SP_monster_hover_stand(sys);
  mi.walk = SP_monster_hover_walk(sys);
  mi.run = SP_monster_hover_run(sys);
  mi.attack = SP_monster_hover_attack(sys);
  mi.sight = SP_monster_hover_sight(sys);
  mi.search = SP_monster_hover_search(sys);
  mi.setskin = hover_setskin;

  // PGM
  const isDaedalus = self.classname === 'monster_daedalus';
  if (isDaedalus) {
    self.health = 450 * context.health_multiplier;
    self.mass = 225;
    self.yaw_speed = 23;
    if (!('power_armor_type' in context.keyValues)) mi.power_armor_type = ItemId.IT_ITEM_POWER_SCREEN;
    if (!('power_armor_power' in context.keyValues)) mi.power_armor_power = 100;
    // PMM - daedalus sounds
    mi.engine_sound = sys.soundIndex('daedalus/daedidle1.wav');
    for (const name of Object.values(daedalus_sounds)) sys.soundIndex(name);
    sys.soundIndex('tank/tnkatck3.wav');
  } else {
    self.yaw_speed = 18;
    for (const name of Object.values(sounds)) sys.soundIndex(name);
    sys.soundIndex('hover/hovatck1.wav');
    mi.engine_sound = sys.soundIndex('hover/hovidle1.wav');
  }

  sys.linkentity(self);

  M_SetAnimation(self, hover_move_stand, sys);
  mi.scale = MODEL_SCALE;

  flymonster_start(self, sys);

  // PGM
  if (isDaedalus) self.skin = 2;

  mi.aiflags |= AIFlags.AlternateFly;
  mi.fly_thrusters = false;
  mi.fly_acceleration = 20;
  mi.fly_speed = 120;
  // Icarus prefers to keep its distance, but flies slower than the flyer.
  mi.fly_min_distance = 150;
  mi.fly_max_distance = 350;
}

export function registerHoverSpawns(registry: SpawnRegistry): void {
  registry.register('monster_hover', SP_monster_hover);
  registry.register('monster_daedalus', SP_monster_hover);
}

// Callbacks entities hold, named so a save can restore them.
const hover_dead_think = bound('entities/monsters/hover:hover_dead_think', (sys: EntitySystem): NonNullable<Entity['think']> => (s) => hover_deadthink(s, sys));
const SP_monster_hover_pain = bound('entities/monsters/hover:SP_monster_hover_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => hover_pain(s, damage, mod, sys));
const SP_monster_hover_die = bound('entities/monsters/hover:SP_monster_hover_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, _damage, _point, mod) => hover_die(s, mod, sys));
const SP_monster_hover_stand = bound('entities/monsters/hover:SP_monster_hover_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => hover_stand(s, sys));
const SP_monster_hover_walk = bound('entities/monsters/hover:SP_monster_hover_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => hover_walk(s, sys));
const SP_monster_hover_run = bound('entities/monsters/hover:SP_monster_hover_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => hover_run(s, sys));
const SP_monster_hover_attack = bound('entities/monsters/hover:SP_monster_hover_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => hover_start_attack(s, sys));
const SP_monster_hover_sight = bound('entities/monsters/hover:SP_monster_hover_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => hover_sight(s, other, sys));
const SP_monster_hover_search = bound('entities/monsters/hover:SP_monster_hover_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (s) => hover_search(s, sys));

saveables('entities/monsters/hover', { runEnd, hover_dying, hover_setskin, SP_monster_hover, hover_move_stand, hover_move_pain3, hover_move_pain2, hover_move_pain1, hover_move_walk, hover_move_run, hover_move_death1, hover_move_start_attack, hover_move_attack1, hover_move_end_attack, hover_move_attack2 });

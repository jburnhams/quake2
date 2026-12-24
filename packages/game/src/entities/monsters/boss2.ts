/**
 * boss2, the hovering gunship, ported whole from m_boss2.c (3.21) and m_boss2.cpp (rerelease,
 * including the N64 hyperblaster variant). Every move, frame function and random draw is the C's, in
 * the C's order.
 */
import { flymonster_start } from '../../ai/monsterStart.js';
import { M_CheckAttack_Base, ai_charge, ai_move, ai_run, ai_stand, ai_walk, infront } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { PredictAim } from '../../ai/rogue.js';
import type { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, flength, fma3, fnormalized, fsub } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { EntityEffects, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { DeadFlag, Entity, EntityFlags, MoveType, ServerFlags, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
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
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  bossCheckAttack321,
  mframes,
  mmove,
  monster_fire_blaster,
  monster_fire_bullet,
  monster_fire_rocket,
  timeAfter,
} from './support.js';
import { saveable, saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';

const f = Math.fround;

/** m_boss2.h: the frames this file names. */
const FRAME = {
  stand30: 0, stand50: 20, walk1: 50, walk20: 69, attack1: 70, attack9: 78, attack10: 79, attack15: 84, attack16: 85, attack19: 88,
  attack20: 89, attack39: 108, attack40: 109, pain2: 110, pain19: 127, pain20: 128, pain23: 131, death2: 132, death50: 180,
} as const;

const CHAN_VOICE = 2;
const ATTN_NONE = 0;
const SPAWNFLAG_BOSS2_N64 = 8;
const SPAWNFLAG_MONSTER_DEAD = 1 << 16;
const BOSS2_ROCKET_SPEED = 750;

const sound = {
  pain1: 'bosshovr/bhvpain1.wav',
  pain2: 'bosshovr/bhvpain2.wav',
  pain3: 'bosshovr/bhvpain3.wav',
  death: 'bosshovr/bhvdeth1.wav',
  search1: 'bosshovr/bhvunqv1.wav',
};
const ENGINE_SOUND = 'bosshovr/bhvengn1.wav';

const gibModel = (name: string) => `models/monsters/boss2/gibs/${name}.md2`;

function boss2_search(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < 0.5) sys.sound(self, CHAN_VOICE, sound.search1, 1, ATTN_NONE, 0);
}

//
// weapons
//

function flashSource(self: Entity, id: number, sys: EntitySystem): Vec3 {
  const { forward, right } = fAngleVectors(self.angles);
  return M_ProjectFlashSource(self, monster_flash_offset[id]!, forward, right, sys);
}

const eyesOf = (e: Entity): Vec3 => ({ ...e.origin, z: f(e.origin.z + e.viewheight) });

const ROCKETS = [MZ2.BOSS2_ROCKET_1, MZ2.BOSS2_ROCKET_2, MZ2.BOSS2_ROCKET_3, MZ2.BOSS2_ROCKET_4];

function Boss2PredictiveRocket(self: Entity, sys: EntitySystem): void {
  const lead = [f(-0.1), f(-0.05), f(0.05), f(0.1)];
  ROCKETS.forEach((id, i) => {
    const start = flashSource(self, id, sys);
    const { aimdir } = PredictAim(sys, self, self.enemy!, start, BOSS2_ROCKET_SPEED, false, lead[i]!);
    monster_fire_rocket(self, start, aimdir, 50, BOSS2_ROCKET_SPEED, id, sys);
  });
}

function Boss2Rocket(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;

  if (sys.ruleset === 'v321') {
    for (const id of ROCKETS) {
      const start = flashSource(self, id, sys);
      monster_fire_rocket(self, start, fnormalized(fsub(eyesOf(enemy), start)), 50, 500, id, sys);
    }
    return;
  }

  if (enemy.client && sys.rng.frandom() < f(0.9)) {
    Boss2PredictiveRocket(self, sys);
    return;
  }
  const { right } = fAngleVectors(self.angles);
  const spread = [f(0.4), f(0.025), f(-0.025), f(-0.4)];
  ROCKETS.forEach((id, i) => {
    const start = flashSource(self, id, sys);
    const vec = i === 0 || i === 3 ? { ...enemy.origin, z: f(enemy.origin.z - 15) } : enemy.origin;
    const dir = fnormalized(fma3(fnormalized(fsub(vec, start)), right, spread[i]!));
    monster_fire_rocket(self, start, dir, 50, 500, id, sys);
  });
}

// the N64's rockets, one at a time from a launcher that walks across
function Boss2Rocket64(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const { right } = fAngleVectors(self.angles);
  let start = flashSource(self, MZ2.BOSS2_ROCKET_1, sys);
  const scale = self.scale || 1;
  start = { ...start, z: f(start.z + 10 * scale) };
  start = fma3(start, right, f(-2 * scale));
  start = fma3(start, right, -f((self.count++ % 4) * 8 * scale));

  let vec: Vec3;
  if (enemy.client && sys.rng.frandom() < f(0.9)) {
    const time = f(flength(fsub(enemy.origin, start)) / BOSS2_ROCKET_SPEED);
    vec = fma3(enemy.origin, enemy.velocity, f(time - f(0.3)));
  } else {
    vec = { ...enemy.origin, z: f(enemy.origin.z - 15) };
  }
  monster_fire_rocket(self, start, fnormalized(fsub(vec, start)), 35, BOSS2_ROCKET_SPEED, MZ2.BOSS2_ROCKET_1, sys);
}

function boss2_firebullet(self: Entity, id: number, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const start = flashSource(self, id, sys);

  if (sys.ruleset === 'v321') {
    const target = fma3(enemy.origin, enemy.velocity, f(-0.2));
    const forward = fnormalized(fsub({ ...target, z: f(target.z + enemy.viewheight) }, start));
    monster_fire_bullet(self, start, forward, 6, 4, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, id, sys);
    return;
  }
  const { aimdir } = PredictAim(sys, self, enemy, start, 0, true, f(-0.2));
  monster_fire_bullet(self, start, aimdir, 6, 4, DEFAULT_BULLET_HSPREAD * 3, DEFAULT_BULLET_VSPREAD, id, sys);
}

function Boss2MachineGun(self: Entity, sys: EntitySystem): void {
  boss2_firebullet(self, MZ2.BOSS2_MACHINEGUN_L1, sys);
  boss2_firebullet(self, MZ2.BOSS2_MACHINEGUN_R1, sys);
}

function Boss2HyperBlaster(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const id = self.frame & 1 ? MZ2.BOSS2_MACHINEGUN_L2 : MZ2.BOSS2_MACHINEGUN_R2;
  const start = flashSource(self, id, sys);
  const forward = fnormalized(fsub(eyesOf(enemy), start));
  monster_fire_blaster(self, start, forward, 2, 1000, id, self.frame % 4 ? 0 : EntityEffects.HyperBlaster, sys);
}

//
// moves
//

const boss2_move_stand = mmove(FRAME.stand30, FRAME.stand50, mframes(ai_stand, 0, {}, 21), null);

function boss2_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, boss2_move_stand, sys);
}

function boss2_run(self: Entity, sys: EntitySystem): void {
  const run = sys.ruleset === 'v321' ? v321.run : rr.run;
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? boss2_move_stand : run, sys);
}

const runEnd = (self: Entity, sys: EntitySystem) => boss2_run(self, sys);

function boss2_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, sys.ruleset === 'v321' ? v321.walk : rr.walk, sys);
}

const boss2_n64 = (self: Entity) => !!(self.spawnflags & SPAWNFLAG_BOSS2_N64);

function boss2_attack_mg(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') M_SetAnimation(self, v321.mg, sys);
  else M_SetAnimation(self, boss2_n64(self) ? boss2_move_attack_hb : rr.mg, sys);
}

function boss2_reattack_mg(self: Entity, sys: EntitySystem): void {
  const chance = sys.ruleset === 'v321' ? 0.7 : f(0.7);
  if (self.enemy && infront(self, self.enemy, sys.aiSenses) && sys.rng.frandom() <= chance) boss2_attack_mg(self, sys);
  else M_SetAnimation(self, sys.ruleset === 'v321' ? v321.postMg : rr.postMg, sys);
}

const guns = (think: (s: Entity, sys: EntitySystem) => void) => Object.fromEntries([0, 1, 2, 3, 4].map((i) => [i, think]));

// 3.21 and the rerelease share the tables but for the distances
function movesFor(walkDist: number, chargeDist: number, recoil: number) {
  const rocket = mframes(ai_charge, chargeDist, { 12: Boss2Rocket }, 21);
  rocket[12] = { ...rocket[12]!, ai: ai_move, dist: recoil };
  return {
    walk: mmove(FRAME.walk1, FRAME.walk20, mframes(ai_walk, walkDist, {}, 20), null),
    run: mmove(FRAME.walk1, FRAME.walk20, mframes(ai_run, walkDist, {}, 20), null),
    preMg: mmove(FRAME.attack1, FRAME.attack9, mframes(ai_charge, chargeDist, { 8: boss2_attack_mg }, 9), null),
    mg: mmove(FRAME.attack10, FRAME.attack15, mframes(ai_charge, chargeDist, { ...guns(Boss2MachineGun), 5: boss2_reattack_mg }, 6), null),
    postMg: mmove(FRAME.attack16, FRAME.attack19, mframes(ai_charge, chargeDist, {}, 4), runEnd),
    rocket: mmove(FRAME.attack20, FRAME.attack40, rocket, runEnd),
  };
}

const v321 = movesFor(8, 1, -20);
const rr = movesFor(10, 2, -5);

const boss2_move_attack_hb = mmove(FRAME.attack10, FRAME.attack15, mframes(ai_charge, 2, {
  ...guns(Boss2HyperBlaster),
  5: (s, sys) => {
    Boss2HyperBlaster(s, sys);
    boss2_reattack_mg(s, sys);
  },
}, 6), null);

const rockets64 = Object.fromEntries([0, 4, 8, 12, 16].map((i) => [i, Boss2Rocket64]));
const boss2_move_attack_rocket2 = mmove(FRAME.attack20, FRAME.attack39, mframes(ai_charge, 2, rockets64, 20), runEnd);

function boss2_attack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const old = sys.ruleset === 'v321';
  const guns_ = flength(fsub(enemy.origin, self.origin)) <= 125 || sys.rng.frandom() <= (old ? 0.6 : f(0.6));

  if (old) M_SetAnimation(self, guns_ ? v321.preMg : v321.rocket, sys);
  else if (guns_) M_SetAnimation(self, boss2_n64(self) ? boss2_move_attack_hb : rr.preMg, sys);
  else M_SetAnimation(self, boss2_n64(self) ? boss2_move_attack_rocket2 : rr.rocket, sys);
}

//
// pain and death
//

const boss2_move_pain_heavy = mmove(FRAME.pain2, FRAME.pain19, mframes(ai_move, 0, {}, 18), runEnd);
const boss2_move_pain_light = mmove(FRAME.pain20, FRAME.pain23, mframes(ai_move, 0, {}, 4), runEnd);

function boss2_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  const old = sys.ruleset === 'v321';
  if (old && self.health < Math.trunc(self.max_health / 2)) self.skin = 1;

  if (sys.timeSeconds < self.pain_debounce_time) return;
  self.pain_debounce_time = old ? sys.timeSeconds + 3 : timeAfter(sys, 3000);

  // American wanted these at no attenuation
  sys.sound(self, CHAN_VOICE, damage < 10 ? sound.pain3 : damage < 30 ? sound.pain1 : sound.pain2, 1, ATTN_NONE, 0);

  if (!old && !M_ShouldReactToPain(self, mod, sys)) return;
  M_SetAnimation(self, damage < 30 ? boss2_move_pain_light : boss2_move_pain_heavy, sys);
}

function boss2_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function boss2_dead_321(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -56, y: -56, z: 0 };
  self.maxs = { x: 56, y: 56, z: 80 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  self.nextthink = 0;
  sys.linkentity(self);
}

function boss2_gib(self: Entity, sys: EntitySystem): void {
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION1_BIG, self.origin);
  self.sound = 0;
  self.skin = Math.trunc(self.skin / 2);
  self.gravityVector = { ...self.gravityVector, z: -1 };

  const skinned = GIB_SKINNED;
  const upright = GIB_SKINNED | GIB_UPRIGHT;
  ThrowGibs(self, 500, [
    { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
    { count: 2, name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
    { name: gibModel('chest'), type: skinned },
    { count: 2, name: gibModel('chaingun'), type: upright },
    { name: gibModel('cpu'), type: upright },
    { name: gibModel('engine'), type: skinned },
    { name: gibModel('rocket'), type: upright },
    { name: gibModel('spine'), type: skinned },
    { count: 2, name: gibModel('wing'), type: upright },
    { name: gibModel('larm'), type: upright },
    { name: gibModel('rarm'), type: upright },
    { name: gibModel('larm'), type: upright, scale: 2 },
    { name: gibModel('rarm'), type: upright, scale: 2 },
    { name: gibModel('larm'), type: upright, scale: f(1.35) },
    { name: gibModel('rarm'), type: upright, scale: f(1.35) },
    { name: gibModel('head'), type: GIB_SKINNED | GIB_METALLIC | GIB_HEAD },
  ], sys);
}

function boss2_dead(self: Entity, sys: EntitySystem): void {
  // no blowy on deady
  if (self.spawnflags & SPAWNFLAG_MONSTER_DEAD) {
    self.deadflag = DeadFlag.Alive;
    self.takedamage = true;
    return;
  }
  boss2_gib(self, sys);
}

function boss2_shrink(self: Entity, sys: EntitySystem): void {
  self.maxs = { ...self.maxs, z: 50 };
  sys.linkentity(self);
}

// 3.21 explodes from the last frame, the rerelease from the first
const boss2_move_death_321 = mmove(FRAME.death2, FRAME.death50, mframes(ai_move, 0, { 48: BossExplode321 }, 49), boss2_dead_321);
const boss2_move_death = mmove(FRAME.death2, FRAME.death50, mframes(ai_move, 0, { 0: BossExplode, 31: boss2_shrink }, 49), boss2_dead);

function boss2_die(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NONE, 0);
    self.deadflag = DeadFlag.Dead;
    self.takedamage = false;
    self.count = 0;
    M_SetAnimation(self, boss2_move_death_321, sys);
    return;
  }

  if (self.spawnflags & SPAWNFLAG_MONSTER_DEAD) {
    if (M_CheckGib(self, mod, sys.ruleset)) {
      boss2_gib(self, sys);
      self.deadflag = DeadFlag.Dead;
      return;
    }
    if (self.deadflag) return;
  } else {
    sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NONE, 0);
    self.deadflag = DeadFlag.Dead;
    self.takedamage = false;
    self.count = 0;
    self.velocity = { x: 0, y: 0, z: 0 };
    self.gravityVector = { ...self.gravityVector, z: f(self.gravityVector.z * f(0.3)) };
  }
  M_SetAnimation(self, boss2_move_death, sys);
}

/** QUAKED monster_boss2 (1 .5 0) (-56 -56 0) (56 56 80) Ambush Trigger_Spawn Sight Hyperblaster */
const boss2_checkattack321 = saveable('entities/monsters/boss2:checkattack321', (s: Entity, system: EntitySystem) => bossCheckAttack321(s, system, 0.8, 0.8));
const boss2_checkattack = saveable('entities/monsters/boss2:checkattack', (s: Entity, system: EntitySystem) => M_CheckAttack_Base(s, system, f(0.4), f(0.8), f(0.8), f(0.8), 0, 0));

export function SP_monster_boss2(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const old = sys.ruleset === 'v321';
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_boss2';
  for (const s of Object.values(sound)) sys.soundIndex(s);
  if (!old) {
    sys.soundIndex('tank/rocket.wav');
    sys.soundIndex(boss2_n64(self) ? 'flyer/flyatck3.wav' : 'infantry/infatck1.wav');
  }
  const mi = self.monsterinfo;
  if (old) mi.engine_sound = sys.soundIndex(ENGINE_SOUND);
  else mi.weapon_sound = sys.soundIndex(ENGINE_SOUND);
  if (old) self.sound = mi.engine_sound!;

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/boss2/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  if (!old) {
    for (const g of ['chaingun', 'chest', 'cpu', 'engine', 'head', 'larm', 'rarm', 'rocket', 'spine', 'wing']) sys.modelIndex(gibModel(g));
  }

  self.mins = { x: -56, y: -56, z: 0 };
  self.maxs = { x: 56, y: 56, z: 80 };

  self.health = Math.trunc(2000 * context.health_multiplier);
  self.max_health = self.health;
  self.gib_health = -200;
  self.mass = 1000;
  self.takedamage = true;
  if (!old) self.yaw_speed = 50;

  self.flags |= EntityFlags.ImmuneLaser;

  self.pain = SP_monster_boss2_pain(sys);
  self.die = SP_monster_boss2_die(sys);

  mi.stand = boss2_stand;
  mi.walk = boss2_walk;
  mi.run = boss2_run;
  mi.attack = boss2_attack;
  mi.search = boss2_search;
  mi.checkattack = old ? boss2_checkattack321 : boss2_checkattack;
  if (!old) mi.setskin = boss2_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, boss2_move_stand, sys);
  mi.scale = 1;

  if (!old) mi.aiflags |= AIFlags.IgnoreShots;

  flymonster_start(self, sys);
}

export function registerBoss2Spawns(registry: SpawnRegistry): void {
  registry.register('monster_boss2', SP_monster_boss2);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_boss2_pain = bound('entities/monsters/boss2:SP_monster_boss2_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => boss2_pain(s, damage, mod, sys));
const SP_monster_boss2_die = bound('entities/monsters/boss2:SP_monster_boss2_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, _damage, _point, mod) => boss2_die(s, mod, sys));

saveables('entities/monsters/boss2', { boss2_search, Boss2Rocket, Boss2Rocket64, Boss2MachineGun, Boss2HyperBlaster, boss2_stand, boss2_run, runEnd, boss2_walk, boss2_attack_mg, boss2_reattack_mg, boss2_attack, boss2_setskin, boss2_dead_321, boss2_dead, boss2_shrink, SP_monster_boss2, boss2_move_stand, boss2_move_attack_hb, boss2_move_attack_rocket2, boss2_move_pain_heavy, boss2_move_pain_light, boss2_move_death_321, boss2_move_death });

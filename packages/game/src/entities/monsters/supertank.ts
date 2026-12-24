/**
 * The supertank (and the rerelease's boss5, the same tank behind a power shield), ported whole from
 * m_supertank.c (3.21) and m_supertank.cpp (rerelease). Every move, frame function and random draw is
 * the C's, in the C's order.
 */
import { walkmonster_start } from '../../ai/monsterStart.js';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { M_CalculatePitchToFire, PredictAim, blocked_checkplat } from '../../ai/rogue.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, flength, fnormalized, fsub } from '../../fvec.js';
import { ItemId } from '../../items/itemlist.js';
import { MulticastType } from '../../imports.js';
import { ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { monster_fire_heat } from './attack.js';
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
  M_CheckClearShot,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  mframes,
  mmove,
  monster_fire_bullet,
  monster_fire_grenade,
  monster_fire_rocket,
  randomTime,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const f = Math.fround;

/** m_supertank.h: the frames this file names. */
const FRAME = {
  attak1_1: 0, attak1_6: 5, attak1_7: 6, attak1_20: 19, attak2_1: 20, attak2_8: 27, attak2_11: 30, attak2_14: 33, attak2_27: 46,
  attak4_1: 74, attak4_6: 79, death_1: 98, death_19: 116, death_24: 121, forwrd_1: 128, forwrd_18: 145, pain1_1: 164, pain1_4: 167,
  pain2_5: 168, pain2_8: 171, pain3_9: 172, pain3_12: 175, stand_1: 194, stand_60: 253,
} as const;

const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NORM = 1;
const SPAWNFLAG_SUPERTANK_POWERSHIELD = 8;
const SPAWNFLAG_SUPERTANK_LONG_DEATH = 16; // n64
const SPAWNFLAG_MONSTER_DEAD = 1 << 16;

const sound = {
  pain1: 'bosstank/btkpain1.wav',
  pain2: 'bosstank/btkpain2.wav',
  pain3: 'bosstank/btkpain3.wav',
  death: 'bosstank/btkdeth1.wav',
  search1: 'bosstank/btkunqv1.wav',
  search2: 'bosstank/btkunqv2.wav',
  tread: 'bosstank/btkengn1.wav',
};

const GIBS = ['cgun', 'chest', 'core', 'head', 'ltread', 'rgun', 'rtread', 'tube'].map((g) => `models/monsters/boss1/gibs/${g}.md2`);

function TreadSound(self: Entity, sys: EntitySystem): void {
  sys.sound(self, sys.ruleset === 'v321' ? CHAN_VOICE : CHAN_BODY, sound.tread, 1, ATTN_NORM, 0);
}

function supertank_search(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sys.rng.frandom() < 0.5 ? sound.search1 : sound.search2, 1, ATTN_NORM, 0);
}

//
// stand, walk, run
//

const supertank_move_stand = mmove(FRAME.stand_1, FRAME.stand_60, mframes(ai_stand, 0, {}, 60), null);

function supertank_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, supertank_move_stand, sys);
}

const supertank_move_run = mmove(FRAME.forwrd_1, FRAME.forwrd_18, mframes(ai_run, 12, { 0: TreadSound }, 18), null);
const supertank_move_forward = mmove(FRAME.forwrd_1, FRAME.forwrd_18, mframes(ai_walk, 4, { 0: TreadSound }, 18), null);

function supertank_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, supertank_move_forward, sys);
}

function supertank_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? supertank_move_stand : supertank_move_run, sys);
}

const runEnd = (self: Entity, sys: EntitySystem) => supertank_run(self, sys);

//
// weapons
//

function flashSource(self: Entity, angles: Vec3, id: number, sys: EntitySystem): Vec3 {
  const { forward, right } = fAngleVectors(angles);
  return M_ProjectFlashSource(self, monster_flash_offset[id]!, forward, right, sys);
}

const eyesOf = (e: Entity): Vec3 => ({ ...e.origin, z: f(e.origin.z + e.viewheight) });

function supertankRocket(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  const flash = self.frame === FRAME.attak2_8 ? MZ2.SUPERTANK_ROCKET_1
    : self.frame === FRAME.attak2_11 ? MZ2.SUPERTANK_ROCKET_2
    : MZ2.SUPERTANK_ROCKET_3;
  const start = flashSource(self, self.angles, flash, sys);

  if (sys.ruleset === 'v321') {
    monster_fire_rocket(self, start, fnormalized(fsub(eyesOf(enemy), start)), 50, 500, flash, sys);
  } else if (self.spawnflags & SPAWNFLAG_SUPERTANK_POWERSHIELD) {
    monster_fire_heat(self, start, fnormalized(fsub(eyesOf(enemy), start)), 40, 500, flash, f(0.075), sys);
  } else {
    const { aimdir } = PredictAim(sys, self, enemy, start, 750, false, 0);
    monster_fire_rocket(self, start, aimdir, 50, 750, flash, sys);
  }
}

function supertankMachineGun(self: Entity, sys: EntitySystem): void {
  const v321 = sys.ruleset === 'v321';
  const enemy = self.enemy;
  if (!v321 && (!enemy || !enemy.inUse)) return;

  const flash = MZ2.SUPERTANK_MACHINEGUN_1 + (self.frame - FRAME.attak1_1);
  const dir = { x: 0, y: self.angles.y, z: 0 };
  let { forward } = fAngleVectors(dir);
  const start = flashSource(self, dir, flash, sys);

  if (v321) {
    if (enemy) forward = fnormalized(fsub(eyesOf(enemy), start));
    monster_fire_bullet(self, start, forward, 6, 4, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, flash, sys);
    return;
  }
  forward = PredictAim(sys, self, enemy!, start, 0, true, f(-0.1)).aimdir;
  monster_fire_bullet(self, start, forward, 6, 4, DEFAULT_BULLET_HSPREAD * 3, DEFAULT_BULLET_VSPREAD * 3, flash, sys);
}

// rerelease only
function supertankGrenade(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  const flash = self.frame === FRAME.attak4_1 ? MZ2.SUPERTANK_GRENADE_1 : MZ2.SUPERTANK_GRENADE_2;
  const start = flashSource(self, self.angles, flash, sys);
  const aim = PredictAim(sys, self, enemy, start, 0, false, f(sys.rng.crandom() * f(0.1)));
  let forward = aim.aimdir;

  for (let speed = 500; speed < 1000; speed += 100) {
    const pitched = M_CalculatePitchToFire(sys, self, aim.aimpoint, start, forward, speed, 2.5, true);
    if (!pitched) continue;
    forward = pitched.aimDir;
    monster_fire_grenade(self, start, forward, 50, speed, flash, 0, 0, sys);
    break;
  }
}

//
// attacks
//

function supertank_reattack1(self: Entity, sys: EntitySystem): void {
  const seen = !!self.enemy && visible(self, self.enemy, sys);
  const again = seen && (sys.ruleset === 'v321'
    ? sys.rng.frandom() < 0.9
    : self.timestamp >= sys.timeSeconds || sys.rng.frandom() < f(0.3));
  M_SetAnimation(self, again ? supertank_move_attack1 : supertank_move_end_attack1, sys);
}

const guns = Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [i, supertankMachineGun]));
const rockets = { 7: supertankRocket, 10: supertankRocket, 13: supertankRocket };

const supertank_move_attack1 = mmove(FRAME.attak1_1, FRAME.attak1_6, mframes(ai_charge, 0, guns, 6), supertank_reattack1);
const supertank_move_end_attack1 = mmove(FRAME.attak1_7, FRAME.attak1_20, mframes(ai_move, 0, {}, 14), runEnd);
// 3.21 stops facing the enemy after the first rocket, the rerelease after the last of them
const attack2Frames = (charging: number) =>
  mframes(null, 0, rockets, 27).map((frame, i) => ({ ...frame, ai: i < charging ? ai_charge : ai_move }));
const supertank_move_attack2_321 = mmove(FRAME.attak2_1, FRAME.attak2_27, attack2Frames(8), runEnd);
const supertank_move_attack2 = mmove(FRAME.attak2_1, FRAME.attak2_27, attack2Frames(21), runEnd);
const supertank_move_attack4 = mmove(FRAME.attak4_1, FRAME.attak4_6, mframes(ai_move, 0, { 0: supertankGrenade, 3: supertankGrenade }, 6), runEnd);

function supertank_attack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const vec = fsub(enemy.origin, self.origin);

  if (sys.ruleset === 'v321') {
    const chaingun = flength(vec) <= 160 || sys.rng.frandom() < 0.3;
    M_SetAnimation(self, chaingun ? supertank_move_attack1 : supertank_move_attack2_321, sys);
    return;
  }

  const range = range_to(self, enemy);
  const clear = (id: number) => M_CheckClearShot(self, monster_flash_offset[id]!, sys);
  const chaingunGood = clear(MZ2.SUPERTANK_MACHINEGUN_1);
  const rocketGood = clear(MZ2.SUPERTANK_ROCKET_1);
  const grenadeGood = clear(MZ2.SUPERTANK_GRENADE_1);

  // fire rockets more often at distance; grenades if the enemy is above
  if (chaingunGood && (!rocketGood || range <= 540 || sys.rng.frandom() < f(0.3))) {
    if (grenadeGood && (range >= 350 || vec.z > 120 || sys.rng.frandom() < f(0.2))) M_SetAnimation(self, supertank_move_attack4, sys);
    else {
      M_SetAnimation(self, supertank_move_attack1, sys);
      self.timestamp = sys.timeSeconds + randomTime(sys, 1500, 2700);
    }
  } else if (rocketGood) {
    if (grenadeGood && (vec.z > 120 || sys.rng.frandom() < f(0.2))) M_SetAnimation(self, supertank_move_attack4, sys);
    else M_SetAnimation(self, supertank_move_attack2, sys);
  } else if (grenadeGood) M_SetAnimation(self, supertank_move_attack4, sys);
}

//
// pain
//

const supertank_move_pain1 = mmove(FRAME.pain1_1, FRAME.pain1_4, mframes(ai_move, 0, {}, 4), runEnd);
const supertank_move_pain2 = mmove(FRAME.pain2_5, FRAME.pain2_8, mframes(ai_move, 0, {}, 4), runEnd);
const supertank_move_pain3 = mmove(FRAME.pain3_9, FRAME.pain3_12, mframes(ai_move, 0, {}, 4), runEnd);

function supertank_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  const v321 = sys.ruleset === 'v321';
  if (v321 && self.health < Math.trunc(self.max_health / 2)) self.skin = 1;

  if (sys.timeSeconds < self.pain_debounce_time) return;

  const rocketing = self.frame >= FRAME.attak2_1 && self.frame <= FRAME.attak2_14;
  if (v321 || mod !== DamageMod.CHAINFIST) {
    // lessen the chance of him going into his pain frames, and none while he is firing rockets
    if (damage <= 25 && sys.rng.frandom() < (v321 ? 0.2 : f(0.2))) return;
    if (rocketing && (!v321 || sys.skill >= 2)) return;
  }

  const hurt = damage <= 10 ? sound.pain1 : damage <= 25 ? sound.pain3 : sound.pain2;
  self.pain_debounce_time = v321 ? sys.timeSeconds + 3 : timeAfter(sys, 3000);
  if (v321 && sys.skill === 3) return; // no pain anims in nightmare

  sys.sound(self, CHAN_VOICE, hurt, 1, ATTN_NORM, 0);
  if (!v321 && !M_ShouldReactToPain(self, mod, sys)) return;
  M_SetAnimation(self, damage <= 10 ? supertank_move_pain1 : damage <= 25 ? supertank_move_pain2 : supertank_move_pain3, sys);
}

function supertank_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin |= 1;
  else self.skin &= ~1;
}

//
// death
//

function supertank_gib(self: Entity, sys: EntitySystem): void {
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION1_BIG, self.origin);
  self.sound = 0;
  self.skin = Math.trunc(self.skin / 2);

  const gib = (name: string) => `models/monsters/boss1/gibs/${name}.md2`;
  ThrowGibs(self, 500, [
    { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
    { count: 2, name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
    { name: gib('cgun'), type: GIB_SKINNED | GIB_METALLIC },
    { name: gib('chest'), type: GIB_SKINNED },
    { name: gib('core'), type: GIB_SKINNED },
    { name: gib('ltread'), type: GIB_SKINNED | GIB_UPRIGHT },
    { name: gib('rgun'), type: GIB_SKINNED | GIB_UPRIGHT },
    { name: gib('rtread'), type: GIB_SKINNED | GIB_UPRIGHT },
    { name: gib('tube'), type: GIB_SKINNED | GIB_UPRIGHT },
    { name: gib('head'), type: GIB_SKINNED | GIB_METALLIC | GIB_HEAD },
  ], sys);
}

function supertank_dead_321(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -60, y: -60, z: 0 };
  self.maxs = { x: 60, y: 60, z: 72 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  self.nextthink = 0;
  sys.linkentity(self);
}

function supertank_dead(self: Entity, sys: EntitySystem): void {
  // no blowy on deady
  if (self.spawnflags & SPAWNFLAG_MONSTER_DEAD) {
    self.deadflag = DeadFlag.Alive;
    self.takedamage = true;
    return;
  }
  supertank_gib(self, sys);
}

function BossLoop(self: Entity): void {
  if (!(self.spawnflags & SPAWNFLAG_SUPERTANK_LONG_DEATH)) return;
  if (self.count) self.count--;
  else self.spawnflags &= ~SPAWNFLAG_SUPERTANK_LONG_DEATH;
  self.monsterinfo.nextframe = FRAME.death_19;
}

// 3.21 explodes from the last frame (BossExplode takes over thinking), the rerelease from the first
const supertank_move_death_321 = mmove(FRAME.death_1, FRAME.death_24, mframes(ai_move, 0, { 23: BossExplode321 }, 24), supertank_dead_321);
const supertank_move_death = mmove(FRAME.death_1, FRAME.death_24, mframes(ai_move, 0, { 0: BossExplode, 23: BossLoop }, 24), supertank_dead);

function supertank_die(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NORM, 0);
    self.deadflag = DeadFlag.Dead;
    self.takedamage = false;
    self.count = 0;
    M_SetAnimation(self, supertank_move_death_321, sys);
    return;
  }

  if (self.spawnflags & SPAWNFLAG_MONSTER_DEAD) {
    if (M_CheckGib(self, mod, sys.ruleset)) {
      supertank_gib(self, sys);
      self.deadflag = DeadFlag.Dead;
      return;
    }
    if (self.deadflag) return;
  } else {
    sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NORM, 0);
    self.deadflag = DeadFlag.Dead;
    self.takedamage = false;
  }
  M_SetAnimation(self, supertank_move_death, sys);
}

/** QUAKED monster_supertank (1 .5 0) (-64 -64 0) (64 64 72) Ambush Trigger_Spawn Sight Powershield LongDeath */
export function SP_monster_supertank(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const v321 = sys.ruleset === 'v321';
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_supertank';
  for (const s of Object.values(sound)) sys.soundIndex(s);
  if (!v321) for (const s of ['gunner/gunatck3.wav', 'infantry/infatck1.wav', 'tank/rocket.wav']) sys.soundIndex(s);

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/boss1/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  if (!v321) for (const g of GIBS) sys.modelIndex(g);

  self.mins = { x: -64, y: -64, z: 0 };
  self.maxs = { x: 64, y: 64, z: 112 };

  self.health = Math.trunc(1500 * context.health_multiplier);
  self.max_health = self.health;
  self.gib_health = -500;
  self.mass = 800;
  self.takedamage = true;

  self.pain = SP_monster_supertank_pain(sys);
  self.die = SP_monster_supertank_die(sys);

  const mi = self.monsterinfo;
  mi.stand = supertank_stand;
  mi.walk = supertank_walk;
  mi.run = supertank_run;
  mi.attack = supertank_attack;
  mi.search = supertank_search;
  mi.melee = undefined;
  mi.sight = undefined;
  if (!v321) {
    mi.blocked = SP_monster_supertank_blocked(sys);
    mi.setskin = supertank_setskin;
  }

  sys.linkentity(self);

  M_SetAnimation(self, supertank_move_stand, sys);
  mi.scale = 1;

  if (!v321 && self.spawnflags & SPAWNFLAG_SUPERTANK_POWERSHIELD) {
    if (!context.keyValues || !('power_armor_type' in context.keyValues)) mi.power_armor_type = ItemId.IT_ITEM_POWER_SHIELD;
    if (!context.keyValues || !('power_armor_power' in context.keyValues)) mi.power_armor_power = 400;
  }

  walkmonster_start(self, sys);

  if (!v321) mi.aiflags |= AIFlags.IgnoreShots;
}

export function registerSupertankSpawns(registry: SpawnRegistry): void {
  registry.register('monster_supertank', SP_monster_supertank);

  // RAFAEL: boss5 is the supertank with a power shield
  registry.register('monster_boss5', (self, ctx) => {
    self.spawnflags |= SPAWNFLAG_SUPERTANK_POWERSHIELD;
    SP_monster_supertank(self, ctx);
    ctx.entities.soundIndex('weapons/railgr1a.wav');
    self.skin = 2;
    self.classname = 'monster_boss5';
  });
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_supertank_pain = bound('entities/monsters/supertank:SP_monster_supertank_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => supertank_pain(s, damage, mod, sys));
const SP_monster_supertank_die = bound('entities/monsters/supertank:SP_monster_supertank_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, _damage, _point, mod) => supertank_die(s, mod, sys));
const SP_monster_supertank_blocked = bound('entities/monsters/supertank:SP_monster_supertank_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => blocked_checkplat(sys, s, dist));

saveables('entities/monsters/supertank', { TreadSound, supertank_search, supertank_stand, supertank_walk, supertank_run, runEnd, supertankRocket, supertankMachineGun, supertankGrenade, supertank_reattack1, supertank_attack, supertank_setskin, supertank_dead_321, supertank_dead, BossLoop, SP_monster_supertank, supertank_move_stand, supertank_move_run, supertank_move_forward, supertank_move_attack1, supertank_move_end_attack1, supertank_move_attack2_321, supertank_move_attack2, supertank_move_attack4, supertank_move_pain1, supertank_move_pain2, supertank_move_pain3, supertank_move_death_321, supertank_move_death });

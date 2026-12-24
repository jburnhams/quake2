/**
 * The shambler, ported whole from the rerelease m_shambler.cpp: every move, frame function, sound
 * and random draw in the C's order. 3.21 has none.
 */
import { CONTENTS_LAVA, CONTENTS_SLIME, MASK_PROJECTILE, RenderFx, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { PredictAim } from '../../ai/rogue.js';
import { fire_bullet } from '../../combat/lead.js';
import { CanDamage } from '../../combat/radius.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fadd, fAngleVectors, fscale } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import {
  GIB_HEAD,
  MELEE_DISTANCE,
  M_AllowSpawn,
  M_CheckClearShot,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  brandom,
  fire_hit,
  mframes,
  mmove,
  monster_dead,
  timeAfter,
} from './support.js';
import { saveables, bound, saveable } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

/** m_shambler.h: the frames this file names. */
const FRAME = {
  stand01: 0, stand17: 16, walk01: 17, walk12: 28, run01: 29, run06: 34, smash01: 35, smash12: 46, swingr01: 47, swingr09: 55,
  swingl01: 56, swingl09: 64, magic01: 65, magic09: 73, magic12: 76, pain01: 77, pain06: 82, death01: 83, death11: 93,
} as const;

const SPAWNFLAG_SHAMBLER_PRECISE = 1;

/** The sounds, in SP_monster_shambler's order. */
const sound = {
  pain: 'shambler/shurt2.wav',
  idle: 'shambler/sidle.wav',
  die: 'shambler/sdeath.wav',
  windup: 'shambler/sattck1.wav',
  melee1: 'shambler/melee1.wav',
  melee2: 'shambler/melee2.wav',
  sight: 'shambler/ssight.wav',
  smack: 'shambler/smack.wav',
  boom: 'shambler/sboom.wav',
};

function shambler_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

const v = (x: number, y: number, z: number): Vec3 => ({ x: Math.fround(x), y: Math.fround(y), z: Math.fround(z) });
const lightning_left_hand: Vec3[] = [v(44, 36, 25), v(10, 44, 57), v(-1, 40, 70), v(-10, 34, 75), v(7.4, 24, 89)];
const lightning_right_hand: Vec3[] = [v(28, -38, 25), v(31, -7, 70), v(20, 0, 80), v(16, 1.2, 81), v(27, -11, 83)];

function shambler_lightning_update(self: Entity, sys: EntitySystem): void {
  const lightning = self.beam;
  if (self.frame >= FRAME.magic01 + lightning_left_hand.length) {
    if (lightning) sys.free(lightning);
    self.beam = null;
    return;
  }
  if (!lightning) return;

  const { forward, right } = fAngleVectors(self.angles);
  lightning.origin = M_ProjectFlashSource(self, lightning_left_hand[self.frame - FRAME.magic01]!, forward, right, sys);
  lightning.old_origin = M_ProjectFlashSource(self, lightning_right_hand[self.frame - FRAME.magic01]!, forward, right, sys);
  sys.linkentity(lightning);
}

function shambler_windup(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.windup, 1, ATTN_NORM, 0);

  const lightning = sys.spawn();
  self.beam = lightning;
  lightning.modelindex = sys.modelIndex('models/proj/lightning/tris.md2');
  lightning.renderfx |= RenderFx.Beam;
  lightning.owner = self;
  shambler_lightning_update(self, sys);
}

function shambler_idle(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

function shambler_maybe_idle(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() > 0.8) sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

const shambler_move_stand = mmove(FRAME.stand01, FRAME.stand17, mframes(ai_stand, 0, {}, 17), null);

function shambler_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, shambler_move_stand, sys);
}

const shambler_move_walk = mmove(
  FRAME.walk01,
  FRAME.walk12,
  mframes(ai_walk, [10, 9, 9, 5, 6, 12, 8, 3, 13, 9, 7, 5], { 10: shambler_maybe_idle }),
  null,
);

function shambler_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, shambler_move_walk, sys);
}

const shambler_move_run = mmove(FRAME.run01, FRAME.run06, mframes(ai_run, [20, 24, 20, 20, 24, 20], { 5: shambler_maybe_idle }), null);

function shambler_run(self: Entity, sys: EntitySystem): void {
  if (self.enemy?.client) self.monsterinfo.aiflags |= AIFlags.Brutal;
  else self.monsterinfo.aiflags &= ~AIFlags.Brutal;

  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? shambler_move_stand : shambler_move_run, sys);
}

const shambler_move_pain = mmove(FRAME.pain01, FRAME.pain06, mframes(ai_move, 0, {}, 6), shambler_run);

function shambler_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.timestamp) return;

  self.timestamp = timeAfter(sys, 1);
  sys.sound(self, CHAN_AUTO, sound.pain, 1, ATTN_NORM, 0);

  if (mod !== DamageMod.CHAINFIST && damage <= 30 && sys.rng.frandom() > Math.fround(0.2)) return;

  // If hard or nightmare, don't go into pain while attacking
  if (sys.skill >= 2) {
    if (self.frame >= FRAME.smash01 && self.frame <= FRAME.smash12) return;
    if (self.frame >= FRAME.swingl01 && self.frame <= FRAME.swingl09) return;
    if (self.frame >= FRAME.swingr01 && self.frame <= FRAME.swingr09) return;
  }

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 2000);
  M_SetAnimation(self, shambler_move_pain, sys);
}

/** save for aiming the shot */
function ShamblerSaveLoc(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  self.pos1 = { x: enemy.origin.x, y: enemy.origin.y, z: Math.fround(enemy.origin.z + enemy.viewheight) };
  self.monsterinfo.nextframe = FRAME.magic09;

  sys.sound(self, CHAN_WEAPON, sound.boom, 1, ATTN_NORM, 0);
  shambler_lightning_update(self, sys);
}

function FindShamblerOffset(self: Entity, sys: EntitySystem): Vec3 {
  for (let i = 0; i < 8; i++) {
    const offset = { x: 0, y: 0, z: 48 - 4 * i };
    if (M_CheckClearShot(self, offset, sys)) return offset;
  }
  return { x: 0, y: 0, z: 48 };
}

function ShamblerCastLightning(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;

  const offset = FindShamblerOffset(self, sys);
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, offset, forward, right, sys);

  // calc direction to where we targeted
  const precise = self.spawnflags & SPAWNFLAG_SHAMBLER_PRECISE;
  const dir = PredictAim(sys, self, enemy, start, 0, false, precise ? 0 : Math.fround(0.1)).aimdir;

  const end = fadd(start, fscale(dir, 8192));
  const tr = sys.trace(start, null, null, end, self, MASK_PROJECTILE | CONTENTS_SLIME | CONTENTS_LAVA);

  sys.multicast(start, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.LIGHTNING, self, sys.world, start, tr.endpos);

  fire_bullet(self, start, dir, sys.rng.irandomRange(8, 12), 15, 0, 0, DamageMod.TESLA, sys);
}

const shambler_attack_magic = mmove(
  FRAME.magic01,
  FRAME.magic12,
  [
    ...mframes(ai_charge, 0, { 0: shambler_windup, 1: shambler_lightning_update, 2: shambler_lightning_update }, 3),
    ...mframes(ai_move, 0, { 0: shambler_lightning_update, 1: shambler_lightning_update, 2: ShamblerSaveLoc }, 4),
    ...mframes(ai_charge, 0, {}, 1),
    ...mframes(ai_move, 0, { 0: ShamblerCastLightning, 1: ShamblerCastLightning, 2: ShamblerCastLightning }, 4),
  ],
  shambler_run,
);

function shambler_attack(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, shambler_attack_magic, sys);
}

function shambler_melee1(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.melee1, 1, ATTN_NORM, 0);
}

function shambler_melee2(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.melee2, 1, ATTN_NORM, 0);
}

/** A claw or smash that reaches the enemy: irandom(min, min + 10) damage. */
function swipe(self: Entity, min: number, kick: number, sys: EntitySystem): void {
  if (!CanDamage(self.enemy!, self, sys)) return;

  const aim = { x: MELEE_DISTANCE, y: self.mins.x, z: -4 };
  if (fire_hit(self, aim, sys.rng.irandomRange(min, min + 10), kick, sys)) sys.sound(self, CHAN_WEAPON, sound.smack, 1, ATTN_NORM, 0);
}

function sham_smash10(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  ai_charge(self, 0, sys);
  if (self.enemy) swipe(self, 110, 120, sys);
}

function ShamClaw(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  ai_charge(self, 10, sys);
  if (self.enemy) swipe(self, 70, 80, sys);
}

const shambler_attack_smash = mmove(
  FRAME.smash01,
  FRAME.smash12,
  mframes(ai_charge, [2, 6, 6, 5, 4, 1, 0, 0, 0, 0, 5, 4], { 0: shambler_melee1, 9: sham_smash10 }),
  shambler_run,
);

const shambler_attack_swingl = mmove(
  FRAME.swingl01,
  FRAME.swingl09,
  mframes(ai_charge, [5, 3, 7, 3, 7, 9, 5, 4, 8], { 0: shambler_melee1, 6: ShamClaw, 8: sham_swingl9 }),
  shambler_run,
);

const shambler_attack_swingr = mmove(
  FRAME.swingr01,
  FRAME.swingr09,
  mframes(ai_charge, [1, 8, 14, 7, 3, 6, 6, 3, 8], { 0: shambler_melee2, 6: ShamClaw, 8: sham_swingr9 }),
  shambler_run,
);

function sham_swingl9(self: Entity, sys: EntitySystem): void {
  ai_charge(self, 8, sys);

  if (brandom(sys) && self.enemy && range_to(self, self.enemy) < MELEE_DISTANCE) M_SetAnimation(self, shambler_attack_swingr, sys);
}

function sham_swingr9(self: Entity, sys: EntitySystem): void {
  ai_charge(self, 1, sys);
  ai_charge(self, 10, sys);

  if (brandom(sys) && self.enemy && range_to(self, self.enemy) < MELEE_DISTANCE) M_SetAnimation(self, shambler_attack_swingl, sys);
}

function shambler_melee(self: Entity, sys: EntitySystem): void {
  const chance = sys.rng.frandom();
  if (chance > 0.6 || self.health === 600) M_SetAnimation(self, shambler_attack_smash, sys);
  else if (chance > 0.3) M_SetAnimation(self, shambler_attack_swingl, sys);
  else M_SetAnimation(self, shambler_attack_swingr, sys);
}

function shambler_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -0 };
  monster_dead(self, sys);
}

function shambler_shrink(self: Entity, sys: EntitySystem): void {
  // a rerelease addition: 3.21 corpses keep their box until the death move ends
  if (sys.ruleset === 'v321') return;
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const shambler_move_death = mmove(FRAME.death01, FRAME.death11, mframes(ai_move, 0, { 2: shambler_shrink }, 11), shambler_dead);

function shambler_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (self.beam) {
    sys.free(self.beam);
    self.beam = null;
  }
  if (self.beam2) {
    sys.free(self.beam2);
    self.beam2 = null;
  }

  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    ThrowGibs(
      self,
      damage,
      [
        { name: 'models/objects/gibs/sm_meat/tris.md2' },
        { name: 'models/objects/gibs/chest/tris.md2' },
        { name: 'models/objects/gibs/head2/tris.md2', type: GIB_HEAD },
      ],
      sys,
    );
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_VOICE, sound.die, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  M_SetAnimation(self, shambler_move_death, sys);
}

export function SP_monster_shambler(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_shambler';
  self.model = 'models/monsters/shambler/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -32, y: -32, z: -24 };
  self.maxs = { x: 32, y: 32, z: 64 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  sys.modelIndex('models/proj/lightning/tris.md2');
  for (const name of Object.values(sound)) sys.soundIndex(name);

  self.health = Math.trunc(Math.fround(600 * context.health_multiplier));
  self.max_health = self.health;
  self.gib_health = -60;
  self.mass = 500;

  self.pain = SP_monster_shambler_pain(sys);
  self.die = SP_monster_shambler_die(sys);

  const mi = self.monsterinfo;
  mi.stand = SP_monster_shambler_stand(sys);
  mi.walk = SP_monster_shambler_walk(sys);
  mi.run = SP_monster_shambler_run(sys);
  mi.dodge = undefined;
  mi.attack = SP_monster_shambler_attack(sys);
  mi.melee = SP_monster_shambler_melee(sys);
  mi.sight = SP_monster_shambler_sight(sys);
  mi.idle = SP_monster_shambler_idle(sys);
  mi.blocked = undefined;
  mi.setskin = SP_monster_shambler_setskin;

  sys.linkentity(self);

  if (self.spawnflags & SPAWNFLAG_SHAMBLER_PRECISE) mi.aiflags |= AIFlags.IgnoreShots;

  M_SetAnimation(self, shambler_move_stand, sys);
  mi.scale = 1;

  walkmonster_start(self, sys);
}

export function registerShamblerSpawns(registry: SpawnRegistry): void {
  registry.register('monster_shambler', SP_monster_shambler);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_shambler_pain = bound('entities/monsters/shambler:SP_monster_shambler_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => shambler_pain(s, damage, mod, sys));
const SP_monster_shambler_die = bound('entities/monsters/shambler:SP_monster_shambler_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => shambler_die(s, damage, mod, sys));
const SP_monster_shambler_stand = bound('entities/monsters/shambler:SP_monster_shambler_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => shambler_stand(s, sys));
const SP_monster_shambler_walk = bound('entities/monsters/shambler:SP_monster_shambler_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => shambler_walk(s, sys));
const SP_monster_shambler_run = bound('entities/monsters/shambler:SP_monster_shambler_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => shambler_run(s, sys));
const SP_monster_shambler_attack = bound('entities/monsters/shambler:SP_monster_shambler_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => shambler_attack(s, sys));
const SP_monster_shambler_melee = bound('entities/monsters/shambler:SP_monster_shambler_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => shambler_melee(s, sys));
const SP_monster_shambler_sight = bound('entities/monsters/shambler:SP_monster_shambler_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => shambler_sight(s, sys));
const SP_monster_shambler_idle = bound('entities/monsters/shambler:SP_monster_shambler_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => shambler_idle(s, sys));
const SP_monster_shambler_setskin = saveable<NonNullable<MonsterInfo['setskin']>>('entities/monsters/shambler:SP_monster_shambler_setskin', () => {});

saveables('entities/monsters/shambler', { shambler_lightning_update, shambler_windup, shambler_maybe_idle, shambler_run, ShamblerSaveLoc, ShamblerCastLightning, shambler_melee1, shambler_melee2, sham_smash10, ShamClaw, sham_swingl9, sham_swingr9, shambler_dead, shambler_shrink, SP_monster_shambler, shambler_move_stand, shambler_move_walk, shambler_move_run, shambler_move_pain, shambler_attack_magic, shambler_attack_smash, shambler_attack_swingl, shambler_attack_swingr, shambler_move_death });

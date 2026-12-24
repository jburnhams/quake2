/**
 * The Makron, ported whole from m_boss32.c (3.21) and m_boss32.cpp (rerelease): the rising entrance,
 * BFG, hyperblaster and railgun, pain, the death that leaves his torso behind. Every move, frame
 * function and random draw is the C's, in the C's order. jorg.ts throws him out.
 */
import { walkmonster_start } from '../../ai/monsterStart.js';
import { M_CheckAttack_Base, ai_charge, ai_move, ai_run, ai_stand } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, fadd, fnormalized, fscale, fsub, fvectoangles, vectoangles321 } from '../../fvec.js';
import { EntityEffects, type Vec3 } from '@quake2ts/shared';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  GIB_HEAD,
  GIB_METALLIC,
  GIB_NONE,
  M_AllowSpawn,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGib,
  ThrowGib321,
  ThrowGibs,
  ThrowHead321,
  bossCheckAttack321,
  mframes,
  mmove,
  monster_dead,
  monster_fire_bfg,
  monster_fire_blaster,
  monster_fire_railgun,
  timeAfter,
} from './support.js';
import { saveable, saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const f = Math.fround;

/** m_boss32.h: the frames this file names. */
const FRAME = {
  active01: 188, active13: 200, attak301: 201, attak308: 208, attak401: 209, attak405: 213, attak413: 221, attak421: 229, attak426: 234,
  attak501: 235, attak516: 250, death201: 251, death295: 345, death320: 365, pain401: 379, pain404: 382, pain501: 383, pain504: 386,
  pain601: 387, pain627: 413, stand201: 414, stand260: 473, walk204: 477, walk213: 486,
} as const;

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NONE = 0;
const ATTN_NORM = 1;

const RIDER = 'models/monsters/boss3/rider/tris.md2';

/** In the order MakronPrecache indexes them; id's names are crossed, pain4 is pain3.wav. */
const sound = {
  pain4: 'makron/pain3.wav',
  pain5: 'makron/pain2.wav',
  pain6: 'makron/pain1.wav',
  death: 'makron/death.wav',
  stepLeft: 'makron/step1.wav',
  stepRight: 'makron/step2.wav',
  bfg: 'makron/bfg_fire.wav',
  brainsplorch: 'makron/brain1.wav',
  prerailgun: 'makron/rail_up.wav',
  popup: 'makron/popup.wav',
  taunt1: 'makron/voice4.wav',
  taunt2: 'makron/voice3.wav',
  taunt3: 'makron/voice.wav',
  hit: 'makron/bhit.wav',
};

export function MakronPrecache(sys: EntitySystem): void {
  for (const s of Object.values(sound)) sys.soundIndex(s);
  sys.modelIndex(RIDER);
}

const say = (channel: number, name: string, attenuation: number) => (self: Entity, sys: EntitySystem) =>
  sys.sound(self, channel, name, 1, attenuation, 0);

const makron_hit = say(CHAN_AUTO, sound.hit, ATTN_NONE);
const makron_popup = say(CHAN_BODY, sound.popup, ATTN_NONE);
const makron_step_left = say(CHAN_BODY, sound.stepLeft, ATTN_NORM);
const makron_step_right = say(CHAN_BODY, sound.stepRight, ATTN_NORM);
const makron_brainsplorch = say(CHAN_VOICE, sound.brainsplorch, ATTN_NORM);
const makron_prerailgun = say(CHAN_WEAPON, sound.prerailgun, ATTN_NORM);

function makron_taunt(self: Entity, sys: EntitySystem): void {
  const old = sys.ruleset === 'v321';
  const r = sys.rng.frandom();
  const name = r <= (old ? 0.3 : f(0.3)) ? sound.taunt1 : r <= (old ? 0.6 : f(0.6)) ? sound.taunt2 : sound.taunt3;
  sys.sound(self, CHAN_AUTO, name, 1, ATTN_NONE, 0);
}

//
// stand, walk, run
//

const makron_move_stand = mmove(FRAME.stand201, FRAME.stand260, mframes(ai_stand, 0, {}, 60), null);

function makron_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, makron_move_stand, sys);
}

// id's walk move points at the run table, so walking is ai_run too
const makron_move_run = mmove(
  FRAME.walk204,
  FRAME.walk213,
  mframes(ai_run, [3, 12, 8, 8, 8, 6, 12, 9, 6, 12], { 0: makron_step_left, 4: makron_step_right }),
  null,
);

function makron_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, makron_move_run, sys);
}

function makron_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? makron_move_stand : makron_move_run, sys);
}

const runEnd = (self: Entity, sys: EntitySystem) => makron_run(self, sys);

const makron_move_sight = mmove(FRAME.active01, FRAME.active13, mframes(ai_move, 0, {}, 13), runEnd);

function makron_sight(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, makron_move_sight, sys);
}

//
// attacks
//

function flashSource(self: Entity, id: number, sys: EntitySystem): Vec3 {
  const { forward, right } = fAngleVectors(self.angles);
  return M_ProjectFlashSource(self, monster_flash_offset[id]!, forward, right, sys);
}

const eyesOf = (e: Entity): Vec3 => ({ ...e.origin, z: f(e.origin.z + e.viewheight) });

function makronBFG(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  const start = flashSource(self, MZ2.MAKRON_BFG, sys);
  const dir = fnormalized(fsub(eyesOf(self.enemy), start));
  sys.sound(self, CHAN_VOICE, sound.bfg, 1, ATTN_NORM, 0);
  monster_fire_bfg(self, start, dir, 50, 300, 100, 300, MZ2.MAKRON_BFG, sys);
}

function MakronSaveloc(self: Entity): void {
  if (self.enemy) self.pos1 = eyesOf(self.enemy);
}

function MakronRailgun(self: Entity, sys: EntitySystem): void {
  const start = flashSource(self, MZ2.MAKRON_RAILGUN_1, sys);
  monster_fire_railgun(self, start, fnormalized(fsub(self.pos1, start)), 50, 100, MZ2.MAKRON_RAILGUN_1, sys);
}

function MakronHyperblaster(self: Entity, sys: EntitySystem): void {
  const old = sys.ruleset === 'v321';
  const flash = MZ2.MAKRON_BLASTER_1 + (self.frame - FRAME.attak405);
  const start = flashSource(self, flash, sys);

  let pitch = 0;
  if (self.enemy) {
    const vec = fsub(eyesOf(self.enemy), start);
    pitch = (old ? vectoangles321(vec) : fvectoangles(vec)).x;
  }
  const yaw = self.frame <= FRAME.attak413
    ? f(self.angles.y - 10 * (self.frame - FRAME.attak413))
    : f(self.angles.y + 10 * (self.frame - FRAME.attak421));

  const { forward } = fAngleVectors({ x: pitch, y: yaw, z: 0 });
  // 3.21 flashes barrel 1 whatever the frame
  monster_fire_blaster(self, start, forward, 15, 1000, old ? MZ2.MAKRON_BLASTER_1 : flash, EntityEffects.Blaster, sys);
}

// ai_charge for the first `charging` frames, then ai_move
const attackFrames = (count: number, charging: number, thinks: Parameters<typeof mframes>[2]) =>
  mframes(null, 0, thinks, count).map((frame, i) => ({ ...frame, ai: i < charging ? ai_charge : ai_move }));

const makron_move_attack3 = mmove(FRAME.attak301, FRAME.attak308, attackFrames(8, 4, { 3: makronBFG }), runEnd);
const makron_move_attack4 = mmove(
  FRAME.attak401,
  FRAME.attak426,
  attackFrames(26, 4, Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i + 4, MakronHyperblaster]))),
  runEnd,
);
const makron_move_attack5 = mmove(
  FRAME.attak501,
  FRAME.attak516,
  attackFrames(16, 8, { 0: makron_prerailgun, 7: MakronSaveloc, 8: MakronRailgun }),
  runEnd,
);

function makron_attack(self: Entity, sys: EntitySystem): void {
  const old = sys.ruleset === 'v321';
  const r = sys.rng.frandom();
  const move = r <= (old ? 0.3 : f(0.3)) ? makron_move_attack3 : r <= (old ? 0.6 : f(0.6)) ? makron_move_attack4 : makron_move_attack5;
  M_SetAnimation(self, move, sys);
}

//
// pain
//

const makron_move_pain4 = mmove(FRAME.pain401, FRAME.pain404, mframes(ai_move, 0, {}, 4), runEnd);
const makron_move_pain5 = mmove(FRAME.pain501, FRAME.pain504, mframes(ai_move, 0, {}, 4), runEnd);
const makron_move_pain6 = mmove(FRAME.pain601, FRAME.pain627, mframes(ai_move, 0, { 15: makron_popup, 23: makron_taunt }, 27), runEnd);

function makron_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  const old = sys.ruleset === 'v321';
  if (old) {
    if (self.health < Math.trunc(self.max_health / 2)) self.skin = 1;
  } else if (self.monsterinfo.current_move === makron_move_sight) {
    return;
  }

  if (sys.timeSeconds < self.pain_debounce_time) return;

  // lessen the chance of him going into his pain frames
  if ((old || mod !== DamageMod.CHAINFIST) && damage <= 25 && sys.rng.frandom() < (old ? 0.2 : f(0.2))) return;

  self.pain_debounce_time = old ? sys.timeSeconds + 3 : timeAfter(sys, 3000);
  if (old && sys.skill === 3) return; // no pain anims in nightmare

  let pain6 = false;
  if (damage <= 40) sys.sound(self, CHAN_VOICE, sound.pain4, 1, ATTN_NONE, 0);
  else if (damage <= 110) sys.sound(self, CHAN_VOICE, sound.pain5, 1, ATTN_NONE, 0);
  else {
    if (old) {
      // 3.21's dangling else: the second roll is the failed first one's, and over 150 nothing rolls
      pain6 = damage <= 150 && (sys.rng.frandom() <= 0.45 || sys.rng.frandom() <= 0.35);
    } else {
      pain6 = sys.rng.frandom() <= (damage <= 150 ? f(0.45) : f(0.35));
    }
    if (pain6) sys.sound(self, CHAN_VOICE, sound.pain6, 1, ATTN_NONE, 0);
  }

  if (!old && !M_ShouldReactToPain(self, mod, sys)) return;

  if (damage <= 40) M_SetAnimation(self, makron_move_pain4, sys);
  else if (damage <= 110) M_SetAnimation(self, makron_move_pain5, sys);
  else if (pain6) M_SetAnimation(self, makron_move_pain6, sys);
}

function makron_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

//
// the torso left behind
//

function makron_torso_think(self: Entity, sys: EntitySystem): void {
  if (++self.frame >= FRAME.death320) self.frame = 346;
  self.nextthink = timeAfter(sys, 100);
  if (sys.ruleset !== 'v321' && self.angles.x > 0) self.angles = { ...self.angles, x: Math.max(0, f(self.angles.x - 15)) };
}

function makron_torso(ent: Entity, sys: EntitySystem): void {
  const old = sys.ruleset === 'v321';
  if (old) {
    ent.movetype = MoveType.None;
    ent.solid = Solid.Not;
    ent.mins = { x: -8, y: -8, z: 0 };
    ent.maxs = { x: 8, y: 8, z: 8 };
  }
  ent.frame = 346;
  ent.model = RIDER;
  ent.modelindex = sys.modelIndex(RIDER);
  ent.think = makron_torso_think2(sys);
  ent.nextthink = timeAfter(sys, old ? 200 : 100);
  ent.sound = sys.soundIndex('makron/spine.wav');
  if (!old) {
    ent.skin = 1;
    ent.movetype = MoveType.Toss;
    ent.effects = EntityEffects.Gib;
    const { forward, up } = fAngleVectors(ent.angles);
    ent.velocity = fadd(fadd(ent.velocity, fscale(up, 120)), fscale(forward, -120));
    ent.origin = fadd(ent.origin, fscale(forward, -10));
    ent.angles = { ...ent.angles, x: 90 };
    ent.avelocity = { x: 0, y: 0, z: 0 };
  }
  sys.linkentity(ent);
}

function makron_spawn_torso(self: Entity, sys: EntitySystem): void {
  const torso = ThrowGib(self, RIDER, 0, GIB_NONE, self.scale, sys);
  if (!torso) return;
  torso.origin = { ...self.origin };
  torso.angles = { ...self.angles };
  self.maxs = { ...self.maxs, z: f(self.maxs.z - torso.maxs.z) };
  torso.origin = { ...torso.origin, z: f(torso.origin.z + f(self.maxs.z - 15)) };
  makron_torso(torso, sys);
}

//
// death
//

function makron_dead(self: Entity, sys: EntitySystem): void {
  const old = sys.ruleset === 'v321';
  self.mins = { x: -60, y: -60, z: 0 };
  self.maxs = { x: 60, y: 60, z: old ? 72 : 24 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  if (old) self.nextthink = 0;
  sys.linkentity(self);
  if (!old) monster_dead(self, sys);
}

const DEATH2_DISTS = [
  -15, 3, -12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 11, 12, 11, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 7, 6, 0, 0, -1, 2,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -6, -4, -6, -4, -4, 0, 0,
  0, 0, -2, -5, -3, -8, -3, -7, -4, -4, -6, -7, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, -2, 0, 0, 2, 0, 27, 26, 0, 0, 0,
];

const makron_move_death2 = mmove(
  FRAME.death201,
  FRAME.death295,
  mframes(ai_move, DEATH2_DISTS, {
    3: makron_step_left,
    17: makron_step_right,
    35: makron_step_left,
    55: makron_step_right,
    57: makron_step_left,
    64: makron_step_right,
    66: makron_step_left,
    69: makron_step_right,
    72: makron_step_left,
    90: makron_hit,
    92: makron_brainsplorch,
  }),
  makron_dead,
);

function makron_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  const old = sys.ruleset === 'v321';
  self.sound = 0;

  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    const meat = 'models/objects/gibs/sm_meat/tris.md2';
    const metal = 'models/objects/gibs/sm_metal/tris.md2';
    const gear = 'models/objects/gibs/gear/tris.md2';
    if (old) {
      ThrowGib321(self, meat, damage, GIB_NONE, sys);
      for (let n = 0; n < 4; n++) ThrowGib321(self, metal, damage, GIB_METALLIC, sys);
      ThrowHead321(self, gear, damage, GIB_METALLIC, sys);
    } else {
      ThrowGibs(self, damage, [{ name: meat }, { count: 4, name: metal, type: GIB_METALLIC }, { name: gear, type: GIB_METALLIC | GIB_HEAD }], sys);
    }
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NONE, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  if (old) {
    const torso = sys.spawn();
    torso.origin = { ...self.origin, y: f(self.origin.y - 84) };
    torso.angles = { ...self.angles };
    makron_torso(torso, sys);
    M_SetAnimation(self, makron_move_death2, sys);
    return;
  }

  self.svflags |= ServerFlags.DeadMonster;
  M_SetAnimation(self, makron_move_death2, sys);
  makron_spawn_torso(self, sys);
  self.mins = { x: -60, y: -60, z: 0 };
  self.maxs = { x: 60, y: 60, z: 48 };
}

const makron_checkattack321 = saveable('entities/monsters/makron:checkattack321', (s: Entity, system: EntitySystem) => bossCheckAttack321(s, system, 0.4, 0.2));
const makron_checkattack = saveable('entities/monsters/makron:checkattack', (s: Entity, system: EntitySystem) => M_CheckAttack_Base(s, system, f(0.4), f(0.8), f(0.4), f(0.2), 0, 0));

/** QUAKED monster_makron (1 .5 0) (-30 -30 0) (30 30 90) Ambush Trigger_Spawn Sight */
export function SP_monster_makron(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const old = sys.ruleset === 'v321';
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  // 3.21's SP_monster_makron names nothing: the one jorg throws out stays "noclass"
  if (!old) self.classname = 'monster_makron';
  MakronPrecache(sys);

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = RIDER;
  self.modelindex = sys.modelIndex(RIDER);
  self.mins = { x: -30, y: -30, z: 0 };
  self.maxs = { x: 30, y: 30, z: 90 };

  self.health = Math.trunc(3000 * context.health_multiplier);
  self.max_health = self.health;
  self.gib_health = -2000;
  self.mass = 500;
  self.takedamage = true;

  self.pain = SP_monster_makron_pain(sys);
  self.die = SP_monster_makron_die(sys);

  const mi = self.monsterinfo;
  mi.stand = makron_stand;
  mi.walk = makron_walk;
  mi.run = makron_run;
  mi.dodge = undefined;
  mi.attack = makron_attack;
  mi.melee = undefined;
  mi.sight = SP_monster_makron_sight(sys);
  mi.checkattack = old ? makron_checkattack321 : makron_checkattack;
  if (!old) mi.setskin = makron_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, makron_move_sight, sys);
  mi.scale = 1;

  walkmonster_start(self, sys);

  if (!old) mi.aiflags |= AIFlags.IgnoreShots;
}

export function registerMakronSpawns(registry: SpawnRegistry): void {
  // 3.21's spawn table (g_spawn.c) has no monster_makron: a map that places one gets nothing, and
  // only jorg's MakronToss makes him. The rerelease lists him.
  registry.register('monster_makron', (self, context) => {
    if (context.entities.ruleset !== 'v321') return SP_monster_makron(self, context);
    context.warn("monster_makron doesn't have a spawn function");
    context.entities.free(self);
  });
}

// Callbacks entities hold, named so a save can restore them.
const makron_torso_think2 = bound('entities/monsters/makron:makron_torso_think2', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => makron_torso_think(e, sys));
const SP_monster_makron_pain = bound('entities/monsters/makron:SP_monster_makron_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => makron_pain(s, damage, mod, sys));
const SP_monster_makron_die = bound('entities/monsters/makron:SP_monster_makron_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => makron_die(s, damage, mod, sys));
const SP_monster_makron_sight = bound('entities/monsters/makron:SP_monster_makron_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => makron_sight(s, sys));

saveables('entities/monsters/makron', { makron_hit, makron_popup, makron_step_left, makron_step_right, makron_brainsplorch, makron_prerailgun, makron_taunt, makron_stand, makron_walk, makron_run, runEnd, makronBFG, MakronSaveloc, MakronRailgun, MakronHyperblaster, makron_attack, makron_setskin, makron_dead, makron_move_stand, makron_move_run, makron_move_sight, makron_move_attack3, makron_move_attack4, makron_move_attack5, makron_move_pain4, makron_move_pain5, makron_move_pain6, makron_move_death2 });

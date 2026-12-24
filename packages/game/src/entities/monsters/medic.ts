/**
 * The medic and medic commander, ported whole from the rerelease m_medic.cpp: finding and reviving
 * corpses with the cable, the blaster and hyperblaster attacks, ducks and sidesteps, and the
 * commander's reinforcements. Every move, frame function and random draw is the C's, in the C's
 * order. 3.21's medic is in medic321.ts.
 */
import { MASK_MONSTERSOLID, MASK_PROJECTILE, MASK_SOLID, MASK_WATER, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { FindTarget, FoundTarget, HuntTarget, M_CheckAttack, ai_charge, coopSpawnTarget, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_MELEE } from '../../ai/constants.js';
import { M_SetEffects, cleanupHealTarget, monsterThinkFor } from '../../ai/monster.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { anglemodf } from '../../ai/m_move.js';
import { blocked_checkplat } from '../../ai/rogue.js';
import { checkGroundSpawnPoint, checkSpawnPoint, createGroundMonster, findSpawnPoint } from '../../ai/spawn_utils.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { MulticastType } from '../../imports.js';
import { fAngleVectors, fadd, flength, fnormalized, fscale, fsub } from '../../fvec.js';
import { DeadFlag, Entity, EntityEffects, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove, type Reinforcement } from '../entity.js';
import { fire_blaster2 } from '../projectiles.js';
import { SpawnGrow_Spawn } from '../spawngro.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { SP_monster_medic321 } from './medic321.js';
import {
  GIB_HEAD,
  GIB_METALLIC,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_AllowSpawn,
  M_CheckGib,
  M_MonsterDodge,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  monster_dead,
  monster_dead_think_for,
  monster_done_dodge,
  monster_duck_down,
  monster_duck_hold,
  monster_duck_up,
  monster_fire_blaster,
  monster_footstep,
  monster_muzzleflash,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_medic.h: the frames this file names. */
const FRAME = {
  walk1: 0, walk12: 11, wait1: 12, wait90: 101, run1: 102, run6: 107, paina2: 109, paina6: 113, painb2: 117, painb13: 128,
  duck2: 132, duck14: 144, death2: 148, death30: 176, attack3: 179, attack9: 185, attack12: 188, attack14: 190, attack15: 191,
  attack16: 192, attack19: 195, attack34: 210, attack33: 209, attack37: 213, attack42: 218, attack43: 219, attack44: 220,
  attack48: 224, attack50: 226, attack52: 228, attack53: 229, attack55: 231,
} as const;

const MODEL_SCALE = 1;
const MEDIC_MIN_DISTANCE = 32;
const MEDIC_MAX_HEAL_DISTANCE = 400;
const MEDIC_TRY_TIME_MS = 10000;
const HOLD_FOREVER = Number.MAX_SAFE_INTEGER;

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

const MAX_REINFORCEMENTS = 5;
const inverse_log_slots = 2 ** MAX_REINFORCEMENTS;
const default_reinforcements =
  'monster_soldier_light 1;monster_soldier 2;monster_soldier_ss 2;monster_infantry 3;monster_gunner 4;monster_medic 5;monster_gladiator 6';
const default_monster_slots_base = 3;

const reinforcement_position: Vec3[] = [
  { x: 80, y: 0, z: 0 },
  { x: 40, y: 60, z: 0 },
  { x: 40, y: -60, z: 0 },
  { x: 0, y: 80, z: 0 },
  { x: 0, y: -80, z: 0 },
];

const sounds = {
  idle: 'medic/idle.wav',
  pain1: 'medic/medpain1.wav',
  pain2: 'medic/medpain2.wav',
  die: 'medic/meddeth1.wav',
  sight: 'medic/medsght1.wav',
  search: 'medic/medsrch1.wav',
  hook_launch: 'medic/medatck2.wav',
  hook_hit: 'medic/medatck3.wav',
  hook_heal: 'medic/medatck4.wav',
  hook_retract: 'medic/medatck5.wav',
};
const commander_sounds = {
  idle: 'medic_commander/medidle.wav',
  pain1: 'medic_commander/medpain1.wav',
  pain2: 'medic_commander/medpain2.wav',
  die: 'medic_commander/meddeth.wav',
  sight: 'medic_commander/medsght.wav',
  search: 'medic_commander/medsrch.wav',
  hook_launch: 'medic_commander/medatck2c.wav',
  hook_hit: 'medic_commander/medatck3a.wav',
  hook_heal: 'medic_commander/medatck4a.wav',
  hook_retract: 'medic_commander/medatck5a.wav',
  spawn: 'medic_commander/monsterspawn1.wav',
};

/** PMM - commander sounds: chosen by mass, as the C does. */
const voice = (self: Entity) => (self.mass === 400 ? sounds : commander_sounds);

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think: Think | null = null): MonsterFrame => ({ ai, dist, think });
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const zeros = (n: number) => new Array<number>(n).fill(0);
const move = (firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`medic move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
};

const M_SlotsLeft = (self: Entity) => (self.monsterinfo.monster_slots ?? 0) - (self.monsterinfo.monster_used ?? 0);

/** realrange */
const realrange = (self: Entity, other: Entity) => flength(fsub(self.origin, other.origin));

/** M_PickReinforcements */
export function M_PickReinforcements(self: Entity, sys: EntitySystem, maxSlots = 0): number[] {
  const chosen = new Array<number>(MAX_REINFORCEMENTS).fill(255);
  // on a logarithmic scale, so we don't spawn too much too often
  const num_slots = Math.max(1, Math.trunc(Math.fround(Math.log2(sys.rng.frandomMax(inverse_log_slots)))));
  let remaining = M_SlotsLeft(self);
  const list = self.monsterinfo.reinforcements ?? [];
  for (let n = 0; n < num_slots; n++) {
    if ((maxSlots && n === maxSlots) || !remaining) break;
    const available: number[] = [];
    list.forEach((r, i) => {
      if (r.strength <= remaining) available.push(i);
    });
    if (!available.length) break;
    chosen[n] = available[sys.rng.irandom(available.length)]!;
    remaining -= list[chosen[n]!]!.strength;
  }
  return chosen;
}

/** M_SetupReinforcements: each listed monster is spawned once, to learn its box. */
export function M_SetupReinforcements(reinforcements: string, sys: EntitySystem): Reinforcement[] {
  const count = reinforcements.split(';').length;
  const tokens = reinforcements.split(/[;\s]+/).filter((t) => t);
  const list: Reinforcement[] = [];
  for (let i = 0; i < tokens.length && list.length < count; i += 2) {
    const classname = tokens[i]!;
    const strength = parseInt(tokens[i + 1] ?? '', 10) || 0;
    const ent = sys.spawn();
    ent.classname = classname;
    ent.monsterinfo.aiflags |= AIFlags.DoNotCount;
    ED_CallSpawn(ent, sys);
    list.push({ classname, strength, mins: { ...ent.mins }, maxs: { ...ent.maxs } });
    sys.freeImmediate(ent);
  }
  return list;
}

/** ED_CallSpawn on an edict the game made itself, with an empty spawn_temp_t but for `keys`. */
export function ED_CallSpawn(ent: Entity, sys: EntitySystem, keys: Record<string, string> = {}): void {
  ent.gravityVector = { x: 0, y: 0, z: -1 };
  const spawn = sys.getSpawnFunction(ent.classname);
  if (!spawn) {
    sys.freeImmediate(ent);
    return;
  }
  spawn(ent, {
    keyValues: { classname: ent.classname, ...keys },
    entities: sys,
    health_multiplier: 1,
    warn: () => {},
    free: (e) => sys.freeImmediate(e),
  });
}

function cleanupHeal(self: Entity, change_frame: boolean, sys: EntitySystem): void {
  // clean up target, if we have one and it's legit
  if (self.enemy && self.enemy.inUse) cleanupHealTarget(self.enemy, sys);

  if (self.oldenemy && self.oldenemy.inUse && self.oldenemy.health > 0) {
    self.enemy = self.oldenemy;
    HuntTarget(self, sys, false);
  } else {
    self.enemy = self.goalentity = null;
    self.oldenemy = null;
    if (!FindTarget(self, sys)) {
      // no valid enemy, so stop acting
      self.monsterinfo.pausetime = HOLD_FOREVER;
      self.monsterinfo.stand?.(self, sys);
      return;
    }
  }

  if (change_frame) self.monsterinfo.nextframe = FRAME.attack52;
}

export function abortHeal(self: Entity, change_frame: boolean, gib: boolean, mark: boolean, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (enemy && enemy.inUse) {
    cleanupHealTarget(enemy, sys);

    // gib em!
    if (mark) {
      // if the first badMedic slot is filled by a medic, skip it and use the second one
      const bad = enemy.monsterinfo.badMedic1;
      if (bad && bad.inUse && bad.classname.startsWith('monster_medic')) enemy.monsterinfo.badMedic2 = self;
      else enemy.monsterinfo.badMedic1 = self;
    }

    if (gib) {
      const hurt = enemy.gib_health ? -enemy.gib_health : 500;
      T_Damage(
        enemy as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, { x: 0, y: 0, z: 0 }, enemy.origin,
        { x: 0, y: 0, z: 1 }, hurt, 0, DamageFlags.NONE, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
      );
    }
  }

  // clean up target
  cleanupHeal(self, change_frame, sys);

  self.monsterinfo.aiflags &= ~AIFlags.Medic;
  self.monsterinfo.medicTries = 0;
}

function medic_FindDeadMonster(self: Entity, sys: EntitySystem): Entity | null {
  if ((self.monsterinfo.react_to_damage_time ?? 0) > sys.timeSeconds) return null;

  const radius = self.monsterinfo.aiflags & AIFlags.StandGround ? MEDIC_MAX_HEAL_DISTANCE : 1024;
  const deadThink = monster_dead_think_for(sys);
  let best: Entity | null = null;

  for (const ent of sys.findByRadius(self.origin, radius)) {
    const mi = ent.monsterinfo;
    if (ent === self) continue;
    if (!(ent.svflags & ServerFlags.Monster)) continue;
    if (mi.aiflags & AIFlags.GoodGuy) continue;
    // check to make sure we haven't bailed on this guy already
    if (mi.badMedic1 === self || mi.badMedic2 === self) continue;
    // FIXME - this is correcting a bug that is somewhere else: a healer in medic mode keeps him
    const healer = mi.healer;
    if (healer && healer.inUse && healer.health > 0 && healer.svflags & ServerFlags.Monster && healer.monsterinfo.aiflags & AIFlags.Medic) continue;
    if (ent.health > 0) continue;
    if (ent.nextthink && ent.think !== deadThink) continue;
    if (!visible(self, ent, sys)) continue;
    if (ent.classname.startsWith('player')) continue; // stop it from trying to heal player_noise entities
    // make sure we don't spawn people right on top of us
    if (realrange(self, ent) <= MEDIC_MIN_DISTANCE) continue;
    if (!best) {
      best = ent;
      continue;
    }
    if (ent.max_health <= best.max_health) continue;
    best = ent;
  }

  if (best) self.timestamp = timeAfter(sys, MEDIC_TRY_TIME_MS);
  return best;
}

/** Take `ent` on as a patient. */
function startHeal(self: Entity, ent: Entity, sys: EntitySystem): void {
  self.oldenemy = self.enemy;
  self.enemy = ent;
  ent.monsterinfo.healer = self;
  self.monsterinfo.aiflags |= AIFlags.Medic;
  FoundTarget(self, sys);
}

function lookForPatient(self: Entity, sys: EntitySystem): void {
  if (self.oldenemy) return;
  const ent = medic_FindDeadMonster(self, sys);
  if (ent) startHeal(self, ent, sys);
}

function medic_idle(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, voice(self).idle, 1, ATTN_IDLE, 0);
  lookForPatient(self, sys);
}

function medic_search(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, voice(self).search, 1, ATTN_IDLE, 0);
  lookForPatient(self, sys);
}

function medic_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, voice(self).sight, 1, ATTN_NORM, 0);
}

const medic_move_stand = move(FRAME.wait1, FRAME.wait90, ofDists(ai_stand, zeros(90), { 0: medic_idle }), null);

function medic_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, medic_move_stand, sys);
}

const medic_move_walk = move(
  FRAME.walk1,
  FRAME.walk12,
  ofDists(ai_walk, [6.2, 18.1, 1, 9, 10, 9, 11, 11.6, 2, 9.9, 14, 9.3], { 1: monster_footstep, 7: monster_footstep }),
  null,
);

function medic_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, medic_move_walk, sys);
}

const medic_move_run = move(
  FRAME.run1,
  FRAME.run6,
  ofDists(ai_run, [18, 22.5, 25.4, 23.4, 24, 35.6], { 1: monster_footstep, 2: monster_done_dodge, 3: monster_footstep }),
  null,
);

function medic_run(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);

  if (!(self.monsterinfo.aiflags & AIFlags.Medic)) {
    const ent = medic_FindDeadMonster(self, sys);
    if (ent) {
      startHeal(self, ent, sys);
      return;
    }
  }

  if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, medic_move_stand, sys);
  else M_SetAnimation(self, medic_move_run, sys);
}

const runEnd: Think = (s, sys) => medic_run(s, sys);

const medic_move_pain1 = move(FRAME.paina2, FRAME.paina6, ofDists(ai_move, zeros(5)), runEnd);
const medic_move_pain2 = move(FRAME.painb2, FRAME.painb13, ofDists(ai_move, zeros(12), { 3: monster_footstep, 11: monster_footstep }), runEnd);

function medic_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  monster_done_dodge(self);

  if (sys.timeSeconds < self.pain_debounce_time) return;
  self.pain_debounce_time = timeAfter(sys, 3000);

  const r = sys.rng.frandom();

  if (self.mass > 400) {
    if (damage < 35) {
      sys.sound(self, CHAN_VOICE, commander_sounds.pain1, 1, ATTN_NORM, 0);
      if (mod !== DamageMod.CHAINFIST) return;
    }
    sys.sound(self, CHAN_VOICE, commander_sounds.pain2, 1, ATTN_NORM, 0);
  } else {
    sys.sound(self, CHAN_VOICE, r < 0.5 ? sounds.pain1 : sounds.pain2, 1, ATTN_NORM, 0);
  }

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  // if we're healing someone, we ignore pain
  if (mod !== DamageMod.CHAINFIST && mi.aiflags & AIFlags.Medic) return;

  if (self.mass > 400) {
    mi.aiflags &= ~(AIFlags.ManualSteering | AIFlags.HoldFrame);
    // no more than 50% chance of big pain
    M_SetAnimation(self, r < Math.min(Math.fround(damage * Math.fround(0.005)), 0.5) ? medic_move_pain2 : medic_move_pain1, sys);
  } else {
    M_SetAnimation(self, r < 0.5 ? medic_move_pain1 : medic_move_pain2, sys);
  }

  // PMM - clear duck flag
  if (mi.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);

  abortHeal(self, false, false, false, sys);
}

function medic_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin |= 1;
  else self.skin &= ~1;
}

function medic_fire_blaster(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  // paranoia checking
  if (!(enemy && enemy.inUse)) return;

  let effect: number;
  let damage = 2;
  let mz: number;
  if (self.frame === FRAME.attack9 || self.frame === FRAME.attack12) {
    effect = EntityEffects.Blaster;
    damage = 6;
    mz = self.mass > 400 ? MZ2.MEDIC_BLASTER_2 : MZ2.MEDIC_BLASTER_1;
  } else {
    effect = self.frame % 4 ? 0 : EntityEffects.HyperBlaster;
    mz = (self.mass > 400 ? MZ2.MEDIC_HYPERBLASTER2_1 : MZ2.MEDIC_HYPERBLASTER1_1) + (self.frame - FRAME.attack19);
  }

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[mz]!, forward, right, sys);
  const end = fadd(enemy.origin, { x: 0, y: 0, z: enemy.viewheight });
  const dir = fnormalized(fsub(end, start));

  if (enemy.classname === 'tesla_mine') damage = 3;

  // medic commander shoots blaster2
  if (self.mass > 400) {
    fire_blaster2(sys, self, start, dir, damage, 1000, effect);
    monster_muzzleflash(self, start, mz, sys);
  } else {
    monster_fire_blaster(self, start, dir, damage, 1000, mz, effect, sys);
  }
}

function medic_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  monster_dead(self, sys);
}

function medic_shrink(self: Entity, sys: EntitySystem): void {
  self.maxs = { ...self.maxs, z: -2 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const medic_move_death = move(
  FRAME.death2,
  FRAME.death30,
  ofDists(ai_move, [0, 0, 0, -18, -10, -6, ...zeros(23)], { 3: monster_footstep, 4: medic_shrink, 16: monster_footstep }),
  (s, sys) => medic_dead(s, sys),
);

function medic_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  // if we had a pending patient, he was already freed up in Killed

  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    self.skin = Math.trunc(self.skin / 2);
    ThrowGibs(
      self,
      damage,
      [
        { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
        { name: 'models/objects/gibs/sm_meat/tris.md2' },
        { name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
        { name: 'models/monsters/medic/gibs/chest.md2', type: GIB_SKINNED },
        { count: 2, name: 'models/monsters/medic/gibs/leg.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/medic/gibs/hook.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/medic/gibs/gun.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/medic/gibs/head.md2', type: GIB_SKINNED | GIB_HEAD },
      ],
      sys,
    );
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_VOICE, voice(self).die, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  M_SetAnimation(self, medic_move_death, sys);
}

const medic_move_duck = move(
  FRAME.duck2,
  FRAME.duck14,
  ofDists(ai_move, new Array(13).fill(-1), { 1: monster_duck_down, 2: monster_duck_hold, 12: monster_duck_up }),
  runEnd,
);

const fire: Record<number, Think> = {};
for (let i = 4; i <= 15; i++) fire[i] = medic_fire_blaster;

// [Paril-KEX] end on 36 as intended
const medic_move_attackHyperBlaster = move(
  FRAME.attack15,
  FRAME.attack34,
  ofDists(ai_charge, [...zeros(18), 2, 3], { ...fire, 19: monster_footstep }),
  runEnd,
);

function medic_quick_attack(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < 0.5) {
    M_SetAnimation(self, medic_move_attackHyperBlaster, sys, false);
    self.monsterinfo.nextframe = FRAME.attack16;
  }
}

function medic_continue(self: Entity, sys: EntitySystem): void {
  if (self.enemy && visible(self, self.enemy, sys))
    if (sys.rng.frandom() <= Math.fround(0.95)) M_SetAnimation(self, medic_move_attackHyperBlaster, sys, false);
}

const medic_move_attackBlaster = move(
  FRAME.attack3,
  FRAME.attack14,
  ofDists(ai_charge, [5, 3, 2, ...zeros(9)], {
    3: medic_quick_attack,
    4: monster_footstep,
    6: medic_fire_blaster,
    9: medic_fire_blaster,
    11: medic_continue,
  }),
  runEnd,
);

function medic_hook_launch(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, voice(self).hook_launch, 1, ATTN_NORM, 0);
}

const medic_cable_offsets: Vec3[] = [
  [45.0, -9.2, 15.5], [48.4, -9.7, 15.2], [47.8, -9.8, 15.8], [47.3, -9.3, 14.3], [45.4, -10.1, 13.1],
  [41.9, -12.7, 12.0], [37.8, -15.8, 11.2], [34.3, -18.4, 10.7], [32.7, -19.7, 10.4], [32.7, -19.7, 10.4],
].map(([x, y, z]) => ({ x: Math.fround(x!), y: Math.fround(y!), z: Math.fround(z!) }));

function medic_cable_attack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse || enemy.effects & EntityEffects.Gib) {
    abortHeal(self, false, false, false, sys);
    return;
  }

  // we switched back to a player; let the animation finish
  if (enemy.client) return;

  // our enemy has more than 0 health: we got switched to someone else due to damage
  if (enemy.health > 0) {
    abortHeal(self, false, false, false, sys);
    return;
  }

  const { forward: f, right: r } = fAngleVectors(self.angles);
  let start = M_ProjectFlashSource(self, medic_cable_offsets[self.frame - FRAME.attack42]!, f, r, sys);

  // check for min distance (max distance is done in checkattack)
  if (flength(fsub(start, enemy.origin)) < MEDIC_MIN_DISTANCE) {
    abortHeal(self, true, true, false, sys);
    return;
  }

  let tr = sys.trace(start, null, null, enemy.origin, self, MASK_SOLID);
  if (tr.fraction !== 1 && tr.ent !== enemy) {
    if (!tr.ent || tr.ent === sys.world) {
      // give up on second try
      if ((self.monsterinfo.medicTries ?? 0) > 1) {
        abortHeal(self, true, false, true, sys);
        return;
      }
      self.monsterinfo.medicTries = (self.monsterinfo.medicTries ?? 0) + 1;
      cleanupHeal(self, true, sys);
      return;
    }
    abortHeal(self, true, false, false, sys);
    return;
  }

  if (self.frame === FRAME.attack43) {
    sys.sound(enemy, CHAN_AUTO, voice(self).hook_hit, 1, ATTN_NORM, 0);
    enemy.monsterinfo.aiflags |= AIFlags.Resurrecting;
    enemy.takedamage = false;
    M_SetEffects(enemy, sys);
  } else if (self.frame === FRAME.attack50) {
    enemy.spawnflags = 0;
    // AI_STINKY is monsterinfo.stinky here
    enemy.monsterinfo.aiflags &= AIFlags.SpawnedCarrier | AIFlags.SpawnedMedicC;
    enemy.target = undefined;
    enemy.targetname = undefined;
    enemy.combattarget = undefined;
    enemy.deathtarget = undefined;
    enemy.healthtarget = undefined;
    enemy.itemtarget = undefined;
    enemy.monsterinfo.healer = self;

    // compensate for the change when they die
    const maxs = fadd(enemy.maxs, { x: 0, y: 0, z: 48 });
    tr = sys.trace(enemy.origin, enemy.mins, maxs, enemy.origin, enemy, MASK_MONSTERSOLID);

    if (tr.startsolid || tr.allsolid || (tr.ent && tr.ent !== sys.world)) {
      abortHeal(self, true, true, false, sys);
      return;
    }
    medic_resurrect(self, enemy, sys);
    return;
  } else if (self.frame === FRAME.attack44) {
    sys.sound(self, CHAN_WEAPON, voice(self).hook_heal, 1, ATTN_NORM, 0);
  }

  // adjust start for beam origin being in middle of a segment
  start = fadd(start, fscale(f, 8));

  // adjust end z for end spot since the monster is currently dead
  const end = { x: enemy.origin.x, y: enemy.origin.y, z: Math.fround(Math.fround(enemy.absmin.z + enemy.absmax.z) / 2) };

  sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.MEDIC_CABLE_ATTACK, self, start, end);
}

/** The attack50 half of medic_cable_attack: the corpse gets up. */
function medic_resurrect(self: Entity, enemy: Entity, sys: EntitySystem): void {
  const mi = enemy.monsterinfo;
  mi.aiflags |= AIFlags.DoNotCount;

  // backup & restore health stuff, because of multipliers
  const old_max_health = enemy.max_health;
  const old_power_armor_type = mi.initial_power_armor_type;
  const old_power_armor_power = mi.max_power_armor_power;
  const old_base_health = mi.base_health;
  const old_health_scaling = mi.health_scaling;
  const reinforcements = mi.reinforcements;
  const monster_slots = mi.monster_slots;
  const monster_used = mi.monster_used;
  const old_gib_health = enemy.gib_health;

  ED_CallSpawn(enemy, sys, { reinforcements: '' });

  mi.reinforcements = reinforcements;
  mi.monster_slots = monster_slots;
  mi.monster_used = monster_used;

  enemy.gib_health = Math.trunc((old_gib_health ?? 0) / 2);
  enemy.health = enemy.max_health = old_max_health;
  mi.power_armor_power = mi.max_power_armor_power = old_power_armor_power;
  mi.power_armor_type = mi.initial_power_armor_type = old_power_armor_type;
  mi.base_health = old_base_health;
  mi.health_scaling = old_health_scaling;

  mi.setskin?.(enemy);

  if (enemy.think) {
    enemy.nextthink = sys.timeSeconds;
    enemy.think(enemy, sys);
  }
  mi.aiflags &= ~AIFlags.Resurrecting;
  mi.aiflags |= AIFlags.IgnoreShots | AIFlags.DoNotCount;
  // turn off flies
  enemy.effects &= ~EntityEffects.Flies;
  mi.healer = undefined;

  if (self.oldenemy && self.oldenemy.inUse && self.oldenemy.health > 0) {
    enemy.enemy = self.oldenemy;
    FoundTarget(enemy, sys);
  } else {
    enemy.enemy = null;
    if (!FindTarget(enemy, sys)) {
      // no valid enemy, so stop acting
      mi.pausetime = HOLD_FOREVER;
      mi.stand?.(enemy, sys);
    }
    self.enemy = null;
    self.oldenemy = null;
    if (!FindTarget(self, sys)) {
      self.monsterinfo.pausetime = HOLD_FOREVER;
      self.monsterinfo.stand?.(self, sys);
      return;
    }
  }

  cleanupHeal(self, false, sys);
}

function medic_hook_retract(self: Entity, sys: EntitySystem): void {
  // (both branches of the C play the plain medic's sound)
  sys.sound(self, CHAN_WEAPON, sounds.hook_retract, 1, ATTN_NORM, 0);

  self.monsterinfo.aiflags &= ~AIFlags.Medic;

  if (self.oldenemy && self.oldenemy.inUse && self.oldenemy.health > 0) {
    self.enemy = self.oldenemy;
    HuntTarget(self, sys, false);
  } else {
    self.enemy = self.goalentity = null;
    self.oldenemy = null;
    if (!FindTarget(self, sys)) {
      // no valid enemy, so stop acting
      self.monsterinfo.pausetime = HOLD_FOREVER;
      self.monsterinfo.stand?.(self, sys);
    }
  }
}

const cable: Record<number, Think> = {};
for (let i = 1; i <= 9; i++) cable[i] = medic_cable_attack;

// [Paril-KEX] started on 36 as they intended
const medic_move_attackCable = move(
  FRAME.attack37,
  FRAME.attack55,
  [
    ...ofDists(ai_charge, [-4.7, -5, -6, -4, 0], { 4: monster_footstep }),
    ...ofDists(ai_move, [0, ...zeros(9), 0, -1.5, -1.2, -3], {
      0: medic_hook_launch,
      ...cable,
      10: medic_hook_retract,
      12: monster_footstep,
    }),
  ],
  runEnd,
);

function medic_start_spawn(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, commander_sounds.spawn, 1, ATTN_NORM, 0);
  self.monsterinfo.nextframe = FRAME.attack48;
}

const onGround = (start: Vec3, r: Reinforcement, sys: EntitySystem): Vec3 | null => {
  const spot = findSpawnPoint(start, r.mins, r.maxs, sys);
  return spot && checkGroundSpawnPoint(spot, r.mins, r.maxs, 256, -1, sys) ? spot : null;
};

const lift = (v: Vec3, dz: number): Vec3 => ({ x: v.x, y: v.y, z: Math.fround(v.z + dz) });

/** The chosen reinforcements, up to the first 255. */
function chosenList(self: Entity): Reinforcement[] {
  const out: Reinforcement[] = [];
  for (const i of self.monsterinfo.chosen_reinforcements ?? []) {
    if (i === 255) break;
    out.push(self.monsterinfo.reinforcements![i]!);
  }
  return out;
}

function medic_determine_spawn(self: Entity, sys: EntitySystem): void {
  const { forward: f, right: r } = fAngleVectors(self.angles);
  self.monsterinfo.chosen_reinforcements = M_PickReinforcements(self, sys);
  const chosen = chosenList(self);
  const offsetOf = (count: number) => (self.scale ? fscale(reinforcement_position[count]!, self.scale) : reinforcement_position[count]!);

  let success = chosen.some((rein, count) => {
    const start = M_ProjectFlashSource(self, offsetOf(count), f, r, sys);
    // a little off the ground
    return !!onGround(lift(start, Math.fround(10 * (self.scale || 1))), rein, sys);
  });

  // see if we have any success by spinning around
  if (!success) {
    success = chosen.some((rein, count) => {
      const o = offsetOf(count);
      const start = M_ProjectFlashSource(self, { x: -o.x, y: -o.y, z: o.z }, f, r, sys);
      return !!onGround(lift(start, 10), rein, sys);
    });

    if (success) {
      self.monsterinfo.aiflags |= AIFlags.ManualSteering;
      self.ideal_yaw = Math.fround(anglemodf(self.angles.y) + 180);
      if (self.ideal_yaw > 360) self.ideal_yaw = Math.fround(self.ideal_yaw - 360);
    }
  }

  if (!success) self.monsterinfo.nextframe = FRAME.attack53;
}

function medic_spawngrows(self: Entity, sys: EntitySystem): void {
  // if we've been directed to turn around
  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    if (Math.abs(Math.fround(anglemodf(self.angles.y) - self.ideal_yaw)) > Math.fround(0.1)) {
      self.monsterinfo.aiflags |= AIFlags.HoldFrame;
      return;
    }
    // done turning around
    self.monsterinfo.aiflags &= ~(AIFlags.HoldFrame | AIFlags.ManualSteering);
  }

  const { forward: f, right: r } = fAngleVectors(self.angles);
  let num_success = 0;

  chosenList(self).forEach((rein, count) => {
    const start = M_ProjectFlashSource(self, reinforcement_position[count]!, f, r, sys);
    const spot = onGround(lift(start, Math.fround(10 * (self.scale || 1))), rein, sys);
    if (!spot) return;
    num_success++;
    const radius = Math.fround(flength(fsub(rein.maxs, rein.mins)) * 0.5);
    SpawnGrow_Spawn(sys, fadd(spot, fadd(rein.mins, rein.maxs)), radius, Math.fround(radius * 2));
  });

  if (num_success === 0) self.monsterinfo.nextframe = FRAME.attack53;
}

function medic_finish_spawn(self: Entity, sys: EntitySystem): void {
  const { forward: f, right: r } = fAngleVectors(self.angles);

  chosenList(self).forEach((rein, count) => {
    // a little off the ground
    const start = lift(M_ProjectFlashSource(self, reinforcement_position[count]!, f, r, sys), Math.fround(10 * (self.scale || 1)));
    const spot = findSpawnPoint(start, rein.mins, rein.maxs, sys);
    if (!spot || !checkSpawnPoint(spot, rein.mins, rein.maxs, sys)) return;
    const ent = createGroundMonster(spot, self.angles, rein.mins, rein.maxs, rein.classname, 256, sys);
    if (!ent) return;

    if (ent.think) {
      ent.nextthink = sys.timeSeconds;
      ent.think(ent, sys);
    }

    ent.monsterinfo.aiflags |= AIFlags.IgnoreShots | AIFlags.DoNotCount | AIFlags.SpawnedMedicC;
    ent.monsterinfo.commander = self;
    ent.monsterinfo.monster_slots = rein.strength;
    self.monsterinfo.monster_used = (self.monsterinfo.monster_used ?? 0) + rein.strength;

    let target = self.monsterinfo.aiflags & AIFlags.Medic ? self.oldenemy : self.enemy;
    if (sys.coop) target = coopSpawnTarget(ent, self.enemy, sys);
    if (target && target.inUse && target.health > 0) {
      ent.enemy = target;
      FoundTarget(ent, sys);
    } else {
      ent.enemy = null;
      ent.monsterinfo.stand?.(ent, sys);
    }
  });
}

// ROGUE - 33-36 now ai_charge; 43 through 47 are skipped
const medic_move_callReinforcements = move(
  FRAME.attack33,
  FRAME.attack55,
  [
    ...ofDists(ai_charge, [2, 3, 5, 4.4, 4.7, 5, 6, 4, 0], { 8: monster_footstep }),
    ...ofDists(ai_move, zeros(7), { 0: medic_start_spawn, 6: medic_determine_spawn }),
    fr(ai_charge, 0, medic_spawngrows),
    ...ofDists(ai_move, [0, 0, -15, -1.5, -1.2, -3], { 2: medic_finish_spawn, 5: monster_footstep }),
  ],
  runEnd,
);

function medic_attack(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  monster_done_dodge(self);

  const enemy_range = range_to(self, self.enemy!);

  // signal from checkattack to spawn
  if (mi.aiflags & AIFlags.Blocked) {
    M_SetAnimation(self, medic_move_callReinforcements, sys);
    mi.aiflags &= ~AIFlags.Blocked;
  }

  const r = sys.rng.frandom();
  if (mi.aiflags & AIFlags.Medic) {
    if (self.mass > 400 && r > Math.fround(0.8) && M_SlotsLeft(self)) M_SetAnimation(self, medic_move_callReinforcements, sys);
    else M_SetAnimation(self, medic_move_attackCable, sys);
  } else {
    if (mi.attack_state === AttackState.Blind) {
      M_SetAnimation(self, medic_move_callReinforcements, sys);
      return;
    }
    if (self.mass > 400 && r > Math.fround(0.2) && enemy_range > RANGE_MELEE && M_SlotsLeft(self))
      M_SetAnimation(self, medic_move_callReinforcements, sys);
    else M_SetAnimation(self, medic_move_attackBlaster, sys);
  }
}

function medic_checkattack(self: Entity, sys: EntitySystem): boolean {
  const mi = self.monsterinfo;
  if (mi.aiflags & AIFlags.Medic) {
    // if our target went away
    if (!self.enemy || !self.enemy.inUse) {
      abortHeal(self, true, false, false, sys);
      return false;
    }

    // if we ran out of time, give up
    if (self.timestamp < sys.timeSeconds) {
      abortHeal(self, true, false, true, sys);
      self.timestamp = 0;
      return false;
    }

    if (realrange(self, self.enemy) < MEDIC_MAX_HEAL_DISTANCE + 10) {
      medic_attack(self, sys);
      return true;
    }
    mi.attack_state = AttackState.Straight;
    return false;
  }

  const enemy = self.enemy!;
  if (enemy.client && !visible(self, enemy, sys) && M_SlotsLeft(self)) {
    mi.attack_state = AttackState.Blind;
    return true;
  }

  // give a LARGE bias to spawning things when we have room; AI_BLOCKED tells attack to spawn
  if (
    mi.monster_slots &&
    sys.rng.frandom() < Math.fround(0.8) &&
    M_SlotsLeft(self) > Math.fround(mi.monster_slots * Math.fround(0.8)) &&
    realrange(self, enemy) > 150
  ) {
    mi.aiflags |= AIFlags.Blocked;
    mi.attack_state = AttackState.Missile;
    return true;
  }

  // since his idle animation looks kinda bad in combat, always attack when he's on a combat point
  if (mi.aiflags & AIFlags.StandGround) {
    mi.attack_state = AttackState.Missile;
    return true;
  }

  return M_CheckAttack(self, sys);
}

const isShooting = (self: Entity) => {
  const m = self.monsterinfo.current_move;
  return m === medic_move_attackHyperBlaster || m === medic_move_attackCable || m === medic_move_attackBlaster || m === medic_move_callReinforcements;
};

function medic_duck(self: Entity, sys: EntitySystem): boolean {
  // don't dodge if you're healing
  if (self.monsterinfo.aiflags & AIFlags.Medic) return false;

  if (isShooting(self)) {
    // he ignores skill
    self.monsterinfo.unduck?.(self);
    return false;
  }

  M_SetAnimation(self, medic_move_duck, sys);
  return true;
}

function medic_sidestep(self: Entity, sys: EntitySystem): boolean {
  // if we're shooting, don't dodge
  if (isShooting(self)) return false;
  if (self.monsterinfo.current_move !== medic_move_run) M_SetAnimation(self, medic_move_run, sys);
  return true;
}

export function SP_monster_medic(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const isCommander = self.classname === 'monster_medic_commander';
  // 3.21 has no medic commander; a map that asks for one under v321 gets the rerelease's
  if (sys.ruleset === 'v321' && !isCommander) {
    SP_monster_medic321(self, context);
    return;
  }
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }
  if (!isCommander) self.classname = 'monster_medic';

  const mi = self.monsterinfo;
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/medic/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  sys.modelIndex('models/monsters/medic/gibs/chest.md2');
  sys.modelIndex('models/monsters/medic/gibs/gun.md2');
  sys.modelIndex('models/monsters/medic/gibs/head.md2');
  sys.modelIndex('models/monsters/medic/gibs/hook.md2');
  sys.modelIndex('models/monsters/medic/gibs/leg.md2');

  self.mins = { x: -24, y: -24, z: -24 };
  self.maxs = { x: 24, y: 24, z: 32 };

  self.health = Math.trunc(Math.fround((isCommander ? 600 : 300) * context.health_multiplier));
  self.gib_health = -130;
  self.mass = isCommander ? 600 : 400;
  if (isCommander) {
    self.yaw_speed = 40; // default is 20
    sys.modelIndex('models/items/spawngro3/tris.md2');
  }

  self.pain = SP_monster_medic_pain(sys);
  self.die = SP_monster_medic_die(sys);

  mi.stand = SP_monster_medic_stand(sys);
  mi.walk = SP_monster_medic_walk(sys);
  mi.run = SP_monster_medic_run(sys);
  mi.dodge = SP_monster_medic_dodge(sys);
  mi.duck = SP_monster_medic_duck(sys);
  mi.unduck = SP_monster_medic_unduck(sys);
  mi.sidestep = SP_monster_medic_sidestep(sys);
  mi.blocked = SP_monster_medic_blocked(sys);
  mi.attack = SP_monster_medic_attack(sys);
  mi.melee = undefined;
  mi.sight = SP_monster_medic_sight(sys);
  mi.idle = SP_monster_medic_idle(sys);
  mi.search = SP_monster_medic_search(sys);
  mi.checkattack = SP_monster_medic_checkattack(sys);
  mi.setskin = medic_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, medic_move_stand, sys);
  mi.scale = MODEL_SCALE;

  walkmonster_start(self, sys);

  // PMM
  mi.aiflags |= AIFlags.IgnoreShots;

  if (self.mass > 400) {
    self.skin = 2;
    for (const name of Object.values(commander_sounds)) sys.soundIndex(name);
    sys.soundIndex('tank/tnkatck3.wav');

    const keys = context.keyValues;
    mi.monster_slots = keys['monster_slots'] === undefined ? default_monster_slots_base : parseInt(keys['monster_slots'], 10) || 0;
    const reinforcements = keys['reinforcements'] ?? default_reinforcements;

    if (mi.monster_slots && reinforcements) {
      if (sys.skill) mi.monster_slots += Math.floor(mi.monster_slots * (sys.skill / 2));
      mi.reinforcements = M_SetupReinforcements(reinforcements, sys);
    }
  } else {
    for (const name of Object.values(sounds)) sys.soundIndex(name);
    sys.soundIndex('medic/medatck1.wav');
    self.skin = 0;
  }
}

export function SP_monster_medic_commander(self: Entity, context: SpawnContext): void {
  self.classname = 'monster_medic_commander';
  SP_monster_medic(self, context);
}

export function registerMedicSpawns(registry: SpawnRegistry): void {
  registry.register('monster_medic', SP_monster_medic);
  registry.register('monster_medic_commander', SP_monster_medic_commander);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_medic_pain = bound('entities/monsters/medic:SP_monster_medic_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => medic_pain(s, damage, mod, sys));
const SP_monster_medic_die = bound('entities/monsters/medic:SP_monster_medic_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => medic_die(s, damage, mod, sys));
const SP_monster_medic_stand = bound('entities/monsters/medic:SP_monster_medic_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => medic_stand(s, sys));
const SP_monster_medic_walk = bound('entities/monsters/medic:SP_monster_medic_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => medic_walk(s, sys));
const SP_monster_medic_run = bound('entities/monsters/medic:SP_monster_medic_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => medic_run(s, sys));
const SP_monster_medic_dodge = bound('entities/monsters/medic:SP_monster_medic_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta, tr, gravity) => M_MonsterDodge(s, attacker, eta, tr, !!gravity, sys));
const SP_monster_medic_duck = bound('entities/monsters/medic:SP_monster_medic_duck', (sys: EntitySystem): NonNullable<MonsterInfo['duck']> => (s) => medic_duck(s, sys));
const SP_monster_medic_unduck = bound('entities/monsters/medic:SP_monster_medic_unduck', (sys: EntitySystem): NonNullable<MonsterInfo['unduck']> => (s) => monster_duck_up(s, sys));
const SP_monster_medic_sidestep = bound('entities/monsters/medic:SP_monster_medic_sidestep', (sys: EntitySystem): NonNullable<MonsterInfo['sidestep']> => (s) => medic_sidestep(s, sys));
const SP_monster_medic_blocked = bound('entities/monsters/medic:SP_monster_medic_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => blocked_checkplat(sys, s, dist));
const SP_monster_medic_attack = bound('entities/monsters/medic:SP_monster_medic_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => medic_attack(s, sys));
const SP_monster_medic_sight = bound('entities/monsters/medic:SP_monster_medic_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => medic_sight(s, other, sys));
const SP_monster_medic_idle = bound('entities/monsters/medic:SP_monster_medic_idle', (sys: EntitySystem): NonNullable<MonsterInfo['idle']> => (s) => medic_idle(s, sys));
const SP_monster_medic_search = bound('entities/monsters/medic:SP_monster_medic_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (s) => medic_search(s, sys));
const SP_monster_medic_checkattack = bound('entities/monsters/medic:SP_monster_medic_checkattack', (sys: EntitySystem): NonNullable<MonsterInfo['checkattack']> => (s) => medic_checkattack(s, sys));

saveables('entities/monsters/medic', { medic_idle, runEnd, medic_setskin, medic_fire_blaster, medic_shrink, medic_quick_attack, medic_continue, medic_hook_launch, medic_cable_attack, medic_hook_retract, medic_start_spawn, medic_determine_spawn, medic_spawngrows, medic_finish_spawn, SP_monster_medic, SP_monster_medic_commander, medic_move_stand, medic_move_walk, medic_move_run, medic_move_pain1, medic_move_pain2, medic_move_death, medic_move_duck, medic_move_attackHyperBlaster, medic_move_attackBlaster, medic_move_attackCable, medic_move_callReinforcements });

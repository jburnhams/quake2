/**
 * The 3.21 medic, ported whole from m_medic.c: stand, walk and run, the blaster and hyperblaster,
 * the duck, pain and death, and the cable that brings a dead monster back. Every move, frame
 * function, sound and random draw is the C's, in the C's order. The rerelease medic is in medic.ts.
 */
import { MASK_OPAQUE, MASK_SHOT, EntityEffects, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, FoundTarget, M_CheckAttack } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { fAngleVectors, flength, fma3, fsub, vectoangles321 } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { M_ProjectFlashSource, duck_down321, duck_hold321, duck_up321, gibOrganic321, monster_fire_blaster } from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const FRAME = {
  walk1: 0, walk12: 11, wait1: 12, wait90: 101, run1: 102, run6: 107, paina1: 108, paina8: 115, painb1: 116, painb15: 130,
  duck1: 131, duck16: 146, death1: 147, death30: 176, attack1: 177, attack9: 185, attack12: 188, attack14: 190, attack15: 191,
  attack19: 195, attack22: 198, attack25: 201, attack28: 204, attack30: 206, attack33: 209, attack42: 218, attack43: 219,
  attack44: 220, attack50: 226, attack60: 236,
} as const;

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

/** MZ2_MEDIC_BLASTER_1 and its entry in m_flash.c */
const MZ2_MEDIC_BLASTER_1 = 60;
const blaster_offset: Vec3 = { x: Math.fround(12.1), y: Math.fround(5.4), z: 16.5 };

const sound = {
  idle: 'medic/idle.wav',
  pain1: 'medic/medpain1.wav',
  pain2: 'medic/medpain2.wav',
  die: 'medic/meddeth1.wav',
  sight: 'medic/medsght1.wav',
  search: 'medic/medsrch1.wav',
  hookLaunch: 'medic/medatck2.wav',
  hookHit: 'medic/medatck3.wav',
  hookHeal: 'medic/medatck4.wav',
  hookRetract: 'medic/medatck5.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}): MonsterFrame[] =>
  dists.map((dist, i) => ({ ai, dist, think: thinks[i] ?? null }) as MonsterFrame);
const zeros = (n: number) => new Array<number>(n).fill(0);
const move = (firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`medic move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
};

/** visible(): eye to eye through nothing opaque. */
function visible321(self: Entity, other: Entity, sys: EntitySystem): boolean {
  const spot1 = { ...self.origin, z: self.origin.z + self.viewheight };
  const spot2 = { ...other.origin, z: other.origin.z + other.viewheight };
  return sys.trace(spot1, null, null, spot2, self, MASK_OPAQUE).fraction === 1;
}

/** The dead monster in reach with the most max_health. */
function medic_FindDeadMonster(self: Entity, sys: EntitySystem): Entity | null {
  let best: Entity | null = null;
  for (const ent of sys.findByRadius(self.origin, 1024)) {
    if (ent === self) continue;
    if (!(ent.svflags & ServerFlags.Monster)) continue;
    if (ent.monsterinfo.aiflags & AIFlags.GoodGuy) continue;
    if (ent.owner) continue;
    if (ent.health > 0) continue;
    // still thinking (some of this port's corpses say -1 for the C's 0)
    if (ent.nextthink > 0) continue;
    if (!visible321(self, ent, sys)) continue;
    if (best && ent.max_health <= best.max_health) continue;
    best = ent;
  }
  return best;
}

function takePatient(self: Entity, patient: Entity, sys: EntitySystem): void {
  self.enemy = patient;
  patient.owner = self;
  self.monsterinfo.aiflags |= AIFlags.Medic;
  FoundTarget(self, sys);
}

function medic_idle(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
  const ent = medic_FindDeadMonster(self, sys);
  if (ent) takePatient(self, ent, sys);
}

function medic_search(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.search, 1, ATTN_IDLE, 0);
  if (self.oldenemy) return;
  const ent = medic_FindDeadMonster(self, sys);
  if (ent) {
    self.oldenemy = self.enemy;
    takePatient(self, ent, sys);
  }
}

function medic_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

const medic_move_stand = move(FRAME.wait1, FRAME.wait90, ofDists(ai_stand, zeros(90), { 0: medic_idle }), null);

function medic_stand(self: Entity): void {
  self.monsterinfo.current_move = medic_move_stand;
}

const medic_move_walk = move(FRAME.walk1, FRAME.walk12, ofDists(ai_walk, [6.2, 18.1, 1, 9, 10, 9, 11, 11.6, 2, 9.9, 14, 9.3]), null);

function medic_walk(self: Entity): void {
  self.monsterinfo.current_move = medic_move_walk;
}

const medic_move_run = move(FRAME.run1, FRAME.run6, ofDists(ai_run, [18, 22.5, 25.4, 23.4, 24, 35.6]), null);

function medic_run(self: Entity, sys: EntitySystem): void {
  if (!(self.monsterinfo.aiflags & AIFlags.Medic)) {
    const ent = medic_FindDeadMonster(self, sys);
    if (ent) {
      self.oldenemy = self.enemy;
      takePatient(self, ent, sys);
      return;
    }
  }
  self.monsterinfo.current_move = self.monsterinfo.aiflags & AIFlags.StandGround ? medic_move_stand : medic_move_run;
}

const runEnd: Think = (self, sys) => medic_run(self, sys);

const medic_move_pain1 = move(FRAME.paina1, FRAME.paina8, ofDists(ai_move, zeros(8)), runEnd);
const medic_move_pain2 = move(FRAME.painb1, FRAME.painb15, ofDists(ai_move, zeros(15)), runEnd);

function medic_pain(self: Entity, sys: EntitySystem): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin = 1;
  if (sys.timeSeconds < self.pain_debounce_time) return;
  self.pain_debounce_time = sys.timeSeconds + 3;
  if (sys.skill === 3) return; // no pain anims in nightmare

  const first = sys.rng.frandom() < 0.5;
  self.monsterinfo.current_move = first ? medic_move_pain1 : medic_move_pain2;
  sys.sound(self, CHAN_VOICE, first ? sound.pain1 : sound.pain2, 1, ATTN_NORM, 0);
}

function medic_fire_blaster(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const frame = self.frame;
  let effect = 0;
  if (frame === FRAME.attack9 || frame === FRAME.attack12) effect = EntityEffects.Blaster;
  else if (frame === FRAME.attack19 || frame === FRAME.attack22 || frame === FRAME.attack25 || frame === FRAME.attack28)
    effect = EntityEffects.HyperBlaster;

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, blaster_offset, forward, right);
  const end = { ...enemy.origin, z: Math.fround(enemy.origin.z + enemy.viewheight) };
  monster_fire_blaster(self, start, fsub(end, start), 2, 1000, MZ2_MEDIC_BLASTER_1, effect, sys);
}

function medic_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  self.nextthink = 0;
  sys.linkentity(self);
}

const medic_move_death = move(FRAME.death1, FRAME.death30, ofDists(ai_move, zeros(30)), medic_dead);

function medic_die(self: Entity, damage: number, sys: EntitySystem): void {
  // if we had a pending patient, free him up for another medic
  if (self.enemy && self.enemy.owner === self) self.enemy.owner = null;

  if (self.health <= (self.gib_health ?? 0)) {
    gibOrganic321(self, damage, sys);
    return;
  }
  if (self.deadflag) return;

  sys.sound(self, CHAN_VOICE, sound.die, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  self.monsterinfo.current_move = medic_move_death;
}

const medic_move_duck = move(
  FRAME.duck1,
  FRAME.duck16,
  ofDists(ai_move, new Array<number>(16).fill(-1), { 2: duck_down321, 3: duck_hold321, 6: duck_up321 }),
  runEnd,
);

function medic_dodge(self: Entity, attacker: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() > 0.25) return;
  if (!self.enemy) self.enemy = attacker;
  self.monsterinfo.current_move = medic_move_duck;
}

const medic_move_attackHyperBlaster = move(
  FRAME.attack15,
  FRAME.attack30,
  ofDists(ai_charge, zeros(16), Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 4, medic_fire_blaster]))),
  runEnd,
);

function medic_continue(self: Entity, sys: EntitySystem): void {
  if (self.enemy && visible321(self, self.enemy, sys) && sys.rng.frandom() <= 0.95)
    self.monsterinfo.current_move = medic_move_attackHyperBlaster;
}

const medic_move_attackBlaster = move(
  FRAME.attack1,
  FRAME.attack14,
  ofDists(ai_charge, [0, 5, 5, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0], { 8: medic_fire_blaster, 11: medic_fire_blaster, 13: medic_continue }),
  runEnd,
);

function medic_hook_launch(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.hookLaunch, 1, ATTN_NORM, 0);
}

const cable_offsets: Vec3[] = [
  [45.0, -9.2, 15.5], [48.4, -9.7, 15.2], [47.8, -9.8, 15.8], [47.3, -9.3, 14.3], [45.4, -10.1, 13.1],
  [41.9, -12.7, 12.0], [37.8, -15.8, 11.2], [34.3, -18.4, 10.7], [32.7, -19.7, 10.4], [32.7, -19.7, 10.4],
].map(([x, y, z]) => ({ x: Math.fround(x!), y: Math.fround(y!), z: Math.fround(z!) }));

/** The patient spawns again in its own edict, as ED_CallSpawn on it, and thinks its start at once. */
function medic_revive(self: Entity, patient: Entity, sys: EntitySystem): void {
  patient.spawnflags = 0;
  patient.monsterinfo.aiflags = 0;
  patient.target = undefined;
  sys.unregisterTarget(patient);
  patient.targetname = undefined;
  patient.combattarget = undefined;
  patient.deathtarget = undefined;
  patient.owner = self;
  const spawn = patient.classname ? sys.getSpawnFunction(patient.classname) : undefined;
  spawn?.(patient, {
    entities: sys,
    keyValues: { classname: patient.classname! },
    warn: () => {},
    free: (e) => sys.free(e),
    health_multiplier: 1,
  });
  if (!patient.inUse) return;
  sys.linkentity(patient);
  patient.owner = null;
  if (patient.think) {
    patient.nextthink = sys.timeSeconds;
    patient.think(patient, sys);
  }
  patient.monsterinfo.aiflags |= AIFlags.Resurrecting;
  if (self.oldenemy?.client) {
    patient.enemy = self.oldenemy;
    FoundTarget(patient, sys);
  }
}

function medic_cable_attack(self: Entity, sys: EntitySystem): void {
  const patient = self.enemy;
  if (!patient || !patient.inUse) return;

  const { forward, right } = fAngleVectors(self.angles);
  let start = M_ProjectFlashSource(self, cable_offsets[self.frame - FRAME.attack42]!, forward, right);

  // check for max distance
  const dir = fsub(start, patient.origin);
  if (flength(dir) > 256) return;

  // check for min/max pitch
  let pitch = vectoangles321(dir).x;
  if (pitch < -180) pitch += 360;
  if (Math.abs(pitch) > 45) return;

  const tr = sys.trace(start, null, null, patient.origin, self, MASK_SHOT);
  if (tr.fraction !== 1 && tr.ent !== patient) return;

  if (self.frame === FRAME.attack43) {
    sys.sound(patient, CHAN_AUTO, sound.hookHit, 1, ATTN_NORM, 0);
    patient.monsterinfo.aiflags |= AIFlags.Resurrecting;
  } else if (self.frame === FRAME.attack50) {
    medic_revive(self, patient, sys);
  } else if (self.frame === FRAME.attack44) {
    sys.sound(self, CHAN_WEAPON, sound.hookHeal, 1, ATTN_NORM, 0);
  }

  // adjust start for beam origin being in middle of a segment
  start = fma3(start, forward, 8);
  // adjust end z for end spot since the monster is currently dead
  const end = { ...patient.origin, z: Math.fround(patient.absmin.z + Math.fround(patient.size.z / 2)) };
  sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.MEDIC_CABLE_ATTACK, self, start, end);
}

function medic_hook_retract(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.hookRetract, 1, ATTN_NORM, 0);
  if (self.enemy) self.enemy.monsterinfo.aiflags &= ~AIFlags.Resurrecting;
}

const cableDists = [2, 3, 5, 4.4, 4.7, 5, 6, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -15, -1.5, -1.2, -3, -2, 0.3, 0.7, 1.2, 1.3];
const cableThinks: Record<number, Think> = { 9: medic_hook_launch, 19: medic_hook_retract };
for (let i = 10; i <= 18; i++) cableThinks[i] = medic_cable_attack;

const medic_move_attackCable = move(
  FRAME.attack33,
  FRAME.attack60,
  cableDists.map((dist, i) => ({ ai: i >= 4 && i <= 8 ? ai_charge : ai_move, dist, think: cableThinks[i] ?? null }) as MonsterFrame),
  runEnd,
);

function medic_attack(self: Entity): void {
  self.monsterinfo.current_move = self.monsterinfo.aiflags & AIFlags.Medic ? medic_move_attackCable : medic_move_attackBlaster;
}

function medic_checkattack(self: Entity, sys: EntitySystem): boolean {
  if (self.monsterinfo.aiflags & AIFlags.Medic) {
    medic_attack(self);
    return true;
  }
  return M_CheckAttack(self, sys);
}

export function SP_monster_medic321(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.deathmatch) {
    sys.free(self);
    return;
  }

  for (const s of Object.values(sound)) sys.soundIndex(s);
  sys.soundIndex('medic/medatck1.wav');

  self.classname = 'monster_medic';
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/medic/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -24, y: -24, z: -24 };
  self.maxs = { x: 24, y: 24, z: 32 };

  self.health = 300;
  self.max_health = 300;
  self.gib_health = -130;
  self.mass = 400;
  self.takedamage = true;

  self.pain = SP_monster_medic321_pain(sys);
  self.die = SP_monster_medic321_die(sys);

  const mi = self.monsterinfo;
  mi.stand = medic_stand;
  mi.walk = medic_walk;
  mi.run = medic_run;
  mi.dodge = SP_monster_medic321_dodge(sys);
  mi.attack = medic_attack;
  mi.melee = undefined;
  mi.sight = SP_monster_medic321_sight(sys);
  mi.idle = medic_idle;
  mi.search = medic_search;
  mi.checkattack = medic_checkattack;

  sys.linkentity(self);

  mi.current_move = medic_move_stand;
  mi.scale = 1;

  walkmonster_start(self, sys);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_medic321_pain = bound('entities/monsters/medic321:SP_monster_medic321_pain', (sys: EntitySystem): PainCallback => (s: Entity) => medic_pain(s, sys));
const SP_monster_medic321_die = bound('entities/monsters/medic321:SP_monster_medic321_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage) => medic_die(s, damage, sys));
const SP_monster_medic321_dodge = bound('entities/monsters/medic321:SP_monster_medic321_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker) => medic_dodge(s, attacker, sys));
const SP_monster_medic321_sight = bound('entities/monsters/medic321:SP_monster_medic321_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => medic_sight(s, sys));

saveables('entities/monsters/medic321', { medic_idle, medic_search, medic_stand, medic_walk, medic_run, runEnd, medic_fire_blaster, medic_dead, medic_continue, medic_hook_launch, medic_cable_attack, medic_hook_retract, medic_attack, medic_checkattack, medic_move_stand, medic_move_walk, medic_move_run, medic_move_pain1, medic_move_pain2, medic_move_death, medic_move_duck, medic_move_attackHyperBlaster, medic_move_attackBlaster, medic_move_attackCable });

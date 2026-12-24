/**
 * The Gekk, ported whole from the rerelease m_xatrix_gekk.cpp: chant, idle, walk, run and swim, the
 * claws and bites, the acid spit, both leaps, pain, death, gibs and jumps over obstacles. Every move,
 * frame function and random draw is the C's, in the C's order. 3.21 mode keeps gekk321.ts.
 */
import { MASK_PROJECTILE, SURF_SKY, type CollisionPlane, type Vec3 } from '@quake2ts/shared';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_MELEE, RANGE_MID, RANGE_NEAR } from '../../ai/constants.js';
import { M_CheckBottom } from '../../ai/movement.js';
import { PlayerNoise, PNOISE_IMPACT } from '../../ai/noise.js';
import { BlockedJumpResult, blocked_checkjump, blocked_checkplat, monster_jump_finished } from '../../ai/rogue.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, fadd, flength, fnormalized, fscale, fsub, fvectoangles } from '../../fvec.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type CollisionSurface, type MonsterFrame, type MonsterMove } from '../entity.js';
import { EntityEffects, EntityFlags } from '../enums.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { SP_monster_gekk321 } from './gekk321.js';
import {
  GIB_ACID,
  GIB_HEAD,
  M_AllowSpawn,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  MELEE_DISTANCE,
  ThrowGibs,
  fire_hit,
  monster_dead,
  randomTime,
  timeAfter,
} from './support.js';
import { saveables, bound, saveable } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const f = Math.fround;

/** m_xatrix_gekk.h: the frames this file names. */
const FRAME = {
  stand_01: 0, stand_02: 1, stand_39: 38, run_01: 39, run_06: 44, clawatk3_01: 45, clawatk3_09: 53, clawatk5_01: 62, clawatk5_09: 70,
  leapatk_01: 71, leapatk_04: 74, leapatk_05: 75, leapatk_11: 81, leapatk_12: 82, leapatk_19: 89, pain3_01: 90, pain3_11: 100,
  pain4_01: 101, pain4_13: 113, death1_01: 114, death1_10: 123, death3_01: 135, death3_07: 141, death4_01: 142, death4_35: 176,
  rduck_01: 177, lduck_01: 190, idle_01: 203, idle_32: 234, spit_01: 235, spit_07: 241, wdeath_01: 246, wdeath_45: 290,
  swim_01: 291, swim_32: 322, attack_01: 323, attack_21: 343, pain_01: 344, pain_06: 349,
} as const;

const SPAWNFLAG_GEKK_CHANT = 8;
const SPAWNFLAG_GEKK_NOJUMPING = 16;
const SPAWNFLAG_GEKK_NOSWIM = 32;
const SPAWNFLAG_MONSTER_AMBUSH = 1;
const WATER_WAIST = 2;
const MODEL_SCALE = 1;

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NORM = 1;

/** In the order SP_monster_gekk indexes them. */
const sound = {
  swing: 'gek/gk_atck1.wav',
  hit: 'gek/gk_atck2.wav',
  hit2: 'gek/gk_atck3.wav',
  speet: 'gek/gk_atck4.wav',
  loogie_hit: 'gek/loogie_hit.wav',
  death: 'gek/gk_deth1.wav',
  pain1: 'gek/gk_pain1.wav',
  sight: 'gek/gk_sght1.wav',
  search: 'gek/gk_idle1.wav',
  step1: 'gek/gk_step1.wav',
  step2: 'gek/gk_step2.wav',
  step3: 'gek/gk_step3.wav',
  thud: 'mutant/thud1.wav',
  chantlow: 'gek/gek_low.wav',
  chantmid: 'gek/gek_mid.wav',
  chanthigh: 'gek/gek_high.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think: Think | null = null): MonsterFrame => ({ ai, dist: f(dist), think });
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const fill = (n: number, d = 0) => new Array<number>(n).fill(d);
const move = (firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`gekk move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
};
const say = (self: Entity, sys: EntitySystem, name: string, channel = CHAN_VOICE) => sys.sound(self, channel, name, 1, ATTN_NORM, 0);
const runStart: Think = (s, sys) => gekk_run_start(s, sys);

//
// CHECKATTACK
//

function gekk_check_melee(self: Entity, sys: EntitySystem): boolean {
  if (!self.enemy || self.enemy.health <= 0 || (self.monsterinfo.melee_debounce_time ?? 0) > sys.timeSeconds) return false;
  return range_to(self, self.enemy) <= RANGE_MELEE;
}

const flatDistance = (a: Entity, b: Entity) => flength({ ...fsub(a.origin, b.origin), z: 0 });

function gekk_check_jump(self: Entity, sys: EntitySystem): boolean {
  const enemy = self.enemy!;
  // don't jump if there's no way we can reach standing height
  if (f(self.absmin.z + 125) < enemy.absmin.z) return false;
  const distance = flatDistance(self, enemy);
  if (distance < 100) return false;
  if (distance > 100) {
    if (sys.rng.frandom() < (self.waterlevel >= WATER_WAIST ? f(0.2) : f(0.9))) return false;
  }
  return true;
}

function gekk_check_jump_close(self: Entity): boolean {
  const enemy = self.enemy!;
  // don't do this if our head is below their feet
  return !(flatDistance(self, enemy) < 100 && self.absmax.z <= enemy.absmin.z);
}

function gekk_checkattack(self: Entity, sys: EntitySystem): boolean {
  if (!self.enemy || self.enemy.health <= 0) return false;

  if (gekk_check_melee(self, sys)) {
    self.monsterinfo.attack_state = AttackState.Melee;
    return true;
  }

  if (self.monsterinfo.attack_state === AttackState.Straight && (self.monsterinfo.attack_finished ?? 0) > sys.timeSeconds) return false; // keep running fool

  if (visible(self, self.enemy, sys, false)) {
    if (gekk_check_jump(self, sys) || (gekk_check_jump_close(self) && !(self.flags & EntityFlags.Swim))) {
      self.monsterinfo.attack_state = AttackState.Missile;
      return true;
    }
  }

  return false;
}

//
// SOUNDS
//

function gekk_step(self: Entity, sys: EntitySystem): void {
  const n = sys.rng.irandom(3);
  say(self, sys, n === 0 ? sound.step1 : n === 1 ? sound.step2 : sound.step3);
}

function gekk_sight(self: Entity, sys: EntitySystem): void {
  say(self, sys, sound.sight);
}

function gekk_search(self: Entity, sys: EntitySystem): void {
  if (self.spawnflags & SPAWNFLAG_GEKK_CHANT) {
    const r = sys.rng.frandom();
    say(self, sys, r < f(0.33) ? sound.chantlow : r < f(0.66) ? sound.chantmid : sound.chanthigh);
  } else say(self, sys, sound.search);

  self.health += sys.rng.irandomRange(10, 20);
  if (self.health > self.max_health) self.health = self.max_health;
  gekk_setskin(self);
}

function gekk_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 4)) self.skin = 2;
  else if (self.health < Math.trunc(self.max_health / 2)) self.skin = 1;
  else self.skin = 0;
}

//
// STAND
//

function ai_stand_gekk(self: Entity, dist: number, sys: EntitySystem): void {
  if (!(self.spawnflags & SPAWNFLAG_GEKK_CHANT)) {
    ai_stand(self, dist, sys);
    return;
  }
  ai_move(self, dist, sys);
  const mi = self.monsterinfo;
  if (!(self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH) && mi.idle && sys.timeSeconds > (mi.idle_time ?? 0)) {
    if (mi.idle_time) {
      mi.idle(self, sys);
      mi.idle_time = sys.timeSeconds + randomTime(sys, 15000, 30000);
    } else mi.idle_time = sys.timeSeconds + randomTime(sys, 0, 15000);
  }
}

const gekk_move_stand = move(FRAME.stand_01, FRAME.stand_39, ofDists(ai_stand_gekk, fill(39), { 38: (s, sys) => gekk_check_underwater(s, sys) }), null);

const SWIM_DISTS = [
  14, 14, 14, 14, 16, 16, 16, 18, 18, 18, 20, 20, 22, 22, 24, 24, 26, 26, 24, 24,
  22, 22, 22, 22, 22, 22, 22, 22, 18, 18, 18, 18,
];

const gekk_move_standunderwater = move(FRAME.swim_01, FRAME.swim_32, ofDists(ai_stand_gekk, SWIM_DISTS), null);

function gekk_swim_loop(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags |= AIFlags.AlternateFly;
  self.flags |= EntityFlags.Swim;
  M_SetAnimation(self, gekk_move_swim_loop, sys);
}

const gekk_move_swim_loop: MonsterMove = move(FRAME.swim_01, FRAME.swim_32, ofDists(ai_run, SWIM_DISTS), gekk_swim_loop);

const gekk_move_swim_start = move(
  FRAME.swim_01,
  FRAME.swim_32,
  ofDists(ai_run, SWIM_DISTS, {
    8: (s, sys) => gekk_hit_left(s, sys),
    14: (s, sys) => gekk_hit_right(s, sys),
    20: (s, sys) => gekk_bite(s, sys),
  }),
  gekk_swim_loop,
);

function gekk_stand(self: Entity, sys: EntitySystem): void {
  if (self.waterlevel >= WATER_WAIST) {
    self.flags |= EntityFlags.Swim;
    self.monsterinfo.aiflags |= AIFlags.AlternateFly;
    M_SetAnimation(self, gekk_move_standunderwater, sys);
  } else if (self.monsterinfo.current_move !== gekk_move_chant) {
    // don't break out of the chant loop, which is initiated in the spawn function
    M_SetAnimation(self, gekk_move_stand, sys);
  }
}

function gekk_chant(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gekk_move_chant, sys);
}

//
// IDLE
//

function gekk_idle_loop(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() > 0.75 && self.health < self.max_health) self.monsterinfo.nextframe = FRAME.idle_01;
}

const idleFrames = (ai: Ai) => ofDists(ai, fill(32), { 0: gekk_search, 31: gekk_idle_loop });

const gekk_move_idle = move(FRAME.idle_01, FRAME.idle_32, idleFrames(ai_stand_gekk), gekk_stand);
const gekk_move_idle2 = move(FRAME.idle_01, FRAME.idle_32, idleFrames(ai_stand_gekk), (s, sys) => gekk_face(s, sys));
const gekk_move_chant: MonsterMove = move(FRAME.idle_01, FRAME.idle_32, idleFrames(ai_move), gekk_chant);

function gekk_idle(self: Entity, sys: EntitySystem): void {
  if (self.spawnflags & SPAWNFLAG_GEKK_NOSWIM || self.waterlevel < WATER_WAIST) M_SetAnimation(self, gekk_move_idle, sys);
  else M_SetAnimation(self, gekk_move_swim_start, sys);
}

//
// WALK and RUN
//

const GAIT = [3.849, 19.606, 25.583, 34.625, 27.365, 28.48];
const underwater: Think = (s, sys) => gekk_check_underwater(s, sys);

const gekk_move_walk = move(FRAME.run_01, FRAME.run_06, ofDists(ai_walk, GAIT, { 0: underwater, 3: gekk_step }), null);

function gekk_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gekk_move_walk, sys);
}

const gekk_move_run = move(FRAME.run_01, FRAME.run_06, ofDists(ai_run, GAIT, { 0: underwater, 3: gekk_step }), null);
const gekk_move_run_start = move(FRAME.stand_01, FRAME.stand_02, ofDists(ai_run, [0.212, 19.753]), (s, sys) => gekk_run(s, sys));

function gekk_face(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, gekk_move_run, sys);
}

const swims = (self: Entity) => !(self.spawnflags & SPAWNFLAG_GEKK_NOSWIM) && self.waterlevel >= WATER_WAIST;

function gekk_run_start(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, swims(self) ? gekk_move_swim_start : gekk_move_run_start, sys);
}

function gekk_run(self: Entity, sys: EntitySystem): void {
  if (swims(self)) M_SetAnimation(self, gekk_move_swim_start, sys);
  else if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, gekk_move_stand, sys);
  else M_SetAnimation(self, gekk_move_run, sys);
}

//
// MELEE
//

function gekk_claw(self: Entity, side: number, hit: string, sys: EntitySystem): void {
  if (!self.enemy) return;
  if (fire_hit(self, { x: MELEE_DISTANCE, y: side, z: 8 }, sys.rng.irandomRange(5, 10), 100, sys)) say(self, sys, hit, CHAN_WEAPON);
  else {
    say(self, sys, sound.swing, CHAN_WEAPON);
    self.monsterinfo.melee_debounce_time = timeAfter(sys, 1500);
  }
}

function gekk_hit_left(self: Entity, sys: EntitySystem): void {
  gekk_claw(self, self.mins.x, sound.hit, sys);
}

function gekk_hit_right(self: Entity, sys: EntitySystem): void {
  gekk_claw(self, self.maxs.x, sound.hit2, sys);
}

function gekk_check_refire(self: Entity, sys: EntitySystem): void {
  if (!self.enemy || !self.enemy.inUse || self.enemy.health <= 0) return;
  if (range_to(self, self.enemy) <= RANGE_MELEE && (self.monsterinfo.melee_debounce_time ?? 0) <= sys.timeSeconds) {
    if (self.frame === FRAME.clawatk3_09) M_SetAnimation(self, gekk_move_attack2, sys);
    else if (self.frame === FRAME.clawatk5_09) M_SetAnimation(self, gekk_move_attack1, sys);
  }
}

//
// SPIT
//

function loogie_touch(self: Entity, other: Entity | null, plane: CollisionPlane | null | undefined, surf: CollisionSurface | null | undefined, sys: EntitySystem): void {
  if (other === self.owner) return;
  if (surf && surf.flags & SURF_SKY) {
    sys.free(self);
    return;
  }
  if (self.owner?.client) PlayerNoise(self.owner, self.origin, PNOISE_IMPACT, sys);
  if (other?.takedamage) {
    T_Damage(other as unknown as Damageable, self as unknown as Damageable, self.owner as unknown as Damageable, self.velocity, self.origin,
      plane?.normal ?? { x: 0, y: 0, z: 0 }, self.dmg, 1, DamageFlags.ENERGY, DamageMod.GEKK, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  }
  sys.sound(self, CHAN_AUTO, sound.loogie_hit, 1, ATTN_NORM, 0);
  sys.free(self);
}

function fire_loogie(self: Entity, start: Vec3, dir: Vec3, damage: number, speed: number, sys: EntitySystem): void {
  const loogie = sys.spawn();
  loogie.origin = { ...start };
  loogie.old_origin = { ...start };
  loogie.angles = fvectoangles(dir);
  loogie.velocity = fscale(dir, speed);
  loogie.movetype = MoveType.FlyMissile;
  loogie.clipmask = MASK_PROJECTILE;
  loogie.solid = Solid.BoundingBox;
  // Paril: originally the wrong effect, but it looks more acid-y
  loogie.effects |= EntityEffects.Blaster;
  loogie.renderfx |= 8; // RF_FULLBRIGHT
  loogie.modelindex = sys.modelIndex('models/objects/loogy/tris.md2');
  loogie.owner = self;
  loogie.touch = fire_loogie_touch(sys);
  loogie.think = fire_loogie_think(sys);
  sys.scheduleThink(loogie, timeAfter(sys, 2000));
  loogie.dmg = damage;
  loogie.svflags |= ServerFlags.Projectile;
  sys.linkentity(loogie);

  const tr = sys.trace(self.origin, null, null, loogie.origin, loogie, MASK_PROJECTILE);
  if (tr.fraction < 1) {
    const n = tr.plane?.normal ?? { x: 0, y: 0, z: 0 };
    loogie.origin = fadd(tr.endpos, n);
    loogie.touch!(loogie, (tr.ent as Entity | null) ?? null, tr.plane ?? null, tr.surfaceFlags ? { name: '', flags: tr.surfaceFlags, value: 0 } : null);
  }
}

function loogie(self: Entity, sys: EntitySystem): void {
  if (!self.enemy || self.enemy.health <= 0) return;
  const { forward, right, up } = fAngleVectors(self.angles);
  const start = fadd(M_ProjectFlashSource(self, { x: -18, y: f(-0.8), z: 24 }, forward, right, sys), fscale(up, 2));
  const end = { ...self.enemy.origin, z: f(self.enemy.origin.z + self.enemy.viewheight) };
  fire_loogie(self, start, fnormalized(fsub(end, start)), 5, 550, sys);
  say(self, sys, sound.speet, CHAN_BODY);
}

function reloogie(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() > f(0.8) && self.health < self.max_health) {
    M_SetAnimation(self, gekk_move_idle2, sys);
    return;
  }
  if (self.enemy && self.enemy.health >= 0) {
    if (sys.rng.frandom() > f(0.7) && range_to(self, self.enemy) <= RANGE_NEAR) M_SetAnimation(self, gekk_move_spit, sys);
  }
}

const gekk_move_spit: MonsterMove = move(FRAME.spit_01, FRAME.spit_07, ofDists(ai_charge, fill(7), { 5: loogie, 6: reloogie }), runStart);

const gekk_move_attack1: MonsterMove = move(FRAME.clawatk3_01, FRAME.clawatk3_09, ofDists(ai_charge, fill(9), { 3: gekk_hit_left, 8: gekk_check_refire }), runStart);
const gekk_move_attack2: MonsterMove = move(
  FRAME.clawatk5_01,
  FRAME.clawatk5_09,
  ofDists(ai_charge, fill(9), { 2: gekk_hit_left, 5: gekk_hit_right, 8: gekk_check_refire }),
  runStart,
);

function gekk_check_underwater(self: Entity, sys: EntitySystem): void {
  if (swims(self)) land_to_water(self, sys);
}

//
// LEAP
//

const LEAP_DISTS = [0, -0.387, -1.113, -0.237, 6.72, 6.414, 0.163, 28.316, 24.198, 31.742, 35.977, 12.303, 20.122, -1.042, 2.556, 0.544, 1.862, 1.224, -0.457];

const leap = (takeoff: Think) => {
  const skid: Think = (s) => gekk_stop_skid(s);
  return move(
    FRAME.leapatk_01,
    FRAME.leapatk_19,
    ofDists(ai_charge, LEAP_DISTS, {
      4: takeoff, 10: (s, sys) => gekk_check_landing(s, sys), 11: skid, 12: skid, 13: skid, 14: skid, 15: skid, 16: skid, 17: skid, 18: underwater,
    }),
    runStart,
  );
};

const gekk_move_leapatk = leap((s, sys) => gekk_jump_takeoff(s, sys));
const gekk_move_leapatk2 = leap((s, sys) => gekk_jump_takeoff2(s, sys));

function gekk_bite(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  fire_hit(self, { x: MELEE_DISTANCE, y: 0, z: 0 }, 5, 0, sys);
}

const gekk_move_attack = move(
  FRAME.attack_01,
  FRAME.attack_21,
  ofDists(ai_charge, fill(21, 16), { 4: gekk_bite, 9: gekk_bite, 13: gekk_hit_left, 18: gekk_hit_right }),
  runStart,
);

function gekk_melee(self: Entity, sys: EntitySystem): void {
  if (self.waterlevel >= WATER_WAIST) M_SetAnimation(self, gekk_move_attack, sys);
  else M_SetAnimation(self, sys.rng.frandom() > f(0.66) ? gekk_move_attack1 : gekk_move_attack2, sys);
}

//
// ATTACK
//

function gekk_jump_touch(self: Entity, other: Entity | null, sys: EntitySystem): void {
  if (self.health <= 0) {
    self.touch = undefined;
    return;
  }

  if (self.style === 1 && other?.takedamage) {
    if (flength(self.velocity) > 200) {
      const normal = fnormalized(self.velocity);
      const point = fadd(self.origin, fscale(normal, self.maxs.x));
      const damage = sys.rng.irandomRange(10, 20);
      T_Damage(other as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, self.velocity, point, normal,
        damage, damage, DamageFlags.NONE, DamageMod.GEKK, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
      self.style = 0;
    }
  }

  if (!M_CheckBottom(self, sys)) {
    if (self.groundentity) {
      self.monsterinfo.nextframe = FRAME.leapatk_11;
      self.touch = undefined;
    }
    return;
  }

  self.touch = undefined;
}

function leapOff(self: Entity, sys: EntitySystem, far: [number, number], near: [number, number], forward: Vec3): void {
  const [speed, lift] = gekk_check_jump(self, sys) ? far : near;
  self.velocity = { ...fscale(forward, speed), z: lift };
  self.groundentity = null;
  self.monsterinfo.aiflags |= AIFlags.Ducked;
  self.monsterinfo.attack_finished = timeAfter(sys, 3000);
  self.touch = leapOff_touch(sys);
  self.style = 1;
}

function gekk_jump_takeoff(self: Entity, sys: EntitySystem): void {
  say(self, sys, sound.sight);
  const { forward } = fAngleVectors(self.angles);
  self.origin = { ...self.origin, z: f(self.origin.z + 1) };
  // high jump
  leapOff(self, sys, [700, 250], [250, 400], forward);
}

function gekk_jump_takeoff2(self: Entity, sys: EntitySystem): void {
  say(self, sys, sound.sight);
  const { forward } = fAngleVectors(self.angles);
  self.origin = { ...self.origin, z: self.enemy!.origin.z };
  leapOff(self, sys, [300, 250], [150, 300], forward);
}

function gekk_stop_skid(self: Entity): void {
  if (self.groundentity) self.velocity = { x: 0, y: 0, z: 0 };
}

function gekk_check_landing(self: Entity, sys: EntitySystem): void {
  if (self.groundentity) {
    say(self, sys, sound.thud, CHAN_WEAPON);
    self.monsterinfo.attack_finished = 0;
    self.monsterinfo.unduck?.(self);
    self.velocity = { x: 0, y: 0, z: 0 };
    return;
  }

  // Paril: allow them to "pull" up ledges
  const { forward } = fAngleVectors(self.angles);
  const v = self.velocity;
  if (f(f(f(forward.x * v.x) + f(forward.y * v.y)) + f(forward.z * v.z)) < 200) self.velocity = fadd(v, fscale(forward, 200));

  // note to self: causing skid
  self.monsterinfo.nextframe = sys.timeSeconds > (self.monsterinfo.attack_finished ?? 0) ? FRAME.leapatk_11 : FRAME.leapatk_12;
}

function gekk_attack(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy!;
  const r = range_to(self, enemy);

  if (self.flags & EntityFlags.Swim) {
    if (enemy.waterlevel >= WATER_WAIST && r <= RANGE_NEAR) return;
    self.flags &= ~EntityFlags.Swim;
    self.monsterinfo.aiflags &= ~AIFlags.AlternateFly;
    M_SetAnimation(self, gekk_move_leapatk, sys);
    self.monsterinfo.nextframe = FRAME.leapatk_05;
    return;
  }

  const runAway = (ms: number) => {
    M_SetAnimation(self, gekk_move_run_start, sys);
    self.monsterinfo.attack_finished = timeAfter(sys, ms);
  };

  if (r >= RANGE_MID) {
    if (sys.rng.frandom() > 0.5) M_SetAnimation(self, gekk_move_spit, sys);
    else runAway(2000);
  } else if (sys.rng.frandom() > f(0.7)) M_SetAnimation(self, gekk_move_spit, sys);
  else if (self.spawnflags & SPAWNFLAG_GEKK_NOJUMPING || sys.rng.frandom() > f(0.7)) runAway(1400);
  else M_SetAnimation(self, gekk_move_leapatk, sys);
}

//
// PAIN
//

const gekk_move_pain = move(FRAME.pain_01, FRAME.pain_06, ofDists(ai_move, fill(6)), runStart);
const gekk_move_pain1 = move(FRAME.pain3_01, FRAME.pain3_11, ofDists(ai_move, fill(11), { 10: underwater }), runStart);
const gekk_move_pain2 = move(FRAME.pain4_01, FRAME.pain4_13, ofDists(ai_move, fill(13), { 12: underwater }), runStart);

function gekk_pain(self: Entity, mod: DamageMod, sys: EntitySystem): void {
  if (self.spawnflags & SPAWNFLAG_GEKK_CHANT) {
    self.spawnflags &= ~SPAWNFLAG_GEKK_CHANT;
    return;
  }

  if (sys.timeSeconds < self.pain_debounce_time) return;
  self.pain_debounce_time = timeAfter(sys, 3000);

  say(self, sys, sound.pain1);

  if (self.waterlevel >= WATER_WAIST) {
    if (!(self.flags & EntityFlags.Swim)) {
      self.monsterinfo.aiflags |= AIFlags.AlternateFly;
      self.flags |= EntityFlags.Swim;
    }
    if (M_ShouldReactToPain(self, mod, sys)) M_SetAnimation(self, gekk_move_pain, sys);
  } else if (M_ShouldReactToPain(self, mod, sys)) {
    M_SetAnimation(self, sys.rng.frandom() > 0.5 ? gekk_move_pain1 : gekk_move_pain2, sys);
  }
}

//
// DEATH
//

function gekk_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  monster_dead(self, sys);
}

function gekk_gib(self: Entity, damage: number, sys: EntitySystem): void {
  say(self, sys, 'misc/udeath.wav');
  const gib = (name: string) => `models/objects/gekkgib/${name}/tris.md2`;
  ThrowGibs(self, damage, [
    { name: gib('pelvis'), type: GIB_ACID },
    { count: 2, name: gib('arm'), type: GIB_ACID },
    { name: gib('torso'), type: GIB_ACID },
    { name: gib('claw'), type: GIB_ACID },
    { count: 2, name: gib('leg'), type: GIB_ACID },
    { name: gib('head'), type: GIB_ACID | GIB_HEAD },
  ], sys);
}

function gekk_gibfest(self: Entity, sys: EntitySystem): void {
  gekk_gib(self, 20, sys);
  self.deadflag = DeadFlag.Dead;
}

function isgibfest(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() > f(0.9)) gekk_gibfest(self, sys);
}

function gekk_shrink(self: Entity, sys: EntitySystem): void {
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const gekk_move_death1 = move(
  FRAME.death1_01,
  FRAME.death1_10,
  ofDists(ai_move, [-5.151, -12.223, -11.484, -17.952, -6.953, -7.393, -10.713, -17.464, -11.678, -11.678], { 5: gekk_shrink }),
  gekk_dead,
);
const gekk_move_death3 = move(FRAME.death3_01, FRAME.death3_07, ofDists(ai_move, [0, 0.022, 0.169, -0.71, -13.446, -7.654, -31.951], { 5: isgibfest }), gekk_dead);
const gekk_move_death4 = move(
  FRAME.death4_01,
  FRAME.death4_35,
  ofDists(ai_move, [
    5.103, -4.808, -10.509, -9.899, 4.033, -5.197, -0.919, -8.821, -5.626, -8.865, -0.845, 1.986, 0.17, 1.339, -0.922, 0.818,
    -1.288, -1.408, -7.787, -3.995, -4.604, -1.715, -0.564, -0.597, 0.074, -0.309, -0.395, -0.501, -0.325, -0.931, -1.433, -1.626,
    4.68, 0.56, -0.549,
  ], { 4: isgibfest, 9: isgibfest, 13: isgibfest, 17: isgibfest, 21: isgibfest, 25: isgibfest, 29: isgibfest, 34: gekk_gibfest }),
  gekk_dead,
);
const gekk_move_wdeath = move(FRAME.wdeath_01, FRAME.wdeath_45, ofDists(ai_move, fill(45)), gekk_dead);

function gekk_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (M_CheckGib(self, mod, sys.ruleset)) {
    gekk_gib(self, damage, sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  say(self, sys, sound.death);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  if (self.waterlevel >= WATER_WAIST) {
    gekk_shrink(self, sys);
    M_SetAnimation(self, gekk_move_wdeath, sys);
    return;
  }
  const r = sys.rng.frandom();
  M_SetAnimation(self, r > f(0.66) ? gekk_move_death1 : r > f(0.33) ? gekk_move_death3 : gekk_move_death4, sys);
}

//
// ROGUE: jumps
//

function jumpBy(self: Entity, ahead: number, lift: number): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, ahead));
  self.velocity = fadd(self.velocity, fscale(up, lift));
}

function gekk_jump_wait_land(self: Entity, sys: EntitySystem): void {
  if (!monster_jump_finished(sys, self) && !self.groundentity) self.monsterinfo.nextframe = self.frame;
  else self.monsterinfo.nextframe = self.frame + 1;
}

const gekk_move_jump_up = move(
  FRAME.leapatk_04,
  FRAME.leapatk_11,
  ofDists(ai_move, [-8, -8, 0, 0, 0, 0, 0, 0], { 0: (s) => jumpBy(s, 200, 450), 6: gekk_jump_wait_land }),
  (s, sys) => gekk_run(s, sys),
);
const gekk_move_jump_down = move(
  FRAME.leapatk_04,
  FRAME.leapatk_11,
  ofDists(ai_move, fill(8), { 0: (s) => jumpBy(s, 100, 300), 6: gekk_jump_wait_land }),
  (s, sys) => gekk_run(s, sys),
);

function gekk_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  const result = blocked_checkjump(sys, self, dist);
  if (result !== BlockedJumpResult.NO_JUMP) {
    if (result !== BlockedJumpResult.JUMP_TURN && self.enemy) {
      M_SetAnimation(self, result === BlockedJumpResult.JUMP_JUMP_UP ? gekk_move_jump_up : gekk_move_jump_down, sys);
    }
    return true;
  }
  return blocked_checkplat(sys, self, dist);
}

//
// SPAWN
//

/** QUAKED monster_gekk (1 .5 0) (-16 -16 -24) (16 16 24) Ambush Trigger_Spawn Sight Chant NoJumping */
export function SP_monster_gekk(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    SP_monster_gekk321(self, context);
    return;
  }
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_gekk';
  for (const s of Object.values(sound)) sys.soundIndex(s);

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/gekk/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -18, y: -18, z: -24 };
  self.maxs = { x: 18, y: 18, z: 24 };
  for (const gib of ['pelvis', 'arm', 'torso', 'claw', 'leg', 'head']) sys.modelIndex(`models/objects/gekkgib/${gib}/tris.md2`);

  self.health = Math.trunc(125 * context.health_multiplier);
  self.max_health = self.health;
  self.gib_health = -30;
  self.mass = 300;
  self.takedamage = true;

  self.pain = SP_monster_gekk_pain(sys);
  self.die = SP_monster_gekk_die(sys);

  const mi = self.monsterinfo;
  mi.stand = gekk_stand;
  mi.walk = gekk_walk;
  mi.run = gekk_run_start;
  mi.dodge = SP_monster_gekk_dodge; // [Paril-KEX] "this dodge is bad": compiled out
  mi.attack = gekk_attack;
  mi.melee = gekk_melee;
  mi.sight = SP_monster_gekk_sight(sys);
  mi.search = gekk_search;
  mi.idle = gekk_idle;
  mi.checkattack = gekk_checkattack;
  mi.setskin = gekk_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, gekk_move_stand, sys);

  mi.scale = MODEL_SCALE;

  walkmonster_start(self, sys);

  if (self.spawnflags & SPAWNFLAG_GEKK_CHANT) M_SetAnimation(self, gekk_move_chant, sys);

  mi.can_jump = !(self.spawnflags & SPAWNFLAG_GEKK_NOJUMPING);
  mi.drop_height = 256;
  mi.jump_height = 68;
  mi.blocked = SP_monster_gekk_blocked(sys);

  // gekk_set_fly_parameters: only melee, so get in close
  mi.fly_thrusters = false;
  mi.fly_acceleration = 25;
  mi.fly_speed = 150;
  mi.fly_min_distance = 10;
  mi.fly_max_distance = 10;
}

/** land_to_water */
function land_to_water(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags |= AIFlags.AlternateFly;
  self.flags |= EntityFlags.Swim;
  self.yaw_speed = 10;
  self.viewheight = 10;
  M_SetAnimation(self, gekk_move_swim_start, sys);
  self.mins = { x: -18, y: -18, z: -24 };
  self.maxs = { x: 18, y: 18, z: 16 };
}

export function registerGekkSpawns(registry: SpawnRegistry): void {
  registry.register('monster_gekk', SP_monster_gekk);
}

// Callbacks entities hold, named so a save can restore them.
const fire_loogie_touch = bound('entities/monsters/gekk:fire_loogie_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other, plane, surf) => loogie_touch(e, other, plane, surf, sys));
const fire_loogie_think = bound('entities/monsters/gekk:fire_loogie_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e: Entity) => sys.free(e));
const leapOff_touch = bound('entities/monsters/gekk:leapOff_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other) => gekk_jump_touch(e, other, sys));
const SP_monster_gekk_pain = bound('entities/monsters/gekk:SP_monster_gekk_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, _damage, mod) => gekk_pain(s, mod, sys));
const SP_monster_gekk_die = bound('entities/monsters/gekk:SP_monster_gekk_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => gekk_die(s, damage, mod, sys));
const SP_monster_gekk_dodge = saveable<NonNullable<MonsterInfo['dodge']>>('entities/monsters/gekk:SP_monster_gekk_dodge', () => {});
const SP_monster_gekk_sight = bound('entities/monsters/gekk:SP_monster_gekk_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => gekk_sight(s, sys));
const SP_monster_gekk_blocked = bound('entities/monsters/gekk:SP_monster_gekk_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => gekk_blocked(s, dist, sys));

saveables('entities/monsters/gekk', { runStart, gekk_checkattack, gekk_step, gekk_search, gekk_setskin, ai_stand_gekk, gekk_swim_loop, gekk_stand, gekk_chant, gekk_idle_loop, gekk_idle, underwater, gekk_walk, gekk_run_start, gekk_hit_left, gekk_hit_right, gekk_check_refire, loogie, reloogie, gekk_bite, gekk_melee, gekk_attack, gekk_dead, gekk_gibfest, isgibfest, gekk_shrink, gekk_jump_wait_land, SP_monster_gekk, gekk_move_stand, gekk_move_standunderwater, gekk_move_swim_loop, gekk_move_swim_start, gekk_move_idle, gekk_move_idle2, gekk_move_chant, gekk_move_walk, gekk_move_run, gekk_move_run_start, gekk_move_spit, gekk_move_attack1, gekk_move_attack2, gekk_move_leapatk, gekk_move_leapatk2, gekk_move_attack, gekk_move_pain, gekk_move_pain1, gekk_move_pain2, gekk_move_death1, gekk_move_death3, gekk_move_death4, gekk_move_wdeath, gekk_move_jump_up, gekk_move_jump_down });

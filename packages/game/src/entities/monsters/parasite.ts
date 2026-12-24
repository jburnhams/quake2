/**
 * The parasite, ported whole from the rerelease m_parasite.cpp: stand and fidget, walk and run,
 * the proboscis (a tip fired at the enemy with PredictAim and a segment drawn back to the mouth,
 * which sticks to what it hits and drains health, or sticks to a wall and makes the parasite pull
 * itself free), jumps, pain and death. Every move, frame function and random draw is the C's, in
 * the C's order.
 */
import { CONTENTS_DEADMONSTER, MASK_PROJECTILE, MASK_SHOT, MASK_SOLID, RenderFx, type CollisionPlane, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { BlockedJumpResult, PredictAim, blocked_checkjump, blocked_checkplat, monster_jump_finished } from '../../ai/rogue.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, fadd, flength, fnormalized, fscale, fsub, fvectoangles, vectoangles321 } from '../../fvec.js';
import { DeadFlag, Entity, EntityFlags, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import {
  GIB_HEAD,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_AllowSpawn,
  M_CheckClearShot,
  M_CheckGib,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  brandom,
  monster_dead,
  monster_footstep, gibOrganic321 } from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const f = Math.fround;

/** m_parasite.h: the frames this file names. */
const FRAME = {
  break01: 0, break19: 18, break31: 30, break32: 31, death101: 32, death107: 38, drain01: 39, drain03: 41, drain04: 42, drain05: 43, drain06: 44,
  drain12: 50, drain13: 51, drain14: 52, drain18: 56, pain101: 57, pain105: 61, pain111: 67, run01: 68, run02: 69, run03: 70,
  run09: 76, stand01: 83, stand17: 99, stand18: 100, stand21: 103, stand22: 104, stand27: 109, stand28: 110, stand35: 117,
  jump01: 118, jump08: 125,
} as const;

const MODEL_SCALE = 1;

const g_athena_parasite_miss_chance = f(0.1);
const g_athena_parasite_proboscis_speed = 1250;
const g_athena_parasite_proboscis_retract_modifier = 2;

const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;

const SPAWNFLAG_PARASITE_NOJUMPING = 8;

const sound = {
  pain1: 'parasite/parpain1.wav',
  pain2: 'parasite/parpain2.wav',
  die: 'parasite/pardeth1.wav',
  launch: 'parasite/paratck1.wav',
  impact: 'parasite/paratck2.wav',
  suck: 'parasite/paratck3.wav',
  reelin: 'parasite/paratck4.wav',
  sight: 'parasite/parsght1.wav',
  tap: 'parasite/paridle1.wav',
  scratch: 'parasite/paridle2.wav',
  search: 'parasite/parsrch1.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = ((self: Entity, dist: number, sys: EntitySystem) => void) | null;

const fr = (ai: Ai, dist = 0, think?: Think | null, lerp_frame?: number): MonsterFrame =>
  ({ ai, dist, think: think ?? null, ...(lerp_frame !== undefined ? { lerp_frame } : {}) }) as MonsterFrame;
const zeros = (n: number) => new Array<number>(n).fill(0);
const ofDists = (ai: Ai, dists: number[], thinks: Record<number, Think> = {}) => dists.map((d, i) => fr(ai, d, thinks[i] ?? null));
const move = (firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`parasite move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
};

const frameTime = (sys: EntitySystem) => f(sys.frameTimeSeconds || 0.025);

function parasite_launch(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.launch, 1, ATTN_NORM, 0);
}

function parasite_reel_in(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.reelin, 1, ATTN_NORM, 0);
}

function parasite_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.sight, 1, ATTN_NORM, 0);
}

function parasite_tap(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.tap, f(0.75), f(2.75), 0);
}

function parasite_scratch(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.scratch, f(0.75), f(2.75), 0);
}

//
// stand and fidget
//

const parasite_move_start_fidget = move(FRAME.stand18, FRAME.stand21, ofDists(ai_stand, zeros(4)), (s, sys) => parasite_do_fidget(s, sys));
const parasite_move_fidget = move(FRAME.stand22, FRAME.stand27, ofDists(ai_stand, zeros(6), { 0: parasite_scratch, 3: parasite_scratch }), (s, sys) =>
  parasite_refidget(s, sys),
);
const parasite_move_end_fidget = move(FRAME.stand28, FRAME.stand35, ofDists(ai_stand, zeros(8), { 0: parasite_scratch }), (s, sys) => parasite_stand(s, sys));

function parasite_do_fidget(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, parasite_move_fidget, sys);
}

function parasite_refidget(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() <= f(0.8)) M_SetAnimation(self, parasite_move_fidget, sys);
  else M_SetAnimation(self, parasite_move_end_fidget, sys);
}

function parasite_idle(self: Entity, sys: EntitySystem): void {
  if (self.enemy) return;
  M_SetAnimation(self, parasite_move_start_fidget, sys);
}

const parasite_move_stand = move(
  FRAME.stand01,
  FRAME.stand17,
  ofDists(ai_stand, zeros(17), { 2: parasite_tap, 4: parasite_tap, 8: parasite_tap, 10: parasite_tap, 14: parasite_tap, 16: parasite_tap }),
  (s, sys) => parasite_stand(s, sys),
);

function parasite_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, parasite_move_stand, sys);
}

//
// run and walk
//

const footsteps = { 2: monster_footstep, 3: monster_footstep, 5: monster_footstep, 6: monster_footstep };
const parasite_move_run = move(FRAME.run03, FRAME.run09, ofDists(ai_run, [30, 30, 22, 19, 24, 28, 25], footsteps), null);
const parasite_move_start_run = move(FRAME.run01, FRAME.run02, ofDists(ai_run, [0, 30]), (s, sys) => parasite_run(s, sys));

function parasite_start_run(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, parasite_move_stand, sys);
  else M_SetAnimation(self, parasite_move_start_run, sys);
}

function parasite_run(self: Entity, sys: EntitySystem): void {
  if (self.proboscus && self.proboscus.style !== 2) proboscis_retract(self.proboscus, sys);
  if (self.monsterinfo.aiflags & AIFlags.StandGround) M_SetAnimation(self, parasite_move_stand, sys);
  else M_SetAnimation(self, parasite_move_run, sys);
}

const parasite_move_walk = move(FRAME.run03, FRAME.run09, ofDists(ai_walk, [30, 30, 22, 19, 24, 28, 25], footsteps), (s, sys) => parasite_walk(s, sys));
const parasite_move_start_walk = move(FRAME.run01, FRAME.run02, ofDists(ai_walk, [0, 30], { 1: (s, sys) => parasite_walk(s, sys) }), null);

function parasite_start_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, parasite_move_start_walk, sys);
}

function parasite_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, parasite_move_walk, sys);
}

//
// the proboscis
//

/** proboscis_reset: hard reset on the proboscis, like we never existed. */
function proboscis_reset(self: Entity, sys: EntitySystem): void {
  if (self.owner) self.owner.proboscus = null;
  if (self.proboscus) sys.free(self.proboscus);
  sys.free(self);
}

function parasite_break_wait(self: Entity, sys: EntitySystem): void {
  // prob exploded?
  if (self.proboscus && self.proboscus.style !== 3) self.monsterinfo.nextframe = FRAME.break19;
  else if (brandom(sys)) {
    // don't get hurt
    parasite_reel_in(self, sys);
    self.monsterinfo.nextframe = FRAME.break31;
  }
}

function proboscis_retract(self: Entity, sys: EntitySystem): void {
  const owner = self.owner!;
  // start retract animation
  if (owner.monsterinfo.current_move === parasite_move_fire_proboscis) owner.monsterinfo.nextframe = FRAME.drain12;
  // mark as retracting
  self.movetype = MoveType.None;
  self.solid = Solid.Not;
  // come back real hard
  if (self.style !== 2) self.speed = f(self.speed * g_athena_parasite_proboscis_retract_modifier);
  self.style = 2;
  sys.linkentity(self);
}

function parasite_break_retract(self: Entity, sys: EntitySystem): void {
  if (self.proboscus) proboscis_retract(self.proboscus, sys);
}

function parasite_break_sound(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < 0.5) sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.pain2, 1, ATTN_NORM, 0);
  self.pain_debounce_time = sys.timeSeconds + 3;
}

function parasite_charge_proboscis(self: Entity, dist: number, sys: EntitySystem): void {
  if (self.frame >= FRAME.break01 && self.frame <= FRAME.break32) ai_move(self, dist, sys);
  else ai_charge(self, dist, sys);
  if (self.proboscus?.proboscus) proboscis_segment_draw(self.proboscus.proboscus, sys);
}

function parasite_break_noise(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.search, 1, ATTN_NORM, 0);
}

const parasite_move_break = move(
  FRAME.break01,
  FRAME.break32,
  ofDists(parasite_charge_proboscis, [0, -3, 1, 2, -3, 1, 1, 3, 0, -18, 3, 9, 6, 0, -18, 0, 8, 9, 0, -18, 0, 0, 0, 0, 0, 0, 0, 4, 11, -2, -5, 1], {
    1: parasite_break_noise,
    8: parasite_break_noise,
    16: parasite_break_retract,
    18: parasite_break_wait,
    19: parasite_break_sound,
  }),
  (s, sys) => parasite_start_run(s, sys),
);

/** What proboscis_touch reads of its trace. */
interface ProboscisHit {
  startsolid: boolean;
  endpos: Vec3;
  plane: CollisionPlane | null;
}

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

function proboscis_touch(self: Entity, other: Entity | null, tr: ProboscisHit, sys: EntitySystem): void {
  const owner = self.owner!;
  // owner isn't trying to probe any more, don't touch anything
  if (owner.monsterinfo.current_move !== parasite_move_fire_proboscis) return;

  const normal = tr.plane?.normal ?? ZERO;
  let p: Vec3;
  // hit what we want to succ
  if (other && (other.svflags & ServerFlags.Player || other === owner.enemy)) {
    if (tr.startsolid) p = { ...tr.endpos };
    else p = fsub(tr.endpos, fscale(fnormalized(fsub(self.origin, tr.endpos)), 12));

    owner.monsterinfo.nextframe = FRAME.drain06;
    self.movetype = MoveType.None;
    self.solid = Solid.Not;
    self.style = 1;
    // stick to this guy
    self.move_origin = fsub(p, other.origin);
    self.enemy = other;
    self.alpha = f(0.35);
    sys.sound(self, CHAN_WEAPON, sound.suck, 1, ATTN_NORM, 0);
  } else {
    p = fadd(tr.endpos, normal);
    // hit monster, don't suck but do small damage and retract immediately
    if (other && other.svflags & (ServerFlags.Monster | ServerFlags.DeadMonster)) proboscis_retract(self, sys);
    else {
      // hit wall; stick to it and do break animation
      owner.monsterinfo.current_move = parasite_move_break;
      self.movetype = MoveType.None;
      self.solid = Solid.Not;
      self.style = 1;
      owner.angles = { ...owner.angles, y: self.angles.y };
    }
  }

  if (other?.takedamage) {
    T_Damage(other as unknown as Damageable, self as unknown as Damageable, owner as unknown as Damageable, normal, tr.endpos, normal, 5, 0,
      DamageFlags.NONE, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  }

  sys.positionedSound(tr.endpos, owner, CHAN_AUTO, sound.impact, 1, ATTN_NORM, 0);

  self.origin = p;
  self.nextthink = sys.timeSeconds + frameTime(sys); // start doing stuff on next frame
  sys.linkentity(self);
}

/** from break01 */
const parasite_break_offsets: Vec3[] = [
  [7.0, 0, 7.0], [6.3, 14.5, 4.0], [8.5, 0, 5.6], [5.0, -15.25, 4.0], [9.5, -1.8, 5.9], [6.2, 14, 4.0], [12.25, 7.5, 1.4],
  [13.8, 0, -2.4], [13.8, 0, -4.0], [0.1, 0, -0.7], [5.0, 0, 3.7], [11, 0, 4], [13.5, 0, -4.0], [13.5, 0, -4.0], [0.2, 0, -0.7],
  [3.9, 0, 3.6], [8.5, 0, 5.0], [14.0, 0, -4], [14.0, 0, -4], [0.1, 0, -0.5],
].map(([x, y, z]) => ({ x: f(x!), y: f(y!), z: f(z!) }));

/** from drain01 */
const parasite_drain_offsets: Vec3[] = [
  [-1.7, 0, 1.2], [-2.2, 0, -0.6], [7.7, 0, 7.2], [7.2, 0, 5.7], [6.2, 0, 7.8], [4.7, 0, 6.7], [5.0, 0, 9.0], [5.0, 0, 7.0],
  [5.0, 0, 10.5], [4.5, 0, 9.7], [1.5, 0, 12.0], [2.9, 0, 11.0], [2.1, 0, 7.6],
].map(([x, y, z]) => ({ x: f(x!), y: f(y!), z: f(z!) }));

function parasite_get_proboscis_start(self: Entity, sys?: EntitySystem): Vec3 {
  const { forward, right } = fAngleVectors(self.angles);
  let offset: Vec3;
  if (self.frame >= FRAME.break01 && self.frame < FRAME.break01 + parasite_break_offsets.length) offset = parasite_break_offsets[self.frame - FRAME.break01]!;
  else if (self.frame >= FRAME.drain01 && self.frame < FRAME.drain01 + parasite_drain_offsets.length) offset = parasite_drain_offsets[self.frame - FRAME.drain01]!;
  else offset = { x: 8, y: 0, z: 6 };
  return M_ProjectFlashSource(self, offset, forward, right, sys);
}

function proboscis_think(self: Entity, sys: EntitySystem): void {
  const ft = frameTime(sys);
  self.nextthink = sys.timeSeconds + frameTime(sys); // start doing stuff on next frame
  const owner = self.owner!;

  if (self.style === 2) {
    // retracting; keep pulling until we hit the parasite
    const start = parasite_get_proboscis_start(owner, sys);
    const delta = fsub(self.origin, start);
    const dist = flength(delta);
    const dir = dist ? fscale(delta, f(1 / dist)) : delta;

    if (dist <= f(f(self.speed * 2) * ft)) {
      // reached target; free self on next frame, let parasite know
      self.style = 3;
      self.think = proboscis_reset;
      self.origin = start;
      sys.linkentity(self);
      return;
    }

    // pull us in
    self.origin = fsub(self.origin, fscale(dir, f(self.speed * ft)));
    sys.linkentity(self);
  } else if (self.style === 1) {
    // stuck on target; do damage, suck health and check if target goes away
    const enemy = self.enemy;
    if (!enemy) {
      // stuck in wall
    } else if (!enemy.inUse || enemy.health <= 0 || !enemy.takedamage) {
      // target gone, retract early
      proboscis_retract(self, sys);
    } else {
      // update our position
      self.origin = fadd(enemy.origin, self.move_origin);
      const start = parasite_get_proboscis_start(owner, sys);
      self.angles = fvectoangles(fnormalized(fsub(self.origin, start)));

      // see if we got cut by the world
      const tr = sys.trace(start, null, null, self.origin, null, MASK_SOLID);
      if (tr.fraction !== 1) {
        // blocked, so retract
        proboscis_retract(self, sys);
        self.origin = { ...self.old_origin };
      } else if (self.timestamp <= sys.timeSeconds) {
        // succ & drain
        const normal = tr.plane?.normal ?? ZERO;
        T_Damage(enemy as unknown as Damageable, self as unknown as Damageable, owner as unknown as Damageable, normal, tr.endpos, normal, 2, 0,
          DamageFlags.NONE, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
        owner.health = Math.min(owner.max_health, owner.health + 2);
        owner.monsterinfo.setskin?.(owner);
        self.timestamp = Math.round((sys.timeSeconds + 0.1) * 1000) / 1000;
      }
      sys.linkentity(self);
    }
  } else if (self.style === 0) {
    // flying: owner gone away?
    const enemy = owner.enemy;
    if (!enemy || !enemy.inUse || enemy.health <= 0) {
      proboscis_retract(self, sys);
      return;
    }

    // if we're well behind our target and missed by 2x velocity, be smart enough to pull in automatically
    const toDelta = fsub(self.origin, enemy.origin);
    const distToTarget = flength(toDelta);
    const toTarget = distToTarget ? fscale(toDelta, f(1 / distToTarget)) : toDelta;
    if (distToTarget > f(f(self.speed * 2) / 15)) {
      const fromOwner = fnormalized(fsub(self.origin, owner.origin));
      const dot = f(f(f(toTarget.x * fromOwner.x) + f(toTarget.y * fromOwner.y)) + f(toTarget.z * fromOwner.z));
      if (dot > 0) {
        proboscis_retract(self, sys);
        return;
      }
    }
  }
}

/** proboscis_segment_draw: the segment runs from the parasite's mouth to 8 units short of the tip. */
function proboscis_segment_draw(self: Entity, sys: EntitySystem): void {
  const tip = self.owner!;
  const start = parasite_get_proboscis_start(tip.owner!, sys);
  self.origin = start;
  self.old_origin = fsub(tip.origin, fscale(fnormalized(fsub(tip.origin, start)), 8));
  sys.linkentity(self);
}

function fire_proboscis(self: Entity, start: Vec3, dir: Vec3, speed: number, sys: EntitySystem): void {
  const tip = sys.spawn();
  tip.angles = fvectoangles(dir);
  tip.modelindex = sys.modelIndex('models/monsters/parasite/tip/tris.md2');
  tip.movetype = MoveType.FlyMissile;
  tip.owner = self;
  self.proboscus = tip;
  tip.clipmask = MASK_PROJECTILE & ~CONTENTS_DEADMONSTER;
  tip.origin = { ...start };
  tip.old_origin = { ...start };
  tip.speed = speed;
  tip.velocity = fscale(dir, speed);
  tip.solid = Solid.BoundingBox;
  tip.takedamage = true;
  tip.flags |= EntityFlags.NoDamageEffects | EntityFlags.NoKnockback;
  tip.die = fire_proboscis_die(sys);
  // the physics has moved the tip to the trace's end when it touches something
  tip.touch = fire_proboscis_touch(sys);
  tip.think = proboscis_think;
  tip.nextthink = sys.timeSeconds + frameTime(sys); // start doing stuff on next frame
  tip.svflags |= ServerFlags.Projectile;

  const segment = sys.spawn();
  segment.modelindex = sys.modelIndex('models/monsters/parasite/segment/tris.md2');
  segment.renderfx = RenderFx.Beam;
  segment.postthink = proboscis_segment_draw;

  tip.proboscus = segment;
  segment.owner = tip;

  const tr = sys.trace(tip.origin, null, null, fadd(tip.origin, fscale(tip.velocity, frameTime(sys))), self, tip.clipmask);
  if (tr.startsolid) {
    proboscis_touch(tip, tr.ent, { startsolid: true, endpos: { ...start }, plane: { normal: fscale(dir, -1), dist: 0, type: 0, signbits: 0 } }, sys);
  } else if (tr.fraction < 1) {
    proboscis_touch(tip, tr.ent, { startsolid: false, endpos: tr.endpos, plane: tr.plane }, sys);
  }

  segment.origin = { ...start };
  segment.old_origin = fadd(tip.origin, fscale(fnormalized(fsub(tip.origin, start)), 8));

  sys.linkentity(tip);
  sys.linkentity(segment);
}

function parasite_fire_proboscis(self: Entity, sys: EntitySystem): void {
  if (self.proboscus && self.proboscus.style !== 2) proboscis_reset(self.proboscus, sys);
  const start = parasite_get_proboscis_start(self, sys);
  const { aimdir } = PredictAim(sys, self, self.enemy!, start, g_athena_parasite_proboscis_speed, false, f(sys.rng.crandomOpen() * g_athena_parasite_miss_chance));
  fire_proboscis(self, start, aimdir, g_athena_parasite_proboscis_speed, sys);
}

function parasite_proboscis_wait(self: Entity): void {
  // loop frames while we wait
  if (self.frame === FRAME.drain04) self.monsterinfo.nextframe = FRAME.drain05;
  else self.monsterinfo.nextframe = FRAME.drain04;
}

function parasite_proboscis_pull_wait(self: Entity, sys: EntitySystem): void {
  // prob exploded?
  if (!self.proboscus || self.proboscus.style === 3) {
    self.monsterinfo.nextframe = FRAME.drain14;
    return;
  }
  // being pulled in, so wait until we get destroyed
  if (self.frame === FRAME.drain12) self.monsterinfo.nextframe = FRAME.drain13;
  else self.monsterinfo.nextframe = FRAME.drain12;
  if (self.proboscus.style !== 2) proboscis_retract(self.proboscus, sys);
}

const parasite_move_fire_proboscis: MonsterMove = move(
  FRAME.drain01,
  FRAME.drain18,
  ofDists(parasite_charge_proboscis, [0, 0, 15, 0, 0, 0, 0, -2, -2, -3, -2, 0, -1, 0, -2, -2, -3, 0], {
    0: parasite_launch,
    2: parasite_fire_proboscis, // Target hits
    3: parasite_proboscis_wait, // drain
    4: parasite_proboscis_wait, // drain
    11: parasite_proboscis_pull_wait, // drain
    12: parasite_proboscis_pull_wait, // drain
    13: parasite_reel_in, // let go
  }),
  (s, sys) => parasite_start_run(s, sys),
);

/** 3.21 m_parasite.c parasite_drain_attack_ok: <= 256u and |pitch| <= 30 deg. */
function parasite_drain_attack_ok321(start: Vec3, end: Vec3): boolean {
  const dir = fsub(start, end);
  if (flength(dir) > 256) return false;
  const angles = vectoangles321(dir);
  let pitch = angles.x;
  if (pitch < -180) pitch += 360;
  return Math.abs(pitch) <= 30;
}

/** 3.21 m_parasite.c parasite_drain_attack: direct hitscan drain without proboscis entity. */
function parasite_drain_attack321(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, { x: 24, y: 0, z: 6 }, forward, right, sys);
  const end = { ...enemy.origin };
  if (!parasite_drain_attack_ok321(start, end)) {
    end.z = enemy.origin.z + enemy.maxs.z - 8;
    if (!parasite_drain_attack_ok321(start, end)) {
      end.z = enemy.origin.z + enemy.mins.z + 8;
      if (!parasite_drain_attack_ok321(start, end)) return;
    }
  }
  // 3.21 m_parasite.c:337 intentionally resets `end` back to `enemy->s.origin` before tracing.
  const targetOrigin = { ...enemy.origin };
  const tr = sys.trace(start, null, null, targetOrigin, self, MASK_SHOT);
  if (tr.ent !== enemy) return;

  let damage: number;
  if (self.frame === FRAME.drain03) {
    damage = 5;
    sys.sound(enemy, CHAN_AUTO, sound.impact, 1, ATTN_NORM, 0);
  } else {
    if (self.frame === FRAME.drain04) sys.sound(self, CHAN_WEAPON, sound.suck, 1, ATTN_NORM, 0);
    damage = 2;
  }
  const dir = fsub(start, targetOrigin);
  T_Damage(
    enemy as unknown as Damageable,
    self as unknown as Damageable,
    self as unknown as Damageable,
    dir,
    targetOrigin,
    { x: 0, y: 0, z: 0 },
    damage,
    0,
    DamageFlags.NO_KNOCKBACK,
    DamageMod.UNKNOWN,
    sys.timeSeconds,
    sys.multicast.bind(sys),
    { hooks: sys.scriptHooks, sys },
  );
}

const parasite_move_drain_321 = move(
  FRAME.drain01,
  FRAME.drain18,
  ofDists(ai_charge, [0, 0, 15, 0, 0, 0, 0, -2, -2, -3, -2, 0, -1, 0, -2, -2, -3, 0], {
    0: parasite_launch,
    2: parasite_drain_attack321,
    3: parasite_drain_attack321,
    4: parasite_drain_attack321,
    5: parasite_drain_attack321,
    6: parasite_drain_attack321,
    7: parasite_drain_attack321,
    8: parasite_drain_attack321,
    9: parasite_drain_attack321,
    10: parasite_drain_attack321,
    11: parasite_drain_attack321,
    12: parasite_drain_attack321,
    13: parasite_reel_in,
  }),
  (s, sys) => parasite_start_run(s, sys),
);

function parasite_attack(self: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') {
    M_SetAnimation(self, parasite_move_drain_321, sys);
    return;
  }
  if (!M_CheckClearShot(self, parasite_drain_offsets[0]!, sys)) return;
  if (self.proboscus && self.proboscus.style !== 2) proboscis_retract(self.proboscus, sys);
  M_SetAnimation(self, parasite_move_fire_proboscis, sys);
}

//
// ROGUE: jumps
//

function parasite_jump_down(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, 100));
  self.velocity = fadd(self.velocity, fscale(up, 300));
}

function parasite_jump_up(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(self.velocity, fscale(forward, 200));
  self.velocity = fadd(self.velocity, fscale(up, 450));
}

function parasite_jump_wait_land(self: Entity, sys: EntitySystem): void {
  if (self.groundentity === null) {
    self.monsterinfo.nextframe = self.frame;
    if (monster_jump_finished(sys, self)) self.monsterinfo.nextframe = self.frame + 1;
  } else {
    self.monsterinfo.nextframe = self.frame + 1;
  }
}

const parasite_move_jump_up = move(FRAME.jump01, FRAME.jump08, ofDists(ai_move, [-8, -8, -8, -8, 0, 0, 0, 0], { 3: parasite_jump_up, 6: parasite_jump_wait_land }), (s, sys) =>
  parasite_run(s, sys),
);
const parasite_move_jump_down = move(FRAME.jump01, FRAME.jump08, ofDists(ai_move, zeros(8), { 3: parasite_jump_down, 6: parasite_jump_wait_land }), (s, sys) =>
  parasite_run(s, sys),
);

function parasite_jump(self: Entity, result: BlockedJumpResult, sys: EntitySystem): void {
  if (!self.enemy) return;
  if (result === BlockedJumpResult.JUMP_JUMP_UP) M_SetAnimation(self, parasite_move_jump_up, sys);
  else M_SetAnimation(self, parasite_move_jump_down, sys);
}

function parasite_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  const result = blocked_checkjump(sys, self, dist);
  if (result !== BlockedJumpResult.NO_JUMP) {
    if (result !== BlockedJumpResult.JUMP_TURN) parasite_jump(self, result, sys);
    return true;
  }
  if (blocked_checkplat(sys, self, dist)) return true;
  return false;
}

//
// death
//

function parasite_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: -8 };
  monster_dead(self, sys);
}

function parasite_shrink(self: Entity, sys: EntitySystem): void {
  // a rerelease addition: 3.21 corpses keep their box until the death move ends
  if (sys.ruleset === 'v321') return;
  self.maxs = { ...self.maxs, z: 0 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const parasite_move_death = move(
  FRAME.death101,
  FRAME.death107,
  [fr(ai_move, 0, null, FRAME.stand01), fr(ai_move), fr(ai_move), fr(ai_move, 0, parasite_shrink), fr(ai_move, 0, monster_footstep), fr(ai_move), fr(ai_move)],
  parasite_dead,
);

function parasite_die(self: Entity, _inflictor: Entity | null, _attacker: Entity | null, damage: number, _point: Vec3, mod: DamageMod, sys: EntitySystem): void {
  if (self.proboscus && self.proboscus.style !== 2) proboscis_reset(self.proboscus, sys);

  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    if (sys.ruleset === 'v321') {
      gibOrganic321(self, damage, sys);
      return;
    }
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    self.skin = Math.trunc(self.skin / 2);
    ThrowGibs(self, damage, [
      { count: 1, name: 'models/objects/gibs/bone/tris.md2' },
      { count: 3, name: 'models/objects/gibs/sm_meat/tris.md2' },
      { name: 'models/monsters/parasite/gibs/chest.md2', type: GIB_SKINNED },
      { count: 2, name: 'models/monsters/parasite/gibs/bleg.md2', type: GIB_SKINNED | GIB_UPRIGHT },
      { count: 2, name: 'models/monsters/parasite/gibs/fleg.md2', type: GIB_SKINNED | GIB_UPRIGHT },
      { name: 'models/monsters/parasite/gibs/head.md2', type: GIB_SKINNED | GIB_HEAD },
    ], sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_VOICE, sound.die, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  M_SetAnimation(self, parasite_move_death, sys);
}

//
// pain
//

const parasite_move_pain1 = move(
  FRAME.pain101,
  FRAME.pain111,
  [
    fr(ai_move, 0, null, FRAME.stand01),
    fr(ai_move),
    fr(ai_move, 0, (s) => {
      s.monsterinfo.nextframe = FRAME.pain105;
    }),
    fr(ai_move, 0, monster_footstep),
    fr(ai_move),
    fr(ai_move),
    fr(ai_move, 6, monster_footstep),
    fr(ai_move, 16),
    fr(ai_move, -6, monster_footstep),
    fr(ai_move, -7),
    fr(ai_move),
  ],
  (s, sys) => parasite_start_run(s, sys),
);

const parasite_move_pain1_321 = move(
  FRAME.pain101,
  FRAME.pain111,
  ofDists(ai_move, [0, 0, 0, 0, 0, 0, 6, 16, -6, -7, 0]),
  (s, sys) => parasite_start_run(s, sys),
);

function parasite_pain(self: Entity, _other: Entity | null, _kick: number, _damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;
  if (self.proboscus && self.proboscus.style !== 2) proboscis_retract(self.proboscus, sys);
  self.pain_debounce_time = sys.timeSeconds + 3;
  if (sys.ruleset === 'v321') {
    // 3.21 m_parasite.c:285: skill 3 returns before sound RNG; pain1 plays all 11 frames without skipping pain104.
    if (sys.skill === 3) return;
    if (sys.rng.frandom() < 0.5) sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);
    else sys.sound(self, CHAN_VOICE, sound.pain2, 1, ATTN_NORM, 0);
    M_SetAnimation(self, parasite_move_pain1_321, sys);
    return;
  }
  if (sys.rng.frandom() < 0.5) sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);
  else sys.sound(self, CHAN_VOICE, sound.pain2, 1, ATTN_NORM, 0);
  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare
  M_SetAnimation(self, parasite_move_pain1, sys);
}

function parasite_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

/** QUAKED monster_parasite (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight NoJumping */
export function SP_monster_parasite(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  for (const s of Object.values(sound)) sys.soundIndex(s);

  sys.modelIndex('models/monsters/parasite/tip/tris.md2');
  sys.modelIndex('models/monsters/parasite/segment/tris.md2');
  self.modelindex = sys.modelIndex('models/monsters/parasite/tris.md2');
  sys.modelIndex('models/monsters/parasite/gibs/head.md2');
  sys.modelIndex('models/monsters/parasite/gibs/chest.md2');
  sys.modelIndex('models/monsters/parasite/gibs/bleg.md2');
  sys.modelIndex('models/monsters/parasite/gibs/fleg.md2');

  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: 24 };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;

  self.health = Math.trunc(175 * context.health_multiplier);
  self.gib_health = -50;
  self.mass = 250;

  self.pain = SP_monster_parasite_pain(sys);
  self.die = SP_monster_parasite_die(sys);

  self.monsterinfo.stand = parasite_stand;
  self.monsterinfo.walk = parasite_start_walk;
  self.monsterinfo.run = parasite_start_run;
  self.monsterinfo.attack = parasite_attack;
  self.monsterinfo.sight = SP_monster_parasite_sight(sys);
  self.monsterinfo.idle = parasite_idle;
  self.monsterinfo.blocked = SP_monster_parasite_blocked(sys);
  self.monsterinfo.setskin = parasite_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, parasite_move_stand, sys);
  self.monsterinfo.scale = MODEL_SCALE;
  if (sys.ruleset !== 'v321') self.yaw_speed = 30;
  self.monsterinfo.can_jump = !(self.spawnflags & SPAWNFLAG_PARASITE_NOJUMPING);
  self.monsterinfo.drop_height = 256;
  self.monsterinfo.jump_height = 68;

  walkmonster_start(self, sys);
}

export function registerParasiteSpawns(registry: SpawnRegistry): void {
  registry.register('monster_parasite', SP_monster_parasite);
}

// Callbacks entities hold, named so a save can restore them.
const fire_proboscis_die = bound('entities/monsters/parasite:fire_proboscis_die', (sys: EntitySystem): NonNullable<Entity['die']> => (e, _inflictor, _attacker, _damage, _point, mod) => {
    if (mod === DamageMod.CRUSH) proboscis_reset(e, sys);
  });
const fire_proboscis_touch = bound('entities/monsters/parasite:fire_proboscis_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other, plane, _surf, _touching, trace) =>
    proboscis_touch(e, other, { startsolid: trace?.startsolid ?? false, endpos: { ...(trace?.endpos ?? e.origin) }, plane: plane ?? null }, sys));
const SP_monster_parasite_pain = bound('entities/monsters/parasite:SP_monster_parasite_pain', (sys: EntitySystem): PainCallback => (s, other, kick, damage, mod) => parasite_pain(s, other, kick, damage, mod, sys));
const SP_monster_parasite_die = bound('entities/monsters/parasite:SP_monster_parasite_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, attacker, damage, point, mod) => parasite_die(s, inflictor, attacker, damage, point, mod, sys));
const SP_monster_parasite_sight = bound('entities/monsters/parasite:SP_monster_parasite_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => parasite_sight(s, sys));
const SP_monster_parasite_blocked = bound('entities/monsters/parasite:SP_monster_parasite_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => parasite_blocked(s, dist, sys));

saveables('entities/monsters/parasite', { parasite_launch, parasite_reel_in, parasite_tap, parasite_scratch, parasite_idle, parasite_stand, parasite_start_run, parasite_start_walk, proboscis_reset, parasite_break_wait, parasite_break_retract, parasite_break_sound, parasite_charge_proboscis, parasite_break_noise, proboscis_think, proboscis_segment_draw, parasite_fire_proboscis, parasite_proboscis_wait, parasite_proboscis_pull_wait, parasite_drain_attack321, parasite_attack, parasite_jump_down, parasite_jump_up, parasite_jump_wait_land, parasite_dead, parasite_shrink, parasite_setskin, SP_monster_parasite, parasite_move_start_fidget, parasite_move_fidget, parasite_move_end_fidget, parasite_move_stand, parasite_move_run, parasite_move_start_run, parasite_move_walk, parasite_move_start_walk, parasite_move_break, parasite_move_fire_proboscis, parasite_move_drain_321, parasite_move_jump_up, parasite_move_jump_down, parasite_move_death, parasite_move_pain1, parasite_move_pain1_321 });

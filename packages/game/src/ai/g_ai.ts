/**
 * The rerelease g_ai.cpp: how a monster notices players (sight, other monsters, sounds), decides
 * to attack, and chases. Ported function by function. Left out: Rogue hint paths (no hint_path
 * entities are handled yet). A monster that loses sight follows the player trail (player/trail.ts).
 *
 * ai_run and ai_walk's temporary goal is G_Spawn'd and freed in the same call, as in the C: the
 * slot it takes and frees decides where the next projectile lands in the edict list.
 */
import { chanceOf, factor, sensesOf } from './traits.js';
import { monstersToAlert, noteClue, smellNear, smellTrail, type Scent } from './smart.js';
import { saveableState } from '../save/saveable.js';
import { distanceBetweenBoxes, fAngleVectors, fadd, flength, fscale } from '../fvec.js';
import { PlayerTrail_Pick } from '../player/trail.js';
import {
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WINDOW,
  MASK_OPAQUE,
  MASK_PLAYERSOLID,
  MASK_SOLID,
  CONTENTS_SOLID,
  angleVectors,
  closestPointToBox,
  dotVec3,
  normalizeVec3,
  projectSourceVec3,
  type Vec3,
} from '@quake2ts/shared';
import { Entity, ServerFlags, Solid } from '../entities/entity.js';
import { EntityFlags } from '../entities/enums.js';
import type { EntitySystem } from '../entities/system.js';
import { G_PickTarget, roundMs } from '../entities/utils.js';
import { AIFlags, AttackState, ID_AI_SENSES, RANGE_MELEE, RANGE_MID, RANGE_NEAR, SPAWNFLAG_MONSTER_AMBUSH, type AiSenses } from './constants.js';
import { FacingIdeal, M_ChangeYaw, M_MoveToGoal, M_walkmove, SV_CloseEnough, vectoyaw } from './m_move.js';
import { saveables } from '../save/saveable.js';

const MAX_SIDESTEP = 8;
const HOLD_FOREVER = Number.MAX_SAFE_INTEGER;
/** HACKFLAG_ATTACK_PLAYER (rtest) */
const HACKFLAG_ATTACK_PLAYER = 1;
/** Classic Quake II v3.21 g_ai.c range() thresholds (rerelease constants.ts uses 20 / 440). */
const V321_RANGE_MELEE = 80;
const V321_RANGE_NEAR = 500;
const V321_RANGE_MID = 1000;

// The C keeps these as globals that ai_checkattack sets and ai_run reads.
let enemy_vis = false;
let enemy_infront = false;
let enemy_yaw = 0;

/**
 * A process's globals start at zero in the C. A second game in one process (a map change in the
 * page, the fuzzer's next case) must start from zero too, or its first monster reads the last one's.
 */
export function resetAiStatics(): void {
  enemy_vis = false;
  enemy_infront = false;
  enemy_yaw = 0;
}

saveableState({
  name: 'aiStatics',
  get: () => ({ enemy_vis, enemy_infront, enemy_yaw }),
  set: (_sys, value) => {
    ({ enemy_vis, enemy_infront, enemy_yaw } = (value as ReturnType<typeof lastCheckAttack> | undefined) ?? { enemy_vis: false, enemy_infront: false, enemy_yaw: 0 });
  },
});

/** For tests: what the last ai_checkattack found. */
export function lastCheckAttack() {
  return { enemy_vis, enemy_infront, enemy_yaw };
}

/** G_ProjectSource (q_vec3.h) in float32: point + forward * d.x + right * d.y + {0, 0, d.z}. */
function G_ProjectSourceF(point: Vec3, d: Vec3, forward: Vec3, right: Vec3): Vec3 {
  const fr = Math.fround;
  return {
    x: fr(fr(point.x + fr(forward.x * d.x)) + fr(right.x * d.y)),
    y: fr(fr(point.y + fr(forward.y * d.x)) + fr(right.y * d.y)),
    z: fr(fr(fr(point.z + fr(forward.z * d.x)) + fr(right.z * d.y)) + d.z),
  };
}

// vec3_t operator-: each component rounded to float32 (the C subtracts floats; double would keep extra bits that move atan2)
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: Math.fround(a.x - b.x), y: Math.fround(a.y - b.y), z: Math.fround(a.z - b.z) });
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const len = (a: Vec3) => Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
const copy = (a: Vec3): Vec3 => ({ x: a.x, y: a.y, z: a.z });

function boxesIntersect(amin: Vec3, amax: Vec3, bmin: Vec3, bmax: Vec3): boolean {
  return amin.x <= bmax.x && amax.x >= bmin.x && amin.y <= bmax.y && amax.y >= bmin.y && amin.z <= bmax.z && amax.z >= bmin.z;
}

/** random_time(min, max), in seconds: a whole number of milliseconds, as gtime_t is. */
const randomTime = (sys: EntitySystem, min: number, max: number) => sys.rng.randomTimeRange(Math.round(min * 1000), Math.round(max * 1000)) / 1000;

/** active_players(): the in-use client entities. */
function activePlayers(sys: EntitySystem): Entity[] {
  const players: Entity[] = [];
  const maxClients = sys.maxClients;
  if (maxClients > 0) {
    // Client entities always occupy reserved slots 1..maxClients; avoid scanning all map edicts.
    for (let i = 1; i <= maxClients; i++) {
      const e = sys.getByIndex(i);
      if (e && e.inUse && !e.freePending && e.client && (e.svflags & ServerFlags.Player)) {
        players.push(e);
      }
    }
    return players;
  }
  sys.forEachEntity((e) => {
    if (e.inUse && e.client && e.svflags & ServerFlags.Player) players.push(e);
  });
  return players;
}

/** `time >= level.time - FRAME_TIME_S`, in milliseconds as the C's gtime_t is, so float sums match. */
const withinLastFrame = (time: number | undefined, sys: EntitySystem) =>
  time !== undefined && Math.round(time * 1000) >= Math.round((sys.timeSeconds - (sys.frameTimeSeconds || 0.025)) * 1000);

const isDead = (p: Entity) => p.health <= 0 || !!p.deadflag || !p.solid;

/** Sets the five fields every "I can see my enemy" path in the C sets together. */
function recordSighting(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy!;
  self.monsterinfo.last_sighting = copy(enemy.origin);
  if (sys.ruleset !== 'v321') self.monsterinfo.saved_goal = copy(enemy.origin);
  self.monsterinfo.trail_time = sys.timeSeconds;
  self.monsterinfo.blind_fire_target = fadd(enemy.origin, fscale(enemy.velocity, Math.fround(-0.1)));
  self.monsterinfo.blind_fire_delay = 0;
}

function clearLostSight(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.LostSight) {
    self.monsterinfo.aiflags &= ~AIFlags.LostSight;
    if ((self.monsterinfo.move_block_change_time ?? 0) < sys.timeSeconds) {
      self.monsterinfo.aiflags &= ~AIFlags.TempMeleeCombat;
    }
  }
}

/** AI_GetSightClient: a random player this monster can see in front of it. */
export function AI_GetSightClient(self: Entity, sys: EntitySystem): Entity | null {
  if ((sys.level as { intermissiontime?: number }).intermissiontime) return null;

  const visiblePlayers: Entity[] = [];
  for (const player of activePlayers(sys)) {
    if (isDead(player)) continue;
    if (player.flags & (EntityFlags.NoTarget | EntityFlags.Disguised)) continue;

    // if we're touching them, allow to pass through
    if (!boxesIntersect(self.absmin, self.absmax, player.absmin, player.absmax)) {
      if (sys.ruleset === 'v321') {
        // 3.21 g_ai.c:499 FindTarget: players with light_level <= 5 are too dark to be seen.
        if ((player.light_level ?? 0) <= 5) continue;
        // 3.21 g_ai.c FindTarget: RANGE_MELEE (<80) alerts from any angle; RANGE_NEAR (<500)
        // alerts from any angle when show_hostile >= level.time; otherwise requires infront (dot > 0.3).
        const dist = len(sub(player.origin, self.origin));
        const melee = dist < V321_RANGE_MELEE;
        const hostileNear = dist < V321_RANGE_NEAR && player.show_hostile >= sys.timeSeconds;
        if ((!melee && !hostileNear && !infront(self, player, sensesOf(self, sys))) || !visible(self, player, sys)) {
          continue;
        }
      } else if ((!(self.monsterinfo.aiflags & AIFlags.ThirdEye) && !infront(self, player, sensesOf(self, sys))) || !visible(self, player, sys)) {
        continue;
      }
    }
    visiblePlayers.push(player);
  }

  if (!visiblePlayers.length) return null;
  if (sys.ruleset === 'v321' && visiblePlayers.length === 1) return visiblePlayers[0]!;
  return visiblePlayers[sys.rng.irandom(visiblePlayers.length)];
}

/** PickCoopTarget: in coop, a random player `self` can see; otherwise null. */
export function PickCoopTarget(self: Entity, sys: EntitySystem): Entity | null {
  if (!sys.coop) return null;
  const targets = activePlayers(sys).filter((player) => visible(self, player, sys));
  return targets.length ? targets[sys.rng.irandom(targets.length)]! : null;
}

/** Whom a freshly spawned helper goes after in coop: a player it sees, preferably not its maker's enemy. */
export function coopSpawnTarget(spawned: Entity, enemy: Entity | null, sys: EntitySystem): Entity | null {
  let target = PickCoopTarget(spawned, sys);
  if (!target) return enemy;
  if (target === enemy) target = PickCoopTarget(spawned, sys) ?? enemy;
  return target;
}

/** ai_move: move the distance at the current facing. */
export function ai_move(self: Entity, dist: number, sys: EntitySystem): void {
  M_walkmove(self, self.angles.y, dist, sys);
}

/** ai_stand: standing around and looking for players. */
export function ai_stand(self: Entity, dist: number, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  if (dist || mi.aiflags & AIFlags.AlternateFly) M_walkmove(self, self.angles.y, dist, sys);

  if (mi.aiflags & AIFlags.StandGround) {
    if (sys.ruleset === 'v321') {
      // 3.21 g_ai.c:113-130: includes player_noise enemies, checks exact angles.y !== ideal_yaw
      // for AI_TEMP_STAND_GROUND, and runs M_ChangeYaw + ai_checkattack only.
      if (self.enemy) {
        self.ideal_yaw = vectoyaw(sub(self.enemy.origin, self.origin), true);
        if (self.angles.y !== self.ideal_yaw && mi.aiflags & AIFlags.TempStandGround) {
          mi.aiflags &= ~(AIFlags.StandGround | AIFlags.TempStandGround);
          mi.run?.(self, sys);
        }
        M_ChangeYaw(self, sys);
        ai_checkattack(self, 0, sys);
      } else {
        FindTarget(self, sys);
      }
      return;
    }
    // [Paril-KEX] check if we've been pushed out of our point_combat
    if (!(mi.aiflags & AIFlags.TempStandGround) && self.movetarget?.classname === 'point_combat') {
      if (!boxesIntersect(self.absmin, self.absmax, self.movetarget.absmin, self.movetarget.absmax)) {
        mi.aiflags &= ~AIFlags.StandGround;
        mi.aiflags |= AIFlags.CombatPoint;
        self.goalentity = self.movetarget;
        mi.run?.(self, sys);
        return;
      }
    }

    if (self.enemy && self.enemy.classname !== 'player_noise') {
      self.ideal_yaw = vectoyaw(sub(self.enemy.origin, self.origin), false);
      if (!FacingIdeal(self, sys) && mi.aiflags & AIFlags.TempStandGround) {
        mi.aiflags &= ~(AIFlags.StandGround | AIFlags.TempStandGround);
        mi.run?.(self, sys);
      }
      if (!(mi.aiflags & AIFlags.ManualSteering)) M_ChangeYaw(self, sys);
      // find out if we're going to be shooting
      const retval = ai_checkattack(self, 0, sys);
      // record sightings of player
      if (self.enemy && self.enemy.inUse) {
        if (visible(self, self.enemy, sys)) {
          mi.aiflags &= ~AIFlags.LostSight;
          recordSighting(self, sys);
        } else {
          if (FindTarget(self, sys)) return;
          mi.aiflags |= AIFlags.LostSight;
        }
        // Paril: fixes rare cases of a stand ground monster being stuck aiming at a sound
        // target that they can still see
        if (mi.aiflags & AIFlags.SoundTarget && !retval) {
          if (FindTarget(self, sys)) return;
        }
      } else if (!retval) {
        // check retval to make sure we're not blindfiring
        FindTarget(self, sys);
        return;
      }
    } else {
      FindTarget(self, sys);
    }
    return;
  }

  // Paril: a monster given an enemy without HuntTarget being called (rerelease only).
  if (sys.ruleset !== 'v321' && self.enemy && !(mi.aiflags & AIFlags.SoundTarget)) {
    HuntTarget(self, sys);
    return;
  }

  if (FindTarget(self, sys)) return;

  const now = sys.timeSeconds;
  if (now > mi.pausetime) {
    mi.walk?.(self, sys);
    return;
  }

  if (!(self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH) && mi.idle && now > (mi.idle_time ?? 0)) {
    if (mi.idle_time) {
      mi.idle(self, sys);
      mi.idle_time = roundMs(now + randomTime(sys, 15, 30));
    } else {
      mi.idle_time = roundMs(now + randomTime(sys, 0, 15));
    }
  }
}

/** ai_walk: the monster is walking its beat. */
export function ai_walk(self: Entity, dist: number, sys: EntitySystem): void {
  let tempGoal: Entity | null = null;
  // 3.21 g_ai.c ai_walk makes no temporary goal: with none, the good guy just steps ahead
  if (sys.ruleset !== 'v321' && !self.goalentity && self.monsterinfo.aiflags & AIFlags.GoodGuy) {
    const { forward } = angleVectors(self.angles);
    tempGoal = tempGoalAt(add(self.origin, scale(forward, 64)), sys);
    self.goalentity = tempGoal;
  }

  M_MoveToGoal(self, dist, sys);

  if (tempGoal) {
    sys.free(tempGoal);
    self.goalentity = null;
  }

  // check for noticing a player
  if (FindTarget(self, sys)) return;

  const mi = self.monsterinfo;
  const now = sys.timeSeconds;
  if (mi.search && now > (mi.idle_time ?? 0)) {
    if (mi.idle_time) {
      mi.search(self, sys);
      mi.idle_time = roundMs(now + randomTime(sys, 15, 30));
    } else {
      mi.idle_time = roundMs(now + randomTime(sys, 0, 15));
    }
  }
}

/** ai_charge: turns towards the enemy and advances. A distance of 0 replaces ai_face. */
export function ai_charge(self: Entity, dist: number, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  // 3.21 ai_charge has no inuse check: a freed enemy sits at the world origin and the monster turns to it
  if (!self.enemy || (!self.enemy.inUse && sys.ruleset !== 'v321')) return;

  if (visible(self, self.enemy, sys)) {
    mi.blind_fire_target = fadd(self.enemy.origin, fscale(self.enemy.velocity, Math.fround(-0.1)));
  }

  if (!(mi.aiflags & AIFlags.ManualSteering)) {
    self.ideal_yaw = vectoyaw(sub(self.enemy.origin, self.origin), sys.ruleset === 'v321');
  }
  M_ChangeYaw(self, sys);

  if (dist || mi.aiflags & AIFlags.AlternateFly) {
    if (mi.aiflags & AIFlags.Charging) {
      M_MoveToGoal(self, dist, sys);
      return;
    }
    // circle strafe support
    if (mi.attack_state === AttackState.Sliding) {
      let ofs: number;
      if (self.enemy?.classname === 'tesla_mine') ofs = 0;
      else if (mi.lefty) ofs = 90;
      else ofs = -90;

      dist *= (mi.current_move as { sidestep_scale?: number } | undefined)?.sidestep_scale ?? 0;

      if (M_walkmove(self, self.ideal_yaw + ofs, dist, sys)) return;

      mi.lefty = mi.lefty ? 0 : 1;
      M_walkmove(self, self.ideal_yaw - ofs, dist, sys);
    } else {
      M_walkmove(self, self.angles.y, dist, sys);
    }
  }

  // [Paril-KEX] if our enemy is right next to us, turn faster so we don't get circled (not in 1998 g_ai.c:194)
  if (sys.ruleset !== 'v321' && range_to(self, self.enemy) <= RANGE_MELEE * 2.5) M_ChangeYaw(self, sys);
}

/** ai_turn: don't move, but turn towards ideal_yaw. */
export function ai_turn(self: Entity, dist: number, sys: EntitySystem): void {
  if (dist || self.monsterinfo.aiflags & AIFlags.AlternateFly) M_walkmove(self, self.angles.y, dist, sys);
  if (FindTarget(self, sys)) return;
  if (!(self.monsterinfo.aiflags & AIFlags.ManualSteering)) M_ChangeYaw(self, sys);
}

/** range_to: the distance between the two boxes. */
export function range_to(self: Entity, other: Entity): number {
  return distanceBetweenBoxes(self.absmin, self.absmax, other.absmin, other.absmax);
}

/** visible: a line from eye to eye that nothing opaque blocks, even if not in front. */
export function visible(self: Entity, other: Entity, sys: EntitySystem, throughGlass = true): boolean {
  if (other.flags & EntityFlags.NoVisible) return false;

  // [Paril-KEX] the invisibility powerup
  if (other.client) {
    if (self.hackflags & HACKFLAG_ATTACK_PLAYER) return self.inUse;
    // fix intermission
    if (!other.solid) return false;
    const client = other.client;
    if ((client.invisible_time ?? 0) > sys.timeSeconds) {
      // can't see us at all after this time
      if ((client.invisibility_fade_time ?? 0) <= sys.timeSeconds) return false;
      // otherwise, throw in some randomness
      if (sys.rng.frandom() > (other.alpha ?? 1)) return false;
    }
  }

  const spot1 = { x: self.origin.x, y: self.origin.y, z: self.origin.z + self.viewheight };
  const spot2 = { x: other.origin.x, y: other.origin.y, z: other.origin.z + other.viewheight };
  let mask = MASK_OPAQUE;
  if (!throughGlass) mask |= CONTENTS_WINDOW;

  const tr = sys.trace(spot1, null, null, spot2, self, mask);
  return tr.fraction === 1 || tr.ent === other;
}

/** infront: within the monster's cone of vision (id's cone unless `senses` widens or narrows it). */
export function infront(self: Entity, other: Entity, senses: Readonly<AiSenses> = ID_AI_SENSES): boolean {
  const { forward } = angleVectors(self.angles);
  const dot = dotVec3(normalizeVec3(sub(other.origin, self.origin)), forward);

  // [Paril-KEX] an ambush monster has a narrower cone, unless it already had an enemy.
  if (self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH && !self.monsterinfo.trail_time && !self.enemy) return dot > senses.ambushFrontDot;
  return dot > senses.frontDot;
}

/** HuntTarget */
export function HuntTarget(self: Entity, sys: EntitySystem, animateState = true): void {
  self.goalentity = self.enemy;
  if (animateState) {
    if (self.monsterinfo.aiflags & AIFlags.StandGround) self.monsterinfo.stand?.(self, sys);
    else self.monsterinfo.run?.(self, sys);
  }
  if (self.enemy) self.ideal_yaw = vectoyaw(sub(self.enemy.origin, self.origin), sys.ruleset === 'v321');
  // 3.21 g_ai.c:343: wait 1s before first attack whenever starting a hunt (unless AI_STAND_GROUND).
  if (sys.ruleset === 'v321' && !(self.monsterinfo.aiflags & AIFlags.StandGround)) {
    self.monsterinfo.attack_finished = Math.round((sys.timeSeconds + 1) * 1000) / 1000;
  }
}

/** FoundTarget: tell other monsters, then hunt the enemy or run to the combat point. */
/** Set while a monster is woken by its nose: what it knows is the smell, not where the player is. */
let scented: Scent | null = null;

/** This port's smarter monsters: an idle one wakes to a player's trail, or to one close by. */
function wakeToScent(self: Entity, sys: EntitySystem): boolean {
  if (self.enemy || self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH) return false;
  for (const player of activePlayers(sys)) {
    if (isDead(player) || player.flags & EntityFlags.NoTarget) continue;
    scented = smellTrail(self, player, 0, sys) ?? smellNear(self, player, sys);
    if (!scented) continue;
    self.enemy = player;
    FoundTarget(self, sys);
    scented = null;
    return true;
  }
  return false;
}

/** Set while the called monsters are being woken, so that they do not call further and wake the whole level. */
let calling = false;

function callOthers(self: Entity, enemy: Entity, sys: EntitySystem): void {
  calling = true;
  for (const other of monstersToAlert(self, sys)) {
    other.enemy = enemy;
    FoundTarget(other, sys);
  }
  calling = false;
}

export function FoundTarget(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const mi = self.monsterinfo;
  const now = sys.timeSeconds;

  // let other monsters see this monster for a while
  if (enemy.client) {
    if (enemy.flags & EntityFlags.Disguised) enemy.flags &= ~EntityFlags.Disguised;
    enemy.client.sight_entity = self;
    enemy.client.sight_entity_time = now;
    if (sys.ruleset === 'v321') {
      self.light_level = 128;
    } else {
      enemy.show_hostile = now + 1; // wake up other monsters
    }
  }
  if (sys.ruleset === 'v321') {
    // 1998 g_ai.c:357: sets show_hostile on self (the alerted monster), not on the player.
    self.show_hostile = now + 1;
  }

  // [Paril-KEX] the first time we spot something, a grace period on firing (3.21 uses HuntTarget's AttackFinished(self, 1) instead)
  if (sys.ruleset !== 'v321' && !mi.trail_time) mi.attack_finished = Math.round((now + 0.6) * 1000) / 1000;
  // give easy/medium a little more reaction time
  if (sys.ruleset !== 'v321') {
    mi.attack_finished = Math.round(((mi.attack_finished ?? 0) + (sys.skill === 0 ? 0.4 : sys.skill === 1 ? 0.2 : 0)) * 1000) / 1000;
  }

  // this port's smarter monsters: the first to spot a player calls those nearby
  if (sys.smartMonsters && enemy.client) {
    noteClue(self, scented?.at ?? enemy.origin, sys, scented?.time);
    if (!mi.trail_time && !calling) callOthers(self, enemy, sys);
  }

  mi.last_sighting = copy(enemy.origin);
  if (sys.ruleset !== 'v321') mi.saved_goal = copy(enemy.origin);
  mi.trail_time = now;
  mi.blind_fire_target = fadd(mi.last_sighting, fscale(enemy.velocity, Math.fround(-0.1)));
  mi.blind_fire_delay = 0;
  // [Paril-KEX] for alternate fly, pick a new position immediately
  mi.fly_position_time = 0;

  mi.aiflags &= ~AIFlags.ThirdEye;

  // Paril: heading to a combat point or path corner; don't hunt the new target yet.
  // 1998 g_ai.c:362 has no AI_COMBAT_POINT early return, so once combattarget is cleared
  // a second FoundTarget (e.g. from M_ReactToDamage) falls through to HuntTarget().
  if (sys.ruleset !== 'v321' && mi.aiflags & AIFlags.CombatPoint) return;

  if (!self.combattarget) {
    HuntTarget(self, sys);
    return;
  }

  const target = G_PickTarget(self.combattarget, sys);
  self.goalentity = self.movetarget = target;
  if (!self.movetarget) {
    self.goalentity = self.movetarget = self.enemy;
    HuntTarget(self, sys);
    return;
  }

  // clear out our combattarget, these are a one shot deal
  self.combattarget = undefined;
  mi.aiflags |= AIFlags.CombatPoint;
  if (sys.ruleset === 'v321') {
    // 1998 g_ai.c:383: clear the targetname, that point is ours!
    self.movetarget.targetname = undefined;
  }
  mi.pausetime = 0;
  // run for it
  mi.run?.(self, sys);
}

/** [Paril-KEX] AI_GetMonsterAlertedByPlayers: a monster a player alerted this frame, if we can see it. */
function AI_GetMonsterAlertedByPlayers(self: Entity, sys: EntitySystem): Entity | null {
  for (const player of activePlayers(sys)) {
    if (isDead(player)) continue;
    const client = player.client!;
    if (!client.sight_entity || !withinLastFrame(client.sight_entity_time, sys)) continue;
    if (!visible(self, client.sight_entity, sys)) continue;
    return client.sight_entity;
  }
  return null;
}

/** [Paril-KEX] AI_GetSoundClient: the closest player noise made this frame. */
function AI_GetSoundClient(self: Entity, direct: boolean, sys: EntitySystem): Entity | null {
  let best: Entity | null = null;
  let bestDistance = Number.MAX_VALUE;
  for (const player of activePlayers(sys)) {
    if (isDead(player)) continue;
    const client = player.client!;
    const sound = direct ? client.sound_entity : client.sound2_entity;
    if (!sound) continue;
    if (!withinLastFrame(direct ? client.sound_entity_time : client.sound2_entity_time, sys)) continue;
    const dist = len(sub(self.origin, sound.origin));
    if (!best || dist < bestDistance) {
      bestDistance = dist;
      best = sound;
    }
  }
  return best;
}

/** Monsters woken by a player another monster saw, if close enough; they need not see it. */
function sourceVisible(self: Entity, client: Entity, sys: EntitySystem): boolean {
  if (sys.ruleset === 'v321') {
    // 1998 g_ai.c:491-521 FindTarget: origin-to-origin range, always requires visible().
    const dist = len(sub(self.origin, client.origin));
    if (dist >= V321_RANGE_MID) return false;
    if (!visible(self, client, sys)) return false;
    if (dist < V321_RANGE_MELEE) return true;
    if (dist < V321_RANGE_NEAR) {
      return client.show_hostile >= sys.timeSeconds || infront(self, client, sensesOf(self, sys));
    }
    return infront(self, client, sensesOf(self, sys));
  }
  const r = range_to(self, client);
  const senses = sensesOf(self, sys);
  if (r > senses.sightRange) return false;
  return (
    (r <= senses.alertRange && client.show_hostile >= sys.timeSeconds && !(self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH)) ||
    (visible(self, client, sys) && (r <= RANGE_MELEE || !!(self.monsterinfo.aiflags & AIFlags.ThirdEye) || infront(self, client, senses)))
  );
}

/** G_MonsterSourceVisible */
export const G_MonsterSourceVisible = sourceVisible;

/**
 * FindTarget: self is not attacking anything, so try to find a target. Returns true if an
 * enemy was sighted.
 */
export function FindTarget(self: Entity, sys: EntitySystem): boolean {
  const mi = self.monsterinfo;
  let ignoreSightSound = false;

  if (mi.aiflags & AIFlags.GoodGuy) {
    // FIXME look for monsters?
    return false;
  }

  // if we're going to a combat point, just proceed
  if (mi.aiflags & AIFlags.CombatPoint) return false;

  let heardit = false;
  let client: Entity | null = null;

  if (sys.ruleset === 'v321') {
    // 3.21 g_ai.c FindTarget: strict if / else if precedence:
    // sight_entity (non-ambush) -> sound_entity -> sound2_entity (no enemy, non-ambush) -> sight_client.
    // Crucially, if sound_entity is active this frame, it does NOT fall through to sight_client.
    let activeSight: Entity | null = null;
    let activeSound: Entity | null = null;
    let activeSound2: Entity | null = null;
    for (const p of activePlayers(sys)) {
      const pc = p.client;
      if (!pc) continue;
      if (!activeSight && pc.sight_entity && withinLastFrame(pc.sight_entity_time, sys)) {
        activeSight = pc.sight_entity;
      }
      if (!activeSound && pc.sound_entity && withinLastFrame(pc.sound_entity_time, sys)) {
        activeSound = pc.sound_entity;
      }
      if (!activeSound2 && pc.sound2_entity && withinLastFrame(pc.sound2_entity_time, sys)) {
        activeSound2 = pc.sound2_entity;
      }
    }
    if (activeSight && !(self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH)) {
      client = activeSight;
      if (client.enemy === self.enemy) return false;
    } else if (activeSound) {
      client = activeSound;
      heardit = true;
    } else if (!self.enemy && activeSound2 && !(self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH)) {
      client = activeSound2;
      heardit = true;
    } else {
      const players = activePlayers(sys).filter((p) => !isDead(p) && !(p.flags & EntityFlags.NoTarget));
      if (!players.length) return false;
      const idx = players.length === 1 ? 0 : Math.floor(Math.round(sys.timeSeconds * 1000) / 100) % players.length;
      client = players[idx] ?? null; // matches SP level.sight_client (no light_level/visible/infront filter)
      if (!client) return false;
    }
  } else {
    // Paril: consider the current sight client first if we can see it; this stops them dancing
    // in front of you if you fire every frame.
    if ((client = AI_GetSightClient(self, sys))) {
      if (client === self.enemy) return false;
    }
    // check indirect sources
    if (!client) {
      // monsters that were alerted by players; we can only be alerted if we can see them
      if (!(self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH) && (client = AI_GetMonsterAlertedByPlayers(self, sys))) {
        if (client.enemy === self.enemy || !sourceVisible(self, client, sys)) client = null;
      }

      if (!client) {
        const level = sys.level as { disguise_violation_time?: number; disguise_violator?: Entity | null } | undefined;
        if ((level?.disguise_violation_time ?? 0) > sys.timeSeconds) {
          client = level?.disguise_violator ?? null;
        } else if ((client = AI_GetSoundClient(self, true, sys))) {
          heardit = true;
        } else if (!self.enemy && !(self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH) && (client = AI_GetSoundClient(self, false, sys))) {
          heardit = true;
        }
      }
    }
  }

  if (!client) return sys.smartMonsters && wakeToScent(self, sys); // no clients to get mad at
  if (!client.inUse) return false;

  if (client === self.enemy) {
    // 3.21 g_ai.c:482: immediately returns true without updating ideal_yaw or re-running FoundTarget.
    if (sys.ruleset === 'v321') return true;
    let skipFound = true;
    // [Paril-KEX] going to a sound and hearing a new one: player noises are reused, so it
    // can look like the "same" enemy.
    if (heardit && mi.aiflags & AIFlags.SoundTarget) {
      self.ideal_yaw = vectoyaw(sub(client.origin, self.origin));
      if (!FacingIdeal(self, sys)) skipFound = false;
      else if (!SV_CloseEnough(self, client, 8)) skipFound = false;
      if (!skipFound && mi.aiflags & AIFlags.TempStandGround) {
        mi.aiflags &= ~(AIFlags.StandGround | AIFlags.TempStandGround);
      }
    }
    if (skipFound) return true;
  }

  // ROGUE - hintpath coop fix
  if (mi.aiflags & AIFlags.HintPath && sys.coop) heardit = false;

  if (client.svflags & ServerFlags.Monster) {
    if (!client.enemy) return false;
    if (client.enemy.flags & EntityFlags.NoTarget) return false;
  } else if (heardit) {
    if (client.owner && client.owner.flags & EntityFlags.NoTarget) return false;
  } else if (!client.client) {
    return false;
  }

  if (!heardit) {
    if (sys.ruleset === 'v321' && client.client && (client.light_level ?? 0) <= 5) {
      return false;
    }
    if (!sourceVisible(self, client, sys)) return false;

    self.enemy = client;

    if (self.enemy.classname !== 'player_noise') {
      mi.aiflags &= ~AIFlags.SoundTarget;
      if (!self.enemy.client) {
        self.enemy = self.enemy.enemy;
        if (!self.enemy?.client) {
          self.enemy = null;
          return false;
        }
      }
    }

    const ec = self.enemy.client;
    if (ec && (ec.invisible_time ?? 0) > sys.timeSeconds && (ec.invisibility_fade_time ?? 0) <= sys.timeSeconds) {
      self.enemy = null;
      return false;
    }

    if (sys.ruleset !== 'v321') {
      if (mi.close_sight_tripped) ignoreSightSound = true;
      else mi.close_sight_tripped = true;
    }
  } else {
    if (self.spawnflags & SPAWNFLAG_MONSTER_AMBUSH) {
      if (!visible(self, client, sys)) return false;
    } else if (!sys.inPHS(self.origin, client.origin)) {
      return false;
    }

    const temp = sub(client.origin, self.origin);
    if (len(temp) > sensesOf(self, sys).hearingRange) return false; // too far to hear

    if (!sys.areasConnected(self.origin, client.origin)) return false;

    self.ideal_yaw = vectoyaw(temp, sys.ruleset === 'v321');
    if (!(mi.aiflags & AIFlags.ManualSteering)) M_ChangeYaw(self, sys);

    // hunt the sound for a bit; hopefully find the real player
    mi.aiflags |= AIFlags.SoundTarget;
    self.enemy = client;
  }

  // got one (hint paths are not ported, so always FoundTarget)
  FoundTarget(self, sys);

  if (!(mi.aiflags & AIFlags.SoundTarget) && mi.sight && (sys.ruleset === 'v321' || !ignoreSightSound)) mi.sight(self, self.enemy!);

  return true;
}

/** M_CheckAttack_Base: the shared "do I attack now" roll, split out for the bosses. */
export function M_CheckAttack_Base(
  self: Entity,
  sys: EntitySystem,
  standGroundChance: number,
  meleeChance: number,
  nearChance: number,
  midChance: number,
  farChance: number,
  strafeScalar: number,
): boolean {
  const enemy = self.enemy!;
  const mi = self.monsterinfo;
  const now = sys.timeSeconds;

  if (enemy.flags & EntityFlags.NoVisible) return false;

  if (enemy.health > 0) {
    if (enemy.client && (enemy.client.invisible_time ?? 0) > now) {
      if ((enemy.client.invisibility_fade_time ?? 0) <= now) return false;
    }

    const spot1 = { x: self.origin.x, y: self.origin.y, z: self.origin.z + self.viewheight };
    let tr: { ent: Entity | null; fraction: number; allsolid?: boolean; startsolid?: boolean };
    // see if any entities are in the way of the shot
    if (!enemy.client || enemy.solid) {
      const spot2 = { x: enemy.origin.x, y: enemy.origin.y, z: enemy.origin.z + enemy.viewheight };
      tr = sys.trace(spot1, null, null, spot2, self, MASK_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_SLIME | CONTENTS_LAVA);
    } else {
      tr = { ent: sys.world, fraction: 0 };
    }

    const hitEnt = tr.ent ?? sys.world;
    // do we have a clear shot?
    if (!(self.hackflags & HACKFLAG_ATTACK_PLAYER) && hitEnt !== enemy && !(hitEnt.svflags & ServerFlags.Player)) {
      // ROGUE - go ahead and shoot at info_notnulls if they can.
      if (enemy.solid !== Solid.Not || tr.fraction < 1) {
        // PMM - can't see the target and not blocked by a monster: blind fire if we have
        // seen them once.
        if (!(hitEnt.svflags & ServerFlags.Monster) && !visible(self, enemy, sys) && mi.had_visibility) {
          if (mi.blindfire && (mi.blind_fire_delay ?? 0) <= 20) {
            if (now < (mi.attack_finished ?? 0)) return false;
            if (now < mi.trail_time + (mi.blind_fire_delay ?? 0)) return false; // wait for our time
            // make sure we're not going to shoot a monster
            const bt = sys.trace(spot1, null, null, mi.blind_fire_target ?? enemy.origin, self, CONTENTS_MONSTER);
            if (bt.allsolid || bt.startsolid || (bt.fraction < 1 && bt.ent !== enemy)) return false;
            mi.attack_state = AttackState.Blind;
            return true;
          }
        }
        return false;
      }
    }
  }

  const enemyRange = range_to(self, enemy);

  // melee attack
  if (enemyRange <= RANGE_MELEE) {
    if (mi.melee && (mi.melee_debounce_time ?? 0) <= now) mi.attack_state = AttackState.Melee;
    else mi.attack_state = AttackState.Missile;
    return true;
  }

  // if we were in melee just before this but we're too far away, get out of melee state now
  if (mi.attack_state === AttackState.Melee && (mi.melee_debounce_time ?? 0) > now) mi.attack_state = AttackState.Missile;

  // missile attack
  if (!mi.attack) {
    mi.attack_state = AttackState.Straight;
    return false;
  }

  if (now < (mi.attack_finished ?? 0)) return false;

  let chance: number;
  if (mi.aiflags & AIFlags.StandGround) chance = standGroundChance;
  else if (enemyRange <= RANGE_MELEE) chance = meleeChance;
  else if (enemyRange <= RANGE_NEAR) chance = nearChance;
  else if (enemyRange <= RANGE_MID) chance = midChance;
  else chance = farChance;

  // PGM - go ahead and shoot every time if it's an info_notnull
  if ((!enemy.client && enemy.solid === Solid.Not) || sys.rng.frandom() < chance) {
    mi.attack_state = AttackState.Missile;
    mi.attack_finished = now;
    return true;
  }

  // ROGUE - flyers strafe more
  if (self.flags & EntityFlags.Fly) {
    if ((mi.strafe_check_time ?? 0) <= now) {
      let strafeChance = self.classname === 'monster_daedalus' ? 0.8 : 0.6;
      if (enemy.classname === 'tesla_mine') strafeChance = 0;
      else strafeChance *= strafeScalar;

      if (strafeChance) {
        let newState = AttackState.Straight;
        if (sys.rng.frandom() < strafeChance) newState = AttackState.Sliding;
        if (newState !== mi.attack_state) {
          mi.strafe_check_time = roundMs(now + randomTime(sys, 1, 3));
          mi.attack_state = newState;
        }
      }
    }
  } else if (!(mi.aiflags & AIFlags.Pathing)) {
    // [Paril-KEX] no strafing for walkers
    mi.attack_state = AttackState.Straight;
  }

  return false;
}

/** 3.21 g_ai.c M_CheckAttack: origin-to-origin range bands, skill scaling, and 2*random() cooldown. */
function M_CheckAttack321(self: Entity, sys: EntitySystem): boolean {
  const enemy = self.enemy;
  if (!enemy) return false;
  const mi = self.monsterinfo;
  const now = sys.timeSeconds;

  if (enemy.health > 0) {
    const spot1 = { x: self.origin.x, y: self.origin.y, z: self.origin.z + self.viewheight };
    const spot2 = { x: enemy.origin.x, y: enemy.origin.y, z: enemy.origin.z + enemy.viewheight };
    const tr = sys.trace(spot1, null, null, spot2, self, CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_SLIME | CONTENTS_LAVA | CONTENTS_WINDOW);
    if (tr.ent !== enemy) return false;
  }

  const dist = len(sub(self.origin, enemy.origin));
  const isMelee = dist < V321_RANGE_MELEE;
  const isNear = !isMelee && dist < V321_RANGE_NEAR;
  const isMid = !isMelee && !isNear && dist < V321_RANGE_MID;

  if (isMelee) {
    if (sys.skill === 0 && (sys.rng.irandomUint32() & 3) !== 0) return false;
    mi.attack_state = mi.melee ? AttackState.Melee : AttackState.Missile;
    return true;
  }

  if (!mi.attack) return false;
  if (now < (mi.attack_finished ?? 0)) return false;
  if (!isNear && !isMid) return false; // RANGE_FAR

  let chance: number;
  if (mi.aiflags & AIFlags.StandGround) chance = 0.4;
  else if (isNear) chance = 0.1;
  else chance = 0.02;

  if (sys.skill === 0) chance *= 0.5;
  else if (sys.skill >= 2) chance *= 2;

  if (sys.rng.frandom() < chance) {
    mi.attack_state = AttackState.Missile;
    mi.attack_finished = now + 2 * sys.rng.frandom();
    return true;
  }

  if (self.flags & EntityFlags.Fly) {
    mi.attack_state = sys.rng.frandom() < 0.3 ? AttackState.Sliding : AttackState.Straight;
  }
  return false;
}

/** M_CheckAttack */
export function M_CheckAttack(self: Entity, sys: EntitySystem): boolean {
  if (sys.ruleset === 'v321') return M_CheckAttack321(self, sys);
  return M_CheckAttack_Base(self, sys, 0.7, 0.4, 0.25, 0.06, 0, 1.0);
}

/**
 * Monster skills on top of id's decision to attack: reload holds the next shot back, aggression
 * takes or passes up a chance, evasion weaves while there is a clear line.
 */
function skilled(self: Entity, sys: EntitySystem, attacks: boolean): boolean {
  const mi = self.monsterinfo;
  const t = mi.traits;
  if (!t || !self.enemy) return attacks;
  const now = sys.timeSeconds;
  const roll = chanceOf(self.index, Math.round(now * 10));
  const shooting = mi.attack_state === AttackState.Missile || mi.attack_state === AttackState.Blind;
  if (attacks && shooting) {
    if (now < (mi.next_attack ?? 0) || (t.aggression < 5 && roll > factor(t.aggression, 0.3, 1))) {
      mi.attack_state = AttackState.Straight;
      return false;
    }
    mi.next_attack = now + Math.max(0, 5 - t.reload) * 0.6;
    return true;
  }
  if (attacks || !mi.attack || self.flags & EntityFlags.Fly || !visible(self, self.enemy, sys)) return attacks;
  if (t.aggression > 5 && now >= (mi.next_attack ?? 0) && now >= (mi.attack_finished ?? 0) && roll < (t.aggression - 5) * 0.05) {
    mi.attack_state = AttackState.Missile;
    mi.attack_finished = now;
    mi.next_attack = now + Math.max(0, 5 - t.reload) * 0.6;
    return true;
  }
  if (t.evasion > 5 && chanceOf(self.index, Math.round(now)) < (t.evasion - 5) * 0.12) {
    mi.attack_state = AttackState.Sliding;
    mi.lefty = chanceOf(self.index + 1, Math.round(now)) < 0.5 ? 1 : 0;
  }
  return attacks;
}

/** ai_run_melee: turn and close until within an angle to launch a melee attack. */
export function ai_run_melee(self: Entity, sys: EntitySystem): void {
  self.ideal_yaw = enemy_yaw;
  if (!(self.monsterinfo.aiflags & AIFlags.ManualSteering)) M_ChangeYaw(self, sys);
  if (FacingIdeal(self, sys)) {
    self.monsterinfo.melee?.(self, sys);
    self.monsterinfo.attack_state = AttackState.Straight;
  }
}

/** ai_run_missile: turn in place until within an angle to launch a missile attack. */
export function ai_run_missile(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  self.ideal_yaw = enemy_yaw;
  if (!(mi.aiflags & AIFlags.ManualSteering)) M_ChangeYaw(self, sys);
  if (FacingIdeal(self, sys)) {
    if (mi.attack) {
      mi.attack(self, sys);
      if (sys.ruleset !== 'v321') {
        // level times are whole milliseconds, or `now < attack_finished` flips on a rounding error
        mi.attack_finished = roundMs(sys.timeSeconds + randomTime(sys, 1, 2));
      }
    }
    if (mi.attack_state === AttackState.Missile || mi.attack_state === AttackState.Blind) mi.attack_state = AttackState.Straight;
  }
}

/** monster_done_dodge */
function monster_done_dodge(self: Entity): void {
  self.monsterinfo.aiflags &= ~AIFlags.Dodging;
  if (self.monsterinfo.attack_state === AttackState.Sliding) self.monsterinfo.attack_state = AttackState.Straight;
}

/** ai_run_slide: strafe sideways, staying at about the same range. */
export function ai_run_slide(self: Entity, distance: number, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  self.ideal_yaw = enemy_yaw;
  const ofs = mi.lefty ? 90 : -90;

  if (!(mi.aiflags & AIFlags.ManualSteering)) M_ChangeYaw(self, sys);

  if (sys.ruleset === 'v321') {
    // 3.21 g_ai.c:743-760: no distance clamp and no resetting attack_state = Straight on failure.
    if (M_walkmove(self, self.ideal_yaw + ofs, distance, sys)) return;
    mi.lefty = mi.lefty ? 0 : 1;
    M_walkmove(self, self.ideal_yaw - ofs, distance, sys);
    return;
  }

  // PMM - clamp maximum sideways move for non flyers to make them look less jerky
  // gi.frame_time_ms is a uint32, so 25 / 10 is 2 and the cap is 4, not 3.2
  if (!(self.flags & EntityFlags.Fly)) distance = Math.min(distance, MAX_SIDESTEP / Math.trunc(Math.round((sys.frameTimeSeconds || 0.025) * 1000) / 10));
  if (M_walkmove(self, self.ideal_yaw + ofs, distance, sys)) return;
  // PMM - if we're dodging, give up on it and go straight
  if (mi.aiflags & AIFlags.Dodging) {
    monster_done_dodge(self);
    mi.attack_state = AttackState.Straight;
    return;
  }

  mi.lefty = mi.lefty ? 0 : 1;
  if (M_walkmove(self, self.ideal_yaw - ofs, distance, sys)) return;
  if (mi.aiflags & AIFlags.Dodging) monster_done_dodge(self);

  // the move failed, so signal the caller (ai_run) to try going straight
  mi.attack_state = AttackState.Straight;
}

/** ai_checkattack: decides if we're going to attack or do something else. */
export function ai_checkattack(self: Entity, _dist: number, sys: EntitySystem): boolean {
  const mi = self.monsterinfo;
  const now = sys.timeSeconds;

  if (sys.ruleset !== 'v321' && mi.aiflags & AIFlags.TempStandGround) mi.aiflags &= ~(AIFlags.StandGround | AIFlags.TempStandGround);

  // this causes monsters to run blindly to the combat point w/o firing
  if (self.goalentity) {
    if (mi.aiflags & AIFlags.CombatPoint) {
      if (sys.ruleset === 'v321') return false;
      if (self.enemy && range_to(self, self.enemy) > 100) return false;
    }

    if (mi.aiflags & AIFlags.SoundTarget && self.enemy) {
      // 3.21 subtracts two floats (g_ai.c): 7.8 - 2.8 is exactly 5 there, a hair over in double
      const heard = now - self.enemy.teleport_time;
      if ((sys.ruleset === 'v321' ? Math.fround(heard) : heard) > 5) {
        if (self.goalentity === self.enemy) self.goalentity = self.movetarget ?? null;
        mi.aiflags &= ~AIFlags.SoundTarget;
        if (sys.ruleset === 'v321' && mi.aiflags & AIFlags.TempStandGround) {
          mi.aiflags &= ~(AIFlags.StandGround | AIFlags.TempStandGround);
        }
      } else {
        if (sys.ruleset === 'v321') self.show_hostile = now + 1;
        else self.enemy.show_hostile = now + 1;
        return false;
      }
    }
  }

  enemy_vis = false;

  // see if the enemy is dead
  let hesDeadJim = false;
  if (!self.enemy || !self.enemy.inUse) {
    hesDeadJim = true;
  } else if (mi.forget_enemy) {
    mi.forget_enemy = false;
    hesDeadJim = true;
  } else if (mi.aiflags & AIFlags.Medic) {
    if (!self.enemy.inUse || self.enemy.health > 0) hesDeadJim = true;
  } else {
    // 3.21 g_ai.c: a brutal monster keeps at its enemy until it is down to -80; the rerelease never lets go
    if (mi.aiflags & AIFlags.Brutal) {
      if (sys.ruleset === 'v321' && self.enemy.health <= -80) hesDeadJim = true;
    } else if (self.enemy.health <= 0) hesDeadJim = true;
    // [Paril-KEX] if our enemy was invisible, lose sight now
    const ec = self.enemy.client;
    if (ec && (ec.invisible_time ?? 0) > now && (ec.invisibility_fade_time ?? 0) <= now && mi.aiflags & AIFlags.PursueNext) {
      hesDeadJim = true;
    }
  }

  if (hesDeadJim && !(self.hackflags & HACKFLAG_ATTACK_PLAYER)) {
    // 3.21 g_ai.c drops AI_MEDIC only for a patient that lives again, not for one that is gone
    if (sys.ruleset !== 'v321' || self.enemy?.inUse) mi.aiflags &= ~AIFlags.Medic;
    self.enemy = self.goalentity = null;
    mi.close_sight_tripped = false;
    if (self.oldenemy && self.oldenemy.health > 0) {
      self.enemy = self.oldenemy;
      self.oldenemy = null;
      HuntTarget(self, sys);
    } else if (mi.last_player_enemy && mi.last_player_enemy.health > 0) {
      // ROGUE - multiple teslas make monsters lose track of the player.
      self.enemy = mi.last_player_enemy;
      self.oldenemy = null;
      mi.last_player_enemy = null;
      HuntTarget(self, sys);
    } else {
      if (self.movetarget && (sys.ruleset === 'v321' || !(mi.aiflags & AIFlags.StandGround))) {
        self.goalentity = self.movetarget;
        mi.walk?.(self, sys);
      } else {
        // the pausetime stops the stand code reverting to walking with no target
        mi.pausetime = HOLD_FOREVER;
        mi.stand?.(self, sys);
        if (sys.ruleset !== 'v321' && mi.aiflags & AIFlags.TempStandGround) mi.aiflags &= ~(AIFlags.StandGround | AIFlags.TempStandGround);
      }
      return true;
    }
  }

  const enemy = self.enemy!;

  if (sys.ruleset === 'v321') {
    // 3.21 g_ai.c:863-904: set self->show_hostile, check attack_state before checkattack,
    // return false immediately if !enemy_vis, and call checkattack directly.
    self.show_hostile = now + 1;
    enemy_vis = visible(self, enemy, sys);
    if (enemy_vis) {
      mi.search_time = now + 5;
      mi.last_sighting = copy(enemy.origin);
    }
    enemy_infront = infront(self, enemy, sensesOf(self, sys));
    enemy_yaw = vectoyaw(sub(enemy.origin, self.origin), true);
    if (mi.attack_state === AttackState.Missile) {
      ai_run_missile(self, sys);
      return true;
    }
    if (mi.attack_state === AttackState.Melee) {
      ai_run_melee(self, sys);
      return true;
    }
    if (!enemy_vis) return false;
    return skilled(self, sys, (mi.checkattack ?? M_CheckAttack)(self, sys));
  }

  // check knowledge of enemy
  enemy_vis = visible(self, enemy, sys);
  if (enemy_vis) {
    mi.had_visibility = true;
    enemy.show_hostile = now + 1; // wake up other monsters
    mi.search_time = now + 5;
    clearLostSight(self, sys);
    recordSighting(self, sys);
  }

  enemy_infront = infront(self, enemy, sensesOf(self, sys));
  enemy_yaw = vectoyaw(sub(enemy.origin, self.origin), false);

  // PMM - the monster's checkattack runs before run_missile/melee, so they can attack while
  // strafing or in ai_run
  let retval = false;
  if ((mi.checkattack_time ?? 0) <= now) {
    mi.checkattack_time = Math.round((now + 0.1) * 1000) / 1000;
    retval = skilled(self, sys, (mi.checkattack ?? M_CheckAttack)(self, sys));
  }

  if (retval || (mi.attack_state ?? 0) >= AttackState.Missile) {
    if (mi.attack_state === AttackState.Missile) {
      ai_run_missile(self, sys);
      return true;
    }
    if (mi.attack_state === AttackState.Melee) {
      ai_run_melee(self, sys);
      return true;
    }
    // PMM -- added so monsters can shoot blind
    if (mi.attack_state === AttackState.Blind) {
      ai_run_missile(self, sys);
      return true;
    }
    // if enemy is not currently visible, we will never attack
    if (!enemy_vis) return false;
  }

  return retval;
}

/** G_Spawn for a temporary goal at `origin` (see the file comment). */
function tempGoalAt(origin: Vec3, sys: EntitySystem): Entity {
  const goal = sys.spawn();
  goal.origin = copy(origin);
  goal.absmin = copy(origin);
  goal.absmax = copy(origin);
  return goal;
}

/** ai_run: the monster has an enemy it is trying to kill. */
export function ai_run(self: Entity, dist: number, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  const now = sys.timeSeconds;
  let alreadyMoved = false;

  // if we're going to a combat point, just proceed
  if (mi.aiflags & AIFlags.CombatPoint) {
    if (sys.ruleset === 'v321') {
      // 1998 g_ai.c:928-932: does not call ai_checkattack or the rerelease hold-combat tether check.
      M_MoveToGoal(self, dist, sys);
      return;
    }
    ai_checkattack(self, dist, sys);
    M_MoveToGoal(self, dist, sys);

    if (self.movetarget) {
      // nb: this is done from the centroid and not viewheight on purpose
      const centre = scale(add(self.absmax, self.absmin), 0.5);
      const tr = sys.trace(centre, { x: -2, y: -2, z: -2 }, { x: 2, y: 2, z: 2 }, self.movetarget.origin, self, CONTENTS_SOLID);

      // [Paril-KEX] stand ground and knocked too far from our path_corner, or can't see it.
      const away = len(sub(closestPointToBox(self.movetarget.origin, self.absmin, self.absmax), self.movetarget.origin));
      if (mi.reached_hold_combat && (away > 160 || (tr.fraction < 1 && (tr.plane?.normal.z ?? 0) <= 0.7))) {
        mi.aiflags &= ~AIFlags.CombatPoint;
        self.movetarget = null;
        self.target = undefined;
        self.goalentity = self.enemy;
      } else {
        return;
      }
    } else {
      return;
    }
  }

  // PMM
  if (sys.ruleset !== 'v321' && mi.aiflags & AIFlags.Ducked && mi.unduck) mi.unduck(self);

  if (mi.aiflags & AIFlags.SoundTarget) {
    if (sys.ruleset === 'v321') {
      // 3.21 g_ai.c:934-948: stops when < 64u from sound target; otherwise moves toward it
      // and if FindTarget succeeds, falls through to ai_checkattack + M_MoveToGoal (no alreadyMoved).
      if (!self.enemy || len(sub(self.origin, self.enemy.origin)) < 64) {
        mi.aiflags |= AIFlags.StandGround | AIFlags.TempStandGround;
        mi.stand?.(self, sys);
        return;
      }
      M_MoveToGoal(self, dist, sys);
      if (!self.inUse) return;
      if (!FindTarget(self, sys)) return;
    } else {
      const touchingNoise = !!self.enemy && SV_CloseEnough(self, self.enemy, dist * (1 / ((sys.frameTimeSeconds || 0.025) * 10)));

      if (!self.enemy || (touchingNoise && FacingIdeal(self, sys))) {
        mi.aiflags |= AIFlags.StandGround | AIFlags.TempStandGround;
        self.angles = { ...self.angles, y: self.ideal_yaw };
        mi.stand?.(self, sys);
        mi.close_sight_tripped = false;
        return;
      }

      // if we're close to the goal, just turn
      if (touchingNoise) M_ChangeYaw(self, sys);
      else M_MoveToGoal(self, dist, sys);

      alreadyMoved = true;
      if (!self.inUse) return;

      if (!FindTarget(self, sys)) return;
    }
  }

  // PMM -- ai_checkattack up here so the monsters can attack while strafing or charging
  const retval = ai_checkattack(self, dist, sys);

  if (sys.ruleset === 'v321') {
    // 3.21 g_ai.c:949-958: return on attack or slide without PMM !enemy_vis reset.
    if (retval) return;
    if (mi.attack_state === AttackState.Sliding) {
      ai_run_slide(self, dist, sys);
      return;
    }
  }

  // PMM - don't strafe if we can't see our enemy
  if (!enemy_vis && mi.attack_state === AttackState.Sliding) mi.attack_state = AttackState.Straight;
  // unless we're dodging (dodging out of view looks smart)
  if (mi.aiflags & AIFlags.Dodging) mi.attack_state = AttackState.Sliding;

  if (mi.attack_state === AttackState.Sliding) {
    if (!alreadyMoved) ai_run_slide(self, dist, sys);
    // a successful slide that keeps us sliding is our move for this frame
    if (!retval && mi.attack_state === AttackState.Sliding) return;
  } else if (mi.aiflags & AIFlags.Charging) {
    self.ideal_yaw = enemy_yaw;
    if (!(mi.aiflags & AIFlags.ManualSteering)) M_ChangeYaw(self, sys);
  }

  if (retval) {
    if (sys.ruleset === 'v321') return;
    if ((dist || mi.aiflags & AIFlags.AlternateFly) && !alreadyMoved && mi.attack_state === AttackState.Straight && !(mi.aiflags & AIFlags.StandGround)) {
      M_MoveToGoal(self, dist, sys);
    }
    if (self.enemy && self.enemy.inUse && enemy_vis) {
      clearLostSight(self, sys);
      recordSighting(self, sys);
    }
    return;
  }

  if (self.enemy && self.enemy.inUse && enemy_vis) {
    if (!alreadyMoved) M_MoveToGoal(self, dist, sys);
    if (!self.inUse) return;

    clearLostSight(self, sys);
    recordSighting(self, sys);

    // [Paril-KEX] if our enemy is right next to us, turn faster so we don't get circled (not in 1998 g_ai.c:966)
    if (sys.ruleset !== 'v321' && range_to(self, self.enemy) <= RANGE_MELEE * 2.5) M_ChangeYaw(self, sys);
    return;
  }

  // (hint paths: monsterlost_checkhint is not ported)

  // coop will change to another enemy if visible
  if (sys.coop) FindTarget(self, sys);

  if (mi.search_time && now > mi.search_time + 20) {
    if (!alreadyMoved) M_MoveToGoal(self, dist, sys);
    mi.search_time = 0;
    return;
  }

  const save = self.goalentity;
  const tempgoal = sys.spawn();
  self.goalentity = tempgoal;

  let newEnemy = false;

  if (!(mi.aiflags & AIFlags.LostSight)) {
    // just lost sight of the player, decide where to go first
    mi.aiflags |= AIFlags.LostSight | AIFlags.PursuitLastSeen;
    mi.aiflags &= ~(AIFlags.PursueNext | AIFlags.PursueTemp);
    newEnemy = true;
    // immediately try paths
    mi.path_blocked_counter = 0;
    mi.path_wait_time = 0;
  }

  if (mi.aiflags & AIFlags.PursueNext) {
    mi.aiflags &= ~AIFlags.PursueNext;

    // give ourself more time since we got this far
    mi.search_time = now + 5;

    let marker: Entity | null = null;
    if (mi.aiflags & AIFlags.PursueTemp) {
      mi.aiflags &= ~AIFlags.PursueTemp;
      marker = null;
      mi.last_sighting = copy(mi.saved_goal ?? mi.last_sighting);
      newEnemy = true;
    } else if (mi.aiflags & AIFlags.PursuitLastSeen) {
      mi.aiflags &= ~AIFlags.PursuitLastSeen;
      marker = PlayerTrail_Pick(self, false, sys);
    } else {
      marker = PlayerTrail_Pick(self, true, sys);
    }

    if (marker) {
      mi.last_sighting = copy(marker.origin);
      mi.trail_time = marker.timestamp;
      self.ideal_yaw = marker.angles.y;
      self.angles = { ...self.angles, y: marker.angles.y };
      newEnemy = true;
    }
  }

  if (sys.ruleset === 'v321') {
    const d1 = len(sub(self.origin, mi.last_sighting));
    if (d1 <= dist) {
      mi.aiflags |= AIFlags.PursueNext;
      dist = d1;
    }
  } else if (
    !(mi.aiflags & AIFlags.Pathing) &&
    boxesIntersect(mi.last_sighting, mi.last_sighting, add(self.origin, self.mins), add(self.origin, self.maxs))
  ) {
    mi.aiflags |= AIFlags.PursueNext;
    dist = Math.min(dist, len(sub(self.origin, mi.last_sighting)));
    // [Paril-KEX] helps them navigate corners when two next pursuits are close together
    mi.random_change_time = Math.round((now + 0.1) * 1000) / 1000;
  }

  tempgoal.origin = copy(mi.last_sighting);
  // 3.21's G_Spawn-created temp goal writes only s.origin. Its zero abs bounds
  // deliberately prevent SV_CloseEnough from treating the point monster as a box.
  if (sys.ruleset !== 'v321') {
    tempgoal.absmin = copy(mi.last_sighting);
    tempgoal.absmax = copy(mi.last_sighting);
  }

  if (newEnemy) {
    let tr = sys.trace(self.origin, self.mins, self.maxs, mi.last_sighting, self, MASK_PLAYERSOLID);
    if (tr.fraction < 1) {
      let v = sub(tempgoal.origin, self.origin);
      const d1 = flength(v);
      let center = tr.fraction;
      const d2 = Math.fround(d1 * Math.fround((center + 1) / 2)); // all float, as the C's
      const backupYaw = self.angles.y;
      self.ideal_yaw = vectoyaw(v, sys.ruleset === 'v321');
      self.angles = { ...self.angles, y: self.ideal_yaw };
      const { forward, right: rightVec } = fAngleVectors(self.angles);

      let leftTarget = G_ProjectSourceF(self.origin, { x: d2, y: -16, z: 0 }, forward, rightVec);
      tr = sys.trace(self.origin, self.mins, self.maxs, leftTarget, self, MASK_PLAYERSOLID);
      const left = tr.fraction;

      let rightTarget = G_ProjectSourceF(self.origin, { x: d2, y: 16, z: 0 }, forward, rightVec);
      tr = sys.trace(self.origin, self.mins, self.maxs, rightTarget, self, MASK_PLAYERSOLID);
      const right = tr.fraction;

      center = Math.fround(Math.fround(d1 * center) / d2);
      if (left >= center && left > right) {
        if (left < 1) leftTarget = G_ProjectSourceF(self.origin, { x: Math.fround(Math.fround(d2 * left) * Math.fround(0.5)), y: -16, z: 0 }, forward, rightVec);
        mi.saved_goal = copy(mi.last_sighting);
        mi.aiflags |= AIFlags.PursueTemp;
        tempgoal.origin = copy(leftTarget);
        mi.last_sighting = copy(leftTarget);
        v = sub(tempgoal.origin, self.origin);
        self.ideal_yaw = vectoyaw(v, sys.ruleset === 'v321');
        if (sys.ruleset === 'v321') self.angles = { ...self.angles, y: self.ideal_yaw };
      } else if (right >= center && right > left) {
        if (right < 1) rightTarget = G_ProjectSourceF(self.origin, { x: Math.fround(Math.fround(d2 * right) * Math.fround(0.5)), y: 16, z: 0 }, forward, rightVec);
        mi.saved_goal = copy(mi.last_sighting);
        mi.aiflags |= AIFlags.PursueTemp;
        tempgoal.origin = copy(rightTarget);
        mi.last_sighting = copy(rightTarget);
        v = sub(tempgoal.origin, self.origin);
        self.ideal_yaw = vectoyaw(v, sys.ruleset === 'v321');
        if (sys.ruleset === 'v321') self.angles = { ...self.angles, y: self.ideal_yaw };
      }
      if (sys.ruleset !== 'v321') {
        tempgoal.absmin = copy(tempgoal.origin);
        tempgoal.absmax = copy(tempgoal.origin);
      }
      // 3.21 g_ai.c:1059 leaves self->s.angles[YAW] at ideal_yaw (no backupYaw restore).
      if (sys.ruleset !== 'v321') self.angles = { ...self.angles, y: backupYaw };
    }
  }

  M_MoveToGoal(self, dist, sys);

  sys.free(tempgoal);

  if (!self.inUse) return; // PGM - g_touchtrigger free problem
  self.goalentity = save;
}

saveables('ai/g_ai', { ai_move, ai_stand, ai_walk, ai_charge, ai_turn, sourceVisible, M_CheckAttack, ai_run });

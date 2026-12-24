/**
 * The fixbot, ported whole from the rerelease m_xatrix_fixbot.cpp: roaming between bot_goals, landing
 * and taking off, welding func_object_repair, the healing beam that revives corpses, the charge
 * blaster, pain and death. Every move, frame function and random draw is the C's, in the C's order.
 * 3.21 mode keeps fixbot321.ts.
 */
import {
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_WATER,
  MASK_MONSTERSOLID,
  MASK_PROJECTILE,
  MASK_WATER,
  SURF_SKY,
  ServerCommand,
  TempEntity,
  type Vec3,
} from '@quake2ts/shared';
import { FindTarget, FoundTarget, ai_charge, ai_move, ai_run, ai_stand, ai_walk, infront, visible } from '../../ai/g_ai.js';
import { AIFlags } from '../../ai/constants.js';
import { M_ChangeYaw, M_MoveToGoal, M_walkmove, vectoyaw } from '../../ai/m_move.js';
import { cleanupHealTarget } from '../../ai/monster.js';
import { flymonster_start } from '../../ai/monsterStart.js';
import { PlayerNoise, PNOISE_IMPACT } from '../../ai/noise.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { MulticastType } from '../../imports.js';
import { fAngleVectors, fadd, flength, fnormalized, fscale, fsub, fvectoangles } from '../../fvec.js';
import { Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import { EntityEffects } from '../enums.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { becomeExplosion1 } from '../train.js';
import { dabeam_update, monster_fire_dabeam } from './attack.js';
import { SP_monster_fixbot321 } from './fixbot321.js';
import { MZ2, monster_flash_offset } from './flash.js';
import { ED_CallSpawn, abortHeal } from './medic.js';
import {
  M_AllowSpawn,
  M_ProjectFlashSource,
  M_SetAnimation,
  monster_dead_think_for,
  monster_fire_blaster,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';

const f = Math.fround;

/** m_xatrix_fixbot.h: the frames this file names. */
const FRAME = {
  charging_01: 0, charging_31: 30, landing_01: 31, landing_58: 88, takeoff_01: 105, takeoff_16: 120, ambient_01: 121, ambient_19: 139,
  paina_01: 140, paina_06: 145, painb_01: 146, painb_08: 153, freeze_01: 181, shoot_01: 182, shoot_06: 187, weldstart_01: 188,
  weldstart_10: 197, weldmiddle_01: 198, weldmiddle_07: 204, weldend_01: 205, weldend_07: 211,
} as const;

const SPAWNFLAG_FIXBOT_FIXIT = 4;
const SPAWNFLAG_FIXBOT_TAKEOFF = 8;
const SPAWNFLAG_FIXBOT_LANDING = 16;
const SPAWNFLAG_FIXBOT_WORKING = 32;

const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;
const MODEL_SCALE = 1;
const HOLD_FOREVER = Number.MAX_SAFE_INTEGER;
const DEFAULT_SHOTGUN_HSPREAD = 1000;
const DEFAULT_SHOTGUN_VSPREAD = 500;
const SPLASH_UNKNOWN = 0;
const SPLASH_BLUE_WATER = 2;
const SPLASH_SLIME = 4;
const SPLASH_LAVA = 5;

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const BOX_MINS: Vec3 = { x: -32, y: -32, z: -24 };
const BOX_MAXS: Vec3 = { x: 32, y: 32, z: 24 };

/** In the order SP_monster_fixbot indexes them. */
const sound = {
  pain1: 'flyer/flypain1.wav',
  die: 'flyer/flydeth1.wav',
  weld1: 'misc/welder1.wav',
  weld2: 'misc/welder2.wav',
  weld3: 'misc/welder3.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = (self: Entity, dist: number, sys: EntitySystem) => void;

const fr = (ai: Ai, dist = 0, think: Think | null = null): MonsterFrame => ({ ai, dist: f(dist), think });
const same = (n: number, ai: Ai, dist = 0, think: Think | null = null) => Array.from({ length: n }, () => fr(ai, dist, think));
const move = (firstframe: number, lastframe: number, frames: MonsterFrame[], endfunc: Think | null): MonsterMove => {
  if (frames.length !== lastframe - firstframe + 1) throw new Error(`fixbot move ${firstframe}-${lastframe} has ${frames.length} frames`);
  return { firstframe, lastframe, frames, endfunc };
};

/** bot_goal_check: [Paril-KEX] frees a goal its bot has dropped. */
function bot_goal_check(self: Entity, sys: EntitySystem): void {
  if (!self.owner || !self.owner.inUse || self.owner.goalentity !== self) {
    sys.free(self);
    return;
  }
  self.nextthink = timeAfter(sys, 1);
}

/** The scratch entity a fixbot flies to. */
function spawn_goal(self: Entity, sys: EntitySystem): Entity {
  const ent = sys.spawn();
  ent.classname = 'bot_goal';
  ent.solid = Solid.BoundingBox;
  ent.owner = self;
  ent.think = spawn_goal_think(sys);
  return ent;
}

/** Let a goal go: it frees itself in 100 ms. */
function drop_goal(goal: Entity, sys: EntitySystem): void {
  goal.nextthink = timeAfter(sys, 100);
  goal.think = drop_goal_think(sys);
}

function fixbot_FindDeadMonster(self: Entity, sys: EntitySystem): Entity | null {
  const deadThink = monster_dead_think_for(sys);
  let best: Entity | null = null;

  for (const ent of sys.findByRadius(self.origin, 1024)) {
    const mi = ent.monsterinfo;
    if (ent === self) continue;
    if (!(ent.svflags & ServerFlags.Monster)) continue;
    if (mi.aiflags & AIFlags.GoodGuy) continue;
    // check to make sure we haven't bailed on this guy already
    if (mi.badMedic1 === self || mi.badMedic2 === self) continue;
    const healer = mi.healer;
    if (healer && healer.inUse && healer.health > 0 && healer.svflags & ServerFlags.Monster && healer.monsterinfo.aiflags & AIFlags.Medic) continue;
    if (ent.health > 0) continue;
    if (ent.nextthink && ent.think !== deadThink) continue;
    if (!visible(self, ent, sys)) continue;
    if (!best) {
      best = ent;
      continue;
    }
    if (ent.max_health <= best.max_health) continue;
    best = ent;
  }

  return best;
}

function fixbot_set_fly_parameters(self: Entity, heal: boolean, weld: boolean): void {
  const mi = self.monsterinfo;
  mi.fly_position_time = 0;
  mi.fly_acceleration = 5;
  mi.fly_speed = 110;
  mi.fly_buzzard = false;

  if (heal) {
    mi.fly_min_distance = 100;
    mi.fly_max_distance = 100;
    mi.fly_thrusters = true;
  } else if (weld) {
    mi.fly_min_distance = 24;
    mi.fly_max_distance = 24;
  } else {
    // timid bot
    mi.fly_min_distance = 300;
    mi.fly_max_distance = 500;
  }
}

function fixbot_search(self: Entity, sys: EntitySystem): boolean {
  if (self.enemy) return false;
  const ent = fixbot_FindDeadMonster(self, sys);
  if (!ent) return false;
  self.oldenemy = self.enemy;
  self.enemy = ent;
  ent.monsterinfo.healer = self;
  self.monsterinfo.aiflags |= AIFlags.Medic;
  FoundTarget(self, sys);
  fixbot_set_fly_parameters(self, true, false);
  return true;
}

/** landing_goal and takeoff_goal: a goal straight below, or above. */
function vertical_goal(self: Entity, height: number, anim: MonsterMove, sys: EntitySystem): void {
  const ent = spawn_goal(self, sys);
  sys.linkentity(ent);
  ent.mins = { ...BOX_MINS };
  ent.maxs = { ...BOX_MAXS };

  const { up } = fAngleVectors(self.angles);
  const end = fadd(self.origin, fscale(up, height));
  const tr = sys.trace(self.origin, ent.mins, ent.maxs, end, self, MASK_MONSTERSOLID);
  ent.origin = { ...tr.endpos };

  self.goalentity = self.enemy = ent;
  M_SetAnimation(self, anim, sys);
}

function change_to_roam(self: Entity, sys: EntitySystem): void {
  if (fixbot_search(self, sys)) return;

  M_SetAnimation(self, fixbot_move_roamgoal, sys);

  if (self.spawnflags & SPAWNFLAG_FIXBOT_LANDING) {
    vertical_goal(self, -8096, fixbot_move_landing, sys);
    M_SetAnimation(self, fixbot_move_landing, sys);
    self.spawnflags = SPAWNFLAG_FIXBOT_WORKING;
  }
  if (self.spawnflags & SPAWNFLAG_FIXBOT_TAKEOFF) {
    vertical_goal(self, 128, fixbot_move_takeoff, sys);
    M_SetAnimation(self, fixbot_move_takeoff, sys);
    self.spawnflags = SPAWNFLAG_FIXBOT_WORKING;
  }
  if (self.spawnflags & SPAWNFLAG_FIXBOT_FIXIT) {
    M_SetAnimation(self, fixbot_move_roamgoal, sys);
    self.spawnflags = SPAWNFLAG_FIXBOT_WORKING;
  }
  if (!self.spawnflags) M_SetAnimation(self, fixbot_move_stand2, sys);
}

function roam_goal(self: Entity, sys: EntitySystem): void {
  const ent = spawn_goal(self, sys);
  ent.nextthink = timeAfter(sys, 1);
  sys.linkentity(ent);

  let oldlen = 0;
  let whichvec: Vec3 = ZERO;

  for (let i = 0; i < 12; i++) {
    const yaw = f(i < 6 ? self.angles.y + 30 * i : self.angles.y - 30 * (i - 6));
    const { forward } = fAngleVectors({ ...self.angles, y: yaw });
    const end = fadd(self.origin, fscale(forward, 8192));
    const tr = sys.trace(self.origin, null, null, end, self, MASK_PROJECTILE);
    const len = flength(fsub(self.origin, tr.endpos));
    if (len > oldlen) {
      oldlen = len;
      whichvec = tr.endpos;
    }
  }

  ent.origin = { ...whichvec };
  self.goalentity = self.enemy = ent;

  M_SetAnimation(self, fixbot_move_turn, sys);
}

function use_scanner(self: Entity, sys: EntitySystem): void {
  for (const ent of sys.findByRadius(self.origin, 1024)) {
    if (ent.health < 100 || ent.classname !== 'object_repair' || !visible(self, ent, sys)) continue;
    // remove the old one
    if (self.goalentity?.classname === 'bot_goal') drop_goal(self.goalentity, sys);
    self.goalentity = self.enemy = ent;
    const len = flength(fsub(self.origin, ent.origin));
    fixbot_set_fly_parameters(self, false, true);
    if (len < 32) M_SetAnimation(self, fixbot_move_weld_start, sys);
    return;
  }

  const goal = self.goalentity;
  if (!goal) {
    M_SetAnimation(self, fixbot_move_stand, sys);
    return;
  }

  const repairing = goal.classname === 'object_repair';
  if (flength(fsub(self.origin, goal.origin)) < 32) {
    if (repairing) {
      M_SetAnimation(self, fixbot_move_weld_start, sys);
    } else {
      drop_goal(goal, sys);
      self.goalentity = self.enemy = null;
      M_SetAnimation(self, fixbot_move_stand, sys);
    }
    return;
  }

  // bot is stuck: get a new goalentity
  if (flength(fsub(self.origin, self.old_origin)) === 0) {
    if (!repairing) {
      drop_goal(goal, sys);
      self.goalentity = self.enemy = null;
    }
    M_SetAnimation(self, fixbot_move_stand, sys);
  }
}

/** blastoff: a shotgun pellet of exhaust, with its puff, splash and bubbles. */
function blastoff(self: Entity, start: Vec3, aimdir: Vec3, damage: number, kick: number, hspreadIn: number, vspreadIn: number, sys: EntitySystem): void {
  let water = false;
  let water_start: Vec3 = start;
  let content_mask = MASK_PROJECTILE | MASK_WATER;

  const hspread = hspreadIn + (self.frame - FRAME.takeoff_01);
  const vspread = vspreadIn + (self.frame - FRAME.takeoff_01);

  const spread = (from: Vec3, angles: Vec3, scale: number) => {
    const { forward, right, up } = fAngleVectors(angles);
    const r = f(f(sys.rng.crandom() * hspread) * scale);
    const u = f(f(sys.rng.crandom() * vspread) * scale);
    return fadd(fadd(fadd(from, fscale(forward, 8192)), fscale(right, r)), fscale(up, u));
  };

  let tr = sys.trace(self.origin, null, null, start, self, MASK_PROJECTILE);
  if (!(tr.fraction < 1)) {
    let end = spread(start, fvectoangles(aimdir), 1);

    if (sys.pointcontents(start) & MASK_WATER) {
      water = true;
      water_start = start;
      content_mask &= ~MASK_WATER;
    }

    tr = sys.trace(start, null, null, end, self, content_mask);

    // see if we hit water
    const contents = tr.contents ?? 0;
    if (contents & MASK_WATER) {
      water = true;
      water_start = tr.endpos;

      if (start.x !== tr.endpos.x || start.y !== tr.endpos.y || start.z !== tr.endpos.z) {
        // traces carry no surface name, so "*brwater" splashes blue, as in combat/lead.ts
        const color = contents & CONTENTS_WATER ? SPLASH_BLUE_WATER
          : contents & CONTENTS_SLIME ? SPLASH_SLIME : contents & CONTENTS_LAVA ? SPLASH_LAVA : SPLASH_UNKNOWN;
        if (color !== SPLASH_UNKNOWN) {
          sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SPLASH, 8, tr.endpos, tr.plane?.normal ?? ZERO, color);
        }
        // change bullet's course when it enters water
        end = spread(water_start, fvectoangles(fsub(end, start)), 2);
      }

      // re-trace ignoring water this time
      tr = sys.trace(water_start, null, null, end, self, MASK_PROJECTILE);
    }
  }

  const sky = !!((tr.surfaceFlags ?? 0) & SURF_SKY);

  // send gun puff / flash
  if (!sky && tr.fraction < 1) {
    const hit = tr.ent as Entity | null;
    if (hit?.takedamage) {
      T_Damage(hit as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, aimdir, tr.endpos, tr.plane?.normal ?? ZERO,
        damage, kick, DamageFlags.BULLET, DamageMod.BLASTOFF, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
    } else {
      sys.multicast(tr.endpos, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.SHOTGUN, tr.endpos, tr.plane?.normal ?? ZERO);
      if (self.client) PlayerNoise(self, tr.endpos, PNOISE_IMPACT, sys);
    }
  }

  // if went through water, determine where the end is and make a bubble trail
  if (water) {
    const dir = fnormalized(fsub(tr.endpos, water_start));
    const pos = fadd(tr.endpos, fscale(dir, -2));
    const end = sys.pointcontents(pos) & MASK_WATER ? pos : sys.trace(pos, null, null, water_start, tr.ent as Entity | null, MASK_WATER).endpos;
    const mid = fscale(fadd(water_start, end), 0.5);
    sys.multicast(mid, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.BUBBLETRAIL, water_start, end);
  }
}

function face_goal(self: Entity, goal: Entity, sys: EntitySystem): void {
  self.ideal_yaw = vectoyaw(fsub(goal.origin, self.origin));
  M_ChangeYaw(self, sys);
}

function goal_reached(self: Entity, goal: Entity, sys: EntitySystem): void {
  drop_goal(goal, sys);
  M_SetAnimation(self, fixbot_move_stand, sys);
  self.goalentity = self.enemy = null;
}

/** fly_vertical: taking off, kicking up exhaust. */
function fly_vertical(self: Entity, sys: EntitySystem): void {
  const goal = self.goalentity;
  if (goal) {
    face_goal(self, goal, sys);
    if (self.frame === FRAME.landing_58 || self.frame === FRAME.takeoff_16) goal_reached(self, goal, sys);
  }

  // kick up some particles
  const { forward } = fAngleVectors({ ...self.angles, x: f(self.angles.x + 90) });
  const start = { ...self.origin };

  for (let i = 0; i < 10; i++) blastoff(self, start, forward, 2, 1, DEFAULT_SHOTGUN_HSPREAD, DEFAULT_SHOTGUN_VSPREAD, sys);
}

function fly_vertical2(self: Entity, sys: EntitySystem): void {
  const goal = self.goalentity;
  if (!goal) return;
  const len = flength(fsub(goal.origin, self.origin));
  face_goal(self, goal, sys);
  if (len < 32) goal_reached(self, goal, sys);
}

const fixbot_move_landing: MonsterMove = move(FRAME.landing_01, FRAME.landing_58, [fr(ai_move), ...same(57, ai_move, 0, fly_vertical2)], null);

// generic ambient stand
const fixbot_move_stand: MonsterMove = move(FRAME.ambient_01, FRAME.ambient_19, [...same(18, ai_move), fr(ai_move, 0, change_to_roam)], null);
const fixbot_move_stand2: MonsterMove = move(FRAME.ambient_01, FRAME.ambient_19, [...same(18, ai_stand), fr(ai_stand, 0, change_to_roam)], null);

/** A move of the single freeze frame. */
const freeze = (ai: Ai, dist = 0, think: Think | null = null, endfunc: Think | null = null) =>
  move(FRAME.freeze_01, FRAME.freeze_01, [fr(ai, dist, think)], endfunc);

const fixbot_move_roamgoal: MonsterMove = freeze(ai_move, 0, roam_goal);

function ai_facing(self: Entity, _dist: number, sys: EntitySystem): void {
  const goal = self.goalentity;
  if (!goal) {
    fixbot_stand(self, sys);
    return;
  }
  if (infront(self, goal)) M_SetAnimation(self, fixbot_move_forward, sys);
  else face_goal(self, goal, sys);
}

const fixbot_move_turn: MonsterMove = freeze(ai_facing);

const fixbot_move_takeoff: MonsterMove = move(FRAME.takeoff_01, FRAME.takeoff_16, same(16, ai_move, 0.01, fly_vertical), null);

const run: Think = (s, sys) => fixbot_run(s, sys);
const fixbot_move_paina = move(FRAME.paina_01, FRAME.paina_06, same(6, ai_move), run);
const fixbot_move_painb = move(FRAME.painb_01, FRAME.painb_08, same(8, ai_move), run);
const fixbot_move_pain3 = freeze(ai_move, -1, null, run);

const fixbot_move_forward: MonsterMove = freeze(M_MoveToGoalAi, 5, use_scanner);
const fixbot_move_walk = freeze(ai_walk, 5);
const fixbot_move_run = freeze(ai_run, 10);

function M_MoveToGoalAi(self: Entity, dist: number, sys: EntitySystem): void {
  M_MoveToGoal(self, dist, sys);
}

/** fixbot_laser_update: aims the healing beam from just ahead of the bot at the corpse's middle. */
function fixbot_laser_update(laser: Entity, sys: EntitySystem): void {
  const self = laser.owner!;
  let dir = fAngleVectors(self.angles).forward;
  const start = fadd(self.origin, fscale(dir, 16));

  if (self.enemy && self.health > 0) {
    let point = fscale(fadd(self.enemy.absmin, self.enemy.absmax), 0.5);
    if (self.monsterinfo.aiflags & AIFlags.Medic) point = { ...point, x: f(point.x + f(f(Math.sin(f(sys.timeSeconds))) * 8)) };
    dir = fnormalized(fsub(point, self.origin));
  }

  laser.origin = start;
  laser.movedir = dir;
  sys.linkentity(laser);
  dabeam_update(laser, true, sys);
}

/** fixbot_fire_laser: heals the corpse, and gets it up once it has health enough. */
function fixbot_fire_laser(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  // critter dun got blown up while bein' fixed
  if (!enemy || !enemy.inUse || enemy.health <= (enemy.gib_health ?? 0)) {
    M_SetAnimation(self, fixbot_move_stand, sys);
    self.monsterinfo.aiflags &= ~AIFlags.Medic;
    return;
  }

  monster_fire_dabeam(self, -1, false, fixbot_laser_update, sys);

  const mi = enemy.monsterinfo;
  if (enemy.health <= Math.trunc(enemy.mass / 10)) {
    mi.aiflags |= AIFlags.Resurrecting;
    return;
  }

  enemy.spawnflags = 0;
  // AI_STINKY is monsterinfo.stinky here
  mi.aiflags &= AIFlags.SpawnedCarrier | AIFlags.SpawnedMedicC;
  enemy.target = undefined;
  enemy.targetname = undefined;
  enemy.combattarget = undefined;
  enemy.deathtarget = undefined;
  enemy.healthtarget = undefined;
  enemy.itemtarget = undefined;
  mi.healer = self;

  // compensate for the change when they die
  const maxs = fadd(enemy.maxs, { x: 0, y: 0, z: 48 });
  const tr = sys.trace(enemy.origin, enemy.mins, maxs, enemy.origin, enemy, MASK_MONSTERSOLID);
  if (tr.startsolid || tr.allsolid || tr.ent !== sys.world) {
    abortHeal(self, false, true, false, sys);
    return;
  }

  mi.aiflags |= AIFlags.IgnoreShots | AIFlags.DoNotCount;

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

  // clean up target, if we have one and it's legit
  if (enemy.inUse) {
    cleanupHealTarget(enemy, sys);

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
  }

  M_SetAnimation(self, fixbot_move_stand, sys);
}

const fixbot_move_laserattack = move(FRAME.shoot_01, FRAME.shoot_06, same(6, ai_charge, 0, fixbot_fire_laser), null);

const fixbot_move_attack2 = move(
  FRAME.charging_01,
  FRAME.charging_31,
  [...same(10, ai_charge), ...same(10, ai_charge, -10), fr(ai_charge, 0, fixbot_fire_blaster), ...same(10, ai_charge)],
  run,
);

function weldstate(self: Entity, sys: EntitySystem): void {
  if (self.frame === FRAME.weldstart_10) {
    M_SetAnimation(self, fixbot_move_weld, sys);
  } else if (self.goalentity && self.frame === FRAME.weldmiddle_07) {
    if (self.goalentity.health <= 0) {
      if (self.enemy) self.enemy.owner = null;
      M_SetAnimation(self, fixbot_move_weld_end, sys);
    } else self.goalentity.health -= 10;
  } else {
    self.goalentity = self.enemy = null;
    M_SetAnimation(self, fixbot_move_stand, sys);
  }
}

function ai_move2(self: Entity, dist: number, sys: EntitySystem): void {
  const goal = self.goalentity;
  if (!goal) {
    fixbot_stand(self, sys);
    return;
  }
  M_walkmove(self, self.angles.y, dist, sys);
  face_goal(self, goal, sys);
}

const fixbot_move_weld_start = move(FRAME.weldstart_01, FRAME.weldstart_10, [...same(9, ai_move2), fr(ai_move2, 0, weldstate)], null);
const fixbot_move_weld: MonsterMove = move(
  FRAME.weldmiddle_01,
  FRAME.weldmiddle_07,
  [...same(6, ai_move2, 0, fixbot_fire_welder), fr(ai_move2, 0, weldstate)],
  null,
);
const fixbot_move_weld_end: MonsterMove = move(FRAME.weldend_01, FRAME.weldend_07, [...same(6, ai_move2, -2), fr(ai_move2, -2, weldstate)], null);

function fixbot_fire_welder(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, { x: 24, y: f(-0.8), z: -10 }, forward, right, sys);

  sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.WELDING_SPARKS, 10, start, ZERO, sys.rng.irandomRange(0xe0, 0xe8));

  if (sys.rng.frandom() > f(0.8)) {
    const r = sys.rng.frandom();
    sys.sound(self, CHAN_VOICE, r < f(0.33) ? sound.weld1 : r < f(0.66) ? sound.weld2 : sound.weld3, 1, ATTN_IDLE, 0);
  }
}

function fixbot_fire_blaster(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  if (!visible(self, enemy, sys)) M_SetAnimation(self, fixbot_move_run, sys);

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.HOVER_BLASTER_1]!, forward, right, sys);
  const end = { ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) };
  monster_fire_blaster(self, start, fnormalized(fsub(end, start)), 15, 1000, MZ2.HOVER_BLASTER_1, EntityEffects.Blaster, sys);
}

function fixbot_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, fixbot_move_stand, sys);
}

function fixbot_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? fixbot_move_stand : fixbot_move_run, sys);
}

function fixbot_walk(self: Entity, sys: EntitySystem): void {
  const goal = self.goalentity;
  if (goal?.classname === 'object_repair' && flength(fsub(self.origin, goal.origin)) < 32) {
    M_SetAnimation(self, fixbot_move_weld_start, sys);
    return;
  }
  M_SetAnimation(self, fixbot_move_walk, sys);
}

function fixbot_attack(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.Medic) {
    const enemy = self.enemy;
    if (!enemy || !visible(self, enemy, sys)) return;
    if (flength(fsub(self.origin, enemy.origin)) > 128) return;
    M_SetAnimation(self, fixbot_move_laserattack, sys);
  } else {
    fixbot_set_fly_parameters(self, false, false);
    M_SetAnimation(self, fixbot_move_attack2, sys);
  }
}

function fixbot_pain(self: Entity, damage: number, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  fixbot_set_fly_parameters(self, false, false);
  self.pain_debounce_time = timeAfter(sys, 3000);
  sys.sound(self, CHAN_VOICE, sound.pain1, 1, ATTN_NORM, 0);

  M_SetAnimation(self, damage <= 10 ? fixbot_move_pain3 : damage <= 25 ? fixbot_move_painb : fixbot_move_paina, sys);

  abortHeal(self, false, false, false, sys);
}

function fixbot_die(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.die, 1, ATTN_NORM, 0);
  becomeExplosion1(self, sys);
}

/** QUAKED monster_fixbot (1 .5 0) (-32 -32 -24) (32 32 24) Ambush Trigger_Spawn Fixit Takeoff Landing */
export function SP_monster_fixbot(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    SP_monster_fixbot321(self, context);
    return;
  }
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_fixbot';
  for (const s of Object.values(sound)) sys.soundIndex(s);

  self.model = 'models/monsters/fixbot/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { ...BOX_MINS };
  self.maxs = { ...BOX_MAXS };
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.health = Math.trunc(150 * context.health_multiplier);
  self.max_health = self.health;
  self.mass = 150;
  self.takedamage = true;

  self.pain = SP_monster_fixbot_pain(sys);
  self.die = SP_monster_fixbot_die(sys);

  const mi = self.monsterinfo;
  mi.stand = fixbot_stand;
  mi.walk = fixbot_walk;
  mi.run = fixbot_run;
  mi.attack = fixbot_attack;

  sys.linkentity(self);

  M_SetAnimation(self, fixbot_move_stand, sys);
  mi.scale = MODEL_SCALE;
  mi.aiflags |= AIFlags.AlternateFly;
  fixbot_set_fly_parameters(self, false, false);

  flymonster_start(self, sys);
}

export function registerFixbotSpawns(registry: SpawnRegistry): void {
  registry.register('monster_fixbot', SP_monster_fixbot);
}

// Callbacks entities hold, named so a save can restore them.
const spawn_goal_think = bound('entities/monsters/fixbot:spawn_goal_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => bot_goal_check(e, sys));
const drop_goal_think = bound('entities/monsters/fixbot:drop_goal_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => sys.free(e));
const SP_monster_fixbot_pain = bound('entities/monsters/fixbot:SP_monster_fixbot_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage) => fixbot_pain(s, damage, sys));
const SP_monster_fixbot_die = bound('entities/monsters/fixbot:SP_monster_fixbot_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s) => fixbot_die(s, sys));

saveables('entities/monsters/fixbot', { change_to_roam, roam_goal, use_scanner, fly_vertical, fly_vertical2, ai_facing, run, M_MoveToGoalAi, fixbot_laser_update, fixbot_fire_laser, weldstate, ai_move2, fixbot_fire_welder, fixbot_fire_blaster, fixbot_stand, fixbot_run, fixbot_walk, fixbot_attack, SP_monster_fixbot, fixbot_move_landing, fixbot_move_stand, fixbot_move_stand2, fixbot_move_roamgoal, fixbot_move_turn, fixbot_move_takeoff, fixbot_move_paina, fixbot_move_painb, fixbot_move_pain3, fixbot_move_forward, fixbot_move_walk, fixbot_move_run, fixbot_move_laserattack, fixbot_move_attack2, fixbot_move_weld_start, fixbot_move_weld, fixbot_move_weld_end });

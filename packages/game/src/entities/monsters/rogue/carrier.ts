/**
 * The carrier, ported whole from the rerelease m_rogue_carrier.cpp: the flying boss with twin
 * machineguns, a grenade launcher, rockets out the back and below, a railgun and a bay that puts
 * out flyers and kamikazes. Every move, frame function and random draw is the C's, in the C's order.
 */
import { MASK_SOLID, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { FoundTarget, M_CheckAttack_Base, ai_charge, ai_move, ai_run, ai_stand, ai_walk, infront, visible } from '../../../ai/g_ai.js';
import { AIFlags, AttackState } from '../../../ai/constants.js';
import { anglemodf, vectoyaw } from '../../../ai/m_move.js';
import { flymonster_start } from '../../../ai/monsterStart.js';
import { PredictAim } from '../../../ai/rogue.js';
import { createFlyMonster, findSpawnPoint } from '../../../ai/spawn_utils.js';
import { DamageMod } from '../../../combat/damageMods.js';
import { fAngleVectors, fadd, fdot, flength, fnormalized, fscale, fsub } from '../../../fvec.js';
import { MulticastType } from '../../../imports.js';
import { DeadFlag, Entity, EntityFlags, MoveType, Solid } from '../../entity.js';
import type { SpawnContext, SpawnRegistry } from '../../spawn.js';
import { SpawnGrow_Spawn } from '../../spawngro.js';
import type { EntitySystem } from '../../system.js';
import { MZ2, monster_flash_offset } from '../flash.js';
import { flyer_move_attack3, flyer_move_kamikaze } from '../flyer.js';
import { M_PickReinforcements, M_SetupReinforcements } from '../medic.js';
import {
  BossExplode,
  DEFAULT_BULLET_HSPREAD,
  DEFAULT_BULLET_VSPREAD,
  GIB_HEAD,
  GIB_METALLIC,
  GIB_SKINNED,
  GIB_UPRIGHT,
  M_AllowSpawn,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  mframes,
  mmove,
  monster_fire_bullet,
  monster_fire_grenade,
  monster_fire_railgun,
  monster_fire_rocket,
  randomTime,
  timeAfter,
} from '../support.js';
import { saveables, bound } from '../../../save/saveable.js';
import type { PainCallback } from '../../entity.js';
import type { MonsterInfo } from '../../entity.js';

/** m_rogue_carrier.h: the frames this file names. */
const FRAME = {
  search01: 0, search09: 8, search13: 12, firea01: 13, firea08: 20, firea09: 21, firea11: 23, firea12: 24, firea15: 27, fireb01: 28,
  fireb06: 33, fireb07: 34, fireb10: 37, fireb11: 38, fireb16: 43, spawn01: 44, spawn04: 47, spawn08: 51, spawn18: 61, death01: 62,
  death10: 71, death16: 77,
} as const;

const MODEL_SCALE = 1;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NONE = 0;
const ATTN_NORM = 1;

// nb: specifying flyer multiple times so it has a higher chance
const default_reinforcements = 'monster_flyer 1;monster_flyer 1;monster_flyer 1;monster_kamikaze 1';
const default_monster_slots_base = 3;

const CARRIER_ROCKET_TIME_MS = 2000;
const CARRIER_ROCKET_SPEED = 750;
const RAIL_FIRE_TIME_MS = 3000;
/** orig_yaw_speed: always the 15 the spawn sets. */
const ORIG_YAW_SPEED = 15;

const sound = {
  pain1: 'carrier/pain_md.wav',
  pain2: 'carrier/pain_lg.wav',
  pain3: 'carrier/pain_sm.wav',
  death: 'carrier/death.wav',
  rail: 'gladiator/railgun.wav',
  sight: 'carrier/sight.wav',
  spawn: 'medic_commander/monsterspawn1.wav',
  cg_down: 'weapons/chngnd1a.wav',
  cg_loop: 'weapons/chngnl1a.wav',
  cg_up: 'weapons/chngnu1a.wav',
};

const f = Math.fround;

const M_SlotsLeft = (self: Entity) => (self.monsterinfo.monster_slots ?? 0) - (self.monsterinfo.monster_used ?? 0);

/** inback */
function inback(self: Entity, other: Entity): boolean {
  const vec = fnormalized(fsub(other.origin, self.origin));
  return fdot(vec, fAngleVectors(self.angles).forward) < f(-0.3);
}

/** below: within an 18 degree arc straight down */
function below(self: Entity, other: Entity): boolean {
  const vec = fnormalized(fsub(other.origin, self.origin));
  return fdot(vec, { x: 0, y: 0, z: -1 }) > f(0.95);
}

const project = (self: Entity, flash: number, forward: Vec3, right: Vec3) =>
  M_ProjectFlashSource(self, monster_flash_offset[flash]!, forward, right);

/** this is the smarts for the rocket launcher: shoot a player who is behind or below */
function CarrierCoopCheck(self: Entity, sys: EntitySystem): void {
  // if we are, and we have recently fired, bail
  if ((self.monsterinfo.fire_wait ?? 0) > sys.timeSeconds) return;

  const targets: Entity[] = [];
  sys.forEachEntity((ent) => {
    if (!ent.client) return;
    if (inback(self, ent) || below(self, ent)) {
      const tr = sys.trace(self.origin, null, null, ent.origin, self, MASK_SOLID);
      if (tr.fraction === 1) targets.push(ent);
    }
  });

  if (!targets.length) return;

  const target = sys.rng.irandom(targets.length);

  // make sure to prevent rapid fire rockets
  self.monsterinfo.fire_wait = timeAfter(sys, CARRIER_ROCKET_TIME_MS);

  // save off the real enemy, set the new guy as temporary enemy
  const enemy = self.enemy;
  self.enemy = targets[target]!;
  CarrierRocket(self, sys);
  self.enemy = enemy;
}

function CarrierGrenade(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);

  const enemy = self.enemy;
  if (!enemy) return;

  const direction = sys.rng.frandom() < 0.5 ? -1 : 1;

  // (level.time - timestamp) / 0.4f is a gtime, cut to the millisecond; its whole seconds
  const elapsed = Math.round((sys.timeSeconds - self.timestamp) * 1000);
  const mytime = Math.trunc(Math.trunc(f(elapsed / f(0.4))) / 1000);

  let spreadR = 0;
  let spreadU = 0;
  if (mytime === 0) {
    spreadR = f(f(0.15) * direction);
    spreadU = f(f(0.1) - f(f(0.1) * direction));
  } else if (mytime === 1) {
    spreadU = f(0.1);
  } else if (mytime === 2) {
    spreadR = f(f(-0.15) * direction);
    spreadU = f(f(0.1) - f(f(-0.1) * direction));
  } else if (mytime === 3) {
    spreadU = f(0.1);
  }

  const { forward, right, up } = fAngleVectors(self.angles);
  const start = project(self, MZ2.CARRIER_GRENADE, forward, right);

  let aim = fnormalized(fsub(enemy.origin, start));
  aim = fadd(aim, fscale(right, spreadR));
  aim = fadd(aim, fscale(up, spreadU));

  if (aim.z > f(0.15)) aim = { ...aim, z: f(0.15) };
  else if (aim.z < -0.5) aim = { ...aim, z: -0.5 };

  // g++ evaluates a call's arguments right to left, so id's draws the up adjust first
  const up_adjust = f(200 + f(sys.rng.crandomOpen() * 10));
  const right_adjust = f(sys.rng.crandomOpen() * 10);
  monster_fire_grenade(self, start, aim, 50, 600, MZ2.GUNNER_GRENADE_1, right_adjust, up_adjust, sys);
}

const rockets = [MZ2.CARRIER_ROCKET_1, MZ2.CARRIER_ROCKET_2, MZ2.CARRIER_ROCKET_3, MZ2.CARRIER_ROCKET_4];

function CarrierPredictiveRocket(self: Entity, sys: EntitySystem): void {
  const { forward, right } = fAngleVectors(self.angles);
  const leads = [f(-0.3), f(-0.15), 0, f(0.15)];
  rockets.forEach((flash, i) => {
    const start = project(self, flash, forward, right);
    const { aimdir } = PredictAim(sys, self, self.enemy!, start, CARRIER_ROCKET_SPEED, false, leads[i]!);
    monster_fire_rocket(self, start, aimdir, 50, CARRIER_ROCKET_SPEED, flash, sys);
  });
}

function CarrierRocket(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  if (enemy.client && sys.rng.frandom() < 0.5) {
    CarrierPredictiveRocket(self, sys);
    return;
  }

  const { forward, right } = fAngleVectors(self.angles);
  // drop toward the feet, and the spread to the right
  const shots: [number, number][] = [[15, f(0.4)], [0, f(0.025)], [0, f(-0.025)], [15, f(-0.4)]];
  rockets.forEach((flash, i) => {
    const [dropZ, spread] = shots[i]!;
    const start = project(self, flash, forward, right);
    const vec = { ...self.enemy!.origin, z: f(self.enemy!.origin.z - dropZ) };
    let dir = fnormalized(fsub(vec, start));
    dir = fnormalized(fadd(dir, fscale(right, spread)));
    monster_fire_rocket(self, start, dir, 50, 500, flash, sys);
  });
}

function carrier_firebullet(self: Entity, low: number, high: number, sys: EntitySystem): void {
  // if we're in manual steering mode, it means we're leaning down .. use the lower shot
  const flash = self.monsterinfo.aiflags & AIFlags.ManualSteering ? low : high;
  const { forward, right } = fAngleVectors(self.angles);
  const start = project(self, flash, forward, right);
  const { aimdir } = PredictAim(sys, self, self.enemy!, start, 0, true, f(-0.3));
  monster_fire_bullet(self, start, aimdir, 6, 4, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, flash, sys);
}

function CarrierMachineGun(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  if (self.enemy) carrier_firebullet(self, MZ2.CARRIER_MACHINEGUN_L2, MZ2.CARRIER_MACHINEGUN_L1, sys);
  if (self.enemy) carrier_firebullet(self, MZ2.CARRIER_MACHINEGUN_R2, MZ2.CARRIER_MACHINEGUN_R1, sys);
}

const SPAWN_OFFSET = { x: 105, y: 0, z: -58 };

function spawnStart(self: Entity): Vec3 {
  const { forward, right } = fAngleVectors(self.angles);
  return M_ProjectFlashSource(self, SPAWN_OFFSET, forward, right);
}

function CarrierSpawn(self: Entity, sys: EntitySystem): void {
  const startpoint = spawnStart(self);

  const chosen = self.monsterinfo.chosen_reinforcements?.[0] ?? 0;
  if (chosen === 255) return;
  const reinforcement = self.monsterinfo.reinforcements?.[chosen];
  if (!reinforcement) return;

  const spawnpoint = findSpawnPoint(startpoint, reinforcement.mins, reinforcement.maxs, sys, false);
  if (!spawnpoint) return;

  const ent = createFlyMonster(spawnpoint, self.angles, reinforcement.mins, reinforcement.maxs, reinforcement.classname, sys);
  if (!ent) return;

  sys.sound(self, CHAN_BODY, sound.spawn, 1, ATTN_NONE, 0);

  ent.nextthink = sys.timeSeconds;
  ent.think?.(ent, sys);

  ent.monsterinfo.aiflags |= AIFlags.SpawnedCarrier | AIFlags.DoNotCount | AIFlags.IgnoreShots;
  ent.monsterinfo.commander = self;
  ent.monsterinfo.monster_slots = reinforcement.strength;
  self.monsterinfo.monster_used = (self.monsterinfo.monster_used ?? 0) + reinforcement.strength;

  const enemy = self.enemy!;
  if (enemy.inUse && enemy.health > 0) {
    ent.enemy = enemy;
    FoundTarget(ent, sys);

    if (ent.classname === 'monster_kamikaze') {
      ent.monsterinfo.lefty = 0;
      ent.monsterinfo.attack_state = AttackState.Straight;
      M_SetAnimation(ent, flyer_move_kamikaze, sys);
      ent.monsterinfo.aiflags |= AIFlags.Charging;
      ent.owner = self;
    } else if (ent.classname === 'monster_flyer') {
      ent.monsterinfo.lefty = sys.rng.irandom(2) === 0 ? 0 : 1;
      ent.monsterinfo.attack_state = AttackState.Sliding;
      M_SetAnimation(ent, flyer_move_attack3, sys);
    }
  }
}

function carrier_prep_spawn(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  self.monsterinfo.aiflags |= AIFlags.ManualSteering;
  self.timestamp = sys.timeSeconds;
  self.yaw_speed = 10;
}

function carrier_spawn_check(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  CarrierSpawn(self, sys);

  if (Math.round(sys.timeSeconds * 1000) > Math.round(self.timestamp * 1000) + 2000) {
    // 0.5 seconds per flyer.  this gets three
    self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    self.yaw_speed = ORIG_YAW_SPEED;
  } else self.monsterinfo.nextframe = FRAME.spawn08;
}

function carrier_ready_spawn(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);

  const current_yaw = anglemodf(self.angles.y);

  if (Math.abs(f(current_yaw - self.ideal_yaw)) > f(0.1)) {
    self.monsterinfo.aiflags |= AIFlags.HoldFrame;
    self.timestamp = Math.round((self.timestamp + sys.frameTimeSeconds) * 1000) / 1000;
    return;
  }

  self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;

  const chosen = M_PickReinforcements(self, sys, 1);
  self.monsterinfo.chosen_reinforcements = chosen;
  if (chosen[0] === 255) return;

  const reinforcement = self.monsterinfo.reinforcements![chosen[0]!]!;

  const spawnpoint = findSpawnPoint(spawnStart(self), reinforcement.mins, reinforcement.maxs, sys, false);
  if (spawnpoint) {
    const radius = f(flength(fsub(reinforcement.maxs, reinforcement.mins)) * 0.5);
    SpawnGrow_Spawn(sys, fadd(spawnpoint, fadd(reinforcement.mins, reinforcement.maxs)), radius, f(radius * 2));
  }
}

function carrier_start_spawn(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);

  if (!self.enemy) return;

  const elapsed = Math.round((sys.timeSeconds - self.timestamp) * 1000);
  const mytime = Math.trunc(Math.trunc(elapsed / 0.5) / 1000);

  const enemy_yaw = vectoyaw(fsub(self.enemy.origin, self.origin));

  // note that the offsets are based on a forward of 105 from the end angle
  if (mytime === 0) self.ideal_yaw = anglemodf(f(enemy_yaw - 30));
  else if (mytime === 1) self.ideal_yaw = anglemodf(enemy_yaw);
  else if (mytime === 2) self.ideal_yaw = anglemodf(f(enemy_yaw + 30));
}

type Think = (self: Entity, sys: EntitySystem) => void;
const each = (think: Think, count: number, extra: Record<number, Think> = {}) => ({
  ...Object.fromEntries(Array.from({ length: count }, (_, i) => [i, think])),
  ...extra,
});

const carrier_move_stand = mmove(FRAME.search01, FRAME.search13, mframes(ai_stand, 0, {}, 13), null);
const carrier_move_walk = mmove(FRAME.search01, FRAME.search13, mframes(ai_walk, 4, {}, 13), null);
const carrier_move_run = mmove(FRAME.search01, FRAME.search13, mframes(ai_run, 6, each(CarrierCoopCheck, 13), 13), null);

function CarrierSpool(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  sys.sound(self, CHAN_BODY, sound.cg_up, 1, 0.5, 0);
  self.monsterinfo.weapon_sound = sys.soundIndex(sound.cg_loop);
}

const carrier_move_attack_pre_mg = mmove(
  FRAME.firea01, FRAME.firea08, mframes(ai_charge, 4, each(CarrierCoopCheck, 8, { 0: CarrierSpool, 7: carrier_attack_mg }), 8), null,
);
// Loop this
const carrier_move_attack_mg = mmove(
  FRAME.firea09, FRAME.firea11, mframes(ai_charge, -2, { 0: CarrierMachineGun, 1: CarrierMachineGun, 2: carrier_reattack_mg }, 3), null,
);
const carrier_move_attack_post_mg = mmove(FRAME.firea12, FRAME.firea15, mframes(ai_charge, 4, each(CarrierCoopCheck, 4), 4), carrier_run);
const carrier_move_attack_pre_gren = mmove(
  FRAME.fireb01, FRAME.fireb06, mframes(ai_charge, 4, each(CarrierCoopCheck, 6, { 5: carrier_attack_gren }), 6), null,
);
const carrier_move_attack_gren = mmove(
  FRAME.fireb07, FRAME.fireb10,
  mframes(ai_charge, [-15, 4, 4, 4], { 0: CarrierGrenade, 1: CarrierCoopCheck, 2: CarrierCoopCheck, 3: carrier_reattack_gren }),
  null,
);
const carrier_move_attack_post_gren = mmove(FRAME.fireb11, FRAME.fireb16, mframes(ai_charge, 4, each(CarrierCoopCheck, 6), 6), carrier_run);
const carrier_move_attack_rocket = mmove(FRAME.fireb01, FRAME.fireb01, mframes(ai_charge, 15, { 0: CarrierRocket }, 1), carrier_run);

function CarrierRail(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  const { forward, right } = fAngleVectors(self.angles);
  const start = project(self, MZ2.CARRIER_RAILGUN, forward, right);

  // calc direction to where we targeted
  const dir = fnormalized(fsub(self.pos1, start));

  monster_fire_railgun(self, start, dir, 50, 100, MZ2.CARRIER_RAILGUN, sys);
  self.monsterinfo.attack_finished = timeAfter(sys, RAIL_FIRE_TIME_MS);
}

/** save for aiming the shot */
function carrier_aim_at_enemy(self: Entity): void {
  const enemy = self.enemy!;
  self.pos1 = { ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) };
}

function CarrierSaveLoc(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  if (self.enemy) carrier_aim_at_enemy(self);
}

const carrier_move_attack_rail = mmove(
  FRAME.search01, FRAME.search09,
  mframes(ai_charge, [2, 2, 2, -20, 2, 2, 2, 2, 2], each(CarrierCoopCheck, 9, { 1: CarrierSaveLoc, 3: CarrierRail })),
  carrier_run,
);

const carrier_move_spawn = mmove(
  FRAME.spawn01, FRAME.spawn18,
  mframes(ai_charge, [-2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -10, -2, -2, -2, -2, -2, -2], {
    6: carrier_prep_spawn, // end of wind down
    7: carrier_start_spawn, // start of spawn
    8: carrier_ready_spawn,
    11: carrier_spawn_check, // actual spawn
  }),
  carrier_run,
);

const carrier_move_pain_heavy = mmove(FRAME.death01, FRAME.death10, mframes(ai_move, 0, {}, 10), carrier_run);
const carrier_move_pain_light = mmove(FRAME.spawn01, FRAME.spawn04, mframes(ai_move, 0, {}, 4), carrier_run);
const carrier_move_death = mmove(FRAME.death01, FRAME.death16, mframes(ai_move, 0, { 0: BossExplode }, 16), carrier_dead);

function carrier_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, carrier_move_stand, sys);
}

function carrier_run(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? carrier_move_stand : carrier_move_run, sys);
}

function carrier_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, carrier_move_walk, sys);
}

function carrier_rail(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_WEAPON, sound.rail, 1, ATTN_NORM, 0);
  M_SetAnimation(self, carrier_move_attack_rail, sys);
}

function carrier_attack(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;

  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  const enemy_inback = inback(self, enemy);
  const enemy_infront = infront(self, enemy);
  const enemy_below = below(self, enemy);
  const use = (m: typeof carrier_move_spawn) => M_SetAnimation(self, m, sys);
  const waiting = () => sys.timeSeconds < (self.monsterinfo.attack_finished ?? 0);
  const roll = () => sys.rng.frandom();

  // (the bad_area branch is for tesla danger zones, which the port's M_walkmove does not set)

  if (self.monsterinfo.attack_state === AttackState.Blind) {
    use(carrier_move_spawn);
    return;
  }

  if (!enemy_inback && !enemy_infront && !enemy_below) {
    // to side and not under
    if (roll() < f(0.1) || waiting()) use(carrier_move_attack_pre_mg);
    else carrier_rail(self, sys);
    return;
  }

  if (enemy_infront) {
    const range = flength(fsub(enemy.origin, self.origin));
    if (range <= 125) {
      if (roll() < f(0.8) || waiting()) use(carrier_move_attack_pre_mg);
      else carrier_rail(self, sys);
    } else if (range < 600) {
      const luck = roll();
      if (M_SlotsLeft(self) > 2) {
        if (luck <= f(0.2)) use(carrier_move_attack_pre_mg);
        else if (luck <= f(0.4)) use(carrier_move_attack_pre_gren);
        else if (luck <= f(0.7) && !waiting()) carrier_rail(self, sys);
        else use(carrier_move_spawn);
      } else {
        if (luck <= f(0.3)) use(carrier_move_attack_pre_mg);
        else if (luck <= f(0.65)) use(carrier_move_attack_pre_gren);
        else if (!waiting()) carrier_rail(self, sys);
        else use(carrier_move_attack_pre_mg);
      }
    } else {
      // won't use grenades at this range
      const luck = roll();
      if (M_SlotsLeft(self) > 2) {
        if (luck < f(0.3)) use(carrier_move_attack_pre_mg);
        else if (luck < f(0.65) && !waiting()) {
          sys.sound(self, CHAN_WEAPON, sound.rail, 1, ATTN_NORM, 0);
          carrier_aim_at_enemy(self);
          use(carrier_move_attack_rail);
        } else use(carrier_move_spawn);
      } else {
        if (luck < f(0.45) || waiting()) use(carrier_move_attack_pre_mg);
        else carrier_rail(self, sys);
      }
    }
  } else if (enemy_below || enemy_inback) {
    use(carrier_move_attack_rocket);
  }
}

function carrier_attack_mg(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  M_SetAnimation(self, carrier_move_attack_mg, sys);
  self.monsterinfo.melee_debounce_time = timeAfter(sys, randomTime(sys, 1200, 2000) * 1000);
}

function carrier_reattack_mg(self: Entity, sys: EntitySystem): void {
  CarrierMachineGun(self, sys);

  CarrierCoopCheck(self, sys);
  if (self.enemy && visible(self, self.enemy, sys) && infront(self, self.enemy)) {
    if (sys.rng.frandom() < f(0.6)) {
      self.monsterinfo.melee_debounce_time =
        Math.round(((self.monsterinfo.melee_debounce_time ?? 0) + randomTime(sys, 250, 500)) * 1000) / 1000;
      M_SetAnimation(self, carrier_move_attack_mg, sys);
      return;
    } else if ((self.monsterinfo.melee_debounce_time ?? 0) > sys.timeSeconds) {
      M_SetAnimation(self, carrier_move_attack_mg, sys);
      return;
    }
  }

  M_SetAnimation(self, carrier_move_attack_post_mg, sys);
  self.monsterinfo.weapon_sound = 0;
  sys.sound(self, CHAN_BODY, sound.cg_down, 1, 0.5, 0);
}

function carrier_attack_gren(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  self.timestamp = sys.timeSeconds;
  M_SetAnimation(self, carrier_move_attack_gren, sys);
}

function carrier_reattack_gren(self: Entity, sys: EntitySystem): void {
  CarrierCoopCheck(self, sys);
  if (self.enemy && infront(self, self.enemy)) {
    // four grenades
    if (Math.round(self.timestamp * 1000) + 1300 > Math.round(sys.timeSeconds * 1000)) {
      M_SetAnimation(self, carrier_move_attack_gren, sys);
      return;
    }
  }
  M_SetAnimation(self, carrier_move_attack_post_gren, sys);
}

function carrier_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 5000);

  const pain = damage < 10 ? sound.pain3 : damage < 30 ? sound.pain1 : sound.pain2;
  sys.sound(self, CHAN_VOICE, pain, 1, ATTN_NONE, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  self.monsterinfo.weapon_sound = 0;

  let changed = false;
  if (damage >= 10) {
    if (damage < 30) {
      if (mod === DamageMod.CHAINFIST || sys.rng.frandom() < 0.5) {
        changed = true;
        M_SetAnimation(self, carrier_move_pain_light, sys);
      }
    } else {
      M_SetAnimation(self, carrier_move_pain_heavy, sys);
      changed = true;
    }
  }

  // if we changed frames, clean up our little messes
  if (changed) {
    self.monsterinfo.aiflags &= ~(AIFlags.HoldFrame | AIFlags.ManualSteering);
    self.yaw_speed = ORIG_YAW_SPEED;
  }
}

function carrier_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function carrier_dead(self: Entity, sys: EntitySystem): void {
  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.EXPLOSION1_BIG, self.origin);

  self.sound = 0;
  self.skin = Math.trunc(self.skin / 2);

  self.gravityVector = { ...self.gravityVector, z: -1 };

  const gib = (name: string, type: number, count?: number) => ({ name: `models/monsters/carrier/gibs/${name}.md2`, type, count });
  ThrowGibs(self, 500, [
    { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
    { count: 3, name: 'models/objects/gibs/sm_metal/tris.md2', type: GIB_METALLIC },
    gib('base', GIB_SKINNED),
    gib('chest', GIB_SKINNED | GIB_UPRIGHT),
    gib('gl', GIB_SKINNED),
    gib('lcg', GIB_SKINNED | GIB_UPRIGHT),
    gib('lwing', GIB_SKINNED | GIB_UPRIGHT),
    gib('rcg', GIB_SKINNED | GIB_UPRIGHT),
    gib('rwing', GIB_SKINNED | GIB_UPRIGHT),
    gib('spawner', GIB_SKINNED, 2),
    gib('thigh', GIB_SKINNED, 2),
    gib('head', GIB_SKINNED | GIB_METALLIC | GIB_HEAD),
  ], sys);
}

function carrier_die(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NONE, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = false;
  self.count = 0;
  M_SetAnimation(self, carrier_move_death, sys);
  self.velocity = { x: 0, y: 0, z: 0 };
  self.gravityVector = { ...self.gravityVector, z: f(self.gravityVector.z * f(0.01)) };
  self.monsterinfo.weapon_sound = 0;
}

function Carrier_CheckAttack(self: Entity, sys: EntitySystem): boolean {
  const enemy = self.enemy!;
  const enemy_infront = infront(self, enemy);
  const enemy_inback = inback(self, enemy);
  const enemy_below = below(self, enemy);

  // PMM - shoot out the back if appropriate
  if (enemy_inback || (!enemy_infront && enemy_below)) {
    // this is using wait because the attack is supposed to be independent
    if (sys.timeSeconds >= (self.monsterinfo.fire_wait ?? 0)) {
      self.monsterinfo.fire_wait = timeAfter(sys, CARRIER_ROCKET_TIME_MS);
      self.monsterinfo.attack?.(self, sys);
      self.monsterinfo.attack_state = sys.rng.frandom() < f(0.6) ? AttackState.Sliding : AttackState.Straight;
      return true;
    }
  }

  return M_CheckAttack_Base(self, sys, f(0.4), f(0.8), f(0.8), f(0.8), 0.5, 0);
}

function CarrierPrecache(sys: EntitySystem): void {
  for (const s of [
    'flyer/flysght1.wav', 'flyer/flysrch1.wav', 'flyer/flypain1.wav', 'flyer/flypain2.wav', 'flyer/flyatck2.wav', 'flyer/flyatck1.wav',
    'flyer/flydeth1.wav', 'flyer/flyatck3.wav', 'flyer/flyidle1.wav', 'weapons/rockfly.wav', 'infantry/infatck1.wav',
    'gunner/gunatck3.wav', 'weapons/grenlb1b.wav', 'tank/rocket.wav',
  ]) sys.soundIndex(s);

  for (const m of [
    'models/monsters/flyer/tris.md2', 'models/objects/rocket/tris.md2', 'models/objects/debris2/tris.md2',
    'models/objects/grenade/tris.md2', 'models/items/spawngro3/tris.md2', 'models/objects/gibs/sm_metal/tris.md2',
    'models/objects/gibs/gear/tris.md2',
  ]) sys.modelIndex(m);
}

/** QUAKED monster_carrier (1 .5 0) (-56 -56 -44) (56 56 44) Ambush Trigger_Spawn Sight */
export function SP_monster_carrier(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  for (const s of Object.values(sound)) sys.soundIndex(s);

  self.monsterinfo.engine_sound = sys.soundIndex('bosshovr/bhvengn1.wav');

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/carrier/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  for (const gib of ['base', 'chest', 'gl', 'head', 'lcg', 'lwing', 'rcg', 'rwing', 'spawner', 'thigh']) {
    sys.modelIndex(`models/monsters/carrier/gibs/${gib}.md2`);
  }

  self.mins = { x: -56, y: -56, z: -44 };
  self.maxs = { x: 56, y: 56, z: 44 };

  // 2000 - 4000 health
  self.health = Math.trunc(f(Math.max(2000, 2000 + 1000 * (sys.skill - 1)) * context.health_multiplier));
  // add health in coop (500 * skill)
  if (sys.coop) self.health += 500 * sys.skill;

  self.gib_health = -200;
  self.mass = 1000;

  self.yaw_speed = ORIG_YAW_SPEED;

  self.flags |= EntityFlags.ImmuneLaser;
  const mi = self.monsterinfo;
  mi.aiflags |= AIFlags.IgnoreShots;

  self.pain = SP_monster_carrier_pain(sys);
  self.die = SP_monster_carrier_die(sys);

  mi.melee = undefined;
  mi.stand = SP_monster_carrier_stand(sys);
  mi.walk = SP_monster_carrier_walk(sys);
  mi.run = SP_monster_carrier_run(sys);
  mi.attack = SP_monster_carrier_attack(sys);
  mi.sight = SP_monster_carrier_sight(sys);
  mi.checkattack = SP_monster_carrier_checkattack(sys);
  mi.setskin = carrier_setskin;
  sys.linkentity(self);

  M_SetAnimation(self, carrier_move_stand, sys);
  mi.scale = MODEL_SCALE;

  CarrierPrecache(sys);

  flymonster_start(self, sys);

  mi.attack_finished = 0;

  const keys = context.keyValues;
  const reinforcements = keys['reinforcements'] ?? default_reinforcements;
  mi.monster_slots = keys['monster_slots'] === undefined ? default_monster_slots_base : parseInt(keys['monster_slots'], 10) || 0;

  if (mi.monster_slots && reinforcements) {
    if (sys.skill) mi.monster_slots += Math.floor(f(mi.monster_slots * f(sys.skill / 2)));
    mi.reinforcements = M_SetupReinforcements(reinforcements, sys);
  }

  mi.aiflags |= AIFlags.AlternateFly;
  mi.fly_acceleration = 5;
  mi.fly_speed = 50;
  mi.fly_above = true;
  mi.fly_min_distance = 1000;
  mi.fly_max_distance = 1000;
}

export function registerCarrierSpawns(registry: SpawnRegistry): void {
  registry.register('monster_carrier', SP_monster_carrier);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_carrier_pain = bound('entities/monsters/rogue/carrier:SP_monster_carrier_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => carrier_pain(s, damage, mod, sys));
const SP_monster_carrier_die = bound('entities/monsters/rogue/carrier:SP_monster_carrier_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s) => carrier_die(s, sys));
const SP_monster_carrier_stand = bound('entities/monsters/rogue/carrier:SP_monster_carrier_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => carrier_stand(s, sys));
const SP_monster_carrier_walk = bound('entities/monsters/rogue/carrier:SP_monster_carrier_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => carrier_walk(s, sys));
const SP_monster_carrier_run = bound('entities/monsters/rogue/carrier:SP_monster_carrier_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => carrier_run(s, sys));
const SP_monster_carrier_attack = bound('entities/monsters/rogue/carrier:SP_monster_carrier_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => carrier_attack(s, sys));
const SP_monster_carrier_sight = bound('entities/monsters/rogue/carrier:SP_monster_carrier_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => sys.sound(s, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0));
const SP_monster_carrier_checkattack = bound('entities/monsters/rogue/carrier:SP_monster_carrier_checkattack', (sys: EntitySystem): NonNullable<MonsterInfo['checkattack']> => (s) => Carrier_CheckAttack(s, sys));

saveables('entities/monsters/rogue/carrier', { CarrierCoopCheck, CarrierGrenade, CarrierRocket, CarrierMachineGun, carrier_prep_spawn, carrier_spawn_check, carrier_ready_spawn, carrier_start_spawn, CarrierSpool, CarrierRail, CarrierSaveLoc, carrier_run, carrier_attack_mg, carrier_reattack_mg, carrier_attack_gren, carrier_reattack_gren, carrier_setskin, carrier_dead, SP_monster_carrier, carrier_move_stand, carrier_move_walk, carrier_move_run, carrier_move_attack_pre_mg, carrier_move_attack_mg, carrier_move_attack_post_mg, carrier_move_attack_pre_gren, carrier_move_attack_gren, carrier_move_attack_post_gren, carrier_move_attack_rocket, carrier_move_attack_rail, carrier_move_spawn, carrier_move_pain_heavy, carrier_move_pain_light, carrier_move_death });

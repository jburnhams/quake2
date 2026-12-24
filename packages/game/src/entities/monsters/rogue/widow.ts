import { saveableMap } from '../../../save/saveable.js';
/**
 * The Black Widow, ported whole from the rerelease m_rogue_widow.cpp: the blaster that follows her
 * enemy round, the rail gun, the kick, the stalkers she spawns, her powerups and the beam-out that
 * leaves her legs behind. Every move, frame function and random draw is the C's, in the C's order.
 */
import { ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { FoundTarget, M_CheckAttack_Base, ai_charge, ai_move, ai_run, ai_stand, ai_walk, coopSpawnTarget } from '../../../ai/g_ai.js';
import { AIFlags, AttackState } from '../../../ai/constants.js';
import { anglemodf, vectoyaw } from '../../../ai/m_move.js';
import { walkmonster_start } from '../../../ai/monsterStart.js';
import { PredictAim } from '../../../ai/rogue.js';
import { createGroundMonster, findSpawnPoint } from '../../../ai/spawn_utils.js';
import { DamageMod } from '../../../combat/damageMods.js';
import { fAngleVectors, fadd, flength, fnormalized, fscale, fsub, fvectoangles } from '../../../fvec.js';
import { MulticastType } from '../../../imports.js';
import { ItemId } from '../../../items/itemlist.js';
import { DeadFlag, Entity, EntityEffects, EntityFlags, MoveType, ServerFlags, Solid } from '../../entity.js';
import { fire_blaster2 } from '../../projectiles.js';
import type { SpawnContext, SpawnRegistry } from '../../spawn.js';
import { SpawnGrow_Spawn } from '../../spawngro.js';
import type { EntitySystem } from '../../system.js';
import { MZ2, monster_flash_offset } from '../flash.js';
import {
  M_AllowSpawn,
  M_SetAnimation,
  M_ShouldReactToPain,
  fire_hit,
  mframes,
  mmove,
  monster_fire_railgun,
  monster_muzzleflash,
  randomTime,
  timeAfter,
} from '../support.js';
import { Widowlegs_Spawn, projectSource2 } from './widowGibs.js';
import { saveables, bound, saveable } from '../../../save/saveable.js';
import type { PainCallback } from '../../entity.js';
import type { MonsterInfo } from '../../entity.js';

/** m_rogue_widow.h: the frames this file names. */
const FRAME = {
  idle01: 0, idle11: 10, walk01: 11, walk03: 13, walk04: 14, walk05: 15, walk08: 18, walk09: 19, walk10: 20, walk12: 22, walk13: 23,
  run01: 24, run08: 31, firea01: 32, firea09: 40, fireb01: 41, fireb09: 49, firec01: 50, firec09: 58, fired01: 59, fired02a: 61,
  fired03: 62, fired20: 79, fired21: 80, fired22: 81, spawn01: 82, spawn05: 86, spawn13: 94, spawn18: 99, pain01: 100, pain13: 112,
  pain201: 113, pain203: 115, transa01: 116, transa05: 120, transb01: 121, transb05: 125, transc01: 126, transc04: 129,
  death01: 130, death31: 160, kick01: 161, kick08: 168,
} as const;

const MODEL_SCALE = 2;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NONE = 0;
const ATTN_NORM = 1;

const RAIL_TIME_MS = 3000;
const BLASTER_TIME_MS = 2000;
const BLASTER2_DAMAGE = 10;
const WIDOW_RAIL_DAMAGE = 50;
const VARIANCE = 15;

const spawnpoints: Vec3[] = [
  { x: 30, y: 100, z: 16 },
  { x: 30, y: -100, z: 16 },
];
const beameffects: Vec3[] = [
  { x: Math.fround(12.58), y: Math.fround(-43.71), z: Math.fround(68.88) },
  { x: Math.fround(3.43), y: Math.fround(58.72), z: Math.fround(68.41) },
];
const sweep_angles = [32, 26, 20, 10, 0, -6.5, -13, -27, -41];

export const stalker_mins: Vec3 = { x: -28, y: -28, z: -18 };
export const stalker_maxs: Vec3 = { x: 28, y: 28, z: 18 };

const sound = {
  pain1: 'widow/bw1pain1.wav',
  pain2: 'widow/bw1pain2.wav',
  pain3: 'widow/bw1pain3.wav',
  rail: 'gladiator/railgun.wav',
};

const f = Math.fround;

/** shotsfired and widow_damage_multiplier, the file's globals. */
const globals = saveableMap('entities/monsters/rogue/widow:globals', new WeakMap<EntitySystem, { shotsfired: number; multiplier: number }>());
function widowGlobals(sys: EntitySystem) {
  let g = globals.get(sys);
  if (!g) globals.set(sys, (g = { shotsfired: 0, multiplier: 1 }));
  return g;
}

export const M_SlotsLeft = (self: Entity) => (self.monsterinfo.monster_slots ?? 0) - (self.monsterinfo.monster_used ?? 0);
export const realrange = (self: Entity, other: Entity) => flength(fsub(self.origin, other.origin));
const ms = (seconds: number) => Math.round(seconds * 1000);

/** G_ProjectSource, unscaled: up is the world's. */
export function projectSource(self: Entity, flash: number, forward: Vec3, right: Vec3): Vec3 {
  const o = monster_flash_offset[flash]!;
  const p = fadd(fadd(self.origin, fscale(forward, o.x)), fscale(right, o.y));
  return { ...p, z: f(p.z + o.z) };
}

function target_angle(self: Entity): number {
  let enemy_yaw = f(self.angles.y - vectoyaw(fsub(self.origin, self.enemy!.origin)));
  if (enemy_yaw < 0) enemy_yaw = f(enemy_yaw + 360);

  // this gets me 0 degrees = forward; positive is to right, negative to left
  return f(enemy_yaw - 180);
}

function WidowTorso(self: Entity, sys: EntitySystem): number {
  const enemy_yaw = target_angle(self);

  if (enemy_yaw >= 105) {
    M_SetAnimation(self, widow_move_attack_post_blaster_r, sys);
    self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    return 0;
  }

  if (enemy_yaw <= -75) {
    M_SetAnimation(self, widow_move_attack_post_blaster_l, sys);
    self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    return 0;
  }

  // fired03 for 95 and over, one frame on for each 10 degrees under
  for (let i = 0, limit = 95; limit >= -75; i++, limit -= 10) if (enemy_yaw >= limit) return FRAME.fired03 + i;
  return 0;
}

function WidowBlaster(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;

  const g = widowGlobals(sys);
  g.shotsfired++;
  const effect = g.shotsfired % 4 ? 0 : EntityEffects.Blaster;
  const fire = (start: Vec3, dir: Vec3, flash: number) => {
    fire_blaster2(sys, self, start, dir, BLASTER2_DAMAGE * g.multiplier, 1000, effect);
    monster_muzzleflash(self, start, flash, sys);
  };

  const { forward, right } = fAngleVectors(self.angles);
  if (self.frame >= FRAME.spawn05 && self.frame <= FRAME.spawn13) {
    // sweep
    const flash = MZ2.WIDOW_BLASTER_SWEEP1 + self.frame - FRAME.spawn05;
    const start = projectSource(self, flash, forward, right);
    const targ_angles = fvectoangles(fsub(self.enemy.origin, start));

    const vec = {
      x: f(self.angles.x + targ_angles.x),
      y: f(self.angles.y - sweep_angles[flash - MZ2.WIDOW_BLASTER_SWEEP1]!),
      z: self.angles.z,
    };

    fire(start, fAngleVectors(vec).forward, flash);
  } else if (self.frame >= FRAME.fired02a && self.frame <= FRAME.fired20) {
    self.monsterinfo.aiflags |= AIFlags.ManualSteering;

    self.monsterinfo.nextframe = WidowTorso(self, sys);
    if (!self.monsterinfo.nextframe) self.monsterinfo.nextframe = self.frame;

    const flash = self.frame === FRAME.fired02a ? MZ2.WIDOW_BLASTER_0 : MZ2.WIDOW_BLASTER_100 + self.frame - FRAME.fired03;
    const start = projectSource(self, flash, forward, right);

    let dir = PredictAim(sys, self, self.enemy, start, 1000, true, f(sys.rng.crandom() * f(0.1))).aimdir;

    // clamp it to within 10 degrees of the aiming angle (where she's facing)
    const angles = fvectoangles(dir);
    // give me 100 -> -70
    let aim_angle = 100 - 10 * (flash - MZ2.WIDOW_BLASTER_100);
    if (aim_angle <= 0) aim_angle += 360;
    let target = f(self.angles.y - angles.y);
    if (target <= 0) target = f(target + 360);

    const error = f(aim_angle - target);

    // positive error is to entity's left, aka positive direction in engine
    // unfortunately, I decided that for the aim_angle, positive was right.  *sigh*
    if (error > VARIANCE) dir = fAngleVectors({ ...angles, y: f(f(self.angles.y - aim_angle) + VARIANCE) }).forward;
    else if (error < -VARIANCE) dir = fAngleVectors({ ...angles, y: f(f(self.angles.y - aim_angle) - VARIANCE) }).forward;

    fire(start, dir, flash);
  } else if (self.frame >= FRAME.run01 && self.frame <= FRAME.run08) {
    const flash = MZ2.WIDOW_RUN_1 + self.frame - FRAME.run01;
    const start = projectSource(self, flash, forward, right);

    const target = fsub(self.enemy.origin, start);
    fire(start, fnormalized({ ...target, z: f(target.z + self.enemy.viewheight) }), flash);
  }
}

/** The stalker a widow puts down at one of her spawn points (WidowSpawn and Widow2Spawn). */
export function widowSpawnStalkers(self: Entity, points: Vec3[], sys: EntitySystem): void {
  for (const offset of points) {
    const startpoint = projectSource2(self, offset);

    const spawnpoint = findSpawnPoint(startpoint, stalker_mins, stalker_maxs, sys);
    if (!spawnpoint) continue;
    const ent = createGroundMonster(spawnpoint, self.angles, stalker_mins, stalker_maxs, 'monster_stalker', 256, sys);
    if (!ent) continue;

    self.monsterinfo.monster_used = (self.monsterinfo.monster_used ?? 0) + 1;
    ent.monsterinfo.commander = self;

    ent.nextthink = sys.timeSeconds;
    ent.think?.(ent, sys);

    ent.monsterinfo.aiflags |= AIFlags.SpawnedWidow | AIFlags.DoNotCount | AIFlags.IgnoreShots;

    const enemy = sys.coop ? coopSpawnTarget(ent, self.enemy, sys) : self.enemy;
    if (enemy && enemy.inUse && enemy.health > 0) {
      ent.enemy = enemy;
      FoundTarget(ent, sys);
      ent.monsterinfo.attack?.(ent, sys);
    }
  }
}

/** The spawn grows where the stalkers are about to appear. */
export function widowSpawnGrows(self: Entity, points: Vec3[], sys: EntitySystem): void {
  for (const offset of points) {
    const spawnpoint = findSpawnPoint(projectSource2(self, offset), stalker_mins, stalker_maxs, sys);
    if (!spawnpoint) continue;
    const radius = f(flength(fsub(stalker_maxs, stalker_mins)) * 0.5);
    SpawnGrow_Spawn(sys, fadd(spawnpoint, fadd(stalker_mins, stalker_maxs)), radius, f(radius * 2));
  }
}

function widow_spawn_check(self: Entity, sys: EntitySystem): void {
  WidowBlaster(self, sys);
  widowSpawnStalkers(self, spawnpoints, sys);
}

function widow_ready_spawn(self: Entity, sys: EntitySystem): void {
  WidowBlaster(self, sys);
  widowSpawnGrows(self, spawnpoints, sys);
}

function widow_step(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, 'widow/bwstep3.wav', 1, ATTN_NORM, 0);
}

const walkDists = [2.79, 2.77, 3.53, 3.97, 4.13, 4.09, 3.84, 3.62, 3.29, 6.08, 6.94, 5.73, 2.85].map(f);

const widow_move_stand = mmove(FRAME.idle01, FRAME.idle11, mframes(ai_stand, 0, {}, 11), null);
const widow_move_walk = mmove(FRAME.walk01, FRAME.walk13, mframes(ai_walk, walkDists, { 0: widow_step, 7: widow_step }), null);
const widow_move_run = mmove(FRAME.walk01, FRAME.walk13, mframes(ai_run, walkDists, { 0: widow_step, 7: widow_step }), null);

function widow_stepshoot(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, 'widow/bwstep2.wav', 1, ATTN_NORM, 0);
  WidowBlaster(self, sys);
}

const widow_move_run_attack = mmove(
  FRAME.run01, FRAME.run08,
  mframes(ai_charge, [13, 11.72, 18.04, 14.58, 13, 12.12, 19.63, 11.37].map(f), {
    0: widow_stepshoot, 1: WidowBlaster, 2: WidowBlaster, 3: WidowBlaster, 4: widow_stepshoot, 5: WidowBlaster, 6: WidowBlaster, 7: WidowBlaster,
  }),
  widow_run,
);

// These three allow specific entry into the run sequence
function widow_start_run_12(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, widow_move_run, sys);
  self.monsterinfo.nextframe = FRAME.walk12;
}

const widow_move_attack_pre_blaster = mmove(FRAME.fired01, FRAME.fired02a, mframes(ai_charge, 0, { 2: widow_attack_blaster }, 3), null);

// Loop this
const widow_move_attack_blaster = mmove(
  FRAME.fired02a, FRAME.fired20,
  mframes(ai_charge, 0, Object.fromEntries(Array.from({ length: 19 }, (_, i) => [i, widow_reattack_blaster])), 19),
  null,
);

const widow_move_attack_post_blaster = mmove(FRAME.fired21, FRAME.fired22, mframes(ai_charge, 0, {}, 2), widow_run);
const widow_move_attack_post_blaster_r = mmove(
  FRAME.transa01, FRAME.transa05, mframes(ai_charge, [-2, -10, -2, 0, 0], { 4: widow_start_run_12 }), null,
);
const widow_move_attack_post_blaster_l = mmove(
  FRAME.transb01, FRAME.transb05, mframes(ai_charge, [0, 14, -2, 10, 10], { 4: widow_start_run_12 }), null,
);

function WidowRail(self: Entity, sys: EntitySystem): void {
  const { forward, right } = fAngleVectors(self.angles);

  const move = self.monsterinfo.current_move;
  const flash = move === widow_move_attack_rail_l ? MZ2.WIDOW_RAIL_LEFT
    : move === widow_move_attack_rail_r ? MZ2.WIDOW_RAIL_RIGHT
    : MZ2.WIDOW_RAIL;

  const start = projectSource(self, flash, forward, right);

  // calc direction to where we targeted
  const dir = fnormalized(fsub(self.pos1, start));

  monster_fire_railgun(self, start, dir, WIDOW_RAIL_DAMAGE * widowGlobals(sys).multiplier, 100, flash, sys);
  self.timestamp = timeAfter(sys, RAIL_TIME_MS);
}

function WidowSaveLoc(self: Entity): void {
  const enemy = self.enemy;
  if (enemy) self.pos1 = { ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) }; // save for aiming the shot
}

function widow_start_rail(self: Entity): void {
  self.monsterinfo.aiflags |= AIFlags.ManualSteering;
}

function widow_rail_done(self: Entity): void {
  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
}

const widow_move_attack_pre_rail = mmove(
  FRAME.transc01, FRAME.transc04, mframes(ai_charge, 0, { 0: widow_start_rail, 3: widow_attack_rail }, 4), null,
);

const railFrames = () => mframes(ai_charge, [0, 0, 0, -10, 0, 0, 0, 0, 0], { 2: WidowSaveLoc, 3: WidowRail, 8: widow_rail_done });
const widow_move_attack_rail = mmove(FRAME.firea01, FRAME.firea09, railFrames(), widow_run);
const widow_move_attack_rail_r = mmove(FRAME.fireb01, FRAME.fireb09, railFrames(), widow_run);
const widow_move_attack_rail_l = mmove(FRAME.firec01, FRAME.firec09, railFrames(), widow_run);

function widow_attack_rail(self: Entity, sys: EntitySystem): void {
  const enemy_angle = target_angle(self);

  if (enemy_angle < -15) M_SetAnimation(self, widow_move_attack_rail_l, sys);
  else if (enemy_angle > 15) M_SetAnimation(self, widow_move_attack_rail_r, sys);
  else M_SetAnimation(self, widow_move_attack_rail, sys);
}

export function widow_start_spawn(self: Entity): void {
  self.monsterinfo.aiflags |= AIFlags.ManualSteering;
}

function widow_done_spawn(self: Entity): void {
  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
}

const widow_move_spawn = mmove(
  FRAME.spawn01, FRAME.spawn18,
  mframes(ai_charge, 0, {
    3: widow_start_spawn, 5: WidowBlaster, 6: widow_ready_spawn, 7: WidowBlaster, 8: WidowBlaster, 9: widow_spawn_check,
    10: WidowBlaster, 11: WidowBlaster, 12: WidowBlaster, 17: widow_done_spawn,
  }, 18),
  widow_run,
);

const widow_move_pain_heavy = mmove(FRAME.pain01, FRAME.pain13, mframes(ai_move, 0, {}, 13), widow_run);
const widow_move_pain_light = mmove(FRAME.pain201, FRAME.pain203, mframes(ai_move, 0, {}, 3), widow_run);

function spawn_out_start(self: Entity, sys: EntitySystem): void {
  beameffects.forEach((offset, i) => {
    const startpoint = projectSource2(self, offset);
    sys.multicast(startpoint, MulticastType.All, ServerCommand.temp_entity, TempEntity.WIDOWBEAMOUT, 20001 + i, startpoint);
  });

  sys.sound(self, CHAN_VOICE, 'misc/bwidowbeamout.wav', 1, ATTN_NORM, 0);
}

function spawn_out_do(self: Entity, sys: EntitySystem): void {
  for (const offset of beameffects) {
    const startpoint = projectSource2(self, offset);
    sys.multicast(startpoint, MulticastType.All, ServerCommand.temp_entity, TempEntity.WIDOWSPLASH, startpoint);
  }

  const startpoint = { ...self.origin, z: f(self.origin.z + 36) };
  sys.multicast(startpoint, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BOSSTPORT, startpoint);

  Widowlegs_Spawn(self.origin, self.angles, sys);

  sys.free(self);
}

const widow_move_death = mmove(FRAME.death01, FRAME.death31, mframes(ai_move, 0, { 9: spawn_out_start, 30: spawn_out_do }, 31), null);

function widow_attack_kick(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  // not as much kick if they're in the air .. makes it harder to land on her head
  const kick = self.enemy.groundentity ? 500 : 250;
  fire_hit(self, { x: 100, y: 0, z: 4 }, sys.rng.irandomRange(50, 56), kick, sys);
}

const widow_move_attack_kick = mmove(FRAME.kick01, FRAME.kick08, mframes(ai_move, 0, { 3: widow_attack_kick }, 8), widow_run);

function widow_stand(self: Entity, sys: EntitySystem): void {
  sys.soundIndex('widow/laugh.wav');
  sys.sound(self, CHAN_WEAPON, 'widow/laugh.wav', 1, ATTN_NORM, 0);
  M_SetAnimation(self, widow_move_stand, sys);
}

function widow_run(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? widow_move_stand : widow_move_run, sys);
}

function widow_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, widow_move_walk, sys);
}

function widow_attack(self: Entity, sys: EntitySystem): void {
  self.movetarget = null;

  const mi = self.monsterinfo;
  const blocked = !!(mi.aiflags & AIFlags.Blocked);
  mi.aiflags &= ~AIFlags.Blocked;
  const anger = !!(mi.aiflags & AIFlags.TargetAnger);
  mi.aiflags &= ~AIFlags.TargetAnger;

  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  // (the bad_area branch is for tesla danger zones, which the port's M_walkmove does not set)

  // frames walk13, walk01, walk02, walk03 are rail gun start frames
  // frames walk09, walk10, walk11, walk12 are spawn & blaster start frames
  const rail_frames = self.frame === FRAME.walk13 || (self.frame >= FRAME.walk01 && self.frame <= FRAME.walk03);
  const blaster_frames = self.frame >= FRAME.walk09 && self.frame <= FRAME.walk12;

  WidowCalcSlots(self, sys);

  const use = (m: typeof widow_move_spawn) => M_SetAnimation(self, m, sys);
  const rail = () => {
    sys.sound(self, CHAN_WEAPON, sound.rail, 1, ATTN_NORM, 0);
    use(widow_move_attack_pre_rail);
  };
  const now = ms(sys.timeSeconds);
  const railWaiting = () => now < ms(self.timestamp);
  const blasterReady = () => ms(mi.fire_wait ?? 0) + BLASTER_TIME_MS <= now;

  // if we can't see the target, spawn stuff regardless of frame
  if (mi.attack_state === AttackState.Blind && M_SlotsLeft(self) >= 2) {
    use(widow_move_spawn);
    return;
  }

  // accept bias towards spawning regardless of frame
  if (blocked && M_SlotsLeft(self) >= 2) {
    use(widow_move_spawn);
    return;
  }

  if (realrange(self, enemy) > 300 && !anger && sys.rng.frandom() < 0.5 && !blocked) {
    use(widow_move_run_attack);
    return;
  }

  if (blaster_frames) {
    if (M_SlotsLeft(self) >= 2) {
      use(widow_move_spawn);
      return;
    } else if (blasterReady()) {
      use(widow_move_attack_pre_blaster);
      return;
    }
  }

  if (rail_frames && !railWaiting()) rail();

  if (rail_frames || blaster_frames) return;

  const luck = sys.rng.frandom();
  if (M_SlotsLeft(self) >= 2) {
    if (luck <= f(0.4) && blasterReady()) use(widow_move_attack_pre_blaster);
    else if (luck <= f(0.7) && !railWaiting()) rail();
    else use(widow_move_spawn);
  } else {
    if (railWaiting()) use(widow_move_attack_pre_blaster);
    else if (luck <= 0.5 || now + BLASTER_TIME_MS >= ms(mi.fire_wait ?? 0)) rail();
    else use(widow_move_attack_pre_blaster); // holdout to blaster
  }
}

function widow_attack_blaster(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.fire_wait = timeAfter(sys, randomTime(sys, 1000, 3000) * 1000);
  M_SetAnimation(self, widow_move_attack_blaster, sys);
  self.monsterinfo.nextframe = WidowTorso(self, sys);
}

function widow_reattack_blaster(self: Entity, sys: EntitySystem): void {
  WidowBlaster(self, sys);

  // if WidowBlaster bailed us out of the frames, just bail
  const move = self.monsterinfo.current_move;
  if (move === widow_move_attack_post_blaster_l || move === widow_move_attack_post_blaster_r) return;

  // if we're not done with the attack, don't leave the sequence
  if (ms(self.monsterinfo.fire_wait ?? 0) >= ms(sys.timeSeconds)) return;

  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;

  M_SetAnimation(self, widow_move_attack_post_blaster, sys);
}

function widow_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 5000);

  const pain = damage < 15 ? sound.pain1 : damage < 75 ? sound.pain2 : sound.pain3;
  sys.sound(self, CHAN_VOICE, pain, 1, ATTN_NONE, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  self.monsterinfo.fire_wait = 0;

  if (damage >= 15) {
    const heavy = damage >= 75;
    const chance = heavy ? f(f(0.75) - f(f(0.1) * sys.skill)) : f(f(0.6) - f(f(0.2) * sys.skill));
    if (sys.skill < 3 && sys.rng.frandom() < chance) {
      M_SetAnimation(self, heavy ? widow_move_pain_heavy : widow_move_pain_light, sys);
      self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    }
  }
}

export function widow_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function widow_die(self: Entity, sys: EntitySystem): void {
  self.deadflag = DeadFlag.Dead;
  self.takedamage = false;
  self.count = 0;
  self.monsterinfo.quad_time = 0;
  self.monsterinfo.double_time = 0;
  self.monsterinfo.invincible_time = 0;
  M_SetAnimation(self, widow_move_death, sys);
}

function WidowPowerArmor(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  mi.power_armor_type = ItemId.IT_ITEM_POWER_SHIELD;
  // I don't like this, but it works
  if ((mi.power_armor_power ?? 0) <= 0) mi.power_armor_power = (mi.power_armor_power ?? 0) + 250 * sys.skill;
}

function WidowRespondPowerup(self: Entity, other: Entity, sys: EntitySystem): void {
  const g = widowGlobals(sys);
  const mi = self.monsterinfo;
  const client = other.client;
  const quad = (multiplier: number) => {
    mi.quad_time = client?.quad_time ?? 0;
    g.multiplier = multiplier;
  };
  const double = () => {
    mi.double_time = client?.double_time ?? 0;
    g.multiplier = 2;
  };

  if (other.effects & EntityEffects.Quad) {
    if (sys.skill === 1) {
      // WidowDouble with the quad's time
      mi.double_time = client?.quad_time ?? 0;
      g.multiplier = 2;
    } else if (sys.skill === 2) quad(4);
    else if (sys.skill === 3) {
      quad(4);
      WidowPowerArmor(self, sys);
    }
  } else if (other.effects & EntityEffects.Double) {
    if (sys.skill === 2) double();
    else if (sys.skill === 3) {
      double();
      WidowPowerArmor(self, sys);
    }
  } else g.multiplier = 1;

  if (other.effects & EntityEffects.Pent) {
    if (sys.skill === 1) WidowPowerArmor(self, sys);
    else if (sys.skill === 2) mi.invincible_time = client?.invincible_time ?? 0;
    else if (sys.skill === 3) {
      mi.invincible_time = client?.invincible_time ?? 0;
      WidowPowerArmor(self, sys);
    }
  }
}

export function WidowPowerups(self: Entity, sys: EntitySystem): void {
  if (!sys.coop) {
    WidowRespondPowerup(self, self.enemy!, sys);
    return;
  }
  // in coop, check for pents, then quads, then doubles
  const players: Entity[] = [];
  sys.forEachEntity((e) => {
    if (e.client) players.push(e);
  });
  for (const effect of [EntityEffects.Pent, EntityEffects.Quad, EntityEffects.Double]) {
    const player = players.find((p) => p.effects & effect);
    if (player) {
      WidowRespondPowerup(self, player, sys);
      return;
    }
  }
}

function Widow_CheckAttack(self: Entity, sys: EntitySystem): boolean {
  if (!self.enemy) return false;

  WidowPowerups(self, sys);

  if (self.monsterinfo.current_move === widow_move_run) {
    // if we're in run, make sure we're in a good frame for attacking before doing anything else
    // frames 1,2,3,9,10,11,13 good to fire
    if ((self.frame >= FRAME.walk04 && self.frame <= FRAME.walk08) || self.frame === FRAME.walk12) return false;
  }

  // give a LARGE bias to spawning things when we have room
  // use AI_BLOCKED as a signal to attack to spawn
  if (sys.rng.frandom() < f(0.8) && M_SlotsLeft(self) >= 2 && realrange(self, self.enemy) > 150) {
    self.monsterinfo.aiflags |= AIFlags.Blocked;
    self.monsterinfo.attack_state = AttackState.Missile;
    return true;
  }

  return M_CheckAttack_Base(self, sys, f(0.4), f(0.8), f(0.7), f(0.6), 0.5, 0);
}

function widow_blocked(self: Entity, sys: EntitySystem): boolean {
  // if we get blocked while we're in our run/attack mode, turn on a meaningless (in this context) AI flag,
  // and call attack to get a new attack sequence.
  if (self.monsterinfo.current_move === widow_move_run_attack) {
    self.monsterinfo.aiflags |= AIFlags.TargetAnger;
    if (self.monsterinfo.checkattack?.(self, sys)) self.monsterinfo.attack?.(self, sys);
    else self.monsterinfo.run?.(self, sys);
    return true;
  }

  return false;
}

export function WidowCalcSlots(self: Entity, sys: EntitySystem): void {
  let slots = sys.skill === 2 ? 4 : sys.skill === 3 ? 6 : 3;
  if (sys.coop) {
    let players = 0;
    sys.forEachEntity((e) => {
      if (e.client) players++;
    });
    slots = Math.min(6, slots + sys.skill * (players - 1));
  }
  self.monsterinfo.monster_slots = slots;
}

function WidowPrecache(sys: EntitySystem): void {
  // cache in all of the stalker stuff, widow stuff, spawngro stuff, gibs
  for (const s of [
    'stalker/pain.wav', 'stalker/death.wav', 'stalker/sight.wav', 'stalker/melee1.wav', 'stalker/melee2.wav', 'stalker/idle.wav',
    'tank/tnkatck3.wav',
  ]) sys.soundIndex(s);
  sys.modelIndex('models/objects/laser/tris.md2');
  for (const m of [
    'monsters/stalker', 'items/spawngro3', 'objects/gibs/sm_metal', 'objects/gibs/gear',
    'monsters/blackwidow/gib1', 'monsters/blackwidow/gib2', 'monsters/blackwidow/gib3', 'monsters/blackwidow/gib4',
    'monsters/blackwidow2/gib1', 'monsters/blackwidow2/gib2', 'monsters/blackwidow2/gib3', 'monsters/blackwidow2/gib4',
    'monsters/legs',
  ]) sys.modelIndex(`models/${m}/tris.md2`);
  for (const s of ['misc/bwidowbeamout.wav', 'misc/bigtele.wav', 'widow/bwstep3.wav', 'widow/bwstep2.wav', 'widow/bwstep1.wav']) {
    sys.soundIndex(s);
  }
}

/** QUAKED monster_widow (1 .5 0) (-40 -40 0) (40 40 144) Ambush Trigger_Spawn Sight */
export function SP_monster_widow(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  for (const s of Object.values(sound)) sys.soundIndex(s);

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/blackwidow/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -40, y: -40, z: 0 };
  self.maxs = { x: 40, y: 40, z: 144 };

  self.health = Math.trunc(f((2000 + 1000 * sys.skill) * context.health_multiplier));
  if (sys.coop) self.health += 500 * sys.skill;
  self.gib_health = -5000;
  self.mass = 1500;

  const mi = self.monsterinfo;
  if (sys.skill === 3) {
    if (context.keyValues['power_armor_type'] === undefined) mi.power_armor_type = ItemId.IT_ITEM_POWER_SHIELD;
    if (context.keyValues['power_armor_power'] === undefined) mi.power_armor_power = 500;
  }

  self.yaw_speed = 30;

  self.flags |= EntityFlags.ImmuneLaser;
  mi.aiflags |= AIFlags.IgnoreShots;

  self.pain = SP_monster_widow_pain(sys);
  self.die = SP_monster_widow_die(sys);

  mi.melee = SP_monster_widow_melee(sys);
  mi.stand = SP_monster_widow_stand(sys);
  mi.walk = SP_monster_widow_walk(sys);
  mi.run = SP_monster_widow_run(sys);
  mi.attack = SP_monster_widow_attack(sys);
  mi.search = SP_monster_widow_search;
  mi.checkattack = SP_monster_widow_checkattack(sys);
  mi.sight = SP_monster_widow_sight;
  mi.setskin = widow_setskin;
  mi.blocked = SP_monster_widow_blocked(sys);

  sys.linkentity(self);

  M_SetAnimation(self, widow_move_stand, sys);
  mi.scale = MODEL_SCALE;

  WidowPrecache(sys);
  WidowCalcSlots(self, sys);
  widowGlobals(sys).multiplier = 1;

  walkmonster_start(self, sys);
}

export function registerWidowSpawns(registry: SpawnRegistry): void {
  registry.register('monster_widow', SP_monster_widow);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_widow_pain = bound('entities/monsters/rogue/widow:SP_monster_widow_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => widow_pain(s, damage, mod, sys));
const SP_monster_widow_die = bound('entities/monsters/rogue/widow:SP_monster_widow_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s) => widow_die(s, sys));
const SP_monster_widow_melee = bound('entities/monsters/rogue/widow:SP_monster_widow_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => M_SetAnimation(s, widow_move_attack_kick, sys));
const SP_monster_widow_stand = bound('entities/monsters/rogue/widow:SP_monster_widow_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => widow_stand(s, sys));
const SP_monster_widow_walk = bound('entities/monsters/rogue/widow:SP_monster_widow_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => widow_walk(s, sys));
const SP_monster_widow_run = bound('entities/monsters/rogue/widow:SP_monster_widow_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => widow_run(s, sys));
const SP_monster_widow_attack = bound('entities/monsters/rogue/widow:SP_monster_widow_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => widow_attack(s, sys));
const SP_monster_widow_search = saveable<NonNullable<MonsterInfo['search']>>('entities/monsters/rogue/widow:SP_monster_widow_search', () => {});
const SP_monster_widow_checkattack = bound('entities/monsters/rogue/widow:SP_monster_widow_checkattack', (sys: EntitySystem): NonNullable<MonsterInfo['checkattack']> => (s) => Widow_CheckAttack(s, sys));
const SP_monster_widow_sight = saveable<NonNullable<MonsterInfo['sight']>>('entities/monsters/rogue/widow:SP_monster_widow_sight', (s) => {
    s.monsterinfo.fire_wait = 0;
  });
const SP_monster_widow_blocked = bound('entities/monsters/rogue/widow:SP_monster_widow_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s) => widow_blocked(s, sys));

saveables('entities/monsters/rogue/widow', { WidowBlaster, widow_spawn_check, widow_ready_spawn, widow_step, widow_stepshoot, widow_start_run_12, WidowRail, WidowSaveLoc, widow_start_rail, widow_rail_done, widow_attack_rail, widow_start_spawn, widow_done_spawn, spawn_out_start, spawn_out_do, widow_attack_kick, widow_run, widow_attack_blaster, widow_reattack_blaster, widow_setskin, SP_monster_widow, widow_move_stand, widow_move_walk, widow_move_run, widow_move_run_attack, widow_move_attack_pre_blaster, widow_move_attack_blaster, widow_move_attack_post_blaster, widow_move_attack_post_blaster_r, widow_move_attack_post_blaster_l, widow_move_attack_pre_rail, widow_move_attack_rail, widow_move_attack_rail_r, widow_move_attack_rail_l, widow_move_spawn, widow_move_pain_heavy, widow_move_pain_light, widow_move_death, widow_move_attack_kick });

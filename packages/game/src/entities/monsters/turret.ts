/**
 * The defence turret, ported whole from the rerelease m_rogue_turret.cpp: the wall gun with its
 * blaster, machinegun or rocket, blind fire, laser sight and the wall units that slide out when used.
 * Every move, frame function and random draw is the C's, in the C's order.
 */
import {
  CONTENTS_LAVA, CONTENTS_MONSTER, CONTENTS_PLAYER, CONTENTS_SLIME, CONTENTS_SOLID, CONTENTS_WINDOW, MASK_PROJECTILE, MASK_SOLID,
  RenderFx, ServerCommand, TempEntity, type Vec3,
} from '@quake2ts/shared';
import { FindTarget, ai_run, ai_stand, ai_walk, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState } from '../../ai/constants.js';
import { anglemodf } from '../../ai/m_move.js';
import { stationarymonster_start } from '../../ai/monsterStart.js';
import { PredictAim } from '../../ai/rogue.js';
import { fAngleVectors, fadd, fdot, flength, fnormalized, fscale, fsub, fvectoangles } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { ItemId } from '../../items/itemlist.js';
import { Entity, EntityEffects, EntityFlags, MoveType, ServerFlags, Solid } from '../entity.js';
import { moveCalc, moveinfo } from '../movers.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { MZ2 } from './flash.js';
import {
  DEFAULT_BULLET_HSPREAD,
  DEFAULT_BULLET_VSPREAD,
  GIB_DEBRIS,
  GIB_HEAD,
  GIB_METALLIC,
  GIB_SKINNED,
  M_AllowSpawn,
  M_SetAnimation,
  ThrowGib,
  ThrowGibs,
  mframes,
  mmove,
  monster_fire_blaster,
  monster_fire_bullet,
  monster_fire_rocket,
  randomTime,
  timeAfter,
} from './support.js';
import { saveables, bound, saveable } from '../../save/saveable.js';
import type { MonsterInfo } from '../entity.js';
import type { PainCallback } from '../entity.js';

/** m_rogue_turret.h */
const FRAME = { stand01: 0, stand02: 1, active01: 2, run01: 8, run02: 9, pow01: 10, pow04: 13 } as const;

const MODEL_SCALE = 3.5;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;

const SPAWNFLAG_TURRET_BLASTER = 0x0008;
const SPAWNFLAG_TURRET_MACHINEGUN = 0x0010;
const SPAWNFLAG_TURRET_ROCKET = 0x0020;
const SPAWNFLAG_TURRET_HEATBEAM = 0x0040;
const SPAWNFLAG_TURRET_WEAPONCHOICE =
  SPAWNFLAG_TURRET_HEATBEAM | SPAWNFLAG_TURRET_ROCKET | SPAWNFLAG_TURRET_MACHINEGUN | SPAWNFLAG_TURRET_BLASTER;
const SPAWNFLAG_TURRET_WALL_UNIT = 0x0080;
const SPAWNFLAG_TURRET_NO_LASERSIGHT = 1 << 18;

const TURRET_BLASTER_DAMAGE = 8;
const TURRET_BULLET_DAMAGE = 2;

const sound = { moved: 'turret/moved.wav', moving: 'turret/moving.wav' };

const f = Math.fround;

function turret_free_lasersight(self: Entity, sys: EntitySystem): void {
  if (self.target_ent) {
    sys.free(self.target_ent);
    self.target_ent = null;
  }
}

const clamp = (v: number, lo: number, hi: number) => (v > hi ? hi : v < lo ? lo : v);

function TurretAim(self: Entity, sys: EntitySystem): void {
  if (!self.enemy || self.enemy === sys.world) {
    if (!FindTarget(self, sys)) return;
  }

  // if turret is still in inactive mode, ready the gun, but don't aim
  if (self.frame < FRAME.active01) {
    turret_ready_gun(self, sys);
    return;
  }
  // if turret is still readying, don't aim.
  if (self.frame < FRAME.run01) return;

  const enemy = self.enemy!;
  let end: Vec3;
  // PMM - blindfire aiming here
  if (self.monsterinfo.current_move === turret_move_fire_blind) {
    const t = self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 };
    end = { ...t, z: f(t.z + (enemy.origin.z < t.z ? enemy.viewheight + 10 : f(enemy.mins.z - 10))) };
  } else {
    end = { ...enemy.origin };
    if (enemy.client) end = { ...end, z: f(end.z + enemy.viewheight) };
  }

  const ang = fvectoangles(fsub(end, self.origin));

  // Clamp first
  let idealPitch = ang.x;
  let idealYaw = ang.y;

  const orientation = Math.trunc(self.move_origin.y);
  switch (orientation) {
    case -1: // up
      if (idealPitch < -90) idealPitch = f(idealPitch + 360);
      if (idealPitch > -5) idealPitch = -5;
      break;
    case -2: // down
      if (idealPitch > -90) idealPitch = f(idealPitch - 360);
      if (idealPitch < -355) idealPitch = -355;
      else if (idealPitch > -185) idealPitch = -185;
      break;
    case 0: // +X
      if (idealPitch < -180) idealPitch = f(idealPitch + 360);
      idealPitch = clamp(idealPitch, -85, 85);
      if (idealYaw > 180) idealYaw = f(idealYaw - 360);
      idealYaw = clamp(idealYaw, -85, 85);
      break;
    case 90: // +Y
      if (idealPitch < -180) idealPitch = f(idealPitch + 360);
      idealPitch = clamp(idealPitch, -85, 85);
      if (idealYaw > 270) idealYaw = f(idealYaw - 360);
      idealYaw = clamp(idealYaw, 5, 175);
      break;
    case 180: // -X
      if (idealPitch < -180) idealPitch = f(idealPitch + 360);
      idealPitch = clamp(idealPitch, -85, 85);
      idealYaw = clamp(idealYaw, 95, 265);
      break;
    case 270: // -Y
      if (idealPitch < -180) idealPitch = f(idealPitch + 360);
      idealPitch = clamp(idealPitch, -85, 85);
      if (idealYaw < 90) idealYaw = f(idealYaw + 360);
      idealYaw = clamp(idealYaw, 185, 355);
      break;
  }

  // adjust pitch
  let current = self.angles.x;
  const speed = f(self.yaw_speed / Math.trunc(Math.round(1 / sys.frameTimeSeconds) / 10));

  if (idealPitch !== current) {
    let move = f(idealPitch - current);
    while (move >= 360) move = f(move - 360);
    if (move >= 90) move = f(move - 360);
    while (move <= -360) move = f(move + 360);
    if (move <= -90) move = f(move + 360);
    move = clamp(move, -speed, speed);
    self.angles = { ...self.angles, x: anglemodf(f(current + move)) };
  }

  // adjust yaw
  current = self.angles.y;

  if (idealYaw !== current) {
    let move = f(idealYaw - current);
    if (move >= 180) move = f(move - 360);
    if (move <= -180) move = f(move + 360);
    move = clamp(move, -speed, speed);
    self.angles = { ...self.angles, y: anglemodf(f(current + move)) };
  }

  if (self.spawnflags & SPAWNFLAG_TURRET_NO_LASERSIGHT) return;

  // Paril: improved turrets; draw lasersight
  if (!self.target_ent) {
    const laser = sys.spawn();
    laser.modelindex = 1; // MODELINDEX_WORLD
    laser.renderfx = RenderFx.Beam;
    laser.frame = 1;
    laser.skin = 0xf0f0f0f0 | 0;
    laser.classname = 'turret_lasersight';
    laser.origin = { ...self.origin };
    self.target_ent = laser;
  }

  let { forward } = fAngleVectors(self.angles);
  let point = fadd(self.origin, fscale(forward, 8192));
  let tr = sys.trace(self.origin, null, null, point, self, MASK_SOLID);

  const scan_range = visible(self, enemy, sys) ? 12 : 64;

  const time = f(sys.timeSeconds);
  const jittered = {
    x: f(tr.endpos.x + f(f(Math.sin(f(time + self.index))) * scan_range)),
    y: f(tr.endpos.y + f(f(Math.cos(f(f(time - self.index) * 3))) * scan_range)),
    z: f(tr.endpos.z + f(f(Math.sin(f(f(time - self.index) * 2.5))) * scan_range)),
  };

  forward = fnormalized(fsub(jittered, self.origin));
  point = fadd(self.origin, fscale(forward, 8192));
  tr = sys.trace(self.origin, null, null, point, self, MASK_SOLID);

  self.target_ent.old_origin = { ...tr.endpos };
  sys.linkentity(self.target_ent);
}

const turret_move_stand = mmove(FRAME.stand01, FRAME.stand02, mframes(ai_stand, 0, {}, 2), null);

function turret_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, turret_move_stand, sys);
  turret_free_lasersight(self, sys);
}

const turret_move_ready_gun = mmove(FRAME.active01, FRAME.run01, mframes(ai_stand, 0, {}, 7), turret_run);

function turret_ready_gun(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.current_move !== turret_move_ready_gun) {
    M_SetAnimation(self, turret_move_ready_gun, sys);
    self.monsterinfo.weapon_sound = sys.soundIndex(sound.moving);
  }
}

const turret_move_seek = mmove(FRAME.run01, FRAME.run02, mframes(ai_walk, 0, { 0: TurretAim, 1: TurretAim }, 2), null);

function turret_walk(self: Entity, sys: EntitySystem): void {
  if (self.frame < FRAME.run01) turret_ready_gun(self, sys);
  else M_SetAnimation(self, turret_move_seek, sys);
}

const turret_move_run = mmove(FRAME.run01, FRAME.run02, mframes(ai_run, 0, { 0: TurretAim, 1: TurretAim }, 2), turret_run);

function turret_run(self: Entity, sys: EntitySystem): void {
  if (self.frame < FRAME.run01) {
    turret_ready_gun(self, sys);
    return;
  }
  self.monsterinfo.high_tick_rate = true;
  M_SetAnimation(self, turret_move_run, sys);

  if (self.monsterinfo.weapon_sound) {
    self.monsterinfo.weapon_sound = 0;
    sys.sound(self, CHAN_WEAPON, sound.moved, 1, ATTN_NORM, 0);
  }
}

const rocketSpeedOf = (self: Entity) =>
  self.spawnflags & SPAWNFLAG_TURRET_ROCKET ? 650 : self.spawnflags & SPAWNFLAG_TURRET_BLASTER ? 800 : 0;

/** dir.dot(forward) against 0.98: is the turret pointing at `at`? */
function turret_pointing_at(self: Entity, at: Vec3): boolean {
  const dir = fnormalized(fsub(at, self.origin));
  return fdot(dir, fAngleVectors(self.angles).forward) >= f(0.98);
}

function TurretFire(self: Entity, sys: EntitySystem): void {
  TurretAim(self, sys);

  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  const lost = !!(self.monsterinfo.aiflags & AIFlags.LostSight);
  let end: Vec3 = { ...(lost ? (self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 }) : enemy.origin) };
  if (!turret_pointing_at(self, end)) return;

  sys.rng.frandom(); // chance, drawn and unused

  const rocketSpeed = rocketSpeedOf(self);

  if (!(self.spawnflags & SPAWNFLAG_TURRET_MACHINEGUN) && !visible(self, enemy, sys)) return;

  const start = { ...self.origin };

  // aim for the head.
  if (!lost) end = { ...end, z: f(end.z + (enemy.client ? enemy.viewheight : 22)) };

  let dir = fsub(end, start);
  const dist = flength(dir);

  // check for predictive fire
  // Paril: adjusted to be a bit more fair
  if (!lost) {
    // on harder difficulties, randomly fire directly at enemy
    // more often; makes them more unpredictable
    if (self.spawnflags & SPAWNFLAG_TURRET_MACHINEGUN) dir = PredictAim(sys, self, enemy, start, 0, true, f(0.3)).aimdir;
    else if (sys.rng.frandom() < f(sys.skill / 5)) {
      const a = f(sys.rng.frandomMax(f(3 - sys.skill)) / 3);
      const b = sys.rng.frandomMax(f(f(0.05) * f(3 - sys.skill)));
      dir = PredictAim(sys, self, enemy, start, rocketSpeed, true, f(a - b)).aimdir;
    }
  }

  dir = fnormalized(dir);
  const trace = sys.trace(start, null, null, end, self, MASK_PROJECTILE);
  if (trace.ent !== enemy && (trace.ent ?? sys.world) !== sys.world) return;

  const mi = self.monsterinfo;
  if (self.spawnflags & SPAWNFLAG_TURRET_BLASTER) {
    monster_fire_blaster(self, start, dir, TURRET_BLASTER_DAMAGE, rocketSpeed, MZ2.TURRET_BLASTER, EntityEffects.Blaster, sys);
  } else if (self.spawnflags & SPAWNFLAG_TURRET_MACHINEGUN) {
    if (!(mi.aiflags & AIFlags.HoldFrame)) {
      mi.aiflags |= AIFlags.HoldFrame;
      mi.duck_wait_time = timeAfter(sys, 2000 + Math.trunc(f(sys.rng.frandomMax(sys.skill) * 1000)));
      mi.next_duck_time = timeAfter(sys, 1000);
      sys.sound(self, CHAN_VOICE, 'weapons/chngnu1a.wav', 1, ATTN_NORM, 0);
    } else {
      if ((mi.next_duck_time ?? 0) < sys.timeSeconds && (mi.melee_debounce_time ?? 0) <= sys.timeSeconds) {
        monster_fire_bullet(self, start, dir, TURRET_BULLET_DAMAGE, 0, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, MZ2.TURRET_MACHINEGUN, sys);
        mi.melee_debounce_time = timeAfter(sys, 100);
      }
      if ((mi.duck_wait_time ?? 0) < sys.timeSeconds) mi.aiflags &= ~AIFlags.HoldFrame;
    }
  } else if (self.spawnflags & SPAWNFLAG_TURRET_ROCKET) {
    if (f(dist * trace.fraction) > 72) monster_fire_rocket(self, start, dir, 40, rocketSpeed, MZ2.TURRET_ROCKET, sys);
  }
}

// PMM
function TurretFireBlind(self: Entity, sys: EntitySystem): void {
  TurretAim(self, sys);

  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  const target = self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 };
  if (!turret_pointing_at(self, target)) return;

  const rocketSpeed = rocketSpeedOf(self);

  const start = { ...self.origin };
  const end = { ...target, z: f(target.z + (enemy.origin.z < target.z ? enemy.viewheight + 10 : f(enemy.mins.z - 10))) };
  const dir = fnormalized(fsub(end, start));

  if (self.spawnflags & SPAWNFLAG_TURRET_BLASTER) {
    monster_fire_blaster(self, start, dir, TURRET_BLASTER_DAMAGE, rocketSpeed, MZ2.TURRET_BLASTER, EntityEffects.Blaster, sys);
  } else if (self.spawnflags & SPAWNFLAG_TURRET_ROCKET) {
    monster_fire_rocket(self, start, dir, 40, rocketSpeed, MZ2.TURRET_ROCKET, sys);
  }
}

const turret_move_fire = mmove(FRAME.pow01, FRAME.pow04, mframes(ai_run, 0, { 0: TurretFire, 1: TurretAim, 2: TurretAim, 3: TurretAim }, 4), turret_run);

// the blind frames need to aim first
const turret_move_fire_blind = mmove(
  FRAME.pow01, FRAME.pow04, mframes(ai_run, 0, { 0: TurretAim, 1: TurretAim, 2: TurretAim, 3: TurretFireBlind }, 4), turret_run,
);

function turret_attack(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  if (self.frame < FRAME.run01) {
    turret_ready_gun(self, sys);
  } else if (mi.attack_state !== AttackState.Blind) {
    M_SetAnimation(self, turret_move_fire, sys);
  } else {
    // setup shot probabilities
    const delay = mi.blind_fire_delay ?? 0;
    const chance = delay < 1 ? 1 : delay < 7.5 ? f(0.4) : f(0.1);

    const r = sys.rng.frandom();

    // minimum of 3 seconds, plus 0-4, after the shots are done
    mi.blind_fire_delay = Math.round((delay + randomTime(sys, 3400, 7400)) * 1000) / 1000;
    // don't shoot at the origin
    const t = mi.blind_fire_target;
    if (!t || (!t.x && !t.y && !t.z)) return;

    // don't shoot if the dice say not to
    if (r > chance) return;

    M_SetAnimation(self, turret_move_fire_blind, sys);
  }
}

function turret_die(self: Entity, damage: number, sys: EntitySystem): void {
  const { forward } = fAngleVectors(self.angles);
  self.origin = fadd(self.origin, fscale(forward, 1));

  const debris = [{ count: 2, name: 'models/objects/debris1/tris.md2', type: GIB_METALLIC | GIB_DEBRIS }];
  ThrowGibs(self, 2, debris, sys);
  ThrowGibs(self, 1, debris, sys);

  sys.multicast(self.origin, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.PLAIN_EXPLOSION, self.origin);

  const base = self.teamchain;
  if (base) {
    base.solid = Solid.Not;
    base.takedamage = false;
    base.movetype = MoveType.None;
    base.teammaster = base;
    base.teamchain = null;
    base.flags &= ~EntityFlags.TeamSlave;
    base.flags |= EntityFlags.TeamMaster;
    sys.linkentity(base);

    self.teammaster = self.teamchain = null;
    self.flags &= ~(EntityFlags.TeamSlave | EntityFlags.TeamMaster);
  }

  if (self.target) sys.useTargets(self, self.enemy && self.enemy.inUse ? self.enemy : self);

  turret_free_lasersight(self, sys);

  const gib = ThrowGib(
    self, 'models/monsters/turret/tris.md2', damage, GIB_SKINNED | GIB_METALLIC | GIB_HEAD | GIB_DEBRIS, self.scale, sys,
  );
  if (gib) gib.frame = 14;
}

function turret_wall_spawn(turret: Entity, sys: EntitySystem): void {
  const ent = sys.spawn();
  ent.origin = { ...turret.origin };
  ent.angles = { ...turret.angles };

  let angle = Math.trunc(ent.angles.y);
  if (ent.angles.x === 90) angle = -1;
  else if (ent.angles.x === 270) angle = -2;
  const boxes: Record<number, [number, number, number, number, number, number]> = {
    [-1]: [-16, -16, -8, 16, 16, 0],
    [-2]: [-16, -16, 0, 16, 16, 8],
    0: [-8, -16, -16, 0, 16, 16],
    90: [-16, -8, -16, 16, 0, 16],
    180: [0, -16, -16, 8, 16, 16],
    270: [-16, 0, -16, 16, 8, 16],
  };
  const box = boxes[angle];
  if (box) {
    ent.mins = { x: box[0], y: box[1], z: box[2] };
    ent.maxs = { x: box[3], y: box[4], z: box[5] };
  }

  ent.movetype = MoveType.Push;
  ent.solid = Solid.Not;

  ent.teammaster = turret;
  turret.flags |= EntityFlags.TeamMaster;
  turret.teammaster = turret;
  turret.teamchain = ent;
  ent.teamchain = null;
  ent.flags |= EntityFlags.TeamSlave;
  ent.owner = turret;

  ent.modelindex = sys.modelIndex('models/monsters/turretbase/tris.md2');

  sys.linkentity(ent);
}

function turret_monsterinfo(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  mi.stand = turret_monsterinfo_stand(sys);
  mi.walk = turret_monsterinfo_walk(sys);
  mi.run = turret_monsterinfo_run(sys);
  mi.dodge = undefined;
  mi.attack = turret_monsterinfo_attack(sys);
  mi.melee = undefined;
  mi.sight = turret_monsterinfo_sight;
  mi.search = turret_monsterinfo_search;
}

// the wall section calls this too when it stops moving
function turret_wake(ent: Entity, sys: EntitySystem): void {
  if (ent.flags & EntityFlags.TeamSlave) {
    ent.sound = 0;
    return;
  }

  turret_monsterinfo(ent, sys);
  M_SetAnimation(ent, turret_move_stand, sys);
  ent.takedamage = true;
  ent.movetype = MoveType.None;
  // prevent counting twice
  ent.monsterinfo.aiflags |= AIFlags.DoNotCount;

  sys.linkentity(ent);

  stationarymonster_start(ent, sys);

  if (ent.spawnflags & SPAWNFLAG_TURRET_MACHINEGUN) ent.skin = 1;
  else if (ent.spawnflags & SPAWNFLAG_TURRET_ROCKET) ent.skin = 2;

  // but we do want the death to count
  ent.monsterinfo.aiflags &= ~AIFlags.DoNotCount;
}

function turret_activate(self: Entity, sys: EntitySystem): void {
  self.movetype = MoveType.Push;
  if (!self.speed) self.speed = 15;
  const start = (ent: Entity) => {
    const info = moveinfo(ent);
    info.speed = info.accel = info.decel = ent.speed;
  };
  start(self);

  let forward: Vec3 = { x: 0, y: 0, z: 0 };
  if (self.angles.x === 270) forward = { x: 0, y: 0, z: 1 };
  else if (self.angles.x === 90) forward = { x: 0, y: 0, z: -1 };
  else if (self.angles.y === 0) forward = { x: 1, y: 0, z: 0 };
  else if (self.angles.y === 90) forward = { x: 0, y: 1, z: 0 };
  else if (self.angles.y === 180) forward = { x: -1, y: 0, z: 0 };
  else if (self.angles.y === 270) forward = { x: 0, y: -1, z: 0 };

  // start up the turret
  const wake = turretWakeDone(sys);
  moveCalc(self, fadd(self.origin, fscale(forward, 32)), wake, sys);

  const base = self.teamchain;
  if (base) {
    base.movetype = MoveType.Push;
    base.speed = self.speed;
    start(base);

    // start up the wall section
    moveCalc(base, fadd(base.origin, fscale(forward, 32)), wake, sys);

    base.sound = sys.soundIndex(sound.moving);
    base.loop_attenuation = ATTN_NORM;
  }
}

// PMM
// checkattack .. ignore range, just attack if available
function turret_checkattack(self: Entity, sys: EntitySystem): boolean {
  const enemy = self.enemy!;
  const mi = self.monsterinfo;

  if (enemy.health > 0) {
    // see if any entities are in the way of the shot
    const spot1 = { ...self.origin, z: f(self.origin.z + self.viewheight) };
    const spot2 = { ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) };

    let tr = sys.trace(
      spot1, null, null, spot2, self,
      CONTENTS_SOLID | CONTENTS_PLAYER | CONTENTS_MONSTER | CONTENTS_SLIME | CONTENTS_LAVA | CONTENTS_WINDOW,
    );
    const hit = tr.ent ?? sys.world;

    // do we have a clear shot?
    if (hit !== enemy && !(hit.svflags & ServerFlags.Player)) {
      // PGM - we want them to go ahead and shoot at info_notnulls if they can.
      if (enemy.solid !== Solid.Not || tr.fraction < 1) {
        // PMM - if we can't see our target, and we're not blocked by a monster, go into blind fire if available
        if (!(hit.svflags & ServerFlags.Monster) && !visible(self, enemy, sys)) {
          const delay = mi.blind_fire_delay ?? 0;
          if (mi.blindfire && delay <= 10) {
            if (sys.timeSeconds < (mi.attack_finished ?? 0)) return false;
            if (sys.timeSeconds < Math.round(((mi.trail_time ?? 0) + delay) * 1000) / 1000) return false; // wait for our time

            // make sure we're not going to shoot something we don't want to shoot
            const target = mi.blind_fire_target ?? { x: 0, y: 0, z: 0 };
            tr = sys.trace(spot1, null, null, target, self, CONTENTS_MONSTER | CONTENTS_PLAYER);
            const blocker = tr.ent ?? sys.world;
            if (tr.allsolid || tr.startsolid || (tr.fraction < 1 && blocker !== enemy && !(blocker.svflags & ServerFlags.Player))) {
              return false;
            }

            mi.attack_state = AttackState.Blind;
            mi.attack_finished = timeAfter(sys, randomTime(sys, 500, 2500) * 1000);
            return true;
          }
        }
        return false;
      }
    }
  }

  if (sys.timeSeconds < (mi.attack_finished ?? 0)) return false;

  let chance: number;
  let nexttime: number;
  if (self.spawnflags & SPAWNFLAG_TURRET_ROCKET) {
    chance = f(0.1);
    nexttime = 1800 - 200 * sys.skill;
  } else if (self.spawnflags & SPAWNFLAG_TURRET_BLASTER) {
    chance = f(0.35);
    nexttime = 1200 - 200 * sys.skill;
  } else {
    chance = 0.5;
    nexttime = 800 - 100 * sys.skill;
  }

  if (sys.skill === 0) chance = f(chance * 0.5);
  else if (sys.skill > 1) chance = f(chance * 2);

  // PGM - go ahead and shoot every time if it's a info_notnull
  if ((sys.rng.frandom() < chance && visible(self, enemy, sys)) || enemy.solid === Solid.Not) {
    mi.attack_state = AttackState.Missile;
    mi.attack_finished = timeAfter(sys, nexttime);
    return true;
  }

  mi.attack_state = AttackState.Straight;
  return false;
}

/**
 * QUAKED monster_turret (1 .5 0) (-16 -16 -16) (16 16 16) Ambush Trigger_Spawn Sight Blaster MachineGun Rocket Heatbeam WallUnit
 */
export function SP_monster_turret(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  // pre-caches
  sys.soundIndex(sound.moved);
  sys.soundIndex(sound.moving);
  sys.modelIndex('models/objects/debris1/tris.md2');

  self.model = 'models/monsters/turret/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  self.mins = { x: -12, y: -12, z: -12 };
  self.maxs = { x: 12, y: 12, z: 12 };
  self.movetype = MoveType.None;
  self.solid = Solid.BoundingBox;

  self.health = Math.trunc(f(50 * context.health_multiplier));
  self.gib_health = -100;
  self.mass = 250;
  self.yaw_speed = 10 * sys.skill;

  self.monsterinfo.armor_type = ItemId.IT_ARMOR_COMBAT;
  self.monsterinfo.armor_power = 50;

  self.flags |= EntityFlags.Mechanical;

  self.pain = SP_monster_turret_pain;
  self.die = SP_monster_turret_die(sys);

  // map designer didn't specify weapon type. set it now.
  if (!(self.spawnflags & SPAWNFLAG_TURRET_WEAPONCHOICE)) self.spawnflags |= SPAWNFLAG_TURRET_BLASTER;

  if (self.spawnflags & SPAWNFLAG_TURRET_HEATBEAM) {
    self.spawnflags &= ~SPAWNFLAG_TURRET_HEATBEAM;
    self.spawnflags |= SPAWNFLAG_TURRET_BLASTER;
  }

  if (!(self.spawnflags & SPAWNFLAG_TURRET_WALL_UNIT)) {
    turret_monsterinfo(self, sys);
    M_SetAnimation(self, turret_move_stand, sys);
  }

  // PMM
  self.monsterinfo.checkattack = SP_monster_turret_checkattack(sys);

  self.monsterinfo.aiflags |= AIFlags.ManualSteering;
  self.monsterinfo.scale = MODEL_SCALE;
  self.gravity = 0;

  // self->offset keeps the mapper's angles: which way the turret is mounted
  self.move_origin = { ...self.angles };
  const angle = Math.trunc(self.angles.y);
  const o = self.origin;
  switch (angle) {
    case -1: // up
      self.angles = { ...self.angles, x: 270, y: 0 };
      self.origin = { ...o, z: f(o.z + 2) };
      break;
    case -2: // down
      self.angles = { ...self.angles, x: 90, y: 0 };
      self.origin = { ...o, z: f(o.z - 2) };
      break;
    case 0:
      self.origin = { ...o, x: f(o.x + 2) };
      break;
    case 90:
      self.origin = { ...o, y: f(o.y + 2) };
      break;
    case 180:
      self.origin = { ...o, x: f(o.x - 2) };
      break;
    case 270:
      self.origin = { ...o, y: f(o.y - 2) };
      break;
  }

  sys.linkentity(self);

  if (self.spawnflags & SPAWNFLAG_TURRET_WALL_UNIT) {
    if (!self.targetname) {
      sys.free(self);
      return;
    }

    self.takedamage = false;
    self.use = SP_monster_turret_use(sys);
    turret_wall_spawn(self, sys);
    const level = sys.level as { total_monsters?: number } | undefined;
    if (level && !(self.monsterinfo.aiflags & AIFlags.DoNotCount)) level.total_monsters = (level.total_monsters ?? 0) + 1;
  } else {
    stationarymonster_start(self, sys);
  }

  if (self.spawnflags & SPAWNFLAG_TURRET_MACHINEGUN) {
    sys.soundIndex('infantry/infatck1.wav');
    sys.soundIndex('weapons/chngnu1a.wav');
    self.skin = 1;

    self.spawnflags &= ~SPAWNFLAG_TURRET_WEAPONCHOICE;
    self.spawnflags |= SPAWNFLAG_TURRET_MACHINEGUN;
  } else if (self.spawnflags & SPAWNFLAG_TURRET_ROCKET) {
    sys.soundIndex('weapons/rockfly.wav');
    sys.modelIndex('models/objects/rocket/tris.md2');
    sys.soundIndex('chick/chkatck2.wav');
    self.skin = 2;

    self.spawnflags &= ~SPAWNFLAG_TURRET_WEAPONCHOICE;
    self.spawnflags |= SPAWNFLAG_TURRET_ROCKET;
  } else {
    sys.modelIndex('models/objects/laser/tris.md2');
    sys.soundIndex('misc/lasfly.wav');
    sys.soundIndex('soldier/solatck2.wav');

    self.spawnflags &= ~SPAWNFLAG_TURRET_WEAPONCHOICE;
    self.spawnflags |= SPAWNFLAG_TURRET_BLASTER;
  }

  // PMM  - turrets don't get mad at monsters, and visa versa
  self.monsterinfo.aiflags |= AIFlags.IgnoreShots;
  // PMM - blindfire
  if (self.spawnflags & (SPAWNFLAG_TURRET_ROCKET | SPAWNFLAG_TURRET_BLASTER)) self.monsterinfo.blindfire = true;
}

export function registerTurretSpawns(registry: SpawnRegistry): void {
  registry.register('monster_turret', SP_monster_turret);
}

// Callbacks entities hold, named so a save can restore them.
const turret_monsterinfo_stand = bound('entities/monsters/turret:turret_monsterinfo_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => turret_stand(s, sys));
const turret_monsterinfo_walk = bound('entities/monsters/turret:turret_monsterinfo_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => turret_walk(s, sys));
const turret_monsterinfo_run = bound('entities/monsters/turret:turret_monsterinfo_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => turret_run(s, sys));
const turret_monsterinfo_attack = bound('entities/monsters/turret:turret_monsterinfo_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => turret_attack(s, sys));
const turret_monsterinfo_sight = saveable<NonNullable<MonsterInfo['sight']>>('entities/monsters/turret:turret_monsterinfo_sight', () => {});
const turret_monsterinfo_search = saveable<NonNullable<MonsterInfo['search']>>('entities/monsters/turret:turret_monsterinfo_search', () => {});
const SP_monster_turret_pain = saveable<PainCallback>('entities/monsters/turret:SP_monster_turret_pain', () => {});
const SP_monster_turret_die = bound('entities/monsters/turret:SP_monster_turret_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage) => turret_die(s, damage, sys));
const SP_monster_turret_checkattack = bound('entities/monsters/turret:SP_monster_turret_checkattack', (sys: EntitySystem): NonNullable<MonsterInfo['checkattack']> => (s) => turret_checkattack(s, sys));
const SP_monster_turret_use = bound('entities/monsters/turret:SP_monster_turret_use', (sys: EntitySystem): NonNullable<Entity['use']> => (s) => turret_activate(s, sys));

saveables('entities/monsters/turret', { TurretAim, turret_run, TurretFire, TurretFireBlind, SP_monster_turret, turret_move_stand, turret_move_ready_gun, turret_move_seek, turret_move_run, turret_move_fire, turret_move_fire_blind });

const turretWakeDone = bound('entities/monsters/turret:turretWakeDone', (sys: EntitySystem) => (ent: Entity) => turret_wake(ent, sys));

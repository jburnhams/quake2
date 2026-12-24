/**
 * The second Black Widow, ported whole from the rerelease m_rogue_widow2.cpp: the heat beam, the
 * disruptor, the tongue that drags her enemy in, the stalkers she spawns and the long explosive
 * death. Every move, frame function and random draw is the C's, in the C's order.
 */
import { MASK_PROJECTILE, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { M_CheckAttack_Base, ai_charge, ai_move, ai_run, ai_stand, ai_walk, infront } from '../../../ai/g_ai.js';
import { AIFlags, AttackState } from '../../../ai/constants.js';
import { M_ChangeYaw, vectoyaw } from '../../../ai/m_move.js';
import { monsterThinkFor } from '../../../ai/monster.js';
import { walkmonster_start } from '../../../ai/monsterStart.js';
import { PredictAim } from '../../../ai/rogue.js';
import { T_Damage, type Damageable } from '../../../combat/damage.js';
import { DamageFlags } from '../../../combat/damageFlags.js';
import { DamageMod } from '../../../combat/damageMods.js';
import { fire_heatbeam } from '../../../combat/lead.js';
import { fAngleVectors, fadd, flength, fnormalized, fscale, fsub, fvectoangles } from '../../../fvec.js';
import { MulticastType } from '../../../imports.js';
import { ItemId } from '../../../items/itemlist.js';
import { DeadFlag, Entity, EntityFlags, MoveType, Solid } from '../../entity.js';
import type { SpawnContext, SpawnRegistry } from '../../spawn.js';
import type { EntitySystem } from '../../system.js';
import { fire_tracker } from '../../tracker.js';
import { MZ2 } from '../flash.js';
import {
  GIB_HEAD,
  GIB_METALLIC,
  GIB_NONE,
  M_AllowSpawn,
  M_CheckGib,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGibs,
  fire_hit,
  mframes,
  mmove,
  monster_muzzleflash,
  timeAfter,
} from '../support.js';
import { ThrowMoreStuff, ThrowSmallStuff, ThrowWidowGib, explosionAt, gibAt, projectSource2 } from './widowGibs.js';
import {
  M_SlotsLeft, WidowCalcSlots, WidowPowerups, projectSource, realrange, widow_setskin, widow_start_spawn,
  widowSpawnGrows, widowSpawnStalkers,
} from './widow.js';
import { saveables, bound } from '../../../save/saveable.js';
import type { PainCallback } from '../../entity.js';
import type { MonsterInfo } from '../../entity.js';

/** m_rogue_widow2.h: the frames this file names. */
const FRAME = {
  blackwidow3: 0, walk01: 1, walk09: 9, spawn01: 10, spawn04: 13, spawn14: 23, spawn18: 27, firea01: 28, firea07: 34, fireb01: 35,
  fireb04: 38, fireb05: 39, fireb06: 40, fireb07: 41, fireb09: 43, tongs01: 47, tongs07: 53, tongs08: 54, pain01: 55, pain05: 59,
  death01: 60, death44: 103, dthsrh01: 104, dthsrh15: 118, dthsrh16: 119, dthsrh22: 125,
} as const;

const MODEL_SCALE = 2;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NONE = 0;
const ATTN_NORM = 1;

const f = Math.fround;
const vec = (x: number, y: number, z: number): Vec3 => ({ x: f(x), y: f(y), z: f(z) });

const spawnpoints: Vec3[] = [vec(30, 135, 0), vec(30, -135, 0)];
const sweep_angles = [-40, -32, -24, -16, -8, 0, 8, 16, 24, 32, 40];

// these offsets used by the tongue
const offsets: Vec3[] = [
  vec(17.48, 0.1, 68.92), vec(17.47, 0.29, 68.91), vec(17.45, 0.53, 68.87), vec(17.42, 0.78, 68.81),
  vec(17.39, 1.02, 68.75), vec(17.37, 1.2, 68.7), vec(17.36, 1.24, 68.71), vec(17.37, 1.21, 68.72),
];

const sound = {
  pain1: 'widow/bw2pain1.wav',
  pain2: 'widow/bw2pain2.wav',
  pain3: 'widow/bw2pain3.wav',
  death: 'widow/death.wav',
  search1: 'bosshovr/bhvunqv1.wav',
  tentacles_retract: 'brain/brnatck3.wav',
};

const zero: Vec3 = { x: 0, y: 0, z: 0 };
const ms = (seconds: number) => Math.round(seconds * 1000);

function heatbeam(self: Entity, start: Vec3, dir: Vec3, flash: number, sys: EntitySystem): void {
  fire_heatbeam(self, start, dir, 10, 50, sys, true);
  monster_muzzleflash(self, start, flash, sys);
}

function Widow2SaveBeamTarget(self: Entity): void {
  if (self.enemy && self.enemy.inUse) {
    self.pos2 = self.pos1;
    self.pos1 = { ...self.enemy.origin }; // save for aiming the shot
  } else {
    self.pos1 = { ...zero };
    self.pos2 = { ...zero };
  }
}

function Widow2Beam(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  const { forward, right } = fAngleVectors(self.angles);
  const atSaved = (flash: number, muzzle: number) => {
    const start = projectSource(self, flash, forward, right);
    const target = { ...self.pos2, z: f(self.pos2.z + (enemy.viewheight - 10)) };
    heatbeam(self, start, fnormalized(fsub(target, start)), muzzle, sys);
  };

  if (self.frame >= FRAME.fireb05 && self.frame <= FRAME.fireb09) {
    // regular beam attack
    Widow2SaveBeamTarget(self);
    const flash = MZ2.WIDOW2_BEAMER_1 + self.frame - FRAME.fireb05;
    atSaved(flash, flash);
  } else if (self.frame >= FRAME.spawn04 && self.frame <= FRAME.spawn14) {
    // sweep
    const flash = MZ2.WIDOW2_BEAM_SWEEP_1 + self.frame - FRAME.spawn04;
    const start = projectSource(self, flash, forward, right);
    const targ_angles = fvectoangles(fsub(enemy.origin, start));

    const angles = {
      x: f(self.angles.x + targ_angles.x),
      y: f(self.angles.y - sweep_angles[flash - MZ2.WIDOW2_BEAM_SWEEP_1]!),
      z: self.angles.z,
    };

    heatbeam(self, start, fAngleVectors(angles).forward, flash, sys);
  } else {
    Widow2SaveBeamTarget(self);
    atSaved(MZ2.WIDOW2_BEAMER_1, MZ2.WIDOW2_BEAM_SWEEP_1);
  }
}

function widow2_spawn_check(self: Entity, sys: EntitySystem): void {
  Widow2Beam(self, sys);
  widowSpawnStalkers(self, spawnpoints, sys);
}

function widow2_ready_spawn(self: Entity, sys: EntitySystem): void {
  Widow2Beam(self, sys);
  widowSpawnGrows(self, spawnpoints, sys);
}

function widow2_step(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, 'widow/bwstep1.wav', 1, ATTN_NORM, 0);
}

const walkDists = [9.01, 7.55, 7.01, 6.66, 6.2, 5.78, 7.25, 8.37, 10.41].map(f);

const widow2_move_stand = mmove(FRAME.blackwidow3, FRAME.blackwidow3, mframes(ai_stand, 0, {}, 1), null);
const widow2_move_walk = mmove(FRAME.walk01, FRAME.walk09, mframes(ai_walk, walkDists, { 0: widow2_step, 5: widow2_step }), null);
const widow2_move_run = mmove(FRAME.walk01, FRAME.walk09, mframes(ai_run, walkDists, { 0: widow2_step, 5: widow2_step }), null);

const widow2_move_attack_pre_beam = mmove(
  FRAME.fireb01, FRAME.fireb04, mframes(ai_charge, 4, { 1: widow2_step, 3: widow2_attack_beam }, 4), null,
);
// Loop this
const widow2_move_attack_beam = mmove(
  FRAME.fireb05, FRAME.fireb09,
  mframes(ai_charge, 0, { 0: Widow2Beam, 1: Widow2Beam, 2: Widow2Beam, 3: Widow2Beam, 4: widow2_reattack_beam }, 5),
  null,
);
const widow2_move_attack_post_beam = mmove(FRAME.fireb06, FRAME.fireb07, mframes(ai_charge, 4, {}, 2), widow2_run);

function WidowDisrupt(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (enemy) {
    const { forward, right } = fAngleVectors(self.angles);
    const start = projectSource(self, MZ2.WIDOW_DISRUPTOR, forward, right);

    if (flength(fsub(self.pos1, enemy.origin)) < 30) {
      // calc direction to where we targeted
      const dir = fnormalized(fsub(self.pos1, start));
      fire_tracker(self, start, dir, 20, 500, enemy, sys);
    } else {
      const dir = PredictAim(sys, self, enemy, start, 1200, true, 0).aimdir;
      fire_tracker(self, start, dir, 20, 1200, null, sys);
    }
    monster_muzzleflash(self, start, MZ2.WIDOW_DISRUPTOR, sys);
  }

  widow2_step(self, sys);
}

function Widow2SaveDisruptLoc(self: Entity): void {
  const enemy = self.enemy;
  if (enemy && enemy.inUse) self.pos1 = { ...enemy.origin, z: f(enemy.origin.z + enemy.viewheight) }; // save for aiming the shot
  else self.pos1 = { ...zero };
}

function widow2_disrupt_reattack(self: Entity, sys: EntitySystem): void {
  if (sys.rng.frandom() < f(f(0.25) + f(sys.skill * f(0.15)))) self.monsterinfo.nextframe = FRAME.firea01;
}

const widow2_move_attack_disrupt = mmove(
  FRAME.firea01, FRAME.firea07,
  mframes(ai_charge, [2, 2, 2, -20, 2, 2, 2], { 2: Widow2SaveDisruptLoc, 3: WidowDisrupt, 6: widow2_disrupt_reattack }),
  widow2_run,
);

const widow2_move_spawn = mmove(
  FRAME.spawn01, FRAME.spawn18,
  mframes(ai_charge, 0, {
    2: (s, sys) => {
      widow_start_spawn(s);
      widow2_step(s, sys);
    },
    3: Widow2Beam, 4: Widow2Beam, 5: Widow2Beam, 6: Widow2Beam, 7: Widow2Beam, 8: Widow2Beam, 9: widow2_ready_spawn,
    10: Widow2Beam, 11: Widow2Beam, 12: Widow2Beam, 13: widow2_spawn_check, 17: widow2_reattack_beam,
  }, 18),
  null,
);

function widow2_tongue_attack_ok(start: Vec3, end: Vec3, range: number): boolean {
  // check for max distance
  const dir = fsub(start, end);
  if (flength(dir) > range) return false;

  // check for min/max pitch
  let pitch = fvectoangles(dir).x;
  if (pitch < -180) pitch = f(pitch + 360);
  return Math.abs(pitch) <= 30;
}

const tongueStart = (self: Entity) => projectSource2(self, offsets[self.frame - FRAME.tongs01]!);

function Widow2Tongue(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy) return;
  const start = tongueStart(self);
  let end = { ...enemy.origin };
  if (!widow2_tongue_attack_ok(start, end, 256)) {
    end = { ...end, z: f(f(enemy.origin.z + enemy.maxs.z) - 8) };
    if (!widow2_tongue_attack_ok(start, end, 256)) {
      end = { ...end, z: f(f(enemy.origin.z + enemy.mins.z) + 8) };
      if (!widow2_tongue_attack_ok(start, end, 256)) return;
    }
  }
  end = { ...enemy.origin };

  const tr = sys.trace(start, null, null, end, self, MASK_PROJECTILE);
  if (tr.ent !== enemy) return;

  sys.sound(self, CHAN_WEAPON, sound.tentacles_retract, 1, ATTN_NORM, 0);

  sys.multicast(self.origin, MulticastType.Pvs, ServerCommand.temp_entity, TempEntity.PARASITE_ATTACK, self, start, end);

  const dir = fsub(start, end);
  T_Damage(
    enemy as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, dir, enemy.origin, zero, 2, 0,
    DamageFlags.NO_KNOCKBACK, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
  );
}

function Widow2TonguePull(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) {
    self.monsterinfo.run?.(self, sys);
    return;
  }

  const { forward } = fAngleVectors(self.angles);
  if (!widow2_tongue_attack_ok(tongueStart(self), enemy.origin, 256)) return;

  if (enemy.groundentity) {
    enemy.origin = { ...enemy.origin, z: f(enemy.origin.z + 1) };
    enemy.groundentity = null;
    // interesting, you don't have to relink the player
  }

  const towards = fsub(self.origin, enemy.origin);

  if (enemy.client) enemy.velocity = fadd(enemy.velocity, fscale(fnormalized(towards), 1000));
  else {
    enemy.ideal_yaw = vectoyaw(towards);
    M_ChangeYaw(enemy, sys);
    enemy.velocity = fscale(forward, 1000);
  }
}

function Widow2Crunch(self: Entity, sys: EntitySystem): void {
  if (!self.enemy || !self.enemy.inUse) {
    self.monsterinfo.run?.(self, sys);
    return;
  }

  Widow2TonguePull(self, sys);

  const enemy = self.enemy;
  if (!enemy) return;
  // not as much kick if they're in the air .. makes it harder to land on her head
  const damage = sys.rng.irandomRange(20, 26);
  const kick = self.frame !== FRAME.tongs07 ? 0 : enemy.groundentity ? 500 : 250;
  fire_hit(self, { x: 150, y: 0, z: 4 }, damage, kick, sys);
}

function Widow2Toss(self: Entity, sys: EntitySystem): void {
  self.timestamp = timeAfter(sys, 3000);
}

const widow2_move_tongs = mmove(
  FRAME.tongs01, FRAME.tongs08,
  mframes(ai_charge, 0, {
    0: Widow2Tongue, 1: Widow2Tongue, 2: Widow2Tongue, 3: Widow2TonguePull, 4: Widow2TonguePull, 5: Widow2TonguePull, 6: Widow2Crunch,
    7: Widow2Toss,
  }, 8),
  widow2_run,
);

const widow2_move_pain = mmove(FRAME.pain01, FRAME.pain05, mframes(ai_move, 0, {}, 5), widow2_run);

/** WidowExplosion1 to 7 and the arms: an explosion at a spot on her body, and the gibs it throws. */
function burst(self: Entity, offset: Vec3, sys: EntitySystem, te: TempEntity = TempEntity.EXPLOSION1): Vec3 {
  const startpoint = projectSource2(self, offset);
  explosionAt(sys, self.origin, startpoint, te);
  return startpoint;
}

const SM_MEAT = 'models/objects/gibs/sm_meat/tris.md2';
const SM_METAL = 'models/objects/gibs/sm_metal/tris.md2';

const explosion = (x: number, y: number, z: number) => (self: Entity, sys: EntitySystem) => {
  const at = burst(self, vec(x, y, z), sys);
  gibAt(self, SM_MEAT, 300, GIB_NONE, at, sys);
  gibAt(self, SM_METAL, 100, GIB_METALLIC, at, sys);
  for (let n = 0; n < 2; n++) gibAt(self, SM_METAL, 300, GIB_METALLIC, at, sys);
};

const WidowExplosion1 = explosion(23.74, -37.67, 76.96);
const WidowExplosion2 = explosion(-20.49, 36.92, 73.52);
const WidowExplosion3 = explosion(2.11, 0.05, 92.2);
const WidowExplosion4 = explosion(-28.04, -35.57, -77.56);
const WidowExplosion5 = explosion(-20.11, -1.11, 40.76);

function sizedGib(self: Entity, n: number, damage: number, at: Vec3, sys: EntitySystem): void {
  const hitsound = sys.soundIndex('misc/fhit3.wav');
  ThrowWidowGib(
    self, `models/monsters/blackwidow2/gib${n}/tris.md2`, damage, GIB_METALLIC, { startpos: at, sized: true, hitsound, fade: false }, sys,
  );
}

function WidowExplosionLeg(self: Entity, sys: EntitySystem): void {
  let at = burst(self, vec(-31.89, -47.86, 67.02), sys, TempEntity.EXPLOSION1_BIG);
  sizedGib(self, 2, 200, at, sys);
  gibAt(self, SM_MEAT, 300, GIB_NONE, at, sys);
  gibAt(self, SM_METAL, 100, GIB_METALLIC, at, sys);

  at = burst(self, vec(-44.9, -82.14, 54.72), sys);
  sizedGib(self, 1, 300, at, sys);
  gibAt(self, SM_MEAT, 300, GIB_NONE, at, sys);
  gibAt(self, SM_METAL, 100, GIB_METALLIC, at, sys);
}

function ThrowArm1(self: Entity, sys: EntitySystem): void {
  const at = burst(self, vec(65.76, 17.52, 7.56), sys, TempEntity.EXPLOSION1_BIG);
  for (let n = 0; n < 2; n++) gibAt(self, SM_METAL, 100, GIB_METALLIC, at, sys);
}

function ThrowArm2(self: Entity, sys: EntitySystem): void {
  const at = projectSource2(self, vec(65.76, 17.52, 7.56));
  sizedGib(self, 4, 200, at, sys);
  gibAt(self, SM_MEAT, 300, GIB_NONE, at, sys);
}

function WidowExplode(self: Entity, sys: EntitySystem): void {
  self.think = WidowExplode_think(sys);

  let { x, y, z } = self.origin;
  z = f(z + sys.rng.irandomRange(24, 40));
  if (self.count < 8) z = f(z + sys.rng.irandomRange(24, 56));
  const move = (dx: number, dy: number) => {
    x = f(x + dx);
    y = f(y + dy);
  };
  const here = () => ({ x, y, z });
  const high = () => {
    z = f(self.origin.z + 48);
  };
  switch (self.count) {
    case 0:
      move(-24, -24);
      break;
    case 1:
      move(24, 24);
      ThrowSmallStuff(self, here(), sys);
      break;
    case 2:
      move(24, -24);
      break;
    case 3:
      move(-24, 24);
      ThrowMoreStuff(self, here(), sys);
      break;
    case 4:
      move(-48, -48);
      break;
    case 5:
      move(48, 48);
      ThrowArm1(self, sys);
      break;
    case 6:
      move(-48, 48);
      ThrowArm2(self, sys);
      break;
    case 7:
      move(48, -48);
      ThrowSmallStuff(self, here(), sys);
      break;
    case 8:
      move(18, 18);
      high();
      ThrowMoreStuff(self, here(), sys);
      break;
    case 9:
      move(-18, 18);
      high();
      break;
    case 10:
      move(18, -18);
      high();
      break;
    case 11:
      move(-18, -18);
      high();
      break;
    case 12: {
      self.sound = 0;
      const throwGib = (name: string, damage: number, type: number) => ThrowWidowGib(self, name, damage, type, {}, sys);
      throwGib(SM_MEAT, 400, GIB_NONE);
      for (let n = 0; n < 2; n++) throwGib(SM_METAL, 100, GIB_METALLIC);
      for (let n = 0; n < 2; n++) throwGib(SM_METAL, 400, GIB_METALLIC);
      self.deadflag = DeadFlag.Dead;
      self.think = monsterThinkFor(sys);
      self.nextthink = timeAfter(sys, 100);
      M_SetAnimation(self, widow2_move_dead, sys);
      return;
    }
  }

  self.count++;
  if (self.count >= 9 && self.count <= 12) explosionAt(sys, self.origin, here(), TempEntity.EXPLOSION1_BIG);
  else explosionAt(sys, self.origin, here(), self.count % 2 ? TempEntity.EXPLOSION1 : TempEntity.EXPLOSION1_NP);

  self.nextthink = timeAfter(sys, 100);
}

const widow2_move_death = mmove(
  FRAME.death01, FRAME.death44,
  mframes(ai_move, 0, {
    2: WidowExplosion1, 5: WidowExplosion2, 17: WidowExplosion3, 24: WidowExplosion4, 28: WidowExplosion5, 29: WidowExplosionLeg,
    33: WidowExplosion5, 37: WidowExplosion5, 43: WidowExplode, // 6 and 7 are the same as 5
  }, 44),
  null,
);

function widow2_start_searching(self: Entity): void {
  self.count = 0;
}

function widow2_keep_searching(self: Entity, sys: EntitySystem): void {
  if (self.count <= 2) {
    M_SetAnimation(self, widow2_move_dead, sys);
    self.frame = FRAME.dthsrh01;
    self.count++;
    return;
  }

  M_SetAnimation(self, widow2_move_really_dead, sys);
}

function widow2_finaldeath(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -70, y: -70, z: 0 };
  self.maxs = { x: 70, y: 70, z: 80 };
  self.movetype = MoveType.Toss;
  self.takedamage = true;
  self.nextthink = 0;
  sys.linkentity(self);
}

const widow2_move_dead = mmove(
  FRAME.dthsrh01, FRAME.dthsrh15, mframes(ai_move, 0, { 0: widow2_start_searching, 14: widow2_keep_searching }, 15), null,
);
const widow2_move_really_dead = mmove(FRAME.dthsrh16, FRAME.dthsrh22, mframes(ai_move, 0, { 6: widow2_finaldeath }, 7), null);

function widow2_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, widow2_move_stand, sys);
}

function widow2_run(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags &= ~AIFlags.HoldFrame;
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? widow2_move_stand : widow2_move_run, sys);
}

function widow2_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, widow2_move_walk, sys);
}

function widow2_melee(self: Entity, sys: EntitySystem): void {
  if (ms(self.timestamp) >= ms(sys.timeSeconds)) widow2_attack(self, sys);
  else M_SetAnimation(self, widow2_move_tongs, sys);
}

function widow2_attack(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  const blocked = !!(mi.aiflags & AIFlags.Blocked);
  mi.aiflags &= ~AIFlags.Blocked;

  const enemy = self.enemy;
  if (!enemy) return;

  const real_enemy_range = realrange(self, enemy);
  const use = (m: typeof widow2_move_spawn) => M_SetAnimation(self, m, sys);

  // melee attack
  if (ms(self.timestamp) < ms(sys.timeSeconds)) {
    if (real_enemy_range < 300 && widow2_tongue_attack_ok(projectSource2(self, offsets[0]!), enemy.origin, 256)) {
      // be nice in easy mode
      if (sys.skill !== 0 || sys.rng.irandom(4)) {
        use(widow2_move_tongs);
        return;
      }
    }
  }

  // (the bad_area branch is for tesla danger zones, which the port's M_walkmove does not set)

  WidowCalcSlots(self, sys);

  // if we can't see the target, spawn stuff
  if (mi.attack_state === AttackState.Blind && M_SlotsLeft(self) >= 2) {
    use(widow2_move_spawn);
    return;
  }

  // accept bias towards spawning
  if (blocked && M_SlotsLeft(self) >= 2) {
    use(widow2_move_spawn);
    return;
  }

  const waiting = () => sys.timeSeconds < (mi.attack_finished ?? 0);
  const luck = sys.rng.frandom();
  if (real_enemy_range < 600) {
    if (M_SlotsLeft(self) >= 2) {
      if (luck <= f(0.4)) use(widow2_move_attack_pre_beam);
      else if (luck <= f(0.7) && !waiting()) use(widow2_move_attack_disrupt);
      else use(widow2_move_spawn);
    } else {
      if (luck <= 0.5 || waiting()) use(widow2_move_attack_pre_beam);
      else use(widow2_move_attack_disrupt);
    }
  } else {
    if (M_SlotsLeft(self) >= 2) {
      if (luck < f(0.3)) use(widow2_move_attack_pre_beam);
      else if (luck < f(0.65) || waiting()) use(widow2_move_spawn);
      else use(widow2_move_attack_disrupt);
    } else {
      if (luck < f(0.45) || waiting()) use(widow2_move_attack_pre_beam);
      else use(widow2_move_attack_disrupt);
    }
  }
}

function widow2_attack_beam(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, widow2_move_attack_beam, sys);
  widow2_step(self, sys);
}

function widow2_reattack_beam(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;

  if (self.enemy && infront(self, self.enemy) && sys.rng.frandom() <= 0.5) {
    if (sys.rng.frandom() < f(0.7) || M_SlotsLeft(self) < 2) M_SetAnimation(self, widow2_move_attack_beam, sys);
    else M_SetAnimation(self, widow2_move_spawn, sys);
  } else M_SetAnimation(self, widow2_move_attack_post_beam, sys);
}

function widow2_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  if (sys.timeSeconds < self.pain_debounce_time) return;

  self.pain_debounce_time = timeAfter(sys, 5000);

  const pain = damage < 15 ? sound.pain1 : damage < 75 ? sound.pain2 : sound.pain3;
  sys.sound(self, CHAN_VOICE, pain, 1, ATTN_NONE, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  if (damage >= 15) {
    const chance = damage >= 75 ? f(f(0.75) - f(f(0.1) * sys.skill)) : f(f(0.6) - f(f(0.2) * sys.skill));
    if (sys.skill < 3 && sys.rng.frandom() < chance) {
      self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
      M_SetAnimation(self, widow2_move_pain, sys);
    }
  }
}

function KillChildren(self: Entity, sys: EntitySystem): void {
  // FIXME - may need to stagger
  for (const ent of sys.findByClassname('monster_stalker')) {
    if (ent.inUse && ent.health > 0) {
      T_Damage(
        ent as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, zero, self.enemy?.origin ?? zero,
        zero, ent.health + 1, 0, DamageFlags.NO_KNOCKBACK, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys,
      );
    }
  }
}

function widow2_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  // check for gib
  if (self.deadflag && M_CheckGib(self, mod)) {
    const clipped = Math.min(damage, 100);

    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    for (let n = 0; n < 2; n++) gibAt(self, 'models/objects/gibs/bone/tris.md2', clipped, GIB_NONE, undefined, sys);
    for (let n = 0; n < 3; n++) gibAt(self, SM_MEAT, clipped, GIB_NONE, undefined, sys);
    const sized = (dir: string, n: number, hitsound: number) =>
      ThrowWidowGib(self, `models/monsters/${dir}/gib${n}/tris.md2`, clipped, GIB_METALLIC, { sized: true, hitsound, fade: false }, sys);
    for (let n = 0; n < 3; n++) {
      sized('blackwidow2', 1, 0);
      sized('blackwidow2', 2, sys.soundIndex('misc/fhit3.wav'));
    }
    for (let n = 0; n < 2; n++) {
      sized('blackwidow2', 3, 0);
      sized('blackwidow', 3, 0);
    }
    ThrowGibs(self, damage, [
      { name: 'models/objects/gibs/chest/tris.md2' },
      { name: 'models/objects/gibs/head2/tris.md2', type: GIB_HEAD },
    ], sys);

    return;
  }

  if (self.deadflag) return;

  sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NONE, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = false;
  self.count = 0;
  KillChildren(self, sys);
  self.monsterinfo.quad_time = 0;
  self.monsterinfo.double_time = 0;
  self.monsterinfo.invincible_time = 0;
  M_SetAnimation(self, widow2_move_death, sys);
}

function Widow2_CheckAttack(self: Entity, sys: EntitySystem): boolean {
  if (!self.enemy) return false;

  WidowPowerups(self, sys);

  if (sys.rng.frandom() < f(0.8) && M_SlotsLeft(self) >= 2 && realrange(self, self.enemy) > 150) {
    self.monsterinfo.aiflags |= AIFlags.Blocked;
    self.monsterinfo.attack_state = AttackState.Missile;
    return true;
  }

  return M_CheckAttack_Base(self, sys, f(0.4), f(0.8), f(0.8), 0.5, 0, 0);
}

function Widow2Precache(sys: EntitySystem): void {
  // cache in all of the stalker stuff, widow stuff, spawngro stuff, gibs
  for (const s of [
    'parasite/parpain1.wav', 'parasite/parpain2.wav', 'parasite/pardeth1.wav', 'parasite/paratck1.wav', 'parasite/parsght1.wav',
    'infantry/melee2.wav', 'misc/fhit3.wav', 'tank/tnkatck3.wav', 'weapons/disrupt.wav', 'weapons/disint2.wav',
  ]) sys.soundIndex(s);
  for (const m of [
    'monsters/stalker', 'items/spawngro3', 'objects/gibs/sm_metal', 'objects/laser', 'proj/disintegrator',
    'monsters/blackwidow/gib1', 'monsters/blackwidow/gib2', 'monsters/blackwidow/gib3', 'monsters/blackwidow/gib4',
    'monsters/blackwidow2/gib1', 'monsters/blackwidow2/gib2', 'monsters/blackwidow2/gib3', 'monsters/blackwidow2/gib4',
  ]) sys.modelIndex(`models/${m}/tris.md2`);
}

/** QUAKED monster_widow2 (1 .5 0) (-70 -70 0) (70 70 144) Ambush Trigger_Spawn Sight */
export function SP_monster_widow2(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  for (const s of Object.values(sound)) sys.soundIndex(s);

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/blackwidow2/tris.md2';
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -70, y: -70, z: 0 };
  self.maxs = { x: 70, y: 70, z: 144 };

  self.health = Math.trunc(f((2000 + 800 + 1000 * sys.skill) * context.health_multiplier));
  if (sys.coop) self.health += 500 * sys.skill;
  self.gib_health = -900;
  self.mass = 2500;

  const mi = self.monsterinfo;
  if (sys.skill === 3) {
    if (context.keyValues['power_armor_type'] === undefined) mi.power_armor_type = ItemId.IT_ITEM_POWER_SHIELD;
    if (context.keyValues['power_armor_power'] === undefined) mi.power_armor_power = 750;
  }

  self.yaw_speed = 30;

  self.flags |= EntityFlags.ImmuneLaser;
  mi.aiflags |= AIFlags.IgnoreShots;

  self.pain = SP_monster_widow2_pain(sys);
  self.die = SP_monster_widow2_die(sys);

  mi.melee = SP_monster_widow2_melee(sys);
  mi.stand = SP_monster_widow2_stand(sys);
  mi.walk = SP_monster_widow2_walk(sys);
  mi.run = SP_monster_widow2_run(sys);
  mi.attack = SP_monster_widow2_attack(sys);
  mi.search = SP_monster_widow2_search(sys);
  mi.checkattack = SP_monster_widow2_checkattack(sys);
  mi.setskin = widow_setskin;
  sys.linkentity(self);

  M_SetAnimation(self, widow2_move_stand, sys);
  mi.scale = MODEL_SCALE;

  Widow2Precache(sys);
  WidowCalcSlots(self, sys);
  walkmonster_start(self, sys);
}

export function registerWidow2Spawns(registry: SpawnRegistry): void {
  registry.register('monster_widow2', SP_monster_widow2);
}

// Callbacks entities hold, named so a save can restore them.
const WidowExplode_think = bound('entities/monsters/rogue/widow2:WidowExplode_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => WidowExplode(e, sys));
const SP_monster_widow2_pain = bound('entities/monsters/rogue/widow2:SP_monster_widow2_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => widow2_pain(s, damage, mod, sys));
const SP_monster_widow2_die = bound('entities/monsters/rogue/widow2:SP_monster_widow2_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => widow2_die(s, damage, mod, sys));
const SP_monster_widow2_melee = bound('entities/monsters/rogue/widow2:SP_monster_widow2_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => widow2_melee(s, sys));
const SP_monster_widow2_stand = bound('entities/monsters/rogue/widow2:SP_monster_widow2_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => widow2_stand(s, sys));
const SP_monster_widow2_walk = bound('entities/monsters/rogue/widow2:SP_monster_widow2_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => widow2_walk(s, sys));
const SP_monster_widow2_run = bound('entities/monsters/rogue/widow2:SP_monster_widow2_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => widow2_run(s, sys));
const SP_monster_widow2_attack = bound('entities/monsters/rogue/widow2:SP_monster_widow2_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => widow2_attack(s, sys));
const SP_monster_widow2_search = bound('entities/monsters/rogue/widow2:SP_monster_widow2_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (s) => {
    if (sys.rng.frandom() < 0.5) sys.sound(s, CHAN_VOICE, sound.search1, 1, ATTN_NONE, 0);
  });
const SP_monster_widow2_checkattack = bound('entities/monsters/rogue/widow2:SP_monster_widow2_checkattack', (sys: EntitySystem): NonNullable<MonsterInfo['checkattack']> => (s) => Widow2_CheckAttack(s, sys));

saveables('entities/monsters/rogue/widow2', { f, Widow2Beam, widow2_spawn_check, widow2_ready_spawn, widow2_step, WidowDisrupt, Widow2SaveDisruptLoc, widow2_disrupt_reattack, Widow2Tongue, Widow2TonguePull, Widow2Crunch, Widow2Toss, WidowExplosion1, WidowExplosion2, WidowExplosion3, WidowExplosion4, WidowExplosion5, WidowExplosionLeg, WidowExplode, widow2_start_searching, widow2_keep_searching, widow2_finaldeath, widow2_run, widow2_attack_beam, widow2_reattack_beam, SP_monster_widow2, widow2_move_stand, widow2_move_walk, widow2_move_run, widow2_move_attack_pre_beam, widow2_move_attack_beam, widow2_move_attack_post_beam, widow2_move_attack_disrupt, widow2_move_spawn, widow2_move_tongs, widow2_move_pain, widow2_move_death, widow2_move_dead, widow2_move_really_dead });

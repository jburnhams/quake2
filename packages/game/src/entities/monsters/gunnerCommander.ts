/**
 * The gunner commander, ported whole from the rerelease m_guncmdr.cpp: every move, frame function,
 * sound and random draw in the C's order. 3.21 has none.
 */
import { EntityEffects, MASK_SOLID, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_MELEE } from '../../ai/constants.js';
import { ai_check_move } from '../../ai/m_move.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { BlockedJumpResult, M_CalculatePitchToFire, PredictAim, blocked_checkjump, blocked_checkplat, monster_jump_finished } from '../../ai/rogue.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fadd, fAngleVectors, fdot, flength, fnormalized, fscale, fsub } from '../../fvec.js';
import { MulticastType } from '../../imports.js';
import { ItemId } from '../../items/itemlist.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { fire_ionripper } from '../xatrix.js';
import { T_SlamRadiusDamage } from './berserk.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  GIB_HEAD,
  GIB_NONE,
  GIB_SKINNED,
  GIB_UPRIGHT,
  MELEE_DISTANCE,
  M_AllowSpawn,
  M_CheckClearShot,
  M_CheckGib,
  M_MonsterDodge,
  M_ProjectFlashSource,
  M_SetAnimation,
  M_ShouldReactToPain,
  ThrowGib,
  ThrowGibs,
  brandom,
  fire_hit,
  mframes,
  mmove,
  monster_dead,
  monster_done_dodge,
  monster_duck_down,
  monster_duck_hold,
  monster_duck_up,
  monster_fire_flechette,
  monster_fire_grenade,
  monster_footstep,
  monster_muzzleflash,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;

/** m_gunner.h: the frames this file names. */
const FRAME = {
  stand101: 249, stand140: 288, stand201: 289, stand254: 342, attack101: 343, attack106: 348, attack107: 349, attack112: 354,
  attack118: 360, attack124: 366, jump01: 367, jump10: 376, attack201: 377, attack205: 381, attack208: 384, attack211: 387,
  attack221: 397, attack302: 399, attack304: 401, attack307: 404, attack310: 407, attack321: 418, attack401: 419, attack405: 423,
  attack501: 424, attack505: 428, attack601: 429, attack605: 433, attack701: 434, attack705: 438, pain101: 439, pain104: 442,
  pain201: 443, pain204: 446, pain301: 447, pain304: 450, pain401: 451, pain415: 465, pain501: 466, pain508: 473, pain524: 489,
  death101: 490, death118: 507, death201: 508, death204: 511, death301: 512, death321: 532, death401: 533, death436: 568,
  death501: 569, death528: 596, run101: 597, run106: 602, run201: 603, run206: 608, walk101: 615, walk124: 638, pain601: 639,
  pain607: 645, pain632: 670, death601: 671, death614: 684, death701: 685, death730: 714, pain701: 715, pain714: 728,
  attack801: 729, attack808: 736, attack901: 738, attack911: 748, attack912: 749, attack913: 750, attack919: 756,
  duckstep01: 759, duckstep06: 764,
} as const;

const MODEL_SCALE = Math.fround(1.15);

const SPAWNFLAG_GUNCMDR_NOJUMPING = 8;

const MORTAR_SPEED = 850;
const GRENADE_SPEED = 600;
/** don't ever try grenades if we get this close */
const RANGE_GRENADE = 100;
/** always use mortar at this range */
const RANGE_GRENADE_MORTAR = 525;
/** at this range, run towards the enemy */
const RANGE_CHAINGUN_RUN = 400;

/** The sounds, in SP_monster_guncmdr's order. */
const sound = {
  death: 'guncmdr/gcdrdeath1.wav',
  pain: 'guncmdr/gcdrpain2.wav',
  pain2: 'guncmdr/gcdrpain1.wav',
  idle: 'guncmdr/gcdridle1.wav',
  open: 'guncmdr/gcdratck1.wav',
  search: 'guncmdr/gcdrsrch1.wav',
  sight: 'guncmdr/sight1.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;

/** `dists` as floats, with frame functions by index. */
const table = (ai: MonsterFrame['ai'], dists: number[], thinks: Record<number, Think> = {}) => mframes(ai, dists.map(Math.fround), thinks);
/** `count` frames of the same distance, each running `think`. */
const every = (ai: MonsterFrame['ai'], count: number, think: Think) => mframes(ai, 0, Object.fromEntries(Array.from({ length: count }, (_, i) => [i, think])), count);
const still = (ai: MonsterFrame['ai'], count: number, thinks: Record<number, Think> = {}) => mframes(ai, 0, thinks, count);

function guncmdr_idlesound(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.idle, 1, ATTN_IDLE, 0);
}

function guncmdr_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.sight, 1, ATTN_NORM, 0);
}

function guncmdr_search(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.search, 1, ATTN_NORM, 0);
}

const guncmdr_move_fidget = mmove(
  FRAME.stand201,
  FRAME.stand254,
  still(ai_stand, 54, { 6: guncmdr_idlesound, 10: guncmdr_idlesound }),
  guncmdr_stand,
);

function guncmdr_fidget(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) return;
  if (self.enemy) return;
  if (sys.rng.frandom() <= Math.fround(0.05)) M_SetAnimation(self, guncmdr_move_fidget, sys);
}

const guncmdr_move_stand = mmove(
  FRAME.stand101,
  FRAME.stand140,
  still(ai_stand, 40, { 9: guncmdr_fidget, 19: guncmdr_fidget, 29: guncmdr_fidget, 39: guncmdr_fidget }),
  null,
);

function guncmdr_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guncmdr_move_stand, sys);
}

const guncmdr_move_walk = mmove(
  FRAME.walk101,
  FRAME.walk124,
  table(ai_walk, [1.5, 2.5, 3, 2.5, 2.3, 3, 2.8, 3.6, 2.8, 2.5, 2.3, 4.3, 3, 1.5, 2.5, 3.3, 2.8, 3, 2, 2, 3.3, 3.6, 3.4, 2.8], {
    0: monster_footstep, 6: monster_footstep, 12: monster_footstep, 18: monster_footstep,
  }),
  null,
);

function guncmdr_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guncmdr_move_walk, sys);
}

const RUN_DISTS = [15, 16, 20, 18, 24, 13.5];

const guncmdr_move_run = mmove(
  FRAME.run101,
  FRAME.run106,
  table(ai_run, RUN_DISTS, { 0: monster_done_dodge, 1: monster_footstep, 4: monster_footstep }),
  null,
);

function guncmdr_run(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);
  M_SetAnimation(self, self.monsterinfo.aiflags & AIFlags.StandGround ? guncmdr_move_stand : guncmdr_move_run, sys);
}

// standing pains
const guncmdr_move_pain1 = mmove(FRAME.pain101, FRAME.pain104, still(ai_move, 4), guncmdr_run);
const guncmdr_move_pain2 = mmove(FRAME.pain201, FRAME.pain204, still(ai_move, 4), guncmdr_run);
const guncmdr_move_pain3 = mmove(FRAME.pain301, FRAME.pain304, table(ai_move, [-3, 0, 0, 0]), guncmdr_run);
const guncmdr_move_pain4 = mmove(
  FRAME.pain401,
  FRAME.pain415,
  table(ai_move, [-17.1, -3.2, 0.9, 3.6, -2.6, 1, -5.1, -6.7, -8.8, 0, 0, -2.1, -2.3, -2.5, 0]),
  guncmdr_run,
);

const guncmdr_move_death1 = mmove(FRAME.death101, FRAME.death118, table(ai_move, [0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), guncmdr_dead);

function guncmdr_pain5_to_death1(self: Entity, sys: EntitySystem): void {
  if (self.health < 0) M_SetAnimation(self, guncmdr_move_death1, sys, false);
}

const guncmdr_move_death2 = mmove(FRAME.death201, FRAME.death204, still(ai_move, 4), guncmdr_dead);

function guncmdr_pain5_to_death2(self: Entity, sys: EntitySystem): void {
  if (self.health < 0 && brandom(sys)) M_SetAnimation(self, guncmdr_move_death2, sys, false);
}

const guncmdr_move_pain5 = mmove(
  FRAME.pain501,
  FRAME.pain524,
  table(ai_move, [-29, -5, -5, -3, 0, 0, 9, 3, 0, 0, 0, -4.6, -4.8, 0, 0, 0, 9.5, 3.4, 0, 0, -2.4, -9, -5, -3.6], {
    5: guncmdr_pain5_to_death2, 8: guncmdr_pain5_to_death1,
  }),
  guncmdr_run,
);

function guncmdr_dead(self: Entity, sys: EntitySystem): void {
  self.mins = fscale({ x: -16, y: -16, z: -24 }, self.scale);
  self.maxs = fscale({ x: 16, y: 16, z: -8 }, self.scale);
  monster_dead(self, sys);
}

function guncmdr_shrink(self: Entity, sys: EntitySystem): void {
  self.maxs = { ...self.maxs, z: Math.fround(-4 * self.scale) };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const guncmdr_move_death6 = mmove(FRAME.death601, FRAME.death614, still(ai_move, 14, { 0: guncmdr_shrink }), guncmdr_dead);

function guncmdr_pain6_to_death6(self: Entity, sys: EntitySystem): void {
  if (self.health < 0) M_SetAnimation(self, guncmdr_move_death6, sys, false);
}

const guncmdr_move_pain6 = mmove(
  FRAME.pain601,
  FRAME.pain632,
  table(ai_move, [16, 16, 12, 5.5, 3, -4.7, -6, 0, 1.8, 0.7, 0, -2.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, -6.1, 10.5, 4.3, 4.7, 1.4, 0, -3.2, 2.3, -4.4, -4.4, -2.4], {
    3: monster_duck_down, 6: guncmdr_pain6_to_death6, 24: monster_duck_up,
  }),
  guncmdr_run,
);

const guncmdr_move_pain7 = mmove(FRAME.pain701, FRAME.pain714, still(ai_move, 14), guncmdr_run);

function guncmdr_pain(self: Entity, other: Entity | null, damage: number, mod: DamageMod, sys: EntitySystem): void {
  monster_done_dodge(self);

  const active = self.monsterinfo.current_move;
  if (active === guncmdr_move_jump || active === guncmdr_move_jump2 || active === guncmdr_move_duck_attack) return;

  const maybeDodge = () => {
    if (sys.rng.frandom() < 0.3) self.monsterinfo.dodge?.(self, other!, sys.frameTimeSeconds, null, false);
  };

  if (sys.timeSeconds < self.pain_debounce_time) {
    maybeDodge();
    return;
  }

  self.pain_debounce_time = timeAfter(sys, 3000);

  sys.sound(self, CHAN_VOICE, brandom(sys) ? sound.pain : sound.pain2, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) {
    maybeDodge();
    return; // no pain anims in nightmare
  }

  const { forward } = fAngleVectors(self.angles);
  const from = other?.origin ?? self.origin;
  const dif = fnormalized({ x: Math.fround(from.x - self.origin.x), y: Math.fround(from.y - self.origin.y), z: 0 });

  if (damage < 35) {
    // small pain
    const r = sys.rng.irandomRange(0, 4);
    const move = r === 0 ? guncmdr_move_pain3 : r === 1 ? guncmdr_move_pain2 : r === 2 ? guncmdr_move_pain1 : guncmdr_move_pain7;
    M_SetAnimation(self, move, sys);
  } else if (fdot(dif, forward) < Math.fround(-0.4)) {
    // large pain from behind (aka Paril)
    M_SetAnimation(self, guncmdr_move_pain6, sys);
    self.pain_debounce_time = Math.round(self.pain_debounce_time * 1000 + 1500) / 1000;
  } else {
    M_SetAnimation(self, brandom(sys) ? guncmdr_move_pain4 : guncmdr_move_pain5, sys);
    self.pain_debounce_time = Math.round(self.pain_debounce_time * 1000 + 1500) / 1000;
  }

  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;

  // PMM - clear duck flag
  if (self.monsterinfo.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);
}

function guncmdr_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin |= 1;
  else self.skin &= ~1;
}

const stepShrink: Think = (self, sys) => {
  monster_footstep(self);
  guncmdr_shrink(self, sys);
};

/** `n` distances, padded with zeros. */
const pad = (dists: number[], n: number) => [...dists, ...new Array<number>(n - dists.length).fill(0)];

const guncmdr_move_death3 = mmove(FRAME.death301, FRAME.death321, table(ai_move, pad([20, 10, 10], 21), { 2: stepShrink, 3: monster_footstep }), guncmdr_dead);

const guncmdr_move_death7 = mmove(
  FRAME.death701,
  FRAME.death730,
  table(ai_move, pad([30, 20, 16, 5, -6, -7], 30), { 2: stepShrink, 3: monster_footstep, 5: monster_footstep, 24: monster_footstep, 27: monster_footstep }),
  guncmdr_dead,
);

const guncmdr_move_death4 = mmove(
  FRAME.death401,
  FRAME.death436,
  table(ai_move, pad([-20, -16, -26, 0, -12, 16, 9.2], 36), { 2: stepShrink, 3: monster_footstep }),
  guncmdr_dead,
);

const guncmdr_move_death5 = mmove(
  FRAME.death501,
  FRAME.death528,
  table(ai_move, [-14, -2.7, -2.5, -4.6, -4, -1.5, 2.3, 2.5, 0, 0, 0, 0, 0, 0, 3.5, 12.9, 3.8, 0, 0, 0, -2.1, -1.3, 0, 0, 3.4, 5.7, 11.2, 0], {
    3: monster_footstep, 4: monster_footstep, 15: monster_footstep, 27: monster_footstep,
  }),
  guncmdr_dead,
);

function guncmdr_die(self: Entity, inflictor: Entity | null, damage: number, point: Vec3, mod: DamageMod, sys: EntitySystem): void {
  const f = Math.fround;
  const active = self.monsterinfo.current_move;

  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);

    const head_gib = active !== guncmdr_move_death5 ? 'models/objects/gibs/sm_meat/tris.md2' : 'models/monsters/gunner/gibs/head.md2';

    self.skin = Math.trunc(self.skin / 2);

    ThrowGibs(
      self,
      damage,
      [
        { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
        { count: 2, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { count: 1, name: 'models/objects/gibs/gear/tris.md2' },
        { name: 'models/monsters/gunner/gibs/chest.md2', type: GIB_SKINNED },
        { name: 'models/monsters/gunner/gibs/garm.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/gunner/gibs/gun.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/gunner/gibs/foot.md2', type: GIB_SKINNED },
        { name: head_gib, type: GIB_SKINNED | GIB_HEAD },
      ],
      sys,
    );
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  sys.sound(self, CHAN_VOICE, sound.death, 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  // these animations cleanly transitions to death, so just keep going
  if (active === guncmdr_move_pain5 && self.frame < FRAME.pain508) return;
  if (active === guncmdr_move_pain6 && self.frame < FRAME.pain607) return;

  const { forward } = fAngleVectors(self.angles);
  const from = inflictor?.origin ?? self.origin;
  const dif = fnormalized({ x: f(from.x - self.origin.x), y: f(from.y - self.origin.y), z: 0 });

  // off with da head
  if (Math.abs(f(f(self.origin.z + self.viewheight) - point.z)) <= 4 && self.velocity.z < 65) {
    M_SetAnimation(self, guncmdr_move_death5, sys);

    const head = ThrowGib(self, 'models/monsters/gunner/gibs/head.md2', damage, GIB_NONE, self.scale, sys);

    if (head) {
      head.angles = { ...self.angles };
      head.origin = fadd(self.origin, { x: 0, y: 0, z: 24 });
      const headDir = fsub(self.origin, from);
      const len = flength(headDir);
      head.velocity = { x: f(f(headDir.x / len) * 100), y: f(f(headDir.y / len) * 100), z: 200 };
      head.avelocity = fscale(head.avelocity, f(0.15));
      sys.linkentity(head);
    }
  } else if (fdot(dif, forward) < f(-0.4)) {
    // damage came from behind; use backwards death
    const r = sys.rng.irandomRange(0, active === guncmdr_move_pain6 ? 2 : 3);
    M_SetAnimation(self, r === 0 ? guncmdr_move_death3 : r === 1 ? guncmdr_move_death7 : guncmdr_move_pain6, sys);
  } else {
    const r = sys.rng.irandomRange(0, active === guncmdr_move_pain5 ? 1 : 2);
    M_SetAnimation(self, r === 0 ? guncmdr_move_death4 : guncmdr_move_pain5, sys);
  }
}

function guncmdr_opengun(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sound.open, 1, ATTN_IDLE, 0);
}

function GunnerCmdrFire(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  const flash_number = self.frame >= FRAME.attack401 && self.frame <= FRAME.attack505 ? MZ2.GUNCMDR_CHAINGUN_2 : MZ2.GUNCMDR_CHAINGUN_1;

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, forward, right, sys);
  const aim = PredictAim(sys, self, enemy, start, 800, false, f(sys.rng.frandom() * f(0.3))).aimdir;
  const spread = (v: number) => f(v + f(sys.rng.crandomOpen() * f(0.025)));
  const x = spread(aim.x);
  const y = spread(aim.y);
  const z = spread(aim.z);
  monster_fire_flechette(self, start, { x, y, z }, 4, 800, flash_number, sys);
}

const guncmdr_move_attack_chain = mmove(FRAME.attack101, FRAME.attack106, still(ai_charge, 6, { 4: guncmdr_opengun }), guncmdr_fire_chain);
const guncmdr_move_fire_chain = mmove(FRAME.attack107, FRAME.attack112, every(ai_charge, 6, GunnerCmdrFire), guncmdr_refire_chain);
const guncmdr_move_fire_chain_run = mmove(
  FRAME.run201,
  FRAME.run206,
  table(ai_charge, RUN_DISTS, Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [i, GunnerCmdrFire]))),
  guncmdr_refire_chain,
);

/** 5.1f * 2.0f and friends: the sidesteps' distances. */
const DODGE_DISTS = [5.1, 9, 3.5, 3.6, -1].map((d) => Math.fround(Math.fround(d) * 2));
const dodgeFire = Object.fromEntries([0, 1, 2, 3, 4].map((i) => [i, GunnerCmdrFire]));
const guncmdr_move_fire_chain_dodge_right = mmove(FRAME.attack401, FRAME.attack405, table(ai_charge, DODGE_DISTS, dodgeFire), guncmdr_refire_chain);
const guncmdr_move_fire_chain_dodge_left = mmove(FRAME.attack501, FRAME.attack505, table(ai_charge, DODGE_DISTS, dodgeFire), guncmdr_refire_chain);

const guncmdr_move_endfire_chain = mmove(FRAME.attack118, FRAME.attack124, still(ai_charge, 7, { 2: guncmdr_opengun }), guncmdr_run);

function GunnerCmdrGrenade(self: Entity, sys: EntitySystem): void {
  const f = Math.fround;
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return; // PGM

  // pmm
  const blindfire = !!(self.monsterinfo.aiflags & AIFlags.ManualSteering);

  const shots: Record<number, [number, number]> = {
    [FRAME.attack205]: [f(-0.1), MZ2.GUNCMDR_GRENADE_MORTAR_1],
    [FRAME.attack208]: [0, MZ2.GUNCMDR_GRENADE_MORTAR_2],
    [FRAME.attack211]: [f(0.1), MZ2.GUNCMDR_GRENADE_MORTAR_3],
    [FRAME.attack304]: [f(-0.1), MZ2.GUNCMDR_GRENADE_FRONT_1],
    [FRAME.attack307]: [0, MZ2.GUNCMDR_GRENADE_FRONT_2],
    [FRAME.attack310]: [f(0.1), MZ2.GUNCMDR_GRENADE_FRONT_3],
    [FRAME.attack911]: [0.25, MZ2.GUNCMDR_GRENADE_CROUCH_1],
    [FRAME.attack912]: [0, MZ2.GUNCMDR_GRENADE_CROUCH_2],
    [FRAME.attack913]: [-0.25, MZ2.GUNCMDR_GRENADE_CROUCH_3],
  };
  const shot = shots[self.frame];
  if (!shot) return;
  const [spread, flash_number] = shot;
  const mortar = flash_number >= MZ2.GUNCMDR_GRENADE_MORTAR_1 && flash_number <= MZ2.GUNCMDR_GRENADE_MORTAR_3;
  const front = flash_number >= MZ2.GUNCMDR_GRENADE_FRONT_1 && flash_number <= MZ2.GUNCMDR_GRENADE_FRONT_3;
  const crouch = flash_number >= MZ2.GUNCMDR_GRENADE_CROUCH_1 && flash_number <= MZ2.GUNCMDR_GRENADE_CROUCH_3;

  // if we're shooting blind and we still can't see our enemy
  let target: Vec3;
  if (blindfire && !visible(self, enemy, sys)) {
    // and we have a valid blind_fire_target
    const t = self.monsterinfo.blind_fire_target;
    if (!t || !(t.x || t.y || t.z)) return;
    target = t;
  } else {
    target = enemy.origin;
  }

  const { forward, right, up } = fAngleVectors(self.angles); // PGM
  const start = M_ProjectFlashSource(self, monster_flash_offset[flash_number]!, forward, right, sys);

  // PGM
  let pitch = 0;
  if (!crouch) {
    let aim = fsub(target, self.origin);
    const dist = flength(aim);
    // aim up if they're on the same level as me and far away.
    if (dist > 512 && aim.z < 64 && aim.z > -64) aim = { ...aim, z: f(aim.z + f(dist - 512)) };
    aim = fnormalized(aim);
    pitch = aim.z;
    if (pitch > f(0.4)) pitch = f(0.4);
    else if (pitch < -0.5) pitch = -0.5;

    if (f(enemy.absmin.z - self.absmax.z) > 16 && mortar) pitch = f(pitch + 0.5);
  }
  // PGM

  if (front) pitch = f(pitch - f(0.05));

  let aim: Vec3;
  if (!crouch) {
    aim = fnormalized(fadd(fadd(forward, fscale(right, spread)), fscale(up, pitch)));
  } else {
    aim = PredictAim(sys, self, enemy, start, 800, false, 0).aimdir;
    aim = fnormalized(fadd(aim, fscale(right, spread)));
  }

  if (crouch) {
    const inner_spread = 0.125;
    for (let i = 0; i < 3; i++) {
      fire_ionripper(self, start, fadd(aim, fscale(right, -(inner_spread * 2) + inner_spread * (i + 1))), 15, 800, EntityEffects.Boomerang, sys);
    }
    monster_muzzleflash(self, start, flash_number, sys);
    return;
  }

  // mortar fires farther
  const speed = mortar ? MORTAR_SPEED : GRENADE_SPEED;

  // try search for best pitch
  const pitched = M_CalculatePitchToFire(sys, self, target, start, aim, speed, 2.5, mortar);
  // g++ evaluates a call's arguments right to left, so id's draws the up adjust first
  const up_adjust = pitched ? f(sys.rng.frandom() * 10) : f(200 + f(sys.rng.crandomOpen() * 10));
  const right_adjust = f(sys.rng.crandomOpen() * 10);
  monster_fire_grenade(self, start, pitched ? pitched.aimDir : aim, 50, speed, flash_number, right_adjust, up_adjust, sys);
}

const guncmdr_move_attack_mortar = mmove(
  FRAME.attack201,
  FRAME.attack221,
  still(ai_charge, 21, { 4: GunnerCmdrGrenade, 7: GunnerCmdrGrenade, 10: GunnerCmdrGrenade, 13: monster_duck_up }),
  guncmdr_run,
);

function guncmdr_grenade_mortar_resume(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guncmdr_move_attack_mortar, sys);
  self.monsterinfo.attack_state = AttackState.Straight;
  self.frame = self.count;
}

const guncmdr_move_attack_mortar_dodge = mmove(FRAME.duckstep01, FRAME.duckstep06, table(ai_charge, [11, 12, 16, 16, 12, 11]), guncmdr_grenade_mortar_resume);

const guncmdr_move_attack_grenade_back = mmove(
  FRAME.attack302,
  FRAME.attack321,
  table(ai_charge, [-2, -1.5, -0.5, -6, -4, -2.5, -7, -3.5, -1.1, -4.6, 1.9, 1, -4.5, 3.2, 4.4, -6.5, -6.1, 3, -0.7, -1], {
    2: GunnerCmdrGrenade, 5: GunnerCmdrGrenade, 8: GunnerCmdrGrenade,
  }),
  guncmdr_run,
);

function guncmdr_grenade_back_dodge_resume(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, guncmdr_move_attack_grenade_back, sys);
  self.monsterinfo.attack_state = AttackState.Straight;
  self.frame = self.count;
}

const guncmdr_move_attack_grenade_back_dodge_right = mmove(FRAME.attack601, FRAME.attack605, table(ai_charge, DODGE_DISTS), guncmdr_grenade_back_dodge_resume);
const guncmdr_move_attack_grenade_back_dodge_left = mmove(FRAME.attack701, FRAME.attack705, table(ai_charge, DODGE_DISTS), guncmdr_grenade_back_dodge_resume);

function guncmdr_kick_finished(self: Entity, sys: EntitySystem): void {
  self.monsterinfo.melee_debounce_time = timeAfter(sys, 3000);
  self.monsterinfo.attack?.(self, sys);
}

function guncmdr_kick(self: Entity, sys: EntitySystem): void {
  if (fire_hit(self, { x: MELEE_DISTANCE, y: 0, z: -32 }, 15, 400, sys)) {
    const enemy = self.enemy;
    if (enemy?.client && enemy.velocity.z < 270) enemy.velocity = { ...enemy.velocity, z: 270 };
  }
}

const guncmdr_move_attack_kick = mmove(FRAME.attack801, FRAME.attack808, table(ai_charge, [-7.7, -4.9, 12.6, 0, -3, 0, -4.1, 8.6], { 2: guncmdr_kick }), guncmdr_kick_finished);

function guncmdr_attack(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);

  const enemy = self.enemy;
  if (!enemy) return;
  const d = range_to(self, enemy);
  const { forward, right } = fAngleVectors(self.angles); // PGM
  const clear = (flash: number) => M_CheckClearShot(self, monster_flash_offset[flash]!, sys);
  const canLob = (flash: number, speed: number, mortar: boolean) =>
    M_CalculatePitchToFire(
      sys, self, enemy.origin, M_ProjectFlashSource(self, monster_flash_offset[flash]!, forward, right, sys),
      fnormalized(fsub(enemy.origin, self.origin)), speed, 2.5, mortar,
    ) !== null;

  // (bad_area, the tesla's, is not ported)
  // kick close enemies
  if (d < RANGE_MELEE && (self.monsterinfo.melee_debounce_time ?? 0) < sys.timeSeconds) {
    M_SetAnimation(self, guncmdr_move_attack_kick, sys);
  } else if ((d <= RANGE_GRENADE || brandom(sys)) && clear(MZ2.GUNCMDR_CHAINGUN_1)) {
    M_SetAnimation(self, guncmdr_move_attack_chain, sys);
  } else if (
    // enemy is far below or above us, always try mortar
    (d >= RANGE_GRENADE_MORTAR || Math.abs(Math.fround(self.absmin.z - enemy.absmax.z)) > 64) &&
    clear(MZ2.GUNCMDR_GRENADE_MORTAR_1) &&
    canLob(MZ2.GUNCMDR_GRENADE_MORTAR_1, MORTAR_SPEED, true)
  ) {
    M_SetAnimation(self, guncmdr_move_attack_mortar, sys);
    monster_duck_down(self, sys);
  } else if (clear(MZ2.GUNCMDR_GRENADE_FRONT_1) && !(self.monsterinfo.aiflags & AIFlags.StandGround) && canLob(MZ2.GUNCMDR_GRENADE_FRONT_1, GRENADE_SPEED, false)) {
    M_SetAnimation(self, guncmdr_move_attack_grenade_back, sys);
  } else if (self.monsterinfo.aiflags & AIFlags.StandGround) {
    M_SetAnimation(self, guncmdr_move_attack_chain, sys);
  }
}

/** Whether to fire the chaingun on the run at a distant enemy. */
function chaseFiring(self: Entity, sys: EntitySystem): boolean {
  return !(self.monsterinfo.aiflags & AIFlags.StandGround) && !!self.enemy && range_to(self, self.enemy) > RANGE_CHAINGUN_RUN && ai_check_move(self, 8, sys);
}

function guncmdr_fire_chain(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, chaseFiring(self, sys) ? guncmdr_move_fire_chain_run : guncmdr_move_fire_chain, sys);
}

function guncmdr_refire_chain(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);
  self.monsterinfo.attack_state = AttackState.Straight;

  if (self.enemy && self.enemy.health > 0 && visible(self, self.enemy, sys) && sys.rng.frandom() <= 0.5) {
    M_SetAnimation(self, chaseFiring(self, sys) ? guncmdr_move_fire_chain_run : guncmdr_move_fire_chain, sys, false);
    return;
  }
  M_SetAnimation(self, guncmdr_move_endfire_chain, sys, false);
}

// PGM
function guncmdr_jump_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(fadd(self.velocity, fscale(forward, 100)), fscale(up, 300));
}

function guncmdr_jump2_now(self: Entity): void {
  const { forward, up } = fAngleVectors(self.angles);
  self.velocity = fadd(fadd(self.velocity, fscale(forward, 150)), fscale(up, 400));
}

function guncmdr_jump_wait_land(self: Entity, sys: EntitySystem): void {
  if (self.groundentity === null) {
    self.monsterinfo.nextframe = self.frame;
    if (monster_jump_finished(sys, self)) self.monsterinfo.nextframe = self.frame + 1;
  } else {
    self.monsterinfo.nextframe = self.frame + 1;
  }
}

const guncmdr_move_jump = mmove(FRAME.jump01, FRAME.jump10, still(ai_move, 10, { 3: guncmdr_jump_now, 6: guncmdr_jump_wait_land }), guncmdr_run);
const guncmdr_move_jump2 = mmove(
  FRAME.jump01,
  FRAME.jump10,
  table(ai_move, pad([-8, -4, -4], 10), { 3: guncmdr_jump2_now, 6: guncmdr_jump_wait_land }),
  guncmdr_run,
);

function guncmdr_jump(self: Entity, result: BlockedJumpResult, sys: EntitySystem): void {
  if (!self.enemy) return;
  monster_done_dodge(self);
  M_SetAnimation(self, result === BlockedJumpResult.JUMP_JUMP_UP ? guncmdr_move_jump2 : guncmdr_move_jump, sys);
}

function GunnerCmdrCounter(self: Entity, sys: EntitySystem): void {
  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, { x: 20, y: 0, z: 14 }, forward, right, sys);
  const tr = sys.trace(self.origin, null, null, start, self, MASK_SOLID);
  sys.multicast(tr.endpos, MulticastType.Phs, ServerCommand.temp_entity, TempEntity.BERSERK_SLAM, tr.endpos, forward);

  T_SlamRadiusDamage(tr.endpos, self, self, 15, 250, self, 200, DamageMod.UNKNOWN, sys);
}

const guncmdr_move_duck_attack = mmove(
  FRAME.attack901,
  FRAME.attack919,
  [
    ...table(ai_move, [3.6, 5.6, 8.4, 2], { 1: monster_duck_down, 3: monster_duck_hold }),
    ...table(ai_charge, [0, 0, 0, 0, 0, 0, 0, 9.5, -1.5, 0, 0, 0, 11, 2, 5.6], { 7: GunnerCmdrCounter, 10: monster_duck_up }),
  ],
  guncmdr_run,
);

function guncmdr_duck(self: Entity, sys: EntitySystem): boolean {
  const active = self.monsterinfo.current_move;
  if (active === guncmdr_move_jump2 || active === guncmdr_move_jump) return false;

  if (
    active === guncmdr_move_fire_chain_dodge_left ||
    active === guncmdr_move_fire_chain_dodge_right ||
    active === guncmdr_move_attack_grenade_back_dodge_left ||
    active === guncmdr_move_attack_grenade_back_dodge_right ||
    active === guncmdr_move_attack_mortar_dodge
  ) {
    // if we're dodging, don't duck
    self.monsterinfo.unduck?.(self);
    return false;
  }

  M_SetAnimation(self, guncmdr_move_duck_attack, sys);
  return true;
}

function guncmdr_sidestep(self: Entity, sys: EntitySystem): boolean {
  const mi = self.monsterinfo;
  const active = mi.current_move;

  // use special dodge during the main firing anim
  if (active === guncmdr_move_fire_chain || active === guncmdr_move_fire_chain_run) {
    M_SetAnimation(self, !mi.lefty ? guncmdr_move_fire_chain_dodge_right : guncmdr_move_fire_chain_dodge_left, sys, false);
    return true;
  }

  // for backwards mortar, back up where we are in the animation and do a quick dodge
  if (active === guncmdr_move_attack_grenade_back) {
    self.count = self.frame;
    M_SetAnimation(self, !mi.lefty ? guncmdr_move_attack_grenade_back_dodge_right : guncmdr_move_attack_grenade_back_dodge_left, sys, false);
    return true;
  }

  // use crouch-move for mortar dodge
  if (active === guncmdr_move_attack_mortar) {
    self.count = self.frame;
    M_SetAnimation(self, guncmdr_move_attack_mortar_dodge, sys, false);
    return true;
  }

  // regular sidestep during run
  if (active === guncmdr_move_run) {
    M_SetAnimation(self, guncmdr_move_run, sys, true);
    return true;
  }

  return false;
}

function guncmdr_blocked(self: Entity, dist: number, sys: EntitySystem): boolean {
  if (blocked_checkplat(sys, self, dist)) return true;
  const result = blocked_checkjump(sys, self, dist);
  if (result !== BlockedJumpResult.NO_JUMP) {
    if (result !== BlockedJumpResult.JUMP_TURN) guncmdr_jump(self, result, sys);
    return true;
  }
  return false;
}

/** QUAKED monster_guncmdr (1 .5 0) (-16 -16 -24) (16 16 32) Ambush Trigger_Spawn Sight NoJumping */
export function SP_monster_guncmdr(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }

  self.classname = 'monster_guncmdr';
  for (const name of Object.values(sound)) sys.soundIndex(name);
  sys.soundIndex('guncmdr/gcdratck2.wav');
  sys.soundIndex('guncmdr/gcdratck3.wav');

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/gunner/tris.md2';
  self.modelindex = sys.modelIndex(self.model);

  for (const gib of ['chest', 'foot', 'garm', 'gun', 'head']) sys.modelIndex(`models/monsters/gunner/gibs/${gib}.md2`);

  self.scale = 1.25;
  self.mins = { x: -16, y: -16, z: -24 };
  self.maxs = { x: 16, y: 16, z: 36 };
  self.skin = 2;

  self.health = Math.trunc(Math.fround(325 * context.health_multiplier));
  self.max_health = self.health;
  self.gib_health = -175;
  self.mass = 255;

  self.pain = SP_monster_guncmdr_pain(sys);
  self.die = SP_monster_guncmdr_die(sys);

  const mi = self.monsterinfo;
  mi.stand = SP_monster_guncmdr_stand(sys);
  mi.walk = SP_monster_guncmdr_walk(sys);
  mi.run = SP_monster_guncmdr_run(sys);
  // pmm
  mi.dodge = SP_monster_guncmdr_dodge(sys);
  mi.duck = SP_monster_guncmdr_duck(sys);
  mi.unduck = SP_monster_guncmdr_unduck(sys);
  mi.sidestep = SP_monster_guncmdr_sidestep(sys);
  mi.blocked = SP_monster_guncmdr_blocked(sys); // PGM
  // pmm
  mi.attack = SP_monster_guncmdr_attack(sys);
  mi.melee = undefined;
  mi.sight = SP_monster_guncmdr_sight(sys);
  mi.search = SP_monster_guncmdr_search(sys);
  mi.setskin = guncmdr_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, guncmdr_move_stand, sys);
  mi.scale = MODEL_SCALE;

  if (!('power_armor_power' in context.keyValues)) mi.power_armor_power = 200;
  if (!('power_armor_type' in context.keyValues)) mi.power_armor_type = ItemId.IT_ITEM_POWER_SHIELD;

  mi.can_jump = !(self.spawnflags & SPAWNFLAG_GUNCMDR_NOJUMPING);
  mi.drop_height = 192;
  mi.jump_height = 40;

  walkmonster_start(self, sys);
}

export function registerGunCommanderSpawns(registry: SpawnRegistry): void {
  registry.register('monster_guncmdr', SP_monster_guncmdr);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_guncmdr_pain = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_pain', (sys: EntitySystem): PainCallback => (s, other, _kick, damage, mod) => guncmdr_pain(s, other, damage, mod, sys));
const SP_monster_guncmdr_die = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, inflictor, _attacker, damage, point, mod) => guncmdr_die(s, inflictor, damage, point, mod, sys));
const SP_monster_guncmdr_stand = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => guncmdr_stand(s, sys));
const SP_monster_guncmdr_walk = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => guncmdr_walk(s, sys));
const SP_monster_guncmdr_run = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => guncmdr_run(s, sys));
const SP_monster_guncmdr_dodge = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta, tr, gravity) => M_MonsterDodge(s, attacker, eta, tr, !!gravity, sys));
const SP_monster_guncmdr_duck = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_duck', (sys: EntitySystem): NonNullable<MonsterInfo['duck']> => (s) => guncmdr_duck(s, sys));
const SP_monster_guncmdr_unduck = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_unduck', (sys: EntitySystem): NonNullable<MonsterInfo['unduck']> => (s) => monster_duck_up(s, sys));
const SP_monster_guncmdr_sidestep = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_sidestep', (sys: EntitySystem): NonNullable<MonsterInfo['sidestep']> => (s) => guncmdr_sidestep(s, sys));
const SP_monster_guncmdr_blocked = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => guncmdr_blocked(s, dist, sys));
const SP_monster_guncmdr_attack = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => guncmdr_attack(s, sys));
const SP_monster_guncmdr_sight = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => guncmdr_sight(s, sys));
const SP_monster_guncmdr_search = bound('entities/monsters/gunnerCommander:SP_monster_guncmdr_search', (sys: EntitySystem): NonNullable<MonsterInfo['search']> => (s) => guncmdr_search(s, sys));

saveables('entities/monsters/gunnerCommander', { guncmdr_idlesound, guncmdr_fidget, guncmdr_stand, guncmdr_run, guncmdr_pain5_to_death1, guncmdr_pain5_to_death2, guncmdr_dead, guncmdr_shrink, guncmdr_pain6_to_death6, guncmdr_setskin, stepShrink, guncmdr_opengun, GunnerCmdrFire, GunnerCmdrGrenade, guncmdr_grenade_mortar_resume, guncmdr_grenade_back_dodge_resume, guncmdr_kick_finished, guncmdr_kick, guncmdr_fire_chain, guncmdr_refire_chain, guncmdr_jump_now, guncmdr_jump2_now, guncmdr_jump_wait_land, GunnerCmdrCounter, SP_monster_guncmdr, guncmdr_move_fidget, guncmdr_move_stand, guncmdr_move_walk, guncmdr_move_run, guncmdr_move_pain1, guncmdr_move_pain2, guncmdr_move_pain3, guncmdr_move_pain4, guncmdr_move_death1, guncmdr_move_death2, guncmdr_move_pain5, guncmdr_move_death6, guncmdr_move_pain6, guncmdr_move_pain7, guncmdr_move_death3, guncmdr_move_death7, guncmdr_move_death4, guncmdr_move_death5, guncmdr_move_attack_chain, guncmdr_move_fire_chain, guncmdr_move_fire_chain_run, guncmdr_move_fire_chain_dodge_right, guncmdr_move_fire_chain_dodge_left, guncmdr_move_endfire_chain, guncmdr_move_attack_mortar, guncmdr_move_attack_mortar_dodge, guncmdr_move_attack_grenade_back, guncmdr_move_attack_grenade_back_dodge_right, guncmdr_move_attack_grenade_back_dodge_left, guncmdr_move_attack_kick, guncmdr_move_jump, guncmdr_move_jump2, guncmdr_move_duck_attack });

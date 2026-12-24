/**
 * monster_chick and monster_chick_heat (the Iron Maiden), ported from the rerelease's m_chick.cpp:
 * the rocket with its blind fire and leading, the slash, the ducks and sidesteps. The v321 ruleset's
 * chick is chick321.ts.
 */
import { MASK_PROJECTILE, type Vec3 } from '@quake2ts/shared';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to, visible } from '../../ai/g_ai.js';
import { AIFlags, AttackState, RANGE_MELEE } from '../../ai/constants.js';
import { vectoyaw } from '../../ai/m_move.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { PredictAim, blocked_checkplat } from '../../ai/rogue.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, fadd, fnormalized, fscale, fsub } from '../../fvec.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { monster_fire_heat } from './attack.js';
import { SP_monster_chick321 } from './chick321.js';
import { MZ2, monster_flash_offset } from './flash.js';
import {
  GIB_HEAD,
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
  monster_fire_rocket,
  monster_footstep,
  randomTime,
  timeAfter,
} from './support.js';
import { saveables, bound } from '../../save/saveable.js';
import type { PainCallback } from '../entity.js';
import type { MonsterInfo } from '../entity.js';

/** m_chick.h: the frames this file names. */
const FRAME = {
  attak101: 0, attak113: 12, attak114: 13, attak127: 26, attak128: 27, attak132: 31, attak201: 32, attak203: 34,
  attak204: 35, attak212: 43, attak213: 44, attak216: 47, death101: 48, death112: 59, death201: 60, death223: 82,
  duck01: 83, duck07: 89, pain101: 90, pain105: 94, pain201: 95, pain205: 99, pain301: 100, pain321: 120,
  stand101: 121, stand130: 150, stand201: 151, stand230: 180, walk01: 181, walk10: 190, walk11: 191, walk20: 200,
} as const;

const MODEL_SCALE = 1;
const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const ATTN_NORM = 1;
const ATTN_IDLE = 2;
const f = Math.fround;

const soundNames = [
  'chkatck1', 'chkatck2', 'chkatck3', 'chkatck4', 'chkatck5', 'chkdeth1', 'chkdeth2', 'chkfall1', 'chkidle1', 'chkidle2',
  'chkpain1', 'chkpain2', 'chkpain3', 'chksght1', 'chksrch1',
];

type Think = (self: Entity, sys: EntitySystem) => void;

const many = (count: number, thinks: Record<number, Think> = {}) => mframes(ai_stand, 0, thinks, count) as MonsterFrame[];
const moves = (first: number, last: number, ai: typeof ai_move, dists: number[], thinks: Record<number, Think> = {}, end: Think | null = null) =>
  mmove(first, last, mframes(ai, dists, thinks), end);

function ChickMoan(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, sys.rng.frandom() < 0.5 ? 'chick/chkidle1.wav' : 'chick/chkidle2.wav', 1, ATTN_IDLE, 0);
}

function chick_fidget(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.StandGround) return;
  if (self.enemy) return;
  if (sys.rng.frandom() <= f(0.3)) M_SetAnimation(self, chick_move_fidget, sys);
}

const chick_move_fidget: MonsterMove = mmove(FRAME.stand201, FRAME.stand230, many(30, { 8: ChickMoan }), (s, sys) => chick_stand(s, sys));
const chick_move_stand: MonsterMove = mmove(FRAME.stand101, FRAME.stand130, many(30, { 29: chick_fidget }), null);

function chick_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, chick_move_stand, sys);
}

const runEnd: Think = (s, sys) => chick_run(s, sys);

const chick_move_start_run = moves(FRAME.walk01, FRAME.walk10, ai_run, [1, 0, 0, -1, -1, 0, 1, 3, 6, 3],
  { 2: monster_footstep, 4: monster_footstep }, runEnd);

const chick_move_run = moves(FRAME.walk11, FRAME.walk20, ai_run, [6, 8, 13, 5, 7, 4, 11, 5, 9, 7],
  { 1: monster_footstep, 3: monster_done_dodge, 6: monster_footstep });

const chick_move_walk = moves(FRAME.walk11, FRAME.walk20, ai_walk, [6, 8, 13, 5, 7, 4, 11, 5, 9, 7],
  { 1: monster_footstep, 6: monster_footstep });

function chick_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, chick_move_walk, sys);
}

function chick_run(self: Entity, sys: EntitySystem): void {
  monster_done_dodge(self);

  if (self.monsterinfo.aiflags & AIFlags.StandGround) {
    M_SetAnimation(self, chick_move_stand, sys);
    return;
  }

  const move = self.monsterinfo.current_move;
  M_SetAnimation(self, move === chick_move_walk || move === chick_move_start_run ? chick_move_run : chick_move_start_run, sys);
}

const zeros = (n: number) => new Array<number>(n).fill(0);

const chick_move_pain1 = moves(FRAME.pain101, FRAME.pain105, ai_move, zeros(5), {}, runEnd);
const chick_move_pain2 = moves(FRAME.pain201, FRAME.pain205, ai_move, zeros(5), {}, runEnd);
const chick_move_pain3 = moves(FRAME.pain301, FRAME.pain321, ai_move,
  [0, 0, -6, 3, 11, 3, 0, 0, 4, 1, 0, -3, -4, 5, 7, -2, 3, -5, -2, -8, 2],
  { 1: monster_footstep, 3: monster_footstep, 5: monster_footstep, 20: monster_footstep }, runEnd);

function chick_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  monster_done_dodge(self);

  if (sys.timeSeconds < self.pain_debounce_time) return;
  self.pain_debounce_time = timeAfter(sys, 3000);

  const r = sys.rng.frandom();
  const sound = r < f(0.33) ? 'chick/chkpain1.wav' : r < f(0.66) ? 'chick/chkpain2.wav' : 'chick/chkpain3.wav';
  sys.sound(self, CHAN_VOICE, sound, 1, ATTN_NORM, 0);

  if (!M_ShouldReactToPain(self, mod, sys)) return; // no pain anims in nightmare

  // PMM - clear this from blindfire
  self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;

  if (damage <= 10) M_SetAnimation(self, chick_move_pain1, sys);
  else if (damage <= 25) M_SetAnimation(self, chick_move_pain2, sys);
  else M_SetAnimation(self, chick_move_pain3, sys);

  // PMM - clear duck flag
  if (self.monsterinfo.aiflags & AIFlags.Ducked) monster_duck_up(self, sys);
}

function chick_setskin(self: Entity): void {
  if (self.health < Math.trunc(self.max_health / 2)) self.skin |= 1;
  else self.skin &= ~1;
}

function chick_dead(self: Entity, sys: EntitySystem): void {
  self.mins = { x: -16, y: -16, z: 0 };
  self.maxs = { x: 16, y: 16, z: 8 };
  monster_dead(self, sys);
}

function chick_shrink(self: Entity, sys: EntitySystem): void {
  self.maxs = { ...self.maxs, z: 12 };
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
}

const deadEnd: Think = (s, sys) => chick_dead(s, sys);

const chick_move_death2 = moves(FRAME.death201, FRAME.death223, ai_move,
  [-6, 0, -1, -5, 0, -1, -2, 1, 10, 2, 3, 1, 2, 0, 3, 3, 1, -3, -5, 4, 15, 14, 1],
  { 3: monster_footstep, 10: monster_footstep, 16: monster_footstep, 20: chick_shrink, 21: monster_footstep }, deadEnd);

const chick_move_death1 = moves(FRAME.death101, FRAME.death112, ai_move, [0, 0, -7, 4, 11, 0, 0, 0, 0, 0, 0, 0],
  { 1: monster_footstep, 3: monster_footstep, 4: chick_shrink, 6: monster_footstep, 10: monster_footstep }, deadEnd);

function chick_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  // check for gib
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    self.skin = Math.trunc(self.skin / 2);
    ThrowGibs(
      self,
      damage,
      [
        { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
        { count: 3, name: 'models/objects/gibs/sm_meat/tris.md2' },
        { name: 'models/monsters/bitch/gibs/arm.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/bitch/gibs/foot.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/bitch/gibs/tube.md2', type: GIB_SKINNED | GIB_UPRIGHT },
        { name: 'models/monsters/bitch/gibs/chest.md2', type: GIB_SKINNED },
        { name: 'models/monsters/bitch/gibs/head.md2', type: GIB_HEAD | GIB_SKINNED },
      ],
      sys,
    );
    self.deadflag = DeadFlag.Dead;
    return;
  }

  if (self.deadflag) return;

  // regular death
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;

  if (!brandom(sys)) {
    M_SetAnimation(self, chick_move_death1, sys);
    sys.sound(self, CHAN_VOICE, 'chick/chkdeth1.wav', 1, ATTN_NORM, 0);
  } else {
    M_SetAnimation(self, chick_move_death2, sys);
    sys.sound(self, CHAN_VOICE, 'chick/chkdeth2.wav', 1, ATTN_NORM, 0);
  }
}

// PMM - changes to duck code for new dodge
const chick_move_duck = moves(FRAME.duck01, FRAME.duck07, ai_move, [0, 1, 4, -4, -5, 3, 1],
  { 0: monster_duck_down, 2: monster_duck_hold, 4: monster_duck_up }, runEnd);

function ChickSlash(self: Entity, sys: EntitySystem): void {
  const aim = { x: MELEE_DISTANCE, y: self.mins.x, z: 10 };
  sys.sound(self, CHAN_WEAPON, 'chick/chkatck3.wav', 1, ATTN_NORM, 0);
  fire_hit(self, aim, 10 + sys.rng.irandom(6), 100, sys);
}

function ChickRocket(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  const blindfire = !!(mi.aiflags & AIFlags.ManualSteering);
  const enemy = self.enemy;
  if (!enemy || !enemy.inUse) return;

  const { forward, right } = fAngleVectors(self.angles);
  const start = M_ProjectFlashSource(self, monster_flash_offset[MZ2.CHICK_ROCKET_1]!, forward, right, sys);

  // [Paril-KEX]
  const rocketSpeed = self.skin > 1 ? 500 : 650;

  const target: Vec3 = blindfire ? (mi.blind_fire_target ?? { x: 0, y: 0, z: 0 }) : enemy.origin;
  let vec: Vec3;
  let dir: Vec3;
  if (blindfire) {
    vec = { ...target };
  } else if (sys.rng.frandom() < f(0.33) || start.z < enemy.absmin.z) {
    // don't shoot at feet if they're above where i'm shooting from.
    vec = { ...target, z: f(target.z + enemy.viewheight) };
  } else {
    vec = { ...target, z: f(enemy.absmin.z + 1) };
  }
  dir = fsub(vec, start);

  // PMM - lead target (not when blindfiring)
  if (!blindfire && sys.rng.frandom() < f(0.35)) ({ aimdir: dir, aimpoint: vec } = PredictAim(sys, self, enemy, start, rocketSpeed, false, 0));

  dir = fnormalized(dir);

  const fire = (d: Vec3, turn: number) => {
    if (self.skin > 1) monster_fire_heat(self, start, d, 50, rocketSpeed, MZ2.CHICK_ROCKET_1, f(turn), sys);
    else monster_fire_rocket(self, start, d, 50, rocketSpeed, MZ2.CHICK_ROCKET_1, sys);
  };

  // paranoia, make sure we're not shooting a target right next to us
  const trace = sys.trace(start, null, null, vec, self, MASK_PROJECTILE);
  if (blindfire) {
    // blindfire has different fail criteria for the trace
    const clear = (tr: typeof trace) => !(tr.startsolid || tr.allsolid || tr.fraction < 0.5);
    if (clear(trace)) {
      fire(dir, 0.075);
      return;
    }
    // try shifting the target to the left a little, then to the right
    for (const shift of [-10, 10]) {
      const shifted = fadd(target, fscale(right, shift));
      if (clear(sys.trace(start, null, null, shifted, self, MASK_PROJECTILE))) {
        fire(fnormalized(fsub(shifted, start)), 0.075);
        return;
      }
    }
  } else if (trace.fraction > 0.5 || (trace.ent && trace.ent.solid !== Solid.Bsp)) {
    fire(dir, 0.15);
  }
}

function Chick_PreAttack1(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, 'chick/chkatck1.wav', 1, ATTN_NORM, 0);

  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    self.ideal_yaw = vectoyaw(fsub(self.monsterinfo.blind_fire_target ?? { x: 0, y: 0, z: 0 }, self.origin));
  }
}

function ChickReload(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, 'chick/chkatck5.wav', 1, ATTN_NORM, 0);
}

const chick_move_start_attack1 = moves(FRAME.attak101, FRAME.attak113, ai_charge, [0, 0, 0, 4, 0, -3, 3, 5, 7, 0, 0, 0, 0],
  { 0: Chick_PreAttack1, 8: monster_footstep, 12: (s, sys) => M_SetAnimation(s, chick_move_attack1, sys) });

const chick_move_attack1: MonsterMove = moves(FRAME.attak114, FRAME.attak127, ai_charge,
  [19, -6, -5, -2, -7, 0, 1, 10, 4, 5, 6, 6, 4, 3],
  {
    0: ChickRocket, 1: monster_footstep, 4: monster_footstep, 7: ChickReload, 9: monster_footstep,
    13: (s, sys) => {
      chick_rerocket(s, sys);
      monster_footstep(s);
    },
  });

const chick_move_end_attack1 = moves(FRAME.attak128, FRAME.attak132, ai_charge, [-3, 0, -6, -4, -2], { 4: monster_footstep }, runEnd);

function chick_rerocket(self: Entity, sys: EntitySystem): void {
  if (self.monsterinfo.aiflags & AIFlags.ManualSteering) {
    self.monsterinfo.aiflags &= ~AIFlags.ManualSteering;
    M_SetAnimation(self, chick_move_end_attack1, sys);
    return;
  }

  if (!M_CheckClearShot(self, monster_flash_offset[MZ2.CHICK_ROCKET_1]!, sys)) {
    M_SetAnimation(self, chick_move_end_attack1, sys);
    return;
  }

  const enemy = self.enemy;
  if (enemy && enemy.health > 0 && range_to(self, enemy) > RANGE_MELEE && visible(self, enemy, sys) && sys.rng.frandom() <= f(0.7)) {
    M_SetAnimation(self, chick_move_attack1, sys);
    return;
  }
  M_SetAnimation(self, chick_move_end_attack1, sys);
}

const chick_move_slash: MonsterMove = moves(FRAME.attak204, FRAME.attak212, ai_charge, [1, 7, -7, 1, -1, 1, 0, 1, -2],
  { 1: ChickSlash, 2: monster_footstep, 8: (s, sys) => chick_reslash(s, sys) });

const chick_move_end_slash = moves(FRAME.attak213, FRAME.attak216, ai_charge, [-6, -1, -6, 0], { 3: monster_footstep }, runEnd);

function chick_reslash(self: Entity, sys: EntitySystem): void {
  const enemy = self.enemy;
  if (enemy && enemy.health > 0 && range_to(self, enemy) <= RANGE_MELEE && sys.rng.frandom() <= f(0.9)) {
    M_SetAnimation(self, chick_move_slash, sys);
    return;
  }
  M_SetAnimation(self, chick_move_end_slash, sys);
}

const chick_move_start_slash = moves(FRAME.attak201, FRAME.attak203, ai_charge, [1, 8, 3], {},
  (s, sys) => M_SetAnimation(s, chick_move_slash, sys));

function chick_melee(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, chick_move_start_slash, sys);
}

function chick_attack(self: Entity, sys: EntitySystem): void {
  const mi = self.monsterinfo;
  if (!M_CheckClearShot(self, monster_flash_offset[MZ2.CHICK_ROCKET_1]!, sys)) return;

  monster_done_dodge(self);

  // PMM
  if (mi.attack_state === AttackState.Blind) {
    // setup shot probabilities
    const delay = mi.blind_fire_delay ?? 0;
    const chance = delay < 1 ? 1 : delay < 7.5 ? f(0.4) : f(0.1);
    const r = sys.rng.frandom();

    // minimum of 5.5 seconds, plus 0-1, after the shots are done
    mi.blind_fire_delay = Math.round((delay + randomTime(sys, 5500, 6500)) * 1000) / 1000;

    // don't shoot at the origin
    const bft = mi.blind_fire_target;
    if (!bft || (!bft.x && !bft.y && !bft.z)) return;
    // don't shoot if the dice say not to
    if (r > chance) return;

    // turn on manual steering to signal both manual steering and blindfire
    mi.aiflags |= AIFlags.ManualSteering;
    M_SetAnimation(self, chick_move_start_attack1, sys);
    mi.attack_finished = timeAfter(sys, randomTime(sys, 0, 2000) * 1000);
    return;
  }

  M_SetAnimation(self, chick_move_start_attack1, sys);
}

function chick_sight(self: Entity, _other: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, 'chick/chksght1.wav', 1, ATTN_NORM, 0);
}

const isShooting = (self: Entity) =>
  self.monsterinfo.current_move === chick_move_start_attack1 || self.monsterinfo.current_move === chick_move_attack1;

function chick_duck(self: Entity, sys: EntitySystem): boolean {
  if (isShooting(self)) {
    // if we're shooting don't dodge
    self.monsterinfo.unduck?.(self);
    return false;
  }

  M_SetAnimation(self, chick_move_duck, sys);
  return true;
}

function chick_sidestep(self: Entity, sys: EntitySystem): boolean {
  // if we're shooting, don't dodge
  if (isShooting(self) || self.monsterinfo.current_move === chick_move_pain3) return false;
  if (self.monsterinfo.current_move !== chick_move_run) M_SetAnimation(self, chick_move_run, sys);
  return true;
}

export function SP_monster_chick(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  if (sys.ruleset === 'v321') {
    SP_monster_chick321(self, context);
    return;
  }
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }
  self.classname = 'monster_chick';

  for (const name of soundNames) sys.soundIndex(`chick/${name}.wav`);

  const mi = self.monsterinfo;
  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = 'models/monsters/bitch/tris.md2';
  sys.setModel(self, self.model);
  for (const gib of ['arm', 'chest', 'foot', 'head', 'tube']) sys.modelIndex(`models/monsters/bitch/gibs/${gib}.md2`);

  self.mins = { x: -16, y: -16, z: 0 };
  self.maxs = { x: 16, y: 16, z: 56 };

  self.health = Math.trunc(f(175 * context.health_multiplier));
  self.max_health = self.health;
  self.gib_health = -70;
  self.mass = 200;
  self.takedamage = true;

  self.pain = SP_monster_chick_pain(sys);
  self.die = SP_monster_chick_die(sys);

  mi.stand = SP_monster_chick_stand(sys);
  mi.walk = SP_monster_chick_walk(sys);
  mi.run = SP_monster_chick_run(sys);
  mi.dodge = SP_monster_chick_dodge(sys);
  mi.duck = SP_monster_chick_duck(sys);
  mi.unduck = SP_monster_chick_unduck(sys);
  mi.sidestep = SP_monster_chick_sidestep(sys);
  mi.blocked = SP_monster_chick_blocked(sys);
  mi.attack = SP_monster_chick_attack(sys);
  mi.melee = SP_monster_chick_melee(sys);
  mi.sight = SP_monster_chick_sight(sys);
  mi.setskin = chick_setskin;

  sys.linkentity(self);

  M_SetAnimation(self, chick_move_stand, sys);
  mi.scale = MODEL_SCALE;

  // PMM
  mi.blindfire = true;
  walkmonster_start(self, sys);
}

export function SP_monster_chick_heat(self: Entity, context: SpawnContext): void {
  SP_monster_chick(self, context);
  self.classname = 'monster_chick_heat';
  self.skin = 2;
  context.entities.soundIndex('weapons/railgr1a.wav');
}

export function registerChickSpawns(registry: SpawnRegistry): void {
  registry.register('monster_chick', SP_monster_chick);
  registry.register('monster_chick_heat', SP_monster_chick_heat);
}

// Callbacks entities hold, named so a save can restore them.
const SP_monster_chick_pain = bound('entities/monsters/chick:SP_monster_chick_pain', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => chick_pain(s, damage, mod, sys));
const SP_monster_chick_die = bound('entities/monsters/chick:SP_monster_chick_die', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => chick_die(s, damage, mod, sys));
const SP_monster_chick_stand = bound('entities/monsters/chick:SP_monster_chick_stand', (sys: EntitySystem): NonNullable<MonsterInfo['stand']> => (s) => chick_stand(s, sys));
const SP_monster_chick_walk = bound('entities/monsters/chick:SP_monster_chick_walk', (sys: EntitySystem): NonNullable<MonsterInfo['walk']> => (s) => chick_walk(s, sys));
const SP_monster_chick_run = bound('entities/monsters/chick:SP_monster_chick_run', (sys: EntitySystem): NonNullable<MonsterInfo['run']> => (s) => chick_run(s, sys));
const SP_monster_chick_dodge = bound('entities/monsters/chick:SP_monster_chick_dodge', (sys: EntitySystem): NonNullable<MonsterInfo['dodge']> => (s, attacker, eta, tr, gravity) => M_MonsterDodge(s, attacker, eta, tr, !!gravity, sys));
const SP_monster_chick_duck = bound('entities/monsters/chick:SP_monster_chick_duck', (sys: EntitySystem): NonNullable<MonsterInfo['duck']> => (s) => chick_duck(s, sys));
const SP_monster_chick_unduck = bound('entities/monsters/chick:SP_monster_chick_unduck', (sys: EntitySystem): NonNullable<MonsterInfo['unduck']> => (s) => monster_duck_up(s, sys));
const SP_monster_chick_sidestep = bound('entities/monsters/chick:SP_monster_chick_sidestep', (sys: EntitySystem): NonNullable<MonsterInfo['sidestep']> => (s) => chick_sidestep(s, sys));
const SP_monster_chick_blocked = bound('entities/monsters/chick:SP_monster_chick_blocked', (sys: EntitySystem): NonNullable<MonsterInfo['blocked']> => (s, dist) => blocked_checkplat(sys, s, dist));
const SP_monster_chick_attack = bound('entities/monsters/chick:SP_monster_chick_attack', (sys: EntitySystem): NonNullable<MonsterInfo['attack']> => (s) => chick_attack(s, sys));
const SP_monster_chick_melee = bound('entities/monsters/chick:SP_monster_chick_melee', (sys: EntitySystem): NonNullable<MonsterInfo['melee']> => (s) => chick_melee(s, sys));
const SP_monster_chick_sight = bound('entities/monsters/chick:SP_monster_chick_sight', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s, other) => chick_sight(s, other, sys));

saveables('entities/monsters/chick', { ChickMoan, chick_fidget, runEnd, chick_setskin, chick_shrink, deadEnd, ChickSlash, ChickRocket, Chick_PreAttack1, ChickReload, SP_monster_chick, SP_monster_chick_heat, chick_move_fidget, chick_move_stand, chick_move_start_run, chick_move_run, chick_move_walk, chick_move_pain1, chick_move_pain2, chick_move_pain3, chick_move_death2, chick_move_death1, chick_move_duck, chick_move_start_attack1, chick_move_attack1, chick_move_end_attack1, chick_move_slash, chick_move_end_slash, chick_move_start_slash });

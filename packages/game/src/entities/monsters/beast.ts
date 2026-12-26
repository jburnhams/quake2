/**
 * Beasts: monsters that are not id's, made from strata-threedee's rigged CC0 animals
 * (apps/explorer/scripts/build-beasts.py writes their models into beasts.pak). One set of code
 * drives them all, since their models share one frame layout; what differs is the table below:
 * the box, the health, how fast they are, and which attacks they have.
 */
import { BEASTS, BEAST_FRAMES, beastClassname, type BeastBlow, type BeastSpec } from './beastSpecs.js';
import { walkmonster_start } from '../../ai/monsterStart.js';
import { ai_charge, ai_move, ai_run, ai_stand, ai_walk, range_to } from '../../ai/g_ai.js';
import { AttackState, RANGE_MELEE } from '../../ai/constants.js';
import { T_Damage, type Damageable } from '../../combat/damage.js';
import { DamageFlags } from '../../combat/damageFlags.js';
import { DamageMod } from '../../combat/damageMods.js';
import { fAngleVectors, fnormalized, fscale, fsub } from '../../fvec.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, type MonsterFrame, type MonsterMove } from '../entity.js';
import type { PainCallback, MonsterInfo } from '../entity.js';
import type { SpawnContext, SpawnRegistry } from '../spawn.js';
import type { EntitySystem } from '../system.js';
import { saveables, bound } from '../../save/saveable.js';
import { T_SlamRadiusDamage } from './berserk.js';
import {
  GIB_HEAD,
  M_AllowSpawn,
  M_CheckGib,
  M_SetAnimation,
  M_ShouldReactToPain,
  MELEE_DISTANCE,
  ThrowGibs,
  fire_hit,
  monster_dead,
} from './support.js';

const BY_CLASSNAME = new Map(BEASTS.map((b) => [beastClassname(b.id), b]));
const specOf = (self: Entity): BeastSpec => BY_CLASSNAME.get(self.classname)!;

const CHAN_WEAPON = 1;
const CHAN_VOICE = 2;
const CHAN_BODY = 4;
const ATTN_NORM = 1;

/** Each beast's own voice (the app's sounds.pak), and the blows it shares with id's monsters. */
const VOICES = ['sight', 'attack', 'pain', 'death', 'idle', 'walk', 'run', 'jump'] as const;
const voice = (id: string, kind: (typeof VOICES)[number]) => `bodies/${id}/${kind}.wav`;
const sound = {
  hit: 'infantry/melee2.wav',
  thud: 'world/explod2.wav',
};

type Think = (self: Entity, sys: EntitySystem) => void;
type Ai = ((self: Entity, dist: number, sys: EntitySystem) => void) | null;

/** A move over one of the layout's runs; `dist` is a share of the beast's speed (ai_* multiplies it by monsterinfo.scale). */
const move = (name: keyof typeof BEAST_FRAMES, ai: Ai, dist: number, thinks: Record<number, Think>, endfunc: Think | null): MonsterMove => {
  const [firstframe, lastframe] = BEAST_FRAMES[name];
  const frames = Array.from({ length: lastframe - firstframe + 1 }, (_, i) => ({ ai, dist, think: thinks[i] ?? null }) as MonsterFrame);
  return { firstframe, lastframe, frames, endfunc };
};

/** ai_run and ai_charge with the beast's own speed, since the moves are shared by every species. */
function beast_ai_run(self: Entity, dist: number, sys: EntitySystem): void {
  ai_run(self, dist * specOf(self).speed, sys);
}
function beast_ai_charge(self: Entity, dist: number, sys: EntitySystem): void {
  ai_charge(self, dist * specOf(self).speed, sys);
}

const runEnd: Think = (s, sys) => beast_run(s, sys);

/** A grunt now and then while standing: one loop of the stand run in four, not all beasts at once. */
function beast_idle_sound(self: Entity, sys: EntitySystem): void {
  const loop = Math.round(sys.timeSeconds / 1.6);
  if ((loop + self.index) % 4 === 0) sys.sound(self, CHAN_VOICE, voice(specOf(self).id, 'idle'), 1, ATTN_NORM, 0);
}
/** The footfalls of one loop of a walk or run, started with it. */
function beast_step_walk(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, voice(specOf(self).id, 'walk'), 0.6, ATTN_NORM, 0);
}
function beast_step_run(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_BODY, voice(specOf(self).id, 'run'), 0.6, ATTN_NORM, 0);
}

const beast_move_stand = move('stand', ai_stand, 0, { 0: beast_idle_sound }, null);
const beast_move_walk = move('walk', ai_walk, 8, { 0: beast_step_walk }, null);
const beast_move_run = move('run', beast_ai_run, 1, { 0: beast_step_run }, null);

function beast_stand(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, beast_move_stand, sys);
}
function beast_walk(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, beast_move_walk, sys);
}
function beast_run(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, beast_move_run, sys);
}

//
// melee: two blows
//

function blow(self: Entity, b: BeastBlow, sys: EntitySystem): void {
  const hit = fire_hit(self, { x: MELEE_DISTANCE, y: 0, z: 8 }, b.damage, b.kick, sys);
  sys.sound(self, CHAN_WEAPON, hit ? sound.hit : voice(specOf(self).id, 'attack'), 1, ATTN_NORM, 0);
}
function beast_bite(self: Entity, sys: EntitySystem): void {
  blow(self, specOf(self).bite, sys);
}
function beast_kick(self: Entity, sys: EntitySystem): void {
  blow(self, specOf(self).kick, sys);
}

const beast_move_bite = move('attack', beast_ai_charge, 0, { 5: beast_bite }, runEnd);
const beast_move_kick = move('kick', beast_ai_charge, 0, { 5: beast_kick }, runEnd);

function beast_melee(self: Entity, sys: EntitySystem): void {
  M_SetAnimation(self, sys.rng.frandom() < 0.65 ? beast_move_bite : beast_move_kick, sys);
}

//
// charge, leap and stomp
//

/** Damage and a shove along `direction` to whatever the beast has run or jumped into. */
function ram(self: Entity, target: Entity, b: BeastBlow, sys: EntitySystem): void {
  const direction = fnormalized(fsub(target.origin, self.origin));
  T_Damage(target as unknown as Damageable, self as unknown as Damageable, self as unknown as Damageable, direction, { ...target.origin },
    direction, b.damage, b.kick, DamageFlags.NONE, DamageMod.UNKNOWN, sys.timeSeconds, sys.multicast.bind(sys), undefined, sys);
  target.velocity = { ...target.velocity, z: Math.max(target.velocity.z, 200) };
  target.groundentity = null;
  sys.sound(self, CHAN_WEAPON, sound.hit, 1, ATTN_NORM, 0);
}

/** How near the boxes must be for a charge or a leap to have struck: they stop just short of touching. */
const RAM_REACH = 24;

/** `style` is 1 while a charge or leap has yet to strike; `count` is the strides a charge has left. */
function beast_check_ram(self: Entity, sys: EntitySystem): void {
  const s = specOf(self);
  const b = s.charge;
  if (!b || self.style !== 1 || !self.enemy || range_to(self, self.enemy) > RAM_REACH) return;
  self.style = 0;
  ram(self, self.enemy, b, sys);
}

function beast_charge_end(self: Entity, sys: EntitySystem): void {
  self.count -= 1;
  if (self.style === 1 && self.count > 0 && self.enemy && self.enemy.health > 0) M_SetAnimation(self, beast_move_charge, sys);
  else beast_run(self, sys);
}

const beast_move_charge = move('run', beast_ai_charge, 1.6, Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, beast_check_ram])), beast_charge_end);

function beast_leap_touch(self: Entity, other: Entity | null, sys: EntitySystem): void {
  const b = specOf(self).leap;
  if (self.health <= 0 || !b) {
    self.touch = undefined;
    return;
  }
  if (other?.takedamage && self.style === 1) {
    self.style = 0;
    ram(self, other, b, sys);
  }
  if (self.groundentity) self.touch = undefined;
}

function beast_takeoff(self: Entity, sys: EntitySystem): void {
  const { forward } = fAngleVectors(self.angles);
  self.origin = { ...self.origin, z: self.origin.z + 1 };
  self.velocity = { ...fscale(forward, 450), z: 220 };
  self.groundentity = null;
  self.style = 1;
  self.touch = beast_leap_touching(sys);
  sys.sound(self, CHAN_VOICE, voice(specOf(self).id, 'jump'), 1, ATTN_NORM, 0);
}

/** Hold the airborne frame until it lands, for at most three seconds. */
function beast_wait_land(self: Entity, sys: EntitySystem): void {
  if (!self.groundentity && sys.timeSeconds < (self.monsterinfo.attack_finished ?? 0) - 1) self.monsterinfo.nextframe = self.frame;
  else self.touch = undefined;
}

const beast_move_leap = move('jump', beast_ai_charge, 0, { 2: beast_takeoff, 6: beast_wait_land }, runEnd);

function beast_stomp(self: Entity, sys: EntitySystem): void {
  const s = specOf(self).stomp!;
  sys.sound(self, CHAN_WEAPON, sound.thud, 1, ATTN_NORM, 0);
  const feet = { x: self.origin.x, y: self.origin.y, z: self.origin.z + self.mins.z };
  T_SlamRadiusDamage(feet, self, self, s.damage, s.kick, self, s.radius, DamageMod.UNKNOWN, sys);
}

const beast_move_stomp = move('kick', ai_move, 0, { 6: beast_stomp }, runEnd);

type Special = 'charge' | 'leap' | 'stomp';

/** The special attacks it could make at its enemy from this far (box to box). */
function specials(self: Entity): Special[] {
  const s = specOf(self);
  const distance = range_to(self, self.enemy!);
  const out: Special[] = [];
  if (s.charge && distance > 80 && distance < 600) out.push('charge');
  if (s.leap && distance > 60 && distance < 300) out.push('leap');
  if (s.stomp && distance < s.stomp.radius * 0.6) out.push('stomp');
  return out;
}

function beast_attack(self: Entity, sys: EntitySystem): void {
  if (!self.enemy) return;
  const choices = specials(self);
  const choice = choices[Math.floor(sys.rng.frandom() * choices.length)];
  self.monsterinfo.attack_finished = sys.timeSeconds + 4;
  if (choice === 'charge') {
    self.style = 1;
    self.count = 4;
    M_SetAnimation(self, beast_move_charge, sys);
  } else if (choice === 'leap') M_SetAnimation(self, beast_move_leap, sys);
  else if (choice === 'stomp') M_SetAnimation(self, beast_move_stomp, sys);
}

function beast_checkattack(self: Entity, sys: EntitySystem): boolean {
  const enemy = self.enemy;
  if (!enemy || enemy.health <= 0) return false;
  if (range_to(self, enemy) <= RANGE_MELEE) {
    self.monsterinfo.attack_state = AttackState.Melee;
    return true;
  }
  if ((self.monsterinfo.attack_finished ?? 0) > sys.timeSeconds || !specials(self).length) return false;
  // only with a clear line to them, and not the moment the cooldown ends
  const trace = sys.trace(self.origin, null, null, enemy.origin, self, self.clipmask);
  if (trace.ent !== enemy || sys.rng.frandom() > 0.4) return false;
  self.monsterinfo.attack_state = AttackState.Missile;
  return true;
}

//
// pain and death
//

const beast_move_pain = move('pain', ai_move, 0, {}, runEnd);

function beast_setskin(self: Entity): void {
  self.skin = self.health < Math.trunc(self.max_health / 2) ? 1 : 0;
}

function beast_pain(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  beast_setskin(self);
  if (sys.timeSeconds < self.pain_debounce_time) return;
  self.pain_debounce_time = sys.timeSeconds + 3;
  sys.sound(self, CHAN_VOICE, voice(specOf(self).id, 'pain'), 1, ATTN_NORM, 0);
  // a heavy beast walks through light hits
  if (damage * 20 < self.max_health || !M_ShouldReactToPain(self, mod, sys)) return;
  self.style = 0;
  self.touch = undefined;
  M_SetAnimation(self, beast_move_pain, sys);
}

function beast_dead(self: Entity, sys: EntitySystem): void {
  self.maxs = { ...self.maxs, z: 0 };
  self.movetype = MoveType.Toss;
  self.svflags |= ServerFlags.DeadMonster;
  sys.linkentity(self);
  monster_dead(self, sys);
}

const beast_move_death = move('death', ai_move, 0, {}, beast_dead);

function beast_die(self: Entity, damage: number, mod: DamageMod, sys: EntitySystem): void {
  self.touch = undefined;
  if (M_CheckGib(self, mod, sys.ruleset)) {
    sys.sound(self, CHAN_VOICE, 'misc/udeath.wav', 1, ATTN_NORM, 0);
    ThrowGibs(self, damage, [
      { count: 4, name: 'models/objects/gibs/sm_meat/tris.md2' },
      { count: 2, name: 'models/objects/gibs/bone/tris.md2' },
      { name: 'models/objects/gibs/head2/tris.md2', type: GIB_HEAD },
    ], sys);
    self.deadflag = DeadFlag.Dead;
    return;
  }
  if (self.deadflag) return;
  sys.sound(self, CHAN_VOICE, voice(specOf(self).id, 'death'), 1, ATTN_NORM, 0);
  self.deadflag = DeadFlag.Dead;
  self.takedamage = true;
  M_SetAnimation(self, beast_move_death, sys);
}

function beast_sight(self: Entity, sys: EntitySystem): void {
  sys.sound(self, CHAN_VOICE, voice(specOf(self).id, 'sight'), 1, ATTN_NORM, 0);
}

function SP_monster_beast(self: Entity, context: SpawnContext): void {
  const sys = context.entities;
  const s = specOf(self);
  if (!M_AllowSpawn(self, sys)) {
    sys.free(self);
    return;
  }
  for (const name of Object.values(sound)) sys.soundIndex(name);
  for (const kind of VOICES) sys.soundIndex(voice(specOf(self).id, kind));

  self.movetype = MoveType.Step;
  self.solid = Solid.BoundingBox;
  self.model = `models/monsters/${s.id}/tris.md2`;
  self.modelindex = sys.modelIndex(self.model);
  self.mins = { x: -s.half, y: -s.half, z: -24 };
  self.maxs = { x: s.half, y: s.half, z: s.height - 24 };
  self.health = Math.trunc(s.health * context.health_multiplier);
  self.max_health = self.health;
  self.gib_health = -Math.max(60, Math.trunc(s.health / 3));
  self.mass = s.mass;
  self.takedamage = true;
  self.pain = beast_pain_for(sys);
  self.die = beast_die_for(sys);

  const mi = self.monsterinfo;
  mi.stand = beast_stand;
  mi.walk = beast_walk;
  mi.run = beast_run;
  mi.attack = beast_attack;
  mi.melee = beast_melee;
  mi.sight = beast_sight_for(sys);
  mi.checkattack = beast_checkattack;
  mi.setskin = beast_setskin;
  mi.scale = 1;

  sys.linkentity(self);
  M_SetAnimation(self, beast_move_stand, sys);
  walkmonster_start(self, sys);
}

export function registerBeastSpawns(registry: SpawnRegistry): void {
  for (const b of BEASTS) registry.register(beastClassname(b.id), SP_monster_beast);
}

// Callbacks entities hold, named so a save can restore them.
const beast_leap_touching = bound('entities/monsters/beast:beast_leap_touching', (sys: EntitySystem): NonNullable<Entity['touch']> => (e, other) => beast_leap_touch(e, other, sys));
const beast_pain_for = bound('entities/monsters/beast:beast_pain_for', (sys: EntitySystem): PainCallback => (s, _other, _kick, damage, mod) => beast_pain(s, damage, mod, sys));
const beast_die_for = bound('entities/monsters/beast:beast_die_for', (sys: EntitySystem): NonNullable<Entity['die']> => (s, _inflictor, _attacker, damage, _point, mod) => beast_die(s, damage, mod, sys));
const beast_sight_for = bound('entities/monsters/beast:beast_sight_for', (sys: EntitySystem): NonNullable<MonsterInfo['sight']> => (s) => beast_sight(s, sys));

saveables('entities/monsters/beast', {
  beast_idle_sound, beast_step_walk, beast_step_run, runEnd, beast_ai_run, beast_ai_charge, beast_stand, beast_walk, beast_run, beast_bite, beast_kick, beast_melee, beast_check_ram, beast_charge_end, beast_takeoff, beast_wait_land, beast_stomp, beast_attack, beast_checkattack, beast_setskin, beast_dead, SP_monster_beast, beast_move_stand, beast_move_walk, beast_move_run, beast_move_bite, beast_move_kick, beast_move_charge, beast_move_leap, beast_move_stomp, beast_move_pain, beast_move_death });

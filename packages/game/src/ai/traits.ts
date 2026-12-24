/**
 * Monster skills: this port's option on top of the smarter monsters (smart.ts). Each monster gets a
 * score from 0 to 10 in each trait, and 5 is how it plays without them. A difficulty sets the level
 * the scores sit round, `variety` how far a monster may stray from it, and any trait may be set by
 * name. Written as one string, so a link, a replay or a server setting can carry it:
 *
 *   "veteran"            every trait round 7, each monster a little different
 *   "rookie,aim:8"       poor at everything but shooting (round 8 at that)
 *   "6,variety:0"        all alike, all at 6
 *
 * Scores are worked out from the monster's edict number, never from the game's random numbers, and
 * kept on the monster, so a saved or replayed game has the same monsters.
 */
import { angleVectors, dotVec3, normalizeVec3, type Vec3 } from '@quake2ts/shared';
import type { Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { ID_AI_SENSES, type AiSenses } from './constants.js';

export const TRAIT_NAMES = [
  // mind
  'reasoning',
  'memory',
  'persistence',
  // senses
  'sight',
  'hearing',
  'smell',
  // body
  'speed',
  'acceleration',
  'braking',
  'agility',
  // fighting
  'aim',
  'reload',
  'aggression',
  'evasion',
  'toughness',
] as const;
export type TraitName = (typeof TRAIT_NAMES)[number];
export type MonsterTraits = Record<TraitName, number>;

export const DIFFICULTIES = { rookie: 2.5, regular: 5, veteran: 7, elite: 9 } as const;
const DEFAULT_VARIETY = 1.5;

export interface SkillSettings {
  readonly level: number;
  readonly variety: number;
  readonly traits: Readonly<Partial<MonsterTraits>>;
}

const clamp = (n: number) => Math.max(0, Math.min(10, n));

/** Reads a skills string; parts it does not know are left out. */
export function parseMonsterSkills(text: string): SkillSettings {
  let level = 5;
  let variety = DEFAULT_VARIETY;
  const traits: Partial<MonsterTraits> = {};
  for (const part of text.toLowerCase().split(',')) {
    const [name = '', value] = part.trim().split(':');
    const n = Number(value);
    if (value === undefined) {
      // hasOwn, since a link may say "constructor", which `in` finds on every object
      if (Object.hasOwn(DIFFICULTIES, name)) level = DIFFICULTIES[name as keyof typeof DIFFICULTIES];
      else if (name !== '' && Number.isFinite(Number(name))) level = clamp(Number(name));
    } else if (value !== '' && Number.isFinite(n)) {
      if (name === 'variety') variety = clamp(n);
      else if ((TRAIT_NAMES as readonly string[]).includes(name)) traits[name as TraitName] = clamp(n);
    }
  }
  return { level, variety, traits };
}

/** A number from 0 to 1 that is always the same for the same two whole numbers. */
export function chanceOf(a: number, b: number): number {
  let h = (Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 7, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** One monster's scores: each trait's level (its own if named, else the difficulty's), give or take. */
export function traitsFor(settings: SkillSettings, edict: number): MonsterTraits {
  return Object.fromEntries(
    TRAIT_NAMES.map((name, i) => [
      name,
      clamp(Math.round(((settings.traits[name] ?? settings.level) + (chanceOf(edict, i) * 2 - 1) * settings.variety) * 10) / 10),
    ]),
  ) as MonsterTraits;
}

/** What a score multiplies a number by: `low` at 0, exactly 1 at 5 (or for no score), `high` at 10. */
export function factor(score: number | undefined, low: number, high: number): number {
  if (score === undefined) return 1;
  return score < 5 ? low + ((1 - low) * score) / 5 : 1 + ((high - 1) * (score - 5)) / 5;
}

/** The senses one monster has: the game's, sharpened or dulled by its scores. */
export function sensesOf(self: Entity, sys: EntitySystem): Readonly<AiSenses> {
  const senses = sys.aiSenses ?? ID_AI_SENSES;
  const t = self.monsterinfo.traits;
  if (!t) return senses;
  const widen = (t.sight - 5) * 0.08;
  return {
    sightRange: senses.sightRange * factor(t.sight, 0.4, 1.6),
    alertRange: senses.alertRange * factor(t.sight, 0.4, 1.6),
    frontDot: Math.max(-0.9, Math.min(0.9, senses.frontDot - widen)),
    ambushFrontDot: Math.max(-0.9, Math.min(0.9, senses.ambushFrontDot - widen)),
    hearingRange: senses.hearingRange * factor(t.hearing, 0.2, 2),
  };
}

/** Gives a monster its scores as it starts. */
export function applyTraits(self: Entity, sys: EntitySystem): void {
  if (sys.monsterSkills) self.monsterinfo.traits = traitsFor(sys.monsterSkills, self.index);
}

/** Toughness in health, once its kind has set what that is (some do so after monster_start). */
export function toughen(self: Entity): void {
  const mi = self.monsterinfo;
  if (!mi.traits || mi.toughened) return;
  mi.toughened = true;
  const by = factor(mi.traits.toughness, 0.6, 2);
  self.max_health = Math.max(1, Math.round(self.max_health * by));
  self.health = Math.max(1, Math.round(self.health * by));
}

/** Whether a monster with these scores reacts to a shot coming at it: a poor evader often does not. */
export function dodges(self: Entity, sys: EntitySystem): boolean {
  const t = self.monsterinfo.traits;
  return !t || t.evasion >= 5 || chanceOf(self.index, Math.round(sys.timeSeconds * 10)) < t.evasion / 5;
}

/**
 * How high it jumps and how far it drops. Without skills only the kinds id lets jump do; with them
 * any monster of human size that is agile enough to matter (5 or more) does, and better with more.
 */
export function leapOf(self: Entity): { up: number; down: number } {
  const mi = self.monsterinfo;
  const own = mi.can_jump ? { up: mi.jump_height ?? 0, down: mi.drop_height ?? 0 } : { up: 0, down: 0 };
  const agility = mi.traits?.agility;
  if (agility === undefined || agility < 5) return own;
  return { up: Math.max(own.up, 40 * factor(agility, 1, 1.7)), down: Math.max(own.down, 192 * factor(agility, 1, 4 / 3)) };
}

/**
 * How far a monster steps this frame where id's would step `dist`: its top speed, built up from
 * rest at its acceleration, and shed for a sharp turn as fast as its braking allows.
 */
export function pace(self: Entity, dist: number, sys: EntitySystem): number {
  const mi = self.monsterinfo;
  const t = mi.traits;
  if (!t || dist === 0) return dist;
  const now = sys.timeSeconds;
  const since = now - (mi.pace_time ?? -10);
  // stood still for a moment: from rest again
  const from = since > 0.5 ? 0.4 : (mi.pace ?? 0.4);
  const dt = Math.min(since, 0.1);
  const turn = Math.abs(((((self.ideal_yaw - self.angles.y) % 360) + 540) % 360) - 180);
  const target = turn > 45 ? 0.4 : 1;
  const rate = target > from ? 1.5 * factor(t.acceleration, 0.25, 3) : 2 * factor(t.braking, 0.2, 3);
  const next = from + Math.max(-rate * dt, Math.min(rate * dt, target - from));
  mi.pace = next;
  mi.pace_time = now;
  return dist * next * factor(t.speed, 0.6, 1.6);
}

/**
 * The way a monster shoots, given the way id's code aimed: a poor shot is thrown off by up to a few
 * degrees, a good one leads a moving target it can see (`speed` is the bolt's, 0 for an instant hit).
 */
export function aimed(self: Entity, start: Vec3, dir: Vec3, speed: number, sys: EntitySystem): Vec3 {
  const t = self.monsterinfo?.traits;
  if (!t || t.aim === 5) return dir;
  let out = normalizeVec3(dir);
  const enemy = self.enemy;
  if (t.aim > 5 && speed > 0 && enemy) {
    const eye = { x: enemy.origin.x, y: enemy.origin.y, z: enemy.origin.z + enemy.viewheight * 0.5 };
    const to = { x: eye.x - start.x, y: eye.y - start.y, z: eye.z - start.z };
    // only at a target it is already aiming about at, and can see
    if (dotVec3(normalizeVec3(to), out) > 0.9 && sys.trace(start, null, null, eye, self, 1).fraction === 1) {
      const skill = (t.aim - 5) / 5;
      const flight = Math.hypot(to.x, to.y, to.z) / speed;
      const lead = normalizeVec3({
        x: to.x + enemy.velocity.x * flight,
        y: to.y + enemy.velocity.y * flight,
        z: to.z,
      });
      out = normalizeVec3({ x: out.x + (lead.x - out.x) * skill, y: out.y + (lead.y - out.y) * skill, z: out.z + (lead.z - out.z) * skill });
    }
  } else if (t.aim < 5) {
    const off = ((5 - t.aim) / 5) * 0.14;
    const tick = Math.round(sys.timeSeconds * 40);
    const angles = { x: -Math.asin(out.z) * (180 / Math.PI), y: Math.atan2(out.y, out.x) * (180 / Math.PI), z: 0 };
    const { right, up } = angleVectors(angles);
    const r = (chanceOf(self.index, tick) * 2 - 1) * off;
    const u = (chanceOf(self.index, tick + 1) * 2 - 1) * off;
    out = normalizeVec3({ x: out.x + right.x * r + up.x * u, y: out.y + right.y * r + up.y * u, z: out.z + right.z * r + up.z * u });
  }
  return out;
}

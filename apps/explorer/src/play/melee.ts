/**
 * The bodies that carry no gun: what each fights with, the blow itself and what it sounds like
 * (scripts/build-sounds.py). The mage keeps to one gun whose bolts pass for spells.
 */
import type { BotStyle } from '@quake2ts/bot/dm';
import { DamageFlags, DamageMod, T_Damage, type Damageable, type Entity } from '@quake2ts/game';
import type { LocalHost } from '@quake2ts/server';
import { MASK_SHOT } from '@quake2ts/shared';

export interface Melee {
  /** Units between the two boxes. */
  readonly reach: number;
  readonly damage: number;
  readonly seconds: number;
  readonly kick: number;
  /** Throws itself at an enemy just out of reach, this fast (units a second). */
  readonly lunge?: number;
}

export const MELEE: Readonly<Record<string, Melee>> = {
  knight: { reach: 40, damage: 35, seconds: 0.7, kick: 80 }, // sword
  barbarian: { reach: 48, damage: 60, seconds: 1.2, kick: 250 }, // axe
  rogue: { reach: 28, damage: 18, seconds: 0.3, kick: 20 }, // knives
  cow: { reach: 32, damage: 40, seconds: 1.2, kick: 300, lunge: 450 }, // charge
  bull: { reach: 36, damage: 55, seconds: 1.3, kick: 350, lunge: 550 }, // gore
  wolf: { reach: 24, damage: 22, seconds: 0.5, kick: 30, lunge: 500 }, // bite
  raptor: { reach: 28, damage: 28, seconds: 0.6, kick: 50, lunge: 500 }, // claws
  deer: { reach: 32, damage: 30, seconds: 0.8, kick: 150, lunge: 450 }, // antlers
};
const LUNGE_REACH = 200;
const LUNGE_REST = 2.5;

export type Cry = 'attack' | 'pain' | 'death' | 'idle' | 'walk' | 'run' | 'jump';
const VOICED = new Set(['cow', 'bull', 'wolf', 'raptor', 'deer']);
/** Plays a body's sound where it stands, if it has one of that kind. */
export function cry(host: LocalHost, who: Entity, body: string | undefined, kind: Cry): void {
  if (!body || !(VOICED.has(body) || (kind === 'attack' && MELEE[body]))) return;
  // CHAN_WEAPON, CHAN_BODY for footfalls, else CHAN_VOICE, at ATTN_NORM
  const step = kind === 'walk' || kind === 'run';
  host.map.game.entities.sound(who, kind === 'attack' ? 1 : step ? 4 : 2, `bodies/${body}/${kind}.wav`, step ? 0.6 : 1, 1, 0);
}

/** What an animal is heard doing from one frame to the next: footfalls, a leap, or a grunt while it stands. */
export class Ambience {
  private readonly next = new Map<Entity, number>();
  private readonly grounded = new Map<Entity, boolean>();

  hear(host: LocalHost, who: Entity, body: string | undefined): void {
    if (!body || !VOICED.has(body) || who.health <= 0) return;
    const now = host.timeSeconds;
    const ground = who.groundentity !== null;
    const left = this.grounded.get(who) === true && !ground;
    this.grounded.set(who, ground);
    if (left && who.velocity.z > 100) return cry(host, who, body, 'jump');
    if (!ground || now < (this.next.get(who) ?? 0)) return;
    const speed = Math.hypot(who.velocity.x, who.velocity.y);
    const kind = speed > 200 ? 'run' : speed > 20 ? 'walk' : 'idle';
    // as long as the sound, and a rest between grunts
    this.next.set(who, now + (kind === 'run' ? 1 : kind === 'walk' ? 1.2 : 5 + (who.index % 4)));
    cry(host, who, body, kind);
  }
}

export const styleOf = (body: string | undefined): BotStyle =>
  body && MELEE[body] ? { melee: true } : body === 'mage' ? { only: 'rocket launcher' } : {};

// p_view.c's player animation: FRAME_attack1 to FRAME_attack8, at ANIM_ATTACK
const SWING = { from: 45, to: 53, priority: 4 };

/** When each fighter may strike and lunge again. */
export class Clock {
  readonly blows = new Map<Entity, number>();
  readonly lunges = new Map<Entity, number>();
}

/** Strikes the enemy if it is within reach and the last blow is over, or lunges at it from further off. */
export function strike(host: LocalHost, who: Entity, enemy: Entity, body: string, clock: Clock): boolean {
  const melee = MELEE[body]!;
  const now = host.timeSeconds;
  if (now < (clock.blows.get(who) ?? 0) || who.health <= 0 || enemy.health <= 0 || !enemy.takedamage) return false;
  const dx = enemy.origin.x - who.origin.x;
  const dy = enemy.origin.y - who.origin.y;
  const gap = Math.max(Math.abs(dx) - who.maxs.x - enemy.maxs.x, Math.abs(dy) - who.maxs.y - enemy.maxs.y);
  if (gap > LUNGE_REACH || Math.abs(enemy.origin.z - who.origin.z) > 56) return false;
  const { game } = host.map;
  if (game.trace(who.origin, null, null, enemy.origin, who, MASK_SHOT).ent !== enemy) return false;
  const length = Math.hypot(dx, dy) || 1;
  const dir = { x: dx / length, y: dy / length, z: 0 };
  if (gap > melee.reach) {
    // too far to hit: a charger throws itself there, from the ground, now and then
    if (melee.lunge && who.groundentity && now >= (clock.lunges.get(who) ?? 0)) {
      clock.lunges.set(who, now + LUNGE_REST);
      who.velocity = { x: dir.x * melee.lunge, y: dir.y * melee.lunge, z: 180 };
      who.groundentity = null;
      cry(host, who, body, 'attack');
    }
    return false;
  }
  clock.blows.set(who, now + melee.seconds);
  cry(host, who, body, 'attack');
  who.frame = SWING.from;
  if (who.client) Object.assign(who.client, { anim_priority: SWING.priority, anim_end: SWING.to });
  T_Damage(
    enemy as unknown as Damageable, who as unknown as Damageable, who as unknown as Damageable,
    dir, enemy.origin, { x: -dir.x, y: -dir.y, z: 0 }, melee.damage, melee.kick,
    DamageFlags.NONE, DamageMod.CHAINFIST, now, game.entities.multicast.bind(game.entities), undefined, game.entities,
  );
  game.entities.sound(who, 0, 'infantry/melee2.wav', 1, 1, 0);
  return true;
}

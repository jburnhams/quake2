/**
 * The bodies that carry no gun: what each fights with, and the blow itself. The mage keeps to one
 * gun whose bolts pass for spells.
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
}

export const MELEE: Readonly<Record<string, Melee>> = {
  knight: { reach: 40, damage: 35, seconds: 0.7, kick: 80 }, // sword
  barbarian: { reach: 48, damage: 60, seconds: 1.2, kick: 250 }, // axe
  rogue: { reach: 28, damage: 18, seconds: 0.3, kick: 20 }, // knives
};

export const styleOf = (body: string | undefined): BotStyle =>
  body && MELEE[body] ? { melee: true } : body === 'mage' ? { only: 'rocket launcher' } : {};

// p_view.c's player animation: FRAME_attack1 to FRAME_attack8, at ANIM_ATTACK
const SWING = { from: 45, to: 53, priority: 4 };

/** Strikes the enemy if it is within reach and the last blow is over; `ready` keeps the time. */
export function strike(host: LocalHost, who: Entity, enemy: Entity, melee: Melee, ready: Map<Entity, number>): boolean {
  const now = host.timeSeconds;
  if (now < (ready.get(who) ?? 0) || who.health <= 0 || enemy.health <= 0 || !enemy.takedamage) return false;
  const dx = enemy.origin.x - who.origin.x;
  const dy = enemy.origin.y - who.origin.y;
  const gap = Math.max(Math.abs(dx) - who.maxs.x - enemy.maxs.x, Math.abs(dy) - who.maxs.y - enemy.maxs.y);
  if (gap > melee.reach || Math.abs(enemy.origin.z - who.origin.z) > 56) return false;
  const { game } = host.map;
  if (game.trace(who.origin, null, null, enemy.origin, who, MASK_SHOT).ent !== enemy) return false;
  ready.set(who, now + melee.seconds);
  const length = Math.hypot(dx, dy) || 1;
  const dir = { x: dx / length, y: dy / length, z: 0 };
  who.frame = SWING.from;
  if (who.client) Object.assign(who.client, { anim_priority: SWING.priority, anim_end: SWING.to });
  T_Damage(
    enemy as unknown as Damageable, who as unknown as Damageable, who as unknown as Damageable,
    dir, enemy.origin, { x: -dir.x, y: -dir.y, z: 0 }, melee.damage, melee.kick,
    DamageFlags.NONE, DamageMod.CHAINFIST, now, game.entities.multicast.bind(game.entities), undefined, game.entities,
  );
  return true;
}

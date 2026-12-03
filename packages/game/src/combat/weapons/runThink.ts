/**
 * Weapon_RunThink and P_DamageModifier (rerelease p_weapon.cpp). The C keeps what a shot needs to
 * know about the shooter's powerups in file statics (is_quad, damage_multiplier, is_quadfire,
 * is_silenced), set before each weapon think; the fire functions read them, so the quad's damage is
 * multiplied when the shot is made, not when it lands.
 */
import type { Entity } from '../../entities/entity.js';
import type { EntitySystem } from '../../entities/system.js';
import { WEAPON_ITEMS } from '../../inventory/items.js';

import { MZ_SILENCED } from '@quake2ts/shared';
export { MZ_SILENCED } from '@quake2ts/shared';

/** The C's is_quad, damage_multiplier, is_quadfire and is_silenced. */
export const fireState = { is_quad: false, damage_multiplier: 1, is_quadfire: false, is_silenced: 0 };

/** Times are seconds on a millisecond clock; compare them as gtime_t does. */
const ms = (t: number | null | undefined) => Math.round((t ?? 0) * 1000);

/** P_DamageModifier: quad (4) and double damage (2) stack (g_dm_no_stack_double is off). */
export function P_DamageModifier(ent: Entity, now: number): number {
  fireState.is_quad = false;
  fireState.damage_multiplier = 1;
  const client = ent.client;
  if (!client) return 1;
  if (ms(client.quad_time) > ms(now)) {
    fireState.damage_multiplier *= 4;
    fireState.is_quad = true;
  }
  if (ms(client.double_time) > ms(now)) {
    fireState.damage_multiplier *= 2;
    fireState.is_quad = true;
  }
  return fireState.damage_multiplier;
}

/** Weapon_RunThink: set the shot's powerup state, then run the held weapon's think. */
export function Weapon_RunThink(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  const weaponId = client?.inventory.currentWeapon;
  if (!client || !weaponId) return;
  const think = Object.values(WEAPON_ITEMS).find((w) => w.weaponId === weaponId)?.think;
  // call active weapon think routine
  if (!think) return;
  P_DamageModifier(ent, sys.timeSeconds);
  fireState.is_quadfire = ms(client.quadfire_time) > ms(sys.timeSeconds);
  fireState.is_silenced = client.silencer_shots ? MZ_SILENCED : 0;
  think(ent, sys);
}

/**
 * Think_Weapon and the weapon parts of ClientThink and ClientBeginServerFrame (rerelease
 * p_weapon.cpp, p_client.cpp). The weapon runs once a server frame, or straight away from the
 * usercmd when attack is pressed with the weapon ready, so a shot leaves from where the move
 * ended and without waiting for the next frame.
 */
import type { Entity } from '../../entities/entity.js';
import type { EntitySystem } from '../../entities/system.js';
import { WeaponStateEnum } from './state.js';
import { PlayerTrail_Add } from '../../player/trail.js';
import { Weapon_RunThink } from './runThink.js';
import { finishChangeWeapon } from './switching.js';

import { PlayerButton } from '@quake2ts/shared';

const FIRE_BUTTONS = PlayerButton.Attack;

/**
 * Think_Weapon: run the held weapon's think (Weapon_RunThink). A player who has just died puts the
 * weapon away (dropping a primed grenade). The haste catch-up loop is for servers slower than 30 Hz.
 */
export function Think_Weapon(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  if (!client || client.pers?.spectator) return;
  // if just died, put the weapon away
  if (ent.health < 1) {
    client.newWeapon = undefined;
    finishChangeWeapon(ent, sys);
  }
  if (!client.inventory.currentWeapon) {
    if (client.newWeapon) finishChangeWeapon(ent, sys);
    return;
  }
  // call active weapon think routine
  Weapon_RunThink(ent, sys);
}

/** ClientThink's button latching, before the move. */
export function latchButtons(ent: Entity, buttons: number): void {
  const client = ent.client;
  if (!client) return;
  client.oldbuttons = client.buttons;
  client.buttons = buttons;
  client.latched_buttons = (client.latched_buttons ?? 0) | (buttons & ~client.oldbuttons);
}

/** ClientThink, after the move: fire from the final position if attack was just pressed. */
export function fireFromUsercmd(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  if (!client || !((client.latched_buttons ?? 0) & FIRE_BUTTONS) || client.pers?.spectator) return;
  if (sys.ruleset === 'v321') {
    // 3.21 ClientThink: fire from the final position, once per server frame
    if (!client.weapon_thunk) {
      client.weapon_thunk = true;
      Think_Weapon(ent, sys);
    }
    return;
  }
  if (client.weapon_thunk || client.weaponstate !== WeaponStateEnum.WEAPON_READY) return;
  client.weapon_fire_buffered = true;
  if (Math.round((client.weapon_fire_finished ?? 0) * 1000) <= Math.round(sys.timeSeconds * 1000)) {
    client.weapon_thunk = true;
    Think_Weapon(ent, sys);
  }
}

/**
 * ClientBeginServerFrame's weapon step: run the weapon unless the usercmd already did, then (alive,
 * single player) drop a player trail node for monsters to follow.
 */
export function weaponBeginServerFrame(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  if (!client) return;
  if (!client.weapon_thunk && !client.pers?.spectator) Think_Weapon(ent, sys);
  else client.weapon_thunk = false;
  if (ent.deadflag) {
    // don't respawn if level is waiting to restart (coop's restart and G_CoopRespawn are not ported)
    if (sys.timeSeconds > (client.respawn_time ?? 0)) {
      // in deathmatch, only wait for attack button
      const buttonMask = sys.deathmatch ? PlayerButton.Attack : -1;
      if ((client.latched_buttons ?? 0) & buttonMask) {
        sys.respawnClient?.(ent);
        client.latched_buttons = 0;
      }
    }
    return;
  }
  // add player trail so monsters can follow
  if (!sys.deathmatch) PlayerTrail_Add(ent, sys);
  client.latched_buttons = 0;
}

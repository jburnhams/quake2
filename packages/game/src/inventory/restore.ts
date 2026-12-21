import type { Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { WeaponStateEnum } from '../combat/weapons/state.js';
import { itemOfWeapon } from '../player/hud.js';
import { ITEMLIST } from '../items/itemlist.js';
import { WEAPON_ITEMS } from './items.js';
import { hasWeapon } from './playerInventory.js';

/** Restores a weapon already held at a replay's tick 0, without a pickup/switch animation. */
export function restoreActiveWeapon(player: Entity, name: string, sys: EntitySystem): boolean {
  const client = player.client;
  if (!client) return false;
  const normalized = name.trim().toLowerCase().replace(/^weapon_/, '');
  const item = Object.values(WEAPON_ITEMS).find((candidate) =>
    candidate.name.toLowerCase() === normalized || candidate.id.toLowerCase().replace(/^weapon_/, '') === normalized,
  );
  if (!item || !hasWeapon(client.inventory, item.weaponId)) return false;

  client.inventory.currentWeapon = item.weaponId;
  client.newWeapon = undefined;
  client.machinegun_shots = 0;
  client.weaponstate = WeaponStateEnum.WEAPON_READY;
  client.gun_frame = 0;
  client.gunskin = 0;
  client.weapon_fire_buffered = false;
  const viewModel = ITEMLIST[itemOfWeapon(item.weaponId)]?.view_model;
  client.gunindex = viewModel ? sys.modelIndex(viewModel) : 0;
  return true;
}

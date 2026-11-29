/**
 * Touch_Item and the Pickup_ functions it calls, ported from the rerelease g_items.cpp, with
 * ValidateSelectedItem and SelectNextItem from g_cmds.cpp.
 *
 * Touch_Item is the same for every item: the pickup decides whether the item is taken, then the
 * screen flashes, the status bar shows the item's icon and name for three seconds, the item's sound
 * plays, its targets fire (once, taken or not) and, in single player, it is removed.
 *
 * Ported pickups: Pickup_Health, Pickup_Armor and Pickup_Ammo (ammo that is not also a weapon).
 * The other items keep the port's own touch (entities/items/*.ts) until they are ported.
 * The rest of the inventory is still the port's (client.inventory), read and written here as
 * pers.inventory would be.
 */
import { ATTN_NORM, ConfigStringIndex, SoundChannel } from '@quake2ts/shared';
import { ARMOR_INFO, ArmorType } from '../../combat/armor.js';
import { addAmmo } from '../../inventory/ammo.js';
import { ITEMLIST, ItemId, type ItemDef } from '../../items/itemlist.js';
import { itemCount, playerStats, STAT_PICKUP_ICON, STAT_PICKUP_STRING, STAT_SELECTED_ITEM, STAT_SELECTED_ITEM_NAME } from '../../player/hud.js';
import { ServerFlags, Solid, type Entity } from '../entity.js';
import { EntityFlags } from '../enums.js';
import type { EntitySystem } from '../system.js';
import { doRespawn, ItemFlag } from './spawnItem.js';

/** SPAWNFLAG_ITEM_* the game sets at run time (g_local.h). */
export const SPAWNFLAG_ITEM_DROPPED = 0x00010000;
export const SPAWNFLAG_ITEM_DROPPED_PLAYER = 0x00020000;
export const SPAWNFLAG_ITEM_TARGETS_USED = 0x00040000;

/** health_style_t (g_local.h): a gitem_t's tag on a health item. */
const HEALTH_IGNORE_MAX = 1;
const HEALTH_TIMED = 2;

/** IF_ANY */
const IF_ANY = 0xffffffff;
const SELECTED_ITEM_TIME = 3;

const ARMOR_TYPE: Partial<Record<number, ArmorType>> = {
  [ItemId.IT_ARMOR_JACKET]: ArmorType.JACKET,
  [ItemId.IT_ARMOR_COMBAT]: ArmorType.COMBAT,
  [ItemId.IT_ARMOR_BODY]: ArmorType.BODY,
};

type Pickup = (ent: Entity, other: Entity, sys: EntitySystem) => boolean;

/** The thinks SetRespawn gives: ent->think == DoRespawn. */
const respawnThinks = new WeakSet<NonNullable<Entity['think']>>();

/** SetRespawn: hide the item (unless told not to) and bring it back after the delay (DoRespawn). */
export function SetRespawn(ent: Entity, delay: number, sys: EntitySystem, hideSelf = true): void {
  // already respawning
  if (ent.think && respawnThinks.has(ent.think) && ent.nextthink >= sys.timeSeconds) return;
  ent.flags |= EntityFlags.Respawn;
  if (hideSelf) {
    ent.svflags |= ServerFlags.NoClient | ServerFlags.Respawning;
    ent.solid = Solid.Not;
    sys.linkentity(ent);
  }
  ent.nextthink = sys.timeSeconds + delay;
  ent.think = (self) => doRespawn(self, sys);
  respawnThinks.add(ent.think);
  sys.scheduleThink(ent, ent.nextthink);
}

/** Pickup_Health */
const Pickup_Health: Pickup = (ent, other, sys) => {
  const item = ent.gitem!;
  const healthFlags = ent.style ? ent.style : item.tag;

  if (!(healthFlags & HEALTH_IGNORE_MAX) && other.health >= other.max_health) return false;

  const count = ent.count ? ent.count : item.quantity;

  // ZOID
  if (sys.deathmatch && other.health >= 250 && count > 25) return false;

  other.health += count;

  if (!(healthFlags & HEALTH_IGNORE_MAX) && other.health > other.max_health) other.health = other.max_health;

  if (item.tag & HEALTH_TIMED) {
    if (!sys.deathmatch) {
      // mega health doesn't need to be special in SP since it never respawns
      (other.client!.pers as { megahealth_time?: number }).megahealth_time = 5;
    } else {
      ent.think = (self) => megaHealthThink(self, sys);
      ent.nextthink = sys.timeSeconds + 5;
      sys.scheduleThink(ent, ent.nextthink);
      ent.owner = other;
      ent.flags |= EntityFlags.Respawn;
      ent.svflags |= ServerFlags.NoClient;
      ent.solid = Solid.Not;
    }
  } else if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) {
    SetRespawn(ent, 30, sys);
  }
  return true;
};

/**
 * MegaHealth_think: in deathmatch the mega health wears off its holder a point a second, and the
 * item respawns 20 s after they are back to max.
 */
function megaHealthThink(self: Entity, sys: EntitySystem): void {
  const owner = self.owner;
  if (owner && owner.health > owner.max_health) {
    self.nextthink = sys.timeSeconds + 1;
    sys.scheduleThink(self, self.nextthink);
    owner.health -= 1;
    return;
  }
  if (!(self.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) SetRespawn(self, 20, sys);
  else sys.free(self);
}

/** ArmorIndex: the player's armour item, or IT_NULL. */
function armorIndex(ent: Entity): number {
  for (const id of [ItemId.IT_ARMOR_JACKET, ItemId.IT_ARMOR_COMBAT, ItemId.IT_ARMOR_BODY]) if (itemCount(ent, id) > 0) return id;
  return ItemId.IT_NULL;
}

/** Writes pers.inventory[armour] into the port's inventory (one armour at a time). */
function setArmor(ent: Entity, id: number, count: number): void {
  const inv = ent.client!.inventory;
  const type = ARMOR_TYPE[id];
  if (!type) return;
  if (count <= 0) {
    if (inv.armor?.armorType === type) inv.armor = null;
    return;
  }
  inv.armor = { armorType: type, armorCount: count };
}

/** Pickup_Armor */
const Pickup_Armor: Pickup = (ent, other, sys) => {
  const item = ent.gitem!;
  // get info on new armor
  const newType = ARMOR_TYPE[item.id];
  const newinfo = newType ? ARMOR_INFO[newType] : undefined;
  const oldIndex = armorIndex(other);

  // [Paril-KEX] for g_start_items
  const baseCount = ent.count ? ent.count : newinfo ? newinfo.baseCount : 0;

  if (item.id === ItemId.IT_ARMOR_SHARD) {
    // handle armor shards specially
    if (!oldIndex) setArmor(other, ItemId.IT_ARMOR_JACKET, 2);
    else setArmor(other, oldIndex, itemCount(other, oldIndex) + 2);
  } else if (!oldIndex) {
    // if player has no armor, just use it
    setArmor(other, item.id, baseCount);
  } else {
    // use the better armor
    const oldinfo = ARMOR_INFO[ARMOR_TYPE[oldIndex]!];
    const f = Math.fround;
    if (newinfo!.normalProtection > oldinfo.normalProtection) {
      // calc new armor values
      const salvage = f(f(oldinfo.normalProtection) / f(newinfo!.normalProtection));
      const salvagecount = Math.trunc(f(salvage * itemCount(other, oldIndex)));
      const newcount = Math.min(baseCount + salvagecount, newinfo!.maxCount);
      // zero count of old armor so it goes away, and change armor to new item with computed value
      setArmor(other, oldIndex, 0);
      setArmor(other, item.id, newcount);
    } else {
      // calc new armor values
      const salvage = f(f(newinfo!.normalProtection) / f(oldinfo.normalProtection));
      const salvagecount = Math.trunc(f(salvage * baseCount));
      const old = itemCount(other, oldIndex);
      const newcount = Math.min(old + salvagecount, oldinfo.maxCount);
      // if we're already maxed out then we don't need the new armor
      if (old >= newcount) return false;
      // update current armor value
      setArmor(other, oldIndex, newcount);
    }
  }

  if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) SetRespawn(ent, 20, sys);
  return true;
};

/** Pickup_Ammo, for ammo that is not also a weapon (G_CheckAutoSwitch is not ported). */
const Pickup_Ammo: Pickup = (ent, other, sys) => {
  const item = ent.gitem!;
  const count = ent.count ? ent.count : item.quantity;
  // Add_Ammo: G_AddAmmoAndCap at pers.max_ammo[tag]
  if (!addAmmo(other.client!.inventory.ammo, item.tag, count).pickedUp) return false;
  if (!(ent.spawnflags & (SPAWNFLAG_ITEM_DROPPED | SPAWNFLAG_ITEM_DROPPED_PLAYER)) && sys.deathmatch) SetRespawn(ent, 30, sys);
  return true;
};

const PICKUPS: Record<string, Pickup> = { Pickup_Health, Pickup_Armor, Pickup_Ammo };

/** The ported pickup for an item, if it has one. */
export function portedPickup(def: ItemDef): Pickup | undefined {
  if (!def.pickup) return undefined;
  if (def.pickup === 'Pickup_Ammo' && def.flags & ItemFlag.Weapon) return undefined;
  return PICKUPS[def.pickup];
}

/** SelectNextItem, from the selected item on, of the given flags (not the menu or chase-cam cases). */
export function SelectNextItem(ent: Entity, itflags: number, sys: EntitySystem): void {
  const client = ent.client!;
  const pers = client.pers;
  for (let i = ItemId.IT_NULL + 1; i <= ItemId.IT_TOTAL; i++) {
    const index = ((pers.selected_item ?? 0) + i) % ItemId.IT_TOTAL;
    if (!itemCount(ent, index)) continue;
    const it = ITEMLIST[index];
    if (!it?.use) continue;
    if (!(it.flags & itflags)) continue;
    pers.selected_item = index;
    pers.selected_item_time = sys.timeSeconds + SELECTED_ITEM_TIME;
    playerStats(ent)[STAT_SELECTED_ITEM_NAME] = ConfigStringIndex.Items + index;
    return;
  }
  pers.selected_item = ItemId.IT_NULL;
}

/** ValidateSelectedItem */
export function ValidateSelectedItem(ent: Entity, sys: EntitySystem): void {
  if (itemCount(ent, ent.client!.pers.selected_item ?? 0)) return; // valid
  SelectNextItem(ent, IF_ANY, sys);
}

/** Touch_Item */
export function Touch_Item(ent: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other?.client) return;
  if (other.health < 1) return; // dead people can't pickup
  const item = ent.gitem;
  const pickup = item && portedPickup(item);
  if (!item || !pickup) return; // not a grabbable item?

  const taken = pickup(ent, other, sys);

  ValidateSelectedItem(other, sys);

  const client = other.client;
  if (taken) {
    // flash the screen
    client.bonus_alpha = 0.25;

    // show icon and name on status bar
    const stats = playerStats(other);
    stats[STAT_PICKUP_ICON] = item.icon ? sys.imageIndex(item.icon) : 0;
    stats[STAT_PICKUP_STRING] = ConfigStringIndex.Items + item.id;
    client.pickup_msg_time = sys.timeSeconds + 3;

    // change selected item if we still have it
    if (item.use && itemCount(other, item.id)) {
      stats[STAT_SELECTED_ITEM] = client.pers.selected_item = item.id;
      stats[STAT_SELECTED_ITEM_NAME] = 0; // don't set name on pickup item since it's already there
    }

    // (an item's own noise_index is never set by the port's spawns, so the item's sound plays)
    if (item.pickup_sound) sys.sound(other, SoundChannel.Item, item.pickup_sound, 1, ATTN_NORM, 0);

    // the port's scripting hook, as its own pickups call it (handleItemPickup)
    (sys.game as { hooks?: { onPickup?(player: Entity, item: Entity): void } } | undefined)?.hooks?.onPickup?.(other, ent);
  }

  if (!(ent.spawnflags & SPAWNFLAG_ITEM_TARGETS_USED)) {
    // [Paril-KEX] no pickup messages in deathmatch (relays were traditionally used for this)
    const message = ent.message;
    if (sys.deathmatch) ent.message = undefined;
    sys.useTargets(ent, other);
    if (sys.deathmatch) ent.message = message;
    ent.spawnflags |= SPAWNFLAG_ITEM_TARGETS_USED;
  }

  if (taken) {
    let shouldRemove: boolean;
    if (sys.coop) shouldRemove = !!(ent.spawnflags & (SPAWNFLAG_ITEM_DROPPED | SPAWNFLAG_ITEM_DROPPED_PLAYER)) || !(item.flags & ItemFlag.StayCoop);
    else shouldRemove = !sys.deathmatch || !!(ent.spawnflags & (SPAWNFLAG_ITEM_DROPPED | SPAWNFLAG_ITEM_DROPPED_PLAYER));

    if (shouldRemove) {
      if (ent.flags & EntityFlags.Respawn) ent.flags &= ~EntityFlags.Respawn;
      else sys.free(ent);
    }
  }
}

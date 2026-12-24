/**
 * Touch_Item and the Pickup_ functions it calls, ported from the rerelease g_items.cpp, with
 * ValidateSelectedItem and SelectNextItem from g_cmds.cpp.
 *
 * Touch_Item is the same for every item: the pickup decides whether the item is taken, then the
 * screen flashes, the status bar shows the item's icon and name for three seconds, the item's sound
 * plays, its targets fire (once, taken or not) and, in single player, it is removed.
 *
 * Ported pickups: every single-player one (health, armour, ammo, weapons, powerups, keys, power
 * armour, the bandolier and pack, the ancient head). The deathmatch-only and CTF ones (spheres,
 * doppelganger, nuke, tag token, techs, flags) keep the port's own touch (entities/items/*.ts).
 * The inventory is still the port's (client.inventory), read and written here through itemCount
 * and setItemCount as pers.inventory would be.
 */
import { useItem } from '../../player/commands.js';
import { AMMO_TYPE_COUNT, AmmoType, ATTN_NORM, ConfigStringIndex, SoundChannel } from '@quake2ts/shared';
import { ARMOR_INFO, ArmorType } from '../../combat/armor.js';
import { addAmmo } from '../../inventory/ammo.js';
import { ITEMLIST, ItemId, type ItemDef } from '../../items/itemlist.js';
import { itemCount, itemOfAmmo, setItemCount, weaponOfItem, playerStats, STAT_PICKUP_ICON, STAT_PICKUP_STRING, STAT_SELECTED_ITEM, STAT_SELECTED_ITEM_NAME } from '../../player/hud.js';
import { ServerFlags, Solid, type Entity } from '../entity.js';
import { EntityFlags } from '../enums.js';
import type { EntitySystem } from '../system.js';
import { doRespawn, ItemFlag } from './spawnItem.js';
import { saveables, bound } from '../../save/saveable.js';

/** SPAWNFLAG_ITEM_* the game sets at run time (g_local.h). */
export const SPAWNFLAG_ITEM_DROPPED = 0x00010000;
export const SPAWNFLAG_ITEM_DROPPED_PLAYER = 0x00020000;
export const SPAWNFLAG_ITEM_TARGETS_USED = 0x00040000;

/** health_style_t (g_local.h): a gitem_t's tag on a health item. */
const HEALTH_IGNORE_MAX = 1;
const HEALTH_TIMED = 2;

/** IF_ANY */
export const IF_ANY = 0xffffffff;
const SELECTED_ITEM_TIME = 3;

const ARMOR_TYPE: Partial<Record<number, ArmorType>> = {
  [ItemId.IT_ARMOR_JACKET]: ArmorType.JACKET,
  [ItemId.IT_ARMOR_COMBAT]: ArmorType.COMBAT,
  [ItemId.IT_ARMOR_BODY]: ArmorType.BODY,
};

type Pickup = (ent: Entity, other: Entity, sys: EntitySystem) => boolean;


/** SetRespawn: hide the item (unless told not to) and bring it back after the delay (DoRespawn). */
export function SetRespawn(ent: Entity, delay: number, sys: EntitySystem, hideSelf = true): void {
  // already respawning
  if (ent.think === SetRespawn_think(sys) && ent.nextthink >= sys.timeSeconds) return;
  ent.flags |= EntityFlags.Respawn;
  if (hideSelf) {
    ent.svflags |= ServerFlags.NoClient | ServerFlags.Respawning;
    ent.solid = Solid.Not;
    sys.linkentity(ent);
  }
  ent.nextthink = sys.timeSeconds + delay;
  ent.think = SetRespawn_think(sys);
  sys.scheduleThink(ent, ent.nextthink);
}

/**
 * 3.21 Pickup_Health: the item's own count and style (SP_item_health* set them over the map's), and a
 * mega health only turns SOLID_NOT without a relink, so it stays on the trigger list and is picked up
 * again by every usercmd until MegaHealth_think frees it.
 */
function Pickup_Health321(ent: Entity, other: Entity, sys: EntitySystem): boolean {
  const item = ent.gitem!;
  const style = item.tag;
  if (!(style & HEALTH_IGNORE_MAX) && other.health >= other.max_health) return false;
  other.health += item.quantity;
  if (!(style & HEALTH_IGNORE_MAX) && other.health > other.max_health) other.health = other.max_health;
  if (style & HEALTH_TIMED) {
    ent.think = Pickup_Health321_think(sys);
    ent.nextthink = sys.timeSeconds + 5;
    sys.scheduleThink(ent, ent.nextthink);
    ent.owner = other;
    ent.flags |= EntityFlags.Respawn;
    ent.svflags |= ServerFlags.NoClient;
    ent.solid = Solid.Not;
  } else if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) {
    SetRespawn(ent, 30, sys);
  }
  return true;
}

/** Pickup_Health */
const Pickup_Health: Pickup = (ent, other, sys) => {
  const item = ent.gitem!;
  if (sys.ruleset === 'v321') return Pickup_Health321(ent, other, sys);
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
      ent.think = Pickup_Health_think(sys);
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

/** G_CheckInfiniteAmmo: g_infinite_ammo and instagib are not ported, so never. */
const checkInfiniteAmmo = (_item: ItemDef) => false;

/**
 * G_AddAmmoAndCap: add up to the cap, refused when already at it. (G_CheckPowerArmor after it only
 * turns power armour on for a player with autoshield set, which no userinfo here sets.)
 */
function addAmmoAndCap(other: Entity, item: ItemDef, count: number): boolean {
  const inv = other.client!.inventory;
  if (!addAmmo(inv.ammo, item.tag, count).pickedUp) return false;
  // ammo that is a weapon (grenades) is had while there is any; the port's weapon code wants it owned
  if (item.flags & ItemFlag.Weapon) {
    const weapon = weaponOfItem(item.id);
    if (weapon !== undefined) inv.ownedWeapons.add(weapon);
  }
  return true;
}

/** Add_Ammo */
export function Add_Ammo(other: Entity, item: ItemDef, count: number): boolean {
  if (!other.client || item.tag < 0 || item.tag >= AMMO_TYPE_COUNT) return false;
  return addAmmoAndCap(other, item, count);
}

/** auto_switch_t: the port's userinfo has no "autoswitch", so every player is SMART. */
const AUTO_SWITCH_SMART = 0;

/** G_CheckAutoSwitch: we just got weapon `item`; switch to it if we should. */
export function G_CheckAutoSwitch(ent: Entity, item: ItemDef, isNew: boolean, sys: EntitySystem): void {
  const client = ent.client!;
  const weapon = weaponOfItem(item.id);
  if (weapon === undefined) return;
  if (sys.ruleset === 'v321') {
    // 3.21 Pickup_Weapon / Pickup_Ammo: switch only to a weapon (or grenades) the player had none of, in single
    // player always and in deathmatch from the blaster; no ammo check, and no smart-switch from the blaster.
    if (client.inventory.currentWeapon === weapon || !isNew) return;
    if (sys.deathmatch && client.inventory.currentWeapon !== weaponOfItem(ItemId.IT_WEAPON_BLASTER)) return;
    client.newWeapon = weapon;
    return;
  }
  // already using or switching to
  if (client.inventory.currentWeapon === weapon || client.newWeapon === weapon) return;
  // need ammo
  if (item.ammo) {
    const required = item.flags & ItemFlag.Ammo ? 1 : item.quantity;
    if (itemCount(ent, item.ammo) < required) return;
  }
  const autoswitch: number = AUTO_SWITCH_SMART;
  if (autoswitch === AUTO_SWITCH_SMART) {
    const usingBlaster = client.inventory.currentWeapon === weaponOfItem(ItemId.IT_WEAPON_BLASTER);
    // smartness algorithm: in DM, always switch if we have the blaster out; otherwise leave our
    // active weapon alone. In SP, only switch if it's a new weapon, or we have the blaster out.
    if (sys.deathmatch && !usingBlaster) return;
    if (!sys.deathmatch && !usingBlaster && !isNew) return;
  }
  // switch!
  client.newWeapon = weapon;
}

/** Pickup_Ammo */
const Pickup_Ammo: Pickup = (ent, other, sys) => {
  const item = ent.gitem!;
  const weapon = !!(item.flags & ItemFlag.Weapon);
  let count: number;
  if (weapon && checkInfiniteAmmo(item)) count = 1000;
  else if (ent.count) count = ent.count;
  else count = item.quantity;

  const oldcount = itemCount(other, item.id);
  if (!Add_Ammo(other, item, count)) return false;
  if (weapon) G_CheckAutoSwitch(other, item, !oldcount, sys);

  if (!(ent.spawnflags & (SPAWNFLAG_ITEM_DROPPED | SPAWNFLAG_ITEM_DROPPED_PLAYER)) && sys.deathmatch) SetRespawn(ent, 30, sys);
  return true;
};

/** G_WeaponShouldStay: g_dm_weapons_stay in deathmatch (not ported: off), and coop without instanced items. */
function weaponShouldStay(sys: EntitySystem): boolean {
  if (sys.deathmatch) return false;
  return !!sys.coop;
}

/** Pickup_Weapon (p_weapon.cpp) */
const Pickup_Weapon: Pickup = (ent, other, sys) => {
  const item = ent.gitem!;
  const index = item.id;

  if (weaponShouldStay(sys) && itemCount(other, index)) {
    if (!(ent.spawnflags & (SPAWNFLAG_ITEM_DROPPED | SPAWNFLAG_ITEM_DROPPED_PLAYER))) return false; // leave the weapon for others to pickup
  }

  const isNew = !itemCount(other, index);
  setItemCount(other, index, itemCount(other, index) + 1);

  if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED)) {
    // give them some ammo with it
    if (item.ammo) {
      const ammo = ITEMLIST[item.ammo]!;
      Add_Ammo(other, ammo, checkInfiniteAmmo(ammo) ? 1000 : ammo.quantity);
    }
    if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED_PLAYER)) {
      if (sys.deathmatch) SetRespawn(ent, 30, sys, true); // g_weapon_respawn_time, weapons don't stay
      if (sys.coop) ent.flags |= EntityFlags.Respawn;
    }
  }

  G_CheckAutoSwitch(other, item, isNew, sys);
  return true;
};

/** Pickup_Powerup: carried to be used later, or in deathmatch used on the spot (g_dm_instant_items, on by default). */
const Pickup_Powerup: Pickup = (ent, other, sys) => {
  const item = ent.gitem!;
  if (sys.ruleset === 'v321' && item.id === ItemId.IT_ITEM_ADRENALINE) {
    // 3.21 Pickup_Adrenaline: used on the spot (the rerelease carries it)
    if (!sys.deathmatch) other.max_health += 1;
    if (other.health < other.max_health) other.health = other.max_health;
    if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) SetRespawn(ent, item.quantity, sys);
    return true;
  }
  const quantity = itemCount(other, item.id);
  const skill = sys.skill;
  if ((skill === 0 && quantity >= 3) || (skill === 1 && quantity >= 2) || (skill >= 2 && quantity >= 1)) return false;
  if (sys.coop && item.flags & ItemFlag.StayCoop && quantity > 0) return false;

  setItemCount(other, item.id, quantity + 1);

  const droppedFromDeath = !!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED_PLAYER) && !(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED);
  const quadDrop = droppedFromDeath && (item.use === 'Use_Quad' || item.use === 'Use_QuadFire');
  if (sys.ruleset !== 'v321' && (sys.deathmatch || quadDrop) && item.use) {
    const client = other.client!;
    const until = item.use === 'Use_Quad' ? 'quad_time' : 'quadfire_time';
    const before = client[until] ?? 0;
    useItem(other, item, sys);
    // a quad taken off the dead has only the time it had left
    if (quadDrop) client[until] = Math.max(sys.timeSeconds, before) + ((ent.nextthink ?? 0) - sys.timeSeconds);
  }
  if (sys.deathmatch && !(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED) && !droppedFromDeath) SetRespawn(ent, item.quantity, sys);
  return true;
};

/** Pickup_General */
const Pickup_General: Pickup = (ent, other, sys) => {
  const item = ent.gitem!;
  if (itemCount(other, item.id)) return false;
  setItemCount(other, item.id, itemCount(other, item.id) + 1);
  if (sys.deathmatch && !(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED)) SetRespawn(ent, item.quantity, sys);
  return true;
};

/** Pickup_LegacyHead */
const Pickup_LegacyHead: Pickup = (ent, other, sys) => {
  if (sys.ruleset === 'v321') {
    // 3.21 Pickup_AncientHead: two more maximum health, no health
    other.max_health += 2;
  } else {
    other.max_health += 5;
    other.health += 5;
  }
  if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) SetRespawn(ent, ent.gitem!.quantity, sys);
  return true;
};

/** G_AdjustAmmoCap: raise pers.max_ammo[ammo] to at least newMax. */
function adjustAmmoCap(other: Entity, ammo: AmmoType, newMax: number): void {
  const caps = other.client!.inventory.ammo.caps as number[];
  caps[ammo] = Math.max(caps[ammo] ?? 0, newMax);
}

/** G_AddAmmoAndCapQuantity: one of the ammo's own item quantity. */
function addAmmoAndCapQuantity(other: Entity, ammo: AmmoType): void {
  const item = itemOfAmmo(ammo);
  if (item) addAmmoAndCap(other, item, item.quantity);
}

/** Pickup_Bandolier */
const Pickup_Bandolier: Pickup = (ent, other, sys) => {
  adjustAmmoCap(other, AmmoType.Bullets, 250);
  adjustAmmoCap(other, AmmoType.Shells, 150);
  adjustAmmoCap(other, AmmoType.Cells, 250);
  adjustAmmoCap(other, AmmoType.Slugs, 75);
  adjustAmmoCap(other, AmmoType.MagSlugs, 75);
  adjustAmmoCap(other, AmmoType.Flechettes, 250);
  adjustAmmoCap(other, AmmoType.Disruptor, 21);

  addAmmoAndCapQuantity(other, AmmoType.Bullets);
  addAmmoAndCapQuantity(other, AmmoType.Shells);

  if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) SetRespawn(ent, ent.gitem!.quantity, sys);
  return true;
};

/** Pickup_Pack */
const Pickup_Pack: Pickup = (ent, other, sys) => {
  adjustAmmoCap(other, AmmoType.Bullets, 300);
  adjustAmmoCap(other, AmmoType.Shells, 200);
  adjustAmmoCap(other, AmmoType.Rockets, 100);
  adjustAmmoCap(other, AmmoType.Grenades, 100);
  adjustAmmoCap(other, AmmoType.Cells, 300);
  adjustAmmoCap(other, AmmoType.Slugs, 100);
  adjustAmmoCap(other, AmmoType.MagSlugs, 100);
  adjustAmmoCap(other, AmmoType.Flechettes, 300);
  adjustAmmoCap(other, AmmoType.Disruptor, 30);

  for (const ammo of [AmmoType.Bullets, AmmoType.Shells, AmmoType.Cells, AmmoType.Grenades, AmmoType.Rockets, AmmoType.Slugs,
    AmmoType.MagSlugs, AmmoType.Flechettes, AmmoType.Disruptor]) addAmmoAndCapQuantity(other, ammo);

  if (!(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) SetRespawn(ent, ent.gitem!.quantity, sys);
  return true;
};

/** Pickup_Key (coop's shared keys and power cubes are not ported) */
const Pickup_Key: Pickup = (ent, other) => {
  const id = ent.gitem!.id;
  setItemCount(other, id, itemCount(other, id) + 1);
  return true;
};

/**
 * Pickup_PowerArmor. G_CheckPowerArmor after it turns the armour on only for a player with
 * autoshield set, which no userinfo here sets: it is turned on by using it.
 */
const Pickup_PowerArmor: Pickup = (ent, other, sys) => {
  const id = ent.gitem!.id;
  setItemCount(other, id, itemCount(other, id) + 1);
  if (sys.deathmatch && !(ent.spawnflags & SPAWNFLAG_ITEM_DROPPED)) SetRespawn(ent, ent.gitem!.quantity, sys);
  return true;
};

const PICKUPS: Record<string, Pickup> = {
  Pickup_Health, Pickup_Armor, Pickup_Ammo, Pickup_Weapon, Pickup_Powerup, Pickup_General, Pickup_LegacyHead,
  Pickup_Bandolier, Pickup_Pack, Pickup_Key, Pickup_PowerArmor,
};

/** The ported pickup for an item, if it has one. */
export function portedPickup(def: ItemDef): Pickup | undefined {
  if (!def.pickup) return undefined;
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

/** SelectPrevItem: SelectNextItem the other way. */
export function SelectPrevItem(ent: Entity, itflags: number, sys: EntitySystem): void {
  const client = ent.client!;
  const pers = client.pers;
  for (let i = ItemId.IT_NULL + 1; i <= ItemId.IT_TOTAL; i++) {
    const index = ((pers.selected_item ?? 0) + ItemId.IT_TOTAL - i) % ItemId.IT_TOTAL;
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

    // only the food cube sets its own noise_index
    if (ent.noise_index) sys.soundByIndex(other, SoundChannel.Item, ent.noise_index, 1, ATTN_NORM, 0);
    else if (item.pickup_sound) sys.sound(other, SoundChannel.Item, item.pickup_sound, 1, ATTN_NORM, 0);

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

// Callbacks entities hold, named so a save can restore them.
const SetRespawn_think = bound('entities/items/touch:SetRespawn_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => doRespawn(self, sys));
const Pickup_Health321_think = bound('entities/items/touch:Pickup_Health321_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => {
      const owner = self.owner!;
      if (owner.health > owner.max_health) {
        self.nextthink = sys.timeSeconds + 1;
        sys.scheduleThink(self, self.nextthink);
        owner.health -= 1;
        return;
      }
      if (!(self.spawnflags & SPAWNFLAG_ITEM_DROPPED) && sys.deathmatch) SetRespawn(self, 20, sys);
      else sys.free(self);
    });
const Pickup_Health_think = bound('entities/items/touch:Pickup_Health_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => megaHealthThink(self, sys));

saveables('entities/items/touch', { Pickup_Health, Pickup_Armor, Pickup_Ammo, Pickup_Weapon, Pickup_Powerup, Pickup_General, Pickup_LegacyHead, Pickup_Bandolier, Pickup_Pack, Pickup_Key, Pickup_PowerArmor });

/** Touch_Item as an entity holds it. */
export const touchItem = bound('entities/items/touch:touchItem', (sys) => (self: Entity, other: Entity | null) => Touch_Item(self, other, sys));
